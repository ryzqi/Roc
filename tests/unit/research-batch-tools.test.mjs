import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {ToolMessage} from '@langchain/core/messages';

let directory, api;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/research-read-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export {createResearchTools, RESEARCH_TOOL_DESCRIPTORS} from './src/main/plugins/agent/research-tools';
    export {literatureContext} from './src/main/services/literature-context';
    export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
    export {createEffectiveToolPolicy} from './src/main/services/deep-agent/model-tool-exposure';
    export {hashToolInput} from './src/main/services/deep-agent/tool-effect-store';
    export {readToolResultContract} from './src/main/services/deep-agent/tools/definitions/result-contract';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', loader: {'.md': 'text'}, logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

const time = '2026-12-08T00:00:00.000Z', H = 'a'.repeat(64);
const trustedContext = {projectId: 'project', runId: 'run', threadId: 'thread'};
const artifactRequest = (artifactId = 'artifact', rest = {}) => ({view: 'get', artifactId, ...rest});
function manifest() {
  return api.compileRunCapabilityManifest({mode: 'run', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []},
    researchProjectId: 'project'}).manifest;
}
function realTools(respond, controller = new AbortController()) {
  const calls = [];
  const capabilities = {invoke: async (name, request, signal) => {
    const context = name.startsWith('research.library.') ? api.literatureContext() : undefined;
    calls.push({name, request, signal, context});
    return respond(name, request, signal);
  }};
  const tools = api.createResearchTools({capabilities, ...trustedContext, signal: controller.signal,
    dispatchStage: () => assert.fail('readers must not dispatch stages'),
    dispatchReviewQuery: () => assert.fail('readers must not dispatch reviews')});
  return {tools, calls, controller, get: name => {
    const found = tools.find(candidate => candidate.name === name);
    assert.ok(found, `missing production reader ${name}`);
    return found;
  }};
}
const artifact = id => ({id, projectId: 'project', stage: 'reading', kind: 'reading_notes',
  title: 'Notes', status: 'draft', path: 'notes.md', updatedAt: time});
const content = markdown => ({output: {title: 'Notes', verdict: 'ready', markdown, claims: [], sections: []}});
const section = () => ({page: {id: 'wiki', projectId: 'project', title: 'Wiki', kind: 'topic', revision: 7, updatedAt: time, job: null},
  basisDigest: H, section: {id: 'section', title: 'Section', body: 'Original derived text', evidenceIds: ['source'], claimIds: [],
    links: [], owner: 'assistant', status: 'current', dependencies: []}, nextOffset: 300});

// V2 不再提供批次包装器。保留原场景的读取、权限、分页、取消与身份检查；
// 包装器专属的聚合预算/子回执由普通工具调用账本和上下文预算接管，不制造兼容实现。
test('dispatches through actual consolidated literature, artifact and Wiki tools with trusted context and paging', async () => {
  const acquisition = {jobs: [{id: 'job', projectId: 'project', libraryItemId: 'paper', title: 'Paper', generation: 'g',
    stage: 'index', status: 'blocked', attempts: 1, nextRetryAt: null, documentId: 'document', receipt: null,
    errorCode: 'embedding_unavailable', updatedAt: time}], total: 3, nextOffset: 2};
  const metadata = {operationId: 'import', requestId: 'request', status: 'completed', acquisitionBatchId: 'batch',
    processingQueued: 3, destinationProjectId: 'project', requestedCount: 3, processedCount: 3,
    counts: {created: 3, linked: 0, alreadyPresent: 0, skippedArchived: 0, failed: 0, cancelled: 0, notProcessed: 0},
    items: [], nextOffset: null};
  const real = realTools((name, request) => {
    switch (name) {
      case 'research.library.listAcquisition': return acquisition;
      case 'research.library.getImportOperation': return metadata;
      case 'research.artifacts.get': return artifact(request.id);
      case 'research.artifacts.content': return content('abcd🧪ghij');
      case 'research.wiki.section': return section();
      default: assert.fail(`unexpected capability ${name}`);
    }
  });
  const status = await real.get('research_literature_status').invoke({metadataImport: {requestId: 'request'}, processing: {offset: 1, limit: 1}});
  const base = await real.get('artifact_read').invoke(artifactRequest('notes', {markdownLimit: 2}));
  const first = await real.get('artifact_read').invoke(artifactRequest('notes', {expectedVersion: base.version, markdownOffset: 2, markdownLimit: 3, claimsLimit: 2}));
  const wiki = await real.get('wiki_read').invoke({view: 'section', pageId: 'wiki', sectionId: 'section', expectedRevision: 7, offset: 100, maxChars: 200});
  assert.equal(status.metadataImport.status, 'completed');
  assert.equal(status.indexing[0].status, 'blocked');
  assert.equal(status.parsing[0].status, 'unknown');
  assert.equal(status.processing.nextOffset, 2);
  assert.equal(first.markdown, 'cd');
  assert.equal(first.nextMarkdownOffset, 4);
  assert.deepEqual(wiki, {view: 'section', data: section()});
  assert.deepEqual(real.calls.map(value => value.name), ['research.library.getImportOperation',
    'research.library.listAcquisition', 'research.artifacts.get', 'research.artifacts.content',
    'research.artifacts.get', 'research.artifacts.content', 'research.wiki.section']);
  assert.deepEqual(real.calls[1].request, {projectId: 'project', destination: 'current_project', operationId: 'batch', offset: 1, limit: 1});
  assert.equal(real.calls[0].context.runId, 'run');
  assert.equal(real.calls[0].context.owner, 'thread:thread');
  assert.equal(real.calls.at(-1).request.projectId, 'project');
  assert.equal(real.calls.at(-1).signal, real.controller.signal);
  const next = await real.get('artifact_read').invoke(artifactRequest('notes', {markdownOffset: first.nextMarkdownOffset, expectedVersion: first.version}));
  assert.equal(next.markdown, '🧪ghij');
  assert.equal(next.nextMarkdownOffset, null);
});

