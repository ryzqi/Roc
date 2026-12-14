import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {DynamicStructuredTool} from '@langchain/core/tools';
import {ToolMessage} from '@langchain/core/messages';
import {z} from 'zod';

let directory, api;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/research-batch-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './src/main/plugins/agent/research-batch-tools';
    export {createResearchTools, RESEARCH_TOOL_DESCRIPTORS} from './src/main/plugins/agent/research-tools';
    export {literatureContext} from './src/main/services/literature-context';
    export {RunUsageLedger} from './src/main/services/deep-agent/run-usage-ledger';
    export {hashToolInput} from './src/main/services/deep-agent/tool-effect-store';
    export {createToolCatalog} from './src/main/services/deep-agent/tools/catalog';
    export {describeCatalogTool} from './src/main/services/deep-agent/tools/runtime-catalog';
    export {createToolRolePolicy, createToolRoleReceipt} from './src/main/services/deep-agent/tools/roles';
    export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', loader: {'.md': 'text'}, logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

const time = '2026-12-08T00:00:00.000Z', H = 'a'.repeat(64);
const trustedContext = {projectId: 'project', runId: 'run', threadId: 'thread'};
const artifactOperation = (artifactId = 'artifact', rest = {}) => ({kind: 'artifact_read', artifactId, ...rest});
const contractFor = (name, overrides = {}) => ({
  canonicalIdentity: `research:${name}`, toolVersion: 'roc-research-tool-v1', modelVisibleName: name,
  provenance: {kind: 'builtin', source: 'roc'}, executionScopes: ['main', 'subagent'],
  riskLevel: 'low', effectClass: 'none', approvalPolicy: {kind: 'none'},
  idempotencyStrategy: 'none', reconcileStrategy: 'none', resourceScope: 'app', ...overrides
});
function observer() {
  const starts = [], finishes = [];
  return {starts, finishes, start(value) {starts.push(value);}, finish(observation, receipt) {finishes.push({observation, receipt});}};
}
function fakeRead(name, invoke = async () => ({ok: true})) {
  return new DynamicStructuredTool({name, description: 'Controlled batch read fixture',
    schema: z.record(z.string(), z.unknown()), func: (args, _manager, config) => invoke(args, config)});
}
function fixture(overrides = {}) {
  const controller = new AbortController();
  const recorder = observer();
  const actual = overrides.authorizedTools ?? [fakeRead('research_read_artifact')];
  const input = {authorizedTools: actual, contracts: actual.map(value => contractFor(value.name)),
    scope: 'main', context: trustedContext, signal: controller.signal, observer: recorder, ...overrides};
  return {batch: api.createResearchBatchReadTool(input), input, controller, recorder};
}
function realTools(respond, controller = new AbortController()) {
  const calls = [];
  const capabilities = {invoke: async (name, request, signal) => {
    const context = name.startsWith('research.library.') ? api.literatureContext() : undefined;
    calls.push({name, request, signal, context});
    return respond(name, request, signal);
  }};
  const tools = api.createResearchTools({capabilities, ...trustedContext, signal: controller.signal,
    dispatchStage: () => assert.fail('batch must not dispatch stages'),
    dispatchReviewQuery: () => assert.fail('batch must not dispatch reviews')});
  const contracts = tools.map(value => {
    const descriptor = api.RESEARCH_TOOL_DESCRIPTORS.find(candidate => candidate.name === value.name);
    assert.ok(descriptor);
    return contractFor(value.name, {effectClass: descriptor.effectClass,
      executionScopes: descriptor.executionScopes, resourceScope: descriptor.scope,
      idempotencyStrategy: descriptor.effectClass === 'none' ? 'none' : 'tool_call',
      reconcileStrategy: descriptor.effectClass === 'none' ? 'none' : 'retry_safe'});
  });
  return {tools, calls, contracts, controller, get: name => tools.find(candidate => candidate.name === name)};
}

test('dispatches through actual consolidated literature, artifact and Wiki tools with trusted context and paging', async () => {
  const acquisition = {jobs: [{id: 'job', projectId: 'project', libraryItemId: 'paper', title: 'Paper', generation: 'g',
    stage: 'index', status: 'blocked', attempts: 1, nextRetryAt: null, documentId: 'document', receipt: null,
    errorCode: 'embedding_unavailable', updatedAt: time}], total: 3, nextOffset: 2};
  const metadata = {operationId: 'import', requestId: 'request', status: 'completed', acquisitionBatchId: 'batch',
    processingQueued: 3, destinationProjectId: 'project', requestedCount: 3, processedCount: 3,
    counts: {created: 3, linked: 0, alreadyPresent: 0, skippedArchived: 0, failed: 0, cancelled: 0, notProcessed: 0},
    items: [], nextOffset: null};
  const section = {page: {id: 'wiki', projectId: 'project', title: 'Wiki', kind: 'topic', revision: 7, updatedAt: time, job: null}, basisDigest: H,
    section: {id: 'section', title: 'Section', body: 'Original derived text', evidenceIds: ['source'], claimIds: [], links: [],
      owner: 'assistant', status: 'current', dependencies: []}, nextOffset: 300};
  const real = realTools((name, request) => {
    switch (name) {
      case 'research.library.listAcquisition': return acquisition;
      case 'research.library.getImportOperation': return metadata;
      case 'research.artifacts.get': return {id: request.id, projectId: 'project', stage: 'reading',
        kind: 'reading_notes', title: 'Notes', status: 'draft', path: 'notes.md', updatedAt: time};
      case 'research.artifacts.content': return {output: {title: 'Notes', verdict: 'ready', markdown: 'abcd🧪ghij', claims: [], sections: []}};
      case 'research.wiki.section': return section;
      default: assert.fail(`unexpected capability ${name}`);
    }
  });
  const {batch, recorder} = fixture({authorizedTools: real.tools, contracts: real.contracts, signal: real.controller.signal});
  const result = await batch.invoke({operations: [
    {kind: 'literature_status', metadataImport: {requestId: 'request'}, processing: {offset: 1, limit: 1}},
    artifactOperation('notes', {markdownOffset: 2, markdownLimit: 3, claimsLimit: 2}),
    {kind: 'wiki_read_section', pageId: 'wiki', sectionId: 'section', expectedRevision: 7, offset: 100, maxChars: 200}
  ]});
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.deepEqual(api.researchBatchReadOutputSchema.parse(result), result);
  assert.equal(result.statusScope, 'read_operations');
  assert.deepEqual(result.results.map(value => value.status), ['completed', 'completed', 'completed']);
  assert.equal(result.results[0].data.metadataImport.status, 'completed');
  assert.equal(result.results[0].data.indexing[0].status, 'blocked');
  assert.equal(result.results[0].data.parsing[0].status, 'unknown');
  assert.equal(result.results[0].data.processing.nextOffset, 2);
  assert.equal(result.results[1].data.markdown, 'cd');
  assert.equal(result.results[1].data.nextMarkdownOffset, 4);
  assert.deepEqual(result.results[2].data, section);
  assert.deepEqual(real.calls.map(value => value.name), ['research.library.getImportOperation',
    'research.library.listAcquisition', 'research.artifacts.get', 'research.artifacts.content', 'research.wiki.section']);
  assert.deepEqual(real.calls[1].request, {projectId: 'project', destination: 'current_project',
    operationId: 'batch', offset: 1, limit: 1});
  assert.equal(real.calls[0].context.runId, 'run');
  assert.equal(real.calls[0].context.owner, 'thread:thread');
  assert.equal(real.calls.at(-1).request.projectId, 'project');
  assert.equal(real.calls.at(-1).request.expectedRevision, 7);
  assert.equal(recorder.finishes.length, 3);
  assert.equal(new Set(result.results.map(value => value.receipt.callId)).size, 3);
  assert.ok(result.results.every(value => value.receipt.execution === 'settled' && /^[a-f0-9]{64}$/.test(value.receipt.outputHash)));
  const next = await batch.invoke({operations: [artifactOperation('notes', {markdownOffset: result.results[1].data.nextMarkdownOffset})]});
  assert.equal(next.results[0].data.markdown, '🧪ghij');
  assert.equal(next.results[0].data.nextMarkdownOffset, null);
});

