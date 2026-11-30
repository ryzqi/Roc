import { BudgetController } from './budget.mjs';
import { fail, hash } from './common.mjs';
import { estimateChatInputTokens } from './provider.mjs';

const mutations = new Set(['budget_reserved', 'budget_dispatched', 'budget_settled', 'budget_unknown']);
const observations = new Set(['model_request', 'provider_admitted', 'provider_completed']);
const same = (left, right) => left === undefined || right === undefined
  ? left === right : hash(left) === hash(right);
const nonempty = value => typeof value === 'string' && value.length > 0;
const check = (condition, code) => {
  if (!condition) fail('state', `development_accounting_${code}`);
};
const scopeMatches = (event, trial) => ['trialId', 'taskId', 'clusterId', 'repeat', 'traceId']
  .every(key => event[key] === trial[key]);

// The caller independently verifies each native application before supplying
// its original transcript and response records. Journal consistency and seals
// alone cannot establish request attribution or the measured token counts.
export function assertDevelopmentAccounting({ config, trials, events, ledger, nativeEvidence }) {
  check(Array.isArray(trials) && Array.isArray(events) && Array.isArray(nativeEvidence)
    && Array.isArray(ledger?.reservations), 'inputs_invalid');
  const trialMap = new Map(trials.map(trial => [trial.trialId, trial]));
  const evidenceMap = new Map(nativeEvidence.map(evidence => [evidence.trialId, evidence]));
  check(trialMap.size === trials.length && evidenceMap.size === nativeEvidence.length
    && evidenceMap.size === trialMap.size
    && nativeEvidence.every(evidence => trialMap.has(evidence.trialId)), 'trial_changed');
  const native = new Map(), callIds = new Set();
  for (const trial of trials) {
    const { requests, responses } = evidenceMap.get(trial.trialId);
    check(Array.isArray(requests) && requests.length > 0 && Array.isArray(responses)
      && requests.length === responses.length, 'native_transport_invalid');
    for (const [index, request] of requests.entries()) {
      const response = responses[index], requestId = `chat-${trial.traceId}-${index + 1}`;
      check(request?.type === 'request' && request.index === index
        && request.requestHash === hash(request.body) && response?.request === index + 1
        && response.requestId === requestId && response.requestHash === request.requestHash
        && response.responseHash === hash(response.body)
        && response.trialId === trial.trialId && response.traceId === trial.traceId
        && ['agent', 'summary'].includes(response.purpose) && nonempty(response.modelCallId)
        && !callIds.has(response.modelCallId) && !native.has(requestId), 'native_transport_invalid');
      check(request.body.model === config.model && response.body.model === config.model
        && request.body.max_tokens === config.maxOutputTokens
        && request.body.temperature === config.temperature && request.body.stream === false, 'native_model_changed');
      callIds.add(response.modelCallId);
      native.set(requestId, { trial, request, response,
        purpose: response.purpose === 'summary' ? 'summary' : 'task' });
    }
  }
  const reservations = new Map(ledger.reservations.map(value => [value.requestId, value]));
  check(ledger.reservations.every(value => trialMap.has(value.trialId)), 'trial_changed');
  check(reservations.size === ledger.reservations.length && reservations.size === native.size
    && [...reservations.keys()].every(id => native.has(id)), 'request_set_changed');
  const observed = new Map([...observations].map(type => [type, new Map()]));
  const changes = new Map([...native.keys()].map(id => [id, []]));
  for (const event of events) {
    if (observations.has(event.type)) {
      check(native.has(event.requestId) && !observed.get(event.type).has(event.requestId), 'request_set_changed');
      observed.get(event.type).set(event.requestId, event);
    } else if (mutations.has(event.type)) {
      check(native.has(event.requestId), 'request_set_changed');
      changes.get(event.requestId).push(event);
    } else {
      check(!['budget_restored', 'budget_rejected'].includes(event.type), 'unexpected_budget_control');
    }
  }
  for (const [id, evidence] of native) {
    const { trial, request, response, purpose } = evidence, reservation = reservations.get(id);
    const model = observed.get('model_request').get(id);
    const admitted = observed.get('provider_admitted').get(id);
    const completed = observed.get('provider_completed').get(id);
    check([model, admitted, completed].every(event => event && scopeMatches(event, trial)
      && event.requestId === id && event.requestHash === request.requestHash
      && event.modelCallId === response.modelCallId), 'provider_binding_changed');
    check(model.purpose === response.purpose && model.request === response.request
      && admitted.purpose === purpose && completed.purpose === purpose
      && admitted.requestNumber === reservation.requestNumber
      && completed.requestNumber === reservation.requestNumber
      && same(completed.usage, response.body.usage ?? null), 'provider_observation_changed');
    check(reservation.trialId === trial.trialId && reservation.requestHash === request.requestHash
      && reservation.kind === 'chat' && reservation.providerId === config.providerId
      && reservation.model === config.model && reservation.purpose === purpose
      && reservation.modelCallId === response.modelCallId, 'reservation_binding_changed');
    const [reserved, dispatched, settled] = changes.get(id);
    const stages = Object.fromEntries(['admitted', 'dispatched', 'completed', 'verified', 'graded'].map(stage =>
      [stage, events.find(event => event.type === 'trial_state' && event.trialId === trial.trialId && event.to === stage)]));
    check(changes.get(id).length === 3 && reserved.type === 'budget_reserved'
      && dispatched.type === 'budget_dispatched'
      && ['budget_settled', 'budget_unknown'].includes(settled.type)
      && stages.admitted?.sequence < stages.dispatched?.sequence && stages.dispatched?.sequence < model.sequence
      && model.sequence < reserved.sequence && reserved.sequence < dispatched.sequence
      && dispatched.sequence < admitted.sequence && admitted.sequence < settled.sequence
      && settled.sequence < completed.sequence && completed.sequence < stages.completed?.sequence
      && stages.completed.sequence < stages.verified?.sequence
      && stages.verified.sequence < stages.graded?.sequence, 'request_order_changed');
  }
  const initialized = events.filter(event => event.type === 'budget_initialized');
  check(initialized.length === 1 && initialized[0].startedAtMs === ledger.startedAtMs
    && initialized[0].atMs === initialized[0].startedAtMs
    && events.filter(event => mutations.has(event.type)).every(event =>
      initialized[0].sequence < event.sequence), 'initialization_changed');
  const checkClock = event => {
    const index = event.sequence - 1, at = Date.parse(event.at);
    const previousAt = index > 0 ? Date.parse(events[index - 1]?.at) : at;
    // The production controller samples synchronously after the preceding host
    // journal entry and before its own append. Replaying only internal atMs
    // values would accept an entirely re-created, self-consistent budget clock.
    check(events[index] === event && Number.isSafeInteger(event.atMs) && event.atMs >= 0
      && Number.isFinite(previousAt) && Number.isFinite(at)
      && previousAt <= event.atMs && event.atMs <= at, 'clock_window_changed');
  };
  checkClock(initialized[0]);
  let clock = ledger.startedAtMs, emitted;
  const controller = new BudgetController(config.budget, event => { emitted = event; }, { now: () => clock });
  for (const event of events.filter(event => mutations.has(event.type))) {
    checkClock(event);
    const { trial, request, response, purpose } = native.get(event.requestId);
    const binding = { trialId: trial.trialId, requestHash: request.requestHash, purpose, modelCallId: response.modelCallId };
    clock = event.atMs; emitted = undefined;
    if (event.type === 'budget_reserved') {
      controller.reserve({ ...binding, requestId: event.requestId, kind: 'chat',
        providerId: config.providerId, model: config.model,
        inputTokens: estimateChatInputTokens(request.body), outputTokens: request.body.max_tokens });
    } else if (event.type === 'budget_dispatched') {
      controller.dispatch(event.requestId, binding);
    } else {
      controller.settle(event.requestId, response.body.usage);
    }
    const { schemaVersion, policyHash, sequence, at, ...payload } = event;
    check(same(payload, emitted), 'reservation_not_derived_from_native');
  }
  check(same(controller.snapshot().reservations, ledger.reservations), 'ledger_not_derived_from_native');
  return { requests: native.size, trials: trials.length };
}
