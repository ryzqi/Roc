import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {HumanMessage, SystemMessage} from '@langchain/core/messages';
import {ChatOpenAI} from '@langchain/openai';
import {executorInput} from '../../evaluation/lib/tool-exposure/inventory.mjs';
import {compileScenario, createMcpFixture, inventoryScenarios} from '../../evaluation/lib/tool-exposure/fixtures.mjs';
import {loadInventoryRuntime} from '../../evaluation/lib/tool-exposure/runtime.mjs';

let runtime;
before(async () => {runtime = await loadInventoryRuntime();});
after(async () => {await runtime?.dispose();});

const digest = 'a'.repeat(64);
const time = '2026-12-08T00:00:00.000Z';
function fixtureSnapshot(projectId) {
  return {projectId, projectStatus: 'active', currentStage: 'writing', lastEvent: null,
    stages: [{stage: 'writing', status: 'running', activeRunId: 'writing-run', artifactIds: [],
      enteredAt: time, completedAt: null, gateRequired: true, gateApproved: false, lastError: null}]};
}

async function setup(respond = name => assert.fail(`unexpected capability: ${name}`)) {
  const a = runtime.api;
  const scenario = inventoryScenarios(a.chatRunModeSchema.options).find(s => s.id === 'chat/research');
  const manifest = compileScenario(a, scenario, createMcpFixture(a));
  const requests = [];
  const {runTools} = await a.createExecutorTools({...executorInput(scenario, manifest, () => []),
    capabilities: {invoke: async (name, input) => {
      requests.push({name, input});
      return respond(name, input, scenario.researchProjectId);
    }}});
  const findTool = name => {
    const actual = runTools.find(tool => tool.name === name);
    assert.ok(actual, `expected registered tool: ${name}`);
    return actual;
  };
  const providerTools = async (group, ...names) => {
    let definitions;
    const model = new ChatOpenAI({model: 'description-contract-fixture', apiKey: 'fixture-only', maxRetries: 0,
      configuration: {baseURL: 'https://description-contract.invalid/v1', fetch: async (_url, init) => {
        definitions = JSON.parse(String(init.body)).tools;
        return new Response(JSON.stringify({
          id: 'description-fixture', object: 'chat.completion', created: 0, model: 'description-contract-fixture',
          choices: [{index: 0, finish_reason: 'stop', message: {role: 'assistant', content: 'Fixture response.'}}]
        }), {headers: {'content-type': 'application/json'}});
      }}});
    const policy = a.createEffectiveToolPolicy(manifest, 'main', 'run', {initialGroup: group});
    const middleware = a.createRocToolExposureMiddleware(policy);
    await middleware.wrapModelCall({model, tools: runTools,
      messages: [new HumanMessage(names.join('；'))], systemMessage: new SystemMessage('Offline fixture.'),
      runtime: {}, state: {}}, request => model.bindTools(request.tools).invoke(request.messages));
    assert.ok(Array.isArray(definitions), 'the OpenAI transport received real exposed definitions');
    assert.ok(definitions.length <= 13, 'each actual provider call stays within its core plus selected extension budget');
    for (const name of names) assert.equal(definitions.find(d => d.function.name === name)?.function.description,
      findTool(name).description, name);
    return new Map(definitions.map(item => [item.function.name, item.function]));
  };
  const call = async (name, args) => {
    const result = await findTool(name).invoke({name, args, id: 'description-fixture-call', type: 'tool_call'});
    assert.equal(result.name, name);
    assert.equal(result.tool_call_id, 'description-fixture-call');
    return JSON.parse(result.content);
  };
  return {runTools, providerTools, call, requests};
}

test('the provider sees a version-bound knowledge handoff, not a preview as proof', async () => {
  const f = await setup((name, _input, projectId) => {
    assert.equal(name, 'research.knowledge.context');
    return {derived: false, context: {chunkId: 'chunk', parentChunkId: 'parent', content: 'Original passage',
      locator: 'p. 2', start: 0, end: 16, totalChars: 16, indexedVersion: digest}, neighbors: []};
  });
  const definitions = new Map([
    ...await f.providerTools('evidence', 'research_search_knowledge', 'read_evidence_context'),
    ...await f.providerTools('evidence_capture', 'research_capture_evidence'),
    ...await f.providerTools('writing', 'research_prepare_writing_context', 'research_inspect_writing')
  ]);
  const descriptions = name => definitions.get(name).description;
  assert.match(descriptions('research_search_knowledge'), /预览.*chunkId.*indexedVersion/u);
  assert.match(descriptions('read_evidence_context'), /chunkId\/expectedIndexedVersion/u);
  assert.match(descriptions('research_capture_evidence'), /笔记.*无定位/u);
  assert.match(descriptions('research_prepare_writing_context'), /Wiki.*仅.*导航/u);
  assert.match(descriptions('research_inspect_writing'), /grounding.*已保存.*impact/u);
  const fields = definitions.get('read_evidence_context').parameters;
  assert.ok(fields.properties.expectedIndexedVersion);
  await assert.rejects(f.call('read_evidence_context', {view: 'text', chunkId: 'chunk'}));
  assert.deepEqual(f.requests, [], 'the text branch rejects a missing version before invoking the capability');
  const result = await f.call('read_evidence_context', {view: 'text', chunkId: 'chunk', expectedIndexedVersion: digest});
  assert.equal(result.view, 'text');
  assert.equal(result.data.context.indexedVersion, digest);
  assert.deepEqual(f.requests[0].input, {chunkId: 'chunk', expectedIndexedVersion: digest,
    maxChars: 6000, neighbors: true, projectId: 'inventory-project'});
});

