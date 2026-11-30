import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BudgetController } from '../lib/budget.mjs';
import { hash } from '../lib/common.mjs';
import { assertDevelopmentAccounting } from '../lib/development-accounting.mjs';
import { estimateChatInputTokens } from '../lib/provider.mjs';

// Synthetic host/native records exercise the independent accounting boundary.
// The configured transport and SQLite binding are exercised separately.
function fixture({ usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  journalUsage = value => value, reservedInput = value => value, budgetClock = value => value } = {}) {
  const config = { providerId: 'controlled', model: 'controlled-model', temperature: 0, maxOutputTokens: 128,
    budget: { maxModelRequests: 10, maxInputTokens: 100000, maxOutputTokens: 10000, maxEstimatedCostUsd: 10,
      maxTaskDurationMs: 10000, maxRunDurationMs: 10000,
      pricing: { schemaVersion: 1, version: 'controlled-pricing', currency: 'USD',
        rates: [{ providerId: 'controlled', model: 'controlled-model',
          inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 }] } } };
  const trials = [0, 1].map(index => ({
    trialId: `trial-${index}`, taskId: `task-${index}`, clusterId: `paper-${index}`, repeat: 0, traceId: `trace-${index}`
  }));
  const events = [], nativeEvidence = [];
  let clock = 1000;
  const append = event => events.push({ ...structuredClone(event), sequence: events.length + 1,
    at: new Date(clock).toISOString() });
  append({ type: 'run_started' });
  clock++;
  const controller = new BudgetController(config.budget, event =>
    append({ ...event, schemaVersion: 1, policyHash: hash(config.budget) }), { now: () => budgetClock(clock) });
  append({ type: 'budget_initialized', schemaVersion: 1, policyHash: hash(config.budget),
    startedAtMs: budgetClock(clock), atMs: budgetClock(clock), elapsedMs: 0 });
  for (const trial of trials) {
    clock++;
    append({ type: 'trial_state', ...trial, to: 'admitted' });
    append({ type: 'trial_state', ...trial, to: 'dispatched' });
    const evidence = { trialId: trial.trialId, requests: [], responses: [] };
    for (const [index, purpose] of ['agent', 'summary'].entries()) {
      const body = { model: config.model, temperature: 0, stream: false, max_tokens: config.maxOutputTokens,
        messages: [{ role: 'user', content: `${trial.taskId}/${purpose}` }], tools: [] };
      const requestHash = hash(body), requestId = `chat-${trial.traceId}-${index + 1}`, modelCallId = `model-${trial.traceId}-${index}`;
      const responseBody = { model: config.model, choices: [{ message: { role: 'assistant', content: 'controlled reply' } }],
        ...(usage === undefined ? {} : { usage }) };
      evidence.requests.push({ type: 'request', index, requestHash, body });
      evidence.responses.push({ trialId: trial.trialId, traceId: trial.traceId, purpose, modelCallId,
        requestId, requestHash, request: index + 1, responseHash: hash(responseBody), body: responseBody });
      clock++;
      append({ type: 'model_request', ...trial, purpose, modelCallId, requestId, requestHash, request: index + 1 });
      const binding = { trialId: trial.trialId, requestHash, purpose: purpose === 'summary' ? 'summary' : 'task', modelCallId };
      const reservation = controller.reserve({ ...binding, requestId, kind: 'chat', providerId: config.providerId,
        model: config.model, inputTokens: reservedInput(estimateChatInputTokens(body)), outputTokens: config.maxOutputTokens });
      clock++;
      controller.dispatch(requestId, binding);
      const providerBinding = { ...trial, ...binding, requestId, requestNumber: reservation.requestNumber };
      append({ type: 'provider_admitted', ...providerBinding });
      clock++;
      controller.settle(requestId, journalUsage(usage));
      append({ type: 'provider_completed', ...providerBinding, usage: usage ?? null });
    }
    append({ type: 'trial_state', ...trial, to: 'completed' });
    append({ type: 'trial_state', ...trial, to: 'verified' });
    append({ type: 'trial_state', ...trial, to: 'graded' });
    nativeEvidence.push(evidence);
  }
  return { config, trials, events, ledger: controller.snapshot(), nativeEvidence };
}

test('native accounting binds every request, trial and summary call to measured usage and frozen prices', () => {
  const data = fixture();
  assert.deepEqual(assertDevelopmentAccounting(data), { requests: 4, trials: 2 });
  assert.equal(data.ledger.inputTokens, 400);
  assert.equal(data.ledger.costUsd, 0.00056);
});

test('missing and partial native usage stays unknown while genuine zero usage stays measured', () => {
  for (const usage of [null, {}, { prompt_tokens: 100 }, { prompt_tokens: 100, completion_tokens: '20' }]) {
    const data = fixture({ usage });
    assertDevelopmentAccounting(data);
    assert.equal(data.ledger.unknownUsageRequests, 4);
    assert.equal(data.ledger.costUsd, null);
    assert.equal(data.ledger.totalTokens, null);
  }
  const zero = fixture({ usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
  assertDevelopmentAccounting(zero);
  assert.equal(zero.ledger.totalTokens, 0); assert.equal(zero.ledger.costUsd, 0);
});

test('a consistently rebuilt ledger cannot change legal measured tokens while native usage stays fixed', () => {
  const data = fixture({ journalUsage: usage => ({ ...usage, prompt_tokens: 101, completion_tokens: 19 }) });
  assert.equal(data.ledger.totalTokens, 480);
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_reservation_not_derived_from_native/);
});

test('native unknown usage cannot become a consistently rebuilt measured zero', () => {
  const data = fixture({ usage: {}, journalUsage: () => ({ prompt_tokens: 0, completion_tokens: 0 }) });
  assert.equal(data.ledger.costUsd, 0);
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_reservation_not_derived_from_native/);
});

