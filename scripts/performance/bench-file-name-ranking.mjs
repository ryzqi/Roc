import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { makeReport, saveReport, sha256, summarizeRows } from './report-lib.mjs';

// node scripts/performance/bench-file-name-ranking.mjs <new-report.json> [baseline-ref]
const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const [outputPath, baselineRef = 'HEAD'] = process.argv.slice(2);
assert.ok(outputPath?.endsWith('.json') && process.argv.length <= 4,
  'usage: bench-file-name-ranking.mjs <new-report.json> [baseline-ref]');
assert.ok(!existsSync(outputPath) && !existsSync(outputPath.replace(/\.json$/u, '.md')),
  'file_name_ranking_report_already_exists');
const baseline = execFileSync('git', ['rev-parse', '--verify', `${baselineRef}^{commit}`],
  { encoding: 'utf8' }).trim();
const sourceFile = 'src/main/services/file-service.ts';
const source = {
  before: execFileSync('git', ['show', `${baseline}:${sourceFile}`], { encoding: 'utf8' }),
  after: readFileSync(sourceFile, 'utf8')
};
const variants = ['before', 'after'];
const fixture = {
  files: 20_000, directories: 100, seed: 0x731a, samples: 20, warmups: 3,
  scenarios: [
    { id: 'broad-default-20', query: 'file', maxResults: 20, expectedMatches: 20 },
    { id: 'selective-20', query: 'needle', maxResults: 20, expectedMatches: 20 },
    { id: 'broad-large-10000', query: 'file', maxResults: 10_000, expectedMatches: 10_000 },
    { id: 'broad-all-20000', query: 'file', maxResults: 20_000, expectedMatches: 20_000 },
    { id: 'no-match', query: 'unmatched', maxResults: 20, expectedMatches: 0 },
    { id: 'empty-suggestions', query: '', maxResults: 20, expectedMatches: 20 }
  ]
};
const report = makeReport('file-name-ranking-paired', fixture,
  [sourceFile, 'scripts/performance/bench-file-name-ranking.mjs', 'scripts/performance/report-lib.mjs']);
