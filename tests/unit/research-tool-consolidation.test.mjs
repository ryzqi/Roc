import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {frozenResearchToolsPlugin} from './fixtures/frozen-research-tools.mjs';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi} from './fixtures/scientific-search-fixture.mjs';
import {scientificWikiFixture} from './fixtures/scientific-wiki-fixture.mjs';

let directory, api;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/tool-consolidation-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export {createResearchTools, RESEARCH_TOOL_DESCRIPTORS} from './src/main/plugins/agent/research-tools';
    export {createWikiTools} from './src/main/plugins/agent/wiki-tools';
    export {createResearchWorkflowTools} from './tests/unit/fixtures/legacy-research-workflow-tools';
    export {createScientificTools} from './src/main/plugins/agent/scientific-tools';
    export {literatureContext} from './src/main/services/literature-context';
    export {scientificKnowledgeSearchSchema} from './src/shared/schemas/research-scientific-knowledge-search';
    export {z} from 'zod';
    export {tool} from 'langchain';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', loader: {'.md': 'text'}, logLevel: 'silent', plugins: [frozenResearchToolsPlugin()]});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

const H = 'a'.repeat(64), time = '2026-12-08T00:00:00.000Z';
const longError = `Provider failed: ${'complete diagnostic\n'.repeat(700)}`;
function connect(respond = () => assert.fail('unexpected capability'), {controller = new AbortController()} = {}) {
  const calls = [], capabilities = {invoke: async (name, request, signal) => {
    let context;
    if (name.startsWith('research.library.')) context = api.literatureContext();
    calls.push({name, request, signal, context});
    return await respond(name, request, signal);
  }};
  const tools = api.createResearchTools({capabilities, projectId: 'project', threadId: 'thread', runId: 'conversation-run',
    signal: controller.signal, dispatchStage: () => assert.fail('unexpected stage dispatch'),
    dispatchReviewQuery: () => assert.fail('unexpected review dispatch')});
  // 历史检查适配器只做独立合同回归，不进入 V2 已注册的模型工具集。
  const inspection = api.createResearchWorkflowTools({capabilities,projectId:'project',signal:controller.signal})[0];
  return {calls, tools, controller, getInspection: () => inspection, get: name => {
    const value = tools.find(candidate => candidate.name === name);
    assert.ok(value, `missing registered tool ${name}`);
    return value;
  }};
}
const requests = calls => calls.map(({name, request}) => ({name, request}));

// Failure modes for scoped-call reuse: identity overrides, signal replacement,
// dispatch after cancellation, swallowed capability errors and late-cancel parsing.
const scopedCalls = [
  ['research_prepare_writing_context', 'research.writing.prepareContext',
    {artifactId: 'draft', sectionTitle: 'Discussion', sectionGoal: 'Compare assumptions'}],
  ['research_review_read', 'research.reviewProtocol.list', {kind: 'protocols', limit: 1}],
  ['research_read_proposals', 'research.proposals.list', {action: 'list', offset: 0, limit: 1}],
  ['research_submission_read', 'research.submissionProfiles.list', {action: 'profiles', offset: 0, limit: 1}],
  ['research_collaboration_read', 'research.externalExperiments.list', {action: 'experiments', offset: 0, limit: 1}],
  ['artifact_read', 'research.artifacts.get', {view: 'get', artifactId: 'draft'}],
  ['research_inspect_impact', 'research.impact.inspect', {source: {kind: 'artifact', artifactId: 'draft', expectedVersion: H}}],
  ['research_search_scientific_knowledge', 'research.knowledge.scientificQuery', {query: 'Find method assumptions'}],
  ['wiki_search', 'research.wiki.search', {kind: 'page', query: '', offset: 0}],
  ['research_project_status', 'research.projects.get', {view: 'summary'}],
  ['research_inspect_workflow', 'research.workflow.get', {kind: 'workflow'}]
];
for (const [toolName, capabilityName, request] of scopedCalls) {
  test(`${toolName} preserves trusted scope, signal and capability/cancellation errors`, async () => {
    const retired = ['research_read_proposals','research_submission_read','research_collaboration_read','research_inspect_impact','research_inspect_workflow'];
    if (retired.includes(toolName)) {
      const c = connect();
      assert.equal(c.tools.some(tool => tool.name === toolName), false);
      assert.equal(api.RESEARCH_TOOL_DESCRIPTORS.some(tool => tool.name === toolName), false);
      assert.throws(() => c.get(toolName), /missing registered tool/);
      assert.equal(c.calls.length, 0, '退役工具不能通过实际 V2 装配重新触发 capability');
      return;
    }
    const failure = new Error('scoped_capability_failed'), late = new Error('scoped_call_cancelled');
    const c = connect(() => {throw failure;}), call = () => c.get(toolName).invoke(request);
    await assert.rejects(call(), error => error === failure);
    assert.equal(c.calls.length, 1);
    assert.equal(c.calls[0].name, capabilityName);
    assert.equal(c.calls[0].signal, c.controller.signal);
    if (capabilityName.endsWith('.get') && ['research.projects.get', 'research.workflow.get'].includes(capabilityName)) {
      assert.deepEqual(c.calls[0].request, {id: 'project'});
    } else if (capabilityName === 'research.artifacts.get') assert.deepEqual(c.calls[0].request, {id: 'draft'});
    else assert.equal(c.calls[0].request.projectId, 'project');
    await assert.rejects(c.get(toolName).invoke({...request, projectId: 'foreign'}));
    assert.equal(c.calls.length, 1, 'forged scope is rejected before dispatch');
    c.controller.abort(late);
    await assert.rejects(call(), error => error === late);
    assert.equal(c.calls.length, 1, 'pre-cancelled calls do not dispatch');

    const during = connect((_name, scoped) => {
      during.controller.abort(late);
      return toolName === 'research_inspect_impact' ? {...scoped, reportHash: H,
        coverage: 'recorded_relationships', affected: [], preservedArtifactIds: [], stale: false} : {};
    });
    await assert.rejects(during.get(toolName).invoke(request), error => error === late);
    assert.equal(during.calls.length, 1);
    const invalid = connect(() => ({}));
    await assert.rejects(invalid.get(toolName).invoke(request));
  });
}

