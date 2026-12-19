import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createBenchmarkEnvironment, loadFrozenRegexStrategy} from './benchmark-runtime.mjs';
import {loadBenchmarkDataset} from './benchmark.mjs';
import {createStrategies} from './benchmark-strategies.mjs';
import {runControlledToolExposure, validateControlledSelection} from './controlled-runner.mjs';
import {createLocalReadOutcomes} from './local-read-outcomes.mjs';

export async function runControlledCLI(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--output', '--repeats', '--tasks', '--strategies', '--provider', '--model', '--execution-adapter'].includes(args[i]) ||
        !args[i + 1] || options[args[i]]) throw new Error('controlled_usage_invalid');
    options[args[i]] = args[i + 1];
  }
  if (!options['--output']) throw new Error('controlled_output_required');
  const repeats = options['--repeats'] === undefined ? 1 : Number(options['--repeats']);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('controlled_repeats_invalid');
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error('controlled_run_cancelled'));
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  let environment, frozenRegex, strategySession, executionAdapter;
  try {
    const dataset = await loadBenchmarkDataset();
    const taskIds = options['--tasks']?.split(',');
    const strategyIds = options['--strategies']?.split(',');
    validateControlledSelection(dataset, {taskIds, strategyIds});
    environment = await createBenchmarkEnvironment();
    frozenRegex = await loadFrozenRegexStrategy();
    strategySession = await createStrategies({environment});
    const output = resolve(options['--output']);
    executionAdapter = options['--execution-adapter']
      ? await (await import(pathToFileURL(resolve(options['--execution-adapter'])).href)).createExecutionAdapter({directory: output})
      : await createLocalReadOutcomes({directory: output});
    const result = await runControlledToolExposure({dataset, environment, frozenRegex,
      strategies: strategySession.strategies, repeats, output, signal: controller.signal, executionAdapter,
      taskIds, strategyIds,
      modelSelection: {providerId: options['--provider'], modelId: options['--model']}});
    return {output, completedTrials: result.evidence.length, gate: result.report.gate,
      measured: result.report.controlled, summary: Object.fromEntries(Object.entries(result.report.summary)
        .map(([strategy, summary]) => [strategy, {exposure: summary.exposure, model: summary.model}]))};
  } finally {
    await executionAdapter?.dispose?.(); await strategySession?.dispose?.();
    await frozenRegex?.dispose(); await environment?.dispose();
    process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(JSON.stringify(await runControlledCLI(), null, 2) + '\n'); }
  catch { process.stderr.write('controlled_run_failed: inspect the archived incomplete trial or configuration\n'); process.exitCode = 1; }
}