test('Wiki section batches bind the authorized consolidated reader and preserve exact legacy bindings', async () => {
  const section = {page: {id: 'wiki', projectId: 'project', title: 'Wiki', kind: 'topic', revision: 7, updatedAt: time, job: null}, basisDigest: H,
    section: {id: 'section', title: 'Section', body: 'Original derived text', evidenceIds: [], claimIds: [], links: [],
      owner: 'assistant', status: 'current', dependencies: []}, nextOffset: null};
  const real = realTools((name, request) => {
    assert.equal(name, 'research.wiki.section');
    assert.deepEqual(request, {projectId: 'project', pageId: 'wiki', sectionId: 'section', expectedRevision: 7, offset: 0, maxChars: 3000});
    return section;
  });
  const canonical = real.get('research_wiki_read_content'), legacy = real.get('research_wiki_read_section');
  const operation = {kind: 'wiki_read_section', pageId: 'wiki', sectionId: 'section', expectedRevision: 7};
  for (const authorizedTools of [[canonical], [canonical, legacy]]) {
    const {batch, recorder} = fixture({authorizedTools});
    const result = await batch.invoke({operations: [operation]});
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(api.researchBatchReadOutputSchema.parse(result), result);
    const toolName = authorizedTools.length === 1 ? canonical.name : legacy.name;
    assert.deepEqual(result.results[0].data, toolName === canonical.name ? {view: 'section', data: section} : section);
    const args = {pageId: 'wiki', sectionId: 'section', expectedRevision: 7, offset: 0, maxChars: 3000,
      ...(toolName === canonical.name ? {view: 'section'} : {})};
    assert.equal(result.results[0].receipt.toolName, toolName);
    assert.equal(recorder.starts[0].inputHash, api.hashToolInput({name: toolName, args}));
  }
  for (const overrides of [
    {authorizedTools: [canonical], contracts: []},
    {authorizedTools: [], contracts: [contractFor(canonical.name)]},
    {authorizedTools: [canonical], contracts: [contractFor(legacy.name), contractFor(canonical.name)]}
  ]) {
    const {batch} = fixture(overrides);
    const result = await batch.invoke({operations: [operation]});
    assert.equal(result.results[0].status, 'denied');
    assert.equal(result.results[0].receipt.execution, 'not_started');
  }
  assert.equal(real.calls.length, 2);
});

test('strict union rejects arbitrary tools, cross-kind fields, identity overrides and invalid nested selectors before dispatch', async () => {
  const {batch, recorder} = fixture();
  const invalid = [
    {kind: 'execute', name: 'run_command', args: {command: 'pwd'}},
    artifactOperation('a', {searchId: 'scientific'}), artifactOperation('a', {projectId: 'other'}),
    artifactOperation('a', {runId: 'other'}), artifactOperation('a', {threadId: 'other'}),
    artifactOperation('a', {markdownLimit: 12_001}),
    {kind: 'scientific_context', searchId: 's', contextId: 'c'},
    {kind: 'scientific_context', searchId: 's', budget: {maxTokens: 64_001}},
    {kind: 'literature_status', processing: {projectId: 'other'}},
    {kind: 'literature_status', processing: {runId: 'other'}},
    {kind: 'literature_status', metadataImport: {operationId: 'op', requestId: 'req'}},
    {kind: 'literature_status', metadataImport: {requestId: 'req'}, processing: {operationId: 'other'}},
    {kind: 'literature_status', metadataImport: {requestId: 'req'}, processing: {destination: 'library_only'}},
    {kind: 'wiki_read_section', pageId: 'p', sectionId: 's'},
    {kind: 'wiki_read_section', pageId: 'p', sectionId: 's', expectedRevision: 0}
  ];
  for (const operation of invalid) await assert.rejects(batch.invoke({operations: [operation]}), /schema/i);
  for (const extra of [{projectId: 'other'}, {runId: 'other'}, {toolName: 'run_command'}, {budget: {maxOutputBytes: 1_000_000}}]) {
    await assert.rejects(batch.invoke({operations: [artifactOperation()], ...extra}), /schema/i);
  }
  await assert.rejects(batch.invoke({operations: []}), /schema/i);
  await assert.rejects(batch.invoke({operations: Array.from({length: 9}, () => artifactOperation())}), /schema/i);
  assert.equal(recorder.starts.length, 0);
});