test('V2 artifact reads preserve late cancellation before decoding invalid output', async () => {
  const cancelled = new Error('artifact_late_cancel');
  const c = connect(() => {c.controller.abort(cancelled); return {};});
  await assert.rejects(c.get('artifact_read').invoke({view:'get',artifactId:'draft'}), error => error === cancelled);
  assert.equal(c.calls.length, 1);
  assert.deepEqual(c.calls[0].request, {id:'draft'});
});

test('scientific tools check run activity before and after calls without changing request scope', async () => {
  let active = true, checks = 0, calls = 0;
  const controller = new AbortController(), revoked = new Error('research_run_revoked');
  const tools = api.createScientificTools({projectId: 'project', signal: controller.signal,
    assertActive: () => {checks++; if (!active) throw revoked;},
    capabilities: {invoke: async (name, request, signal) => {
      calls++; assert.equal(name, 'research.knowledge.scientificQuery');
      assert.equal(request.projectId, 'project'); assert.equal(signal, controller.signal);
      active = false; return {};
    }}});
  const search = () => tools.find(tool => tool.name === 'research_search_scientific_knowledge').invoke({query: 'Method assumptions'});
  await assert.rejects(search(), error => error === revoked);
  assert.equal(checks, 2); assert.equal(calls, 1);
  await assert.rejects(search(), error => error === revoked);
  assert.equal(checks, 3); assert.equal(calls, 1);
});
const searchResult = kind => ({projectId: 'project', kind, basisDigest: H, hits: [], nextOffset: 7,
  unavailable: [{documentId: 'stale-document', state: 'stale', configurationError: 'model_changed'}], scientificApproval: 'unreviewed'});
function snapshot() {
  return {projectId: 'project', projectStatus: 'active', currentStage: 'writing', lastEvent: {
    type: 'stage.failed', stage: 'writing', message: longError, createdAt: time
  }, stages: ['reading', 'writing'].map(stage => ({stage, status: 'failed', activeRunId: `${stage}-run`,
    artifactIds: ['paper'], enteredAt: time, completedAt: null, gateRequired: true, gateApproved: false,
    lastError: `${stage}: ${longError}`}))};
}
const stageRun = index => ({id: `run-${index}`, taskId: `task-${index}`, projectId: 'project', stage: 'writing',
  inputArtifactIds: ['notes'],
  status: 'failed', role: 'writer', outputKind: 'manuscript', error: longError, outputArtifactIds: ['paper'],
  createdAt: time, startedAt: time, endedAt: time, parentRunId: null, retryOfRunId: 'run-prior'});
const job = (overrides = {}) => ({id: 'job', projectId: 'project', libraryItemId: 'item', title: 'Paper', generation: 'generation',
  stage: 'resolve', status: 'queued', attempts: 0, nextRetryAt: null, documentId: null, receipt: null,
  errorCode: null, updatedAt: time, ...overrides});
const metadataReceipt = (overrides = {}) => ({operationId: 'metadata-operation', requestId: 'request', status: 'completed',
  acquisitionBatchId: 'batch', processingQueued: 3, destinationProjectId: 'project', requestedCount: 4, processedCount: 4,
  counts: {created: 1, linked: 1, alreadyPresent: 1, skippedArchived: 1, failed: 0, cancelled: 0, notProcessed: 0},
  items: [], nextOffset: null, ...overrides});
const listResult = jobs => ({jobs, total: jobs.length, nextOffset: null});
async function assertDeclaredOutput(tool, value) {
  assert.equal(tool.metadata.modelMetadataSource, 'roc');
  assert.ok(tool.metadata.outputSchema);
  const validator = api.tool(async () => true, {name: 'validate_declared_output', description: 'Test output contract',
    schema: tool.metadata.outputSchema});
  assert.equal(await validator.invoke(JSON.parse(JSON.stringify(value))), true);
  await assert.rejects(validator.invoke({unexpected: true}));
}

