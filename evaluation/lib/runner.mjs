import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { ROOT, EVAL_ROOT, RUNS, directory, fail, hash, journal, readJson, sha256, snapshotNativeEvidence, sourceIdentity, writeJson } from './common.mjs';
import { loadDataset } from './data.mjs';
import { prepareApplication, executeApplication, recoverApplication } from './application.mjs';
import { applicationContract, applicationContractForInput } from './application-verifier.mjs';
import { qasperInput, gradeQasper } from './qasper.mjs';
import { withQasperResponseContract } from './response-contract.mjs';
import { scienceInput, sciencePreflight, stageScience, executeScience, gradeScience } from './science.mjs';
import { createProvider, validateProviderOptions, budgetOptionsSchema } from './provider.mjs';
import { BudgetController } from './budget.mjs';
import { openRocModel } from './roc-model.mjs';
import { openRocRetrieval } from './roc-retrieval.mjs';
import { fixtureConfig, fixtureCompletion } from './fixture.mjs';
import { sealRun, summarize } from './report.mjs';
import { command } from './process.mjs';
import { claimExperiment, resumeExperiment, assertExperimentManifest, assertExperimentToolSchema, assertExperimentUnchanged,
  experimentTaskToolContract } from './experiment.mjs';
import { readComparisonProtocol } from './comparison.mjs';
import { runHarness } from './harness.mjs';
import { applicationArtifact, cancellation, executionPolicy, failure, inspectResumable, openExecution, readGrade,
  recordFailure, runStartedAt, storeGrade, validateVerifiedSeal, verifiedSeal, withinTrial } from './execution.mjs';
import { discardUndispatched, durableJson, scheduleTrials, TrialLifecycle } from './lifecycle.mjs';
import { datasetReview, openRagEnvironment, ragComponentCapability, ragContract, ragInput, ragRetrievalContract, retrievalConfigurationSchema } from '../adapters/rag/environment.mjs';
import { ragEngineeringCompletion } from '../adapters/rag/fixture.mjs';
import { budgetRetrievalTransport, executeRagComponent, recoverRagComponent, researchReference } from '../adapters/rag/run.mjs';
import { gradeRag, gradeRetrieval } from '../graders/rag.mjs';
import { capabilityReadiness, validateCapabilityDataset } from '../adapters/capability/data.mjs';
import { capabilityEngineeringCompletion } from '../adapters/capability/fixture.mjs';
import { capabilityContract, capabilityInput, capabilityTaskContentHash, capabilityExecutionPreflight,
  executeCapability, openCapabilityResearch, capabilityResearchContract, capabilityResearchReference } from '../adapters/capability/run.mjs';
import { gradeCapability } from '../graders/capability.mjs';
import { assertDevelopmentInputs, assertDevelopmentManifest, assertDevelopmentModel } from './development-plan.mjs';

export const profiles = { smoke: { limit: 1, repeats: 1, split: 'development' }, fast: { limit: 5, repeats: 1, split: 'development' },
  full: { limit: 50, repeats: 3, split: 'development' }, holdout: { limit: null, repeats: 3, split: 'holdout' },
  release: { limit: null, repeats: 3, split: 'holdout' } };
