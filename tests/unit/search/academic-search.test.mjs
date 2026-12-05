import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';

const compiled = await build({stdin: {contents: `
  export {createAcademicSearch} from './src/main/services/search/routing/academic-search';
  export {withLiteratureContext, literatureContext} from './src/main/services/literature-context';
  export {searchRequestSchema} from './src/shared/search-request';
`, resolveDir: process.cwd()}, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {createAcademicSearch, withLiteratureContext, literatureContext, searchRequestSchema} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const request = (value = {}) => searchRequestSchema.parse({query: 'graph learning', intent: 'academic', ...value});
const context = {owner: 'thread:fixture', projectId: 'project-fixture', runId: 'run-fixture'};
const now = () => Date.parse('2026-01-15T12:00:00.000Z');
const record = {title: 'Graph learning', url: 'https://arxiv.org/abs/2401.00001', openAccessUrl: null,
  abstract: 'A scientific abstract.', publishedYear: 2024};
function found(overrides = {}) {
  return {searchId: 'search-fixture', executionId: 'execution-fixture', status: 'complete', warnings: [],
    candidates: [{candidateId: 'candidate-fixture', identity: 'arxiv:2401.00001', record, score: 1 / 61,
      origins: [{source: 'arxiv', rank: 1, retrievedAt: '2026-01-15T12:00:00.000Z', record}]}],
    sources: [{source: 'arxiv', status: 'ok'}], ...overrides};
}

test('academic delegation keeps trusted ownership, domain ranking and ledger identities', async () => {
  const calls = [];
  const search = createAcademicSearch({invoke: async (name, input, signal) => {
    calls.push({name, input, signal, owner: literatureContext().owner});
    return found();
  }}, now);
  const signal = new AbortController().signal;
  const result = await withLiteratureContext({...context, signal}, () => search(request({timeRange: 'week'}), {
    projectId: context.projectId, signal
  }));
  assert.equal(calls[0].name, 'research.literature.search');
  assert.equal(calls[0].owner, context.owner);
  assert.deepEqual(calls[0].input, {query: 'graph learning', limit: 5, maxPages: 1,
    projectId: context.projectId, dateFrom: '2026-01-08', dateTo: '2026-01-15'});
  assert.equal(calls[0].signal, signal);
  assert.equal(result.ok, true);
  assert.equal(result.results[0].provider, 'arxiv');
  assert.equal(result.results[0].publishedAt, null); // A publication year is not an exact timestamp.
  assert.equal(result.results[0].untrusted, true);
  assert.deepEqual(result.results[0].academic, {searchId: 'search-fixture', executionId: 'execution-fixture',
    candidateId: 'candidate-fixture', identity: 'arxiv:2401.00001'});
});

test('unsupported academic filters fail explicitly without spending a web or academic request', async () => {
  let calls = 0;
  const search = createAcademicSearch({invoke: async () => {calls++; return found();}}, now);
  for (const value of [{language: 'zh'}, {includeDomains: ['arxiv.org']}, {excludeDomains: ['example.com']}, {query: 'x'.repeat(1001)}]) {
    const result = await withLiteratureContext(context, () => search(request(value), {}));
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'search_invalid_request');
  }
  assert.equal(calls, 0);
});

test('academic scope is required and cannot be changed by an execution argument', async () => {
  const search = createAcademicSearch({invoke: async () => {throw new Error('must_not_dispatch');}}, now);
  await assert.rejects(search(request(), {}), /literature_execution_context_required/);
  await assert.rejects(withLiteratureContext(context, () => search(request(), {projectId: 'other'})), /context_mismatch/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(withLiteratureContext({...context, signal: controller.signal}, () => search(request(), {})), {name: 'AbortError'});
});

test('failed and partial domain sources remain recoverable while unsafe URLs are excluded', async () => {
  const failed = createAcademicSearch({invoke: async () => found({status: 'failed'})}, now);
  const result = await withLiteratureContext(context, () => failed(request(), {}));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'search_academic_unavailable');
  const data = found({status: 'partial'});
  data.candidates[0].record = {...record, url: 'http://127.0.0.1/private'};
  const partial = createAcademicSearch({invoke: async () => data}, now);
  const response = await withLiteratureContext(context, () => partial(request(), {}));
  assert.equal(response.ok, true);
  assert.equal(response.results.length, 0);
  assert(response.warnings.length > 0);
});