test('Wiki section reads bind the authorized consolidated reader and exact source identity', async () => {
  const real = realTools((name, request) => {
    assert.equal(name, 'research.wiki.section');
    assert.deepEqual(request, {projectId: 'project', pageId: 'wiki', sectionId: 'section', expectedRevision: 7, offset: 0, maxChars: 3000});
    return {...section(), nextOffset: null};
  });
  const policy = api.createEffectiveToolPolicy(manifest(), 'subagent', 'run', {role: 'evidence', initialGroup: 'wiki_read'});
  const reader = real.get('wiki_read');
  policy.bindRuntimeTools([reader]);
  assert.deepEqual([...policy.selectModelTools([])], ['wiki_read']);
  const result = await reader.invoke({view: 'section', pageId: 'wiki', sectionId: 'section', expectedRevision: 7});
  assert.deepEqual(result, {view: 'section', data: {...section(), nextOffset: null}});
  assert.equal(real.calls.length, 1);
  const denied = api.createEffectiveToolPolicy({...manifest(), tools: []}, 'subagent', 'run', {role: 'evidence'});
  denied.bindRuntimeTools([reader]);
  assert.deepEqual([...denied.selectModelTools([])], []);
  for (const changed of [
    {page: {...section().page, projectId: 'other'}}, {page: {...section().page, id: 'other'}},
    {page: {...section().page, revision: 8}}, {section: {...section().section, id: 'other'}}
  ]) {
    const mismatched = realTools(() => ({...section(), ...changed}));
    await assert.rejects(mismatched.get('wiki_read').invoke({view: 'section', pageId: 'wiki', sectionId: 'section', expectedRevision: 7}),
      /research_wiki_tool_binding_mismatch/);
  }
});

test('strict unions reject arbitrary operations, cross-view fields and identity overrides before dispatch', async () => {
  const real = realTools(() => assert.fail('invalid input must not dispatch'));
  const requests = [
    ['artifact_read', {kind: 'execute', name: 'run_command', args: {command: 'pwd'}}],
    ['artifact_read', artifactRequest('a', {searchId: 'scientific'})],
    ...['projectId', 'runId', 'threadId'].map(key => ['artifact_read', artifactRequest('a', {[key]: 'other'})]),
    ['artifact_read', artifactRequest('a', {markdownLimit: 12001})],
    ['artifact_read', {view: 'list', artifactId: 'other'}],
    ['artifact_read', {operations: [artifactRequest()]}],
    ['read_evidence_context', {view: 'scientific', searchId: 's', contextId: 'c'}],
    ['read_evidence_context', {view: 'scientific', searchId: 's', budget: {maxTokens: 64001}}],
    ['read_evidence_context', {view: 'scientific', searchId: 's', chunkId: 'c'}],
    ['research_literature_status', {processing: {projectId: 'other'}}],
    ['research_literature_status', {processing: {runId: 'other'}}],
    ['research_literature_status', {metadataImport: {operationId: 'op', requestId: 'req'}}],
    ['research_literature_status', {metadataImport: {requestId: 'req'}, processing: {operationId: 'other'}}],
    ['research_literature_status', {metadataImport: {requestId: 'req'}, processing: {destination: 'library_only'}}],
    ['wiki_read', {view: 'section', pageId: 'p', sectionId: 's'}],
    ['wiki_read', {view: 'section', pageId: 'p', sectionId: 's', expectedRevision: 0}],
    ['wiki_read', {view: 'page', pageId: 'p', sectionId: 's'}]
  ];
  for (const [name, request] of requests) await assert.rejects(real.get(name).invoke(request), /schema/i);
  assert.deepEqual(real.calls, []);
});

