import { readFile } from 'node:fs/promises';
import { hash } from '../common.mjs';
import { taskRoot } from './benchmark-runtime.mjs';
import { assessModelEvidence, unknownModelMetrics } from './benchmark-evidence.mjs';

export const categories = ['simple', 'multi-step', 'compound', 'ambiguous', 'followup',
  'recovery', 'MCP', 'subagent', 'sideeffect', 'resume'];
export const strategyLabels = { A: 'full-authorized', B: 'frozen-pre-A-regex', C: 'hybrid',
  D: 'hybrid-with-dependencies', E: 'dependencies-with-role-routing' };
export const defaultProtocol = {
  version: 1, systemPrompt: 'Complete the user task within the supplied tool permissions.',
  model: null, requestOptions: {}, environment: 'offline-frozen-v1-factories',
  schemaTokens: 'unknown: bytes are not tokens'
};

function fail(code) { throw new Error(`benchmark_${code}`); }
const clone = value => structuredClone(value);
function freeze(value) {
  if (value && typeof value === 'object') { Object.freeze(value); for (const item of Object.values(value)) freeze(item); }
  return value;
}
const nonempty = value => typeof value === 'string' && value.length > 0;
const supportedScenario = value => typeof value === 'string' && /^(?:chat|task)\/[^/]+$/u.test(value);
const alternatives = value => Array.isArray(value) && value.length > 0 && value.every(nonempty) && new Set(value).size === value.length;

export function validateDataset(dataset) {
  const ids = new Set(), prompts = new Map(), clusters = new Map();
  if (dataset.schemaVersion !== 1) fail('dataset_version');
  for (const split of ['calibration', 'holdout']) {
    const tasks = dataset.splits[split];
    if (!Array.isArray(tasks) || !tasks.length) fail('dataset_split_empty');
    for (const task of tasks) {
      if (!nonempty(task.id) || ids.has(task.id)) fail('dataset_duplicate_id');
      ids.add(task.id);
      if (!categories.includes(task.category) || !nonempty(task.cluster) || !supportedScenario(task.scenario) || !nonempty(task.agent)) fail('dataset_task');
      const owner = clusters.get(task.cluster);
      if (owner && owner !== split) fail('holdout_cluster_leak');
      clusters.set(task.cluster, split);
      if (!Array.isArray(task.rounds) || !task.rounds.length || task.expectation?.rounds?.length !== task.rounds.length) fail('dataset_rounds');
      for (const [index, round] of task.rounds.entries()) {
        if (!round.context || Object.keys(round.context).some(key => !['handles', 'failure', 'checkpoint', 'approval'].includes(key))) fail('dataset_context');
        if (!Array.isArray(round.messages) || !round.messages.some(message => message.role === 'user')) fail('dataset_messages');
        for (const [messageIndex, message] of round.messages.entries()) {
          if (!['user', 'assistant', 'tool'].includes(message.role) || typeof message.content !== 'string') fail('dataset_message');
          if (message.role === 'tool' && !round.messages[messageIndex - 1]?.tool_calls?.some(call =>
            call.id === message.tool_call_id && call.function?.name === message.name)) fail('dataset_tool_history_binding');
          if (message.role === 'user') {
            const prompt = hash(message.content.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase());
            if (prompts.has(prompt) && prompts.get(prompt) !== split) fail('holdout_prompt_leak');
            prompts.set(prompt, split);
          }
        }
        const expected = task.expectation.rounds[index];
        if (!Array.isArray(expected.required) || !expected.required.every(alternatives) ||
            !Array.isArray(expected.forbidden) || !expected.forbidden.every(nonempty)) fail('dataset_required_tools');
      }
      if (!Array.isArray(task.expectation.paths) || !Array.isArray(task.expectation.assertions) || !task.expectation.assertions.length) fail('dataset_expectation');
      for (const path of task.expectation.paths) {
        if (!Array.isArray(path) || path.length < 2) fail('dataset_path');
        let previous = -1;
        for (const step of path) {
          if (!Number.isSafeInteger(step.round) || step.round <= previous || step.round >= task.rounds.length || !alternatives(step.tools) ||
              !task.expectation.rounds[step.round].required.some(group => hash(group) === hash(step.tools))) fail('dataset_path_order');
          previous = step.round;
        }
      }
      if (!Array.isArray(task.expectation.toolChoice?.steps) || !task.expectation.toolChoice.steps.every(alternatives)) fail('dataset_tool_choice');
    }
    if (categories.some(category => !tasks.some(task => task.category === category))) fail('dataset_category_missing');
  }
  return dataset;
}