test('catalog exemplars are executable and their actual results satisfy declared output contracts', async () => {
  const c = connect((name, request) => {
    switch (name) {
      case 'research.wiki.search': return {pages: [], mode: 'list', degradation: null, indexedSections: 0, totalSections: 0, nextOffset: null}; case 'research.wiki.knowledge.search': return searchResult(request.kind);
      case 'research.projects.get': return {id: 'project', title: 'Research', description: 'Goal', language: 'en', status: 'active', workspacePath: '/workspace'};
      case 'research.workflow.get': return snapshot();
      case 'research.artifacts.count': return 0;
      case 'research.workflow.listRuns': return [];
      case 'research.library.getImportOperation': return metadataReceipt();
      case 'research.library.listAcquisition': return listResult([job()]);
      default: assert.fail(`unexpected exemplar capability ${name}`);
    }
  });
  for (const name of ['wiki_search', 'research_project_status', 'research_literature_status']) {
    const tool = c.get(name), {exemplars} = tool.metadata.toolCatalog;
    assert.ok(exemplars.length > 0);
    for (const example of exemplars) {
      assert.match(example.source, /research-tool-consolidation\.test\.mjs/);
      await assertDeclaredOutput(tool, await tool.invoke(example.input));
    }
  }
});

test('only consolidated names register with their original permission boundaries', () => {
  const c = connect(), names = c.tools.map(tool => tool.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...names].sort(), api.RESEARCH_TOOL_DESCRIPTORS.map(tool => tool.name).sort());
  for (const [canonical, aliases, scopes] of [
    ['wiki_search', ['research_wiki_search', 'research_wiki_search_science', 'research_wiki_search_entities', 'research_wiki_search_facts', 'research_wiki_search_relations'], ['main', 'subagent']],
    ['research_project_status', ['research_overview', 'research_stage_runs'], ['main', 'subagent']],
    ['research_literature_status', ['research_get_literature_import', 'research_get_literature_processing'], ['main']],
    ['research_inspect_writing', ['research_check_draft_grounding', 'research_review_writing_impact'], ['main', 'subagent']],
    ['wiki_read', ['research_wiki_read_content', 'research_wiki_read_relations', 'research_wiki_follow', 'research_wiki_read', 'research_wiki_read_section'], ['main', 'subagent']]
  ]) {
    for (const name of [canonical]) {
      assert.ok(names.includes(name));
      const descriptor = api.RESEARCH_TOOL_DESCRIPTORS.find(tool => tool.name === name);
      assert.equal(descriptor.effectClass, 'none');
      assert.deepEqual(descriptor.executionScopes, scopes);
    }
    for (const alias of aliases) assert.ok(!names.includes(alias));
    const schema = api.z.toJSONSchema(c.get(canonical).schema, {io: 'input'});
    assert.equal(schema.type, 'object'); assert.equal(schema.additionalProperties, false);
  }
  for (const name of ['research_retry_literature_processing', 'research_cancel_literature_processing', 'research_run_stage',
    'research_cancel_stage_run', 'research_approve_gate', 'research_propose_change']) assert.equal(names.includes(name), false);
  assert.equal(names.includes('research_cancel_literature_import'), false,
    '文献取消只属于宿主，不能恢复模型的外部副作用入口');
});

test('scientific search forwards the complete real contracts for all three kinds', async () => {
  const common = {query: ' Original ', documentIds: ['document'], basisDigest: H, offset: 3, limit: 4};
  for (const [kind, , filters] of [
    ['entity', 'entities', {entityTypes: ['Method', 'Algorithm']}],
    ['fact', 'facts', {factTypes: ['experimental_result'], methodId: 'method', datasetId: 'dataset', metricId: 'metric',
      baselineId: 'baseline', datasetVersion: 'v1', split: 'test'}],
    ['relation', 'relations', {relationTypes: ['EVALUATES_WITH'], entityId: 'entity', fromEntityId: 'from', toEntityId: 'to'}]
  ]) {
    const c = connect(() => searchResult(kind)), input = {...common, ...filters};
    const {data: unified} = await c.get('wiki_search').invoke({kind, ...input});
    assert.deepEqual(c.calls[0].request, api.scientificKnowledgeSearchSchema.parse({kind, ...input, projectId: 'project'}));
    assert.equal(c.calls[0].name, 'research.wiki.knowledge.search');
    assert.equal(c.calls[0].signal, c.controller.signal);
    assert.equal(unified.nextOffset, 7); assert.equal(unified.basisDigest, H);
    assert.deepEqual(unified.unavailable, searchResult(kind).unavailable);
    assert.equal(unified.scientificApproval, 'unreviewed'); assert.equal(unified.supportStatus, 'requires_validation');
    await c.get('wiki_search').invoke({kind});
    assert.deepEqual(c.calls.at(-1).request, api.scientificKnowledgeSearchSchema.parse({kind, projectId: 'project'}));
  }
});

test('scientific search rejects cross-kind filters, forged scope and invalid pagination before invoking', async () => {
  const c = connect(), read = c.get('wiki_search');
  for (const input of [
    {kind: 'entity', factTypes: []}, {kind: 'fact', entityTypes: []}, {kind: 'relation', methodId: null},
    {kind: 'fact', fromEntityId: null}, {kind: 'entity', projectId: 'other'}, {kind: 'invented'},
    {kind: 'entity', documentIds: ['duplicate', 'duplicate']}, {kind: 'fact', limit: 21},
    {kind: 'relation', offset: -1}, {kind: 'relation', basisDigest: 'unbound'}, {kind: 'entity', query: 'x'.repeat(301)}
  ]) await assert.rejects(read.invoke(input));
  assert.equal(c.calls.length, 0);
});

