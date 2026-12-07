import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { commandText, makeReport, saveReport, sha256, summarizeRows } from './report-lib.mjs';

const sourcePath = 'src/main/infrastructure/database-backup.ts';
const sourceBytes = 256 * 1024 * 1024;
const samplesPerVariant = 5;

async function measure(modulePath, fixturePath) {
  const { sha256File } = await import(pathToFileURL(modulePath).href);
  const probe = await open(fixturePath, 'r');
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  global.gc();
  const baseline = process.memoryUsage();
  const peak = { rss: baseline.rss, arrayBuffers: baseline.arrayBuffers };
  const sampleMemory = () => {
    const current = process.memoryUsage();
    for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], current[key]);
  };
  const originalSyncRead = fs.readFileSync, originalRead = prototype.read;
  let bytesRead = 0, maxReadBufferBytes = 0;
  fs.readFileSync = function (path, ...args) {
    const result = originalSyncRead.call(this, path, ...args);
    if (path === fixturePath) {
      bytesRead += result.byteLength;
      maxReadBufferBytes = Math.max(maxReadBufferBytes, result.byteLength);
      sampleMemory();
    }
    return result;
  };
  syncBuiltinESMExports();
  prototype.read = async function (buffer, ...args) {
    maxReadBufferBytes = Math.max(maxReadBufferBytes, buffer.byteLength);
    const result = await originalRead.call(this, buffer, ...args);
    bytesRead += result.bytesRead;
    sampleMemory();
    return result;
  };
  // A zero-delay timer is scheduled before hashing. Its observed wait is a
  // local responsiveness probe, separate from end-to-end backup duration.
  const started = performance.now();
  let firstTimerDelayMs;
  const firstTimer = new Promise(resolveTimer => setTimeout(() => {
    firstTimerDelayMs = performance.now() - started;
    resolveTimer();
  }, 0));
  const timer = setInterval(sampleMemory, 2);
  try {
    const digest = await sha256File(fixturePath);
    const durationMs = performance.now() - started;
    sampleMemory();
    await firstTimer;
    return { durationMs, firstTimerDelayMs, bytesRead, maxReadBufferBytes,
      peakRssDeltaBytes: peak.rss - baseline.rss,
      peakArrayBuffersDeltaBytes: peak.arrayBuffers - baseline.arrayBuffers,
      digest };
  } finally {
    clearInterval(timer);
    prototype.read = originalRead;
    fs.readFileSync = originalSyncRead;
    syncBuiltinESMExports();
  }
}

