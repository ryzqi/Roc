import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

const compiled = await build({stdin: {contents: `
  export * from './src/main/services/search/routing/search-router';
  export * from './src/main/services/search/routing/fallback-policy';
  export * from './src/main/services/search/providers/provider-executor';
  export * from './src/main/services/search/credentials/key-health-store';
  export * from './src/main/services/search/credentials/key-scheduler';
  export * from './src/main/services/search/errors/provider-errors';
  export * from './src/main/services/search/quota/quota-manager';
  export * from './src/main/services/search/config/search-config-defaults';
  export * from './src/main/services/search/observability/search-telemetry';
  export {RocDomainError} from './src/main/services/errors';
`, resolveDir: process.cwd()}, bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent'});
const {SearchRouter, ProviderExecutor, KeyHealthStore, ProviderKeyScheduler, SearchProviderError,
  QuotaManager, createDefaultSearchConfig, SearchTelemetry, RocDomainError, searchFallbackPolicy} =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const providerIds = ['tavily', 'firecrawl', 'exa'];
const request = {query: 'PRIVATE_QUERY', intent: 'general', depth: 'basic', maxResults: 5};
const item = (url = 'https://example.com/article', originalRank = 1) => ({title: 'Article', url, snippet: 'Summary', publishedAt: null, originalRank});
const output = providerId => ({providerId, items: [item()], warnings: []});

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'roc-search-router-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let timestamp = Date.parse('2026-12-05T00:00:00Z');
  const now = () => timestamp;
  const config = createDefaultSearchConfig(), calls = [], events = [], behavior = {...options.behavior};
  for (const [providerIndex, id] of providerIds.entries()) {
    config.providers[id].credentials = [1, 2].map(keyIndex => {
      const credentialId = `00000000-0000-4000-8000-${String(providerIndex * 2 + keyIndex).padStart(12, '0')}`;
      return {id: credentialId, secretRef: `search_${id}_${credentialId}`, label: `Key ${keyIndex}`, enabled: true,
        priority: keyIndex, masked: '••••', createdAt: new Date(timestamp).toISOString()};
    });
  }
  const registry = new Map(providerIds.map(id => [id, {id, supportsAnonymous: false,
    estimateUsage: () => id === 'exa' ? 0.004 : id === 'firecrawl' ? 2 : 1,
    search: async (input, credential, signal) => {
      const call = {providerId: id, input, credentialId: credential.id, signal};
      calls.push(call);
      return behavior[id] ? behavior[id](call, calls.filter(value => value.providerId === id).length) : output(id);
    }}]));
  const settings = {get: async () => {
    if (options.getConfig) return options.getConfig(config);
    return structuredClone(config);
  }};
  const health = new KeyHealthStore(now), scheduler = new ProviderKeyScheduler(health);
  await health.initialize(config);
  const quota = new QuotaManager(directory, now);
  await quota.initialize();
  const telemetry = new SearchTelemetry({now, onEvent: event => {events.push(event); options.onEvent?.(event);}});
  const executor = new ProviderExecutor({config: settings,
    credentials: {read: async () => 'SENSITIVE_API_KEY', readForTest: async () => 'SENSITIVE_API_KEY'},
    scheduler, health, quota, registry, now, onEvent: event => telemetry.record(event),
    wait: async milliseconds => {timestamp += milliseconds;}});
  const router = new SearchRouter({config: settings, executor, telemetry, now,
    academicSearch: options.academicSearch, registeredProviderIds: [...registry.keys()]});
  return {router, executor, config, health, quota, calls, events, telemetry, behavior, directory,
    advance: milliseconds => {timestamp += milliseconds;},
    status: id => health.providerSnapshot(id, config.providers[id]),
    usage: id => quota.snapshot(id, config.providers[id].quotaGroup, config.providers[id].budget)};
}

test('router makes one free-profile request, normalizes/deduplicates results and retains original provenance', async t => {
  const f = await fixture(t, {behavior: {tavily: () => ({providerId: 'tavily', warnings: [], items: [
    item('https://example.com/article?utm_source=one', 1), item('https://example.com/article?utm_source=two', 2)]})}});
  const result = await f.router.search({...request, depth: 'advanced'}, {runId: 'run-fixture'});
  assert.equal(result.ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].input.depth, 'basic');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].provenance.length, 2);
  assert.equal(result.results[0].url, 'https://example.com/article?utm_source=one');
  assert.equal(result.results[0].canonicalUrl, 'https://example.com/article');
  assert.equal(result.results[0].untrusted, true);
  assert.equal(result.warnings.length, 1);
  assert.deepEqual(result.providersUsed, ['tavily']);
  assert.equal(f.events[0].type, 'search.request.started');
  assert.equal(f.events.at(-1).type, 'search.request.completed');
  assert.equal(new Set(f.events.map(event => event.requestId)).size, 1);
  assert.equal(new Set(f.events.map(event => event.queryHash)).size, 1);
  assert.doesNotMatch(JSON.stringify(f.events), /PRIVATE_QUERY|SENSITIVE_API_KEY/);
});