test('per-operation authorization intersects actual allowed instances and frozen contracts with role scope', async () => {
  let dispatched = 0;
  const target = fakeRead('research_read_artifact', async () => {dispatched++; return 'read';});
  for (const overrides of [
    {contracts: []}, {authorizedTools: []},
    {scope: 'subagent', contracts: [contractFor(target.name, {executionScopes: ['main']})]},
    {contracts: [contractFor(target.name, {effectClass: 'workspace_mutation'})]},
    {contracts: [contractFor(target.name, {effectClass: 'external_call'})]},
    {contracts: [contractFor(target.name, {approvalPolicy: {kind: 'required', allowedDecisions: ['approve']}})]},
    {contracts: [contractFor(target.name, {approvalPolicy: {kind: 'native_dialog'}})]},
    {contracts: [contractFor(target.name, {canonicalIdentity: 'builtin:run_command'})]},
    {contracts: [contractFor(target.name, {provenance: {kind: 'mcp', serverId: 'unapproved'}})]},
    {contracts: [contractFor(target.name, {idempotencyStrategy: 'tool_call'})]}
  ]) {
    const {batch, recorder} = fixture({authorizedTools: [target], ...overrides});
    const result = await batch.invoke({operations: [artifactOperation()]});
    assert.equal(result.status, 'failed');
    assert.equal(result.results[0].status, 'denied');
    assert.equal(result.results[0].receipt.execution, 'not_started');
    assert.equal(recorder.finishes.length, 1);
  }
  assert.equal(dispatched, 0);
  const {batch} = fixture({authorizedTools: [target]});
  const result = await batch.invoke({operations: [{kind: 'literature_status'}, artifactOperation()]});
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.results.map(value => value.status), ['denied', 'completed']);
  assert.equal(dispatched, 1);
});

test('contract snapshots resist later caller mutation and runtime identity changes are denied', async () => {
  const target = fakeRead('research_read_artifact');
  const contract = contractFor(target.name, {executionScopes: ['main']});
  const context = {...trustedContext};
  const {batch, recorder} = fixture({authorizedTools: [target], contracts: [contract], scope: 'subagent', context});
  contract.executionScopes.push('subagent');
  context.runId = 'changed';
  const result = await batch.invoke({operations: [artifactOperation()]});
  assert.equal(result.results[0].status, 'denied');
  assert.equal(recorder.starts[0].context.runId, 'run');
  assert.deepEqual(recorder.starts[0].contract.executionScopes, ['main']);
  const second = fixture({authorizedTools: [target]}).batch;
  target.name = 'research_save_artifact';
  assert.equal((await second.invoke({operations: [artifactOperation()]})).results[0].receipt.errorCode,
    'research_batch_read_identity_mismatch');
});

test('none reads use the host dispatcher with exact authorized instances, child arguments and trusted observation', async () => {
  const childCalls = [], dispatches = [];
  const target = fakeRead('research_read_artifact', async (args, config) => {
    childCalls.push({args, config}); return {artifactId: args.artifactId};
  });
  const {batch} = fixture({authorizedTools: [target], scope: 'subagent', dispatchRead: async request => {
    dispatches.push(request);
    assert.equal(request.tool, target);
    assert.equal(request.observation.contract.effectClass, 'none');
    assert.ok(Object.isFrozen(request.observation.contract));
    assert.equal(request.observation.scope, 'subagent');
    assert.deepEqual(request.observation.context, trustedContext);
    assert.equal(request.observation.parentToolCallId, 'read-parent');
    assert.equal(request.config.toolCall.name, target.name);
    assert.equal(request.config.toolCall.id, request.observation.callId);
    assert.equal(request.config.runId, undefined);
    assert.deepEqual(request.config.toolCall.args, request.args);
    assert.ok(request.config.signal instanceof AbortSignal);
    assert.deepEqual(request.args, {artifactId: 'notes', markdownLimit: 12});
    return request.tool.invoke(request.args, request.config);
  }, dispatchWithEffects: async () => assert.fail('none reads must not enter effect dispatch')});
  const message = await batch.invoke({type: 'tool_call', name: batch.name, id: 'read-parent', args: {
    operations: [artifactOperation('notes', {markdownLimit: 12}), {kind: 'literature_status'}]
  }});
  const result = JSON.parse(message.content);
  assert.deepEqual(result.results.map(value => value.status), ['completed', 'denied']);
  assert.deepEqual(result.results[0].data, {artifactId: 'notes'});
  assert.equal(dispatches.length, 1, 'missing authorized tools never reach the host dispatcher');
  assert.equal(childCalls.length, 1);
  assert.deepEqual(childCalls[0].args, dispatches[0].args);
  assert.equal(childCalls[0].config.signal, dispatches[0].config.signal);
});

test('network reads cannot bypass the host Effect Store dispatch path', async () => {
  let calls = 0, effectCalls = 0;
  const target = fakeRead('research_read_artifact', async () => {calls++; return {ok: true};});
  const contracts = [contractFor(target.name, {effectClass: 'network_read', idempotencyStrategy: 'tool_call', reconcileStrategy: 'retry_safe'})];
  const denied = fixture({authorizedTools: [target], contracts});
  const blocked = await denied.batch.invoke({operations: [artifactOperation()]});
  assert.equal(blocked.results[0].receipt.errorCode, 'research_batch_read_effect_dispatcher_required');
  assert.equal(calls, 0);
  const {batch} = fixture({authorizedTools: [target], contracts,
    dispatchRead: async () => assert.fail('network reads cannot use none dispatch'), dispatchWithEffects: async request => {
    effectCalls++;
    assert.equal(request.tool, target);
    assert.equal(request.observation.contract.effectClass, 'network_read');
    assert.equal(request.config.toolCall.id, request.observation.callId);
    return request.tool.invoke(request.args, request.config);
  }});
  assert.equal((await batch.invoke({operations: [artifactOperation()]})).status, 'completed');
  assert.equal(effectCalls, 1);
  assert.equal(calls, 1);
  const readOnlyDispatch = fixture({authorizedTools: [target], contracts,
    dispatchRead: async () => assert.fail('none dispatcher cannot stand in for the effect dispatcher')});
  assert.equal((await readOnlyDispatch.batch.invoke({operations: [artifactOperation()]})).results[0].receipt.errorCode,
    'research_batch_read_effect_dispatcher_required');
  const malformed = fixture({authorizedTools: [target], contracts: [contractFor(target.name, {effectClass: 'network_read'})],
    dispatchWithEffects: async () => assert.fail('invalid contract must not dispatch')});
  assert.equal((await malformed.batch.invoke({operations: [artifactOperation()]})).results[0].receipt.errorCode,
    'research_batch_read_contract_invalid');
});

test('individual read failures keep successful siblings and omit untrusted error content', async () => {
  const target = fakeRead('research_read_artifact', async ({artifactId}) => {
    if (artifactId === 'missing') throw new Error('research_artifact_not_found');
    if (artifactId === 'secret') throw new Error('URL credentials: token=private-value');
    return {artifactId};
  });
  const {batch, recorder} = fixture({authorizedTools: [target]});
  const result = await batch.invoke({operations: [artifactOperation('ok'), artifactOperation('missing'),
    artifactOperation('secret'), artifactOperation('next')]});
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.results.map(value => value.status), ['completed', 'failed', 'failed', 'completed']);
  assert.deepEqual(api.researchBatchReadOutputSchema.parse(result), result);
  assert.equal(result.results[1].receipt.errorCode, 'research_artifact_not_found');
  assert.equal(result.results[2].receipt.errorCode, 'research_batch_read_child_failed');
  assert.equal(JSON.stringify(result).includes('URL credentials:'), false);
  assert.equal(recorder.finishes.length, 4);
});

