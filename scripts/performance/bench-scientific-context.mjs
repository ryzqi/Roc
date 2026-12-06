import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {loadScientificSearchApi, scientificSearchFixture} from '../../tests/unit/fixtures/scientific-search-fixture.mjs';
import {scaleScientificContextPaper} from '../../tests/unit/fixtures/scientific-context-scale-fixture.mjs';
import {makeReport, saveReport, sha256, summarizeRows} from './report-lib.mjs';

// node scripts/performance/bench-scientific-context.mjs <new-report.json> [baseline-ref]
const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const [outputPath, baselineRef = 'HEAD'] = process.argv.slice(2);
assert.ok(outputPath?.endsWith('.json') && process.argv.length <= 4,
  'usage: bench-scientific-context.mjs <new-report.json> [baseline-ref]');
assert.ok(!existsSync(outputPath) && !existsSync(outputPath.replace(/\.json$/u, '.md')),
  'scientific_context_benchmark_report_already_exists');
const baseline = execFileSync('git', ['rev-parse', '--verify', `${baselineRef}^{commit}`],
  {cwd: root, encoding: 'utf8'}).trim();
const sourceFile = 'src/main/plugins/research/scientific-context-assembler.ts';
const source = {
  before: execFileSync('git', ['show', `${baseline}:${sourceFile}`], {cwd: root, encoding: 'utf8'}),
  after: readFileSync(sourceFile, 'utf8')
};
const variants = ['before', 'after'];
const fixture = {extraParagraphs: [0, 1_000, 10_000, 50_000], sampleCount: 7,
  query: 'Compare Table 3 results and limitations', objectKind: 'table',
  placement: 'Synthetic paragraphs split evenly before and after the selected table',
  roles: ['experimental_setup', 'limitation', 'result']};
const report = makeReport('scientific-context-paired', fixture, [sourceFile,
  'scripts/performance/bench-scientific-context.mjs', 'scripts/performance/report-lib.mjs',
  'tests/unit/fixtures/scientific-context-scale-fixture.mjs', 'tests/unit/fixtures/scientific-search-fixture.mjs']);
report.baseline = {gitSha: baseline, sourceSha256: sha256(source.before)};
report.measurement = {
  latency: 'performance.now() around one awaited public assembleScientificContext call',
  samples: '7 sequential rounds per scale; before/after order alternates each round',
  warmup: 'One untimed call per variant and scale', percentile: 'nearest rank',
  speedup: 'before P50 / after P50', parity: 'Full deepStrictEqual on every timed and warmup result'
};
report.limitations = [
  'Synthetic in-memory IR extends a real isolated scientific-search fixture; large cases are stress tests, not sampled user PDFs.',
  'Measures public context assembly, including candidate validation, content policy, provenance, budgets, token counting and output validation.',
  'Excludes parsing, indexing, snapshot disk/source verification, search, image decoding, model/network latency, UI and application startup.',
  'Only scientific-context-assembler.ts comes from the baseline commit; dependencies and fixture use the current working tree.',
  'Both variants run in one Node process with alternating order; no retained result cache or reused expansion state.',
  'These measurements do not imply an application-wide speedup.'
];
mkdirSync('.runtime/performance', {recursive: true});
const temporary = mkdtempSync(resolve('.runtime/performance/scientific-context-'));
let api, f;
try {
  const contexts = {};
  for (const variant of variants) {
    const outfile = join(temporary, `${variant}.mjs`);
    await build({absWorkingDir: root,
      stdin: {contents: source[variant], resolveDir: dirname(resolve(sourceFile)), sourcefile: sourceFile, loader: 'ts'},
      outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external', logLevel: 'silent'});
    contexts[variant] = await import(pathToFileURL(outfile).href);
  }
  api = await loadScientificSearchApi();
  f = await scientificSearchFixture(api, {embedded: false});
  const search = await f.router.search(f.request(fixture.query));
  const papers = await f.router.snapshots.capture(f.project.id, [f.generation], new AbortController().signal);
  const request = {search, candidateIds: search.candidates.filter(c => c.object.kind === fixture.objectKind).map(c => c.id),
    budget: {maxTokens: 64_000, maxParagraphs: 100}};
  assert.ok(request.candidateIds.length > 0);
  for (const count of fixture.extraParagraphs) {
    const paper = scaleScientificContextPaper(papers[0], count);
    const expected = await contexts.before.assembleScientificContext(request, [paper]);
    assert.ok(expected.evidence.length > 0 && expected.evidence[0].passages.length > 0);
    assert.deepEqual(await contexts.after.assembleScientificContext(request, [paper]), expected, 'warmup parity');
    const samples = [];
    for (let round = 0; round < fixture.sampleCount; round++) {
      const times = {}, outputs = {};
      for (const variant of round % 2 === 0 ? variants : [...variants].reverse()) {
        const start = performance.now();
        outputs[variant] = await contexts[variant].assembleScientificContext(request, [paper]);
        times[`${variant}Ms`] = performance.now() - start;
      }
      assert.deepEqual(outputs.after, outputs.before, `scale ${count}, round ${round}: output parity`);
      assert.deepEqual(outputs.before, expected, 'deterministic output');
      samples.push(times);
    }
    const summary = summarizeRows(samples);
    const scenario = {id: `paragraphs-${count}`, blockCount: paper.ir.blocks.length, samples, summary,
      speedupP50: summary.beforeMs.p50 / summary.afterMs.p50,
      outputSha256: sha256(JSON.stringify(expected)), usage: expected.usage};
    report.scenarios.push(scenario);
    console.log(`${scenario.id}: ${summary.beforeMs.p50.toFixed(3)} to ${summary.afterMs.p50.toFixed(3)} ms; ${scenario.speedupP50.toFixed(1)}x`);
  }
  report.status = 'passed';
  console.log(saveReport(outputPath, report));
} finally {
  try {await f?.close();} finally {api?.dispose(); rmSync(temporary, {recursive: true, force: true});}
}