test('provider timeouts exhaust four accounted attempts on one key before one provider fallback', async t => {
  const f = await fixture(t, {behavior: {tavily: () => {throw new SearchProviderError('network_timeout');}}});
  const result = await f.router.search(request);
  assert.equal(result.ok, true);
  assert.deepEqual(f.calls.map(call => call.providerId), [...Array(4).fill('tavily'), 'firecrawl']);
  assert.equal(new Set(f.calls.slice(0, 4).map(call => call.credentialId)).size, 1);
  assert.deepEqual(result.providersUsed, ['firecrawl']);
  assert.equal(f.usage('tavily').estimatedUsed, 4);
  assert.equal(f.usage('firecrawl').estimatedUsed, 2);
  assert.equal(f.events.filter(event => event.type === 'search.provider.fallback').length, 1);
  assert.equal(f.telemetry.snapshot().providers.find(value => value.providerId === 'tavily').failureCount, 4);
  const records = f.quota.records().filter(record => record.providerId === 'tavily');
  assert.equal(records.length, 4);
  assert.equal(records.every(record => record.completedAt !== null && record.success === false), true);
});

test('invalid credentials recover inside executor while router does not change provider', async t => {
  const f = await fixture(t, {behavior: {tavily: (_call, count) => {
    if (count === 1) throw new SearchProviderError('invalid_key');
    return output('tavily');
  }}});
  const result = await f.router.search(request);
  assert.equal(result.ok, true);
  assert.deepEqual(f.calls.map(call => call.providerId), ['tavily', 'tavily']);
  assert.notEqual(f.calls[0].credentialId, f.calls[1].credentialId);
  assert.equal(f.status('tavily').credentials[0].status, 'invalid');
  assert.equal(f.events.some(event => event.type === 'search.provider.fallback'), false);
});

test('account quota exhaustion stops sibling keys and safely falls back through Exa Lite', async t => {
  const f = await fixture(t, {behavior: {
    tavily: () => {throw new SearchProviderError('account_quota_exhausted');},
    firecrawl: () => {throw new SearchProviderError('account_quota_exhausted');}
  }});
  assert.deepEqual((await f.router.search(request)).providersUsed, ['exa']);
  assert.deepEqual(f.calls.map(call => call.providerId), ['tavily', 'firecrawl', 'exa']);
  assert.equal(f.calls[2].input.depth, 'basic');
  assert.equal(f.usage('exa').estimatedUsed, 0.004);
  await f.router.search({...request, query: 'different query'});
  assert.deepEqual(f.calls.map(call => call.providerId), ['tavily', 'firecrawl', 'exa', 'exa']);
  assert.equal(f.status('tavily').credentials.every(key => key.status === 'quota_exhausted'), true);
});