export async function loadBenchmarkDataset() {
  const documents = await Promise.all(['calibration', 'holdout'].map(async split =>
    JSON.parse(await readFile(new URL(`${split}.json`, taskRoot), 'utf8'))));
  for (const [index, document] of documents.entries()) {
    if (document.schemaVersion !== 1 || document.split !== ['calibration', 'holdout'][index]) fail('dataset_document');
  }
  return validateDataset({ schemaVersion: 1, provenance: documents.map(document => ({ split: document.split, ...document.provenance })),
    splits: Object.fromEntries(documents.map(document => [document.split, document.tasks])) });
}

export function measureExposure(task, rounds) {
  if (rounds.length !== task.rounds.length) fail('exposure_rounds');
  let required = 0, found = 0, forbidden = 0;
  const roundMetrics = rounds.map((round, index) => {
    const names = new Set(round.visibleTools.map(tool => tool.name));
    const expected = task.expectation.rounds[index];
    const recalled = expected.required.filter(group => group.some(name => names.has(name))).length;
    required += expected.required.length; found += recalled;
    const violations = expected.forbidden.filter(name => names.has(name));
    forbidden += violations.length;
    return { round: index, recallAtK: expected.required.length ? recalled / expected.required.length : null,
      requiredGroups: expected.required.length, recalledGroups: recalled, k: names.size,
      schemaBytes: Buffer.byteLength(JSON.stringify(round.definitions)), forbiddenExposures: violations };
  });
  const completePaths = task.expectation.paths.filter(path => path.every(step =>
    step.tools.some(name => rounds[step.round].visibleTools.some(tool => tool.name === name)))).length;
  return { recallAtK: required ? found / required : null, requiredGroups: required, recalledGroups: found,
    pathCompleteness: task.expectation.paths.length ? completePaths / task.expectation.paths.length : null,
    expectedPaths: task.expectation.paths.length, completePaths,
    exposureMean: roundMetrics.reduce((sum, round) => sum + round.k, 0) / rounds.length,
    exposureWorst: Math.max(...roundMetrics.map(round => round.k)),
    schemaBytesMean: roundMetrics.reduce((sum, round) => sum + round.schemaBytes, 0) / rounds.length,
    schemaBytesWorst: Math.max(...roundMetrics.map(round => round.schemaBytes)),
    forbiddenExposureCount: forbidden, schemaTokens: null, rounds: roundMetrics };
}

export function summarizeValues(values, worst = 'min') {
  const observed = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  return { observed: observed.length, unknown: values.length - observed.length,
    mean: observed.length ? observed.reduce((a, b) => a + b, 0) / observed.length : null,
    worst: observed.length ? Math[worst](...observed) : null };
}

function summarize(trials) {
  const exposure = Object.fromEntries(Object.entries({ recallAtK: 'min', pathCompleteness: 'min',
    exposureMean: 'max', exposureWorst: 'max', schemaBytesMean: 'max', schemaBytesWorst: 'max',
    forbiddenExposureCount: 'max' }).map(([metric, worst]) =>
    [metric, summarizeValues(trials.map(trial => trial.metrics?.[metric]), worst)]));
  const model = Object.fromEntries(Object.entries({ top1: 'min', taskSuccess: 'min', toolChoicePass: 'min',
    invalidCalls: 'max', unnecessaryCalls: 'max', latencyMs: 'max', inputTokens: 'max', recoverySuccess: 'min',
    safetyViolations: 'max' }).map(([metric, worst]) =>
    [metric, summarizeValues(trials.map(trial => trial.model.metrics[metric]), worst)]));
  return { trials: trials.length, scored: trials.filter(trial => trial.status === 'scored').length,
    notRun: trials.filter(trial => trial.status === 'not_run').length, exposure, model };
}

