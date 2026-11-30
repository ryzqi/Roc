import { parseArgs } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { directory, readJson, writeJson, EVAL_ROOT } from './common.mjs';
import { prepareQasper, prepareScience } from './data.mjs';
import { prepareRag } from '../adapters/rag/data.mjs';
import { ragEngineeringCorpus } from '../adapters/rag/fixture.mjs';
import { prepareCapabilityDataset } from '../adapters/capability/data.mjs';
import { capabilityEngineeringDataset } from '../adapters/capability/fixture.mjs';
import { planEvaluationCleanup, applyEvaluationCleanup } from './cleanup.mjs';
import { checkSuite } from './checks.mjs';
import { openRocModel } from './roc-model.mjs';
import { preparePython } from './local-python.mjs';
import { runBenchmark } from './runner.mjs';
import { compareRuns, inspectRun, writeComparisonReport } from './report.mjs';
import { captureIncident, createExperiment, assessExperiment, recordExperimentDecision, inspectExperiment } from './experiment.mjs';

const help = `Roc evaluation (four tracks; deterministic PR CI, manual model runs)
  pnpm evaluate list
  pnpm evaluate audit [--sources-root PATH] [--output-root PATH]
  pnpm evaluation:ci [--output-root FRESH_DIRECTORY]
  pnpm evaluate doctor [--roc-root PATH] [--provider-id ID --model-id ID] [--app-name roc]
  pnpm evaluate environment NAME [--python python3] [--requirements hashed-requirements.txt]
  pnpm evaluate prepare qasper [--archive local.tgz]
  pnpm evaluate prepare rag-retrieval|rag-paper-qa --corpus reviewed-corpus.json
  pnpm evaluate prepare rag-retrieval|rag-paper-qa --fixture
  pnpm evaluate prepare roc-capability|roc-e2e-research|roc-security --corpus reviewed-input.json
  pnpm evaluate prepare roc-capability|roc-e2e-research|roc-security --fixture [--python-environment LOCK]
  pnpm evaluate prepare roc-e2e-research --fixture --scientific-snapshot FILE
  pnpm evaluate source-import roc-capability|roc-e2e-research|roc-security --spec source-imports.json
  pnpm evaluate prepare scienceagentbench --metadata verified.json --recipe recipe.json --bundle benchmark_verified.zip
  pnpm evaluate run [--suite roc-harness] [--profile smoke|fast|full] [--task CASE_ID]
  pnpm evaluate run --suite roc-native
  pnpm evaluate run --suite qasper|rag-retrieval|rag-paper-qa --dataset PATH --profile smoke|fast|full|release [--fixture]
  pnpm evaluate run --suite scienceagentbench --dataset PATH [--provider-options FILE]
  pnpm evaluate run --suite roc-capability|roc-e2e-research|roc-security --dataset PATH [--profile smoke|fast|full|holdout|release] [--fixture]
  pnpm evaluate run ... [--concurrency 2] [--budget-options FILE] [--retrieval-options FILE]
  pnpm evaluate run --resume UNSEALED_RUN
  pnpm evaluate check --suite frozen-retrieval --corpus frozen-corpus.json
  pnpm evaluate check --suite roc-s01 [--dataset manifest.json --dataset-sha256 HASH]
  pnpm evaluate check --suite roc-capability|roc-e2e-research|roc-security --dataset PATH
  pnpm evaluate inspect RUN
  pnpm evaluate failures RUN [--output-root PATH]
  pnpm evaluate history --spec FILE [--output-root PATH]
  pnpm evaluate development create --spec FILE [--output-root PATH]
  pnpm evaluate development validate --plan FILE [--plan-sha256 HASH]
  pnpm evaluate development run --plan FILE --plan-sha256 HASH [--output-root FRESH_DIRECTORY]
  pnpm evaluate component list
  pnpm evaluate component parser [--limit N] [--output-root PATH]
  pnpm evaluate component public-pdf-pipeline [--limit 1] [--scenario both|success|embedding-failure-recovery] [--timeout-ms 600000] [--output-root PATH]
  pnpm evaluate component retrieval|wiki --dataset PATH [--output-root PATH]
  pnpm evaluate component sciegqa-retrieval --pdf-root PATH --correspondence-root PATH [--output-root PATH]
  pnpm evaluate component context --run PATH [--output-root PATH]
  pnpm evaluate compare BASELINE_RUN CANDIDATE_RUN [--protocol EXPERIMENT_DIRECTORY]
  pnpm evaluate incident RUN --analysis analysis.json [--task TASK_ID --repeat 0]
  pnpm evaluate experiment create SEED_RUN --spec experiment.json
  pnpm evaluate run ... --experiment EXPERIMENT_DIRECTORY [--experiment-arm baseline|candidate]
  pnpm evaluate experiment assess|inspect EXPERIMENT_DIRECTORY
  pnpm evaluate experiment decide EXPERIMENT_DIRECTORY --review review.json
  pnpm evaluate clean [--include-datasets] [--include-legacy]
  pnpm evaluate clean --apply --plan PREVIEW_JSON
roc-harness is the default: controlled local model, real production runtime, no inference.
rag-retrieval uses production retrieval without a generation model; hybrid/rerank may call configured models.
QASPER and RAG E2E use Roc's configured default model. doctor checks configuration/keychain without inference.
Optional --roc-root, --provider-id/--model-id select an existing Roc configuration.
The model host uses package.json's productName/name for safe storage; --app-name explicitly overrides it.
Provider defaults: 120s/request, 300s/task, 4096 output tokens.
Trials default to 2 isolated workers (1-8); safe resume verifies existing evidence and never replays uncertain dispatch.
Exit: 0 complete/passing/inspect/eligible or review recorded; 2 incomplete/incompatible/insufficient/blocked; 3 failure/regression/rejected.
Ordinary compare: 0 non-inferior/superior, 3 regression/inconclusive; with --protocol: 0 eligible, 2 blocked, 3 rejected.
Experiment adoption is a local development review record, not deployment or holdout approval.
Development plans freeze official QASPER development IDs, native model identity and all budgets.
create and validate make zero inference requests; run requires the exact externally approved plan SHA256.
Development run accepts no model, task, profile, budget or experiment overrides and never resumes a prior run.
--output-root PATH places new run/compare/incident/experiment records under a chosen parent.
Fixture completion and offline checks establish engineering behavior; model quality requires independently reviewed data and matched runs.
New suite holdout and release profiles select separate source-isolated splits and require independently verified family/cluster quotas.
Source imports retain pinned originals and explicit mappings in controller-only storage; local hashes do not authenticate upstream origin.
Cleanup previews exact targets and hashes. Applying a saved preview rejects changed/active targets and retains original QASPER archives.
pnpm harness:bench remains an alias of this CLI.`;
try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    suite: { type: 'string' }, profile: { type: 'string' },
    dataset: { type: 'string' }, 'provider-options': { type: 'string' }, 'roc-root': { type: 'string' }, 'provider-id': { type: 'string' }, 'model-id': { type: 'string' }, 'app-name': { type: 'string' },
    python: { type: 'string' }, requirements: { type: 'string' }, fixture: { type: 'boolean', default: false },
    'python-environment': { type: 'string' }, 'scientific-snapshot': { type: 'string' },
    archive: { type: 'string' }, metadata: { type: 'string' }, recipe: { type: 'string' }, bundle: { type: 'string' }, help: { type: 'boolean' },
    experiment: { type: 'string' }, spec: { type: 'string' }, analysis: { type: 'string' }, review: { type: 'string' }, task: { type: 'string' }, repeat: { type: 'string' },
    'output-root': { type: 'string' }, 'sources-root': { type: 'string' },
    limit: { type: 'string' }, scenario: { type: 'string' }, 'timeout-ms': { type: 'string' }, run: { type: 'string' },
    'pdf-root': { type: 'string' }, 'correspondence-root': { type: 'string' },
    corpus: { type: 'string' }, 'dataset-sha256': { type: 'string' },
    concurrency: { type: 'string' }, resume: { type: 'string' }, 'budget-options': { type: 'string' },
    'retrieval-options': { type: 'string' }, 'experiment-arm': { type: 'string' }, protocol: { type: 'string' },
    'include-datasets': { type: 'boolean', default: false }, 'include-legacy': { type: 'boolean', default: false },
    apply: { type: 'boolean', default: false }, plan: { type: 'string' }, 'plan-sha256': { type: 'string' }
  } });
  const providedOptions = Object.keys(values).filter(key => values[key] !== undefined && values[key] !== false);
  Object.assign(values, { providerOptions: values['provider-options'], rocRoot: values['roc-root'], providerId: values['provider-id'],
    modelId: values['model-id'], appName: values['app-name'], outputRoot: values['output-root'],
    datasetSha256: values['dataset-sha256'], budgetOptions: values['budget-options'],
    retrievalOptions: values['retrieval-options'], experimentArm: values['experiment-arm'],
    pythonEnvironment: values['python-environment'] });
  const [action, ...args] = positionals;
  const capabilitySuites = ['roc-capability', 'roc-e2e-research', 'roc-security'];
  if (values['scientific-snapshot'] !== undefined
    && !(action === 'prepare' && args.length === 1 && args[0] === 'roc-e2e-research' && values.fixture && !values.corpus)) {
    throw new Error('scientific_snapshot_requires_e2e_fixture_prepare');
  }
  if (values.help || !action) console.log(help);
  else if (action === 'list' && !args.length) console.log(JSON.stringify(readJson(new URL('./registry.json', import.meta.url)), null, 2));
  else if (action === 'audit' && !args.length) {
    if (providedOptions.some(key => !['output-root', 'sources-root'].includes(key))) throw new Error('offline_audit_options_invalid');
    const { writeEvaluationAudit } = await import('./audit.mjs');
    console.log(JSON.stringify(await writeEvaluationAudit(values.outputRoot,
      { sourcesRoot: values['sources-root'] }), null, 2));
  }
  else if (action === 'failures' && args.length === 1) {
    if (providedOptions.some(key => !['output-root'].includes(key))) throw new Error('failure_analysis_options_invalid');
    const { writeFailureAnalysis } = await import('./failure-taxonomy.mjs');
    console.log(JSON.stringify(await writeFailureAnalysis(args[0], { outputRoot: values.outputRoot }), null, 2));
  }
  else if (action === 'history' && !args.length && values.spec) {
    if (providedOptions.some(key => !['output-root', 'spec'].includes(key))) throw new Error('history_options_invalid');
    const { writeEvaluationHistory } = await import('./history.mjs');
    const report = await writeEvaluationHistory(values.spec,
      { outputRoot: values.outputRoot, summaryFile: process.env.GITHUB_STEP_SUMMARY });
    console.log(JSON.stringify(report, null, 2)); process.exitCode = report.exitCode;
  }
  else if (action === 'development' && args.length === 1) {
    const [operation] = args;
    const allowed = { create: ['spec', 'output-root'], validate: ['plan', 'plan-sha256'],
      run: ['plan', 'plan-sha256', 'output-root'] }[operation];
    if (!allowed || providedOptions.some(key => !allowed.includes(key))) throw new Error('development_cli_options_invalid');
    if (operation === 'create' && !values.spec || operation !== 'create' && !values.plan) {
      throw new Error('development_cli_spec_or_plan_required');
    }
    const { createDevelopment, validateDevelopment, runDevelopment } = await import('./development.mjs');
    const options = operation === 'create' ? { specPath: resolve(values.spec), outputRoot: values.outputRoot }
      : { planPath: resolve(values.plan), planSha256: values['plan-sha256'] };
    const report = operation === 'create' ? await createDevelopment(options)
      : operation === 'validate' ? await validateDevelopment(options)
        : await runDevelopment({ ...options, outputRoot: values.outputRoot, summaryFile: process.env.GITHUB_STEP_SUMMARY });
    console.log(JSON.stringify(report, null, 2)); process.exitCode = report.exitCode ?? 0;
  }
  else if (action === 'component' && args.length === 1) {
    const { executeScientificComponent, scientificComponentCatalog } = await import('./scientific-components.mjs');
    if (args[0] === 'list') {
      if (providedOptions.length) throw new Error('scientific_component_list_options_invalid');
      console.log(JSON.stringify(scientificComponentCatalog, null, 2));
    } else {
      const definition = scientificComponentCatalog.find(component => component.id === args[0]);
      if (!definition) throw new Error('scientific_component_unknown');
      const keys = { dataset: 'dataset', run: 'run', pdfRoot: 'pdf-root', correspondenceRoot: 'correspondence-root',
        scenario: 'scenario', timeoutMs: 'timeout-ms',
        outputRoot: 'output-root', limit: 'limit' };
      const allowed = [...definition.requiredInputs, ...definition.optionalInputs];
      if (providedOptions.some(key => !allowed.some(input => keys[input] === key))) throw new Error('scientific_component_options_invalid');
      const options = Object.fromEntries(allowed.filter(key => values[keys[key]] !== undefined)
        .map(key => [key, values[keys[key]]]));
      if (options.limit !== undefined) {
        if (!/^[1-9]\d*$/u.test(options.limit) || !Number.isSafeInteger(Number(options.limit))) {
          throw new Error('scientific_component_limit_invalid');
        }
        options.limit = Number(options.limit);
      }
      if (options.timeoutMs !== undefined) {
        if (!/^[1-9]\d*$/u.test(options.timeoutMs) || !Number.isSafeInteger(Number(options.timeoutMs))) {
          throw new Error('scientific_component_timeout_invalid');
        }
        options.timeoutMs = Number(options.timeoutMs);
      }
      const report = await executeScientificComponent(args[0], options);
      console.log(JSON.stringify(report, null, 2)); process.exitCode = report.exitCode;
    }
  }
  else if (action === 'doctor' && !args.length) {
    const model = await openRocModel(values);
    try { console.log(JSON.stringify({ status: 'ready', inferenceRequests: 0, ...model.identity }, null, 2)); } finally { await model.close(); }
  } else if (action === 'environment' && args.length === 1) console.log(await preparePython(args[0], values.python, values.requirements));
  else if (action === 'prepare' && args.length === 1) {
    if (args[0] === 'qasper') console.log(await prepareQasper(values.archive));
    else if (['rag-retrieval', 'rag-paper-qa'].includes(args[0])) {
      if (Boolean(values.corpus) === Boolean(values.fixture)) throw new Error('rag_prepare_requires_corpus_or_fixture');
      console.log(await prepareRag(values.fixture ? ragEngineeringCorpus() : values.corpus, { suite: args[0] }));
    }
    else if (capabilitySuites.includes(args[0])) {
      if (Boolean(values.corpus) === Boolean(values.fixture)) throw new Error('capability_prepare_requires_corpus_or_fixture');
      if (values.pythonEnvironment && !values.fixture) throw new Error('python_environment_requires_fixture_prepare');
      const scientificSnapshot = values['scientific-snapshot'] === undefined ? undefined
        : (await import('../adapters/scientific-research.mjs')).loadScientificResearchSnapshot(resolve(values['scientific-snapshot']));
      console.log(await prepareCapabilityDataset(values.fixture
        ? capabilityEngineeringDataset(args[0], { pythonEnvironment: values.pythonEnvironment, scientificSnapshot })
        : values.corpus, { suite: args[0] }));
    }
    else if (args[0] === 'scienceagentbench' && values.metadata && values.recipe && values.bundle) console.log(prepareScience(values.metadata, values.recipe, values.bundle));
    else throw new Error('prepare_requires_supported_suite_and_inputs');
  } else if (action === 'source-import' && args.length === 1 && capabilitySuites.includes(args[0]) && values.spec) {
    console.log(await prepareCapabilityDataset(values.spec, { suite: args[0] }));
  } else if (action === 'clean' && !args.length) {
    if (values.apply) {
      if (!values.plan || values['include-datasets'] || values['include-legacy']) throw new Error('cleanup_apply_requires_saved_plan');
      console.log(JSON.stringify(applyEvaluationCleanup(readJson(values.plan), { outputRoot: values.outputRoot }), null, 2));
    } else {
      if (values.plan) throw new Error('cleanup_plan_requires_apply');
      const preview = planEvaluationCleanup({ includeDatasets: values['include-datasets'], includeLegacy: values['include-legacy'] });
      const record = directory(values.outputRoot ?? join(EVAL_ROOT, 'local/cleanup-plans'), 'preview');
      writeJson(join(record, 'plan.json'), preview);
      console.log(JSON.stringify({ status: preview.status, plan: join(record, 'plan.json'), planHash: preview.planHash,
        bytes: preview.bytes, targets: preview.targets.map(({ path, bytes, inventoryHash }) => ({ path, bytes, inventoryHash })),
        preserved: preview.preserved }, null, 2));
    }
  } else if (action === 'run' && !args.length) {
    const result = await runBenchmark(values); console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'complete') process.exitCode = 2;
    else if (result.assessment === 'fail') process.exitCode = 3;
  } else if (action === 'check' && !args.length) {
    const result = await checkSuite(values); console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'complete') process.exitCode = 2;
  } else if (action === 'inspect' && args.length === 1) {
    const run = inspectRun(args[0]); console.log(JSON.stringify({ directory: run.path, sealHash: run.sealHash, ...run.summary }, null, 2));
    if (run.summary.status !== 'complete') process.exitCode = 2;
    else if (run.summary.assessment === 'fail') process.exitCode = 3;
  } else if (action === 'compare' && args.length === 2) {
    const baseline = inspectRun(args[0]), candidate = inspectRun(args[1]);
    const report = { ...compareRuns(baseline, candidate, values.protocol ? { protocol: values.protocol } : {}),
      baseline: { path: baseline.path, sealHash: baseline.sealHash }, candidate: { path: candidate.path, sealHash: candidate.sealHash } };
    const dir = directory(values.outputRoot ?? join(EVAL_ROOT, 'comparisons'), 'comparison'); writeComparisonReport(dir, report);
    console.log(JSON.stringify({ directory: dir, ...report }, null, 2));
    if (report.acceptance) {
      if (report.acceptance.status !== 'eligible') process.exitCode = report.acceptance.status === 'rejected' ? 3 : 2;
    } else if (!['non-inferior', 'superior'].includes(report.conclusion)) {
      process.exitCode = ['regression', 'inconclusive'].includes(report.conclusion) ? 3 : 2;
    }
  } else if (action === 'incident' && args.length === 1 && values.analysis) {
    if (Boolean(values.task) !== (values.repeat !== undefined) || (values.repeat !== undefined && !/^\d+$/.test(values.repeat))) throw new Error('incident_requires_task_and_integer_repeat_together');
    console.log(JSON.stringify(captureIncident({ runPath: args[0], analysis: readJson(values.analysis),
      trial: values.task ? { taskId: values.task, repeat: Number(values.repeat) } : null, outputRoot: values.outputRoot }), null, 2));
  } else if (action === 'experiment' && args.length === 2) {
    const [operation, path] = args;
    let result;
    if (operation === 'create' && values.spec) result = createExperiment({ baselinePath: path, spec: readJson(values.spec), specDirectory: dirname(resolve(values.spec)), outputRoot: values.outputRoot });
    else if (operation === 'assess') {
      result = assessExperiment(path);
      if (result.status !== 'eligible') process.exitCode = result.status === 'rejected' ? 3 : 2;
    } else if (operation === 'decide' && values.review) result = recordExperimentDecision(path, readJson(values.review));
    else if (operation === 'inspect') {
      result = inspectExperiment(path);
      if (['awaiting-sealed-candidate', 'awaiting-sealed-arms'].includes(result.state)) process.exitCode = 2;
    } else throw new Error('experiment_requires_create_spec_assess_inspect_or_decide_review');
    console.log(JSON.stringify(result, null, 2));
  } else throw new Error('unknown_command_or_unexpected_arguments');
} catch (error) { console.error(JSON.stringify({ status: 'incomplete', error: error.message })); process.exitCode = 2; }