test('preserves child ToolMessage error status and correlates a real parent tool call', async () => {
  const target = fakeRead('research_read_artifact', async (_args, config) => new ToolMessage({
    name: 'research_read_artifact', tool_call_id: config.toolCall.id, content: 'not readable', status: 'error'}));
  const {batch, recorder} = fixture({authorizedTools: [target]});
  const message = await batch.invoke({type: 'tool_call', id: 'parent', name: api.RESEARCH_BATCH_READ_TOOL_NAME,
    args: {operations: [artifactOperation()]}});
  assert.ok(ToolMessage.isInstance(message));
  const result = JSON.parse(message.content);
  assert.equal(result.results[0].status, 'failed');
  assert.equal(result.results[0].receipt.errorCode, 'research_batch_read_child_tool_error');
  assert.equal(recorder.starts[0].parentToolCallId, 'parent');
  assert.notEqual(result.results[0].receipt.callId, 'parent');
});

test('cooperative cancellation reaches the child signal, preserves partial output and stops scheduling', async () => {
  const started = Promise.withResolvers();
  let childSignal, stopped = false;
  const calls = [];
  const target = fakeRead('research_read_artifact', async ({artifactId}, config) => {
    calls.push(artifactId);
    if (artifactId !== 'wait') return {artifactId};
    childSignal = config.signal;
    started.resolve();
    await new Promise((_resolve, reject) => config.signal.addEventListener('abort', () => {
      stopped = true; reject(config.signal.reason);
    }, {once: true}));
  });
  const {batch, recorder} = fixture({authorizedTools: [target]});
  const controller = new AbortController();
  const pending = batch.invoke({operations: [artifactOperation('ok'), artifactOperation('wait'), artifactOperation('never')]},
    {signal: controller.signal});
  await started.promise;
  controller.abort();
  const result = await pending;
  assert.equal(result.status, 'partial');
  assert.equal(result.stopReason, 'cancelled');
  assert.deepEqual(result.results.map(value => value.status), ['completed', 'cancelled', 'skipped']);
  assert.equal(childSignal.aborted, true);
  assert.equal(stopped, true);
  assert.equal(result.results[1].receipt.execution, 'unknown');
  assert.equal(result.results[1].receipt.cancellationRequested, true);
  assert.deepEqual(calls, ['ok', 'wait']);
  assert.equal(recorder.finishes.length, 3);
});

test('pre-cancelled batches record every operation as not started', async () => {
  let calls = 0;
  const {batch, controller, recorder} = fixture({authorizedTools: [fakeRead('research_read_artifact', async () => {calls++;})]});
  controller.abort();
  const result = await batch.invoke({operations: [artifactOperation(), artifactOperation()]});
  assert.equal(result.status, 'cancelled');
  assert.equal(calls, 0);
  assert.ok(result.results.every(value => value.receipt.execution === 'not_started'));
  assert.equal(recorder.finishes.length, 2);
});

test('timeout bounds waiting on non-cooperative work, reports unknown and consumes late rejection', async () => {
  const pendingRead = Promise.withResolvers();
  let calls = 0, childSignal;
  const {batch, recorder} = fixture({authorizedTools: [fakeRead('research_read_artifact', async (_args, config) => {
    calls++; childSignal = config.signal; return pendingRead.promise;
  })], limits: {operationTimeoutMs: 15}});
  const result = await batch.invoke({operations: [artifactOperation(), artifactOperation('never')]});
  assert.equal(result.status, 'timed_out');
  assert.deepEqual(result.results.map(value => value.status), ['timed_out', 'skipped']);
  assert.deepEqual(api.researchBatchReadOutputSchema.parse(result), result);
  assert.equal(result.results[0].receipt.execution, 'unknown');
  assert.equal(childSignal.aborted, true);
  assert.equal(calls, 1);
  const receipt = {...result.results[0].receipt};
  pendingRead.reject(new Error('late failure'));
  await delay(0);
  assert.deepEqual(result.results[0].receipt, receipt);
  assert.equal(recorder.finishes.length, 2);
});

test('declared output metadata and examples describe completed, partial and unknown read outcomes', () => {
  for (const maxOperations of [1, 8]) {
    const {batch} = fixture({limits: {maxOperations}});
    const metadata = batch.metadata;
    assert.equal(metadata.modelMetadataSource, 'roc');
    assert.equal(metadata.outputSchema.type, 'object');
    assert.equal(metadata.outputSchema.additionalProperties, false);
    assert.deepEqual(new Set(metadata.outputSchema.required),
      new Set(['batchId', 'status', 'statusScope', 'stopReason', 'results']));
    assert.equal(metadata.outputSchema.properties.results.items.properties.receipt.type, 'object');
    const examples = metadata.toolCatalog.exemplars;
    assert.equal(examples.length, maxOperations === 1 ? 2 : 3);
    assert.deepEqual(metadata.outputSchema.examples, examples.map(example => example.output));
    for (const example of examples) {
      assert.ok(example.source.includes('research-batch-tools.test.mjs'));
      assert.equal(batch.schema.safeParse(example.input).success, true);
      assert.deepEqual(api.researchBatchReadOutputSchema.parse(example.output), example.output);
      assert.equal(example.output.results.length, example.input.operations.length);
      for (const child of example.output.results) {
        assert.deepEqual(api.researchBatchReadReceiptSchema.parse(child.receipt), child.receipt);
        if (child.status === 'completed') {
          assert.equal(child.receipt.outputHash, api.hashToolInput(child.data));
          assert.equal(child.receipt.outputBytes, Buffer.byteLength(JSON.stringify(child.data), 'utf8'));
        }
      }
    }
    const catalog = api.createToolCatalog({tools: [contractFor(batch.name)]}, [batch]);
    const descriptor = catalog.descriptors[0];
    assert.equal(descriptor.outputContract.status, 'declared');
    assert.equal(descriptor.outputContract.source, 'runtime.metadata.outputSchema');
    assert.match(descriptor.outputContract.hash, /^[a-f0-9]{64}$/);
    assert.equal(descriptor.outputContract.version, `tool-schema-v1:${descriptor.outputContract.hash}`);
    assert.equal(catalog.cards[0].outputSchemaHash, descriptor.outputContract.hash);
    assert.equal(descriptor.domain, 'research');
    assert.deepEqual(descriptor.exemplars, examples.map(({source, input}) => ({source, input})));
    assert.deepEqual(descriptor.outputContract.schema.examples, metadata.outputSchema.examples);
    assert.equal(api.createToolCatalog({tools: [contractFor(batch.name)]}, [batch]).catalogVersion, catalog.catalogVersion);
  }
  const {batch} = fixture();
  const [completed, partial, unknown] = batch.metadata.outputSchema.examples;
  for (const value of [
    {...partial, status: 'completed'}, {...completed, stopReason: 'time_budget'},
    {...completed, results: [{...completed.results[0], index: 1}]},
    {...completed, results: [{...completed.results[0], receipt: {...completed.results[0].receipt, callId: 'unrelated'}}]},
    {...completed, results: [{...completed.results[0], receipt: {...completed.results[0].receipt, status: 'failed'}}]},
    {...unknown, results: [{...unknown.results[0], receipt: {...unknown.results[0].receipt, execution: 'settled'}}]},
    {...unknown, results: [{...unknown.results[0], data: {fake: 'success'}}]},
    {...unknown, results: [{...unknown.results[0], receipt: {...unknown.results[0].receipt, outputBytes: 0}}]}
  ]) assert.equal(api.researchBatchReadOutputSchema.safeParse(value).success, false);
});