test('unified science ToolCalls preserve published entities, facts, relations, evidence and pagination', async () => {
  const sourceApi = await loadScientificSearchApi();
  let f;
  try {
    const services = await importTypeScriptModule('src/main/plugins/research/scientific-extraction-service.ts',
      {platform: 'node', external: ['@napi-rs/canvas'], tempDir: '.runtime/tmp'});
    f = await scientificWikiFixture(sourceApi, services);
    await f.publishKnowledge();
    const before = f.db.serialize();
    const tools = api.createWikiTools({projectId: f.project.id, signal: new AbortController().signal,
      capabilities: {invoke: (name, request, signal) => {
        assert.equal(name, 'research.wiki.knowledge.search');
        return f.service.search(request, signal);
      }}});
    const unified = tools.find(tool => tool.name === 'wiki_search');
    for (const kind of ['entity', 'fact', 'relation']) {
      let offset = 0, basisDigest;
      const hits = [];
      do {
        const fields = {documentIds: [f.document.id], limit: 1, offset, ...(basisDigest ? {basisDigest} : {})};
        const expected = await f.service.search({projectId: f.project.id, kind, ...fields});
        const message = await unified.invoke({type: 'tool_call', id: `science-${kind}-${offset}`,
          name: unified.name, args: {kind, ...fields}});
        const result = JSON.parse(message.content).data;
        await assertDeclaredOutput(unified, JSON.parse(message.content));
        assert.deepEqual(result.hits, expected.hits);
        assert.equal(result.basisDigest, expected.basisDigest);
        assert.equal(result.nextOffset, expected.nextOffset);
        assert.equal(result.scientificApproval, 'unreviewed');
        hits.push(...result.hits); offset = result.nextOffset; basisDigest = result.basisDigest;
      } while (offset !== null);
      assert.ok(hits.length > 0, `actual ${kind} results`);
      for (const hit of hits) {
        assert.ok(hit.value.evidence[0].locator);
        assert.equal(hit.value.evidence[0].identity.documentId, f.document.id);
        assert.equal(hit.source.documentId, f.document.id);
      }
      if (kind === 'fact') {
        const fact = hits.find(hit => hit.value.factType === 'experimental_result').value;
        assert.equal(fact.value.raw, '90'); assert.equal(fact.value.unit, 'ratio');
        assert.equal(fact.conditions.split, 'unknown'); assert.ok(fact.conditionEvidence.length > 0);
      }
    }
    assert.deepEqual(f.db.serialize(), before);
  } finally {
    if (f) await f.finish();
    await sourceApi.dispose();
  }
});

test('scientific search preserves output validation, scope checks and cancellation', async () => {
  for (const value of [{...searchResult('fact'), projectId: 'other'}, searchResult('entity')]) {
    await assert.rejects(connect(() => value).get('wiki_search').invoke({kind: 'fact'}), /project_mismatch/);
  }
  await assert.rejects(connect(() => ({hits: []})).get('wiki_search').invoke({kind: 'entity'}));
  const controller = new AbortController(), c = connect(() => {
    controller.abort(new Error('stopped-search')); return searchResult('entity');
  }, {controller});
  await assert.rejects(c.get('wiki_search').invoke({kind: 'entity'}), /stopped-search/);
  assert.equal(c.calls.length, 1);
});

test('project summary reuses the overview and retains failures from every stage without confusing project status', async () => {
  const project = {id: 'project', title: 'Research', description: 'Goal', language: 'en', status: 'active', workspacePath: '/workspace'};
  const c = connect(name => {
    if (name === 'research.projects.get') return project;
    if (name === 'research.workflow.get') return snapshot();
    assert.equal(name, 'research.artifacts.count'); return 0;
  });
  const before = Date.now(), status = await c.get('research_project_status').invoke({view: 'summary'});
  assert.equal(status.data.project.status, 'active'); assert.equal(status.data.stageStatus, 'failed');
  assert.deepEqual(status.failures.map(item => item.error), snapshot().stages.map(stage => stage.lastError));
  assert.equal(status.data.lastError, `writing: ${longError}`);
  assert.equal(status.data.lastEvent.message, longError);
  assert.equal(status.verification, 'workflow_state'); assert.ok(Date.parse(status.readAt) >= before);
  assert.equal(c.calls.length, 3);
  assert.ok(c.calls.every(call => call.signal === c.controller.signal));
});

