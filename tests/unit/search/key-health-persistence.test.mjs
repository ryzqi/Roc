import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {KeyHealthStore} = await importTypeScriptModule('src/main/services/search/credentials/key-health-store.ts', {platform: 'node'});
const {SearchProviderError} = await importTypeScriptModule('src/main/services/search/errors/provider-errors.ts', {platform: 'node'});
const {createDefaultSearchConfig} = await importTypeScriptModule('src/main/services/search/config/search-config-defaults.ts', {platform: 'node'});
const keyA = '00000000-0000-4000-8000-000000000001';
const keyB = '00000000-0000-4000-8000-000000000002';
const keyC = '00000000-0000-4000-8000-000000000003';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'roc-search-health-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let timestamp = Date.parse('2026-12-05T00:00:00Z');
  const now = () => timestamp;
  const config = createDefaultSearchConfig();
  config.providers.tavily.credentials = [keyA, keyB].map((id, index) => ({id, label: `Key ${index}`,
    secretRef: `search_tavily_${id}`, enabled: true, priority: index, masked: '••••', createdAt: new Date(timestamp).toISOString()}));
  const restart = () => { const health = new KeyHealthStore(now, directory); health.initialize(config); return health; };
  return {directory, path: join(directory, 'search-health.json'), config, health: restart(), restart,
    advance: ms => { timestamp += ms; },
    context: (credentialId = keyA) => ({providerId: 'tavily', quotaGroup: 'tavily:default', credentialId}),
    snapshot: health => health.providerSnapshot('tavily', config.providers.tavily)};
}

