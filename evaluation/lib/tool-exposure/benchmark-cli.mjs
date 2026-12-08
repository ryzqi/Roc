import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { archiveEvidence } from '../ci.mjs';
import { canonical, hash } from '../common.mjs';
import { createBenchmarkEnvironment, loadFrozenRegexStrategy, readFrozenBaseline } from './benchmark-runtime.mjs';
import { loadBenchmarkDataset, runToolExposureBenchmark } from './benchmark.mjs';

export function serializeBenchmark(report) { return JSON.stringify(canonical(report), null, 2) + '\n'; }

export async function runBenchmarkCLI(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--output', '--repeats', '--adapter', '--evidence', '--protocol', '--thresholds'].includes(args[i]) ||
        !args[i + 1] || args[i + 1].startsWith('--') || options[args[i]]) {
      throw new Error('usage: node evaluation/lib/tool-exposure/benchmark-cli.mjs --output NEW_DIRECTORY [--repeats N] [--adapter MODULE.mjs] [--evidence JSON] [--protocol JSON] [--thresholds JSON]');
    }
    options[args[i]] = args[i + 1];
  }
  if (!options['--output']) throw new Error('benchmark_output_directory_required');
  const repeats = options['--repeats'] === undefined ? 3 : Number(options['--repeats']);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('benchmark_repeats');
  // An adapter is trusted local code explicitly selected by the operator. The
  // default run loads no adapter, makes no model request, and connects no tools.
  const adapter = options['--adapter'] ? await import(pathToFileURL(resolve(options['--adapter'])).href) : {};
  const json = async option => options[option] ? JSON.parse(await readFile(resolve(options[option]), 'utf8')) : undefined;
  let environment, frozenRegex, adapterSession, directory;
  try {
    environment = await createBenchmarkEnvironment();
    frozenRegex = await loadFrozenRegexStrategy();
    adapterSession = adapter.createStrategies ? await adapter.createStrategies({ environment }) : {};
    const dataset = await loadBenchmarkDataset();
    const modelEvidence = await json('--evidence');
    const report = await runToolExposureBenchmark({ dataset, environment, frozenRegex, repeats,
      strategies: adapterSession.strategies, verifyModelOrigin: adapterSession.verifyModelOrigin,
      verifyOutcome: adapterSession.verifyOutcome, protocol: await json('--protocol'),
      thresholds: await json('--thresholds'), modelEvidence });
    directory = await mkdtemp(join(tmpdir(), 'roc-tool-exposure-report-'));
    await writeFile(join(directory, 'report.json'), serializeBenchmark(report), { flag: 'wx' });
    // Keep the exact observed registrations beside the metrics. A commit alone
    // cannot identify an E/G integration that is still changing in the workspace.
    await writeFile(join(directory, 'inventory.json'), serializeBenchmark(environment.inventory), { flag: 'wx' });
    await writeFile(join(directory, 'dataset.json'), serializeBenchmark(dataset), { flag: 'wx' });
    const baseline = await readFrozenBaseline();
    await writeFile(join(directory, 'baseline.ts.txt'), baseline.source, { flag: 'wx' });
    await writeFile(join(directory, 'baseline-provenance.json'), serializeBenchmark(baseline.provenance), { flag: 'wx' });
    if (modelEvidence) await writeFile(join(directory, 'model-evidence.json'), serializeBenchmark(modelEvidence), { flag: 'wx' });
    const archive = archiveEvidence(directory, resolve(options['--output']));
    return { output: resolve(options['--output']), reportHash: hash(report), archive,
      trials: report.trials.length, strategies: Object.fromEntries(Object.entries(report.summary).map(([id, s]) => [id, { scored: s.scored, notRun: s.notRun }])),
      gate: report.gate };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
    await adapterSession?.dispose?.();
    await frozenRegex?.dispose();
    await environment?.dispose();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await runBenchmarkCLI();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.gate.engineering !== 'pass') process.exitCode = 1;
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