assert.equal(report.source.sourceHashes[sourceFile], sha256(source.after), 'source_changed_during_capture');
report.baseline = { gitSha: baseline, sourceSha256: sha256(source.before) };
report.source.changedTrackedFiles = execFileSync('git', ['diff', '--name-only'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
report.measurement = {
  latency: 'performance.now() around one awaited production FileService.searchByName call on an already built snapshot',
  samples: '20 sequential paired rounds per scenario; before/after order alternates each round',
  warmup: 'Both variants independently traverse the same real file tree once; three paired query warmups per scenario',
  parity: 'Full snapshot suggestions and every warmup/timed query result are deeply equal; output digests retained',
  percentile: 'nearest rank', speedup: 'before P50 / after P50'
};
report.limitations = [
  'Synthetic isolated 20,000-file tree using the production filesystem traversal, cached path snapshot, matching, ranking and result projection.',
  'Only file-service.ts comes from the baseline commit; both variants use current dependencies and other production sources.',
  'Fixture creation, TypeScript compilation, initial traversal, snapshot construction, result equality assertions and hashing are outside query timing.',
  'Names contain deterministic pseudorandom suffixes and varying lengths; needle appears in exactly 20 basenames. The tree does not represent all real workspaces.',
  'Both variants share one Node process and a warm filesystem cache; execution order alternates. No Electron, IPC, renderer, model or network latency is measured.',
  'The 10,000/20,000-result controls detect costs when callers request much larger windows than the default 20.',
  'Below half of snapshot size, ranking retains at most K candidates. Larger windows use a full sort with at most 2K candidates. Matching still scans the snapshot and allocates one temporary candidate per match.',
  'Retained candidate bounds are established separately by the resource regression and code invariant; this report does not measure application memory or disk usage.',
  'Component latency ratios do not establish an application-wide speedup.'
];
report.status = 'incomplete';

mkdirSync('.runtime/performance', { recursive: true });
const temporary = mkdtempSync(resolve('.runtime/performance/file-name-ranking-'));
const workspacePath = mkdtempSync(join(tmpdir(), 'roc-file-name-ranking-'));
try {
  const paths = [];
  let state = fixture.seed;
  for (let index = 0; index < fixture.files; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const directory = `group-${String(index % fixture.directories).padStart(3, '0')}`;
    const name = `file-${index % 1000 === 0 ? 'needle-' : ''}${state.toString(16).padStart(8, '0')}-${'x'.repeat(state % 17)}-${index}.md`;
    const relativePath = `${directory}/${name}`;
    mkdirSync(join(workspacePath, directory), { recursive: true });
    writeFileSync(join(workspacePath, relativePath), '');
    paths.push(relativePath);
  }
  report.fixture.inputPathsSha256 = sha256(JSON.stringify(paths));
  report.fixtureSha256 = sha256(JSON.stringify(report.fixture));
  const services = {};
  const snapshotDiagnostics = {};
  for (const variant of variants) {
    const outfile = join(temporary, `${variant}.mjs`);
    await build({
      absWorkingDir: root,
      stdin: { contents: source[variant], resolveDir: dirname(resolve(sourceFile)), sourcefile: sourceFile, loader: 'ts' },
      outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external', logLevel: 'silent'
    });
    const { FileService } = await import(pathToFileURL(outfile).href);
    const workspace = { path: workspacePath, id: 'ranking-benchmark' };
    const workspaceService = { requireWorkspace: () => workspace, getCurrentWorkspace: () => workspace };
    const ripgrep = { isAvailable: () => false };
    snapshotDiagnostics[variant] = [];
    services[variant] = new FileService({}, { db: null }, workspaceService, ripgrep, {
      pathSnapshotReconcileMs: 60 * 60_000,
      onPathSnapshotDiagnostic: event => snapshotDiagnostics[variant].push(event)
    });
  }
  const initial = {};
  for (const variant of variants) {
    initial[variant] = await services[variant].searchByName({ query: '', maxResults: fixture.files });
    assert.equal(initial[variant].matches.length, fixture.files);
    assert.equal(initial[variant].truncated, false);
  }
  assert.deepEqual(initial.after, initial.before, 'identical traversal-order snapshots');
  report.snapshot = {
    entries: initial.after.matches.length,
    traversalOrderSha256: sha256(JSON.stringify(initial.after)),
    builds: snapshotDiagnostics
  };
  for (const scenario of fixture.scenarios) {
    const request = { query: scenario.query, maxResults: scenario.maxResults };
    const pair = async order => {
      const results = {}, row = {};
      for (const variant of order) {
        const started = performance.now();
        results[variant] = await services[variant].searchByName(request);
        row[`${variant}Ms`] = performance.now() - started;
      }
      assert.deepEqual(results.after, results.before, `${scenario.id}: full output parity`);
      assert.equal(results.after.matches.length, scenario.expectedMatches, `${scenario.id}: match count`);
      return { row, output: {
        matches: results.after.matches.length, truncated: results.after.truncated,
        sha256: sha256(JSON.stringify(results.after))
      } };
    };
    for (let index = 0; index < fixture.warmups; index += 1) await pair(variants);
    const samples = [], outputs = [];
    for (let round = 0; round < fixture.samples; round += 1) {
      const { row, output } = await pair(round % 2 === 0 ? variants : [...variants].reverse());
      samples.push(row);
      outputs.push(output);
    }
    const summary = summarizeRows(samples);
    report.scenarios.push({ id: scenario.id, request, samples, outputs, summary,
      speedupP50: summary.beforeMs.p50 / summary.afterMs.p50 });
  }
  for (const variant of variants) assert.equal(snapshotDiagnostics[variant].length, 1, 'hot queries reused the original snapshot');
  report.status = 'passed';
  console.log(saveReport(outputPath, report));
  for (const scenario of report.scenarios) {
    console.log(`${scenario.id}: ${scenario.summary.beforeMs.p50.toFixed(3)} -> ${scenario.summary.afterMs.p50.toFixed(3)} ms; ${scenario.speedupP50.toFixed(2)}x`);
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
  rmSync(workspacePath, { recursive: true, force: true });
}