test('Wiki search feedback uses available navigation and section reads pin the returned revision', async () => {
  const page = {id: 'page', projectId: 'inventory-project', title: 'Controls', kind: 'topic',
    revision: 4, updatedAt: time, job: null};
  const f = await setup(name => {
    if (name === 'research.wiki.search') return {pages: [{...page, matches: [{sectionId: 'methods',
      title: 'Methods', snippet: 'Use the original control.'}]}], mode: 'bm25', degradation: 'config_missing',
      indexedSections: 0, totalSections: 1, nextOffset: null};
    if (name === 'research.wiki.section') return {page, basisDigest: digest, nextOffset: null,
      section: {id: 'methods', title: 'Methods', body: 'Derived navigation only.', evidenceIds: [],
        claimIds: [], links: [], owner: 'assistant', status: 'current', dependencies: []}};
    assert.fail(name);
  });
  const definitions = await f.providerTools('wiki_read', 'wiki_search', 'wiki_read');
  assert.ok(!definitions.has('research_wiki_read_section'));
  assert.match(definitions.get('wiki_read').description, /section.*sectionId\/expectedRevision.*offset/u);
  const found = await f.call('wiki_search', {kind: 'page', query: 'method'});
  assert.equal(found.kind, 'page');
  assert.doesNotMatch(found.data.scientificReview, /research_wiki_read_section/u);
  assert.match(found.data.scientificReview, /revision.*sectionId/u);
  const match = found.data.pages[0];
  const section = await f.call('wiki_read', {view: 'section', pageId: match.id,
    expectedRevision: match.revision, sectionId: match.matches[0].sectionId});
  assert.equal(section.data.page.revision, 4);
  assert.deepEqual(f.requests[1].input, {projectId: 'inventory-project', pageId: 'page', sectionId: 'methods',
    expectedRevision: 4, offset: 0, maxChars: 3000});
});

test('current stage feedback does not direct the model to a compatibility-only tool', async () => {
  const f = await setup((name, _input, projectId) => {
    if (name === 'research.workflow.get') return fixtureSnapshot(projectId);
    if (name === 'research.projects.get') return {id: projectId, title: 'Project', description: 'Goal',
      language: 'en', status: 'active', workspacePath: '/workspace'};
    if (name === 'research.artifacts.count') return 0;
    assert.fail(name);
  });
  const definitions = await f.providerTools('project', 'research_project_status');
  assert.equal(definitions.has('research_inspect_workflow'), false);
  assert.ok(!definitions.has('research_stage_runs'));
  assert.equal(definitions.has('research_run_stage'), false);
  const summary = await f.call('research_project_status', {view: 'summary'});
  await assert.rejects(f.call('research_inspect_workflow', {kind: 'workflow'}));
  assert.doesNotMatch(summary.data.nextAction, /research_stage_runs/u);
  assert.match(summary.data.nextAction, /runId/u);
  assert.equal(summary.data.stageStatus, 'running');
  assert.equal(summary.data.activeRunId, 'writing-run');
  assert.deepEqual(summary.data.stages, [{stage: 'writing', status: 'running', artifacts: 0}]);
});

test('literature import descriptions distinguish explicit entries from background readiness', async () => {
  const f = await setup();
  const definitions = await f.providerTools('literature_import', 'research_add_literature', 'research_literature_status');
  const add = definitions.get('research_add_literature');
  assert.ok(add.parameters.required.includes('entries'));
  assert.deepEqual([add.parameters.properties.entries.minItems, add.parameters.properties.entries.maxItems], [1, 30]);
  assert.match(add.description, /entries.*1.*30/u);
  assert.doesNotMatch(add.description, /未指定数量时选 5 篇/u);
  assert.match(add.description, /元数据.*排队.*全文/u);
  await assert.rejects(f.call('research_add_literature', {requestId: 'fixture-import'}));
  assert.deepEqual(f.requests, [], 'omitted entries are rejected, not silently imported');
});
