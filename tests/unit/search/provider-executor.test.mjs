import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

// One module graph preserves class identities across the executor and its real collaborators.
const compiled = await build({stdin: {contents: `
  export * from './src/main/services/search/providers/provider-executor';
  export * from './src/main/services/search/credentials/key-health-store';
  export * from './src/main/services/search/credentials/key-scheduler';
  export * from './src/main/services/search/errors/provider-errors';
  export * from './src/main/services/search/quota/quota-manager';
  export * from './src/main/services/search/quota/free-plan-policy';
  export * from './src/main/services/search/config/search-config-defaults';
`, resolveDir: process.cwd(), sourcefile: 'provider-executor-tests.ts'}, bundle: true, write: false,
format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent'});
const {ProviderExecutor, KeyHealthStore, ProviderKeyScheduler, SearchProviderError, QuotaManager,
  effectiveFreeBudget, createDefaultSearchConfig} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const keyA = '00000000-0000-4000-8000-000000000001';
const keyB = '00000000-0000-4000-8000-000000000002';
const request = {query: 'PRIVATE_QUERY_NOT_FOR_USAGE_LOGS', intent: 'general', depth: 'basic', maxResults: 1};

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'roc-search-executor-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let timestamp = Date.parse('2026-12-05T00:00:00Z');
  const now = () => timestamp;
  const config = createDefaultSearchConfig();
  const providerId = options.providerId ?? 'tavily';
  const settings = config.providers[providerId];
  settings.enabled = true;
  settings.credentials = options.anonymous ? [] : [keyA, keyB].map((id, index) => ({
    id, label: `Key ${index}`, secretRef: `search_${providerId}_${id}`, enabled: true, priority: index,
    masked: '••••', createdAt: new Date(timestamp).toISOString()
  }));
  const calls = [];
  const reads = [];
  const waits = [];
  const quota = new QuotaManager(directory, now);
  quota.initialize();
  const health = new KeyHealthStore(now);
  const scheduler = new ProviderKeyScheduler(health);
  const provider = {id: providerId, supportsAnonymous: options.supportsAnonymous ?? false,
    estimateUsage: () => options.estimate ?? 1,
    async search(input, credential, signal) {
      const call = {input, credential, signal, timestamp};
      calls.push(call);
      if (options.behavior) return options.behavior(call, calls.length);
      return {providerId, items: [{title: 'Result', url: 'https://example.com/', snippet: 'Found',
        publishedAt: null, originalRank: 1}], warnings: []};
    }};
  const read = async (mode, id) => {
    reads.push({mode, id});
    if (options.read) return options.read(mode, id);
    return `SENSITIVE_API_KEY_${id === keyA ? 'A' : 'B'}`;
  };
  const executor = new ProviderExecutor({config: {get: async () => structuredClone(config)},
    credentials: {read: (_providerId, id) => read('read', id), readForTest: (_providerId, id) => read('test', id)},
    scheduler, health, quota, registry: new Map([[providerId, provider]]), now,
    wait: async (milliseconds, signal) => {
      waits.push(milliseconds);
      if (options.wait) await options.wait(milliseconds, signal);
      timestamp += milliseconds;
    }});
  return {executor, provider, providerId, settings, health, quota, calls, reads, waits, directory,
    advance: ms => { timestamp += ms; },
    used: () => quota.snapshot(providerId, settings.quotaGroup, settings.budget).estimatedUsed,
    status: () => health.providerSnapshot(providerId, settings)};
}

test('ten requests rotate two keys, obey account pacing and persist no secret or query', async t => {
  const f = await fixture(t);
  const results = await Promise.all(Array.from({length: 10}, () => f.executor.execute('tavily', request, {runId: 'run_123'})));
  assert.deepEqual(results.map(result => result.credentialId), Array.from({length: 10}, (_, i) => i % 2 ? keyB : keyA));
  assert.deepEqual(f.waits, Array(9).fill(600));
  assert.equal(f.used(), 10);
  assert.equal(f.quota.records().every(record => record.state === 'completed' && record.runId === 'run_123'), true);
  const persisted = await readFile(join(f.directory, 'search-usage.json'), 'utf8');
  assert.doesNotMatch(persisted, /SENSITIVE_API_KEY|PRIVATE_QUERY/);
  assert.doesNotMatch(JSON.stringify(results), /SENSITIVE_API_KEY/);
});

test('401 invalid key and explicitly key-scoped 429 each allow one different key', async t => {
  for (const kind of ['invalid_key', 'key_rate_limited']) {
    const f = await fixture(t, {behavior: (call, count) => {
      if (count === 1) throw new SearchProviderError(kind, {retryAfterMs: 10_000});
      return {providerId: 'tavily', items: [], warnings: []};
    }});
    const result = await f.executor.execute('tavily', request);
    assert.equal(result.credentialId, keyB);
    assert.deepEqual(f.calls.map(call => call.credential.id), [keyA, keyB]);
    assert.equal(f.used(), 2, 'dispatched failures remain conservatively charged');
    assert.equal(f.status().credentials[0].status, kind === 'invalid_key' ? 'invalid' : 'cooldown');
  }
});

test('account 429 blocks every key and another request sends nothing during cooldown', async t => {
  const f = await fixture(t, {behavior: () => { throw new SearchProviderError('account_rate_limited', {retryAfterMs: 60_000}); }});
  await assert.rejects(f.executor.execute('tavily', request), error => error.kind === 'account_rate_limited');
  await assert.rejects(f.executor.execute('tavily', request), error => error.code === 'search_provider_cooldown');
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.equal(f.status().credentials.every(key => key.status === 'cooldown'), true);
});

test('quota exhaustion, timeout, 403 and provider failures never try another key', async t => {
  for (const kind of ['account_quota_exhausted', 'network_timeout', 'provider_forbidden', 'provider_unavailable']) {
    const f = await fixture(t, {behavior: () => { throw new SearchProviderError(kind); }});
    await assert.rejects(f.executor.execute('tavily', request), error => error.kind === kind);
    assert.equal(f.calls.length, 1);
    assert.equal(f.used(), 1);
    if (kind === 'account_quota_exhausted') {
      await assert.rejects(f.executor.execute('tavily', request), error => error.kind === kind);
      assert.equal(f.calls.length, 1);
    }
  }
});

test('damaged ciphertext affects only its key, does not reserve quota and never leaks its error', async t => {
  const f = await fixture(t, {read: (_mode, id) => {
    if (id === keyA) throw new Error('DECRYPT_ERROR_CONTAINING_SENSITIVE_API_KEY');
    return 'GOOD_KEY';
  }});
  const result = await f.executor.execute('tavily', request);
  assert.equal(result.credentialId, keyB);
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.equal(f.status().credentials[0].status, 'invalid');
  assert.doesNotMatch(JSON.stringify(f.status()), /DECRYPT_ERROR|SENSITIVE_API_KEY/);
});

test('local free cap is shared by keys and cannot be increased by configuration', async t => {
  const f = await fixture(t, {estimate: 400});
  f.settings.budget.localHardLimit = 100_000;
  await f.executor.execute('tavily', request);
  await f.executor.execute('tavily', request);
  await assert.rejects(f.executor.execute('tavily', request), error => error.code === 'search_local_budget_exhausted');
  assert.equal(f.calls.length, 2);
  assert.equal(f.used(), 800);
  assert.equal(f.status().health, 'healthy', 'local cap does not permanently exhaust the upstream account');
});

test('free policy preserves unit and period and accepts only lower local budgets', () => {
  assert.deepEqual(effectiveFreeBudget('tavily', {unit: 'credits', period: 'calendar_month', localHardLimit: 10_000}),
    {unit: 'credits', period: 'calendar_month', localHardLimit: 800});
  assert.equal(effectiveFreeBudget('exa', {unit: 'usd', period: 'calendar_month', localHardLimit: 3}).localHardLimit, 3);
  for (const budget of [{unit: 'usd', period: 'calendar_month', localHardLimit: 8},
    {unit: 'credits', period: 'utc_day', localHardLimit: 800}]) {
    assert.throws(() => effectiveFreeBudget('tavily', budget), error => error.code === 'search_free_budget_invalid');
  }
});

test('already cancelled requests neither read credentials nor reserve quota', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  controller.abort(new Error('PRIVATE_ABORT_REASON'));
  await assert.rejects(f.executor.execute('tavily', request, {signal: controller.signal}),
    error => error.name === 'AbortError' && !error.message.includes('PRIVATE_ABORT'));
  assert.equal(f.reads.length, 0);
  assert.equal(f.quota.records().length, 0);
});

