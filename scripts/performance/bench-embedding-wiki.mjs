import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {cpus, totalmem} from 'node:os';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {importTypeScriptModule} from '../lib/bundle-ts.mjs';
import {loadScientificSearchApi} from '../../tests/unit/fixtures/scientific-search-fixture.mjs';
import {scientificWikiFixture} from '../../tests/unit/fixtures/scientific-wiki-fixture.mjs';

// Run from the repository root. Source bundles stay in memory; the existing
// fixture owns and removes its isolated PDF, database and parser outputs.
if (!global.gc) throw new Error('Run with node --expose-gc scripts/performance/bench-embedding-wiki.mjs <baseline-commit>');
const baseline = execFileSync('git', ['rev-parse', '--verify', `${process.argv[2] ?? 'HEAD'}^{commit}`], {encoding: 'utf8'}).trim();
const sha256 = value => createHash('sha256').update(value).digest('hex');
const paths = ['src/main/plugins/research/embedding-batches.ts', 'src/main/plugins/research/wiki-scientific-synthesis.ts'];
const identity = [];
async function pair(path) {
  const source = execFileSync('git', ['show', `${baseline}:${path}`], {encoding: 'utf8'});
  const result = await build({stdin: {contents: source, resolveDir: resolve('src/main/plugins/research'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
  const before = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  const after = await importTypeScriptModule(path, {platform: 'node'});
  identity.push({path, before: sha256(source), after: sha256(readFileSync(path))});
  return {before, after};
}
const embedding = await pair(paths[0]), wiki = await pair(paths[1]);
const samples = 5, rows = [], signal = new AbortController().signal;
const texts = Array.from({length: 4000}, (_, index) =>
  `Scientific source chunk ${index} reports measured results in the original table.`);
for (const api of Object.values(embedding)) {
  await api.embedTokenBatches(['warm same tokenizer'], 3, async () => [[1, 2, 3]], signal, () => {});
}
for (let sample = 0; sample < samples; sample++) {
  for (const mode of sample % 2 ? ['after', 'before'] : ['before', 'after']) {
    global.gc();
    const memory = process.memoryUsage(), start = performance.now(), stop = new Error('first-request-probe-complete');
    await assert.rejects(() => embedding[mode].embedTokenBatches(texts, 1536, async () => {
      const ms = performance.now() - start;
      global.gc();
      rows.push({scenario: 'embedding-first-request', mode, sample, ms,
        retainedHeapMiB: (process.memoryUsage().heapUsed - memory.heapUsed) / 2 ** 20});
      throw stop;
    }, signal, () => {}), error => error === stop);
  }
}

// Vary Unicode, provider rejection, dimensions and transport concurrency.
// Compatibility requires identical request bytes/order, pooled Float32 bytes,
// and whole-input checkpoints, not merely numerically similar vectors.
let seed = 73192;
const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
for (let sample = 0; sample < 30; sample++) {
  const inputs = Array.from({length: 1 + Math.floor(random() * 12)}, (_, index) =>
    ['Original F1 0.982 ± 0.01; ', '数学 🧪 e\u0301 \\theta = x; ', 'Table | label | 98.2%\n'][index % 3]
      .repeat(1 + Math.floor(random() * 50)));
  const policy = {maxItems: 1 + Math.floor(random() * 4), maxBatchTokens: 64, maxInputTokens: 24, providerContextTokens: 48};
  const dimensions = 1 + Math.floor(random() * 12), outcomes = [];
  for (const api of Object.values(embedding)) {
    const sent = [], checkpoints = [];
    const blobs = await api.embedTokenBatches(inputs, dimensions, async batch => {
      sent.push([...batch]);
      if (sample % 3 === 0 && (batch.length > 1 || batch[0].length > 70)) throw new Error('embedding_provider_input_limit');
      return batch.map(text => Array.from({length: dimensions}, (_, index) =>
        (text.charCodeAt(index % text.length) || 1) * (index % 2 ? -1 : 1)));
    }, signal, () => {}, policy, completed => checkpoints.push(completed), sample % 2 ? 2 : 1);
    outcomes.push({blobs, sent, checkpoints});
  }
  assert.deepEqual(outcomes[1], outcomes[0]);
}

const api = await loadScientificSearchApi();
let fixture;
try {
  const services = await importTypeScriptModule('src/main/plugins/research/scientific-extraction-service.ts',
    {platform: 'node', external: ['@napi-rs/canvas'], tempDir: '.runtime/tmp'});
  fixture = await scientificWikiFixture(api, services);
  await fixture.publishKnowledge();
  const basis = {knowledge: [await fixture.readKnowledge()]};
  const targets = [{id: 'results', title: 'results'}, {id: 'methods', title: 'methods'}, {id: 'equations', title: 'equations'}];
  const table = basis.knowledge[0].objects.tables[0];
  table.data.rawHtml += ' complete-source-token'.repeat(10000);
  const expected = wiki.before.fitScientificWikiBasis(basis, targets, 12000);
  assert.deepEqual(wiki.after.fitScientificWikiBasis(basis, targets, 12000), expected);
  for (let sample = 0; sample < samples; sample++) {
    for (const mode of sample % 2 ? ['after', 'before'] : ['before', 'after']) {
      global.gc();
      const start = performance.now(), cpu = process.cpuUsage();
      const result = wiki[mode].fitScientificWikiBasis(basis, targets, 12000);
      const ms = performance.now() - start, used = process.cpuUsage(cpu);
      assert.deepEqual(result, expected);
      rows.push({scenario: 'wiki-fit-oversized-object', mode, sample, ms,
        cpuMs: (used.user + used.system) / 1000, entries: result.entries.size, tokens: result.inputTokens});
    }
  }
  for (const suffix of ['', ' complete original'.repeat(2000), ' complete original'.repeat(10000)]) {
    for (const budget of [3000, 6000, 12000, 16000]) {
      table.data.rawHtml = suffix + '<table><tr><td>90</td></tr></table>';
      assert.deepEqual(wiki.after.fitScientificWikiBasis(basis, targets, budget), wiki.before.fitScientificWikiBasis(basis, targets, budget));
    }
  }
} finally {
  try {await fixture?.finish();} finally {api.dispose();}
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const summary = [];
for (const scenario of ['embedding-first-request', 'wiki-fit-oversized-object']) {
  for (const mode of ['before', 'after']) {
    const selected = rows.filter(row => row.scenario === scenario && row.mode === mode);
    summary.push({scenario, mode, medianMs: median(selected.map(row => row.ms)),
      ...(scenario === 'embedding-first-request' ? {medianRetainedHeapMiB: median(selected.map(row => row.retainedHeapMiB))}
        : {medianCpuMs: median(selected.map(row => row.cpuMs))})});
  }
}
console.log(JSON.stringify({baseline, environment: {platform: process.platform, arch: process.arch, node: process.version,
  cpu: cpus()[0]?.model, memoryBytes: totalmem()}, identity, samples, embeddingInputs: texts.length, dimensions: 1536,
  compatibility: {embeddingCases: 30, wikiCases: 12, exact: true}, summary, rows,
  limitations: ['Local preprocessing only; no real provider latency, OCR throughput, or LLM output-quality claim.',
    'Baseline target files use current shared dependencies; source hashes identify each side.',
    'Retained JS heap after forced GC is not process footprint or peak allocation.',
    'Wiki uses an isolated controlled scientific fixture with an oversized original table, not a user-corpus estimate.',
    'Bundles, generated PDF/parser output and fixture databases are removed; report is stdout only.']}, null, 2));
