import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runLiveToolEvaluation} from './live-runner.mjs';

export async function runLiveCLI(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--output', '--tasks', '--strategies', '--repeats', '--provider', '--model'].includes(args[i]) ||
        !args[i + 1] || options[args[i]]) throw new Error('live_tool_usage_invalid');
    options[args[i]] = args[i + 1];
  }
  if (!options['--output']) throw new Error('live_tool_output_required');
  const controller = new AbortController(), cancel = () => controller.abort(new Error('live_tool_cancelled'));
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try {
    const {directory, report} = await runLiveToolEvaluation({output: options['--output'], signal: controller.signal,
      taskIds: options['--tasks']?.split(','), strategyIds: options['--strategies']?.split(',') ?? ['A', 'B', 'C', 'D', 'E'],
      repeats: options['--repeats'] === undefined ? 1 : Number(options['--repeats']),
      modelSelection: {providerId: options['--provider'], modelId: options['--model']}});
    return {directory, evidenceClass: report.evidenceClass, trials: report.trials.map(trial => ({
      taskId: trial.taskId, strategy: trial.strategy, repeat: trial.repeat, requests: trial.requests, originVerified: trial.originVerified,
      outcome: trial.outcome.status, runtime: trial.runtimeVerification.status})), gate: report.gate};
  } finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(JSON.stringify(await runLiveCLI(), null, 2) + '\n'); }
  catch { process.stderr.write('live_tool_evaluation_failed: inspect the retained trial artifacts\n'); process.exitCode = 1; }
}