test('whole-batch time budget ends before a larger operation budget and can be lowered by caller', async () => {
  const pendingRead = Promise.withResolvers();
  const {batch} = fixture({authorizedTools: [fakeRead('research_read_artifact', async () => pendingRead.promise)],
    limits: {operationTimeoutMs: 200, timeoutMs: 200}});
  const result = await batch.invoke({operations: [artifactOperation()], budget: {timeoutMs: 10}});
  assert.equal(result.status, 'timed_out');
  pendingRead.resolve({late: true});
  await assert.rejects(batch.invoke({operations: [artifactOperation()], budget: {timeoutMs: 201}}), /schema/i);
});

test('a real host-dispatched read retains its full promise after batch timeout while its receipt remains unknown', async () => {
  const pending = Promise.withResolvers(), lateRead = Promise.withResolvers();
  const hostSignal = new AbortController().signal, retainedReads = [], dispatches = [];
  let activeReads = 0, settledReads = 0;
  const real = realTools(async (name, request) => {
    if (name === 'research.artifacts.get') {
      if (request.id === 'slow') await pending.promise;
      return {id: request.id, projectId: 'project', stage: 'reading', kind: 'reading_notes', title: 'Notes', status: 'draft', path: 'notes.md', updatedAt: time};
    }
    if (name === 'research.artifacts.content') {
      if (request.artifactId === 'slow') lateRead.resolve();
      return {output: {title: 'Notes', verdict: 'ready', markdown: 'Observed content', claims: [], sections: []}};
    }
    assert.fail(`unexpected capability ${name}`);
  });
  const {batch, recorder} = fixture({authorizedTools: real.tools, contracts: real.contracts,
    signal: real.controller.signal, limits: {operationTimeoutMs: 15}, dispatchRead: request => {
      dispatches.push(request);
      activeReads++;
      const running = request.tool.invoke(request.args, {...request.config, signal: hostSignal}).finally(() => {
        activeReads--; settledReads++;
      });
      retainedReads.push(running);
      return running;
    }});
  try {
    const result = await batch.invoke({operations: [artifactOperation('ok'), artifactOperation('slow'), artifactOperation('never')]});
    assert.equal(result.status, 'partial');
    assert.equal(result.stopReason, 'time_budget');
    assert.deepEqual(result.results.map(value => value.status), ['completed', 'timed_out', 'skipped']);
    assert.equal(result.results[1].receipt.execution, 'unknown');
    assert.equal(result.results[1].receipt.cancellationRequested, true);
    assert.equal(result.results[2].receipt.execution, 'not_started');
    assert.equal(result.results[2].receipt.outputBytes, null);
    assert.equal(result.results[2].receipt.outputHash, null);
    assert.equal(dispatches.length, 2);
    assert.equal(dispatches[1].config.signal.aborted, true, 'the bounded batch wait still requests cancellation');
    assert.equal(hostSignal.aborted, false, 'the host keeps invoke from racing the batch signal');
    assert.equal(activeReads, 1, 'the complete promise remains available to host resource guards and run drain');
    assert.equal(settledReads, 1);
    assert.ok(real.calls.every(value => value.signal === real.controller.signal));
    assert.equal(real.controller.signal.aborted, false, 'the existing factory captures the shared run signal');
    assert.deepEqual(real.calls.map(value => value.request.id ?? value.request.artifactId), ['ok', 'ok', 'slow']);
    const snapshot = JSON.stringify(result), finishes = [...recorder.finishes];
    pending.resolve();
    await lateRead.promise;
    await Promise.all(retainedReads);
    assert.equal(activeReads, 0);
    assert.equal(settledReads, 2);
    assert.deepEqual(real.calls.map(value => value.request.id ?? value.request.artifactId), ['ok', 'ok', 'slow', 'slow']);
    assert.equal(JSON.stringify(result), snapshot, 'late success cannot convert unknown into completed');
    assert.deepEqual(recorder.finishes, finishes, 'late success cannot settle a receipt twice');
  } finally {pending.resolve(); await Promise.allSettled(retainedReads);}
});

test('output limits preserve receipts and UTF-8 accounting without truncating scientific content into a success', async () => {
  const {batch} = fixture({authorizedTools: [fakeRead('research_read_artifact', async ({artifactId}) =>
    ({text: artifactId === 'large' ? '科'.repeat(100) : 'ok'}))], limits: {maxOperationOutputBytes: 100}});
  const result = await batch.invoke({operations: [artifactOperation('large'), artifactOperation('small')]});
  assert.equal(result.status, 'partial');
  assert.equal(result.results[0].status, 'output_limit');
  assert.equal(result.results[0].data, null);
  assert.equal(result.results[0].receipt.outputBytes, Buffer.byteLength(JSON.stringify({text: '科'.repeat(100)})));
  assert.ok(result.results[0].receipt.outputHash);
  assert.equal(result.results[1].data.text, 'ok');
});

