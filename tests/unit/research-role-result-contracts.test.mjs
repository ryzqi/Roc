import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createResearchFixture, createResearchTestRoleTools, loadResearchTestApi} from './fixtures/research-test-kit.mjs';

let api;
before(async () => { api = await loadResearchTestApi(); });
after(() => api?.dispose());

function roleTools(f, {effects, capabilities = {}, signal = new AbortController().signal} = {}) {
  return new Map(createResearchTestRoleTools(api, {run: f.run, context: f.repository.runs.getContext(f.run.id),
    repository: f.repository, capabilities, effects, signal}).map(tool => [tool.name, tool]));
}

test('stage filesystem results validate actual projections and preserve text pagination without JSON conversion', async () => {
  const f = createResearchFixture(api, 'experiment'), controller = new AbortController();
  const original = '  first\n"quoted"\r\n🚀 final  ', digest = 'a'.repeat(64);
  let value = {path: 'source.py', sha256: digest, revision: 2, content: original}, failure;
  const effects = {async readWorkspaceFile(runId, projectId, path) {
    assert.equal(runId, f.run.id); assert.equal(projectId, f.project.id); assert.equal(path, 'source.py');
    if (failure) throw failure;
    return value;
  }};
  try {
    const read = roleTools(f, {effects, signal: controller.signal}).get('read_workspace_file');
    const request = {path: 'source.py', offset: 2, limit: 11};
    assert.deepEqual(await read.invoke(request), {path: 'source.py', sha256: digest, revision: 2,
      content: original.slice(2, 13), totalChars: original.length, nextOffset: 13});
    assert.equal(read.metadata.outputSchema.properties.content.type, 'string');
    value = {...value, sha256: 'not-a-hash'};
    await assert.rejects(read.invoke(request), error => error.name === 'ZodError');
    failure = new Error('provider_failure');
    await assert.rejects(read.invoke(request), error => error === failure);
    controller.abort(new Error('cancelled_stage'));
    await assert.rejects(read.invoke(request), /cancelled_stage/);
  } finally { await f.close(); }
});

test('stage mutating tool validates before worker effect success and keeps output contract metadata', async () => {
  const f = createResearchFixture(api, 'experiment');
  try {
    let calls = 0;
    const save = roleTools(f, {effects: {async saveWorkspaceFile() {
      calls++;
      return {path: 'source.py', sha256: 'invalid', size: 10, revision: 1};
    }}}).get('save_workspace_file');
    assert.equal(save.metadata.outputSchema.properties.sha256.pattern, '^[a-f0-9]{64}$');
    await assert.rejects(save.invoke({path: 'source.py', content: 'print(42)\n', expectedHash: null}), error => error.name === 'ZodError');
    assert.equal(calls, 1);
    assert.equal(f.agentDb.prepare("SELECT COUNT(*) FROM agent_tool_effects WHERE tool_name='save_workspace_file' AND status='succeeded'").pluck().get(), 0);
  } finally { await f.close(); }
});

test('stage knowledge result keeps validated content distinct from full ranking artifact', async () => {
  const f = createResearchFixture(api, 'reading');
  try {
    f.repository.knowledge.upsertFromSource({id: 'paper', projectId: f.project.id, sourceType: 'experiment', sourceId: 'paper',
      title: 'Experiment', content: 'Setup\nMeasured needle result', embeddingPolicy: 'none',
      chunks: [{content: 'Setup context', locator: 'block:setup'}, {content: 'Measured needle result', locator: 'block:result'}]});
    let ranking;
    const search = roleTools(f, {capabilities: {async invoke(name, request) {
      assert.equal(name, 'research.knowledge.search');
      const result = await f.repository.knowledge.searchKnowledge({request, vector: null});
      ranking = result.ranking;
      return result;
    }}}).get('search_knowledge');
    const output = await search.invoke({type: 'tool_call', id: 'search', name: 'search_knowledge',
      args: {query: 'needle', limit: 1, withContext: true}});
    const content = JSON.parse(output.content);
    assert.equal(content.ranking, undefined);
    assert.deepEqual(output.artifact, ranking);
    assert.match(content.hits[0].context.context.content, /needle/);
    assert.equal(content.hits[0].context.derived, false);
  } finally { await f.close(); }
});
