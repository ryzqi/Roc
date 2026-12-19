import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runLiveToolEvaluation} from './live-runner.mjs';
import {pairedLocalTasks} from './paired-local-tasks.mjs';

export async function runLiveCLI(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--output', '--tasks', '--repeats', '--provider', '--model', '--dataset'].includes(args[i]) ||
        !args[i + 1] || options[args[i]]) throw new Error('live_tool_usage_invalid');
    options[args[i]] = args[i + 1];
  }
  if (!options['--output']) throw new Error('live_tool_output_required');
  if (options['--dataset'] !== undefined && options['--dataset'] !== 'paired-local') throw new Error('live_tool_dataset_invalid');
  const controller = new AbortController(), cancel = () => controller.abort(new Error('live_tool_cancelled'));
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try {
    const {directory, report} = await runLiveToolEvaluation({output: options['--output'], signal: controller.signal,
      taskIds: options['--tasks']?.split(','),
      ...(options['--dataset'] === 'paired-local' ? {taskSet: pairedLocalTasks('select_tools').map(task => ({
        ...task, input: {...task.input, toolNames: [...new Set([...task.input.toolNames, 'select_tools'])].sort()}
      }))} : {}),
      repeats: options['--repeats'] === undefined ? 1 : Number(options['--repeats']),
      modelSelection: {providerId: options['--provider'], modelId: options['--model']}});
    return {directory, evidenceClass: report.evidenceClass, trials: report.trials.map(trial => ({
      taskId: trial.taskId, strategy: trial.strategy, repeat: trial.repeat, requests: trial.requests, originVerified: trial.originVerified,
      outcome: trial.outcome.status, runtime: trial.runtimeVerification.status})), gate: report.gate};
  } finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await runLiveCLI();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.trials.some(trial => !trial.originVerified || trial.outcome !== 'verified' || trial.runtime !== 'verified')) {
      process.exitCode = 1;
    }
  }
  catch (error) {
    const code = ['macos_sandbox_required', 'live_tool_usage_invalid', 'live_tool_output_required',
      'live_tool_dataset_invalid', 'live_tool_selection_invalid'].includes(error?.message)
      ? error.message : 'inspect the retained trial artifacts';
    process.stderr.write(`live_tool_evaluation_failed: ${code}\n`);
    process.exitCode = 1;
  }
}