export function benchmarkProfile(suite, name) {
  if (name === 'holdout' && !isCapability(suite)) return undefined;
  const profile = profiles[name];
  return profile && { ...profile, ...(name === 'release' && isCapability(suite) ? { split: 'release' } : {}) };
}
export function selectTasks(tasks, profile, clusterById) {
  const eligible = tasks.filter(task => !task.unsupported && task.split === profile.split), clusters = new Map();
  for (const task of eligible.sort((a, b) => hash(a.id).localeCompare(hash(b.id)))) {
    const cluster = clusterById ? clusterById.get(task.id) : task.clusterId;
    if (typeof cluster !== 'string' || !cluster.trim()) fail('state', 'task_source_cluster_required');
    if (!clusters.has(cluster)) clusters.set(cluster, []);
    clusters.get(cluster).push(task);
  }
  const ordered = [];
  while ([...clusters.values()].some(group => group.length)) for (const group of clusters.values()) if (group.length) ordered.push(group.shift());
  return ordered.slice(0, profile.limit ?? ordered.length);
}
export function benchmarkDatasetSelection(options, dataset, profile, qualification) {
  const taskSelection = benchmarkTaskSelection(options.suite, dataset.tasks, qualification);
  const selectionById = new Map(taskSelection.map(task => [task.id, task]));
  const selected = selectTasks(dataset.tasks.filter(task => !options.task || task.id === options.task), profile,
    new Map(taskSelection.map(task => [task.id, task.clusterId])));
  const selectedIds = new Set(selected.map(task => task.id));
  return { selected, selection: selected.map(task => selectionById.get(task.id)),
    exclusions: dataset.tasks.filter(task => !selectedIds.has(task.id)).map(task => ({ id: task.id,
      reason: task.unsupported ?? (task.split !== profile.split ? 'other_split' : options.task ? 'task_filter' : 'profile_limit') })) };
}
const isRag = suite => ['rag-paper-qa', 'rag-retrieval'].includes(suite);
const isCapability = suite => ['roc-capability', 'roc-e2e-research', 'roc-security'].includes(suite);
const usesApplication = suite => ['qasper', 'scienceagentbench', 'rag-paper-qa'].includes(suite) || isCapability(suite);
export function benchmarkTaskSelection(suite, tasks, qualification) {
  let sourceById;
  if (isCapability(suite)) {
    if (qualification?.schemaVersion !== 2 || !Array.isArray(qualification.tasks)
      || new Set(qualification.tasks.map(task => task?.id)).size !== qualification.tasks.length) {
      fail('state', 'capability_source_clusters_required');
    }
    sourceById = new Map(qualification.tasks.map(task => [task.id, task]));
  }
  return tasks.map(task => {
    const source = sourceById?.get(task.id);
    if (sourceById && (!source || typeof source.sourceConnectedRoot !== 'string' || !source.sourceConnectedRoot.trim()
      || source.clusterId !== task.clusterId || source.contentHash !== capabilityTaskContentHash(task))) {
      fail('state', 'capability_task_source_cluster_mismatch');
    }
    return { id: task.id, clusterId: source ? source.sourceConnectedRoot : task.clusterId,
      ...(isRag(suite) ? { contentHash: hash({ visible: task.visible, expected: task.expected }) }
        : source ? { sourceClusterId: task.clusterId, family: task.family, contentHash: source.contentHash } : {}) };
  });
}
export function assertBenchmarkTaskSelection(manifest, tasks, qualification) {
  if (!isCapability(manifest.suite)) return;
  if (!Array.isArray(manifest.selection)
    || new Set(manifest.selection.map(task => task?.id)).size !== manifest.selection.length) {
    fail('state', 'capability_application_selection_required');
  }
  const byId = new Map(tasks.map(task => [task.id, task]));
  const selected = manifest.selection.map(entry => byId.get(entry.id));
  if (selected.some(task => !task)) fail('state', 'capability_application_task_missing');
  if (hash(manifest.selection) !== hash(benchmarkTaskSelection(manifest.suite, selected, qualification))) {
    fail('state', 'capability_frozen_task_selection_changed');
  }
}
export function benchmarkApplicationContracts(suite, tasks) {
  if (!isCapability(suite)) return undefined;
  if (new Set(tasks.map(task => task.id)).size !== tasks.length) fail('state', 'capability_application_task_ids_invalid');
  return tasks.map(task => {
    const contract = applicationContractForInput(capabilityInput(suite, task));
    return { taskId: task.id, contract, contractHash: hash(contract) };
  });
}
export function assertBenchmarkApplicationContracts(manifest, tasks) {
  if (!isCapability(manifest.suite)) return;
  if (!Array.isArray(manifest.selection)) fail('state', 'capability_application_selection_required');
  const byId = new Map(tasks.map(task => [task.id, task]));
  const selected = manifest.selection.map(entry => byId.get(entry.id));
  if (selected.some(task => !task)) fail('state', 'capability_application_task_missing');
  if (hash(manifest.taskApplicationContracts ?? null) !== hash(benchmarkApplicationContracts(manifest.suite, selected))) {
    fail('state', 'capability_frozen_application_contracts_changed');
  }
}
export function benchmarkResearchContracts(suite, tasks) {
  if (!isCapability(suite)) return undefined;
  return tasks.map(task => ({ taskId: task.id, contract: capabilityResearchContract(task) }));
}
export function assertBenchmarkResearchContracts(manifest, tasks) {
  if (!isCapability(manifest.suite)) return;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const selected = manifest.selection.map(entry => byId.get(entry.id));
  if (selected.some(task => !task) || hash(manifest.capabilityResearch ?? null)
    !== hash(benchmarkResearchContracts(manifest.suite, selected))) fail('state', 'capability_frozen_research_contracts_changed');
}
export function benchmarkTaskInput(suite, task, manifest) {
  if (!isCapability(suite)) return suite === 'qasper' ? withQasperResponseContract(qasperInput(task))
    : suite === 'scienceagentbench' ? scienceInput(task) : ragInput(task);
  const entries = manifest?.taskToolManifests?.filter(entry => entry.taskId === task.id);
  if (!entries || entries.length !== 1 || !Array.isArray(entries[0].manifest?.tools)) {
    fail('state', 'capability_frozen_task_tools_required');
  }
  const input = capabilityInput(suite, task, { toolNames: entries[0].manifest.tools.map(tool => tool.modelVisibleName) });
  const contracts = Array.isArray(manifest?.taskApplicationContracts)
    ? manifest.taskApplicationContracts.filter(entry => entry?.taskId === task.id) : null;
  const contract = applicationContractForInput(input);
  if (!contracts || contracts.length !== 1 || hash(contracts[0].contract ?? null) !== hash(contract)
    || contracts[0].contractHash !== hash(contract)) fail('state', 'capability_frozen_application_contract_required');
  return input;
}
export function developmentObservations(manifest, dataset) {
  const byId = new Map(dataset.tasks.map(task => [task.id, task]));
  return { manifest, datasetManifest: dataset.manifest, qasperQualification: dataset.qasperQualification,
    selection: manifest.selection.map(({ id, clusterId }) => {
      const task = byId.get(id);
      if (!task) fail('data', 'development_selected_task_missing');
      return { id, clusterId, taskHash: hash(task), inputHash: hash(benchmarkTaskInput(manifest.suite, task, manifest)) };
    }) };
}
export function scorerHash(suite) {
  const names = ['lib/report.mjs', 'lib/data.mjs', 'lib/comparison.mjs', 'lib/analysis.mjs'];
  if (usesApplication(suite)) names.push('lib/application-verifier.mjs', 'lib/application.mjs', 'lib/application-manifest.mjs');
  if (isCapability(suite)) names.push('adapters/capability/data.mjs', 'adapters/capability/sources.mjs',
    'adapters/capability/run.mjs', 'graders/capability.mjs', 'datasets/registry.json', 'datasets/sources.lock.json',
    'lib/science.mjs', 'lib/local-python.mjs', 'lib/process.mjs', 'adapters/rag/evidence.mjs',
    'adapters/rag/verification.mjs', 'graders/source-evidence.mjs', 'lib/capability-mcp-verifier.mjs',
    'runtime/capability-mcp.ts', 'runtime/benchmark-runtime.ts', 'lib/scientific-tool-verifier.mjs',
    'adapters/scientific-research.mjs', 'runtime/production-scientific-research.ts', 'runtime/research-tool-correlation.ts');
  else if (suite === 'qasper') names.push('lib/qasper.mjs', 'lib/response-contract.mjs', 'analysis/qasper.mjs');
  else if (suite === 'scienceagentbench') names.push('lib/science.mjs');
  else if (isRag(suite)) names.push('adapters/rag/data.mjs', 'adapters/rag/evidence.mjs', 'adapters/rag/verification.mjs',
    'graders/source-evidence.mjs', 'graders/rag.mjs', 'analysis/failures.mjs');
  else if (suite === 'roc-native') names.push('adapters/native/run.mjs', 'adapters/native/scenarios.mjs', 'adapters/native/inventory.mjs');
  return hash(names.map(name => [name, sha256(readFileSync(join(EVAL_ROOT, name)))]));
}
export function configuration(options, supplied) {
  if (options.fixture && options.providerOptions) fail('policy', 'fixture_and_provider_are_exclusive');
  const values = supplied ?? (options.fixture ? { requestTimeoutMs: 30000, taskTimeoutMs: 30000 }
    : options.suite === 'roc-native' ? { taskTimeoutMs: 600000 } : options.providerOptions ? readJson(options.providerOptions) : {});
  const config = { ...validateProviderOptions(values), temperature: 0, ...(options.fixture ? fixtureConfig : {}) };
  if (options.budgetOptions) config.budget = budgetOptionsSchema.parse({ ...config.budget, ...readJson(options.budgetOptions) });
  return config;
}
function declaration(options) {
  if (!options.experiment) return null;
  const { protocol } = readComparisonProtocol(options.experiment);
  if (protocol.spec.kind === 'ablation' && !['baseline', 'candidate'].includes(options.experimentArm)) fail('policy', 'experiment_arm_required');
  return protocol.spec.kind === 'ablation' ? protocol.spec.ablation : null;
}
function retrievalConfig(options, ablation) {
  const supplied = options.retrievalOptions ? readJson(options.retrievalOptions) : {}, declared = ablation?.retrievalConfig?.[options.experimentArm];
  const config = retrievalConfigurationSchema.parse(declared ?? supplied);
  if (declared && options.retrievalOptions && hash(config) !== hash(retrievalConfigurationSchema.parse(supplied))) fail('policy', 'ablation_retrieval_options_changed');
  if (options.fixture && (config.mode !== 'bm25' || config.rerank !== 'none')) fail('policy', 'fixture_requires_no_live_retrieval_models');
  return config;
}
function hostSelection(config, ablation) {
  const arms = ablation?.retrievalConfig ? Object.values(ablation.retrievalConfig).map(value => retrievalConfigurationSchema.parse(value)) : [config];
  const ids = [...new Set(arms.map(value => value.embeddingConfigId).filter(Boolean))];
  if (ids.length > 1) fail('policy', 'ablation_embedding_provider_must_be_frozen');
  return { mode: arms.some(value => value.mode === 'hybrid') ? 'hybrid' : 'bm25',
    rerank: arms.some(value => value.rerank === 'semantic') ? 'semantic' : 'none',
    embeddingConfigId: ids[0] ?? config.embeddingConfigId ?? null };
}
export function suiteContracts(manifest, suite, config, count) {
  manifest.scorerHash = scorerHash(suite.id); manifest.metrics = suite.metrics; manifest.adapter = suite.adapter;
  manifest.metricsHash = hash({ metrics: manifest.metrics, applicability: 'explicit-null-not-applicable-v1', scorerHash: manifest.scorerHash });
  manifest.taskSchemaHash = hash({ suite: suite.id, adapter: suite.adapter, taskSchemaVersion: suite.taskSchemaVersion ?? 1 });
  manifest.executionPolicy = executionPolicy(config, count); manifest.budget = config.budget;
  manifest.permissions = { schemaVersion: 1, worker: 'macos-deny-default-no-network', credentials: 'privileged-host-only',
    configuration: 'read-only', externalExecution: suite.id === 'scienceagentbench' ? 'verified-fixed-python-entrypoint' : 'none' };
  if (usesApplication(suite.id)) manifest.applicationContract = applicationContract;
  if (isCapability(suite.id)) manifest.capabilityContract = capabilityContract;
  if (isRag(suite.id)) manifest.ragContract = suite.id === 'rag-retrieval' ? ragRetrievalContract : ragContract;
}
export function initialBenchmarkManifest(options) {
  const profile = benchmarkProfile(options.suite, options.profile);
  return { schemaVersion: 1, trigger: options.trigger ?? 'manual', command: process.argv.slice(2), suite: options.suite,
    profile: options.profile, selection: [], exclusions: [], repeats: profile?.repeats ?? 1, split: profile?.split ?? null,
    metrics: [], datasetIdentity: null, provider: null, environment: { platform: process.platform, arch: process.arch, node: process.version },
    evidence: options.fixture || options.suite === 'roc-native' ? 'fixture' : options.suite === 'scienceagentbench' ? 'engineering-fixture'
      : options.suite === 'rag-retrieval' ? 'production-component' : 'live-model',
    source: null, scorerHash: null };
}
async function grade(suite, dataset, task, result, directory, signal) {
  const scored = isCapability(suite) ? gradeCapability(task, result, { directory }) : suite === 'qasper' ? gradeQasper(task, result.output, { directory })
    : suite === 'scienceagentbench' ? await gradeScience(dataset, task, result.workspace,
      directoryForGrading(directory), signal)
      : suite === 'rag-retrieval' ? gradeRetrieval(task, result.ragEvidence) : gradeRag(task, result.output, result.ragEvidence);
  return { ...scored, requests: result.requests, toolSchemaHash: result.toolSchemaHash ?? null,
    ...(result.toolMenuTraceHash ? { toolMenuTraceHash: result.toolMenuTraceHash } : {}),
    ...(result.runtimeVerification ? { runtimeVerification: result.runtimeVerification } : {}),
    ...(result.ragVerification ? { ragVerification: result.ragVerification } : {}) };
}
function directoryForGrading(trialDirectory) {
  const grading = join(trialDirectory, 'grading');
  mkdirSync(grading, { recursive: true, mode: 0o700 });
  return directory(grading, 'attempt');
}
function nativeResult(directory) {
  const result = readJson(join(directory, 'native-process.json')), report = readJson(join(directory, 'native-report.json'));
  if (result.exitCode !== 0 || !Array.isArray(report.results) || report.results.length !== 94
    || new Set(report.results.map(item => item.id ?? item.name)).size !== 94) fail('harness', 'native_report_invalid');
  const passed = report.results.filter(item => item.passed).length;
  return { status: report.passed && passed === 94 ? 'scored' : 'failed', success: report.passed && passed === 94,
    failureClass: report.passed && passed === 94 ? null : 'agent', reason: report.error ?? (passed === 94 ? null : 'native_contracts_failed'),
    metrics: { contractPassRate: passed / 94 }, cases: report.results.length, passed, requests: 0 };
}
async function executeNative({ root, directory, signal, lifecycle }) {
  const staging = join(EVAL_ROOT, '.runtime/native', basename(root));
  lifecycle('dispatched');
  const result = await command(process.execPath, ['evaluation/adapters/native/run.mjs', '--output-root', staging],
    { cwd: ROOT, signal, timeoutMs: 600000 });
  durableJson(join(directory, 'native-process.json'), result);
  const line = result.stdout.trim().split('\n').findLast(value => value.startsWith('{"passed":'));
  if (!line) fail('harness', 'native_report_missing');
  const output = JSON.parse(line), report = readJson(output.report);
  durableJson(join(directory, 'native-report.json'), report); lifecycle('completed');
  const links = snapshotNativeEvidence(dirname(output.report), join(directory, 'native-evidence'));
  durableJson(join(directory, 'native-links.json'), { representation: 'link definitions only; targets never dereferenced', links });
  const scored = nativeResult(directory);
  if (dirname(dirname(output.report)) !== staging) fail('state', 'native_staging_path_invalid');
  // Only this dispatch's staging tree is disposable after the complete snapshot.
  rmSync(staging, { recursive: true });
  return scored;
}
function prevalidateRecovery(resume, options) {
  const { root, manifest, events, plan } = resume;
  if (manifest.scorerHash !== scorerHash(manifest.suite)) fail('state', 'resume_scorer_changed');
  const dataset = manifest.suite === 'roc-native' ? null : loadDataset(options.dataset ?? manifest.dataset.path);
  if (dataset && (dataset.manifest.identity !== manifest.datasetIdentity || dataset.manifest.suite !== manifest.suite)) fail('state', 'resume_dataset_changed');
  if (manifest.suite === 'qasper' && (!manifest.qasperQualification
    || hash(manifest.qasperQualification) !== hash(dataset.qasperQualification))) fail('state', 'resume_qasper_qualification_changed');
  if (isCapability(manifest.suite)) {
    validateCapabilityDataset(dataset);
    if (hash(capabilityReadiness(dataset)) !== hash(manifest.capabilityReadiness)) fail('state', 'resume_capability_readiness_changed');
    if (hash(dataset.datasetQualification) !== hash(manifest.datasetQualification)) fail('state', 'resume_dataset_qualification_changed');
    assertBenchmarkTaskSelection(manifest, dataset.tasks, dataset.datasetQualification);
    assertBenchmarkApplicationContracts(manifest, dataset.tasks);
    assertBenchmarkResearchContracts(manifest, dataset.tasks);
  }
  const artifact = usesApplication(manifest.suite) ? applicationArtifact(root, manifest) : null;
  const capability = manifest.suite === 'rag-retrieval' ? readJson(join(root, 'component-capability.json')) : null;
  if (capability && (hash(capability.toolManifest) !== hash(manifest.toolManifest)
    || hash(capability.schemas) !== manifest.componentSchemaHash)) fail('state', 'resume_component_schema_changed');
  const lifecycle = new TrialLifecycle(plan, () => fail('state', 'resume_validation_is_readonly'), events);
  const tasks = new Map(dataset?.tasks.map(task => [task.id, task]) ?? []), recovered = new Map();
  for (const trial of plan.trials) {
    if (lifecycle.recovery(trial) === 'never-dispatched') continue;
    validateVerifiedSeal(root, lifecycle, trial);
    const saved = readGrade(root, { lifecycle }, trial), directory = join(root, trial.trialId), task = tasks.get(trial.taskId);
    const result = manifest.suite === 'roc-native' ? nativeResult(directory) : manifest.suite === 'rag-retrieval'
      ? recoverRagComponent({ dataset, task, directory, capability, retrievalProvider: manifest.retrievalProvider })
      : recoverApplication({ artifact, input: benchmarkTaskInput(manifest.suite, task, manifest), directory, config: manifest.provider,
        research: isRag(manifest.suite) ? researchReference(dataset, task, directory, manifest.retrievalProvider)
          : isCapability(manifest.suite) ? capabilityResearchReference(task, directory) : undefined });
    recovered.set(trial.trialId, { result, saved });
  }
  return { dataset, artifact, capability, recovered };
}

