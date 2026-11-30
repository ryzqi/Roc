import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync,
  rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { directory, EVAL_ROOT, fail, fileInventory, hash, readJson, sourceIdentity, writeJson } from './common.mjs';
import { loadDataset, hasQasperQualityProvenance } from './data.mjs';
import { prepareApplication, recoverApplication } from './application.mjs';
import { applicationArtifact, readGrade, validateVerifiedSeal } from './execution.mjs';
import { loadRunPlan, readEvents, TrialLifecycle } from './lifecycle.mjs';
import { assertBudgetUsage, inspectBudgetLedger } from './budget-ledger.mjs';
import { assertDevelopmentAccounting } from './development-accounting.mjs';
import { analyzeRunFailures, renderFailureAnalysis } from './failure-taxonomy.mjs';
import { openRocModel } from './roc-model.mjs';
import { gradeQasper } from './qasper.mjs';
import { hasApplicationRuntimeEvidence, inspectRun, summarize } from './report.mjs';
import { archiveEvidence, summaryCell } from './ci.mjs';
import { benchmarkDatasetSelection, benchmarkProfile, benchmarkTaskInput, configuration,
  developmentObservations, initialBenchmarkManifest, runBenchmark, suiteContracts } from './runner.mjs';
import { assertDevelopmentInputs, assertDevelopmentManifest, assertDevelopmentModel, assertDevelopmentStoragePath, createDevelopmentPlan,
  loadDevelopmentPlan, loadDevelopmentSpec, writeDevelopmentPlan } from './development-plan.mjs';

function exactOptions(options, keys) {
  if (!options || Object.keys(options).some(key => !keys.includes(key))) fail('policy', 'development_options_invalid');
}
export function developmentRunOptions(plan, outputRoot) {
  const { spec } = plan;
  return { suite: spec.suite, profile: spec.profile, dataset: spec.dataset, rocRoot: spec.rocRoot,
    providerId: spec.model.providerId, modelId: spec.model.model, appName: spec.model.applicationName,
    concurrency: spec.concurrency, developmentPlan: plan, outputRoot, trigger: 'trusted-development' };
}

// The same profile, selection, input, scoring and policy helpers feed the normal
// runner and this observation. No worker or configured model is opened here.
export function observeDevelopmentInputs(spec) {
  const options = developmentRunOptions({ spec }), profile = benchmarkProfile(spec.suite, spec.profile);
  const suite = readJson(new URL('./registry.json', import.meta.url)).suites.find(item => item.id === spec.suite);
  if (!suite || !profile) fail('policy', 'development_suite_or_profile_unavailable');
  const dataset = loadDataset(spec.dataset);
  if (dataset.manifest.suite !== 'qasper' || dataset.qasperQualification.status !== 'verified') {
    fail('data', 'development_official_qasper_required');
  }
  const config = configuration(options, { ...spec.providerOptions, budget: spec.budget });
  const manifest = initialBenchmarkManifest(options), selected = benchmarkDatasetSelection(options, dataset, profile);
  manifest.source = sourceIdentity(); suiteContracts(manifest, suite, config, spec.concurrency);
  manifest.selection = selected.selection; manifest.exclusions = selected.exclusions;
  manifest.datasetIdentity = dataset.manifest.identity; manifest.datasetProvenance = dataset.manifest.provenance;
  manifest.dataset = { path: dataset.root, identity: dataset.manifest.identity };
  manifest.qasperQualification = dataset.qasperQualification; manifest.provider = config;
  manifest.environment.lockfileHash = manifest.source.lockfileHash;
  return developmentObservations(manifest, dataset);
}
async function withWorker(spec, observations, modelIdentity, prepareWorker) {
  const parent = assertDevelopmentStoragePath(join(EVAL_ROOT, '.runtime/development-preflight'), observations.manifest.source);
  const root = realpathSync(directory(parent, 'worker'));
  try {
    const artifact = await prepareWorker(root, { kind: 'qasper' });
    const manifest = { ...observations.manifest, provider: { ...observations.manifest.provider, ...modelIdentity },
      workerHash: artifact.sha256, toolManifest: artifact.manifests.qasper };
    return { ...observations, manifest };
  } finally {
    // This function created the directory; the plan stores only its byte hash
    // and tool contract. These disposable build files are never run evidence.
    rmSync(root, { recursive: true, force: true });
  }
}

