import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {testArtifacts} from '../../../evaluation/tests/test-artifacts.mjs';

const outfile = join(testArtifacts('search-provider-retry'), 'api.mjs');
await build({stdin: {contents: `
  export * from './src/main/services/search/providers/provider-executor';
  export * from './src/main/services/search/providers/tavily-provider';
  export * from './src/main/services/search/providers/firecrawl-provider';
  export * from './src/main/services/search/providers/exa-provider';
  export * from './src/main/services/search/providers/firecrawl-reader-provider';
  export * from './src/main/services/search/providers/jina-reader-provider';
  export * from './src/main/services/search/credentials/key-health-store';
  export * from './src/main/services/search/credentials/key-scheduler';
  export * from './src/main/services/search/quota/quota-manager';
  export * from './src/main/services/search/config/search-config-defaults';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', logLevel: 'silent'});
const api = await import(outfile);
const credentialId = '00000000-0000-4000-8000-000000000001';
const searchRequest = {query: 'PRIVATE_SEARCH_QUERY', intent: 'general', depth: 'basic', maxResults: 1};
const readRequest = {url: 'https://example.com/document'};
const specs = [
  {Provider: api.TavilySearchProvider, id: 'tavily', endpoint: 'https://api.tavily.com/search',
    success: {results: [], usage: {credits: 1}}},
  {Provider: api.FirecrawlSearchProvider, id: 'firecrawl', endpoint: 'https://api.firecrawl.dev/v2/search',
    success: {success: true, data: {web: []}, creditsUsed: 2}},
  {Provider: api.ExaSearchProvider, id: 'exa', endpoint: 'https://api.exa.ai/search', success: {results: []}},
  {Provider: api.FirecrawlReadProvider, id: 'firecrawl', endpoint: 'https://api.firecrawl.dev/v2/scrape', read: true,
    success: {success: true, data: {markdown: 'Complete', metadata: {creditsUsed: 1}}}},
  {Provider: api.JinaReadProvider, id: 'jina', endpoint: 'https://r.jina.ai/', read: true,
    success: {data: {content: 'Complete', usage: {tokens: 3}}}}
];

async function fixture(t, spec, respond) {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No real remote requests'));
  const directory = await mkdtemp(join(tmpdir(), 'roc-adapter-retry-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let timestamp = Date.parse('2026-12-07T00:00:00Z');
  const now = () => timestamp, config = api.createDefaultSearchConfig(), settings = config.providers[spec.id];
  settings.enabled = true;
  settings.credentials = [{id: credentialId, label: 'Fixture', secretRef: `search_${spec.id}_${credentialId}`,
    enabled: true, priority: 0, masked: '••••', createdAt: new Date(timestamp).toISOString()}];
  const quota = new api.QuotaManager(directory, now); quota.initialize();
  const health = new api.KeyHealthStore(now, directory); health.initialize(config);
  const calls = [], reads = [], events = [], waits = [], failures = [], validated = [];
  const provider = new spec.Provider({validateTarget: async url => {validated.push(url); return new URL(url);},
    fetchImpl: async (url, init) => {
      calls.push({url, init});
      const records = quota.records();
      assert.equal(records.length, calls.length, 'reserve each HTTP request before dispatch');
      assert.equal(records.filter(row => row.state === 'completed').length, calls.length - 1);
      assert.equal(records.at(-1).state, 'dispatched');
      const stored = JSON.parse(await readFile(join(directory, 'search-health.json'), 'utf8'));
      failures.push(stored.accounts.find(row => row.providerId === spec.id).state.failures);
      return respond(calls.length);
    }});
  const read = async (_id, key) => {reads.push(key); return 'PRIVATE_PROVIDER_CREDENTIAL';};
  const executor = new api.ProviderExecutor({config: {get: async () => structuredClone(config)},
    credentials: {read, readForTest: read}, scheduler: new api.ProviderKeyScheduler(health), health, quota,
    registry: new Map(spec.read ? [] : [[spec.id, provider]]),
    readRegistry: new Map(spec.read ? [[spec.id, provider]] : []), now, random: () => 0.5,
    wait: async ms => {waits.push(ms); timestamp += ms;}, onEvent: event => events.push(event)});
  return {calls, reads, events, waits, failures, validated, quota, health, settings, provider,
    run: () => spec.read ? executor.executeRead(spec.id, readRequest, {runId: 'run_adapter_retry'})
      : executor.execute(spec.id, searchRequest, {runId: 'run_adapter_retry'})};
}

for (const spec of specs) test(`${spec.id} ${spec.read ? 'read' : 'search'} HTTP retries retain four independent credential, budget and health records`, async t => {
  const f = await fixture(t, spec, count => count < 4
    ? new Response('PRIVATE_UPSTREAM_DIAGNOSTIC', {status: 503}) : Response.json(spec.success));
  await f.run();
  assert.equal(f.calls.length, 4);
  assert.deepEqual(f.reads, Array(4).fill(credentialId));
  assert.deepEqual(f.failures, [0, 1, 2, 3], 'health persistence finishes before another dispatch');
  assert.deepEqual(f.waits, [1500, 3000, 60_000], 'respect the existing circuit after three availability failures');
  assert.ok(f.calls.every(call => call.url === spec.endpoint && call.init.redirect === 'error'));
  assert.ok(f.quota.records().every(row => row.state === 'completed' && row.runId === 'run_adapter_retry'));
  const estimate = f.provider.estimateUsage(spec.read ? readRequest : searchRequest);
  const lastUsage = spec.id === 'jina' ? 3 : estimate;
  const used = f.quota.snapshot(spec.id, f.settings.quotaGroup, f.settings.budget).estimatedUsed;
  assert.ok(Math.abs(used - (3 * estimate + lastUsage)) < 1e-9);
  assert.deepEqual(f.events.filter(event => event.dispatched).map(event => event.success), [false, false, false, true]);
  assert.equal(f.health.providerSnapshot(spec.id, f.settings).health, 'healthy');
  if (spec.read) assert.equal(f.validated.length, 5, 'validate the target before every HTTP attempt and the returned URL');
  assert.doesNotMatch(JSON.stringify([f.events, f.quota.records()]), /PRIVATE_/);
});

test('actual adapters stop permanent, authentication and malformed-response failures after a single HTTP attempt', async t => {
  for (const spec of specs) await t.test(`${spec.id} ${spec.read ? 'read' : 'search'}`, async t => {
    for (const status of [400, 401, 402, 403, 404]) {
      const f = await fixture(t, spec, () => new Response('PRIVATE_UPSTREAM_DIAGNOSTIC', {status}));
      await assert.rejects(f.run());
      assert.equal(f.calls.length, 1, `HTTP ${status}`);
      assert.equal(f.quota.records().length, 1);
    }
    for (const malformed of [Response.json({unrecognized: 'PRIVATE_UPSTREAM_DIAGNOSTIC'}), new Response('not JSON')]) {
      const f = await fixture(t, spec, () => malformed);
      await assert.rejects(f.run(), {kind: 'provider_unavailable', retryable: false});
      assert.equal(f.calls.length, 1);
      assert.equal(f.quota.records().length, 1);
    }
  });
});

test('a transient target status retries the paid scrape with fresh budget without penalizing provider health', async t => {
  const spec = specs.find(spec => spec.id === 'firecrawl' && spec.read);
  const f = await fixture(t, spec, count => Response.json(count < 4 ? {success: true,
    data: {markdown: 'Unavailable', metadata: {statusCode: 503}}} : spec.success));
  assert.equal((await f.run()).content, 'Complete');
  assert.equal(f.calls.length, 4); assert.equal(f.quota.records().length, 4);
  assert.deepEqual(f.failures, [0, 0, 0, 0]); assert.deepEqual(f.waits, [1500, 3000, 6000]);
});

test('a buffered JSON socket failure releases its response before an accounted retry exposes only complete results', async t => {
  let firstBody, pulls = 0;
  const spec = specs[0];
  const f = await fixture(t, spec, count => {
    if (count > 1) {
      assert.equal(firstBody.locked, false);
      return Response.json(spec.success);
    }
    firstBody = new ReadableStream({pull(controller) {
      if (++pulls === 1) controller.enqueue(new TextEncoder().encode('{"results":['));
      else controller.error(Object.assign(new Error('opaque transport failure'), {code: 'ECONNRESET'}));
    }});
    return new Response(firstBody);
  });
  assert.deepEqual((await f.run()).items, []);
  assert.equal(f.calls.length, 2); assert.equal(f.quota.records().length, 2);
  assert.deepEqual(f.reads, [credentialId, credentialId]); assert.deepEqual(f.waits, [1500]);
});
