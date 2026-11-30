import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { directory, fileInventory, hash, readJson, sha256, writeJson } from '../lib/common.mjs';
import { BudgetController } from '../lib/budget.mjs';
import { assertBudgetUsage, inspectBudgetLedger } from '../lib/budget-ledger.mjs';
import { assertDevelopmentStoragePath, loadDevelopmentPlan } from '../lib/development-plan.mjs';
import { createDevelopment, developmentRunOptions, inspectDevelopmentRun, runDevelopment,
  validateDevelopment } from '../lib/development.mjs';
import { readEvents } from '../lib/lifecycle.mjs';
import { openRocModel } from '../lib/roc-model.mjs';
import { benchmarkDatasetSelection, benchmarkProfile, runBenchmark } from '../lib/runner.mjs';
import { inspectRun, summarize } from '../lib/report.mjs';
import { officialQasper, officialQasperTest } from './qasper-official.mjs';
import { testArtifacts } from './test-artifacts.mjs';

// Controlled HTTP replies are test truth. Even with official input and the
// production configured-model transport, they are not model-quality results.
// An explicit ignored/external parent retains original-location evidence.
const retainedParent = process.env.ROC_EVAL_DEVELOPMENT_TEST_OUTPUT_ROOT;
const root = retainedParent
  ? realpathSync(directory(assertDevelopmentStoragePath(resolve(retainedParent)), 'development-runtime'))
  : testArtifacts('development-runtime');
const replaceJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');

