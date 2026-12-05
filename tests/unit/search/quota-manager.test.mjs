import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {QuotaManager} = await importTypeScriptModule('src/main/services/search/quota/quota-manager.ts', {platform: 'node'});
const keyA = '00000000-0000-4000-8000-000000000001';
const keyB = '00000000-0000-4000-8000-000000000002';
const budget = {unit: 'credits', period: 'calendar_month', localHardLimit: 2};
const request = (overrides = {}) => ({providerId: 'tavily', quotaGroup: 'tavily:default', credentialId: keyA,
  requestType: 'search', estimatedUsage: 1, budget, runId: 'run-1', ...overrides});

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'roc-search-quota-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  let now = Date.parse('2026-12-05T00:00:00Z');
  const manager = new QuotaManager(directory, () => now);
  manager.initialize();
  return {directory, manager, setTime: time => { now = Date.parse(time); },
    restart: () => { const next = new QuotaManager(directory, () => now); next.initialize(); return next; }};
}

test('concurrent reservations share account budget, regardless of key count', async t => {
  const {manager, directory} = fixture(t);
  const results = await Promise.allSettled(Array.from({length: 10}, (_, index) => manager.reserve(request({
    credentialId: index % 2 === 0 ? keyA : keyB
  }))));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 2);
  assert.ok(results.filter(result => result.status === 'rejected').every(result => result.reason.code === 'search_local_budget_exhausted'));
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 2);
  assert.equal(statSync(join(directory, 'search-usage.json')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(directory), ['search-usage.json']);
});

test('restart retains reservations including uncertain requests and never refunds an earlier process reservation', async t => {
  const {manager, restart} = fixture(t);
  const first = await manager.reserve(request());
  const restarted = restart();
  await restarted.complete(first.id, {dispatched: false, success: false});
  assert.equal(restarted.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 1);
  await restarted.reserve(request({credentialId: keyB}));
  await assert.rejects(restarted.reserve(request()), {code: 'search_local_budget_exhausted'});
});

test('only unsent work is refunded; dispatch timeout and cancellation remain charged', async t => {
  const {manager} = fixture(t);
  const unsent = await manager.reserve(request());
  await manager.complete(unsent.id, {dispatched: false, success: false});
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 0);
  const dispatched = await manager.reserve(request());
  await manager.markDispatched(dispatched.id);
  await manager.complete(dispatched.id, {dispatched: false, success: false});
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 1);
  await manager.complete(dispatched.id, {dispatched: false, success: false, actualUsage: 0});
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 1, 'completion is idempotent');
});

test('actual usage reconciles local estimates without claiming provider remaining balance', async t => {
  const {manager} = fixture(t);
  const reserved = await manager.reserve(request());
  await manager.markDispatched(reserved.id);
  await manager.complete(reserved.id, {dispatched: true, success: true, actualUsage: 0.5});
  const snapshot = manager.snapshot('tavily', 'tavily:default', budget);
  assert.equal(snapshot.estimatedUsed, 0.5);
  assert.equal(snapshot.estimatedRemaining, 1.5);
  assert.equal(snapshot.providerConfirmedRemaining, null);
  assert.equal(snapshot.providerConfirmedAt, null);
  assert.equal(manager.records()[0].actualUsage, 0.5);
});

test('UTC monthly boundary resets local budget; late completion changes the original period only', async t => {
  const {manager, setTime} = fixture(t);
  const old = await manager.reserve(request());
  setTime('2027-01-01T00:00:00Z');
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 0);
  await manager.reserve(request());
  await manager.complete(old.id, {dispatched: true, success: true, actualUsage: 0.5});
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 1);
  assert.equal(manager.snapshot('tavily', 'tavily:default', budget).periodStart, '2027-01-01T00:00:00.000Z');
});

