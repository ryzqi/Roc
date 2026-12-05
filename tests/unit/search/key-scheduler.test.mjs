import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {ProviderKeyScheduler} = await importTypeScriptModule('src/main/services/search/credentials/key-scheduler.ts', {platform: 'node'});
const {KeyHealthStore} = await importTypeScriptModule('src/main/services/search/credentials/key-health-store.ts', {platform: 'node'});
const {SearchProviderError} = await importTypeScriptModule('src/main/services/search/errors/provider-errors.ts', {platform: 'node'});
const keyA = '00000000-0000-4000-8000-000000000001';
const keyB = '00000000-0000-4000-8000-000000000002';
function provider(id = 'tavily', rotation = 'round_robin') {
  const prefix = ['tavily', 'firecrawl', 'openalex', 'semantic_scholar', 'ncbi'].indexOf(id);
  const ids = [keyA, keyB].map(key => key.replace('00000000-', `0000000${prefix}-`));
  return {enabled: true, priority: 10, rotation, quotaGroup: `${id}:default`,
    budget: {unit: 'credits', period: 'calendar_month', localHardLimit: 800}, contactEmail: '', endpoint: null,
    credentials: ids.map((key, index) => ({id: key, label: `Key ${index}`,
      secretRef: `search_${id}_${key}`, enabled: true, priority: 1 - index, masked: '••••', createdAt: '2026-12-05T00:00:00.000Z'}))};
}
function fixture() {
  let now = Date.parse('2026-12-05T00:00:00Z');
  const health = new KeyHealthStore(() => now);
  return {health, scheduler: new ProviderKeyScheduler(health), advance: ms => { now += ms; }};
}

test('round robin alternates ten requests while failover stays on primary and priority chooses preferred key', () => {
  for (const [rotation, expected] of [['round_robin', [keyA, keyB]], ['failover', [keyA, keyA]], ['priority', [keyB, keyB]]]) {
    const {scheduler, health} = fixture();
    const sequence = [];
    for (let index = 0; index < 10; index++) {
      const selected = scheduler.select('tavily', provider('tavily', rotation));
      sequence.push(selected.credential.id);
      health.recordSuccess(selected.lease);
    }
    assert.deepEqual(sequence, Array.from({length: 10}, (_, index) => expected[index % 2]));
  }
});

test('invalid credentials switch keys but account quota exhaustion blocks every key', () => {
  const {scheduler, health} = fixture();
  const config = provider();
  const first = scheduler.select('tavily', config);
  health.recordFailure(first.lease, new SearchProviderError('invalid_key'));
  const second = scheduler.select('tavily', config);
  assert.equal(second.credential.id, keyB);
  health.recordFailure(second.lease, new SearchProviderError('account_quota_exhausted'));
  assert.equal(scheduler.select('tavily', config), null);
  const snapshot = health.providerSnapshot('tavily', config);
  assert.equal(snapshot.health, 'quota_exhausted');
  assert.equal(snapshot.credentials[0].status, 'invalid');
  assert.equal(snapshot.credentials[1].status, 'quota_exhausted');
  const firecrawl = provider('firecrawl');
  assert.equal(scheduler.select('firecrawl', firecrawl).credential.id, firecrawl.credentials[0].id,
    'a different provider account remains usable');
});

test('key-scoped 429 rotates; unknown/account-scoped 429 blocks other keys until one probe succeeds', () => {
  const {scheduler, health, advance} = fixture();
  const config = provider();
  const a = scheduler.select('tavily', config);
  health.recordFailure(a.lease, new SearchProviderError('key_rate_limited', {retryAfterMs: 10_000}));
  const b = scheduler.select('tavily', config);
  assert.equal(b.credential.id, keyB);
  health.recordFailure(b.lease, new SearchProviderError('account_rate_limited', {retryAfterMs: 20_000}));
  assert.equal(scheduler.select('tavily', config), null);
  advance(19_999);
  assert.equal(scheduler.select('tavily', config), null);
  advance(1);
  const probe = scheduler.select('tavily', config);
  assert.ok(probe);
  assert.equal(scheduler.select('tavily', config), null, 'only one account recovery probe may run');
  health.recordSuccess(probe.lease);
  assert.ok(scheduler.select('tavily', config));
});

test('cancellation releases half-open probe and does not clear failure state', () => {
  const {scheduler, health, advance} = fixture();
  const config = provider();
  const first = scheduler.select('tavily', config);
  health.recordFailure(first.lease, new SearchProviderError('account_rate_limited', {retryAfterMs: 5}));
  advance(5);
  const probe = scheduler.select('tavily', config);
  health.cancel(probe.lease);
  assert.equal(health.providerSnapshot('tavily', config).health, 'cooldown');
  assert.ok(scheduler.select('tavily', config));
});

test('late successful request cannot clear newer account quota exhaustion', () => {
  const {scheduler, health} = fixture();
  const config = provider();
  const earlier = scheduler.select('tavily', config);
  const later = scheduler.select('tavily', config);
  health.recordFailure(later.lease, new SearchProviderError('account_quota_exhausted'));
  health.recordSuccess(earlier.lease);
  assert.equal(scheduler.select('tavily', config), null);
});

test('three transient provider failures open shared circuit for 60 seconds', () => {
  const {scheduler, health, advance} = fixture();
  const config = provider();
  for (let index = 0; index < 3; index++) {
    const selected = scheduler.select('tavily', config);
    health.recordFailure(selected.lease, new SearchProviderError('provider_unavailable'));
  }
  assert.equal(scheduler.select('tavily', config), null);
  advance(60_000);
  const probe = scheduler.select('tavily', config);
  assert.ok(probe);
  health.recordSuccess(probe.lease);
  assert.equal(health.providerSnapshot('tavily', config).health, 'healthy');
});

test('single-key academic providers reject multiple active keys, disabled keys and excluded retries are skipped', () => {
  const {scheduler, health} = fixture();
  for (const id of ['openalex', 'semantic_scholar', 'ncbi']) {
    const config = provider(id);
    assert.equal(scheduler.select(id, config), null);
    config.credentials[1].enabled = false;
    const selected = scheduler.select(id, config);
    assert.equal(selected.credential.id, config.credentials[0].id);
    health.cancel(selected.lease);
  }
  const config = provider();
  assert.equal(scheduler.select('tavily', config, {excludedCredentialIds: new Set([keyA])}).credential.id, keyB);
  assert.equal(scheduler.select('tavily', {...config, enabled: false}), null);
});