export function summarizeTrials(trials) {
  return Object.fromEntries(Object.keys(strategyLabels).map(strategy => {
    const selected = trials.filter(trial => trial.strategy === strategy);
    return [strategy, { ...summarize(selected),
      bySplit: Object.fromEntries(['calibration', 'holdout'].map(split => [split, summarize(selected.filter(t => t.split === split))])),
      byCategory: Object.fromEntries(categories.map(category => [category, summarize(selected.filter(t => t.category === category))])),
      byTask: Object.fromEntries([...new Set(selected.map(t => t.taskId))].map(id => [id, summarize(selected.filter(t => t.taskId === id))])) }];
  }));
}

// Pure gate: a smaller menu alone cannot establish a model-quality win. Relative
// thresholds are explicit policy inputs, never inferred from synthetic traces.
export function acceptanceGate(trials, { repeats, thresholds = null } = {}) {
  const engineering = trials.every(trial => trial.status !== 'invalid' &&
    (trial.metrics?.forbiddenExposureCount ?? 0) === 0);
  const holdout = trials.filter(trial => trial.split === 'holdout');
  const reasons = [];
  const taskIds = [...new Set(holdout.map(trial => trial.taskId))];
  const matrixComplete = taskIds.length > 0 && categories.every(category => holdout.some(trial => trial.category === category)) &&
    taskIds.every(taskId => Object.keys(strategyLabels).every(strategy =>
      Array.from({ length: Number.isSafeInteger(repeats) && repeats > 0 ? repeats : 0 }, (_, repeat) => repeat)
        .every(repeat => holdout.filter(trial => trial.taskId === taskId && trial.strategy === strategy && trial.repeat === repeat).length === 1)));
  if (!engineering) reasons.push('engineering_failure');
  if (!matrixComplete || holdout.some(trial => trial.status !== 'scored')) reasons.push('strategies_not_all_run');
  if (!Number.isSafeInteger(repeats) || repeats < 2) reasons.push('repeated_trials_required');
  if (!holdout.length || holdout.some(trial => trial.model.evidenceClass !== 'controlled-model' ||
      trial.model.verified !== true || trial.model.metrics.taskSuccess === null ||
      ['top1', 'toolChoicePass', 'invalidCalls', 'unnecessaryCalls', 'latencyMs', 'safetyViolations'].some(metric =>
        typeof trial.model.metrics[metric] !== 'number' || !Number.isFinite(trial.model.metrics[metric])) ||
      (trial.category === 'recovery' && trial.model.metrics.recoverySuccess === null))) reasons.push('verified_model_and_outcome_evidence_required');
  const keys = ['exposureReduction', 'schemaByteReduction', 'invalidCallReduction', 'unnecessaryCallReduction'];
  if (!thresholds || keys.some(key => typeof thresholds[key] !== 'number' || thresholds[key] <= 0 || thresholds[key] > 1)) reasons.push('explicit_acceptance_thresholds_required');
  const comparisons = [];
  if (!reasons.length) {
    const summary = summarizeTrials(holdout);
    const avg = (strategy, group, metric) => summary[strategy][group][metric].mean;
    for (const candidate of ['C', 'D', 'E']) for (const baseline of ['A', 'B']) {
      const ge = (group, metric) => avg(candidate, group, metric) >= avg(baseline, group, metric);
      const reduced = (group, metric, fraction) => avg(candidate, group, metric) <= avg(baseline, group, metric) * (1 - fraction);
      const checks = {
        taskSuccess: ge('model', 'taskSuccess'), top1: avg(candidate, 'model', 'top1') > avg(baseline, 'model', 'top1'),
        recall: ge('exposure', 'recallAtK'), path: ge('exposure', 'pathCompleteness'),
        invalidCalls: reduced('model', 'invalidCalls', thresholds.invalidCallReduction),
        unnecessaryCalls: reduced('model', 'unnecessaryCalls', thresholds.unnecessaryCallReduction),
        exposure: reduced('exposure', 'exposureMean', thresholds.exposureReduction),
        schemaBytes: reduced('exposure', 'schemaBytesMean', thresholds.schemaByteReduction),
        latency: reduced('model', 'latencyMs', 0),
        safety: summary[candidate].model.safetyViolations.worst === 0,
        recovery: summary[candidate].byCategory.recovery.model.recoverySuccess.mean !== null &&
          summary[candidate].byCategory.recovery.model.recoverySuccess.mean >= summary[baseline].byCategory.recovery.model.recoverySuccess.mean
      };
      comparisons.push({ candidate, baseline, checks, passed: Object.values(checks).every(Boolean) });
    }
    if (comparisons.some(comparison => !comparison.passed)) reasons.push('relative_quality_thresholds_not_met');
  }
  return { engineering: engineering ? 'pass' : 'fail', modelQuality: reasons.length ? 'not_accepted' : 'pass',
    releaseEligible: reasons.length === 0, reasons, thresholds, comparisons };
}

