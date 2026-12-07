import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { makeReport, saveReport, sha256, summarizeRows } from './report-lib.mjs';

// node scripts/performance/bench-skill-file-preview.mjs <new-report.json> [baseline-ref]
const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const [outputPath, baselineRef = 'HEAD'] = process.argv.slice(2);
assert.ok(outputPath?.endsWith('.json') && process.argv.length <= 4,
  'usage: bench-skill-file-preview.mjs <new-report.json> [baseline-ref]');
assert.ok(!existsSync(outputPath) && !existsSync(outputPath.replace(/\.json$/u, '.md')),
  'skill_preview_benchmark_report_already_exists');
const baseline = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${baselineRef}^{commit}`],
  { cwd: root, encoding: 'utf8' }).trim();
const sourceFile = 'src/main/services/skill-service.ts';
const source = {
  before: execFileSync('git', ['show', `${baseline}:${sourceFile}`], { cwd: root, encoding: 'utf8' }),
  after: readFileSync(sourceFile, 'utf8')
};
const variants = ['before', 'after'];
const fixture = {
  independentRuns: 5,
  fileSizesBytes: [8 * 1024 * 1024, 64 * 1024 * 1024],
  previewBytes: 64 * 1024,
  content: 'ASCII x repeated to the exact file size',
  request: 'SkillService.readFile with id sample, fixture relativePath, and omitted maxBytes'
};
const report = makeReport('skill-file-preview-paired', fixture, [sourceFile,
  'src/main/services/errors.ts', 'src/main/services/skill-state.ts', 'src/main/services/validation.ts',
  'scripts/performance/bench-skill-file-preview.mjs', 'scripts/performance/report-lib.mjs']);
report.baseline = { gitSha: baseline, sourceSha256: sha256(source.before) };
report.measurement = {
  latency: 'performance.now() around one synchronous production SkillService.readFile call, including filesystem byte/memory observation',
  io: 'Actual bytes returned by readFileSync/readSync in the production service only; forwards real filesystem calls',
  memory: 'process.memoryUsage before the call, after each successful service file read, and after the call; maximum sampled RSS/arrayBuffers minus before-call values',
  samples: '5 alternating before/after pairs per file size; one fresh Node process per variant per pair',
  warmup: 'None for the measured service call. Current dependencies import before timing and explicit GC; both variants use the same prewritten fixture; OS cache unchanged',
  percentile: 'nearest rank',
  speedup: 'before latency P50 / after latency P50',
  reduction: 'before bytes-read P50 / after bytes-read P50; memory deltas reported separately'
};
report.limitations = [
  'Only skill-service.ts comes from the baseline commit; local support modules and installed dependencies use the current worktree and lockfile. No metadata or filesystem behavior is stubbed.',
  'Synthetic local text files exercise the real synchronous preview path; images retain full-file behavior and are outside this benchmark.',
  'Fresh processes isolate prior preview allocations, but module import, JIT startup, and OS file cache conditions can affect small latency/RSS measurements. Files are prewritten, not cold-disk fixtures.',
  'RSS and arrayBuffers are separate indicators and must not be added. Memory is sampled at read boundaries and after return, not continuous process peak RSS; arrayBuffers includes the file Buffer.',
  'The filesystem observer calls process.memoryUsage after successful reads; its cost is included in latency for both variants. Compile, dependency import, fixture creation, explicit GC, and output validation/hash are outside timing.',
  'trackedDirty records the shared worktree, including unrelated changes. Only the source hashes listed in this report define the measured local module chain.',
  'These component measurements do not measure total application memory, disk savings, Electron UI latency, user satisfaction, or application-wide speedup.'
];

async function runFixture(config) {
  const { default: assert } = await import('node:assert/strict');
  const { createHash } = await import('node:crypto');
  const service = new SkillService({ skillsDir: config.skillsDir });
  global.gc();
  const beforeMemory = process.memoryUsage();
  const peak = { rss: beforeMemory.rss, arrayBuffers: beforeMemory.arrayBuffers };
  let bytesRead = 0, readCalls = 0, memorySamples = 0;
  const captureMemory = () => {
    const current = process.memoryUsage();
    peak.rss = Math.max(peak.rss, current.rss);
    peak.arrayBuffers = Math.max(peak.arrayBuffers, current.arrayBuffers);
    memorySamples += 1;
  };
  globalThis.skillPreviewMeasurement = {
    observeRead(bytes) {
      bytesRead += bytes;
      readCalls += 1;
      captureMemory();
    }
  };
  const start = performance.now();
  const result = service.readFile({ id: 'sample', relativePath: config.relativePath });
  const latencyMs = performance.now() - start;
  captureMemory();
  delete globalThis.skillPreviewMeasurement;
  assert.deepEqual(result, {
    id: 'sample', relativePath: config.relativePath, kind: 'text', content: 'x'.repeat(config.previewBytes),
    truncated: true, sizeBytes: config.fileBytes
  });
  const outputSha256 = createHash('sha256').update(JSON.stringify(result)).digest('hex');
  console.log(JSON.stringify({
    latencyMs, bytesRead, readCalls, memorySamples,
    baselineRssBytes: beforeMemory.rss, sampledPeakRssBytes: peak.rss,
    rssDeltaBytes: peak.rss - beforeMemory.rss,
    baselineArrayBuffersBytes: beforeMemory.arrayBuffers, sampledPeakArrayBuffersBytes: peak.arrayBuffers,
    arrayBuffersDeltaBytes: peak.arrayBuffers - beforeMemory.arrayBuffers,
    output: { kind: result.kind, contentBytes: Buffer.byteLength(result.content), sizeBytes: result.sizeBytes,
      truncated: result.truncated, sha256: outputSha256 }
  }));
}

const code = {};
for (const variant of variants) {
  const compiled = await build({
    absWorkingDir: root, entryPoints: [sourceFile], bundle: true, platform: 'node', target: 'node22',
    packages: 'external', format: 'esm', write: false, logLevel: 'silent',
    plugins: [{ name: 'preview-observation', setup(builder) {
      // Capture both source snapshots before measuring so later worktree edits cannot change a variant.
      builder.onLoad({ filter: /\/skill-service\.ts$/ }, () => ({ contents: source[variant], loader: 'ts' }));
      builder.onResolve({ filter: /^node:fs$/ }, args => args.importer.endsWith('/skill-service.ts')
        ? { path: args.path, namespace: 'preview-fs' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'preview-fs' }, () => ({ loader: 'js', contents: `
        export * from 'node:fs';
        import * as fs from 'node:fs';
        export function readFileSync(...args) {
          const result = fs.readFileSync(...args);
          globalThis.skillPreviewMeasurement?.observeRead(result.byteLength);
          return result;
        }
        export function readSync(...args) {
          const bytes = fs.readSync(...args);
          globalThis.skillPreviewMeasurement?.observeRead(bytes);
          return bytes;
        }
      ` }));
    } }]
  });
  code[variant] = compiled.outputFiles[0].text;
}

const temporary = mkdtempSync(join(tmpdir(), 'roc-skill-preview-benchmark-'));
try {
  const skillsDir = join(temporary, 'skills');
  mkdirSync(join(skillsDir, 'sample'), { recursive: true });
  const block = Buffer.alloc(64 * 1024, 'x');
  for (const fileBytes of fixture.fileSizesBytes) {
    const relativePath = `preview-${fileBytes / 1024 / 1024}mib.txt`;
    const fd = openSync(join(skillsDir, 'sample', relativePath), 'wx');
    const fixtureHash = createHash('sha256');
    try {
      for (let remaining = fileBytes; remaining > 0;) {
        const bytes = Math.min(remaining, block.length);
        let written = 0;
        while (written < bytes) {
          const count = writeSync(fd, block, written, bytes - written);
          assert.ok(count > 0, 'fixture_write_stalled');
          written += count;
        }
        fixtureHash.update(block.subarray(0, bytes));
        remaining -= bytes;
      }
    } finally {
      closeSync(fd);
    }
    const samples = [];
    for (let iteration = 0; iteration < fixture.independentRuns; iteration += 1) {
      const order = iteration % 2 === 0 ? variants : [...variants].reverse();
      const pair = { iteration: iteration + 1, order, before: null, after: null };
      for (const variant of order) {
        const config = { skillsDir, relativePath, fileBytes, previewBytes: fixture.previewBytes };
        const result = spawnSync(process.execPath, ['--expose-gc', '--input-type=module'], {
          input: `${code[variant]}\nawait (${runFixture.toString()})(${JSON.stringify(config)});`,
          encoding: 'utf8', cwd: root, maxBuffer: 1024 * 1024, timeout: 30_000
        });
        assert.equal(result.error, undefined, `${variant}: ${result.error?.message}`);
        assert.equal(result.status, 0, `${variant}: ${result.stderr || `worker_failed:${result.status}`}`);
        pair[variant] = JSON.parse(result.stdout);
      }
      assert.deepEqual(pair.after.output, pair.before.output, `output parity: ${relativePath}, round ${iteration + 1}`);
      samples.push(pair);
    }
    const rows = samples.map(pair => Object.fromEntries(variants.flatMap(variant =>
      ['latencyMs', 'bytesRead', 'rssDeltaBytes', 'arrayBuffersDeltaBytes'].map(metric =>
        [`${variant}${metric[0].toUpperCase()}${metric.slice(1)}`, pair[variant][metric]]))));
    const summary = summarizeRows(rows);
    report.scenarios.push({ id: relativePath, fileBytes, fileSha256: fixtureHash.digest('hex'), samples, summary,
      speedupP50: summary.beforeLatencyMs.p50 / summary.afterLatencyMs.p50,
      bytesReadReductionP50: summary.beforeBytesRead.p50 / summary.afterBytesRead.p50,
      arrayBuffersDeltaReductionP50: summary.afterArrayBuffersDeltaBytes.p50 === 0 ? null
        : summary.beforeArrayBuffersDeltaBytes.p50 / summary.afterArrayBuffersDeltaBytes.p50 });
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
report.status = 'passed';
report.completedRuns = fixture.independentRuns;
console.log(saveReport(outputPath, report));
for (const scenario of report.scenarios) {
  console.log(`${scenario.id}: ${scenario.summary.beforeLatencyMs.p50.toFixed(3)} -> ${scenario.summary.afterLatencyMs.p50.toFixed(3)} ms; ${scenario.speedupP50.toFixed(1)}x; bytes read ${scenario.bytesReadReductionP50.toFixed(0)}x lower`);
}
