import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, open, realpath, rm} from 'node:fs/promises';
import {cpus, release, tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {importTypeScriptModule} from '../lib/bundle-ts.mjs';

// stdout only; owned source data and temporary module bundles are always removed.
const sourceBytes = 256 * 1024 * 1024;
const sampleCount = 5;
const workerMode = process.argv[2] === '--worker' ? process.argv[3] : null;

async function measure(mode, root) {
  assert.ok(mode === 'before' || mode === 'after');
  const api = await importTypeScriptModule('src/main/plugins/research/research-files.ts',
    {platform: 'node', tempDir: '.runtime/tmp'});
  global.gc();
  const baseline = process.memoryUsage();
  const peak = {rss: baseline.rss, arrayBuffers: baseline.arrayBuffers};
  const sample = () => {
    const memory = process.memoryUsage();
    for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], memory[key]);
  };
  const timer = setInterval(sample, 2), started = performance.now();
  try {
    const result = mode === 'before'
      ? {sha256: api.researchContentHash(await api.readResearchFile(root, 'source.pdf', sourceBytes))}
      : await api.inspectResearchFile(root, 'source.pdf', sourceBytes);
    sample();
    return {mode, ms: performance.now() - started, rssDelta: peak.rss - baseline.rss,
      arrayBuffersDelta: peak.arrayBuffers - baseline.arrayBuffers, sha256: result.sha256};
  } finally {clearInterval(timer);}
}

async function benchmark() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-inspection-bench-')));
  try {
    const file = await open(join(root, 'source.pdf'), 'wx');
    const block = Buffer.allocUnsafe(1024 * 1024);
    for (let i = 0; i < block.length; i++) block[i] = (i * 31 + i % 251) % 256;
    try {
      for (let i = 0; i < sourceBytes / block.length; i++) await file.writeFile(block);
    } finally {await file.close();}
    const samples = [];
    for (let i = 0; i < sampleCount; i++) for (const mode of i % 2 === 0 ? ['before', 'after'] : ['after', 'before']) {
      const run = spawnSync(process.execPath,
        ['--expose-gc', fileURLToPath(import.meta.url), '--worker', mode, root], {encoding: 'utf8'});
      if (run.status !== 0) throw new Error(run.stderr || `inspection_benchmark_worker_failed:${run.status}`);
      samples.push(JSON.parse(run.stdout));
    }
    assert.equal(new Set(samples.map(sample => sample.sha256)).size, 1);
    const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    return {protocol: 'file-verification/1',
      scope: 'Synthetic source verification only; warm filesystem, fresh process per sample, not PDF or OCR throughput',
      environment: {platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0].model, node: process.version},
      sourceBytes, sampleCount, samples,
      medians: Object.fromEntries(['before', 'after'].map(mode => [mode,
        Object.fromEntries(['ms', 'rssDelta', 'arrayBuffersDelta'].map(key =>
          [key, median(samples.filter(sample => sample.mode === mode).map(sample => sample[key]))]))]))};
  } finally {await rm(root, {recursive: true, force: true});}
}

console.log(JSON.stringify(workerMode === null ? await benchmark() : await measure(workerMode, process.argv[4]), null, 2));
