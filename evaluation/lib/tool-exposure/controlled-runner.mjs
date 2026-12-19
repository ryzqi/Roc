import {randomUUID} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {hash, canonical} from '../common.mjs';
import {assessModelEvidence} from './benchmark-evidence.mjs';
import {acceptanceGate, defaultProtocol, runToolExposureBenchmark, strategyLabels, summarizeTrials, validateDataset} from './benchmark.mjs';

const json = value => JSON.stringify(canonical(value), null, 2) + '\n';
const frozen = value => {
  const result = structuredClone(value);
  const visit = item => { if (item && typeof item === 'object') { Object.values(item).forEach(visit); Object.freeze(item); } };
  visit(result); return result;
};
const logHash = evidence => hash({binding: evidence.binding, runId: evidence.runId,
  transcript: evidence.transcript, responses: evidence.responses, timings: evidence.timings ?? null});
const captureSourcePaths = ['controlled-runner.mjs', 'benchmark-evidence.mjs', '../roc-model.mjs',
  '../../runtime/configured-model.ts', '../tool-choice.mjs', '../common.mjs'];

async function captureProvenance(executionAdapter) {
  const sources = Object.fromEntries(await Promise.all(captureSourcePaths.map(async path =>
    [path, hash(await readFile(new URL(path, import.meta.url), 'utf8'))])));
  return {sources, executionAdapter: executionAdapter ? {version: executionAdapter.version,
    provenance: executionAdapter.provenance ?? null} : null};
}

/** This recorder is the trusted capture boundary. An imported JSON file cannot mint an origin receipt. */
export function createControlledCapture({directory, protocol, complete, evidenceClass = 'engineering-fixture'}) {
  if (!['controlled-model', 'engineering-fixture'].includes(evidenceClass)) throw new Error('controlled_evidence_class');
  const origins = new Map();
  return {
    async run(trial, {signal, execution} = {}) {
      const runId = randomUUID();
      const trialDirectory = join(directory, runId);
      await mkdir(trialDirectory, {recursive: false});
      const evidence = {binding: structuredClone(trial.binding), runId, evidenceClass,
        transcript: [], responses: [], timings: {startedAt: new Date().toISOString(), completedAt: null, requests: []}};
      const journal = [];
      try {
        for (const [index, round] of trial.rounds.entries()) {
          signal?.throwIfAborted();
          const body = {model: protocol.model.model, ...structuredClone(protocol.requestOptions),
            tools: structuredClone(round.definitions), messages: structuredClone(round.promptMessages)};
          if (hash(body.tools) !== round.menuHash || hash(body.messages) !== round.promptHash) throw new Error('controlled_round_binding');
          const requestHash = hash(body), requestId = randomUUID();
          const request = {type: 'request', index, requestId, requestHash, body};
          const timing = {startedAt: new Date().toISOString(), completedAt: null};
          evidence.transcript.push(request);
          // Write before dispatch so an interrupted transport cannot disappear from evidence.
          journal.push({type: 'dispatched', index, requestId, requestHash});
          await writeFile(join(trialDirectory, 'requests.json'), json(evidence.transcript));
          await writeFile(join(trialDirectory, 'transport.json'), json(journal));
          const response = await complete(structuredClone(body), signal, {requestId, trialId: runId, requestHash});
          if (response?.model !== protocol.model.model || response.choices?.length !== 1 ||
              response.choices[0]?.message?.role !== 'assistant') throw new Error('controlled_provider_response');
          const responseHash = hash(response);
          evidence.responses.push({purpose: 'agent', request: index + 1, requestId, requestHash, responseHash, body: response});
          timing.completedAt = new Date().toISOString();
          evidence.timings.requests.push(timing);
          journal.push({type: 'completed', index, requestId, requestHash, responseHash, providerResponseId: response.id ?? null});
          await writeFile(join(trialDirectory, 'responses.json'), json(evidence.responses));
          await writeFile(join(trialDirectory, 'transport.json'), json(journal));
          await execution?.observe({index, request: frozen(request), response: frozen(response), signal});
        }
        const outcome = await execution?.finish();
        if (outcome !== undefined) evidence.outcome = outcome;
        evidence.timings.completedAt = new Date().toISOString();
        const bytes = json(evidence);
        const path = join(trialDirectory, 'evidence.json');
        await writeFile(path, bytes, {flag: 'wx'});
        origins.set(runId, {path, bytes, bindingHash: hash(evidence.binding), logHash: logHash(evidence),
          receiptId: `roc-controlled-capture:${runId}`, model: structuredClone(protocol.model)});
        return evidence;
      } catch (error) {
        await writeFile(join(trialDirectory, 'failure.json'), json({runId, binding: trial.binding,
          status: signal?.aborted ? 'cancelled' : 'incomplete', completedRequests: evidence.responses.length,
          // Provider errors can contain secrets. Persist a fixed code only.
          code: 'controlled_run_incomplete'}));
        throw error;
      } finally { await execution?.dispose?.(); }
    },
    async verifyModelOrigin({evidence, bindingHash, logHash: expectedLogHash}) {
      const captured = origins.get(evidence.runId);
      if (evidenceClass !== 'controlled-model' || !captured || captured.bindingHash !== bindingHash ||
          captured.logHash !== expectedLogHash || captured.bytes !== json(evidence) ||
          await readFile(captured.path, 'utf8') !== captured.bytes) return {verified: false};
      return {verified: true, evidenceClass, bindingHash, logHash: expectedLogHash,
        model: captured.model, receiptId: captured.receiptId};
    }
  };
}