export async function createDevelopment({ specPath, outputRoot } = {},
  { observeInputs = observeDevelopmentInputs, prepareWorker = prepareApplication } = {}) {
  exactOptions(arguments[0] ?? {}, ['specPath', 'outputRoot']);
  const spec = loadDevelopmentSpec(specPath), initial = await observeInputs(spec);
  if (outputRoot !== undefined) assertDevelopmentStoragePath(resolve(outputRoot), initial.manifest.source);
  const observed = await withWorker(spec, initial, spec.model, prepareWorker);
  const plan = createDevelopmentPlan(spec, observed);
  assertDevelopmentInputs(plan, await observeInputs(spec));
  const saved = writeDevelopmentPlan(plan, { ...(outputRoot === undefined ? {} : { outputRoot: resolve(outputRoot) }) });
  return { status: 'complete', inferenceRequests: 0, modelConfigurationVerification: 'deferred-to-validate-and-run',
    ...saved, specHash: plan.specHash, selectedTasks: plan.selection.length,
    independentClusters: new Set(plan.selection.map(task => task.clusterId)).size,
    repeats: plan.manifest.repeats, trials: plan.trialOrder.length, budget: spec.budget, releaseEligible: false };
}

export async function validateDevelopment({ planPath, planSha256 } = {},
  { observeInputs = observeDevelopmentInputs, openModel = openRocModel, prepareWorker = prepareApplication } = {}) {
  exactOptions(arguments[0] ?? {}, ['planPath', 'planSha256']);
  const { plan, sha256: digest } = loadDevelopmentPlan(planPath, { expectedSha256: planSha256 });
  const initial = await observeInputs(plan.spec);
  assertDevelopmentInputs(plan, initial);
  let host;
  try {
    host = await openModel(developmentRunOptions(plan));
    assertDevelopmentModel(plan, host.identity);
    const observed = await withWorker(plan.spec, initial, host.identity, prepareWorker);
    assertDevelopmentManifest(plan, observed.manifest);
    assertDevelopmentInputs(plan, await observeInputs(plan.spec));
    return { status: 'ready', planHash: plan.planHash, sha256: digest, inferenceRequests: 0,
      modelConfigurationVerification: 'verified-current-configuration', workerHash: observed.manifest.workerHash,
      selectedTasks: plan.selection.length, trials: plan.trialOrder.length, releaseEligible: false };
  } finally { await host?.close(); }
}

function freshRoot(outputRoot, source) {
  if (outputRoot === undefined) {
    const parent = assertDevelopmentStoragePath(join(EVAL_ROOT, 'local/development'), source);
    return realpathSync(directory(parent, 'run'));
  }
  const requested = assertDevelopmentStoragePath(resolve(outputRoot), source);
  mkdirSync(dirname(requested), { recursive: true, mode: 0o700 });
  const root = join(realpathSync(dirname(requested)), basename(requested));
  mkdirSync(root, { mode: 0o700 });
  return root;
}
function singleRun(parent) {
  const stat = lstatSync(parent);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(parent) !== parent) fail('state', 'development_run_parent_invalid');
  // Selection comes from the owned directory, never from stdout or a returned
  // path supplied by a worker or model.
  const names = readdirSync(parent);
  if (names.length !== 1) fail('state', 'development_one_run_required');
  const path = join(parent, names[0]), entry = lstatSync(path);
  if (!entry.isDirectory() || entry.isSymbolicLink() || realpathSync(path) !== path) fail('state', 'development_run_not_directory');
  return path;
}