async function benchmark() {
  assert.ok(process.argv.length <= 4, 'Usage: bench-database-backup-hashing.mjs <new-report.json> [baseline]');
  const outputPath = resolve(process.argv[2] ?? `.artifacts/resource-bounds/${Date.now()}/database-hashing.json`);
  assert.match(outputPath, /\.json$/u);
  assert.ok(!fs.existsSync(outputPath) && !fs.existsSync(outputPath.replace(/\.json$/u, '.md')),
    'Use a new report path; existing evidence must not be overwritten.');
  const baselineRef = process.argv[3] ?? 'HEAD';
  const baselineCommit = commandText('git', ['rev-parse', '--verify', '--end-of-options', `${baselineRef}^{commit}`]);
  assert.ok(baselineCommit, `Unknown baseline commit: ${baselineRef}`);
  const baselineSource = spawnSync('git', ['show', `${baselineCommit}:${sourcePath}`], { encoding: 'utf8' });
  assert.equal(baselineSource.status, 0, baselineSource.stderr);
  const sources = { before: baselineSource.stdout, after: await readFile(sourcePath, 'utf8') };
  const report = makeReport('Bounded database backup hashing', { sourceBytes, samplesPerVariant,
    order: 'alternating before/after, fresh process per sample', filesystem: 'warm OS cache',
    bufferLimitBytes: 1024 * 1024 }, [sourcePath, 'scripts/performance/bench-database-backup-hashing.mjs']);
  report.comparison = { baselineCommit,
    sourceHashes: Object.fromEntries(Object.entries(sources).map(([mode, text]) => [mode, sha256(text)])),
    dependencies: 'Current lockfile and imported modules for both variants; only database-backup.ts differs.' };
  report.measurement = {
    durationMs: 'performance.now() around one awaited production sha256File call, including filesystem and memory observation',
    firstTimerDelayMs: 'Elapsed time until a zero-delay timer scheduled just before hashing runs; a local event-loop probe',
    bytesRead: 'Actual bytes returned by readFileSync or FileHandle.read; real filesystem calls are forwarded',
    maxReadBufferBytes: 'Maximum whole-file read result or FileHandle.read buffer byteLength',
    peakRssDeltaBytes: 'Maximum sampled process.memoryUsage().rss minus post-import/GC baseline; not resourceUsage().maxRSS or continuous peak',
    peakArrayBuffersDeltaBytes: 'Maximum sampled process.memoryUsage().arrayBuffers minus post-import/GC baseline',
    memorySampling: 'At read boundaries, after hashing and every 2 ms while the event loop is available; RSS and arrayBuffers are separate metrics',
    samples: '5 alternating before/after pairs; one fresh Node process per variant per pair; warm OS filesystem cache',
    percentile: 'nearest rank', ratios: 'before P50 / after P50'
  };
  report.limitations = [
    'Measures the exact private SHA helper used by backup and restore; does not time SQLite backup, staging copies or the entire application.',
    'Synthetic 256 MiB fixture and warm filesystem; no cold-disk or concurrent-user workload is claimed.',
    'RSS/arrayBuffers are deltas from a post-import GC baseline, sampled every 2 ms and at read boundaries. RSS includes allocator/runtime noise; memory metrics are not additive.',
    'The scheduled timer measures local event-loop availability only; five samples do not establish production tail latency.',
    'Both variants include the same per-read memory observation overhead; the new async path has more read callbacks.'
  ];
  fs.mkdirSync('.runtime/tmp', { recursive: true });
  const root = await mkdtemp(resolve('.runtime/tmp/database-hash-bench-'));
  try {
    for (const [mode, contents] of Object.entries(sources)) {
      await build({ stdin: { contents: `${contents}\nexport { sha256File };\n`,
        resolveDir: dirname(resolve(sourcePath)), loader: 'ts' },
        bundle: true, platform: 'node', format: 'esm', target: 'node22',
        external: ['better-sqlite3'], outfile: join(root, `${mode}.mjs`), logLevel: 'silent' });
    }
    const fixturePath = join(root, 'source.db');
    const file = await open(fixturePath, 'wx');
    const block = Buffer.allocUnsafe(1024 * 1024), expected = createHash('sha256');
    for (let index = 0; index < block.length; index++) block[index] = (index * 31 + index % 251) % 256;
    try {
      for (let offset = 0; offset < sourceBytes; offset += block.length) {
        await file.writeFile(block);
        expected.update(block);
      }
    } finally { await file.close(); }
    report.fixture.contentSha256 = expected.digest('hex');
    report.fixtureSha256 = sha256(JSON.stringify(report.fixture));
    const samples = [];
    for (let iteration = 0; iteration < samplesPerVariant; iteration++) {
      for (const mode of iteration % 2 === 0 ? ['before', 'after'] : ['after', 'before']) {
        const run = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url),
          '--worker', join(root, `${mode}.mjs`), fixturePath],
        { encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024 });
        assert.equal(run.status, 0, run.stderr || run.error?.message);
        const sample = JSON.parse(run.stdout);
        assert.equal(sample.digest, report.fixture.contentSha256, 'Full-file digest must be identical.');
        assert.equal(sample.bytesRead, sourceBytes);
        if (mode === 'after') assert.ok(sample.maxReadBufferBytes <= 1024 * 1024);
        samples.push({ iteration: iteration + 1, mode, ...sample });
      }
    }
    report.scenarios = ['before', 'after'].map(mode => {
      const rows = samples.filter(sample => sample.mode === mode);
      return { id: mode, samples: rows, summary: summarizeRows(rows) };
    });
    report.outputEquivalent = true;
    report.status = 'passed';
    const before = report.scenarios[0].summary, after = report.scenarios[1].summary;
    report.ratios = Object.fromEntries(['durationMs', 'firstTimerDelayMs', 'maxReadBufferBytes',
      'peakArrayBuffersDeltaBytes', 'peakRssDeltaBytes'].map(key =>
      [key, after[key].p50 === 0 ? null : before[key].p50 / after[key].p50]));
    console.log(saveReport(outputPath, report));
    console.log(JSON.stringify({ before, after, ratios: report.ratios }, null, 2));
  } finally { await rm(root, { recursive: true, force: true }); }
}

if (process.argv[2] === '--worker') console.log(JSON.stringify(await measure(process.argv[3], process.argv[4])));
else await benchmark();
