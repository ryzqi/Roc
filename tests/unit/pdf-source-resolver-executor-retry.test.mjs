import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {mkdtemp, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

const directory = await mkdtemp(join(tmpdir(), 'roc-pdf-executor-retry-'));
after(() => rm(directory, {recursive: true, force: true}));
await symlink(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
const outfile = join(directory, 'fixture.mjs');
// One module graph preserves the SearchProviderError identity across the resolver and executor.
await build({stdin: {contents: `
  export * from './src/main/plugins/research/pdf-source-resolver';
  export * from './src/main/plugins/research/literature-pdf-acquisition';
  export * from './src/main/plugins/research/literature-service';
  export * from './src/main/services/search/providers/academic/academic-provider-transport';
  export * from './src/main/services/search/providers/provider-executor';
  export * from './src/main/services/search/credentials/key-health-store';
  export * from './src/main/services/search/credentials/key-scheduler';
  export * from './src/main/services/search/quota/quota-manager';
  export * from './src/main/services/search/config/search-config-defaults';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node',
target: 'node22', logLevel: 'silent'});
const api = await import(outfile);
const immediate = () => new Promise(resolve => setImmediate(resolve));
async function flush() {for (let step = 0; step < 20; step++) await immediate();}
async function until(predicate) {
  for (let step = 0; step < 3000 && !predicate(); step++) await immediate();
  assert.ok(predicate(), 'expected dispatch or accounting did not finish');
  await flush();
}
function timers(t) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-07T00:00:00Z')});
  t.mock.method(Math, 'random', () => 0.5);
}
async function fixture(credentials = []) {
  const root = await mkdtemp(join(directory, 'state-'));
  const config = api.createDefaultSearchConfig();
  config.providers.openalex.credentials = credentials;
  let advanced = 0;
  const now = () => Date.now() + advanced;
  const health = new api.KeyHealthStore(now);
  const quota = new api.QuotaManager(root, now);
  await quota.initialize();
  const waits = [], events = [];
  const executor = new api.ProviderExecutor({config: {get: async () => structuredClone(config)},
    credentials: {read: async () => 'isolated-fixture-credential', readForTest: async () => 'isolated-fixture-credential'},
    health, scheduler: new api.ProviderKeyScheduler(health), quota, registry: new Map(), now,
    wait: async ms => {waits.push(ms); advanced += ms;}, random: () => 0.5, onEvent: event => events.push(event)});
  const transport = new api.AcademicProviderTransport(executor, {get: async () => structuredClone(config)},
    async () => {assert.fail('resolver must inject its offline fetch');});
  return {transport, quota, waits, events, config};
}

test('real academic executor and PDF resolver share at most four transient dispatches and account each once', async t => {
  timers(t);
  const f = await fixture();
  let calls = 0, cancelled = 0;
  const pending = api.resolvePdfSources({pmcid: 'PMC1234'}, new AbortController().signal, {academicProviders: f.transport,
    fetch: async () => {
      calls++;
      return new Response(new ReadableStream({cancel() {cancelled++;}}), {status: 429});
    }});
  await until(() => cancelled === 1 && f.events.filter(event => event.dispatched).length === 1);
  for (const [index, delayMs] of [1500, 3000, 6000].entries()) {
    t.mock.timers.tick(delayMs - 1); await flush(); assert.equal(calls, index + 1);
    t.mock.timers.tick(1);
    await until(() => cancelled === index + 2 && f.events.filter(event => event.dispatched).length === index + 2);
  }
  assert.deepEqual(await pending, []);
  assert.equal(calls, 4);
  assert.equal(f.quota.records().length, 4);
  assert.ok(f.quota.records().every(record => record.requestType === 'paper_acquisition'));
  assert.deepEqual(f.waits, [], 'executor must not add a second transient backoff loop');
});

test('durable PDF stages dispatch once through the real executor across four claims and keep Retry-After and jitter', async t => {
  timers(t);
  const f = await fixture();
  let calls = 0, cancelled = 0;
  const governor = {async acquire() {return () => {};}, responseLimits() {}, success() {}, failure() {}};
  const worker = new api.LiteraturePdfAcquisition({getProject: () => ({workspacePath: '/tmp/pdf-retry-fixture'})},
    {get: () => ({metadata: {source: 'europe_pmc', externalId: 'PMC:PMC1234', publishedYear: 2024}, sources: []}),
      getIdentifiers: () => ({records: [], nextOffset: null})}, {}, () => {}, governor,
    {resolver: {academicProviders: f.transport, retryRequests: true, fetch: async () => {
      calls++;
      return new Response(new ReadableStream({cancel() {cancelled++;}}), {status: 429, headers: {'retry-after': '120'}});
    }}, now: () => Date.now(), random: () => 0.5});
  for (const attempts of [0, 1, 2, 3]) {
    const result = await worker.process({stage: 'resolve', projectId: 'project', libraryItemId: 'paper',
      id: 'job', generation: 'g', title: 'Paper', source: null, attempts}, new AbortController().signal, () => {});
    assert.equal(result.status, attempts < 3 ? 'queued' : 'failed');
    const delay = Math.max(120000, 30000 * 2 ** attempts + 2500);
    if (attempts < 3) assert.equal(result.nextRetryAt, new Date(Date.now() + delay).toISOString());
    else assert.equal(result.nextRetryAt, undefined);
    assert.equal(calls, attempts + 1);
    assert.equal(cancelled, attempts + 1);
    assert.equal(f.quota.records().length, attempts + 1);
    assert.deepEqual(f.waits, [], 'the durable scheduler owns the next attempt');
    t.mock.timers.tick(delay);
  }
  assert.equal(f.events.filter(event => event.dispatched).length, 4);
});

test('durable academic network and timeout failures never start an executor retry loop', async t => {
  timers(t);
  for (const failure of [new TypeError('fetch failed'), new DOMException('timed out', 'TimeoutError')]) {
    const f = await fixture();
    let calls = 0;
    const worker = new api.LiteraturePdfAcquisition({getProject: () => ({workspacePath: '/tmp/pdf-retry-fixture'})},
      {get: () => ({metadata: {source: 'europe_pmc', externalId: 'PMC:PMC1234'}, sources: []}),
        getIdentifiers: () => ({records: [], nextOffset: null})}, {}, () => {},
      {async acquire() {return () => {};}, responseLimits() {}, success() {}, failure() {}},
      {resolver: {academicProviders: f.transport, retryRequests: true, fetch: async () => {calls++; throw failure;}},
        now: () => Date.now(), random: () => 0});
    for (let attempts = 0; attempts < 4; attempts++) {
      const result = await worker.process({stage: 'resolve', projectId: 'project', libraryItemId: 'paper',
        id: 'job', generation: 'g', title: 'Paper', source: null, attempts}, new AbortController().signal, () => {});
      assert.equal(result.status, attempts < 3 ? 'queued' : 'failed');
      assert.equal(calls, attempts + 1);
      assert.equal(f.quota.records().length, attempts + 1);
      assert.deepEqual(f.waits, []);
      t.mock.timers.tick(120000);
    }
    assert.equal(f.events.filter(event => event.dispatched).length, 4);
  }
});

test('durable PDF claims suppress retries in the native literature transport', async t => {
  timers(t);
  let calls = 0, cancelled = 0;
  const governor = {async acquire() {return () => {};}, responseLimits() {}, success() {}, failure() {},
    observe() {return {state: 'healthy'};}};
  const native = new api.LiteratureSearchService(async () => {
    calls++;
    return new Response(new ReadableStream({cancel() {cancelled++;}}), {status: 503, headers: {'retry-after': '120'}});
  }, governor, {execute: async () => assert.fail('DataCite uses the native transport')});
  t.after(() => native.shutdown());
  const worker = new api.LiteraturePdfAcquisition({getProject: () => ({workspacePath: '/tmp/pdf-retry-fixture'})},
    {get: () => ({metadata: {publishedYear: 2024}})}, {initialize: async () => {}, acquire: async ({signal}) => {
      const result = await native.readProviderJson({source: 'datacite', url: 'https://api.datacite.org/dois/10.5555/fixture',
        projectId: 'project', timeoutMs: 1000}, value => value, signal);
      assert.equal(result.requests.length, 1);
      assert.equal(result.requests[0].status, 503);
      throw Object.assign(new Error('research_pdf_http_retryable'), {retryAfterMs: result.retryAfterMs});
    }}, () => {}, governor, {resolver: {academicProviders: {}}, now: () => Date.now(), random: () => 0});
  for (let attempts = 0; attempts < 4; attempts++) {
    const result = await worker.process({stage: 'download', projectId: 'project', libraryItemId: 'paper',
      id: 'job', generation: 'g', title: 'Paper', attempts, source: {version: 1, candidates: [{url: 'https://repo.example/paper.pdf',
        provider: 'openalex', version: null, license: null, doi: null, arxivId: null, openAlexId: null}]}},
    new AbortController().signal, () => {});
    assert.equal(result.status, attempts < 3 ? 'queued' : 'failed');
    if (attempts < 3) assert.equal(result.nextRetryAt, new Date(Date.now() + 120000).toISOString());
    assert.equal(calls, attempts + 1);
    assert.equal(cancelled, attempts + 1);
    t.mock.timers.tick(120000);
  }
});

test('durable academic cancellation retains the caller reason and never redispatches', async t => {
  timers(t);
  for (const abortBeforeDispatch of [true, false]) {
    const f = await fixture();
    const controller = new AbortController(), reason = new Error('acquisition_cancelled');
    let calls = 0;
    const worker = new api.LiteraturePdfAcquisition({getProject: () => ({workspacePath: '/tmp/pdf-retry-fixture'})},
      {get: () => ({metadata: {source: 'europe_pmc', externalId: 'PMC:PMC1234'}, sources: []}),
        getIdentifiers: () => ({records: [], nextOffset: null})}, {}, () => {},
      {async acquire() {return () => {};}, responseLimits() {}, success() {}, failure() {}},
      {resolver: {academicProviders: f.transport, retryRequests: true, fetch: async (_url, {signal}) => {
        calls++;
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
      }}});
    if (abortBeforeDispatch) controller.abort(reason);
    const pending = worker.process({stage: 'resolve', projectId: 'project', libraryItemId: 'paper',
      id: 'job', generation: 'g', title: 'Paper', source: null, attempts: 0}, controller.signal, () => {}).catch(error => error);
    if (!abortBeforeDispatch) {
      await until(() => calls === 1);
      controller.abort(reason);
    }
    assert.equal(await pending, reason);
    t.mock.timers.tick(300000);
    await flush();
    assert.equal(calls, abortBeforeDispatch ? 0 : 1);
    assert.equal(f.quota.records().length, calls);
    assert.deepEqual(f.waits, []);
  }
});

test('invalid academic credentials retain their classification and are never replayed or bypassed anonymously', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const credentials = [{id, label: 'fixture', secretRef: `search_openalex_${id}`, enabled: true, priority: 0, masked: '••••',
    createdAt: '2026-12-07T00:00:00.000Z'}];
  const f = await fixture(credentials);
  let calls = 0;
  const failures = [];
  const resolve = () => api.resolvePdfSources({openAlexId: 'W123'}, new AbortController().signal,
    {academicProviders: f.transport, fetch: async () => {calls++; return new Response('', {status: 401});},
      retryRequests: true, onProviderError: (_provider, error) => failures.push(error)});
  assert.deepEqual(await resolve(), []);
  assert.ok(f.waits.every(ms => ms <= 1000), 'only the existing provider pacing may run while retiring an invalid credential');
  assert.deepEqual(await resolve(), []);
  assert.equal(calls, 1);
  assert.equal(f.quota.records().length, 1);
  assert.equal(failures[0].kind, 'invalid_key');
  assert.equal(failures[1].code, 'search_credentials_unavailable');
  assert.doesNotMatch(JSON.stringify([failures, f.events, f.quota.records()]), /isolated-fixture-credential/);
});