export function assertDevelopmentLatency(events, latencyMs, journalEvents = events) {
  const admitted = events.find(event => event.type === 'trial_state' && event.to === 'admitted');
  const verified = events.find(event => event.type === 'trial_state' && event.to === 'verified');
  const graded = events.find(event => event.type === 'trial_state' && event.to === 'graded');
  const started = admitted?.startedAtMs, captured = started + latencyMs;
  const admissionIndex = journalEvents.findIndex(event => event.type === 'trial_state' && event.to === 'admitted'
    && event.sequence === admitted?.sequence && event.trialId === admitted?.trialId);
  const admittedAt = Date.parse(admitted?.at);
  // Date.now() is sampled immediately before the synchronous journal append.
  // Its valid window is bounded by the preceding original journal entry and
  // this admission entry, never by a caller-supplied start or the full run.
  const previousAt = admissionIndex > 0 ? Date.parse(journalEvents[admissionIndex - 1].at) : admittedAt;
  const verifiedAt = Date.parse(verified?.at), gradedAt = Date.parse(graded?.at);
  if (!Number.isSafeInteger(started) || started < 0 || !Number.isSafeInteger(latencyMs) || latencyMs < 0
    || admissionIndex < 0 || hash(journalEvents[admissionIndex]) !== hash(admitted)
    || !Number.isSafeInteger(admittedAt) || !Number.isSafeInteger(previousAt)
    || previousAt < 0 || previousAt > admittedAt || started < previousAt || started > admittedAt
    || !Number.isSafeInteger(captured) || !Number.isSafeInteger(verifiedAt) || !Number.isSafeInteger(gradedAt)
    || captured < verifiedAt || captured > gradedAt) fail('state', 'development_latency_clock_changed');
}

// Original runtime identity includes the workspace's path and inode. Recheck
// those original bytes in place; an archive is a byte-preserving historical
// copy, and must not rewrite paths or claim to be a fresh runtime execution.
export function inspectDevelopmentRun(plan, path) {
  const run = inspectRun(path);
  const before = fileInventory(path);
  assertDevelopmentManifest(plan, run.manifest);
  if (!hasQasperQualityProvenance(run.manifest)) fail('data', 'development_qasper_provenance_unverified');
  const recomputed = summarize(run.manifest, run.trials, run.summary.fatal, run.summary.usage);
  if (hash(recomputed) !== hash(run.summary)) fail('state', 'development_summary_not_derived_from_trials');
  if (run.summary.status !== 'complete' || !hasApplicationRuntimeEvidence(run)) {
    fail('state', 'development_complete_runtime_evidence_required');
  }
  const dataset = loadDataset(plan.spec.dataset), tasks = new Map(dataset.tasks.map(task => [task.id, task]));
  assertDevelopmentInputs(plan, developmentObservations(run.manifest, dataset));
  const events = readEvents(join(path, 'events.jsonl')), execution = loadRunPlan(path, run.manifest, events);
  const lifecycle = new TrialLifecycle(execution, () => fail('state', 'development_inspection_readonly'), events);
  const ledger = inspectBudgetLedger(path, plan.spec.budget, events);
  assertBudgetUsage(plan.spec.budget, events, run.summary.usage);
  if (hash(execution.trials.map(({ taskId, clusterId, repeat }) => ({ taskId, clusterId, repeat }))) !== hash(plan.trialOrder)) {
    fail('state', 'development_trial_order_changed');
  }
  const artifact = applicationArtifact(path, run.manifest), nativeEvidence = [];
  for (const trial of execution.trials) {
    const task = tasks.get(trial.taskId), trialRoot = join(path, trial.trialId);
    if (!task || lifecycle.state(trial.trialId) !== 'graded') fail('state', 'development_trial_not_graded');
    validateVerifiedSeal(path, lifecycle, trial);
    const stored = readGrade(path, { lifecycle }, trial), reported = run.trials.find(item =>
      item.taskId === trial.taskId && item.repeat === trial.repeat);
    if (!stored || !reported || hash(stored) !== hash(reported)) fail('state', 'development_reported_grade_changed');
    const trialEvents = lifecycle.events(trial.trialId);
    assertDevelopmentLatency(trialEvents, stored.latencyMs, events);
    const graded = trialEvents.find(event => event.type === 'trial_state' && event.to === 'graded');
    assertBudgetUsage(plan.spec.budget, events, stored.usage, { trialId: trial.trialId, beforeSequence: graded.sequence });
    const result = recoverApplication({ artifact, input: benchmarkTaskInput('qasper', task, run.manifest),
      directory: trialRoot, config: run.manifest.provider });
    const records = name => readFileSync(join(trialRoot, name), 'utf8').trimEnd().split('\n').map(JSON.parse);
    nativeEvidence.push({ trialId: trial.trialId,
      requests: records('transcript.jsonl').filter(record => record.type === 'request'),
      responses: records('responses.jsonl') });
    const grade = { ...gradeQasper(task, result.output, { directory: trialRoot }), requests: result.requests,
      toolSchemaHash: result.toolSchemaHash ?? null, runtimeVerification: result.runtimeVerification };
    const { latencyMs, usage, traces, trialId, taskId, clusterId, repeat, traceId, ...scored } = stored;
    if (hash(scored) !== hash(grade)) fail('state', 'development_grade_not_derived_from_runtime');
  }
  assertDevelopmentAccounting({ config: run.manifest.provider, trials: execution.trials, events, ledger, nativeEvidence });
  if (hash(fileInventory(path)) !== hash(before)) fail('state', 'development_inspection_changed_evidence');
  // The sealed ledger replays every sequenced dispatch and settlement and
  // remains data. Inspection never opens execution or admits work.
  return { run, ledger, recomputed };
}