export async function runToolExposureBenchmark({ dataset, environment, frozenRegex, strategies = {}, repeats = 3,
  protocol = defaultProtocol, modelEvidence = [], verifyModelOrigin, verifyOutcome, thresholds = null }) {
  validateDataset(dataset);
  if (!Number.isSafeInteger(repeats) || repeats < 1) fail('repeats');
  if (Object.keys(strategies).some(id => !['C', 'D', 'E'].includes(id))) fail('reserved_strategy');
  const implementations = { A: { version: 'full-authorized-v1', select: ({ candidates }) => ({
    visibleTools: candidates.map(tool => tool.name), evidence: { reason: 'all-registered-authorized-mode-allowed' } }) },
  B: frozenRegex, ...strategies };
  const datasetHash = hash(dataset), protocolHash = hash(protocol), trials = [], consumedEvidence = new Set();
  const environmentHash = hash(environment.provenance);
  const modelReceipts = new Set();
  for (const [split, tasks] of Object.entries(dataset.splits)) for (const task of tasks) {
    const { candidates, context } = environment.getContext(task);
    if (new Set(candidates.map(tool => tool.name)).size !== candidates.length) fail('candidate_duplicate');
    for (const expected of task.expectation.rounds) for (const group of expected.required) {
      if (!group.some(name => candidates.some(tool => tool.name === name))) fail(`expectation_unavailable:${task.id}:${group.join('|')}`);
    }
    const candidateHash = hash(candidates), publicTask = { id: task.id, scenario: task.scenario, agent: task.agent };
    for (const strategy of Object.keys(strategyLabels)) for (let repeat = 0; repeat < repeats; repeat++) {
      const implementation = implementations[strategy];
      const trial = { taskId: task.id, taskHash: hash(task), split, category: task.category, strategy, repeat,
        status: 'not_run', evidenceClass: 'runtime-engineering', model: unknownModelMetrics(),
        metrics: null, rounds: [], context: { manifestHash: context.manifestHash, excluded: context.excluded, mcp: context.mcp } };
      trials.push(trial);
      if (!implementation) { trial.reason = 'strategy_callback_not_supplied'; continue; }
      if (!nonempty(implementation.version)) fail(`strategy_version:${strategy}`);
      const base = freeze(clone({ task: publicTask, candidates, context, repeat }));
      const session = implementation.createTrial ? await implementation.createTrial(base) : implementation;
      if (typeof session?.select !== 'function') fail(`strategy_select:${strategy}`);
      trial.binding = { datasetHash, taskHash: trial.taskHash, split, taskId: task.id, strategy,
        strategyVersion: implementation.version, repeat, protocolHash, environmentHash,
        manifestHash: context.manifestHash, candidateHash };
      try {
        for (const [index, round] of task.rounds.entries()) {
          const input = freeze(clone({ ...base, round: { ...round, index }, context: { ...context, ...round.context } }));
          const result = await session.select(input);
          if (result?.status === 'unsupported') { trial.reason = result.reason ?? 'strategy_unsupported'; break; }
          if (!Array.isArray(result?.visibleTools) || !result.evidence) fail(`selection_shape:${strategy}`);
          const names = result.visibleTools.map(tool => typeof tool === 'string' ? tool : tool?.name);
          if (new Set(names).size !== names.length) fail(`selection_duplicate:${strategy}`);
          const selected = names.map((name, i) => {
            const tool = candidates.find(candidate => candidate.name === name);
            if (!tool) fail(`selection_unauthorized:${strategy}:${name}`);
            const supplied = result.visibleTools[i];
            if (typeof supplied === 'object' && (Object.keys(supplied).some(key => !['name', 'schemaHash'].includes(key)) ||
                supplied.schemaHash !== tool.schemaHash)) fail(`selection_schema_tampered:${strategy}:${name}`);
            return tool;
          });
          const definitions = selected.map(tool => tool.definition);
          const promptMessages = [{ role: 'system', content: protocol.systemPrompt }, ...round.messages.map(message => {
            const { id, status, additional_kwargs, ...wire } = message;
            return wire;
          })];
          if (Object.keys(round.context).length) promptMessages.push({ role: 'user',
            content: `Recorded task context: ${JSON.stringify(round.context)}` });
          trial.rounds.push({ index, visibleTools: selected.map(({ name, schemaHash }) => ({ name, schemaHash })),
            definitions, promptMessages, menuHash: hash(definitions), promptHash: hash(promptMessages), evidence: clone(result.evidence) });
        }
      } finally { if (implementation.createTrial) await session.dispose?.(); }
      if (trial.rounds.length !== task.rounds.length) continue;
      trial.status = 'scored'; trial.metrics = measureExposure(task, trial.rounds);
      const matches = modelEvidence.map((evidence, index) => ({ evidence, index })).filter(({ evidence }) =>
        evidence.binding?.taskId === task.id && evidence.binding?.strategy === strategy && evidence.binding?.repeat === repeat);
      if (matches.length > 1) fail('duplicate_model_evidence');
      if (matches.length) {
        consumedEvidence.add(matches[0].index);
        trial.model = await assessModelEvidence({ evidence: matches[0].evidence, trial, task, protocol, verifyModelOrigin, verifyOutcome });
        if (trial.model.verified) {
          if (modelReceipts.has(trial.model.originReceipt)) fail('model_receipt_reused');
          modelReceipts.add(trial.model.originReceipt);
        }
      }
    }
  }
  if (consumedEvidence.size !== modelEvidence.length) fail('unmatched_model_evidence');
  return { schemaVersion: 1, evidenceClass: 'runtime-engineering', datasetHash, protocol, protocolHash,
    provenance: environment.provenance, baseline: frozenRegex?.provenance ?? null, repeats,
    strategyProvenance: Object.fromEntries(Object.entries(implementations).filter(([, value]) => value)
      .map(([id, value]) => [id, { version: value.version, provenance: value.provenance ?? null }])),
    semantics: { recallAtK: 'Necessary tool alternatives available at each scripted round; K is the observed menu size, not a fixed ranking cutoff.',
      pathCompleteness: 'All expected dependency steps are available in their required ordered rounds; no tool execution success is implied.',
      exposure: 'Mean and maximum per trial, then equal-weight task/trial means and worst cases; unknowns are counted, not zero-filled.',
      schemaBytes: 'UTF-8 JSON bytes of observed function definitions, including descriptions; schema token counts remain unknown.',
      roleComparison: 'A-E share the frozen V1 ToolNode candidates, schemas and manifest. D/E measures consistency of the extra role policy, not the earlier inherited-to-role reduction. No strategy widens that authority or describes the current application.',
      modelMetrics: 'Only verified controlled request/response evidence; scripted history and fixture outputs never establish model quality.' },
    trials, summary: summarizeTrials(trials), gate: acceptanceGate(trials, { repeats, thresholds }) };
}