test('read authorization intersects actual bindings, frozen manifest, role, effect and approval scope', () => {
  const real = realTools(() => assert.fail('policy checks do not dispatch'));
  const authority = manifest(), reader = real.get('artifact_read');
  const base = authority.tools.find(candidate => candidate.modelVisibleName === reader.name);
  for (const changed of [
    {tools: []}, {tools: [{...base, executionScopes: ['main']}]},
    {tools: [{...base, effectClass: 'workspace_mutation'}]}, {tools: [{...base, effectClass: 'external_call'}]},
    {tools: [{...base, canonicalIdentity: 'builtin:execute'}]},
    {tools: [{...base, provenance: {kind: 'mcp', serverId: 'unapproved'}}]}
  ]) {
    const policy = api.createEffectiveToolPolicy({...authority, ...changed}, 'subagent', 'run', {role: 'evidence', initialGroup: 'project'});
    policy.bindRuntimeTools([reader]);
    assert.deepEqual([...policy.selectModelTools([])], []);
  }
  const required = {...base, approvalPolicy: {kind: 'required', allowedDecisions: ['approve']}};
  const approval = api.createEffectiveToolPolicy({...authority, tools: [required]}, 'subagent', 'run',
    {role: 'evidence', initialGroup: 'project'});
  approval.bindRuntimeTools([reader]);
  assert.deepEqual(approval.contracts.get(reader.name).approvalPolicy, required.approvalPolicy,
    'selection preserves approval requirements; execution is still gated by the runtime');
  const unbound = api.createEffectiveToolPolicy(authority, 'subagent', 'run', {role: 'evidence', initialGroup: 'project'});
  unbound.bindRuntimeTools([]);
  assert.deepEqual([...unbound.selectModelTools([])], []);
  assert.ok(!authority.tools.some(candidate => candidate.modelVisibleName === 'research_batch_read'));
  assert.ok(!real.tools.some(candidate => candidate.name === 'research_batch_read'));
});

test('runtime identity and schema changes cannot retain a prior catalog observation', () => {
  const real = realTools(() => assert.fail('catalog checks do not dispatch'));
  const reader = real.get('artifact_read');
  const policy = api.createEffectiveToolPolicy(manifest(), 'main', 'run', {initialGroup: 'project'});
  policy.bindRuntimeTools([reader]);
  assert.match(policy.describeTool(reader.name).schemaHash, /^[a-f0-9]{64}$/);
  const description = reader.description;
  reader.description += ' changed';
  assert.throws(() => policy.bindRuntimeTools([reader]), /tool_catalog_runtime_drift:artifact_read/);
  reader.description = description;
  reader.name = 'research_save_artifact';
  policy.bindRuntimeTools([reader]);
  assert.deepEqual([...policy.selectModelTools([])], []);
  assert.equal(policy.describeTool('artifact_read'), undefined);
});

test('individual read failures preserve successful sibling results without fabricating batch success', async () => {
  const real = realTools((name, request) => {
    if (name === 'research.artifacts.get') {
      if (request.id === 'missing') throw new Error('research_artifact_not_found');
      return artifact(request.id);
    }
    assert.equal(name, 'research.artifacts.content');
    return content('Observed original text');
  });
  const results = await Promise.allSettled(['ok', 'missing', 'next'].map(id => real.get('artifact_read').invoke(artifactRequest(id))));
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(results[0].value.artifact.id, 'ok');
  assert.match(results[1].reason.message, /research_artifact_not_found/);
  assert.equal(results[2].value.artifact.id, 'next');
  assert.equal(real.calls.filter(call => call.name === 'research.artifacts.content').length, 2);
});