test('a lower internally consistent admission estimate cannot replace the raw request upper bound', () => {
  const data = fixture({ reservedInput: estimate => estimate - 1 });
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_reservation_not_derived_from_native/);
});

for (const target of ['unknown-trial', 'trial-1']) {
  test(`journal and ledger cannot attribute a request to ${target}`, () => {
    const data = fixture(), id = data.ledger.reservations[0].requestId;
    for (const event of data.events.filter(event => event.requestId === id)) {
      event.trialId = target;
      if (target === 'trial-1' && !event.type.startsWith('budget_')) {
        Object.assign(event, data.trials[1]);
      }
    }
    data.ledger.reservations[0].trialId = target;
    assert.throws(() => assertDevelopmentAccounting(data), target === 'unknown-trial'
      ? /development_accounting_trial_changed/ : /development_accounting_provider_binding_changed/);
  });
}

for (const [field, value] of [['requestHash', hash('forged request')], ['modelCallId', 'other-model-call'],
  ['purpose', 'summary'], ['providerId', 'other-provider'], ['model', 'other-model']]) {
  test(`a consistent reservation ${field} replacement cannot change the native binding`, () => {
    const data = fixture(), id = data.ledger.reservations[0].requestId;
    for (const event of data.events.filter(event => event.requestId === id && event.type.startsWith('budget_'))) {
      event[field] = value;
    }
    data.ledger.reservations[0][field] = value;
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_reservation_binding_changed/);
  });
}

test('additional, missing or duplicate reservations cannot replace the native request set', () => {
  for (const mutate of [
    data => data.ledger.reservations.pop(),
    data => data.ledger.reservations.push({ ...data.ledger.reservations[0], requestId: 'extra-request' }),
    data => data.ledger.reservations.push(structuredClone(data.ledger.reservations[0]))
  ]) {
    const data = fixture(); mutate(data);
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_request_set_changed/);
  }
});

for (const type of ['model_request', 'provider_admitted', 'provider_completed']) {
  test(`${type} must exist once per native request with the original trial correlation`, () => {
    for (const mutate of [
      data => data.events.push(structuredClone(data.events.find(event => event.type === type))),
      data => data.events.splice(data.events.findIndex(event => event.type === type), 1),
      data => { data.events.find(event => event.type === type).traceId = 'other-trace'; }
    ]) {
      const data = fixture(); mutate(data);
      assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_(?:request_set_changed|provider_binding_changed)/);
    }
  });
}

test('provider completion bytes cannot replace the original response usage', () => {
  const data = fixture();
  data.events.find(event => event.type === 'provider_completed').usage.prompt_tokens++;
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_provider_observation_changed/);
});

test('host completion and budget mutations retain the original dispatch and grading order', () => {
  for (const mutate of [
    data => { data.events.find(event => event.type === 'provider_admitted').sequence = 1; },
    data => { data.events.find(event => event.type === 'provider_completed').sequence = 1; },
    data => { data.events.find(event => event.type === 'trial_state' && event.to === 'graded').sequence = 1; },
    data => data.events.push(structuredClone(data.events.find(event => event.type === 'budget_settled')))
  ]) {
    const data = fixture(); mutate(data);
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_request_order_changed/);
  }
});

test('a self-consistent budget clock cannot collapse every mutation into the initialization time', () => {
  const data = fixture({ budgetClock: () => 1001 });
  assert.ok(data.ledger.reservations.every(value => value.createdAtMs === 1001 && value.updatedAtMs === 1001));
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_clock_window_changed/);
});

test('a self-consistent initialization cannot move before the preceding original journal entry', () => {
  const data = fixture({ budgetClock: value => value - 1000 });
  assert.equal(data.ledger.startedAtMs, 1);
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_clock_window_changed/);
});

test('initialization retains its original sampling identity and precedes every budget mutation', () => {
  for (const mutate of [
    data => { data.events.find(event => event.type === 'budget_initialized').atMs--; },
    data => { data.events.find(event => event.type === 'budget_initialized').sequence = data.events.length; }
  ]) {
    const data = fixture(); mutate(data);
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_initialization_changed/);
  }
});

test('each original budget sampling time must lie within the adjacent host journal timestamps', () => {
  const data = fixture();
  data.events.find(event => event.type === 'budget_reserved').atMs += 100;
  assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_clock_window_changed/);
});

for (const stage of ['admitted', 'dispatched', 'completed', 'verified', 'graded']) {
  test(`native requests cannot be moved outside the original ${stage} lifecycle boundary`, () => {
    const data = fixture(), marker = data.events.find(event => event.type === 'trial_state' && event.to === stage);
    marker.sequence = ['admitted', 'dispatched'].includes(stage) ? data.events.length : 1;
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_request_order_changed/);
  });
}

test('Development cannot acquire resume or rejected-budget controls from rebuilt evidence', () => {
  for (const type of ['budget_restored', 'budget_rejected']) {
    const data = fixture(); data.events.push({ type });
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_unexpected_budget_control/);
  }
});

test('native request identities and call IDs remain unique across frozen trials', () => {
  for (const mutate of [
    data => { data.nativeEvidence[0].responses[0].trialId = 'trial-1'; },
    data => { data.nativeEvidence[0].responses[0].requestId = data.nativeEvidence[1].responses[0].requestId; },
    data => { data.nativeEvidence[0].responses[0].modelCallId = data.nativeEvidence[1].responses[0].modelCallId; },
    data => { data.nativeEvidence[0].responses[0].responseHash = hash('forged response'); }
  ]) {
    const data = fixture(); mutate(data);
    assert.throws(() => assertDevelopmentAccounting(data), /development_accounting_native_transport_invalid/);
  }
});
