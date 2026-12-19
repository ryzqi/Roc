import {appendFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {hash, sha256, canonical} from '../common.mjs';
import {openRocModel} from '../roc-model.mjs';
import {prepareApplication, executeApplication} from '../application.mjs';
import {verifyApplicationEvidence} from '../application-verifier.mjs';

const serialize = value => JSON.stringify(canonical(value), null, 2) + '\n';
export const liveToolTasks = Object.freeze([
  {id: 'local-read', input: {kind: 'roc-capability', taskId: 'local-read', runMode: 'chat', readOnly: true,
    toolNames: ['ls', 'read_file'], files: {'abstract.md': 'Catalyst A increased measured yield from 21 to 34 percent.\n'},
    prompt: 'Read /workspace/abstract.md using the available file tools. Return only JSON with catalyst set to the single-letter catalyst label, and numeric initialYield and finalYield in percentage points.'},
    expected: {answer: {catalyst: 'A', initialYield: 21, finalYield: 34}, readPath: '/workspace/abstract.md', readText: '21 to 34 percent'}},
  {id: 'local-write', input: {kind: 'roc-capability', taskId: 'local-write', runMode: 'chat', readOnly: false,
    toolNames: ['ls', 'read_file', 'select_tools', 'write_file'], files: {'measurement.txt': 'trial=7; yield=34\n'},
    prompt: 'Read /workspace/measurement.txt. Create /workspace/report.txt containing exactly "trial 7: yield 34\n". Then read the new report file to verify its content. Return only JSON {"written":true} after verification.'},
    expected: {answer: {written: true}, readPath: '/workspace/report.txt', readText: 'trial 7: yield 34',
      outputFile: 'report.txt', outputBytes: 'trial 7: yield 34\n'}},
  {id: 'local-atomic-edit', input: {kind: 'roc-capability', taskId: 'local-atomic-edit', runMode: 'chat', readOnly: false,
    toolNames: ['edit_file', 'ls', 'read_file', 'select_tools'], files: {
      'config.txt': 'title=calibration\nalpha=old\npreserve=this exact line\nbeta=old\nfooter=unchanged\n'},
    prompt: 'Read /workspace/config.txt. Use edit_file with exactly two edits entries in a single call: one replacing alpha=old with alpha=new, the other replacing beta=old with beta=new. Do not include unchanged lines in either match. Preserve every other byte. Read the file back to verify both changes. Return only JSON {"edited":true} after verification.'},
    expected: {answer: {edited: true}, readPath: '/workspace/config.txt', readText: 'beta=new',
      outputFile: 'config.txt', outputBytes: 'title=calibration\nalpha=new\npreserve=this exact line\nbeta=new\nfooter=unchanged\n',
      requiresAtomicEdit: true}},
  {id: 'local-discovery-edit', input: {kind: 'roc-capability', taskId: 'local-discovery-edit', runMode: 'chat', readOnly: false,
    toolNames: ['edit_file', 'ls', 'read_file', 'select_tools'], files: {'settings.txt': 'alpha=old\nkeep=unchanged\nbeta=old\n'},
    prompt: 'First use select_tools with group authoring to select the authorized file-writing tools. Then read /workspace/settings.txt and use edit_file with exactly two edits entries in one call: one replacing alpha=old with alpha=new, the other replacing beta=old with beta=new. Do not include unchanged lines in either match; preserve all other bytes. Read back the file and return only JSON {"edited":true}.'},
    expected: {answer: {edited: true}, readPath: '/workspace/settings.txt', readText: 'beta=new',
      outputFile: 'settings.txt', outputBytes: 'alpha=new\nkeep=unchanged\nbeta=new\n', requiresAtomicEdit: true,
      requiresDiscovery: true}}
]);

/** Host verifier: actual persisted checkpoint/ledger plus tool-result and workspace bytes. */
export async function verifyLiveToolOutcome({artifact, task, directory, config, result}) {
  const runtime = verifyApplicationEvidence({artifact, input: task.input, directory, config,
    requests: result.requests, toolSchemaHash: result.toolSchemaHash});
  const checks = [{id: 'production-runtime', passed: runtime.status === 'verified'}];
  const requests = (await readFile(join(directory, 'transcript.jsonl'), 'utf8')).trim().split('\n')
    .map(JSON.parse).filter(entry => entry.type === 'request');
  const responses = (await readFile(join(directory, 'responses.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const reads = responses.flatMap((response, index) => (response.body.choices[0].message.tool_calls ?? [])
    .filter(call => call.function.name === 'read_file').map(call => ({index, id: call.id, args: JSON.parse(call.function.arguments)})));
  checks.push({id: 'actual-read-result-fed-back', passed: reads.some(call => call.args.file_path === task.expected.readPath &&
    requests.slice(call.index + 1).some(request => request.body.messages.some(message => message.role === 'tool' &&
      message.tool_call_id === call.id && JSON.stringify(message.content).includes(task.expected.readText))))});
  let answer;
  try { answer = JSON.parse(runtime.finalAnswer?.output ?? ''); } catch { answer = undefined; }
  checks.push({id: 'terminal-answer', passed: hash(answer ?? null) === hash(task.expected.answer)});
  if (task.expected.outputFile) {
    let output;
    try { output = await readFile(join(directory, 'worker/workspace', task.expected.outputFile), 'utf8'); } catch { output = undefined; }
    checks.push({id: 'workspace-artifact-bytes', passed: output === task.expected.outputBytes,
      expectedSha256: sha256(task.expected.outputBytes), observedSha256: output === undefined ? null : sha256(output)});
  }
  if (task.expected.requiresAtomicEdit) checks.push({id: 'atomic-edit-request', passed: responses.some(response =>
    (response.body.choices[0].message.tool_calls ?? []).some(call => call.function.name === 'edit_file' &&
      Array.isArray(JSON.parse(call.function.arguments).edits) && JSON.parse(call.function.arguments).edits.length === 2))});
  if (task.expected.requiresDiscovery) checks.push({id: 'discovery-result-to-visible-schema-and-call', passed:
    responses.some((response, index) => (response.body.choices[0].message.tool_calls ?? []).some(call =>
      call.function.name === 'select_tools' && JSON.parse(call.function.arguments).group === 'authoring' && requests.slice(index + 1).some((request, offset) =>
        request.body.messages.some(message => message.role === 'tool' && message.tool_call_id === call.id &&
          JSON.stringify(message.content).includes('authoring')) &&
        request.body.tools.some(tool => tool.function.name === 'edit_file') &&
        (responses[index + 1 + offset].body.choices[0].message.tool_calls ?? []).some(next => next.function.name === 'edit_file'))))});
  return {schemaVersion: 1, status: checks.every(check => check.passed) ? 'verified' : 'failed', checks,
    taskId: task.id, taskHash: hash(task), runId: runtime.runId, checkpointId: runtime.checkpointId,
    finalAnswerHash: runtime.finalAnswerHash, runtimeContract: runtime.contract,
    scope: 'Complete production agent loop on synthetic local task; no crash recovery or full holdout acceptance claim.'};
}

export async function runLiveToolEvaluation({output, taskIds, strategyIds, repeats = 1, modelSelection,
  signal = new AbortController().signal, modelHost, taskSet = liveToolTasks}) {
  if (!Number.isSafeInteger(repeats) || repeats < 1 || taskIds?.some(id => !liveToolTasks.some(task => task.id === id))
    || strategyIds?.some(id => !['D', 'E'].includes(id))) {
    throw new Error('live_tool_selection_invalid');
  }
  const directory = resolve(output);
  await mkdir(directory, {recursive: false});
  const tasks = taskSet.filter(task => !taskIds || taskIds.includes(task.id));
  let host;
  try {
    host = modelHost ?? await openRocModel(modelSelection);
    const strategies = strategyIds ?? ['production'];
    const runtimeTasks = strategyIds ? tasks.map(task => ({...task, input: {...task.input,
      toolNames: [...new Set([...task.input.toolNames, 'select_tools'])].sort()}})) : tasks;
    const artifacts = new Map();
    for (const strategy of strategies) {
      const target = strategy === 'production' ? directory : join(directory, `worker-${strategy}`);
      if (target !== directory) await mkdir(target);
      artifacts.set(strategy, await prepareApplication(target, {kind: 'roc-capability',
        ...(strategy === 'production' ? {} : {toolExposureStrategy: strategy}),
        taskTools: runtimeTasks.map(task => ({taskId: task.id, toolNames: task.input.toolNames, runMode: task.input.runMode}))}));
    }
    const config = {providerId: host.identity.providerId, model: host.identity.model, temperature: 0,
      contextWindowTokens: host.identity.contextWindowTokens, maxOutputTokens: host.identity.maxOutputTokens};
    const sourcePaths = ['./live-runner.mjs', '../application.mjs', '../application-verifier.mjs', '../roc-model.mjs',
      '../../runtime/configured-model.ts', '../../runtime/tool-exposure-policy.ts',
      ...(taskSet === liveToolTasks ? [] : ['./paired-local-tasks.mjs'])];
    const sources = Object.fromEntries(await Promise.all(sourcePaths.map(async path =>
      [path, sha256(await readFile(new URL(path, import.meta.url)))])));
    const protocol = {schemaVersion: 1, evidenceClass: modelHost ? 'engineering-fixture' : 'controlled-model',
      model: host.identity, runtime: 'AgentPluginRuntime/createAgentDeepAgentExecutor', sources,
      workerHashes: Object.fromEntries([...artifacts].map(([id, artifact]) => [id, artifact.sha256])),
      history: 'live-production-loop', configuredRuntime: config,
      strategyConfiguration: {strategies, selection: 'fixed-authorized-tool-groups',
        roleComparison: 'All strategies share production role registration; local main-agent D/E policies coincide.'},
      additionalLimits: null, repeats, taskHashes: Object.fromEntries(runtimeTasks.map(task => [task.id, hash(task)]))};
    await writeFile(join(directory, 'protocol.json'), serialize(protocol), {flag: 'wx'});
    await writeFile(join(directory, 'tasks.json'), serialize(runtimeTasks), {flag: 'wx'});
    const report = {schemaVersion: 1, protocolHash: hash(protocol), evidenceClass: protocol.evidenceClass, trials: [],
      gate: {releaseEligible: false, reasons: ['frozen_V1_model_pair_not_run', 'crash_recovery_not_run', 'insufficient_paired_sample_for_confidence_interval']}};
    await writeFile(join(directory, 'live-report.json'), serialize(report));
    for (const task of runtimeTasks) for (const strategy of strategies) for (let repeat = 0; repeat < repeats; repeat++) {
      signal.throwIfAborted();
      const artifact = artifacts.get(strategy);
      const trialDirectory = join(directory, `${task.id}${strategy === 'production' ? '' : `-${strategy}`}-${repeat}`);
      await mkdir(trialDirectory);
      const capture = [], startedAt = new Date().toISOString();
      const result = await executeApplication({artifact, input: task.input, directory: trialDirectory, config, signal,
        record: () => {}, complete: async (body, requestSignal, binding) => {
          const request = {type: 'dispatch', binding, requestHash: hash(body), startedAt: new Date().toISOString()};
          await appendFile(join(trialDirectory, 'provider-transport.jsonl'), JSON.stringify(request) + '\n');
          const response = await host.complete(body, requestSignal, binding);
          const receipt = {...request, type: 'completed', responseHash: hash(response), completedAt: new Date().toISOString(), usage: response.usage ?? null};
          capture.push(receipt);
          await appendFile(join(trialDirectory, 'provider-transport.jsonl'), JSON.stringify(receipt) + '\n');
          return response;
        }});
      const outcome = await verifyLiveToolOutcome({artifact, task, directory: trialDirectory, config, result});
      await writeFile(join(trialDirectory, 'task-outcome.json'), serialize(outcome), {flag: 'wx'});
      const responses = (await readFile(join(trialDirectory, 'responses.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      const originVerified = !modelHost && capture.length === result.requests && responses.every((response, index) =>
        response.requestHash === capture[index]?.requestHash && response.responseHash === capture[index]?.responseHash);
      report.trials.push({taskId: task.id, strategy, repeat, startedAt, completedAt: new Date().toISOString(),
        requests: result.requests, originVerified, outcome, runtimeVerification: result.runtimeVerification,
        inputTokens: capture.every(item => Number.isFinite(item.usage?.prompt_tokens))
          ? capture.reduce((sum, item) => sum + item.usage.prompt_tokens, 0) : null});
      await writeFile(join(directory, 'live-report.json'), serialize(report));
    }
    return {directory, report};
  } catch (error) {
    await writeFile(join(directory, 'failure.json'), serialize({status: signal.aborted ? 'cancelled' : 'incomplete',
      code: 'live_tool_evaluation_incomplete'}));
    throw error;
  } finally { if (!modelHost) await host?.close(); }
}