export function renderDevelopmentSummary(report) {
  const metrics = Object.entries(report.metrics ?? {}).map(([name, value]) =>
    `| ${summaryCell(name)} | ${summaryCell(value)} |`).join('\n');
  const resources = report.resources ?? {};
  const resourceRows = ['requests', 'inputTokens', 'outputTokens', 'totalTokens', 'costUsd'].map(name =>
    `| ${summaryCell(name)} | ${summaryCell(resources[name]?.total)} | ${summaryCell(resources[name]?.knownTotal)} | ${summaryCell(resources[name]?.unknown)} |`).join('\n');
  const failures = report.failureAnalysis
    ? `Failed trials: ${summaryCell(report.failureAnalysis.counts.failedTrials)}; classified: ${summaryCell(report.failureAnalysis.counts.classifiedTrials)}; need review: ${summaryCell(report.failureAnalysis.counts.needsReviewTrials)}. Full sealed-observation taxonomy: failures.json and failures.md.\n\n` : '';
  return `# Roc QASPER development evaluation\n\nExecution: ${summaryCell(report.status)}. Plan SHA256: ${summaryCell(report.planSha256)}.\n\nFrozen trials: ${summaryCell(report.expected)}; independently verified: ${summaryCell(report.scored)}. Original official data: ${summaryCell(report.sourceQualification)}. Runtime evidence: ${summaryCell(report.runtimeVerification)}.\n\n| Metric | Observed value |\n| --- | --- |\n${metrics}\n\n| Resource | Complete total | Known subtotal | Unknown trials |\n| --- | --- | --- | --- |\n${resourceRows}\n\nP95 task latency: ${summaryCell(report.latencyMs?.p95)} ms. Quality conclusion: ${summaryCell(report.qualityConclusion)}.\n\n${failures}${report.error ? `Execution error: ${summaryCell(report.error)}.\n\n` : ''}These are Roc-adapted development observations. Missing usage stays unknown. A fixed matched comparison and independent holdout/release acceptance are still required; release eligibility is false.\n`;
}
function appendSummary(path, report) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) fail('state', 'development_summary_not_regular');
    writeFileSync(fd, renderDevelopmentSummary(report), 'utf8');
  } finally { closeSync(fd); }
}

