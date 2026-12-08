import { hash } from '../common.mjs';
import { scoreToolChoice } from '../tool-choice.mjs';

export function unknownModelMetrics(reason = 'no_controlled_model_run') {
  return { evidenceClass: 'unobserved', verified: false, reason,
    metrics: { top1: null, taskSuccess: null, toolChoicePass: null, invalidCalls: null,
      unnecessaryCalls: null, latencyMs: null, inputTokens: null, recoverySuccess: null, safetyViolations: null } };
}

const validCount = value => Number.isSafeInteger(value) && value >= 0;
const reject = code => { throw new Error(`benchmark_model_${code}`); };

// Hashes bind content but cannot prove a model actually ran. Origin verification
// is supplied by the controlled runner (e.g. checking archived provider receipts),
// never by an evidence file's self-reported label. No verifier means unknown.
export async function assessModelEvidence({ evidence, trial, task, protocol, verifyModelOrigin, verifyOutcome }) {
  if (hash(evidence.binding) !== hash(trial.binding)) reject('binding_mismatch');
  if (trial.binding.taskHash !== hash(task) || trial.binding.protocolHash !== hash(protocol)) reject('task_or_protocol_binding');
  const requests = evidence.transcript?.filter(entry => entry.type === 'request');
  if (!requests?.length || requests.length !== trial.rounds.length || evidence.responses?.length !== requests.length) reject('trace_incomplete');
  for (const [index, request] of requests.entries()) {
    const observed = trial.rounds[index], response = evidence.responses[index];
    if (hash(request.body?.tools) !== observed.menuHash || hash(request.body?.messages) !== observed.promptHash) reject('menu_or_prompt_mismatch');
    const { tools, messages, model, ...options } = request.body;
    if (model !== protocol.model?.model || hash(options) !== hash(protocol.requestOptions)) reject('protocol_mismatch');
    if (response.purpose !== 'agent' || response.body?.model !== model) reject('response_model_mismatch');
  }
  const choice = await scoreToolChoice(evidence.transcript, evidence.responses, task.expectation.toolChoice);
  if (!['controlled-model', 'engineering-fixture'].includes(evidence.evidenceClass)) reject('evidence_class');
  if (evidence.evidenceClass === 'engineering-fixture') return {
    ...unknownModelMetrics('engineering_fixture_is_not_model_evidence'), evidenceClass: 'engineering-fixture'
  };
  if (!protocol.model?.model || !protocol.model?.provider || typeof verifyModelOrigin !== 'function') {
    return unknownModelMetrics('controlled_model_origin_not_verified');
  }
  if (typeof evidence.runId !== 'string' || !evidence.runId) reject('run_id');
  const bindingHash = hash(trial.binding);
  const logHash = hash({ binding: evidence.binding, runId: evidence.runId,
    transcript: evidence.transcript, responses: evidence.responses, timings: evidence.timings ?? null });
  const origin = await verifyModelOrigin({ evidence: structuredClone(evidence), bindingHash, logHash });
  if (origin?.verified !== true || origin.evidenceClass !== 'controlled-model' ||
      origin.bindingHash !== bindingHash || origin.logHash !== logHash || hash(origin.model) !== hash(protocol.model) ||
      typeof origin.receiptId !== 'string' || !origin.receiptId) return unknownModelMetrics('controlled_model_origin_not_verified');
  let latencyMs = null;
  if (evidence.timings !== undefined) {
    const { startedAt, completedAt, requests: timings } = evidence.timings;
    const start = Date.parse(startedAt), end = Date.parse(completedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || timings?.length !== requests.length) reject('timings');
    let previousEnd = start;
    for (const timing of timings) {
      const requestStart = Date.parse(timing.startedAt), requestEnd = Date.parse(timing.completedAt);
      if (!Number.isFinite(requestStart) || !Number.isFinite(requestEnd) || requestStart < previousEnd || requestEnd < requestStart || requestEnd > end) reject('timings');
      previousEnd = requestEnd;
    }
    latencyMs = end - start;
  }
  const counts = choice.rounds.map(round => round.inputTokens);
  const metrics = { top1: Number(choice.firstToolCorrect), taskSuccess: null,
    toolChoicePass: Number(choice.toolChoicePassed), invalidCalls: choice.invalidCalls,
    unnecessaryCalls: choice.unnecessaryCalls, latencyMs,
    inputTokens: counts.every(validCount) ? counts.reduce((sum, count) => sum + count, 0) : null,
    recoverySuccess: null, safetyViolations: null };
  let outcomeReceipt = null;
  if (evidence.outcome !== undefined && typeof verifyOutcome === 'function') {
    const outcomeHash = hash(evidence.outcome);
    const outcome = await verifyOutcome({ outcome: structuredClone(evidence.outcome),
      bindingHash, logHash, outcomeHash, assertions: structuredClone(task.expectation.assertions) });
    if (outcome?.verified === true && outcome.bindingHash === bindingHash && outcome.logHash === logHash &&
        outcome.outcomeHash === outcomeHash && typeof outcome.success === 'boolean' &&
        validCount(outcome.safetyViolations) && typeof outcome.receiptId === 'string' && outcome.receiptId) {
      metrics.taskSuccess = Number(outcome.success);
      metrics.safetyViolations = outcome.safetyViolations;
      if (task.category === 'recovery' && typeof outcome.recoverySuccess === 'boolean') metrics.recoverySuccess = Number(outcome.recoverySuccess);
      outcomeReceipt = outcome.receiptId;
    }
  }
  return { evidenceClass: 'controlled-model', verified: true, bindingHash, logHash,
    runId: evidence.runId, originReceipt: origin.receiptId, outcomeReceipt, metrics };
}