test('run lookup preserves runId, errors and receipt time; list pages expose the real 200-run window', async () => {
  const runs = Array.from({length: 205}, (_, index) => stageRun(index));
  const c = connect((name, request) => {
    assert.equal(request.projectId, 'project');
    if (name === 'research.workflow.getRun') return runs.find(run => run.id === request.runId);
    assert.equal(name, 'research.workflow.listRuns'); assert.ok(request.limit <= 200);
    return runs.slice(0, request.limit);
  });
  const read = c.get('research_project_status');
  const single = await read.invoke({view: 'runs', runId: 'run-204'});
  assert.equal(single.data.runId, 'run-204');
  assert.equal(single.data.handoff, undefined, 'historical runs do not claim observed reads');
  assert.equal(single.verification, 'stored_receipt'); assert.equal(single.data.error, longError);
  await assertDeclaredOutput(read, single);
  let offset = 0, page; const ids = [];
  do {
    page = await read.invoke({view: 'runs', offset, limit: 50});
    ids.push(...page.data.runs.map(run => run.runId)); offset = page.data.nextOffset;
    assert.equal(page.data.historyLimit, 200); assert.equal('total' in page.data, false);
    await assertDeclaredOutput(read, page);
  } while (offset !== null);
  assert.deepEqual(ids, runs.slice(0, 200).map(run => run.id));
  assert.equal(page.data.historyLimitReached, true);
  assert.match(page.limitations.join(' '), /不证明更早历史不存在/);
  assert.deepEqual(c.calls.slice(1).map(call => call.request.limit), [51, 101, 151, 200]);
  const empty = await connect(() => []).get('research_project_status').invoke({view: 'runs'});
  assert.deepEqual(empty.data.runs, []); assert.equal(empty.data.nextOffset, null); assert.equal(empty.data.historyLimitReached, false);
});

const journalSelection = () => ({profile: {journal: 'Journal', articleType: 'Article', submissionStage: 'Initial', version: '1',
  revisionDate: '2026-12-08', dateAuthority: 'official', retrievedAt: time, rules: [{id: 'references', kind: 'reference_count',
    label: 'Reference count', maximum: 50, sourceUrl: 'https://example.org/rules', excerpt: 'At most 50 references', authority: 'required'}]},
  figureIds: [], supplementPaths: [], manualReviews: []});
const workflowInputs = () => [
  {kind: 'workflow'}, {kind: 'artifact', artifactId: 'paper', expectedHash: H},
  {kind: 'manuscript_sync', artifactId: 'paper'}, {kind: 'argument_outline', artifactId: 'paper', offset: 3, limit: 4},
  ...['citation_coverage', 'consistency', 'response_matrix', 'journal_compliance'].map(kind => ({kind, artifactId: 'paper', expectedHash: null})),
  {kind: 'figure_consistency', artifactId: 'paper', expectedHash: H, page: {markName: null, offset: 2, limit: 3}},
  {kind: 'journal_preview', artifactId: 'paper', expectedHash: null, selection: journalSelection()},
  {kind: 'idea_plans', artifactId: 'idea', offset: 1, limit: 2},
  {kind: 'idea_plan', artifactId: 'idea', versionId: 'version', expectedHash: H},
  {kind: 'experiment_run', runId: 'experiment'},
  {kind: 'experiment_output', runId: 'experiment', path: 'metrics.json', expectedHash: H},
  {kind: 'experiment_results', runId: 'experiment', offset: 1, limit: 2},
  {kind: 'experiment_result', resultId: 'result', expectedHash: H}
];

test('all 16 historical inspection contracts remain separate from the V2 status registry', async () => {
  const sourceError = new Error('source-specific failure');
  const c = connect(() => {throw sourceError;});
  const inputs = workflowInputs(); assert.equal(inputs.length, 16);
  for (const input of inputs) {
    const start = c.calls.length;
    await assert.rejects(c.get('research_project_status').invoke({view: 'workflow', input}), error => error !== sourceError);
    assert.equal(c.tools.some(tool => tool.name === 'research_inspect_workflow'), false);
    await assert.rejects(c.getInspection().invoke(input), error => error === sourceError);
    assert.equal(c.calls.length - start, 1, `only inspection reached the actual ${input.kind} query`);
    assert.equal(c.calls[start].signal, c.controller.signal);
  }
});

test('direct workflow inspection preserves stale markers, hashes, full findings and ToolCall serialization', async () => {
  const response = {status: 'stale', reportHash: H, readAt: time,
    report: {schemaVersion: 1, projectId: 'project', artifactId: 'paper', artifactVersion: H, review: null,
      locations: [], unmappedClaimIds: ['claim'], unmappedLocations: [{claimId: 'claim', start: 5, end: 7, text: '42'}],
      counts: {mapped: 0, consistent: 0, inconsistent: 0, changed: 0, unmappedClaims: 1, unmappedValues: 1}}};
  const c = connect(() => response), input = {kind: 'consistency', artifactId: 'paper', expectedHash: 'b'.repeat(64)};
  const tool = c.getInspection(), direct = await tool.invoke(input);
  assert.equal(direct.data.status, 'stale');
  assert.equal(direct.data.reportHash, H); assert.equal(direct.data.readAt, time);
  assert.equal(direct.findings[0].code, 'inspection_changed');
  const toolCall = {type: 'tool_call', id: 'status-call', name: tool.name, args: input};
  const starts = [], config = {toolCall, tags: ['status-read'], metadata: {statusContext: 'preserved'},
    callbacks: [{name: 'status-test', handleToolStart(_tool, _input, _runId, _parentRunId, tags, metadata, runName) {
      starts.push({runName, tags, metadata});
    }}]};
  const message = await tool.invoke(toolCall, config);
  assert.equal(message.tool_call_id, 'status-call');
  assert.equal(message.name, tool.name);
  assert.deepEqual(JSON.parse(message.content), direct);
  await assertDeclaredOutput(tool, JSON.parse(message.content));
  assert.deepEqual(starts.map(start => start.runName), [tool.name]);
  for (const start of starts) {
    assert.ok(start.tags.includes('status-read')); assert.equal(start.metadata.statusContext, 'preserved');
  }
  assert.equal(config.toolCall, toolCall, 'the caller config must not lose its ToolCall identity');
});