test('a real ToolMessage correlates the exact ordinary read call and returned JSON snapshot', async () => {
  const real = realTools((name, request) => name === 'research.artifacts.get' ? artifact(request.id) : content('科😀\n"\\'));
  const reader = real.get('artifact_read');
  const message = await reader.invoke({type: 'tool_call', id: 'read-parent', name: reader.name, args: artifactRequest('notes')});
  assert.ok(ToolMessage.isInstance(message));
  assert.equal(message.tool_call_id, 'read-parent');
  assert.notEqual(message.status, 'error');
  const result = JSON.parse(message.content);
  assert.equal(result.markdown, '科😀\n"\\');
  assert.equal(message.artifact, undefined, 'ordinary reader has one JSON payload, not a second batch snapshot');
  assert.equal(Buffer.byteLength(message.content, 'utf8'), Buffer.byteLength(JSON.stringify(result), 'utf8'));
  assert.equal(api.hashToolInput(JSON.parse(message.content)), api.hashToolInput(result));
});

test('cooperative cancellation reaches the original run signal and prevents later content dispatch', async () => {
  const started = Promise.withResolvers();
  let childSignal, stopped = false;
  const real = realTools(async (name, request, signal) => {
    assert.equal(name, 'research.artifacts.get');
    childSignal = signal;
    started.resolve();
    await new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      stopped = true; reject(signal.reason);
    }, {once: true}));
    return artifact(request.id);
  });
  const pending = real.get('artifact_read').invoke(artifactRequest('wait'));
  await started.promise;
  real.controller.abort();
  await assert.rejects(pending, /abort/i);
  assert.equal(childSignal, real.controller.signal);
  assert.equal(stopped, true);
  assert.equal(real.calls.length, 1);
});

test('pre-cancelled reads never dispatch a capability', async () => {
  const real = realTools(() => assert.fail('pre-cancelled read must not execute'));
  real.controller.abort();
  await assert.rejects(real.get('artifact_read').invoke(artifactRequest()), /abort/i);
  await assert.rejects(real.get('wiki_read').invoke({view: 'section', pageId: 'wiki', sectionId: 'section', expectedRevision: 7}), /abort/i);
  assert.deepEqual(real.calls, []);
});

test('late non-cooperative success after run cancellation cannot schedule the next capability', async () => {
  const started = Promise.withResolvers(), late = Promise.withResolvers();
  const real = realTools(async (name, request) => {
    assert.equal(name, 'research.artifacts.get');
    started.resolve();
    await late.promise;
    return artifact(request.id);
  });
  const pending = real.get('artifact_read').invoke(artifactRequest('slow'));
  await started.promise;
  real.controller.abort();
  late.resolve();
  await assert.rejects(pending, /abort/i);
  assert.equal(real.calls.length, 1, 'late completion cannot invoke artifacts.content');
});

test('declared output metadata and trusted handle decoders describe only valid consolidated results', async () => {
  const real = realTools((name, request) => {
    if (name === 'research.artifacts.listPage') return {total: 1, items: [{...artifact('notes'), createdAt: time}]};
    return name === 'research.artifacts.get' ? artifact(request.id) : content('Measured text');
  });
  const reader = real.get('artifact_read'), result = await reader.invoke(artifactRequest('notes'));
  assert.equal(reader.metadata.modelMetadataSource, 'roc');
  const branches = reader.metadata.outputSchema.anyOf.flatMap(branch => branch.anyOf ?? [branch]);
  assert.equal(branches.length, 4);
  assert.ok(branches.every(branch => branch.type === 'object' && branch.additionalProperties === false));
  const contract = api.readToolResultContract(reader);
  assert.ok(contract);
  assert.deepEqual(contract.decodeHandles(JSON.stringify(result)), ['artifact.version'], 'a get page returns a version, not a newly discovered artifact ID');
  const list = await reader.invoke({view: 'list'});
  assert.deepEqual(contract.decodeHandles(JSON.stringify(list)), ['artifact.artifactId']);
  assert.deepEqual(contract.decodeHandles('{bad json'), []);
  assert.deepEqual(contract.decodeHandles(JSON.stringify({...result, artifact: {...result.artifact, id: ''}})), []);
  assert.equal(api.readToolResultContract({metadata: {...reader.metadata}}), undefined, 'copied metadata is not executable authority');
});

