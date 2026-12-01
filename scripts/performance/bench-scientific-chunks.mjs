import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {cpus, release} from 'node:os';
import {resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

// stdout only. Bundles, fixtures and full baseline outputs stay in memory.
// node scripts/performance/bench-scientific-chunks.mjs [baseline-ref]
const root = fileURLToPath(new URL('../../', import.meta.url));
const baseline = execFileSync('git', ['rev-parse', '--verify', process.argv[2] ?? 'HEAD'],
  {cwd: root, encoding: 'utf8'}).trim();
const files = ['scientific-chunks', 'scientific-text-serializer'].map(name =>
  `src/main/plugins/research/${name}.ts`);
const original = new Map(files.map(file => [resolve(root, file),
  execFileSync('git', ['show', `${baseline}:${file}`], {cwd: root, encoding: 'utf8'})]));
const hash = value => createHash('sha256').update(value).digest('hex');
const sourceHashes = {};
for (const file of files) sourceHashes[file] = {before: hash(original.get(resolve(root, file))),
  after: hash(await readFile(resolve(root, file)))};
const api = {};
for (const variant of ['before', 'after']) {
  const result = await build({absWorkingDir: root, stdin: {resolveDir: root, loader: 'js', contents: `
    export * from './src/main/plugins/research/scientific-chunks.ts';
    export * from './src/main/plugins/research/scientific-text-serializer.ts';
    export * from './src/main/plugins/research/paper-ir-builder.ts';
    export * from './src/main/plugins/research/pdf-table-extractor.ts';
    export * from './src/main/plugins/research/pdf-caption-linker.ts';
    export * from './src/main/plugins/research/pdf-quality-assessor.ts';`},
  bundle: true, platform: 'node', target: 'node22', format: 'esm', write: false, logLevel: 'silent',
  plugins: variant === 'before' ? [{name: 'baseline', setup(builder) {
    builder.onLoad({filter: /\/scientific-(chunks|text-serializer)\.ts$/}, ({path}) =>
      ({contents: original.get(path), loader: 'ts'}));
  }}] : []});
  api[variant] = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const identity = {paperId: 'paper', documentId: 'document', parseId: 'parse', knowledgeDocumentId: 'knowledge',
  sourceHash: 'a'.repeat(64), parserFingerprint: 'b'.repeat(64)};
const block = (id, kind, text, y) => ({id, kind, text, label: kind, locator: 'page 1', imagePath: null,
  locations: [{page: 1, bbox: [10, y, 300, y + 20], coordinateOrigin: 'TOPLEFT'}]});
function fixture({rows, merged = false, unicode = false}) {
  const table = block('table', 'table', 'Original measured results.', 10);
  let html = '<table><tr><th>Method</th><th>Precision</th></tr>';
  for (let i = 0; i < rows; i++) {
    const text = unicode ? `中文实验🧪 é ${i}` : `Measured method ${i}`;
    const name = !merged ? `<td>${text}</td>` : i % 4 === 0 ? `<td rowspan="4">${text}</td>` : '';
    html += `<tr>${name}<td>${i / 100}</td></tr>`;
  }
  table.table = api.after.extractPaperTable(table, {id: 'table', rawHtml: html + '</table>'});
  const blocks = api.after.attachPaperVisuals(unicode ? [
    block('body', 'paragraph', '2 Method\n' + '中文实验🧪 é原始段落。\n\n'.repeat(30) + '3 Results\nOriginal result.', 40),
    block('table-caption', 'paragraph', 'Table 1: 原始测量结果。', 70), table
  ] : [table]);
  const content = {sourceHash: identity.sourceHash, parserFingerprint: identity.parserFingerprint, blocks,
    quality: api.after.assessPdfQuality({pages: [{page: 1, regions: [], coordinateFrame: {
      kind: 'image', page: 1, width: 400, height: 500, unit: 'raster-pixel', coordinateOrigin: 'TOPLEFT'}}], blocks})};
  return api.after.buildPaperIR({identity, content});
}

const cases = [
  {name: '400-row-table', ir: fixture({rows: 400})},
  {name: 'merged-unicode', ir: fixture({rows: 40, merged: true, unicode: true})}
];
const parity = [];
for (const {name, ir} of cases) {
  for (const tokens of [64, 128, 450]) {
    const policy = {tableTokens: tokens, paragraphTokens: tokens};
    const before = api.before.buildScientificChunks(ir, policy);
    const after = api.after.buildScientificChunks(ir, policy);
    assert.deepEqual(after, before, `${name}:${tokens}: full chunk output must match`);
    parity.push({fixture: name, tokens, chunks: after.length, sha256: hash(JSON.stringify(after))});
  }
  for (const rows of [[0], [1], [3], [4, 1], [2, 3], []]) {
    const selection = {objectId: ir.tables[0].id, type: 'table_row_group', rows};
    assert.deepEqual(api.after.serializeScientificChunk(ir, selection, ['Results']),
      api.before.serializeScientificChunk(ir, selection, ['Results']), `${name}: merged cell ordering`);
  }
}

const samples = {before: [], after: []}, sampleCount = 5;
const ir = cases[0].ir, policy = {tableTokens: 128};
const expected = api.before.buildScientificChunks(ir, policy);
assert.deepEqual(api.after.buildScientificChunks(ir, policy), expected);
for (let sample = 0; sample < sampleCount; sample++) {
  for (const variant of sample % 2 ? ['after', 'before'] : ['before', 'after']) {
    const cpu = process.cpuUsage(), start = performance.now();
    const result = api[variant].buildScientificChunks(ir, policy);
    const ms = performance.now() - start, cpuDelta = process.cpuUsage(cpu);
    samples[variant].push({ms, cpuMs: (cpuDelta.user + cpuDelta.system) / 1000});
    assert.deepEqual(result, expected);
  }
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
console.log(JSON.stringify({protocol: 'scientific-chunks/1', baseline, sourceHashes,
  environment: {platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0].model, node: process.version},
  scope: 'Warm in-memory 400-row table; same process, five alternating rounds; excludes PDF/OCR, network, database and bundle setup.',
  sampleCount, parity, measuredOutput: {chunks: expected.length, sha256: hash(JSON.stringify(expected))}, samples,
  medians: Object.fromEntries(['before', 'after'].map(variant => [variant,
    Object.fromEntries(['ms', 'cpuMs'].map(key => [key, median(samples[variant].map(sample => sample[key]))]))]))}, null, 2));