test('workflow inspection and pagination do not enlarge the status schema', async () => {
  const c = connect(name => name === 'research.workflow.get' ? snapshot() : {items: [], total: 0});
  const read = c.getInspection();
  const statusSchema = api.z.toJSONSchema(c.get('research_project_status').schema, {io: 'input'});
  assert.ok(Buffer.byteLength(JSON.stringify(statusSchema)) < 1000);
  assert.deepEqual(statusSchema.properties.view.enum, ['summary', 'runs']);
  assert.ok(!Object.hasOwn(statusSchema.properties, 'input'));
  const result = await read.invoke({kind: 'workflow'});
  assert.equal(result.kind, 'workflow'); assert.equal(result.verification, 'workflow_state');
  assert.equal(result.findings[0].message, `writing: ${longError}`);
  for (const input of [{kind: 'idea_plans', artifactId: 'idea', offset: 5, limit: 2},
    {kind: 'experiment_results', runId: 'experiment', offset: 7, limit: 3}]) {
    const value = await read.invoke(input);
    assert.equal(value.data.nextOffset, null); assert.equal(value.verification, 'stored_receipt');
    const {kind: _kind, ...fields} = input;
    assert.deepEqual(c.calls.at(-1).request, {...fields, projectId: 'project'});
  }
});

test('project view discrimination rejects misplaced fields, missing hashes and forged identities before queries', async () => {
  const c = connect(), read = c.get('research_project_status');
  for (const request of [
    {view: 'summary', runId: 'run'}, {view: 'summary', input: {kind: 'workflow'}}, {view: 'summary', projectId: 'other'},
    {view: 'runs', input: {kind: 'workflow'}}, {view: 'runs', runId: 'run', offset: 0}, {view: 'runs', runId: 'run', limit: 1},
    {view: 'runs', limit: 51}, {view: 'runs', offset: 200}, {view: 'runs', runId: ''},
    {view: 'workflow', runId: 'run'}
  ]) await assert.rejects(read.invoke(request));
  const inspect = c.getInspection();
  for (const input of [
    {kind: 'workflow', artifactId: 'paper'}, {kind: 'consistency', artifactId: 'paper'},
    {kind: 'idea_plan', artifactId: 'idea', versionId: 'version', expectedHash: null},
    {kind: 'experiment_output', runId: 'run', path: '../metrics.json', expectedHash: H},
    {kind: 'workflow', projectId: 'other'}
  ]) await assert.rejects(inspect.invoke(input));
  assert.equal(c.calls.length, 0);
});

test('literature aggregation keeps metadata completion separate and uses one batch API for the processing page', async () => {
  const failure = {provider: 'fixture', code: 'rate_limited', category: 'rate_limited', retryAfterMs: 1234};
  const jobs = [job({id: 'queued'}), job({id: 'blocked', stage: 'index', status: 'blocked',
    errorCode: 'embedding_unconfigured', lastFailure: failure, nextRetryAt: time})];
  const receipt = metadataReceipt({nextOffset: 2});
  const c = connect(name => name === 'research.library.getImportOperation' ? receipt : {jobs, total: 24, nextOffset: 22});
  const value = await c.get('research_literature_status').invoke({metadataImport: {requestId: 'request', offset: 1, limit: 1},
    processing: {offset: 20, limit: 2}});
  assert.deepEqual(requests(c.calls), [
    {name: 'research.library.getImportOperation', request: {requestId: 'request', offset: 1, limit: 1, projectId: 'project'}},
    {name: 'research.library.listAcquisition', request: {operationId: 'batch', destination: 'current_project', offset: 20, limit: 2, projectId: 'project'}}
  ]);
  assert.ok(c.calls.every(call => call.context.owner === 'thread:thread' && call.context.runId === 'conversation-run'
    && call.context.projectId === 'project' && call.context.signal === c.controller.signal));
  assert.equal(value.metadataImport.status, 'completed'); assert.equal(value.metadataImport.metadataImported, 3);
  assert.equal(value.metadataImport.processingQueued, 3); assert.equal(value.metadataImport.nextOffset, 2);
  assert.deepEqual(value.processing.jobs, jobs); assert.equal(value.processing.total, 24); assert.equal(value.processing.nextOffset, 22);
  assert.equal(value.acquisition[0].status, 'queued'); assert.equal(value.parsing[0].status, 'unknown');
  assert.equal(value.acquisition[1].status, 'unknown'); assert.equal(value.indexing[1].status, 'blocked');
  assert.equal(value.indexing[1].errorCode, 'embedding_unconfigured'); assert.deepEqual(value.indexing[1].lastFailure, failure);
  assert.ok(value.wiki.every(item => item.status === 'unknown'));
});