function localSettings(path, endpoint) {
  mkdirSync(join(path, 'config'), { recursive: true, mode: 0o700 });
  writeJson(join(path, 'config/settings.json'), {
    providers: { schemaVersion: 2, defaultModelId: 'llama_cpp:development-controlled-model', providers: [{
      id: 'llama_cpp', name: 'Controlled development integration', type: 'llama_cpp', enabled: true,
      endpoint, credentialRef: null, options: {},
      models: [{ id: 'development-controlled-model', displayName: 'Controlled test model', enabled: true,
        supportsStreaming: true, supportsToolCalls: true, supportsImages: false,
        options: { temperature: 0.3, maxTokens: 128 } }]
    }] }
  });
}
function resealRun(path) {
  const inventory = fileInventory(path).filter(file => file.path !== 'seal.json');
  replaceJson(join(path, 'seal.json'), { schemaVersion: 1, inventory, sha256: hash(inventory) });
}
function rebindTrialAndSummary(path, trialId) {
  const manifest = readJson(join(path, 'manifest.json')), summary = readJson(join(path, 'summary.json'));
  const trials = readJson(join(path, 'trials.json')), trialRoot = join(path, trialId);
  const grade = readJson(join(trialRoot, 'grade.json'));
  const files = fileInventory(trialRoot).filter(file => file.path !== 'trial-evidence.json');
  replaceJson(join(trialRoot, 'trial-evidence.json'), { schemaVersion: 1, files, inventoryHash: hash(files) });
  const events = readEvents(join(path, 'events.jsonl'));
  for (const event of events.filter(event => event.trialId === trialId
    && (event.type === 'trial_state' && event.to === 'graded' || event.type === 'trial_finished'))) {
    event.gradeHash = hash(grade);
    event.trialEvidenceHash = sha256(readFileSync(join(trialRoot, 'trial-evidence.json')));
  }
  writeFileSync(join(path, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const index = trials.findIndex(trial => trial.trialId === trialId);
  assert.ok(index >= 0);
  trials[index] = grade;
  replaceJson(join(path, 'trials.json'), trials);
  replaceJson(join(path, 'summary.json'), summarize(manifest, trials, summary.fatal, summary.usage));
  resealRun(path);
}
function mutateOriginal(path, mutate, verify) {
  const before = fileInventory(path);
  const bytes = new Map(before.map(file => [file.path, readFileSync(join(path, file.path))]));
  try { mutate(); resealRun(path); verify(); }
  finally {
    for (const [name, value] of bytes) writeFileSync(join(path, name), value);
    assert.deepEqual(fileInventory(path), before);
  }
}

// Rebuild all accounting snapshots, checkpoints, grades and seals consistently
// while retaining native transcript/response/SQLite bytes. Internal budget
// replay must still pass; the native accounting boundary must reject the forgery.
function rebuildAccounting(path, mutate) {
  const manifest = readJson(join(path, 'manifest.json')), summary = readJson(join(path, 'summary.json'));
  const events = readEvents(join(path, 'events.jsonl'));
  const initialization = events.find(event => event.type === 'budget_initialized');
  let clock = initialization.startedAtMs, emitted, saved;
  const controller = new BudgetController(manifest.budget, event => { emitted = event; }, { now: () => clock });
  const trialIds = [];
  for (let index = 0; index < events.length; index++) {
    const event = events[index]; mutate(event);
    if (['budget_initialized', 'budget_reserved', 'budget_dispatched', 'budget_settled', 'budget_unknown'].includes(event.type)) {
      clock = event.atMs;
      if (event.type !== 'budget_initialized') {
        const binding = { trialId: event.trialId, requestHash: event.requestHash,
          ...(event.purpose === undefined ? {} : { purpose: event.purpose }),
          ...(event.modelCallId === undefined ? {} : { modelCallId: event.modelCallId }) };
        if (event.type === 'budget_reserved') {
          controller.reserve({ ...binding, requestId: event.requestId, kind: event.kind,
            providerId: event.providerId, model: event.model,
            inputTokens: event.reserved.inputTokens, outputTokens: event.reserved.outputTokens });
        } else if (event.type === 'budget_dispatched') {
          controller.dispatch(event.requestId, binding);
        } else {
          controller.settle(event.requestId, {
            inputTokens: event.measured.inputTokens, outputTokens: event.measured.outputTokens
          });
        }
        events[index] = { ...emitted, schemaVersion: 1, policyHash: hash(manifest.budget),
          sequence: event.sequence, at: event.at };
      }
      const anchor = events[index], snapshot = controller.snapshot();
      const body = { ...snapshot, anchorSequence: anchor.sequence, anchorHash: hash(anchor) };
      saved = { ...body, stateHash: hash(body) };
      assert.equal(events[index + 1].type, 'budget_checkpoint');
      events[index + 1] = { ...events[index + 1], stateHash: saved.stateHash,
        anchorSequence: saved.anchorSequence, anchorHash: saved.anchorHash };
    } else if (event.type === 'trial_state' && event.to === 'graded') {
      const gradePath = join(path, event.trialId, 'grade.json'), grade = readJson(gradePath);
      clock = grade.usage.capturedAtMs;
      grade.usage = controller.snapshot({ trialId: event.trialId });
      replaceJson(gradePath, grade); trialIds.push(event.trialId);
    }
  }
  replaceJson(join(path, 'budget-state.json'), saved);
  writeFileSync(join(path, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
  clock = summary.usage.capturedAtMs;
  summary.usage = controller.snapshot();
  replaceJson(join(path, 'summary.json'), summary);
  for (const trialId of trialIds) rebindTrialAndSummary(path, trialId);
  const rebound = inspectRun(path), journal = readEvents(join(path, 'events.jsonl'));
  inspectBudgetLedger(path, manifest.budget, journal);
  assertBudgetUsage(manifest.budget, journal, rebound.summary.usage);
  for (const trial of rebound.trials) {
    const graded = journal.find(event => event.type === 'trial_state' && event.to === 'graded' && event.trialId === trial.trialId);
    assertBudgetUsage(manifest.budget, journal, trial.usage, { trialId: trial.trialId, beforeSequence: graded.sequence });
  }
}

officialQasperTest('Development uses real configured transport, Agent/file/checkpoint evidence and independent accounting before archive', async t => {
  const rocRoot = join(root, 'controlled-roc'), requests = [];
  const selection = benchmarkDatasetSelection({ suite: 'qasper' }, officialQasper, benchmarkProfile('qasper', 'smoke'));
  const task = selection.selected[0], reference = task.references[0];
  const answer = { answer: reference.answer, evidence: reference.evidence.map(text => {
    const paragraph = task.visible.paragraphs.find(item => item.text === text);
    assert.ok(paragraph); return paragraph.id;
  }) };
  const server = createServer(async (request, response) => {
    let text = ''; for await (const chunk of request) text += chunk;
    const body = JSON.parse(text); requests.push(body);
    const read = body.messages.some(message => message.role === 'tool');
    const message = read ? { role: 'assistant', content: JSON.stringify(answer) }
      : { role: 'assistant', content: 'I will read the selected paper.', tool_calls: [{
        id: 'development-controlled-read', type: 'function',
        function: { name: 'read_file', arguments: '{"file_path":"/workspace/paper.json","offset":0,"limit":2000}' }
      }] };
    const completion = { id: `development-controlled-${requests.length}`, object: 'chat.completion', created: 0,
      model: 'development-controlled-model', choices: [{ index: 0, finish_reason: read ? 'stop' : 'tool_calls', message }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } };
    if (body.stream) {
      response.setHeader('content-type', 'text/event-stream');
      const chunk = { id: completion.id, object: 'chat.completion.chunk', created: 0, model: completion.model };
      const delta = { ...message, ...(message.tool_calls
        ? { tool_calls: message.tool_calls.map((tool, index) => ({ ...tool, index })) } : {}) };
      response.end(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
        + `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: completion.choices[0].finish_reason }] })}\n\n`
        + `data: ${JSON.stringify({ ...chunk, choices: [], usage: completion.usage })}\n\n`
        + 'data: [DONE]\n\n');
    } else {
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(completion));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let host;
  try {
    localSettings(rocRoot, `http://127.0.0.1:${server.address().port}/v1`);
    const configurationBefore = fileInventory(rocRoot), datasetBefore = fileInventory(officialQasper.root);
    host = await openRocModel({ rocRoot });
    const model = host.identity;
    assert.equal(model.applicationName, 'roc'); assert.equal(requests.length, 0);
    await host.close(); host = null;
    const spec = { schemaVersion: 1, suite: 'qasper', profile: 'smoke', split: 'development',
      dataset: officialQasper.root, rocRoot, model,
      providerOptions: { maxInputBytes: 262144, requestTimeoutMs: 30000, taskTimeoutMs: 120000 },
      concurrency: 1, budget: { maxModelRequests: 100, maxInputTokens: 1000000, maxOutputTokens: 100000,
        maxEstimatedCostUsd: 0, maxTaskDurationMs: 120000, maxRunDurationMs: 600000,
        pricing: { schemaVersion: 1, version: 'controlled-zero-fee-integration', currency: 'USD',
          rates: [{ providerId: model.providerId, model: model.model,
            inputUsdPerMillionTokens: 0, outputUsdPerMillionTokens: 0 }] } } };
    const specPath = join(root, 'spec.json'); writeJson(specPath, spec);
    const created = await createDevelopment({ specPath, outputRoot: join(root, 'plans') });
    const pinned = { planPath: created.plan, planSha256: created.sha256 };
    const { plan } = loadDevelopmentPlan(created.plan, { expectedSha256: created.sha256, requireSha256: true });
    assert.equal(created.inferenceRequests, 0); assert.equal(requests.length, 0);
    assert.deepEqual(plan.trialOrder, [{ taskId: task.id, clusterId: task.clusterId, repeat: 0 }]);
    const validated = await validateDevelopment(pinned);
    assert.equal(validated.status, 'ready'); assert.equal(validated.inferenceRequests, 0); assert.equal(requests.length, 0);

    await t.test('the actual runner refuses host and final worker drift before execution opens', async () => {
      for (const drift of ['model', 'worker']) {
        let closed = 0, builds = 0, dispatched = 0;
        const result = await runBenchmark(developmentRunOptions(plan, join(root, `guard-${drift}`)), {
          openModel: async () => ({
            identity: drift === 'model' ? { ...model, configurationHash: hash('changed actual configuration') } : model,
            complete: () => { dispatched++; throw new Error('guard_must_prevent_dispatch'); },
            close: async () => { closed++; }
          }),
          prepareWorker: async () => {
            builds++; return { sha256: hash('changed worker'), manifests: { qasper: plan.manifest.toolManifest } };
          }
        });
        assert.equal(result.status, 'incomplete');
        assert.match(result.fatal.reason, drift === 'model' ? /development_actual_model_changed/ : /development_final_manifest_changed/);
        assert.equal(closed, 1); assert.equal(builds, drift === 'model' ? 0 : 1); assert.equal(dispatched, 0);
        assert.equal(existsSync(join(result.directory, 'run-plan.json')), false);
        assert.equal(readEvents(join(result.directory, 'events.jsonl')).some(event => event.type === 'model_request'), false);
      }
      assert.equal(requests.length, 0);
    });

    const result = await runDevelopment({ ...pinned, outputRoot: join(root, 'run') });
    assert.equal(result.exitCode, 0, result.error);
    assert.equal(result.runtimeVerification, 'verified-original-location');
    assert.equal(result.sourceQualification, 'verified-official-qasper-adaptation');
    assert.equal(result.releaseEligible, false); assert.equal(result.scored, 1);
    assert.equal(requests.length, 2); assert.equal(result.resources.requests.total, 2);
    assert.equal(result.resources.costUsd.total, 0);
    assert.deepEqual(result.metrics, { answerF1: 1, evidenceF1: 1, citationValidity: 1 });
    const failureAnalysis = readJson(join(result.artifacts, 'failures.json'));
    assert.equal(failureAnalysis.kind, 'evaluation-failure-analysis');
    assert.equal(failureAnalysis.run.sealHash, result.evidence.sealHash);
    assert.equal(failureAnalysis.counts.trials, 1); assert.equal(failureAnalysis.counts.failedTrials, 0);
    assert.equal(result.failureAnalysis.analysisHash, failureAnalysis.analysisHash);
    assert.ok(readFileSync(join(result.artifacts, 'failures.md'), 'utf8').startsWith('# Roc failure analysis\n'));
    assert.ok(requests.every(body => body.model === model.model && body.temperature === 0.3 && body.max_tokens === 128));
    assert.ok(requests.every(body => hash(body.tools.map(tool => tool.function.name).sort()) === hash(['ls', 'read_file'])));
    assert.ok(requests[1].messages.some(message => message.role === 'tool'
      && JSON.stringify(message.content).includes(task.visible.title)));
    assert.deepEqual(fileInventory(rocRoot), configurationBefore);
    assert.deepEqual(fileInventory(officialQasper.root), datasetBefore);
    const original = result.evidence.originalDirectory, archived = join(result.artifacts, 'run');
    const inspected = inspectDevelopmentRun(plan, original), copied = inspectRun(archived);
    assert.equal(copied.sealHash, inspected.run.sealHash);
    assert.deepEqual(fileInventory(original), fileInventory(archived));
    const trial = inspected.run.trials[0], trialId = trial.trialId, trialRoot = join(original, trialId);
    assert.equal(trial.runtimeVerification.status, 'verified');
    assert.equal(trial.diagnostics.evidenceReadCoverage, 1);
    const originalInventory = fileInventory(original);

    await t.test('a re-sealed summary cannot replace the native derived metrics', () => {
      mutateOriginal(original, () => {
        const summary = readJson(join(original, 'summary.json')); summary.metrics.answerF1 = 0;
        replaceJson(join(original, 'summary.json'), summary);
      }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_summary_not_derived_from_trials/));
    });
    await t.test('rebound grade hashes and summaries cannot forge the independent QASPER score', () => {
      mutateOriginal(original, () => {
        const grade = readJson(join(trialRoot, 'grade.json')); grade.metrics.answerF1 = 0; grade.success = false;
        replaceJson(join(trialRoot, 'grade.json'), grade); rebindTrialAndSummary(original, trialId);
      }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_grade_not_derived_from_runtime/));
    });
    await t.test('rebound grades cannot move measured latency beyond the original grading clock', () => {
      mutateOriginal(original, () => {
        const grade = readJson(join(trialRoot, 'grade.json')); grade.latencyMs += 1000000;
        replaceJson(join(trialRoot, 'grade.json'), grade); rebindTrialAndSummary(original, trialId);
      }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_latency_clock_changed/));
    });
    await t.test('a self-consistent latency cannot move admission before the original journal window', () => {
      mutateOriginal(original, () => {
        const events = readEvents(join(original, 'events.jsonl')), grade = readJson(join(trialRoot, 'grade.json'));
        const admission = events.find(event => event.trialId === trialId && event.type === 'trial_state' && event.to === 'admitted');
        grade.latencyMs += admission.startedAtMs; admission.startedAtMs = 0;
        writeFileSync(join(original, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
        replaceJson(join(trialRoot, 'grade.json'), grade); rebindTrialAndSummary(original, trialId);
      }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_latency_clock_changed/));
    });
    for (const field of ['requests', 'knownInputTokens', 'costUsd']) {
      await t.test(`recomputed run summaries cannot replace the original ${field} accounting`, () => {
        mutateOriginal(original, () => {
          const summary = readJson(join(original, 'summary.json'));
          summary.usage[field] += 1;
          replaceJson(join(original, 'summary.json'), summarize(inspected.run.manifest,
            inspected.run.trials, summary.fatal, summary.usage));
        }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /budget_report_usage_changed/));
      });
      await t.test(`rebound trial grades cannot replace the original ${field} accounting`, () => {
        mutateOriginal(original, () => {
          const grade = readJson(join(trialRoot, 'grade.json'));
          grade.usage[field] += 1;
          replaceJson(join(trialRoot, 'grade.json'), grade); rebindTrialAndSummary(original, trialId);
        }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /budget_report_usage_changed/));
      });
    }
    await t.test('run usage cannot extend duration beyond the unique original run_finished event', () => {
      mutateOriginal(original, () => {
        const summary = readJson(join(original, 'summary.json'));
        summary.usage.capturedAtMs += 1000000; summary.usage.elapsedMs += 1000000;
        replaceJson(join(original, 'summary.json'), summarize(inspected.run.manifest,
          inspected.run.trials, summary.fatal, summary.usage));
      }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /budget_report_clock_changed/));
    });
    const firstRequestId = readJson(join(original, 'budget-state.json')).reservations[0].requestId;
    await t.test('consistently rebuilt accounting cannot move a genuine request outside the execution plan', () => {
      mutateOriginal(original, () => rebuildAccounting(original, event => {
        if (event.requestId === firstRequestId && event.type.startsWith('budget_')) event.trialId = 'unknown-trial';
      }), () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_trial_changed/));
    });
    await t.test('consistently rebuilt accounting cannot replace a native request ID', () => {
      mutateOriginal(original, () => rebuildAccounting(original, event => {
        if (event.requestId === firstRequestId) event.requestId = `rebound-${firstRequestId}`;
      }), () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_request_set_changed/));
    });
    await t.test('consistently rebuilt accounting cannot swap measured token counts while preserving their total', () => {
      mutateOriginal(original, () => rebuildAccounting(original, event => {
        if (event.requestId === firstRequestId && event.type === 'budget_settled') {
          event.measured.inputTokens++; event.measured.outputTokens--;
        }
      }), () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_reservation_not_derived_from_native/));
    });
    await t.test('consistently rebuilt accounting cannot lower the native request admission estimate', () => {
      mutateOriginal(original, () => rebuildAccounting(original, event => {
        if (event.requestId === firstRequestId && event.type === 'budget_reserved') event.reserved.inputTokens--;
      }), () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_reservation_not_derived_from_native/));
    });
    await t.test('consistently rebuilt accounting cannot collapse mutation clocks before the raw request journal', () => {
      const startedAtMs = readJson(join(original, 'budget-state.json')).startedAtMs;
      mutateOriginal(original, () => rebuildAccounting(original, event => {
        if (['budget_reserved', 'budget_dispatched', 'budget_settled', 'budget_unknown'].includes(event.type)) {
          event.atMs = startedAtMs;
        }
      }), () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_clock_window_changed/));
    });
    for (const [stage, target, after] of [
      ['dispatched', 'provider_completed', true], ['completed', 'model_request', false]
    ]) {
      await t.test(`re-sequenced host markers cannot move native requests outside the ${stage} lifecycle boundary`, () => {
        mutateOriginal(original, () => {
          const events = readEvents(join(original, 'events.jsonl'));
          const markerIndex = events.findIndex(event => event.type === 'trial_state' && event.trialId === trialId && event.to === stage);
          const [marker] = events.splice(markerIndex, 1);
          const targetIndex = events.findIndex(event => event.type === target && event.requestId === firstRequestId);
          assert.ok(markerIndex >= 0 && targetIndex >= 0);
          events.splice(targetIndex + Number(after), 0, marker);
          events.forEach((event, index) => { event.sequence = index + 1; });
          writeFileSync(join(original, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
          rebuildAccounting(original, () => {});
        }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_request_order_changed/));
      });
    }
    await t.test('a rebound provider completion cannot replace the raw native response usage', () => {
      mutateOriginal(original, () => {
        const events = readEvents(join(original, 'events.jsonl'));
        events.find(event => event.type === 'provider_completed').usage.prompt_tokens++;
        writeFileSync(join(original, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
      }, () => assert.throws(() => inspectDevelopmentRun(plan, original), /development_accounting_provider_observation_changed/));
    });
    assert.deepEqual(fileInventory(original), originalInventory);
    inspectDevelopmentRun(plan, original);
    assert.equal(requests.length, 2);
    writeJson(join(root, 'engineering-evidence.json'), { schemaVersion: 1, kind: 'controlled-development-runtime-regression',
      evidence: 'engineering-only-controlled-http', scientificBaselineReady: false, releaseEligible: false,
      inferenceRequestsToRealModels: 0, controlledRequests: requests.length, selectedTasks: 1,
      source: plan.manifest.source, plan: created.plan, planSha256: created.sha256, result,
      counterexamples: ['model-drift', 'worker-drift', 'summary', 'native-score', 'latency', 'admission-clock',
        'run-accounting', 'trial-accounting', 'run-duration', 'rebuilt-accounting-trial', 'rebuilt-accounting-request-id',
        'rebuilt-accounting-measured-tokens', 'rebuilt-accounting-admission', 'rebuilt-accounting-clock',
        'request-dispatched-boundary', 'request-completed-boundary', 'provider-native-usage'] });
  } finally {
    await host?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