test('lifetime grants never reset and changing units or period cannot erase existing usage', async t => {
  const {manager, setTime} = fixture(t);
  const lifetime = {...budget, period: 'lifetime'};
  await manager.reserve(request({budget: lifetime}));
  setTime('2030-01-01T00:00:00Z');
  assert.equal(manager.snapshot('tavily', 'tavily:default', lifetime).estimatedUsed, 1);
  await assert.rejects(manager.reserve(request()), {code: 'search_budget_contract_changed'});
  await assert.rejects(manager.reserve(request({budget: {...lifetime, unit: 'usd'}})), {code: 'search_budget_contract_changed'});
});

test('malformed persisted usage fails closed and does not leak content into error', t => {
  const {manager, directory} = fixture(t);
  const file = join(directory, 'search-usage.json');
  writeFileSync(file, '{"apiKey":"do-not-log-this"');
  assert.throws(() => manager.snapshot('tavily', 'tavily:default', budget), error => {
    assert.equal(error.code, 'search_usage_corrupt');
    assert.ok(!error.message.includes('do-not-log-this'));
    return true;
  });
  assert.equal(readFileSync(file, 'utf8'), '{"apiKey":"do-not-log-this"');
});

test('unknown request fields and account groups are rejected before accounting writes', async t => {
  const {manager, directory} = fixture(t);
  const before = readFileSync(join(directory, 'search-usage.json'), 'utf8');
  await assert.rejects(manager.reserve(request({plaintext: 'secret'})), {code: 'search_usage_invalid'});
  await assert.rejects(manager.reserve(request({quotaGroup: 'tavily:another'})), {code: 'search_usage_invalid'});
  assert.equal(readFileSync(join(directory, 'search-usage.json'), 'utf8'), before);
});

for (const [name, damage] of [
  ['understated bucket consumption', state => { state.buckets[0].used = 0; }],
  ['bucket hash replacement', state => { state.buckets[0].id = '0'.repeat(64); state.records[0].bucketId = '0'.repeat(64); }],
  ['bucket owner mismatch', state => { state.buckets[0].providerId = 'firecrawl'; }],
  ['bucket group mismatch', state => { state.buckets[0].quotaGroup = 'firecrawl:default'; }],
  ['noncanonical period start', state => { state.buckets[0].periodStart = '2026-12-02T00:00:00.000Z'; }],
  ['record provider mismatch', state => { state.records[0].providerId = 'firecrawl'; }],
  ['record group mismatch', state => { state.records[0].quotaGroup = 'firecrawl:default'; }],
  ['record unit mismatch', state => { state.records[0].usageUnit = 'usd'; }],
  ['record period mismatch', state => { state.records[0].requestedAt = '2027-01-01T00:00:00.000Z'; }],
  ['pending charge reduction', state => { state.records[0].accountedUsage = 0; }],
  ['pending request marked successful', state => { state.records[0].success = true; }],
  ['incomplete completed state', state => { state.records[0].state = 'completed'; }]
]) {
  test(`damaged usage fails closed without rewriting: ${name}`, async t => {
    const {manager, directory, restart} = fixture(t);
    await manager.reserve(request({budget: {...budget, localHardLimit: 1}}));
    const path = join(directory, 'search-usage.json');
    const state = JSON.parse(readFileSync(path, 'utf8'));
    damage(state);
    const damaged = JSON.stringify(state);
    writeFileSync(path, damaged);
    assert.throws(restart, {code: 'search_usage_corrupt'});
    await assert.rejects(manager.reserve(request()), {code: 'search_usage_corrupt'});
    assert.equal(readFileSync(path, 'utf8'), damaged);
  });
}

test('pruned completed history does not erase aggregate consumption on restart', async t => {
  const {manager, directory, restart} = fixture(t);
  const first = await manager.reserve(request());
  await manager.markDispatched(first.id);
  await manager.complete(first.id, {dispatched: true, success: true});
  await manager.reserve(request());
  const path = join(directory, 'search-usage.json');
  const state = JSON.parse(readFileSync(path, 'utf8'));
  state.records = state.records.filter(record => record.state !== 'completed');
  writeFileSync(path, JSON.stringify(state));
  const restarted = restart();
  assert.equal(restarted.snapshot('tavily', 'tavily:default', budget).estimatedUsed, 2);
  await assert.rejects(restarted.reserve(request()), {code: 'search_local_budget_exhausted'});
});