test('invalid keys and shared exhausted account survive restart independently', async t => {
  const f = await fixture(t);
  f.health.recordFailure(f.health.acquire(f.context()), new SearchProviderError('invalid_key'));
  f.health.recordFailure(f.health.acquire(f.context(keyB)), new SearchProviderError('account_quota_exhausted'));
  await f.health.flush();
  const restarted = f.restart();
  assert.equal(restarted.acquire(f.context()), null);
  assert.equal(restarted.acquire(f.context(keyB)), null);
  assert.equal(restarted.acquireTest(f.context(keyB)), null, 'ordinary tests cannot clear an unknown account reset');
  assert.deepEqual(f.snapshot(restarted).credentials.map(key => key.status), ['invalid', 'quota_exhausted']);
  f.advance(366 * 86_400_000);
  assert.equal(restarted.acquire(f.context(keyB)), null, 'local calendar boundaries never reset upstream quota');
  assert.equal((await stat(f.path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(f.directory), ['search-health.json']);
});

test('provider failure counts and cooldown survive restart, allowing only one half-open probe', async t => {
  const f = await fixture(t);
  let health = f.health;
  for (let count = 0; count < 3; count++) {
    health.recordFailure(health.acquire(f.context()), new SearchProviderError('provider_unavailable'));
    health = f.restart();
  }
  assert.equal(health.acquire(f.context(keyB)), null);
  f.advance(59_999);
  assert.equal(health.acquireAccountProbe(f.context(keyB)), null, 'manual recovery also respects a known cooldown');
  f.advance(1);
  const probe = health.acquire(f.context(keyB));
  assert.ok(probe);
  assert.equal(health.acquire(f.context()), null);
  health.recordSuccess(probe);
  assert.equal(f.snapshot(f.restart()).health, 'healthy');
});

test('failed, cancelled and interrupted account recovery remain blocked; one successful probe restores access', async t => {
  const f = await fixture(t);
  f.health.recordFailure(f.health.acquire(f.context()), new SearchProviderError('account_quota_exhausted'));
  let health = f.restart();
  const interrupted = health.acquireAccountProbe(f.context(keyB));
  assert.ok(interrupted);
  assert.equal(health.acquireAccountProbe(f.context()), null);
  assert.equal(health.acquire(f.context()), null);
  health = f.restart(); // Simulate a process loss while the probe is in flight.
  assert.equal(health.acquire(f.context()), null);
  const failed = health.acquireAccountProbe(f.context(keyB));
  health.recordFailure(failed, new SearchProviderError('network_timeout'));
  assert.equal(f.snapshot(f.restart()).health, 'quota_exhausted');
  const cancelled = health.acquireAccountProbe(f.context(keyB));
  health.cancel(cancelled);
  assert.equal(f.snapshot(f.restart()).health, 'quota_exhausted');
  const successful = health.acquireAccountProbe(f.context(keyB));
  health.recordSuccess(successful);
  assert.equal(f.snapshot(f.restart()).health, 'healthy');
});

test('known quota reset is respected before automatic or manual single probe and huge retry remains blocked', async t => {
  const f = await fixture(t);
  f.health.recordFailure(f.health.acquire(f.context()), new SearchProviderError('account_quota_exhausted', {retryAfterMs: 10_000}));
  const health = f.restart();
  f.advance(9999);
  assert.equal(health.acquireAccountProbe(f.context()), null);
  assert.equal(health.acquire(f.context()), null);
  f.advance(1);
  const probe = health.acquire(f.context());
  assert.ok(probe);
  assert.equal(health.acquire(f.context(keyB)), null);
  health.recordFailure(probe, new SearchProviderError('account_rate_limited', {retryAfterMs: Number.MAX_VALUE}));
  f.advance(1000 * 86_400_000);
  assert.equal(f.restart().acquireAccountProbe(f.context()), null);
});

test('late success and unrelated late failure cannot erase a newer exhausted account', async t => {
  const f = await fixture(t);
  const first = f.health.acquire(f.context());
  const second = f.health.acquire(f.context(keyB));
  const third = f.health.acquire(f.context(keyB));
  f.health.recordFailure(third, new SearchProviderError('account_quota_exhausted'));
  f.health.recordFailure(second, new SearchProviderError('account_rate_limited', {retryAfterMs: 5}));
  f.health.recordSuccess(first);
  f.advance(1000);
  assert.equal(f.snapshot(f.restart()).health, 'quota_exhausted');
  assert.equal(f.restart().acquire(f.context()), null);
});

test('deleting a credential cleans only its state and new keys inherit existing account exhaustion', async t => {
  const f = await fixture(t);
  f.health.recordFailure(f.health.acquire(f.context()), new SearchProviderError('invalid_key'));
  f.health.recordFailure(f.health.acquire(f.context(keyB)), new SearchProviderError('account_quota_exhausted'));
  f.config.providers.tavily.credentials = [f.config.providers.tavily.credentials[1],
    {...f.config.providers.tavily.credentials[0], id: keyC, secretRef: `search_tavily_${keyC}`}];
  const health = f.restart();
  assert.equal(health.acquire(f.context(keyC)), null);
  const stored = JSON.parse(await readFile(f.path, 'utf8'));
  assert.deepEqual(stored.credentials.map(key => key.credentialId).sort(), [keyB, keyC]);
  assert.equal(f.snapshot(health).health, 'quota_exhausted');
});

test('damaged version, state, account or credential ownership refuse startup without rewriting bytes', async t => {
  for (const damage of [
    value => { value.schemaVersion = 2; },
    value => { value.accounts[0].state.status = 'invalid'; },
    value => { value.accounts[0].quotaGroup = 'firecrawl:default'; },
    value => { value.accounts[1] = value.accounts[0]; },
    value => { value.credentials[0].providerId = 'firecrawl'; value.credentials[0].quotaGroup = 'firecrawl:default'; },
    value => { value.credentials.push(value.credentials[0]); },
    value => { value.accounts[0].state.lastFailureCode = 'SECRET_FROM_DAMAGED_FILE'; },
    value => { value.credentials[0].state = {...value.credentials[0].state, status: 'quota_exhausted', generation: 1,
      failures: 1, lastFailureCode: 'account_quota_exhausted'}; }
  ]) {
    const f = await fixture(t);
    const stored = JSON.parse(await readFile(f.path, 'utf8'));
    damage(stored);
    const bytes = JSON.stringify(stored);
    await writeFile(f.path, bytes);
    assert.throws(f.restart, error => /^search_health_/.test(error.code) && !`${error.stack}`.includes('SECRET_FROM'));
    assert.equal(await readFile(f.path, 'utf8'), bytes);
  }
});

test('external state changes fail closed at dispatch flush and do not overwrite the damaged file', async t => {
  const f = await fixture(t);
  await writeFile(f.path, 'PRIVATE_INVALID_HEALTH_DOCUMENT');
  await assert.rejects(f.health.flush(), error => error.code === 'search_health_changed' && !error.message.includes('PRIVATE'));
  assert.throws(() => f.health.acquire(f.context()), error => error.code === 'search_health_changed');
  assert.equal(await readFile(f.path, 'utf8'), 'PRIVATE_INVALID_HEALTH_DOCUMENT');
});

test('credentials cannot change provider ownership or duplicate IDs across configuration', async t => {
  const f = await fixture(t);
  assert.throws(() => f.health.acquire({providerId: 'firecrawl', quotaGroup: 'firecrawl:default', credentialId: keyA}),
    error => error.code === 'search_health_ownership_invalid');
  f.config.providers.firecrawl.credentials = [{...f.config.providers.tavily.credentials[0], secretRef: `search_firecrawl_${keyA}`}];
  const bytes = await readFile(f.path, 'utf8');
  assert.throws(f.restart, error => error.code === 'search_health_ownership_invalid');
  assert.equal(await readFile(f.path, 'utf8'), bytes);
});

test('manual invalid-key test after a cooldown persists a valid state and cancellation preserves it', async t => {
  const f = await fixture(t);
  f.health.recordFailure(f.health.acquire(f.context()), new SearchProviderError('key_rate_limited', {retryAfterMs: 1}));
  f.advance(1);
  f.health.recordFailure(f.health.acquire(f.context()), new SearchProviderError('invalid_key'));
  const health = f.restart();
  const probe = health.acquireTest(f.context());
  assert.ok(probe);
  health.cancel(probe);
  assert.equal(f.snapshot(f.restart()).credentials[0].status, 'invalid');
});
