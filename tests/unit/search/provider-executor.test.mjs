import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

// One module graph preserves class identities across the executor and its real collaborators.
const compiled = await build({stdin: {contents: `
  export * from './src/main/services/search/providers/provider-executor';
  export * from './src/main/services/search/credentials/key-health-store';
  export * from './src/main/services/search/credentials/key-scheduler';
  export * from './src/main/services/search/errors/provider-errors';
  export * from './src/main/services/search/errors/error-classifier';
  export * from './src/main/services/search/errors/read-errors';
  export * from './src/main/services/search/quota/quota-manager';
  export * from './src/main/services/search/quota/free-plan-policy';
  export * from './src/main/services/search/config/search-config-defaults';
`, resolveDir: process.cwd(), sourcefile: 'provider-executor-tests.ts'}, bundle: true, write: false,
format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent'});
const {ProviderExecutor, KeyHealthStore, ProviderKeyScheduler, SearchProviderError, QuotaManager,
  ReadTargetError, classifyProviderHttpError, effectiveFreeBudget, createDefaultSearchConfig} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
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
  const health = new KeyHealthStore(now, options.durable ? directory : undefined);
  health.initialize(config);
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
    scheduler, health, quota, registry: new Map([[providerId, provider]]), readRegistry: options.readRegistry, now, onEvent: options.onEvent,
    random: options.random,
    wait: async (milliseconds, signal) => {
      waits.push(milliseconds);
      if (options.wait) await options.wait(milliseconds, signal);
      timestamp += milliseconds;
    }});
  return {executor, provider, providerId, config, settings, health, quota, calls, reads, waits, directory,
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

test('transient retries re-read one credential, reserve every attempt and honor the circuit before attempt four', async t => {
  const events = [], failuresBeforeDispatch = [];
  let f;
  f = await fixture(t, {durable: true, random: () => 0.5, onEvent: event => events.push(event), behavior: async (_call, count) => {
    const persisted = JSON.parse(await readFile(join(f.directory, 'search-health.json'), 'utf8'));
    failuresBeforeDispatch.push(persisted.accounts.find(account => account.providerId === 'tavily').state.failures);
    const records = f.quota.records();
    assert.equal(records.length, count, 'the new attempt has its own reservation before calling the provider');
    assert.ok(records.filter(record => record.state === 'completed').length === count - 1);
    if (count <= 3) throw classifyProviderHttpError({providerId: 'tavily', status: 503});
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  const result = await f.executor.execute('tavily', request, {requestId: 'retry_1', runId: 'run_retry'});
  assert.equal(result.credentialId, keyA);
  assert.deepEqual(f.calls.map(call => call.credential.id), [keyA, keyA, keyA, keyA]);
  assert.deepEqual(f.reads, Array(4).fill({mode: 'read', id: keyA}));
  assert.deepEqual(f.waits, [1500, 3000, 60_000], 'jittered backoff cannot bypass the existing circuit cooldown');
  assert.equal(f.used(), 4);
  assert.equal(f.quota.records().length, 4);
  assert.ok(f.quota.records().every(record => record.state === 'completed' && record.runId === 'run_retry'));
  assert.deepEqual(events.filter(event => event.dispatched).map(event => event.success), [false, false, false, true]);
  assert.equal(f.status().health, 'healthy');
  assert.deepEqual(failuresBeforeDispatch, [0, 1, 2, 3], 'each failed attempt is durable before the next dispatch');
  assert.doesNotMatch(JSON.stringify([events, f.quota.records()]), /SENSITIVE_API_KEY|PRIVATE_QUERY/);
});

test('an unsent credential failure does not consume a network retry attempt', async t => {
  const f = await fixture(t, {random: () => 0, read: (_mode, id) => {
    if (id === keyA) throw new Error('PRIVATE_DECRYPT_FAILURE');
    return 'SENSITIVE_API_KEY_B';
  }, behavior: (_call, count) => {
    if (count < 4) throw classifyProviderHttpError({providerId: 'tavily', status: 503});
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  assert.equal((await f.executor.execute('tavily', request)).credentialId, keyB);
  assert.equal(f.calls.length, 4);
  assert.equal(f.reads.length, 5);
  assert.equal(f.quota.records().length, 4);
  assert.equal(f.used(), 4);
  assert.equal(f.status().credentials[0].status, 'invalid');
});

test('transient failures stop after first plus three attempts and keep all uncertain charges', async t => {
  for (const status of [408, 425, 429, 500, 599]) {
    const f = await fixture(t, {random: () => 0, behavior: () => {
      throw classifyProviderHttpError({providerId: 'tavily', status});
    }});
    await assert.rejects(f.executor.execute('tavily', request), error => error.httpStatus === status);
    assert.equal(f.calls.length, 4, `HTTP ${status}`);
    assert.equal(f.used(), 4);
    assert.equal(f.quota.records().length, 4);
    assert.ok(f.calls.every(call => call.credential.id === keyA));
  }
});

test('a retry cannot reserve or send beyond the remaining local budget', async t => {
  const f = await fixture(t, {random: () => 0, behavior: () => {
    throw classifyProviderHttpError({providerId: 'tavily', status: 503});
  }});
  f.settings.budget.localHardLimit = 2;
  await assert.rejects(f.executor.execute('tavily', request), {code: 'search_local_budget_exhausted'});
  assert.equal(f.calls.length, 2);
  assert.equal(f.used(), 2);
  assert.equal(f.quota.records().length, 2);
});

test('cancellation during retry backoff never reads or reserves a second attempt', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {random: () => 0, wait: () => controller.abort(), behavior: () => {
    throw classifyProviderHttpError({providerId: 'tavily', status: 503});
  }});
  await assert.rejects(f.executor.execute('tavily', request, {signal: controller.signal}), {name: 'AbortError'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.reads.length, 1);
  assert.equal(f.quota.records().length, 1);
  assert.equal(f.used(), 1);
});

test('401 key recovery and explicitly key-scoped 429 can use a different key', async t => {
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

test('key-scoped rate limits still allow three retries when no alternative key remains', async t => {
  for (const keys of [[keyA], [keyA, keyB]]) {
    const f = await fixture(t, {random: () => 0, behavior: () => {
      throw classifyProviderHttpError({providerId: 'tavily', status: 429, rateLimitScope: 'key', retryAfter: '12'});
    }});
    f.settings.credentials = f.settings.credentials.filter(key => keys.includes(key.id));
    await assert.rejects(f.executor.execute('tavily', request), {kind: 'key_rate_limited'});
    assert.equal(f.calls.length, 4);
    assert.equal(f.reads.length, 4);
    assert.equal(f.used(), 4);
    assert.deepEqual(f.waits, [12_000, 12_000, 12_000]);
    assert.deepEqual(f.calls.map(call => call.credential.id), keys.length === 1 ? [keyA, keyA, keyA, keyA] : [keyA, keyB, keyB, keyB]);
  }
});

test('account 429 blocks every key and another request sends nothing during cooldown', async t => {
  const f = await fixture(t, {behavior: () => { throw new SearchProviderError('account_rate_limited', {retryAfterMs: 60_000}); }});
  await assert.rejects(f.executor.execute('tavily', request), error => error.kind === 'account_rate_limited');
  await assert.rejects(f.executor.execute('tavily', request), error => error.code === 'search_provider_cooldown');
  assert.equal(f.calls.length, 4);
  assert.equal(f.used(), 4);
  assert.equal(f.status().credentials.every(key => key.status === 'cooldown'), true);
});

test('quota exhaustion, 403 and malformed provider failures stop; timeouts retry the same key', async t => {
  for (const kind of ['account_quota_exhausted', 'network_timeout', 'provider_forbidden', 'provider_unavailable']) {
    const f = await fixture(t, {behavior: () => { throw new SearchProviderError(kind); }});
    await assert.rejects(f.executor.execute('tavily', request), error => error.kind === kind);
    const attempts = kind === 'network_timeout' ? 4 : 1;
    assert.equal(f.calls.length, attempts);
    assert.equal(f.used(), attempts);
    assert.ok(f.calls.every(call => call.credential.id === keyA));
    if (kind === 'account_quota_exhausted') {
      await assert.rejects(f.executor.execute('tavily', request), error => error.kind === kind);
      assert.equal(f.calls.length, 1);
    }
  }
});

test('Retry-After dates and long limits are not capped by the jittered local backoff', async t => {
  for (const retryAfter of ['172800', 'Mon, 07 Dec 2026 00:00:00 GMT', '2147484']) {
    const f = await fixture(t, {random: () => 0.75, behavior: (_call, count) => {
      if (count === 1) throw classifyProviderHttpError({providerId: 'tavily', status: 429, retryAfter,
        now: Date.parse('2026-12-05T00:00:00Z')});
      return {providerId: 'tavily', items: [], warnings: []};
    }});
    await f.executor.execute('tavily', request);
    assert.equal(f.calls.length, 2);
    assert.equal(f.waits.reduce((sum, wait) => sum + wait, 0), retryAfter === '2147484' ? 2_147_484_000 : 172_800_000);
    assert.ok(f.waits.every(wait => wait <= 2_147_483_647), 'Node timer overflow must not shorten the limit');
  }
});

test('configuration disabled during backoff prevents another credential read or reservation', async t => {
  for (const disable of [f => {f.settings.enabled = false;}, f => {f.settings.credentials[0].enabled = false;}]) {
    let f;
    f = await fixture(t, {wait: () => disable(f), behavior: () => {
      throw classifyProviderHttpError({providerId: 'tavily', status: 503});
    }});
    await assert.rejects(f.executor.execute('tavily', request));
    assert.equal(f.calls.length, 1);
    assert.equal(f.reads.length, 1);
    assert.equal(f.quota.records().length, 1);
  }
});

test('accounting failures after transient dispatch prevent a second request', async t => {
  const f = await fixture(t, {behavior: () => {throw classifyProviderHttpError({providerId: 'tavily', status: 503});}});
  f.quota.complete = async () => {throw new Error('PRIVATE_ACCOUNTING_FAILURE');};
  await assert.rejects(f.executor.execute('tavily', request), {code: 'search_execution_failed'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.waits.length, 0);
  assert.equal(f.used(), 1);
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

test('manual credential tests retry transient failures on only the selected key with full accounting', async t => {
  const f = await fixture(t, {random: () => 0, behavior: (_call, count) => {
    if (count < 4) throw classifyProviderHttpError({providerId: 'tavily', status: 503});
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  f.settings.enabled = false;
  f.settings.credentials[1].enabled = false;
  assert.equal((await f.executor.test('tavily', keyB)).ok, true);
  assert.deepEqual(f.reads, Array(4).fill({mode: 'test', id: keyB}));
  assert.equal(f.used(), 4);
  assert.ok(f.quota.records().every(record => record.requestType === 'credential_test' && record.state === 'completed'));
  assert.equal(f.status().credentials[1].lastFailureCode, null);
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

test('credential failure is durable before another key dispatches and survives restart', async t => {
  let f;
  f = await fixture(t, {durable: true, behavior: async (_call, count) => {
    if (count === 1) throw new SearchProviderError('invalid_key');
    const persisted = JSON.parse(await readFile(join(f.directory, 'search-health.json'), 'utf8'));
    assert.equal(persisted.credentials.find(key => key.credentialId === keyA).state.status, 'invalid');
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  await f.executor.execute('tavily', request);
  const restarted = new KeyHealthStore(Date.now, f.directory);
  restarted.initialize(f.config);
  assert.equal(restarted.credentialSnapshot({providerId: 'tavily', quotaGroup: f.settings.quotaGroup,
    credentialId: keyA}).status, 'invalid');
  assert.equal(f.calls.length, 2);
});

test('health damage before dispatch prevents network access and preserves diagnostic bytes', async t => {
  const f = await fixture(t, {durable: true});
  const path = join(f.directory, 'search-health.json');
  await writeFile(path, 'PRIVATE_HEALTH_DAMAGE');
  await assert.rejects(f.executor.execute('tavily', request), error => error.code === 'search_health_changed');
  assert.equal(f.calls.length, 0);
  assert.equal(f.reads.length, 0);
  assert.equal(f.used(), 0);
  assert.equal(await readFile(path, 'utf8'), 'PRIVATE_HEALTH_DAMAGE');
});

test('health persistence failure after dispatch prevents retry and retains uncertain charge', async t => {
  let f;
  f = await fixture(t, {durable: true, behavior: async () => {
    await writeFile(join(f.directory, 'search-health.json'), 'PRIVATE_HEALTH_DAMAGE');
    throw new SearchProviderError('invalid_key');
  }});
  await assert.rejects(f.executor.execute('tavily', request), error => /^search_health_/.test(error.code));
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.equal(await readFile(join(f.directory, 'search-health.json'), 'utf8'), 'PRIVATE_HEALTH_DAMAGE');
});

test('explicit account recovery sends one probe and preserves previously charged local usage', async t => {
  const f = await fixture(t, {durable: true, behavior: (_call, count) => {
    if (count === 1) throw new SearchProviderError('account_quota_exhausted');
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  await assert.rejects(f.executor.execute('tavily', request), error => error.kind === 'account_quota_exhausted');
  assert.equal((await f.executor.test('tavily', keyA)).code, 'account_quota_exhausted');
  assert.equal(f.calls.length, 1);
  const recovered = await f.executor.recoverAccount('tavily', null);
  assert.equal(recovered.ok, true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].input.maxResults, 1);
  assert.equal(f.used(), 2);
  assert.equal(f.status().health, 'healthy');
  assert.equal(f.quota.records()[1].requestType, 'credential_test');
});

test('manual recovery cannot bypass a local cap or a known future upstream reset', async t => {
  const f = await fixture(t, {durable: true});
  const context = {providerId: 'tavily', quotaGroup: f.settings.quotaGroup, credentialId: keyA};
  f.health.recordFailure(f.health.acquire(context), new SearchProviderError('account_quota_exhausted', {retryAfterMs: 60_000}));
  assert.equal((await f.executor.recoverAccount('tavily', keyA)).code, 'account_quota_exhausted');
  assert.equal(f.calls.length, 0);
  f.advance(60_000);
  f.settings.budget.localHardLimit = 0;
  assert.equal((await f.executor.recoverAccount('tavily', keyA)).code, 'search_local_budget_exhausted');
  assert.equal(f.calls.length, 0);
  assert.equal(f.used(), 0);
  assert.equal(f.status().health, 'quota_exhausted');
});

test('cancelled manual recovery remains quota exhausted and does not rotate', async t => {
  const controller = new AbortController();
  const f = await fixture(t, {durable: true, behavior: () => { controller.abort(); throw new Error('SECRET_CANCEL'); }});
  f.health.recordFailure(f.health.acquire({providerId: 'tavily', quotaGroup: f.settings.quotaGroup, credentialId: keyA}),
    new SearchProviderError('account_quota_exhausted'));
  await assert.rejects(f.executor.recoverAccount('tavily', null, {signal: controller.signal}), {name: 'AbortError'});
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.equal(f.status().health, 'quota_exhausted');
  const restarted = new KeyHealthStore(Date.now, f.directory);
  restarted.initialize(f.config);
  assert.equal(restarted.providerSnapshot('tavily', f.settings).health, 'quota_exhausted');
});

test('a transient failure on an exhausted account recovery cannot authorize extra probes', async t => {
  const f = await fixture(t, {behavior: () => {throw classifyProviderHttpError({providerId: 'tavily', status: 503});}});
  f.health.recordFailure(f.health.acquire({providerId: 'tavily', quotaGroup: f.settings.quotaGroup, credentialId: keyA}),
    new SearchProviderError('account_quota_exhausted'));
  assert.equal((await f.executor.recoverAccount('tavily', keyA)).code, 'provider_unavailable');
  assert.equal(f.calls.length, 1);
  assert.equal(f.used(), 1);
  assert.equal(f.status().health, 'quota_exhausted');
  assert.equal(f.waits.length, 0);
});

test('executor events identify attempts without queries or secrets and count dispatched failures once', async t => {
  const events = [];
  const f = await fixture(t, {onEvent: event => events.push(event), behavior: (_call, count) => {
    if (count === 1) throw new SearchProviderError('invalid_key', {httpStatus: 401});
    return {providerId: 'tavily', items: [], warnings: []};
  }});
  await f.executor.execute('tavily', request, {requestId: 'request_1', runId: 'run_1', queryHash: 'a'.repeat(64)});
  assert.deepEqual(events.map(event => event.type), ['search.credential.selected', 'search.credential.invalid',
    'search.provider.failed', 'search.credential.selected', 'search.provider.succeeded']);
  assert.equal(events.every(event => event.requestId === 'request_1' && event.queryHash === 'a'.repeat(64)), true);
  assert.deepEqual(events.filter(event => event.dispatched).map(event => [event.success, event.usage]), [[false, 1], [true, 1]]);
  assert.equal(events.find(event => event.type === 'search.provider.failed').httpStatus, 401);
  assert.doesNotMatch(JSON.stringify(events), /SENSITIVE_API_KEY|PRIVATE_QUERY|plaintext|projectId/);
});

test('unsent credential errors produce no provider attempt metric and local quota events are distinct', async t => {
  const events = [];
  const f = await fixture(t, {onEvent: event => events.push(event), read: () => { throw new Error('SECRET_DECRYPT_ERROR'); }});
  await assert.rejects(f.executor.execute('tavily', request), error => error.kind === 'invalid_key');
  assert.equal(events.filter(event => event.type === 'search.credential.invalid').length, 2);
  assert.equal(events.some(event => event.type === 'search.provider.failed'), false);
  assert.doesNotMatch(JSON.stringify(events), /SECRET_DECRYPT_ERROR/);
  const limited = await fixture(t, {onEvent: event => events.push(event)});
  limited.settings.budget.localHardLimit = 0;
  await assert.rejects(limited.executor.execute('tavily', request), error => error.code === 'search_local_budget_exhausted');
  assert.equal(events.at(-1).type, 'search.quota.exhausted');
  assert.equal(events.at(-1).code, 'search_local_budget_exhausted');
});

test('synchronous or asynchronous telemetry failure never retries a successful paid-unit attempt', async t => {
  for (const onEvent of [() => { throw new Error('SECRET_SINK_ERROR'); },
    () => Promise.reject(new Error('SECRET_SINK_ERROR'))]) {
    const f = await fixture(t, {onEvent});
    const result = await f.executor.execute('tavily', request, {requestId: 'invalid private request id', queryHash: 'PRIVATE_QUERY'});
    assert.equal(result.credentialId, keyA);
    assert.equal(f.calls.length, 1);
    assert.equal(f.used(), 1);
    assert.equal(f.status().health, 'healthy');
  }
});

function reader(behavior) {
  return new Map([['firecrawl', {id: 'firecrawl', supportsAnonymous: true, estimateUsage: () => 1,
    read: behavior ?? (async () => ({content: 'Page', provider: 'firecrawl'}))}]]);
}
test('search and scrape share an account cap, pacing and the same key rotation', async t => {
  const reads = [];
  const f = await fixture(t, {providerId: 'firecrawl', readRegistry: reader(async (_request, credential) => {
    reads.push(credential.id); return {content: 'Page', provider: 'firecrawl'};
  })});
  f.settings.budget.localHardLimit = 2;
  await f.executor.execute('firecrawl', request);
  const result = await f.executor.executeRead('firecrawl', {url: 'https://example.com/'});
  assert.equal(result.credentialId, keyB); assert.deepEqual(reads, [keyB]);
  assert.equal(f.used(), 2);
  await assert.rejects(f.executor.executeRead('firecrawl', {url: 'https://example.com/'}), {code: 'search_local_budget_exhausted'});
  assert.equal(reads.length, 1);
  assert.deepEqual(f.quota.records().map(item => item.requestType), ['search', 'read']);
});

test('page failures consume reserved budget without degrading provider or invalidating a key', async t => {
  const f = await fixture(t, {providerId: 'firecrawl', readRegistry: reader(async () => {
    throw new ReadTargetError('target_http_error', {httpStatus: 404});
  })});
  for (let i = 0; i < 4; i++) await assert.rejects(f.executor.executeRead('firecrawl', {url: 'https://example.com/'}), {code: 'target_http_error'});
  assert.equal(f.status().health, 'healthy');
  assert.equal(f.status().credentials.every(key => key.status === 'untested'), true);
  assert.equal(f.used(), 4);
});