test('content and artifact share an exact encoded byte boundary and the hash describes the returned snapshot', async () => {
  const content = {markdown: '科😀\n"\\'}, artifact = {recordedAt: new Date(time), sourceId: 'source'};
  const returned = {content, artifact: {...artifact, recordedAt: time}};
  const bytes = Buffer.byteLength(JSON.stringify(returned), 'utf8');
  for (const maximum of [bytes, bytes - 1]) {
    const {batch, recorder} = fixture({authorizedTools: [fakeRead('research_read_artifact', async (_args, config) =>
      new ToolMessage({content: JSON.stringify(content), artifact, tool_call_id: config.toolCall.id}))],
      limits: {maxOperationOutputBytes: maximum}});
    const message = await batch.invoke({type: 'tool_call', id: 'output-parent', name: api.RESEARCH_BATCH_READ_TOOL_NAME,
      args: {operations: [artifactOperation()]}});
    const result = JSON.parse(message.content), child = result.results[0];
    assert.equal(child.receipt.outputBytes, bytes);
    assert.equal(child.receipt.outputHash, api.hashToolInput(returned));
    assert.equal(child.receipt.execution, 'settled');
    assert.equal(result.stopReason, null, 'an operation limit does not consume the whole batch budget');
    assert.equal(result.results.length, 1);
    assert.deepEqual(recorder.finishes[0].receipt, child.receipt);
    if (maximum === bytes) {
      assert.equal(result.status, 'completed');
      assert.equal(child.status, 'completed');
      assert.deepEqual(child.data, returned);
      assert.equal(Buffer.byteLength(JSON.stringify(child.data), 'utf8'), bytes);
    } else {
      assert.equal(result.status, 'failed');
      assert.equal(child.status, 'output_limit');
      assert.equal(child.receipt.errorCode, 'research_batch_read_output_limit');
      assert.equal(child.data, null);
    }
  }
});

test('host operation limits reject before reservation and every accepted operation retains a result and receipt', async () => {
  for (const maximum of [2, 16]) {
    const calls = [];
    const {batch, recorder} = fixture({authorizedTools: [fakeRead('research_read_artifact', async ({artifactId}) => {
      calls.push(artifactId);
      if (artifactId === 'fail') throw new Error('research_artifact_not_found');
      return {markdown: artifactId === 'large' ? '科'.repeat(50) : 'read'};
    })], limits: {maxOperations: maximum, maxOperationOutputBytes: 64}});
    await assert.rejects(batch.invoke({operations: Array.from({length: maximum + 1}, () => artifactOperation())}), /schema/i);
    assert.deepEqual(calls, []);
    assert.deepEqual(recorder.starts, []);
    assert.deepEqual(recorder.finishes, []);
    const choices = [artifactOperation('ok'), artifactOperation('fail'), artifactOperation('large'), {kind: 'literature_status'}];
    const operations = Array.from({length: maximum}, (_, index) => choices[index % choices.length]);
    const maxOutputBytes = 1024 + maximum * 1024 + 256;
    const result = await batch.invoke({operations, budget: {maxOutputBytes}});
    assert.equal(result.status, 'partial');
    assert.equal(result.results.length, maximum);
    assert.equal(recorder.starts.length, maximum);
    assert.equal(recorder.finishes.length, maximum);
    assert.equal(new Set(result.results.map(value => value.receipt.callId)).size, maximum);
    assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= maxOutputBytes);
    result.results.forEach((child, index) => {
      assert.equal(child.index, index);
      assert.equal(child.kind, operations[index].kind);
      assert.equal(child.status, ['completed', 'failed', 'output_limit', 'denied'][index % 4]);
      assert.equal(child.receipt.status, child.status);
      assert.deepEqual(recorder.finishes[index].receipt, child.receipt);
      assert.equal(recorder.starts[index].callId, child.receipt.callId);
      if (child.status !== 'completed') assert.equal(child.data, null);
    });
  }
});

test('total encoded output stays within budget, stops further reads and retains every operation receipt', async () => {
  let calls = 0;
  const {batch} = fixture({authorizedTools: [fakeRead('research_read_artifact', async () => {
    calls++; return {text: 'x'.repeat(1000)};
  })]});
  const result = await batch.invoke({operations: [artifactOperation('a'), artifactOperation('b'), artifactOperation('c')],
    budget: {maxOutputBytes: 5800}});
  assert.equal(result.status, 'partial');
  assert.equal(result.stopReason, 'output_budget');
  assert.deepEqual(result.results.map(value => value.status), ['completed', 'output_limit', 'skipped']);
  assert.equal(calls, 2);
  assert.equal(result.results.length, 3);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 5800);
  await assert.rejects(batch.invoke({operations: Array.from({length: 8}, () => artifactOperation()),
    budget: {maxOutputBytes: 2048}}), /receipt_budget_insufficient/);
});

test('unserializable results fail independently without spending a successful sibling output budget', async () => {
  const cyclic = {}; cyclic.self = cyclic;
  const {batch, recorder} = fixture({authorizedTools: [fakeRead('research_read_artifact', async ({artifactId}, config) =>
    new ToolMessage({content: '{}', tool_call_id: config.toolCall.id,
      artifact: artifactId === 'cycle' ? cyclic : artifactId === 'bigint' ? 1n : {text: 'read'}}))]});
  const result = await batch.invoke({operations: [artifactOperation('cycle'), artifactOperation('bigint'), artifactOperation('ok')],
    budget: {maxOutputBytes: 4200}});
  assert.equal(result.status, 'partial');
  assert.equal(result.stopReason, null);
  assert.deepEqual(result.results.map(value => value.status), ['failed', 'failed', 'completed']);
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 4200);
  assert.equal(recorder.finishes.length, 3);
  for (const child of result.results.slice(0, 2)) {
    assert.equal(child.data, null);
    assert.equal(child.receipt.execution, 'settled');
    assert.equal(child.receipt.outputBytes, null);
    assert.equal(child.receipt.outputHash, null);
  }
  assert.deepEqual(result.results[2].data, {content: {}, artifact: {text: 'read'}});
});

test('observer failures never silently dispatch or lose receipts', async () => {
  let calls = 0;
  const target = fakeRead('research_read_artifact', async () => {calls++; return 'ok';});
  const reserveFailure = fixture({authorizedTools: [target], observer: {
    start: () => {throw new Error('ledger_reserve_failed');}, finish: () => assert.fail('no reservation')
  }});
  await assert.rejects(reserveFailure.batch.invoke({operations: [artifactOperation()]}), /ledger_reserve_failed/);
  assert.equal(calls, 0);
  const settleFailure = fixture({authorizedTools: [target], observer: {
    start: () => {}, finish: () => {throw new Error('ledger_settle_failed');}
  }});
  await assert.rejects(settleFailure.batch.invoke({operations: [artifactOperation(), artifactOperation()]}), /ledger_settle_failed/);
  assert.equal(calls, 1);
});

