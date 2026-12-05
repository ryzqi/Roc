import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {SearchTelemetry} = await importTypeScriptModule('src/main/services/search/observability/search-telemetry.ts', {platform: 'node'});
const base = {requestId: 'request-1', queryHash: 'a'.repeat(64)};
const provider = {...base, providerId: 'tavily'};
const key = '00000000-0000-4000-8000-000000000001';

test('telemetry rejects raw data, arbitrary error codes and malformed correlation identifiers', () => {
  const events = [];
  const telemetry = new SearchTelemetry({onEvent: event => events.push(event)});
  for (const extra of [{query: 'PRIVATE_QUERY'}, {plaintext: 'SECRET'}, {message: 'RAW_ERROR'}, {code: 'RAW_ERROR'},
    {queryHash: 'PRIVATE_QUERY'}, {runId: 'query with spaces'}]) telemetry.record({...base, type: 'search.request.started', ...extra});
  assert.equal(events.length, 0);
  assert.equal(telemetry.snapshot().requestCount, 0);
  assert.equal(telemetry.snapshot().rejectedEventCount, 6);
  assert.doesNotMatch(JSON.stringify(telemetry.snapshot()), /PRIVATE_QUERY|SECRET|RAW_ERROR/);
});

test('metrics count real attempts, local estimates, fallback, cache and credential selection separately', () => {
  const telemetry = new SearchTelemetry({now: () => Date.parse('2026-12-05T00:00:00Z')});
  telemetry.record({...base, type: 'search.request.started'});
  telemetry.record({...provider, type: 'search.credential.selected', credentialId: key});
  telemetry.record({...provider, type: 'search.provider.failed', code: 'invalid_key', dispatched: false});
  telemetry.record({...provider, type: 'search.provider.failed', code: 'network_timeout', latencyMs: 100, usage: 1, usageUnit: 'credits'});
  telemetry.record({...provider, type: 'search.provider.succeeded', latencyMs: 300, usage: 1, usageUnit: 'credits', resultCount: 0});
  telemetry.record({...provider, type: 'search.provider.fallback'});
  telemetry.record({...provider, type: 'search.cache.hit'});
  telemetry.record({...base, type: 'search.request.completed', success: true});
  const snapshot = telemetry.snapshot(), metrics = snapshot.providers[0];
  assert.equal(snapshot.requestCount, 1);
  assert.equal(snapshot.successCount, 1);
  assert.equal(snapshot.cacheHitCount, 1);
  assert.equal(metrics.requestCount, 2);
  assert.equal(metrics.successCount, 1);
  assert.equal(metrics.failureCount, 1);
  assert.equal(metrics.averageLatencyMs, 200);
  assert.equal(metrics.p95LatencyMs, 300);
  assert.equal(metrics.estimatedUsage, 2);
  assert.equal(metrics.emptyResultCount, 1);
  assert.equal(metrics.fallbackCount, 1);
  assert.deepEqual(metrics.errorCounts, {network_timeout: 1});
  assert.deepEqual(snapshot.credentials, [{credentialId: key, selectionCount: 1}]);
  metrics.errorCounts.mutated = 1;
  assert.equal(telemetry.snapshot().providers[0].errorCounts.mutated, undefined);
});

test('throwing, rejected and unresolved sinks cannot block or change telemetry accounting', async () => {
  for (const onEvent of [() => {throw new Error('SECRET');}, async () => {throw new Error('SECRET');}, () => new Promise(() => {})]) {
    const telemetry = new SearchTelemetry({onEvent});
    assert.equal(telemetry.record({...base, type: 'search.request.started'}), undefined);
    assert.equal(telemetry.snapshot().requestCount, 1);
  }
  await new Promise(resolve => setImmediate(resolve));
});

test('p95 uses a bounded recent sample while average covers all recorded attempts', () => {
  const telemetry = new SearchTelemetry();
  for (let i = 1; i <= 300; i++) telemetry.record({...provider, type: 'search.provider.succeeded', latencyMs: i});
  assert.equal(telemetry.snapshot().providers[0].averageLatencyMs, 150.5);
  assert.equal(telemetry.snapshot().providers[0].p95LatencyMs, 288);
});
