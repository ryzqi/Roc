import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {convertToOpenAITool} from '@langchain/core/utils/function_calling';

let directory, api;
before(async () => {
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/p5-agent-literature-'));
  const outfile = join(directory, 'fixture.mjs');
  await build({stdin: {contents: `
    export {createLiteratureTools, createLiteratureProcessingTools} from './src/main/plugins/agent/literature-tools';
    export {createPluginCapabilityAdapter} from './src/main/ipc/plugin-capability-adapter';
    export {changePaperAcquisitionSchema} from './src/shared/schemas/literature-acquisition';
    export {literatureContext} from './src/main/services/literature-context';
    export {createResearchTools, RESEARCH_TOOL_DESCRIPTORS} from './src/main/plugins/agent/research-tools';
    export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', loader: {'.md': 'text'}, logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

const names = {search: 'research_search_literature', read: 'research_read_literature_search', add: 'research_add_literature',
  cancel: 'research_cancel_literature_import'};
const job = (overrides = {}) => ({id: 'job-a', projectId: 'project-a', libraryItemId: 'item-a', title: 'Synthetic paper',
  generation: 'generation-a', stage: 'resolve', status: 'queued', attempts: 0, nextRetryAt: null,
  documentId: null, receipt: null, errorCode: null, updatedAt: '2026-11-19T00:00:00.000Z', ...overrides});
const receipt = (overrides = {}) => ({operationId: 'metadata-a', requestId: 'request-a', status: 'completed',
  acquisitionBatchId: 'batch-a', processingQueued: 3, destinationProjectId: 'project-a', requestedCount: 4, processedCount: 4,
  counts: {created: 1, linked: 1, alreadyPresent: 1, skippedArchived: 1, failed: 0, cancelled: 0, notProcessed: 0},
  items: [], nextOffset: null, ...overrides});
function setup(response = receipt(), overrides = {}) {
  const calls = [], controller = new AbortController();
  const context = {owner: 'thread:thread-a', projectId: 'project-a', runId: 'run-a', signal: controller.signal, ...overrides};
  const capabilities = {invoke: async (...args) => {
    calls.push({args, context: api.literatureContext()});
    return typeof response === 'function' ? response(...args) : response;
  }};
  const tools = [...api.createLiteratureTools(capabilities, context, names), ...api.createLiteratureProcessingTools(capabilities, context)];
  const bridge = api.createPluginCapabilityAdapter({invokeCapability: (name, input) => capabilities.invoke(name, api.changePaperAcquisitionSchema.parse(input))});
  const host = (action, request) => bridge.invoke(`research.${action}Acquisition`, [{projectId: 'project-a', ...request}], 41);
  return {calls, controller, context, capabilities, tools, host, get: name => tools.find(tool => tool.name === name)};
}

test('add defaults to fulltext_auto, returns metadata receipt promptly and preserves explicit metadata_only', async () => {
  const f = setup(), entries = [{kind: 'doi', doi: '10.1234/p5'}];
  const output = await f.get(names.add).invoke({entries, requestId: 'request-a'});
  assert.equal(f.calls[0].args[0], 'research.library.addLiterature');
  assert.equal(f.calls[0].args[1].ingestionPolicy, 'fulltext_auto');
  assert.equal(f.calls[0].args[1].destination, 'current_project');
  assert.deepEqual(f.calls[0].context, f.context);
  assert.equal(output.statusScope, 'metadata_import');
  assert.equal(output.status, 'completed');
  assert.equal(output.metadataImported, 3);
  assert.equal(output.processingQueued, 3);
  assert.equal(output.acquisitionBatchId, 'batch-a');
  assert.match(output.reportingInstruction, /不是全文完成数/u);
  assert.equal(f.calls.length, 1, 'enqueue receipt must not poll or wait for background completion');
  // A completed conversation cannot retroactively cancel already accepted background work.
  f.controller.abort();
  assert.equal(f.calls.length, 1);
  const metadata = setup(receipt({processingQueued: 0}));
  await metadata.get(names.add).invoke({entries, requestId: 'metadata-only', ingestionPolicy: 'metadata_only'});
  assert.equal(metadata.calls[0].args[1].ingestionPolicy, 'metadata_only');
  assert.equal(metadata.calls.length, 1);
});

test('metadata get/cancel keep original counts and scope the completed status to metadata', async () => {
  const value = receipt({acquisitionBatchId: undefined}), f = setup(value);
  for (const [name, input, capability] of [['research_literature_status', {metadataImport: {requestId: 'request-a'}}, 'research.library.getImportOperation'],
    [names.cancel, {operationId: 'metadata-a'}, 'research.library.cancelImportOperation']]) {
    const response = await f.get(name).invoke(input);
    const output = response.metadataImport ?? response;
    assert.deepEqual(output.counts, value.counts);
    assert.equal(output.statusScope, 'metadata_import');
    assert.equal(output.metadataImported, 3);
    assert.equal(f.calls.at(-1).args[0], capability);
  }
  assert.equal(f.calls.some(call => call.args[0] === 'research.library.cancelAcquisition'), false);
});

test('processing query carries filters/pagination and trusted project, even across conversation ownership', async () => {
  const value = {jobs: [job({status: 'blocked', stage: 'index', errorCode: 'embedding_unconfigured'})], total: 21, nextOffset: 20};
  const f = setup(value);
  const result = await f.get('research_literature_status').invoke({processing: {operationId: 'batch-a', libraryItemId: 'item-a', offset: 0, limit: 20}});
  assert.deepEqual(result.processing, {...value, offset: 0, limit: 20, statusScope: 'fulltext_processing'});
  assert.deepEqual(f.calls[0].args, ['research.library.listAcquisition', {
    operationId: 'batch-a', libraryItemId: 'item-a', offset: 0, limit: 20, projectId: 'project-a'
  }]);
  assert.equal(f.calls[0].context.owner, 'thread:thread-a');
  // The read has no runId/owner filter: project durable jobs survive the creating chat.
  assert.equal('runId' in f.calls[0].args[1], false);
  const global = setup({jobs: [job({projectId: null})], total: 1, nextOffset: null});
  await global.get('research_literature_status').invoke({processing: {destination: 'library_only'}});
  assert.deepEqual(global.calls[0].args[1], {destination: 'library_only', offset: 0, limit: 20, projectId: 'project-a'});
});

test('retry/cancel pass the exact generation once and return authoritative states without awaiting workers', async () => {
  for (const action of ['retry', 'cancel']) {
    const value = job({generation: action === 'retry' ? 'generation-b' : 'generation-a', status: action === 'retry' ? 'queued' : 'cancelled'});
    const f = setup(value);
    const result = await f.host(action, {jobId: 'job-a', generation: 'generation-a'});
    assert.equal(result.ok, true);
    assert.deepEqual(result.data, value);
    assert.equal(f.calls[0].context.owner, 'window:41');
    assert.deepEqual(f.calls[0].args, [`research.library.${action}Acquisition`, {jobId: 'job-a', generation: 'generation-a', projectId: 'project-a'}]);
    assert.equal(f.calls.length, 1);
  }
});

test('retired controls cannot be model-called and host rejects missing generation or forged context fields', async () => {
  const f = setup({jobs: [], total: 0, nextOffset: null});
  for (const action of ['retry', 'cancel']) {
    assert.equal(f.get(`research_${action}_literature_processing`), undefined);
    for (const forbidden of ['owner', 'runId', 'signal']) {
      assert.equal((await f.host(action, {jobId: 'job-a', generation: 'generation-a', [forbidden]: 'forged'})).ok, false);
    }
    assert.equal((await f.host(action, {jobId: 'job-a'})).ok, false);
  }
  for (const forbidden of ['projectId', 'owner', 'runId', 'signal', 'replacementDocumentId'])
    await assert.rejects(f.get('research_literature_status').invoke({[forbidden]: 'forged'}));
  await assert.rejects(f.get('research_literature_status').invoke({limit: 51}));
  assert.equal(f.calls.length, 0);
});

test('aborted or revoked calls cannot invoke capabilities; generation conflicts and malformed outputs stay errors', async () => {
  const aborted = setup(); aborted.controller.abort(new Error('stopped'));
  await assert.rejects(aborted.get('research_literature_status').invoke({}), /stopped/u);
  assert.equal(aborted.calls.length, 0);
  const revoked = setup(undefined, {assertActive: () => {throw new Error('revoked');}});
  await assert.rejects(revoked.get('research_literature_status').invoke({}), /revoked/u);
  assert.equal(revoked.calls.length, 0);
  const conflict = setup(() => {throw new Error('research_acquisition_generation_conflict');});
  const rejected = await conflict.host('retry', {jobId: 'job-a', generation: 'generation-a'});
  assert.equal(rejected.ok, false);
  assert.equal(conflict.calls.length, 1, 'never blindly replay a stale generation');
  const invalid = setup({jobs: [job({stage: 'invented'})], total: 1, nextOffset: null});
  await assert.rejects(invalid.get('research_literature_status').invoke({}));
});

test('main tool assembly and manifest keep status only; host processing controls are absent', () => {
  const f = setup(), tools = api.createResearchTools({capabilities: f.capabilities, projectId: 'project-a', threadId: 'thread-a',
    runId: 'run-a', signal: f.controller.signal, dispatchStage: async () => assert.fail('unexpected dispatch'),
    dispatchReviewQuery: async () => assert.fail('unexpected review query')});
  const manifestInput = {deleteFileApprovalMode: 'fully_automatic', mcpApprovalMode: 'fully_automatic', mcpServers: [],
    mode: 'chat', requestedCapabilities: {mcpServers: [], skills: []}, selfConfigAvailable: false,
    shellAllowedCommands: undefined, trustedHostAvailable: false, skills: [], workflowHint: null, researchProjectId: 'project-a'};
  const manifest = api.compileRunCapabilityManifest(manifestInput).manifest;
  assert.deepEqual(tools.map(tool => tool.name).sort(), api.RESEARCH_TOOL_DESCRIPTORS.map(tool => tool.name).sort());
  const descriptor = api.RESEARCH_TOOL_DESCRIPTORS.find(tool => tool.name === 'research_literature_status');
  const frozen = manifest.tools.find(tool => tool.modelVisibleName === 'research_literature_status');
  assert.deepEqual(descriptor.executionScopes, ['main']);
  assert.equal(descriptor.effectClass, 'none');
  assert.deepEqual(frozen.executionScopes, ['main']);
  for (const name of ['research_retry_literature_processing', 'research_cancel_literature_processing']) {
    assert.equal(tools.some(tool => tool.name === name), false);
    assert.equal(manifest.tools.some(tool => tool.modelVisibleName === name), false);
  }
  assert.equal(api.compileRunCapabilityManifest({...manifestInput, researchProjectId: null}).manifest.tools
    .some(tool => tool.modelVisibleName === 'research_literature_status'), false);
});

test('literature parameters advertise only real requirements, preserve defaults, and separate search from stored pages', async () => {
  const result = {schemaVersion: 14, ranking: {method: 'rrf', version: 1, k: 60, sourceWeights: []},
    executionId: 'fixture-execution', strategy: null, searchId: 'fixture-search',
    createdAt: '2026-11-19T00:00:00.000Z', expiresAt: '2026-11-26T00:00:00.000Z',
    status: 'complete', candidates: [], sources: [], truncated: false, warnings: [], total: 0, nextOffset: null};
  const f = setup(result);
  const parameters = name => convertToOpenAITool(f.get(name)).function.parameters;
  assert.deepEqual(parameters(names.search).required, ['query']);
  assert.equal(parameters(names.search).properties.limit.default, 10);
  assert.equal(parameters(names.search).properties.maxPages.default, 1);
  assert.deepEqual(parameters(names.read).required, ['searchId']);
  assert.match(parameters(names.read).properties.offset.description, /nextOffset/u);
  assert.deepEqual(parameters(names.add).required, ['entries', 'requestId']);
  await assert.rejects(f.get(names.search).invoke({query: 'paper', yearFrom: 2025, yearTo: 2024}));
  assert.equal(f.calls.length, 0);
  assert.equal((await f.get(names.search).invoke({query: 'paper'})).searchId, result.searchId);
  assert.deepEqual(f.calls[0].args, ['research.literature.search', {query: 'paper', limit: 10, maxPages: 1}]);
  assert.equal((await f.get(names.read).invoke({searchId: result.searchId})).nextOffset, null);
  assert.deepEqual(f.calls[1].args, ['research.literature.getSearch', {searchId: result.searchId, offset: 0, limit: 10}]);
});