test('writes child receipts to the actual run usage ledger with distinct calls and unknown timed-out state', async () => {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  db.exec(`INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
    VALUES ('thread','chat','Batch fixture','Read','active','2026-12-08T00:00:00.000Z','2026-12-08T00:00:00.000Z');
    INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
    VALUES ('run','thread',1,'Read','running','2026-12-08T00:00:00.000Z','{}','chat');`);
  const pending = Promise.withResolvers();
  try {
    const ledger = new api.RunUsageLedger(db);
    const target = new DynamicStructuredTool({name: 'research_read_artifact', description: 'Read one artifact',
      schema: z.object({artifactId: z.string().min(1)}).strict(),
      metadata: {modelMetadataSource: 'roc', outputSchema: z.toJSONSchema(z.object({artifactId: z.string()}))},
      func: async ({artifactId}) => artifactId === 'wait' ? pending.promise : {artifactId}});
    const contracts = [contractFor(target.name)];
    const catalog = api.createToolCatalog({tools: contracts}, [target]);
    const policy = api.createToolRolePolicy({tools: contracts}, 'evidence', {catalog});
    const makeRoleReceipt = subagentId => api.createToolRoleReceipt(policy,
      {runId: 'run', subagentId, actualToolNames: [target.name]});
    let roleReceipt = makeRoleReceipt('first-worker');
    const initialRoleReceipt = roleReceipt, describedNames = [];
    let updates = 0;
    const observer = api.createResearchBatchReadUsageObserver({ledger, runId: 'run',
      limits: {policyVersion: 1, contextWindowTokens: 1000, maxOutputTokens: 200},
      usageObserver: {emitStatus: () => {updates++;}}, describeTool(name) {
        describedNames.push(name);
        const described = api.describeCatalogTool(catalog, name, 'role_search_selected');
        return described ? {...described, retrievalScore: 0.92, roleReceipt,
          name: 'fake-name', toolName: 'fake-tool', effectClass: 'workspace_mutation',
          context: {projectId: 'other', runId: 'other'}, callId: 'fake-call', parentTool: 'fake-parent'} : undefined;
      }});
    const {batch} = fixture({observer, scope: 'subagent', authorizedTools: [target], contracts,
      limits: {operationTimeoutMs: 10}});
    const result = await batch.invoke({operations: [artifactOperation('ok'), {kind: 'literature_status'},
      artifactOperation('wait'), artifactOperation('not-started')]});
    const rows = db.prepare('SELECT call_id, kind, input_hash, state, envelope_json FROM agent_calls ORDER BY rowid').all();
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map(value => value.state), ['settled', 'settled', 'unknown', 'settled']);
    assert.ok(rows.every(value => value.kind === 'tool'));
    rows.forEach((row, index) => {
      const envelope = JSON.parse(row.envelope_json);
      assert.equal(envelope.parentTool, 'research_batch_read');
      assert.equal(envelope.operationIndex, index);
      assert.deepEqual(envelope.context, trustedContext);
      assert.equal(envelope.scope, 'subagent');
      assert.equal(envelope.callId, row.call_id);
      assert.equal(envelope.name, result.results[index].receipt.toolName);
      assert.equal(envelope.toolName, result.results[index].receipt.toolName);
      assert.equal(envelope.exposureReason, 'batch_read_child');
      if (index !== 1) {
        const descriptor = catalog.descriptors[0];
        assert.equal(envelope.canonicalToolId, descriptor.id);
        assert.equal(envelope.toolVersion, contracts[0].toolVersion);
        assert.equal(envelope.effectClass, 'none');
        assert.equal(envelope.catalogVersion, catalog.catalogVersion);
        assert.equal(envelope.schemaHash, descriptor.schemaHash);
        assert.equal(envelope.outputSchemaHash, descriptor.outputContract.hash);
        assert.equal(envelope.catalogExposureReason, 'role_search_selected');
        assert.equal(envelope.retrievalScore, 0.92);
        assert.deepEqual(envelope.roleReceipt, initialRoleReceipt);
      } else {
        assert.equal(envelope.canonicalToolId, null);
        assert.equal(envelope.catalogVersion, undefined);
        assert.equal(envelope.roleReceipt, undefined);
      }
      assert.equal(row.call_id, result.results[index].receipt.callId);
      assert.equal(row.input_hash, result.results[index].receipt.inputHash);
      assert.deepEqual(envelope.batchReadReceipt, result.results[index].receipt);
      assert.ok(envelope.settlementReceiptHash);
    });
    assert.equal(updates, 4);
    assert.deepEqual(describedNames, result.results.map(value => value.receipt.toolName));
    const wrongRun = fixture({observer, context: {...trustedContext, runId: 'other'}});
    await assert.rejects(wrongRun.batch.invoke({operations: [artifactOperation()]}), /run_mismatch/);
    roleReceipt = makeRoleReceipt('second-worker');
    const next = await batch.invoke({operations: [artifactOperation('ok')]});
    const nextEnvelope = JSON.parse(db.prepare('SELECT envelope_json FROM agent_calls WHERE call_id = ?')
      .get(next.results[0].receipt.callId).envelope_json);
    assert.deepEqual(nextEnvelope.roleReceipt, roleReceipt, 'host lookup runs per invocation, not once at factory creation');
    assert.notEqual(nextEnvelope.roleReceipt.receiptVersion, initialRoleReceipt.receiptVersion);
    assert.equal(updates, 5);
    const withoutStatusUpdates = fixture({observer: api.createResearchBatchReadUsageObserver({ledger, runId: 'run',
      limits: {policyVersion: 1, contextWindowTokens: 1000, maxOutputTokens: 200}})});
    const noStatus = await withoutStatusUpdates.batch.invoke({operations: [artifactOperation()]});
    const recorded = db.prepare('SELECT state, envelope_json FROM agent_calls WHERE call_id = ?')
      .get(noStatus.results[0].receipt.callId);
    assert.equal(recorded.state, 'settled');
    assert.deepEqual(JSON.parse(recorded.envelope_json).batchReadReceipt, noStatus.results[0].receipt);
    assert.equal(updates, 5, 'optional UI status emission is separate from the mandatory ledger observer');
  } finally {pending.resolve('late'); await delay(0); db.close();}
});