test('cancellation of a known unsent reservation refunds the charge without penalizing health', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  const reserve = f.quota.reserve.bind(f.quota);
  f.quota.reserve = async input => { const reservation = await reserve(input); controller.abort(); return reservation; };
  await assert.rejects(f.executor.execute('tavily', request, {signal: controller.signal}), {name: 'AbortError'});
  assert.equal(f.calls.length, 0);
  assert.equal(f.used(), 0);
  assert.equal(f.quota.records()[0].state, 'completed');
  assert.equal(f.status().credentials[0].status, 'untested');
});

test('cancellation after dispatch retains the uncertain charge and never rotates', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {behavior: () => { controller.abort(); throw new Error('SECRET_NETWORK_ABORT'); }});
  await assert.rejects(f.executor.execute('tavily', request, {signal: controller.signal}), {name: 'AbortError'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.equal(f.status().credentials[0].status, 'untested');
  assert.equal(f.status().health, 'healthy');
});

test('queued cancellation rejects promptly and cannot dispatch after the prior request finishes', async t => {
  const started = deferred();
  const finish = deferred();
  const f = await fixture(t, {behavior: async () => {
    started.resolve(); await finish.promise;
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  const first = f.executor.execute('tavily', request);
  await started.promise;
  const controller = new AbortController();
  const second = f.executor.execute('tavily', request, {signal: controller.signal});
  controller.abort();
  await assert.rejects(second, {name: 'AbortError'});
  assert.equal(f.calls.length, 1);
  finish.resolve();
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1);
  assert.equal(f.reads.length, 1);
  assert.equal(f.used(), 1);
});

test('a disabled replacement key can be explicitly tested without enabling it', async t => {
  const f = await fixture(t);
  f.settings.enabled = false;
  f.settings.credentials[1].enabled = false;
  const result = await f.executor.test('tavily', keyB);
  assert.equal(result.ok, true);
  assert.deepEqual(f.reads, [{mode: 'test', id: keyB}]);
  assert.equal(f.settings.enabled, false);
  assert.equal(f.settings.credentials[1].enabled, false);
  assert.equal(f.quota.records()[0].requestType, 'credential_test');
  assert.equal(f.calls[0].input.maxResults, 1);
  await assert.rejects(f.executor.execute('tavily', request), error => error.code === 'search_provider_disabled');
  assert.equal(f.calls.length, 1);
});

test('manual invalid-key recovery respects account cooldown and exhaustion', async t => {
  const f = await fixture(t);
  const keyContext = {providerId: 'tavily', quotaGroup: f.settings.quotaGroup, credentialId: keyA};
  f.health.recordFailure(f.health.acquire(keyContext), new SearchProviderError('invalid_key'));
  assert.equal((await f.executor.test('tavily', keyA)).ok, true);
  assert.equal(f.status().credentials[0].status, 'healthy');
  f.health.recordFailure(f.health.acquire(keyContext), new SearchProviderError('account_rate_limited', {retryAfterMs: 60_000}));
  assert.equal((await f.executor.test('tavily', keyA)).ok, false);
  assert.equal(f.calls.length, 1);
  f.advance(60_000);
  assert.equal((await f.executor.test('tavily', keyA)).ok, true);
  f.health.recordFailure(f.health.acquire(keyContext), new SearchProviderError('account_quota_exhausted'));
  assert.equal((await f.executor.test('tavily', keyA)).code, 'account_quota_exhausted');
  assert.equal(f.calls.length, 2);
});

test('provider test selects exactly one key and returns safe diagnostics without fallback', async t => {
  const f = await fixture(t, {behavior: () => { throw new SearchProviderError('invalid_key'); }});
  const result = await f.executor.test('tavily', null);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'invalid_key');
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE_API_KEY/);
});

