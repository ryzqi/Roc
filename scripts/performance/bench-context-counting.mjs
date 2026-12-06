import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { build } from 'esbuild';
import { makeReport, saveReport, sha256, summarizeRows } from './report-lib.mjs';

// node scripts/performance/bench-context-counting.mjs <new-report.json> [baseline-ref]
const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const [outputPath, baselineRef = 'HEAD'] = process.argv.slice(2);
assert.ok(outputPath?.endsWith('.json') && process.argv.length <= 4,
  'usage: bench-context-counting.mjs <new-report.json> [baseline-ref]');
assert.ok(!existsSync(outputPath) && !existsSync(outputPath.replace(/\.json$/u, '.md')),
  'context_benchmark_report_already_exists');
const baseline = execFileSync('git', ['rev-parse', '--verify', `${baselineRef}^{commit}`],
  { cwd: root, encoding: 'utf8' }).trim();
const sourceFile = 'src/main/services/deep-agent/context/context-capacity.ts';
const source = {
  before: execFileSync('git', ['show', `${baseline}:${sourceFile}`], { cwd: root, encoding: 'utf8' }),
  after: readFileSync(sourceFile, 'utf8')
};
const variants = ['before', 'after'];
const sampleCount = 10;
const passage = 'Compare the reported methods, preserve uncertainty, and verify the measured results against the cited research evidence. ';
const fixture = {
  modelId: 'gpt-4o', providerType: 'openai_compatible', sampleCount,
  messageCounts: [32, 128, 256, 512], passage, passageRepeats: 12,
  mutations: ['unchanged', 'append one message per round', 'edit last message per round'],
  controls: ['fresh counter with warm tokenizer', 'non-official provider byte estimate']
};
const report = makeReport('context-counting-paired', fixture, [sourceFile,
  'scripts/performance/bench-context-counting.mjs', 'scripts/performance/report-lib.mjs']);
report.baseline = { gitSha: baseline, sourceSha256: sha256(source.before) };
report.measurement = {
  latency: 'performance.now() around one awaited countMessages call; includes serialization and cache lookup',
  samples: '10 sequential rounds per scenario; before/after order alternates each round',
  warmup: 'Tokenizer loaded for each source variant; one untimed history count per scenario',
  percentile: 'nearest rank',
  speedup: 'before P50 / after P50'
};
report.limitations = [
  'Synthetic distinct alternating human/AI messages; actual production countMessages and js-tiktoken, same dependencies and process.',
  'Only context-capacity.ts comes from the baseline commit; all dependencies use the current lockfile.',
  'Measures local context counting used by compaction and usage checks, excluding model/network latency, UI, and startup/ranks loading.',
  'Repeated, appended, and edited scenarios reuse each counter; the fresh-counter control has no retained message counts.',
  'The 512-message case may exceed a model window; counting also runs before compaction. Token totals are recorded per scenario.',
  'The cache retains at most 8 MiB of UTF-8 text and 1,024 entries, each up to 128 KiB; larger histories/texts can still miss.',
  'These latency results do not measure total application memory or imply an application-wide speedup.'
];

function messagesFor(count) {
  return Array.from({ length: count }, (_, index) => {
    const Message = index % 2 === 0 ? HumanMessage : AIMessage;
    return new Message({ id: `message-${index}`, content: `Observation ${index}: ${passage.repeat(12)}` });
  });
}

mkdirSync('.runtime/performance', { recursive: true });
const temporary = mkdtempSync(resolve('.runtime/performance/context-counting-'));
try {
  const api = {};
  for (const variant of variants) {
    const outfile = join(temporary, `${variant}.mjs`);
    await build({
      absWorkingDir: root,
      stdin: { contents: source[variant], resolveDir: dirname(resolve(sourceFile)), sourcefile: sourceFile, loader: 'ts' },
      outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external', logLevel: 'silent'
    });
    api[variant] = await import(pathToFileURL(outfile).href);
  }
  const counter = (variant, estimated = false) => api[variant].createContextTokenCounter({
    modelId: fixture.modelId, providerType: fixture.providerType,
    baseUrl: estimated ? 'https://provider.invalid/v1' : 'https://api.openai.com/v1'
  });
  for (const variant of variants) await counter(variant).countText('Load the selected tokenizer before timing.');

  const scenarios = [
    ...fixture.messageCounts.map(count => ({ id: `repeat-${count}`, count })),
    { id: 'append-256', count: 256, mutation: 'append' },
    { id: 'edit-256', count: 256, mutation: 'edit' },
    { id: 'fresh-counter-256', count: 256, fresh: true },
    { id: 'byte-estimate-256', count: 256, estimated: true }
  ];
  for (const scenario of scenarios) {
    const messages = messagesFor(scenario.count);
    const counters = Object.fromEntries(variants.map(variant => [variant, counter(variant, scenario.estimated)]));
    const expected = await counters.before.countMessages(messages);
    assert.deepEqual(await counters.after.countMessages(messages), expected, `${scenario.id}: warmup parity`);
    const samples = [], outputs = [];
    for (let round = 0; round < sampleCount; round++) {
      if (scenario.mutation === 'append') {
        messages.push(new HumanMessage({ id: `new-turn-${round}`, content: `New evidence ${round}: ${passage.repeat(12)}` }));
      } else if (scenario.mutation === 'edit') {
        messages.at(-1).content = `Revised observation ${round}: ${passage.repeat(12)}`;
      }
      const times = {}, counts = {};
      for (const variant of round % 2 === 0 ? variants : [...variants].reverse()) {
        const instance = scenario.fresh ? counter(variant, scenario.estimated) : counters[variant];
        const start = performance.now();
        counts[variant] = await instance.countMessages(messages);
        times[`${variant}Ms`] = performance.now() - start;
      }
      assert.deepEqual(counts.after, counts.before, `${scenario.id}: round ${round} output parity`);
      assert.equal(counters.after.wasEstimated(), counters.before.wasEstimated());
      samples.push(times);
      outputs.push({ messageCount: messages.length, ...counts.after });
    }
    const summary = summarizeRows(samples);
    report.scenarios.push({ id: scenario.id, samples, outputs, summary,
      speedupP50: summary.beforeMs.p50 / summary.afterMs.p50 });
  }
  report.status = 'passed';
  console.log(saveReport(outputPath, report));
  for (const scenario of report.scenarios) {
    console.log(`${scenario.id}: ${scenario.summary.beforeMs.p50.toFixed(3)} -> ${scenario.summary.afterMs.p50.toFixed(3)} ms; ${scenario.speedupP50.toFixed(1)}x`);
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