test('trusted catalog identity and role context must match before a child ledger reservation or dispatch', async () => {
  let calls = 0;
  const target = fakeRead('research_read_artifact', async () => {calls++; return {ok: true};});
  const contracts = [contractFor(target.name)];
  const catalog = api.createToolCatalog({tools: contracts}, [target]);
  const described = api.describeCatalogTool(catalog, target.name, 'role_selected');
  const policy = api.createToolRolePolicy({tools: contracts}, 'evidence', {catalog});
  const roleReceipt = api.createToolRoleReceipt(policy, {runId: 'run', subagentId: 'worker', actualToolNames: [target.name]});
  for (const scenario of [
    {description: {...described, canonicalToolId: 'research:another_tool'}, code: /catalog_identity_mismatch/},
    {description: described, contracts: [], code: /catalog_identity_mismatch/},
    {description: {...described, roleReceipt: {...roleReceipt, runId: 'other'}}, code: /role_context_mismatch/},
    {description: {...described, roleReceipt}, scope: 'main', code: /role_context_mismatch/},
    {lookupError: new Error('catalog_lookup_failed'), code: /catalog_lookup_failed/}
  ]) {
    const observer = api.createResearchBatchReadUsageObserver({
      ledger: {reserve: () => assert.fail('metadata mismatch must not reserve'), settle: () => assert.fail('no reservation')},
      runId: 'run', limits: {policyVersion: 1, contextWindowTokens: 1000, maxOutputTokens: 200},
      describeTool(name) {
        assert.equal(name, target.name);
        if (scenario.lookupError) throw scenario.lookupError;
        return scenario.description;
      }
    });
    const {batch} = fixture({observer, scope: scenario.scope ?? 'subagent', authorizedTools: [target],
      contracts: scenario.contracts ?? contracts});
    await assert.rejects(batch.invoke({operations: [artifactOperation()]}), scenario.code);
  }
  assert.equal(calls, 0);
});

test('catalog observations never grant a missing instance, scope, effect or approval permission', async () => {
  let calls = 0;
  const target = fakeRead('research_read_artifact', async () => {calls++; return {ok: true};});
  const catalog = api.createToolCatalog({tools: [contractFor(target.name)]}, [target]);
  const described = api.describeCatalogTool(catalog, target.name, 'search_selected');
  for (const overrides of [
    {authorizedTools: []},
    {scope: 'subagent', contracts: [contractFor(target.name, {executionScopes: ['main']})]},
    {contracts: [contractFor(target.name, {effectClass: 'workspace_mutation'})]},
    {contracts: [contractFor(target.name, {approvalPolicy: {kind: 'required', allowedDecisions: ['approve']}})]}
  ]) {
    const reservations = [], settlements = [];
    const observer = api.createResearchBatchReadUsageObserver({
      ledger: {reserve: (...args) => reservations.push(args), settle: (...args) => settlements.push(args)},
      runId: 'run', limits: {policyVersion: 1, contextWindowTokens: 1000, maxOutputTokens: 200}, describeTool: () => described
    });
    const {batch} = fixture({observer, authorizedTools: [target], contracts: [contractFor(target.name)], ...overrides});
    const result = await batch.invoke({operations: [artifactOperation()]});
    assert.equal(result.results[0].status, 'denied');
    assert.equal(result.results[0].receipt.execution, 'not_started');
    assert.equal(reservations.length, 1);
    assert.equal(settlements.length, 1);
    assert.deepEqual(settlements[0][5].batchReadReceipt, result.results[0].receipt);
  }
  assert.equal(calls, 0);
});

test('uses the original scientific context tool and its search handle store', async () => {
  const plan = {version: 'roc-scientific-query-plan/1', query: 'test', intents: ['overview'],
    scope: {projectId: 'project', selection: 'none', documentIds: [], paperIds: []},
    filters: {dois: [], datasets: [], metrics: [], years: [], sectionRoles: []},
    objects: {tableNumbers: [], figureNumbers: [], equationNumbers: []}, retrievalChannels: ['text'],
    requiresEvidenceChain: true, observation: {ruleIntents: ['overview'], unresolvedIdentifiers: [],
      supplement: 'not_needed', calls: 0, providerId: null, modelId: null}};
  const round = {version: 'roc-scientific-search/1', plan, snapshot: {id: H, generations: []}, channels: [],
    candidates: [], hits: [], ranking: {method: 'rrf', k: 60}};
  const real = realTools((name, request) => {
    if (name === 'research.knowledge.scientificQuery') return {
      version: 'roc-scientific-query/1', query: 'test', projectId: 'project', intent: ['overview'],
      searchSnapshotId: H, retrievalReceiptId: 'receipt', hits: [], sourceRefs: [], rounds: [round],
      legacy: null, degradation: [], stopReason: 'complete', elapsedMs: 0
    };
    if (name === 'research.knowledge.scientificContext') {
      assert.equal(request.search.snapshot.id, H);
      assert.equal(request.search.plan.scope.projectId, 'project');
      return {version: 'roc-scientific-context/1', id: H, snapshotId: H, projectId: 'project', query: 'test',
        selectedCandidateIds: [], budget: request.budget, evidence: [],
        usage: {objects: 0, paragraphs: 0, tokens: 0, images: 0}, omissions: [],
        requestedConditions: {datasets: [], metrics: [], splits: []}, comparisonStatus: 'requires_validation'};
    }
    assert.fail(`unexpected capability ${name}`);
  });
  const search = await real.get('research_search_scientific_knowledge').invoke({query: 'test'});
  const {batch} = fixture({authorizedTools: real.tools, contracts: real.contracts, signal: real.controller.signal});
  const result = await batch.invoke({operations: [
    {kind: 'scientific_context', searchId: search.searchId, budget: {maxTokens: 32}},
    {kind: 'scientific_context', searchId: 'invented'}
  ]});
  assert.equal(result.status, 'partial');
  assert.equal(result.results[0].data.contextId, H);
  assert.equal(result.results[0].data.supportStatus, 'requires_validation');
  assert.equal(result.results[0].data.budget.maxTokens, 32);
  assert.equal(result.results[1].status, 'failed');
  assert.equal(real.calls.filter(value => value.name === 'research.knowledge.scientificContext').length, 1);
});

test('actual artifact project validation remains active inside a batch', async () => {
  const real = realTools(name => {
    assert.equal(name, 'research.artifacts.get');
    return {id: 'foreign', projectId: 'other'};
  });
  const {batch} = fixture({authorizedTools: real.tools, contracts: real.contracts});
  const result = await batch.invoke({operations: [artifactOperation('foreign')]});
  assert.equal(result.results[0].status, 'failed');
  assert.equal(result.results[0].receipt.errorCode, 'research_artifact_project_mismatch');
  assert.equal(real.calls.length, 1);
});

test('factory rejects duplicate bindings, invalid host limits and missing observer', () => {
  const target = fakeRead('research_read_artifact');
  assert.throws(() => fixture({authorizedTools: [target, target]}), /duplicate_tool/);
  assert.throws(() => fixture({contracts: [contractFor(target.name), contractFor(target.name)]}), /duplicate_contract/);
  assert.throws(() => fixture({limits: {maxOperations: 17}}));
  assert.throws(() => fixture({context: {...trustedContext, projectId: ''}}));
  for (const missingObserver of [undefined, null, {}, {start() {}}, {finish() {}}, {start: true, finish() {}}]) {
    assert.throws(() => fixture({observer: missingObserver}), /observer_required/);
  }
});
