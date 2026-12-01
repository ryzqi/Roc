import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

// Run from any directory: node scripts/performance/bench-pdf-download.mjs [--baseline HEAD] [--samples 5] [--chunk-bytes 65536]
// Everything except this script lives in memory or an automatically removed fixture directory.
const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
let samples = 5, chunkBytes = 64 * 1024, baselineRef = 'HEAD';
for (let index = 0; index < args.length; index += 2) {
  if (args[index] === '--baseline') {
    assert.ok(args[index + 1]?.trim(), 'baseline ref required');
    baselineRef = args[index + 1]; continue;
  }
  const value = Number(args[index + 1]);
  assert.ok(Number.isSafeInteger(value) && value > 0, 'positive integer option required');
  if (args[index] === '--samples') {assert.ok(value <= 25); samples = value;}
  else if (args[index] === '--chunk-bytes') {assert.ok(value <= 32 * 1024 * 1024); chunkBytes = value;}
  else throw new Error(`unknown option: ${args[index]}`);
}
const entry = 'src/main/plugins/research/pdf-download-service.ts';
const baselineCommit = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${baselineRef}^{commit}`],
  {cwd: root, encoding: 'utf8'}).trim();
const baseline = execFileSync('git', ['show', `${baselineCommit}:${entry}`], {cwd: root, encoding: 'utf8'});
const current = await readFile(new URL(`../../${entry}`, import.meta.url), 'utf8');

async function runFixture(chunkBytes) {
  const {mkdtemp, readdir, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {randomUUID} = await import('node:crypto');
  const data = Buffer.alloc(32 * 1024 * 1024, 32);
  data.write('%PDF-1.7\n'); data.write('%%EOF\n', data.length - 6);
  const fixture = await mkdtemp(join(tmpdir(), 'roc-pdf-download-bench-'));
  let peak = 0, baselineBytes = 0;
  const service = new PdfDownloadService(join(fixture, 'resources'), {maxBytes: data.length,
    lookup: async () => [{address: '93.184.216.34', family: 4}], request: async () => ({status: 200,
      headers: {'content-length': String(data.length)}, body: {async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < data.length; offset += chunkBytes) {
          yield data.subarray(offset, offset + chunkBytes);
          peak = Math.max(peak, process.memoryUsage().external - baselineBytes);
        }
      }}, cancel() {}})});
  try {
    await service.initialize(); global.gc(); baselineBytes = process.memoryUsage().external;
    const input = {jobId: randomUUID(), generation: 'g', libraryItemId: 'paper', title: 'Benchmark', year: 2026,
      workspacePath: fixture, candidates: [{url: `https://fixture-${randomUUID()}.example/paper.pdf`,
        provider: 'openalex', version: null, license: null, doi: null, arxivId: null, openAlexId: null}],
      signal: new AbortController().signal, requireCurrent() {}, notifyWorkspaceChanged() {}, recordPublication() {}};
    let start = performance.now();
    const first = await service.acquire(input), downloadMs = performance.now() - start;
    input.jobId = randomUUID(); input.candidates[0].url = `https://fixture-${randomUUID()}.example/paper.pdf`;
    start = performance.now();
    const second = await service.acquire(input), reusedMs = performance.now() - start;
    if (!first.created || second.created || first.sha256 !== second.sha256) throw new Error('publication_not_verified');
    const stagingEntries = await readdir(join(fixture, 'resources', 'literature-pdf'));
    console.log(JSON.stringify({downloadMs, reusedMs, bodyExternalDeltaMiB: peak / 1048576,
      stagingEntries: stagingEntries.length}));
  } finally {await rm(fixture, {recursive: true, force: true});}
}

const code = {};
for (const variant of ['before', 'after']) {
  const result = await build({absWorkingDir: root, entryPoints: [entry], bundle: true, platform: 'node',
    target: 'node22', format: 'esm', write: false, logLevel: 'silent', plugins: variant === 'before'
      ? [{name: 'baseline', setup(builder) {
        builder.onLoad({filter: /\/pdf-download-service\.ts$/}, () => ({contents: baseline, loader: 'ts'}));
      }}] : []});
  code[variant] = `${result.outputFiles[0].text}\nawait (${runFixture.toString()})(${chunkBytes});`;
}
const results = {before: [], after: []};
for (let sample = 0; sample < samples; sample++) {
  for (const variant of sample % 2 ? ['after', 'before'] : ['before', 'after']) {
    const result = spawnSync(process.execPath, ['--expose-gc', '--input-type=module'], {
      input: code[variant], encoding: 'utf8', cwd: root, maxBuffer: 1024 * 1024});
    if (result.status !== 0) throw new Error(result.stderr || `benchmark_worker_failed:${result.status}`);
    results[variant].push(JSON.parse(result.stdout));
  }
}
const hash = value => createHash('sha256').update(value).digest('hex');
const median = values => {const ordered = [...values].sort((a, b) => a - b); return ordered[Math.floor(ordered.length / 2)];};
console.log(JSON.stringify({platform: process.platform, arch: process.arch, node: process.version, samples,
  bytes: 32 * 1024 * 1024, chunkBytes, baseline: baselineCommit,
  sourceHash: {before: hash(baseline), after: hash(current)},
  scope: 'Injected transport; actual staging/hash/publication/fsync. External memory sampled at body boundaries across first and repeated acquisition; excludes preallocated input and is not RSS. OS cache unchanged.',
  medians: Object.fromEntries(Object.entries(results).map(([variant, rows]) => [variant,
    Object.fromEntries(['downloadMs', 'reusedMs', 'bodyExternalDeltaMiB'].map(key => [key, median(rows.map(row => row[key]))]))])),
  results}, null, 2));