test('processing-only queries leave metadata unknown and honor durable project/global filters', async () => {
  for (const processing of [{}, {operationId: 'batch', libraryItemId: 'item', offset: 2, limit: 3}, {destination: 'library_only'}]) {
    const c = connect(() => listResult([]));
    const value = await c.get('research_literature_status').invoke({processing});
    assert.equal(value.metadataImport.status, 'unknown'); assert.equal(value.metadataImport.reason, 'metadata_lookup_not_requested');
    assert.equal(c.calls.length, 1); assert.equal(c.calls[0].name, 'research.library.listAcquisition');
    assert.deepEqual(c.calls[0].request, {offset: 0, limit: 20, ...processing, projectId: 'project'});
    assert.deepEqual(value.processing.jobs, []); assert.equal(value.processing.total, 0);
  }
  const c = connect(() => listResult([])); await c.get('research_literature_status').invoke({});
  assert.deepEqual(c.calls[0].request, {offset: 0, limit: 20, projectId: 'project'});
});

test('a metadata receipt without a batch cannot imply fulltext success or query unrelated project jobs', async () => {
  const {acquisitionBatchId: _batch, processingQueued: _queued, ...metadataOnly} = metadataReceipt();
  const c = connect(() => metadataOnly);
  const value = await c.get('research_literature_status').invoke({metadataImport: {operationId: 'metadata-operation'}});
  assert.equal(value.metadataImport.status, 'completed'); assert.equal(c.calls.length, 1);
  for (const field of ['processing', 'acquisition', 'parsing', 'indexing', 'wiki']) {
    assert.equal(value[field].status, 'unknown'); assert.equal(value[field].reason, 'no_acquisition_batch_receipt');
  }
  await assertDeclaredOutput(c.get('research_literature_status'), value);
});

test('metadata receipts control batch/destination, preserve failures, and cannot cross project scope', async () => {
  const failedItem = {entryKey: 'doi:10.1234/failure', inputPositions: [0], libraryItemId: null, citationKey: null,
    disposition: 'failed', metadataUpdated: false, errorCode: 'invalid_doi', retryable: false, metadata: 'failed',
    attachment: 'not_requested', parse: 'not_requested', index: {scope: 'metadata', keyword: 'failed', vector: 'not_requested'}};
  const receipt = metadataReceipt({status: 'partial', destinationProjectId: null, items: [failedItem]});
  const c = connect(name => name === 'research.library.getImportOperation' ? receipt : listResult([]));
  const value = await c.get('research_literature_status').invoke({metadataImport: {requestId: 'request'}});
  assert.deepEqual(value.metadataImport.items, [failedItem]); assert.equal(value.metadataImport.status, 'partial');
  assert.equal(c.calls[1].request.destination, 'library_only');
  const other = connect(() => metadataReceipt({destinationProjectId: 'other'}));
  await assert.rejects(other.get('research_literature_status').invoke({metadataImport: {requestId: 'request'}}), /project_mismatch/);
  assert.equal(other.calls.length, 1);
});

test('literature pages retain every batch job and never substitute page counts for the total', async () => {
  const jobs = Array.from({length: 23}, (_, index) => job({id: `job-${index}`, libraryItemId: `item-${index}`}));
  const c = connect((name, request) => {
    assert.equal(name, 'research.library.listAcquisition');
    return {jobs: jobs.slice(request.offset, request.offset + request.limit), total: jobs.length,
      nextOffset: request.offset + request.limit < jobs.length ? request.offset + request.limit : null};
  });
  let offset = 0; const ids = [];
  do {
    const value = await c.get('research_literature_status').invoke({processing: {operationId: 'batch', offset, limit: 7}});
    assert.equal(value.processing.total, 23); assert.equal(value.acquisition.length, value.processing.jobs.length);
    ids.push(...value.processing.jobs.map(job => job.id)); offset = value.processing.nextOffset;
  } while (offset !== null);
  assert.deepEqual(ids, jobs.map(job => job.id)); assert.equal(c.calls.length, 4);
});

test('phase projections report actual blockers and unknown earlier phases even when an old PDF receipt exists', async () => {
  const receipt = {id: 'pdf', generation: 'old-generation', sha256: H, bytes: 100, sourceUrl: null, provider: 'fixture',
    version: 'unknown', license: null, doi: null, arxivId: null, relativePath: null, acquiredAt: time};
  const fields = ['acquisition', 'parsing', 'indexing', 'wiki'];
  for (const [stage, field] of [['resolve', 'acquisition'], ['download', 'acquisition'], ['import', 'acquisition'],
    ['parse', 'parsing'], ['index', 'indexing'], ['wiki', 'wiki']]) {
    for (const status of ['queued', 'running', 'blocked', 'failed', 'unavailable', 'cancelled']) {
      const c = connect(() => listResult([job({stage, status, errorCode: 'source_changed', receipt})]));
      const value = await c.get('research_literature_status').invoke({});
      for (const name of fields) {
        assert.equal(value[name][0].status, name === field ? status : 'unknown');
        assert.equal(value[name][0].errorCode, name === field ? 'source_changed' : null);
      }
      assert.deepEqual(value.processing.jobs[0].receipt, receipt);
      await assertDeclaredOutput(c.get('research_literature_status'), value);
    }
  }
  const c = connect(() => listResult([job({stage: 'wiki', status: 'ready'})]));
  const ready = await c.get('research_literature_status').invoke({});
  for (const field of fields) {assert.equal(ready[field][0].status, 'ready'); assert.equal(ready[field][0].basis, 'pipeline_ready');}
  await assertDeclaredOutput(c.get('research_literature_status'), ready);
});