test('account rate limit retries one key before fallback, while local budget rejection sends no request', async t => {
  const f = await fixture(t, {behavior: {tavily: () => {throw new SearchProviderError('account_rate_limited', {retryAfterMs: 60_000});}}});
  assert.equal((await f.router.search(request)).ok, true);
  assert.deepEqual(f.calls.map(call => call.providerId), [...Array(4).fill('tavily'), 'firecrawl']);
  assert.equal(new Set(f.calls.slice(0, 4).map(call => call.credentialId)).size, 1);
  assert.equal(f.usage('tavily').estimatedUsed, 4);
  assert.equal(f.events.filter(event => event.type === 'search.provider.fallback').length, 1);
  assert.equal(f.status('tavily').credentials.every(key => key.status === 'cooldown'), true);
  const limited = await fixture(t);
  limited.config.providers.tavily.budget.localHardLimit = 0;
  assert.deepEqual((await limited.router.search(request)).providersUsed, ['firecrawl']);
  assert.deepEqual(limited.calls.map(call => call.providerId), ['firecrawl']);
  assert.equal(limited.usage('tavily').estimatedUsed, 0);
});

test('all exhausted providers return a recoverable envelope, persist no query/key and cache short failures', async t => {
  const f = await fixture(t, {behavior: Object.fromEntries(providerIds.map(id => [id, () => {
    throw new SearchProviderError('account_quota_exhausted');
  }]))});
  const response = await f.router.search(request);
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'search_providers_unavailable');
  assert.equal(response.error.retryable, false);
  assert.deepEqual(response.error.providers.map(item => item.code), Array(3).fill('account_quota_exhausted'));
  assert.deepEqual(response.results, []);
  assert.equal(f.calls.length, 3);
  assert.equal((await f.router.search(request)).cacheHit, true);
  assert.equal(f.calls.length, 3);
  assert.doesNotMatch(JSON.stringify(response), /SENSITIVE_API_KEY|secretRef|credentialId/);
  assert.doesNotMatch(await readFile(join(f.directory, 'search-usage.json'), 'utf8'), /SENSITIVE_API_KEY|PRIVATE_QUERY/);
});

test('generic cache includes filters and config revision and avoids additional quota consumption', async t => {
  const f = await fixture(t);
  assert.equal((await f.router.search(request)).cacheHit, false);
  assert.equal((await f.router.search(request)).cacheHit, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.usage('tavily').estimatedUsed, 1);
  for (const extra of [{timeRange: 'week'}, {maxResults: 3}, {language: 'zh'}, {includeDomains: ['example.com']},
    {excludeDomains: ['example.com']}]) assert.equal((await f.router.search({...request, ...extra})).cacheHit, false);
  assert.equal(f.calls.length, 6);
  f.config.revision++;
  f.config.providers.tavily.enabled = false;
  assert.deepEqual((await f.router.search(request)).providersUsed, ['firecrawl']);
  assert.equal(f.calls.length, 7);
});

test('cancellation aborts in-flight work, preserves health, skips fallback and does not populate cache', async t => {
  let started;
  const ready = new Promise(resolve => {started = resolve;});
  const f = await fixture(t, {behavior: {tavily: call => new Promise((resolve, reject) => {
    call.signal.addEventListener('abort', () => reject(call.signal.reason), {once: true});
    started();
  })}});
  const controller = new AbortController();
  const pending = f.router.search(request, {signal: controller.signal});
  await ready;
  controller.abort(new Error('PRIVATE_ABORT_REASON'));
  await assert.rejects(pending, error => error.name === 'AbortError' && !error.message.includes('PRIVATE_ABORT_REASON'));
  assert.equal(f.calls.length, 1);
  assert.equal(f.status('tavily').credentials.every(key => key.status === 'untested'), true);
  assert.equal(f.events.some(event => event.type === 'search.provider.fallback'), false);
  delete f.behavior.tavily;
  const next = await f.router.search(request);
  assert.equal(next.cacheHit, false);
  assert.equal(next.ok, true);
  assert.equal(f.calls.length, 2);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(f.router.search(request, {signal: aborted.signal}), {name: 'AbortError'});
  assert.equal(f.calls.length, 2);
});