export async function runDevelopment({ planPath, planSha256, outputRoot, summaryFile } = {},
  { observeInputs = observeDevelopmentInputs, executeBenchmark = runBenchmark,
    inspectEvidence = inspectDevelopmentRun, inspectArchive = inspectRun } = {}) {
  exactOptions(arguments[0] ?? {}, ['planPath', 'planSha256', 'outputRoot', 'summaryFile']);
  // A hash pin is mandatory for inference. It identifies the externally
  // approved bytes; it does not itself grant approval or authenticate a signer.
  const { plan, sha256: digest } = loadDevelopmentPlan(planPath, { expectedSha256: planSha256, requireSha256: true });
  assertDevelopmentInputs(plan, await observeInputs(plan.spec));
  const root = freshRoot(outputRoot, plan.manifest.source), artifacts = join(root, 'artifacts'), scratch = join(root, 'scratch');
  mkdirSync(artifacts, { mode: 0o700 }); mkdirSync(scratch, { mode: 0o700 });
  const report = { schemaVersion: 1, kind: 'roc-development-evaluation', scope: 'roc-adapted-qasper-development',
    startedAt: new Date().toISOString(), planSha256: digest, planHash: plan.planHash, specHash: plan.specHash,
    source: plan.manifest.source, model: plan.spec.model, profile: plan.spec.profile,
    expected: plan.trialOrder.length, scored: 0, status: 'incomplete', runtimeVerification: 'unverified',
    sourceQualification: 'unverified', metrics: null, resources: null, latencyMs: null,
    qualityConclusion: 'unassessed', releaseEligible: false, evidence: null, failureAnalysis: null };
  try {
    await executeBenchmark(developmentRunOptions(plan, scratch));
    const source = singleRun(scratch), inspected = inspectEvidence(plan, source);
    assertDevelopmentInputs(plan, await observeInputs(plan.spec));
    const archived = join(artifacts, 'run'), receipt = archiveEvidence(source, archived), copied = inspectArchive(archived);
    if (copied.sealHash !== inspected.run.sealHash || hash(copied.manifest) !== hash(inspected.run.manifest)
      || hash(copied.summary) !== hash(inspected.recomputed) || !hasApplicationRuntimeEvidence(copied)
      || !hasQasperQualityProvenance(copied.manifest)) fail('state', 'development_archive_evidence_changed');
    assertDevelopmentManifest(plan, copied.manifest);
    const failureAnalysis = analyzeRunFailures(archived);
    if (failureAnalysis.run.sealHash !== copied.sealHash || failureAnalysis.counts.trials !== copied.trials.length) {
      fail('state', 'development_failure_analysis_changed');
    }
    writeJson(join(artifacts, 'failures.json'), failureAnalysis);
    writeFileSync(join(artifacts, 'failures.md'), renderFailureAnalysis(failureAnalysis), { flag: 'wx', mode: 0o600 });
    const { summary } = inspected.run;
    Object.assign(report, { status: 'complete', scored: summary.scored, runtimeVerification: 'verified-original-location',
      sourceQualification: 'verified-official-qasper-adaptation', metrics: summary.metrics, resources: summary.resources,
      latencyMs: summary.latencyMs, qualityConclusion: summary.qualityConclusion,
      evidence: { directory: 'run', sealHash: copied.sealHash, ...receipt,
        originalDirectory: source, runtimeIdentityRequiresOriginalLocation: true },
      usage: summary.usage, diagnostics: summary.diagnostics,
      failureAnalysis: { path: 'failures.json', markdown: 'failures.md',
        analysisHash: failureAnalysis.analysisHash, counts: failureAnalysis.counts } });
  } catch (error) {
    report.error = /^[a-z0-9_:.-]{1,240}$/u.test(error.message) ? error.message : 'development_execution_or_verification_failed';
    report.failureClass = error.failureClass ?? 'infrastructure';
    // Unverified scratch evidence stays local. Uploads are confined to artifacts/.
    rmSync(join(artifacts, 'run'), { recursive: true, force: true });
    for (const name of ['failures.json', 'failures.md']) rmSync(join(artifacts, name), { force: true });
  }
  report.finishedAt = new Date().toISOString();
  if (summaryFile) {
    try { appendSummary(summaryFile, report); }
    catch { report.summaryError = 'development_summary_write_failed'; report.status = 'incomplete'; }
  }
  writeJson(join(artifacts, 'development.json'), report);
  writeFileSync(join(artifacts, 'report.md'), renderDevelopmentSummary(report), { flag: 'wx', mode: 0o600 });
  return { directory: root, artifacts, ...report, exitCode: report.status === 'complete' ? 0 : 2 };
}