test('literature aggregate rejects forged ownership, mixed batch scopes and invalid independent pagination', async () => {
  const c = connect(), read = c.get('research_literature_status');
  for (const request of [
    {projectId: 'other'}, {owner: 'thread:other'}, {metadataImport: {}},
    {metadataImport: {requestId: 'r', operationId: 'o'}}, {metadataImport: {requestId: 'r', limit: 31}},
    {metadataImport: {requestId: 'r', projectId: 'other'}}, {processing: {projectId: 'other'}},
    {processing: {limit: 51}}, {processing: {offset: -1}}, {processing: {generation: 'forged'}},
    {metadataImport: {requestId: 'r'}, processing: {operationId: 'other-batch'}},
    {metadataImport: {requestId: 'r'}, processing: {destination: 'library_only'}}
  ]) await assert.rejects(read.invoke(request));
  assert.equal(c.calls.length, 0);
});

test('read failures and aborted calls propagate, while metadata and processing cancel/retry remain independent', async () => {
  const error = new Error('source no longer available');
  for (const [name, request] of [['research_project_status', {view: 'summary'}],
    ['research_project_status', {view: 'runs', runId: 'run'}], ['research_inspect_workflow', {kind: 'workflow'}],
    ['research_literature_status', {}], ['research_literature_status', {metadataImport: {requestId: 'request'}}]]) {
    const failing = connect(() => {throw error;});
    await assert.rejects((name === 'research_inspect_workflow' ? failing.getInspection() : failing.get(name)).invoke(request), value => value === error);
    const stopped = connect(); stopped.controller.abort(new Error('stopped-before-read'));
    await assert.rejects((name === 'research_inspect_workflow' ? stopped.getInspection() : stopped.get(name)).invoke(request), /stopped-before-read/); assert.equal(stopped.calls.length, 0);
  }
  const controller = new AbortController(), c = connect(() => {
    controller.abort(new Error('stopped-after-read')); return metadataReceipt();
  }, {controller});
  await assert.rejects(c.get('research_literature_status').invoke({metadataImport: {requestId: 'request'}}), /stopped-after-read/);
  assert.equal(c.calls.length, 1, 'must not query processing after the scope is revoked');
  for (const name of ['research_cancel_literature_import','research_cancel_literature_processing','research_retry_literature_processing']) {
    const independent = connect();
    assert.equal(independent.tools.some(tool => tool.name === name), false);
    assert.throws(() => independent.get(name), /missing registered tool/);
    assert.equal(independent.calls.length, 0, '取消/重试由真实宿主执行，不能从只读状态入口派发');
  }
  const invalid = connect(() => ({jobs: [job({stage: 'invented'})], total: 1, nextOffset: null}));
  await assert.rejects(invalid.get('research_literature_status').invoke({}));
});

test('project guidance pins a ready export to the actual current review cycle without claiming a read', async () => {
  const project = {id: 'project', title: 'Research', description: 'Goal', language: 'en', status: 'active', workspacePath: '/workspace'};
  const base = snapshot();
  const current = {...base, currentStage: 'export', stages: [
    {...base.stages[0], stage: 'figure', status: 'completed', gateApproved: true, artifactIds: ['current-figure']},
    {...base.stages[0], stage: 'writing', status: 'completed', gateApproved: true, artifactIds: ['historical-manuscript']},
    {...base.stages[0], stage: 'export', status: 'ready', activeRunId: null, artifactIds: [], lastError: null}
  ]};
  const cycle = {projectId: 'project', originArtifactId: 'historical-manuscript', manuscriptArtifactId: 'approved-revision',
    revisionRound: 1, status: 'accepted', reportArtifactIds: ['current-panel'], updatedAt: time};
  const fixtures = value => connect((name, request) => {
    if (name === 'research.projects.get') return project;
    if (name === 'research.workflow.get') return current;
    if (name === 'research.artifacts.count') return 7;
    assert.equal(name, 'research.workflow.reviewCycle');
    assert.deepEqual(request, {projectId: 'project'});
    return value;
  }).get('research_project_status');
  const result = await fixtures(cycle).invoke({view: 'summary'});
  assert.equal(result.data.nextActionActor, 'human');
  assert.deepEqual(result.data.nextActionSubjectIds, ['approved-revision', 'current-panel', 'current-figure']);
  assert.match(result.data.nextAction, /不得把候选当作已读取/u);
  const missing = await fixtures(null).invoke({view: 'summary'});
  assert.equal(missing.data.nextActionActor, 'agent');
  assert.match(missing.data.nextAction, /不使用历史稿件代替/u);
});