test('academic callbacks bypass generic providers, credentials, config and cross-project cache', async t => {
  const academicCalls = [];
  const f = await fixture(t, {getConfig: () => {throw new Error('MUST_NOT_READ_WEB_CONFIG');},
    academicSearch: async (input, context) => {
      academicCalls.push(context.projectId);
      return {ok: true, query: input.query, intent: 'academic', results: [], providersUsed: ['openreview'], cacheHit: false, warnings: []};
    }});
  for (const projectId of ['project-a', 'project-b', 'project-a']) {
    assert.equal((await f.router.search({...request, intent: 'academic'}, {projectId})).ok, true);
  }
  assert.deepEqual(academicCalls, ['project-a', 'project-b', 'project-a']);
  assert.equal(f.calls.length, 0);
  assert.equal(f.quota.records().length, 0);
});

test('invalid requests and unavailable academic domain return safe structured errors without dispatch', async t => {
  const f = await fixture(t, {academicSearch: async () => {throw new Error('SENSITIVE_API_KEY');}});
  for (const input of [{query: ''}, {...request, apiKey: 'SENSITIVE_API_KEY'}, {...request, maxResults: 99}]) {
    const response = await f.router.search(input);
    assert.equal(response.error.code, 'search_invalid_request');
    assert.doesNotMatch(JSON.stringify(response), /SENSITIVE_API_KEY/);
  }
  assert.equal((await f.router.search({...request, intent: 'academic'})).error.code, 'search_academic_unavailable');
  assert.equal(f.calls.length, 0);
});

test('unsafe provider payload falls back, but legitimate empty or domain-filtered results do not', async t => {
  const f = await fixture(t, {behavior: {tavily: () => ({providerId: 'tavily', items: [item('http://127.0.0.1/private')], warnings: []})}});
  assert.deepEqual((await f.router.search(request)).providersUsed, ['firecrawl']);
  const empty = await fixture(t, {behavior: {tavily: () => ({providerId: 'tavily', items: [], warnings: []})}});
  assert.equal((await empty.router.search(request)).ok, true);
  assert.equal(empty.calls.length, 1);
  const filtered = await fixture(t);
  const response = await filtered.router.search({...request, includeDomains: ['arxiv.org']});
  assert.equal(response.ok, true);
  assert.deepEqual(response.results, []);
  assert.equal(filtered.calls.length, 1);
});

test('configuration and accounting failures stop all dispatch and never leak raw diagnostic text', async t => {
  const brokenConfig = await fixture(t, {getConfig: () => {throw new Error('SENSITIVE_CONFIG_CONTENT');}});
  assert.equal((await brokenConfig.router.search(request)).error.code, 'search_configuration_unavailable');
  assert.equal(brokenConfig.calls.length, 0);
  const brokenUsage = await fixture(t);
  brokenUsage.quota.reserve = async () => {throw new RocDomainError({code: 'search_usage_write_failed',
    message: 'SENSITIVE_USAGE_CONTENT', category: 'internal', retryable: false});};
  const response = await brokenUsage.router.search(request);
  assert.equal(response.error.code, 'search_configuration_unavailable');
  assert.equal(brokenUsage.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(response), /SENSITIVE/);
  assert.deepEqual(response.error.providers, [{provider: 'tavily', code: 'configuration_unavailable'}]);
});

test('fallback classifier allows isolated provider faults and stops shared infrastructure faults', () => {
  assert.deepEqual(searchFallbackPolicy(new Error('SECRET')), {code: 'provider_unavailable', allowFallback: true});
  for (const code of ['search_config_invalid', 'search_health_corrupt', 'search_usage_corrupt', 'search_budget_contract_changed']) {
    assert.deepEqual(searchFallbackPolicy(new RocDomainError({code, message: 'SECRET', category: 'internal', retryable: false})),
      {code: 'configuration_unavailable', allowFallback: false});
  }
  assert.deepEqual(searchFallbackPolicy(new SearchProviderError('invalid_request')), {code: 'invalid_request', allowFallback: true});
});