test('output limits preserve exact UTF-16 pages without splitting scientific source characters', async () => {
  const markdown = '科🧪' + '源'.repeat(12000);
  const real = realTools((name, request) => name === 'research.artifacts.get' ? artifact(request.id) : content(markdown));
  const reader = real.get('artifact_read');
  const first = await reader.invoke(artifactRequest('large', {markdownLimit: 2}));
  assert.equal(first.markdown, '科');
  assert.equal(first.nextMarkdownOffset, 1);
  assert.equal(first.markdownChars, markdown.length);
  assert.equal(Buffer.byteLength(first.markdown), 3);
  const next = await reader.invoke(artifactRequest('large', {markdownOffset: first.nextMarkdownOffset, expectedVersion: first.version, markdownLimit: 2}));
  assert.equal(next.markdown, '🧪');
  assert.equal(Buffer.byteLength(next.markdown), 4);
  await assert.rejects(reader.invoke(artifactRequest('large', {markdownOffset: 2, expectedVersion: first.version})), /offset_splits_code_point/);
  const bounded = await reader.invoke(artifactRequest('large'));
  assert.ok(bounded.markdown.length <= 12000);
  assert.notEqual(bounded.nextMarkdownOffset, null, 'a page never claims the whole source was returned');
});

test('uses the original scientific context tool and its run-local search handle store', async () => {
  const plan = {version: 'roc-scientific-query-plan/1', query: 'test', intents: ['overview'],
    scope: {projectId: 'project', selection: 'none', documentIds: [], paperIds: []},
    filters: {dois: [], datasets: [], metrics: [], years: [], sectionRoles: []},
    objects: {tableNumbers: [], figureNumbers: [], equationNumbers: []}, retrievalChannels: ['text'], requiresEvidenceChain: true,
    observation: {ruleIntents: ['overview'], unresolvedIdentifiers: [], supplement: 'not_needed', calls: 0, providerId: null, modelId: null}};
  const round = {version: 'roc-scientific-search/1', plan, snapshot: {id: H, generations: []}, channels: [], candidates: [], hits: [], ranking: {method: 'rrf', k: 60}};
  const respond = (name, request) => {
    if (name === 'research.knowledge.scientificQuery') return {version: 'roc-scientific-query/1', query: 'test', projectId: 'project',
      intent: ['overview'], searchSnapshotId: H, retrievalReceiptId: 'receipt', hits: [], sourceRefs: [], rounds: [round], legacy: null,
      degradation: [], stopReason: 'complete', elapsedMs: 0};
    assert.equal(name, 'research.knowledge.scientificContext');
    assert.equal(request.search.snapshot.id, H);
    assert.equal(request.search.plan.scope.projectId, 'project');
    return {version: 'roc-scientific-context/1', id: H, snapshotId: H, projectId: 'project', query: 'test', selectedCandidateIds: [],
      budget: request.budget, evidence: [], usage: {objects: 0, paragraphs: 0, tokens: 0, images: 0}, omissions: [],
      requestedConditions: {datasets: [], metrics: [], splits: []}, comparisonStatus: 'requires_validation'};
  };
  const real = realTools(respond);
  const search = await real.get('research_search_scientific_knowledge').invoke({query: 'test'});
  const result = await real.get('read_evidence_context').invoke({view: 'scientific', searchId: search.searchId, budget: {maxTokens: 32}});
  assert.equal(result.data.contextId, H);
  assert.equal(result.data.supportStatus, 'requires_validation');
  assert.equal(result.data.budget.maxTokens, 32);
  await assert.rejects(real.get('read_evidence_context').invoke({view: 'scientific', searchId: 'invented'}), /research_scientific_search_handle_missing/);
  const otherRun = realTools(respond);
  await assert.rejects(otherRun.get('read_evidence_context').invoke({view: 'scientific', searchId: search.searchId}), /research_scientific_search_handle_missing/);
  assert.deepEqual(otherRun.calls, []);
  assert.equal(real.calls.filter(value => value.name === 'research.knowledge.scientificContext').length, 1);
});

test('actual artifact project validation remains active in the consolidated reader', async () => {
  const real = realTools(name => {
    assert.equal(name, 'research.artifacts.get');
    return {id: 'foreign', projectId: 'other'};
  });
  await assert.rejects(real.get('artifact_read').invoke(artifactRequest('foreign')), /research_artifact_project_mismatch/);
  assert.equal(real.calls.length, 1);
});

test('runtime binding rejects duplicate identities and never exposes an unbound reader', () => {
  const real = realTools(() => assert.fail('binding checks do not dispatch'));
  const reader = real.get('artifact_read');
  const policy = api.createEffectiveToolPolicy(manifest(), 'main', 'run', {initialGroup: 'project'});
  assert.throws(() => policy.bindRuntimeTools([reader, reader]), /tool_catalog_runtime_name_collision:artifact_read/);
  policy.bindRuntimeTools([]);
  assert.deepEqual([...policy.selectModelTools([])], []);
});