export async function runBenchmark(requested = {}, { openModel = openRocModel, prepareWorker = prepareApplication } = {}) {
  let options = { suite: 'roc-harness', profile: 'fast', ...requested };
  const developmentPlan = options.developmentPlan;
  if (developmentPlan) {
    if (options.suite !== 'qasper' || options.fixture || options.resume || options.task || options.experiment
      || options.experimentArm || options.providerOptions || options.budgetOptions || options.retrievalOptions) {
      fail('policy', 'development_run_options_must_use_frozen_plan');
    }
    const spec = developmentPlan.spec;
    if (options.profile !== spec.profile || options.dataset !== spec.dataset || options.rocRoot !== spec.rocRoot
      || options.providerId !== spec.model.providerId || options.modelId !== spec.model.model
      || options.appName !== spec.model.applicationName || options.concurrency !== spec.concurrency) {
      fail('policy', 'development_run_options_changed');
    }
  }
  const resume = options.resume ? inspectResumable(options.resume) : null;
  if (resume) {
    if (requested.suite !== undefined && requested.suite !== resume.manifest.suite
      || requested.profile !== undefined && requested.profile !== resume.manifest.profile
      || requested.concurrency !== undefined && Number(requested.concurrency) !== resume.plan.maxConcurrentTrials
      || options.fixture || options.providerOptions || options.budgetOptions || options.retrievalOptions || options.task) fail('policy', 'resume_options_must_use_frozen_manifest');
    options = { ...options, suite: resume.manifest.suite, profile: resume.manifest.profile };
  }
  if (options.suite === 'roc-harness') return runHarness({ ...options, resumeContext: resume });
  const recovery = resume ? prevalidateRecovery(resume, options) : null;
  const root = resume?.root ?? directory(resolve(options.outputRoot ?? RUNS), options.suite);
  const events = journal(join(root, 'events.jsonl'), { resume: Boolean(resume) });
  const startedAtMs = resume ? runStartedAt(resume.events) : Date.now(), cancel = cancellation(startedAtMs);
  const trials = new Map(); let fatal = null, artifact = recovery?.artifact, capability = recovery?.capability,
    modelHost, retrievalHost, execution, experiment, dataset = recovery?.dataset;
  const profile = benchmarkProfile(options.suite, options.profile);
  const manifest = resume?.manifest ?? initialBenchmarkManifest(options);
  if (!resume) events.append({ type: 'run_started', startedAtMs, suite: options.suite, profile: options.profile });
  try {
    if (!profile) fail('policy', 'unknown_profile');
    const registry = readJson(new URL('./registry.json', import.meta.url)), suite = registry.suites.find(item => item.id === options.suite);
    if (!suite || !['available', 'requires-verified-environment'].includes(suite.status)) fail('environment', 'suite_not_implemented');
    const config = resume ? manifest.provider ?? { taskTimeoutMs: manifest.executionPolicy.taskTimeoutMs, budget: manifest.executionPolicy.budget }
      : configuration(options, developmentPlan ? { ...developmentPlan.spec.providerOptions, budget: developmentPlan.spec.budget } : undefined);
    const ablation = declaration({ ...options, experiment: options.experiment ?? manifest.experiment?.path,
      experimentArm: options.experimentArm ?? manifest.experiment?.arm });
    if (!resume) {
      manifest.source = sourceIdentity(); suiteContracts(manifest, suite, config, options.concurrency ?? 2);
      manifest.environment.lockfileHash = manifest.source.lockfileHash;
      cancel.configure(manifest.executionPolicy);
      if (options.suite === 'roc-native') {
        if (options.providerOptions || options.dataset || options.task || options.retrievalOptions || options.fixture) fail('policy', 'native_does_not_use_model_or_dataset');
        manifest.selection = [{ id: 'native-contracts', clusterId: 'native-contracts' }]; manifest.repeats = 1; manifest.split = 'fixture';
        manifest.datasetIdentity = sha256(readFileSync(join(EVAL_ROOT, 'adapters/native/scenarios.mjs')));
      } else {
        if (!options.dataset) fail('data', 'explicit_dataset_path_required');
        dataset = loadDataset(options.dataset);
        if (dataset.manifest.suite !== options.suite) fail('data', 'dataset_suite_mismatch');
        if (options.fixture && options.suite === 'scienceagentbench') fail('policy', 'science_fixture_transport_unavailable');
        if (options.fixture && ['holdout', 'release'].includes(profile.split)) fail('policy', 'fixture_cannot_enter_holdout_or_release');
        let selectionProfile = profile;
        if (isCapability(options.suite)) {
          validateCapabilityDataset(dataset);
          manifest.capabilityReadiness = capabilityReadiness(dataset);
          manifest.datasetQualification = dataset.datasetQualification;
          if (!options.fixture && manifest.capabilityReadiness.status !== 'verified') manifest.evidence = 'engineering-fixture';
          if (profile.split === 'holdout' && !manifest.capabilityReadiness.holdoutDatasetReady) fail('data', 'capability_holdout_not_ready');
          if (profile.split === 'release' && !manifest.capabilityReadiness.releaseDatasetReady) fail('data', 'capability_release_not_ready');
          if (!['holdout', 'release'].includes(profile.split) && dataset.tasks.every(task => task.split === 'fixture')) {
            selectionProfile = { ...profile, split: 'fixture' }; manifest.split = 'fixture';
          }
        }
        const selection = benchmarkDatasetSelection(options, dataset, selectionProfile, manifest.datasetQualification);
        const { selected } = selection;
        manifest.selection = selection.selection; manifest.exclusions = selection.exclusions;
        manifest.datasetIdentity = dataset.manifest.identity; manifest.datasetProvenance = dataset.manifest.provenance;
        manifest.dataset = { path: dataset.root, identity: dataset.manifest.identity };
        if (isCapability(options.suite)) {
          manifest.permissions.externalExecution = selected.some(task => task.environment.tools.includes('execute'))
            ? 'verified-fixed-python-entrypoint' : 'none';
          manifest.taskApplicationContracts = benchmarkApplicationContracts(options.suite, selected);
          manifest.capabilityResearch = benchmarkResearchContracts(options.suite, selected);
        }
        if (options.suite === 'qasper') {
          manifest.qasperQualification = dataset.qasperQualification;
          if (!options.fixture && dataset.qasperQualification.status !== 'verified') manifest.evidence = 'engineering-fixture';
        }
        if (!selected.length) fail('data', 'no_supported_tasks_in_split');
        if (isRag(options.suite)) {
          manifest.datasetReview = datasetReview(selected, dataset.manifest.provenance);
          manifest.retrievalConfig = retrievalConfig(options, ablation);
        } else if (options.retrievalOptions) fail('policy', 'retrieval_options_require_rag_suite');
      }
      if (developmentPlan) {
        manifest.provider = config;
        assertDevelopmentInputs(developmentPlan, developmentObservations(manifest, dataset));
      }
      if (options.experiment) {
        experiment = claimExperiment(options.experiment, root, manifest, { arm: options.experimentArm });
        manifest.experiment = experiment.binding; events.append({ type: 'experiment_claimed', ...experiment.binding });
      }
      if (dataset) writeJson(join(root, 'dataset-manifest.json'), dataset.manifest);
      if (usesApplication(options.suite)) {
        if (options.fixture) Object.assign(config, fixtureConfig);
        else {
          modelHost = await openModel(options);
          if (developmentPlan) assertDevelopmentModel(developmentPlan, modelHost.identity);
          Object.assign(config, modelHost.identity);
        }
        manifest.provider = config;
        if (options.suite === 'scienceagentbench') manifest.environment.science = await sciencePreflight(dataset,
          dataset.tasks.filter(task => manifest.selection.some(selected => selected.id === task.id)), root, cancel.signal);
        const selectedTasks = dataset.tasks.filter(task => manifest.selection.some(selected => selected.id === task.id));
        if (isCapability(options.suite)) {
          manifest.environment.capabilityExecution = capabilityExecutionPreflight(selectedTasks);
        }
        artifact = await prepareWorker(root, { kind: options.suite,
          ...(isCapability(options.suite) ? { taskTools: selectedTasks.map(task => {
            const contract = experiment ? experimentTaskToolContract(experiment, task.id) : null;
            const input = capabilityInput(options.suite, task, contract ? { toolNames: contract.toolNames } : undefined);
            return { taskId: task.id, toolNames: input.toolNames, runMode: input.runMode,
              ...(input.mcp ? { mcp: input.mcp } : {}) };
          }) } : {}),
          toolNames: ablation?.capabilities?.[options.experimentArm]?.toolManifest.tools.map(tool => tool.modelVisibleName) });
        manifest.workerHash = artifact.sha256; manifest.toolManifest = artifact.manifests[options.suite];
        if (artifact.taskManifests) manifest.taskToolManifests = artifact.taskManifests.map(({ taskId, manifest }) => ({ taskId, manifest }));
      }
      if (isRag(options.suite)) {
        const selection = hostSelection(manifest.retrievalConfig, ablation);
        if (selection.mode === 'hybrid' || selection.rerank === 'semantic') retrievalHost = await openRocRetrieval({
          ...(options.rocRoot ? { rocRoot: options.rocRoot } : {}), ...(options.appName ? { appName: options.appName } : {}), ...selection, signal: cancel.signal });
        manifest.retrievalProvider = retrievalHost?.identity ?? { embedding: null, reranker: null };
      }
      if (options.suite === 'rag-retrieval') {
        capability = await ragComponentCapability();
        manifest.toolManifest = capability.toolManifest; manifest.componentSchemaHash = hash(capability.schemas);
        durableJson(join(root, 'component-capability.json'), capability);
      }
      manifest.environment.lockfileHash = manifest.source.lockfileHash;
      if (developmentPlan) assertDevelopmentManifest(developmentPlan, manifest);
      if (experiment) assertExperimentManifest(experiment, manifest);
      durableJson(join(root, 'manifest.json'), manifest);
    } else {
      cancel.configure(manifest.executionPolicy);
      if (manifest.experiment) experiment = resumeExperiment(manifest.experiment.path, root, manifest, { arm: manifest.experiment.arm });
    }
    execution = openExecution(root, manifest, events, resume?.events);
    const { lifecycle, plan, budget } = execution, tasks = new Map(dataset?.tasks.map(task => [task.id, task]) ?? []);
    let runToolSchemaHash = null;
    const taskSchemaHashes = new Map();
    const observeSchema = (schemaHash, taskId, menuTraceHash) => {
      // Pre-registered comparisons must show the fixed schema; a verified but
      // dynamic menu trace remains diagnostic and does not fulfill that pin.
      if (experiment && (schemaHash || menuTraceHash)) {
        assertExperimentToolSchema(experiment, schemaHash ?? null, isCapability(options.suite) ? taskId : undefined);
      }
      if (!schemaHash) return;
      if (isCapability(options.suite)) {
        if (taskSchemaHashes.has(taskId) && taskSchemaHashes.get(taskId) !== schemaHash) fail('harness', 'task_tool_schema_changed_during_run');
        taskSchemaHashes.set(taskId, schemaHash);
      } else {
        if (runToolSchemaHash && runToolSchemaHash !== schemaHash) fail('harness', 'tool_schema_changed_during_run');
        runToolSchemaHash = schemaHash;
      }
    };
    const recordFor = trial => event => {
      if (event.type === 'model_request') observeSchema(event.toolSchemaHash, trial.taskId);
      lifecycle.record(trial, event);
    };
    if (resume) for (const trial of plan.trials) {
      const recovered = recovery.recovered.get(trial.trialId);
      if (!recovered) continue;
      const { result, saved } = recovered, trialDir = join(root, trial.trialId), task = tasks.get(trial.taskId);
      observeSchema(saved?.toolSchemaHash ?? result.toolSchemaHash, trial.taskId, saved?.toolMenuTraceHash ?? result.toolMenuTraceHash);
      lifecycle.record(trial, { type: 'recovery_evidence_verified' });
      if (saved) trials.set(trial.trialId, saved);
      else {
        verifiedSeal(trialDir, lifecycle, trial);
        const scored = options.suite === 'roc-native' ? result : await grade(options.suite, dataset, task, result, trialDir, cancel.signal);
        const admission = lifecycle.events(trial.trialId).find(event => event.to === 'admitted');
        trials.set(trial.trialId, storeGrade(root, execution, trial, scored, admission.startedAtMs));
      }
    }
    const pending = plan.trials.filter(trial => !trials.has(trial.trialId));
    if (pending.length && resume && usesApplication(options.suite) && manifest.evidence !== 'fixture') {
      modelHost = await openModel(options);
      if (Object.entries(modelHost.identity).some(([key, value]) => hash(value) !== hash(config[key]))) fail('state', 'resume_model_configuration_changed');
    }
    if (pending.length && resume && isRag(options.suite)) {
      const selection = hostSelection(manifest.retrievalConfig, ablation);
      if (selection.mode === 'hybrid' || selection.rerank === 'semantic') retrievalHost = await openRocRetrieval({
        ...(options.rocRoot ? { rocRoot: options.rocRoot } : {}), ...(options.appName ? { appName: options.appName } : {}), ...selection, signal: cancel.signal });
      if (hash(retrievalHost?.identity ?? { embedding: null, reranker: null }) !== hash(manifest.retrievalProvider)) fail('state', 'resume_retrieval_configuration_changed');
    }
    const complete = usesApplication(options.suite) && pending.length
      ? createProvider(config, event => execution.append(event), { budget,
        complete: manifest.evidence === 'fixture' ? isCapability(options.suite) ? capabilityEngineeringCompletion
          : options.suite === 'qasper' ? fixtureCompletion : ragEngineeringCompletion : modelHost.complete }) : null;
    await scheduleTrials(pending, { maxConcurrentTrials: plan.maxConcurrentTrials, signal: cancel.signal, execute: async trial => {
      const trialDir = join(root, trial.trialId), task = tasks.get(trial.taskId), record = recordFor(trial);
      if (resume) discardUndispatched(root, trial, lifecycle);
      mkdirSync(trialDir, { mode: 0o700 });
      let started = Date.now(), result, scored;
      try {
        await withinTrial(execution, trial, cancel.signal, async (signal, startedAt) => {
          started = startedAt; record({ type: 'trial_started' });
          const transition = (to, detail) => { if (lifecycle.state(trial.trialId) !== to) lifecycle.transition(trial, to, detail); };
          if (options.suite === 'roc-native') {
            scored = await executeNative({ root, directory: trialDir, signal, lifecycle: transition });
            verifiedSeal(trialDir, lifecycle, trial);
          } else if (options.suite === 'rag-retrieval') {
            result = await executeRagComponent({ dataset, task, directory: trialDir, config: manifest.retrievalConfig, capability,
              transport: budgetRetrievalTransport(retrievalHost, execution, trial), signal, record, lifecycle: transition });
            observeSchema(result.toolSchemaHash, trial.taskId);
            verifiedSeal(trialDir, lifecycle, trial);
            scored = await grade(options.suite, dataset, task, result, trialDir, signal);
          } else {
            let research;
            if (isRag(options.suite)) {
              transition('dispatched');
              research = await openRagEnvironment({ dataset, task, directory: trialDir, config: manifest.retrievalConfig,
                transport: budgetRetrievalTransport(retrievalHost, execution, trial), signal, record });
            } else if (isCapability(options.suite) && task.environment.research) {
              transition('dispatched');
              research = await openCapabilityResearch({ dataset, task, directory: trialDir, signal, record });
            }
            try {
              result = await executeApplication({ artifact, input: benchmarkTaskInput(options.suite, task, manifest), directory: trialDir, config, signal, record,
                correlation: { trialId: trial.trialId, traceId: trial.traceId }, lifecycle: transition, research,
                protectedPaths: [join(root, 'manifest.json'), join(root, 'run-plan.json'), join(root, 'budget-state.json'),
                  ...(dataset ? [join(dataset.root, 'tasks.json')] : []),
                  ...(research ? [research.databasePath, ...(research.protectedPaths ?? [])] : [])],
                complete: (body, requestSignal, binding) => complete.complete(body, requestSignal, {
                  trialId: trial.trialId, requestId: binding.requestId,
                  ...(binding.purpose === undefined ? {} : { purpose: binding.purpose === 'summary' ? 'summary' : 'task' }),
                  ...(binding.modelCallId === undefined ? {} : { modelCallId: binding.modelCallId }) }),
                stage: options.suite === 'scienceagentbench' ? workspace => stageScience(dataset, task, workspace) : undefined,
                execute: options.suite === 'scienceagentbench' ? (workspace, executionSignal, limits) => executeScience(task, workspace, executionSignal, limits)
                  : isCapability(options.suite) && task.environment.execution ? (workspace, executionSignal, limits) => executeCapability(task, workspace, executionSignal, limits) : undefined });
            } finally { await research?.close(); }
            observeSchema(result.toolSchemaHash, trial.taskId, result.toolMenuTraceHash);
            scored = await grade(options.suite, dataset, task, result, trialDir, signal);
          }
        });
      } catch (error) {
        const invalid = recordFailure(root, execution, trial, error, cancel.signal, started);
        trials.set(trial.trialId, invalid); throw error;
      }
      trials.set(trial.trialId, storeGrade(root, execution, trial, scored, started));
    } });
    if (dataset) {
      const current = loadDataset(dataset.root);
      if (current.manifest.identity !== manifest.datasetIdentity) fail('data', 'dataset_changed_during_run');
      if (options.suite === 'qasper' && hash(current.qasperQualification) !== hash(manifest.qasperQualification)) {
        fail('data', 'qasper_qualification_changed_during_run');
      }
    }
    if (sourceIdentity().sourceHash !== manifest.source.sourceHash) fail('state', 'source_changed_during_run');
    if (experiment) assertExperimentUnchanged(experiment);
  } catch (error) {
    // A rejected resumer must not finalize another owner's run or rewrite its
    // journal. Admission failures leave the existing evidence for reconciliation.
    if (resume && !execution) { events.close(); throw error; }
    fatal = failure(error, cancel.signal); events.append({ type: 'run_failed', ...fatal });
  }
  finally {
    for (const host of [modelHost, retrievalHost]) if (host) {
      try { await host.close(); } catch { fatal = { failureClass: 'infrastructure', reason: 'privileged_host_cleanup_failed' }; }
    }
    cancel.close();
  }
  if (!existsSync(join(root, 'manifest.json'))) durableJson(join(root, 'manifest.json'), manifest);
  const ordered = execution ? execution.plan.trials.map(trial => trials.get(trial.trialId)).filter(Boolean) : [...trials.values()];
  durableJson(join(root, 'trials.json'), ordered);
  // Every generation/retrieval dispatch happens after openExecution returns.
  // Admission refusals therefore have known empty accounting, including setup time.
  const capturedAtMs = Date.now();
  const usage = execution?.budget.snapshot() ?? {
    ...new BudgetController(manifest.executionPolicy?.budget ?? {}, undefined, { now: () => capturedAtMs }).snapshot(),
    startedAtMs, elapsedMs: Math.max(0, capturedAtMs - startedAtMs)
  };
  const summary = summarize(manifest, ordered, fatal, usage);
  if (options.suite === 'roc-native') summary.assessment = summary.status === 'complete' && ordered.every(trial => trial.success) ? 'pass' : 'fail';
  if (isCapability(options.suite)) {
    summary.fullDatasetReady = manifest.capabilityReadiness?.fullDatasetReady ?? false;
    summary.holdoutDatasetReady = manifest.capabilityReadiness?.holdoutDatasetReady ?? false;
    summary.releaseDatasetReady = manifest.capabilityReadiness?.releaseDatasetReady ?? false;
    summary.scientificStatus = manifest.capabilityReadiness?.status ?? 'insufficient';
  }
  events.append({ type: 'run_finished', status: summary.status }); events.close(); sealRun(root, summary);
  return { directory: root, ...summary };
}