test('anonymous access requires an explicit capability and never bypasses unhealthy enabled keys', async t => {
  const publicProvider = await fixture(t, {anonymous: true, supportsAnonymous: true});
  assert.equal((await publicProvider.executor.execute('tavily', request)).credentialId, null);
  assert.equal(publicProvider.reads.length, 0);
  const noAnonymous = await fixture(t, {anonymous: true});
  await assert.rejects(noAnonymous.executor.execute('tavily', request), error => error.code === 'search_credential_missing');
  assert.equal(noAnonymous.calls.length, 0);
  const configured = await fixture(t, {supportsAnonymous: true,
    behavior: () => { throw new SearchProviderError('invalid_key'); }});
  await assert.rejects(configured.executor.execute('tavily', request), error => error.kind === 'invalid_key');
  assert.equal(configured.calls.length, 2);
  assert.equal(configured.calls.every(call => call.credential !== null), true);
  await assert.rejects(configured.executor.execute('tavily', request), error => error.code === 'search_credentials_unavailable');
  assert.equal(configured.calls.length, 2);
});

test('unexpected higher upstream usage is accounted and blocks future requests for all keys', async t => {
  const f = await fixture(t, {behavior: () => ({providerId: 'tavily', items: [], warnings: [], actualUsage: 2})});
  await assert.rejects(f.executor.execute('tavily', request), error => error.kind === 'account_quota_exhausted');
  assert.equal(f.used(), 2);
  await assert.rejects(f.executor.execute('tavily', request), error => error.kind === 'account_quota_exhausted');
  assert.equal(f.calls.length, 1);
});

test('unknown upstream exceptions are sanitized and charged once, without retry', async t => {
  const f = await fixture(t, {behavior: () => { throw new Error('SENSITIVE_API_KEY_IN_UPSTREAM_ERROR'); }});
  await assert.rejects(f.executor.execute('tavily', request), error => {
    assert.equal(error.kind, 'provider_unavailable');
    assert.doesNotMatch(`${error.stack}${JSON.stringify(error)}`, /SENSITIVE_API_KEY/);
    return true;
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
});

test('cancellation while pacing sends no second request and does not reserve its budget', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {wait: () => { controller.abort(); }});
  await f.executor.execute('tavily', request);
  await assert.rejects(f.executor.execute('tavily', request, {signal: controller.signal}), {name: 'AbortError'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.quota.records().length, 1);
  assert.equal(f.used(), 1);
});