export function validateControlledSelection(dataset, {taskIds, strategyIds}) {
  const tasks = new Map(Object.values(dataset.splits).flat().map(task => [task.id, task]));
  if (taskIds?.some(id => !tasks.has(id)) || strategyIds?.some(id => !Object.hasOwn(strategyLabels, id))) {
    throw new Error('controlled_selection_unknown');
  }
  return tasks;
}

/** Real provider replay of the exact frozen V1 A–E menus. Scripted task history remains explicitly replay evidence. */
export async function runControlledToolExposure({dataset, environment, frozenRegex, strategies,
  repeats = 1, output, modelSelection, signal = new AbortController().signal,
  taskIds, strategyIds, thresholds = null, executionAdapter}) {
  validateDataset(dataset);
  const tasks = validateControlledSelection(dataset, {taskIds, strategyIds});
  const directory = resolve(output);
  await mkdir(directory, {recursive: false});
  let host;
  try {
    signal.throwIfAborted();
    const {openRocModel} = await import('../roc-model.mjs');
    host = await openRocModel(modelSelection);
    const protocol = {...defaultProtocol, environment: 'controlled-roc-model-frozen-v1-menu-replay',
      model: {provider: host.identity.providerId, model: host.identity.model, configurationHash: host.identity.configurationHash},
      requestOptions: {stream: false}, captureProvenance: await captureProvenance(executionAdapter)};
    const report = await runToolExposureBenchmark({dataset, environment, frozenRegex, strategies, repeats, protocol, thresholds});
    const capture = createControlledCapture({directory, protocol, complete: host.complete, evidenceClass: 'controlled-model'});
    const evidence = [];
    // Archive the precise candidate source/schema identities before making any inference request.
    await writeFile(join(directory, 'inventory.json'), json(environment.inventory), {flag: 'wx'});
    await writeFile(join(directory, 'dataset.json'), json(dataset), {flag: 'wx'});
    await writeFile(join(directory, 'protocol.json'), json(protocol), {flag: 'wx'});
    await writeFile(join(directory, 'plan.json'), json(report), {flag: 'wx'});
    report.controlled = {capture: 'roc-model-factory-stdio-v1', history: 'scripted-round-replay',
      originVerification: 'trusted-in-process-capture-and-archived-bytes',
      completeTrials: 0, executionAdapter: executionAdapter?.version ?? null,
      requestLimits: 'no additional runner budgets or deadlines',
      selection: {taskIds: taskIds ?? null, strategyIds: strategyIds ?? null}};
    await writeFile(join(directory, 'report.json'), json(report), {flag: 'wx'});
    for (const trial of report.trials) {
      if (trial.status !== 'scored' || taskIds && !taskIds.includes(trial.taskId) || strategyIds && !strategyIds.includes(trial.strategy)) continue;
      signal.throwIfAborted();
      const task = tasks.get(trial.taskId);
      const context = environment.getContext(task).context;
      const execution = await executionAdapter?.createTrial?.({task: frozen(task), trial: frozen(trial), context: frozen(context), signal});
      const record = await capture.run(trial, {signal, execution});
      await executionAdapter?.bindEvidence?.(frozen(record));
      trial.model = await assessModelEvidence({evidence: record, trial, task, protocol,
        verifyModelOrigin: capture.verifyModelOrigin,
        verifyOutcome: executionAdapter?.verificationScope === 'complete-task' ? executionAdapter.verifyOutcome : undefined});
      if (record.outcome && executionAdapter?.verificationScope === 'selected-operation') {
        trial.operationOutcome = await executionAdapter.verifyOutcome({outcome: frozen(record.outcome),
          bindingHash: hash(record.binding), logHash: logHash(record), outcomeHash: hash(record.outcome)});
      }
      evidence.push(record);
      await writeFile(join(directory, 'model-evidence.json'), json(evidence));
      // The gate is recomputed after every trial so partial/cancelled runs retain honest coverage.
      report.summary = summarizeTrials(report.trials);
      report.gate = acceptanceGate(report.trials, {repeats, thresholds});
      report.controlled.completeTrials = evidence.length;
      await writeFile(join(directory, 'report.json'), json(report));
    }
    return {directory, report, evidence};
  } finally { await host?.close(); }
}
