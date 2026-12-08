import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { hash, sha256 } from '../../../lib/common.mjs';

const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--sources'),
  'usage: node evaluation/reports/tool-exposure/2026-12-08/verify.mjs [--sources]');
const read = path => readFileSync(new URL(path, import.meta.url));
const index = JSON.parse(read('integrity.json'));
const originals = new Map();
const rawInventory = [];
for (const artifact of index.artifacts) {
  assert.match(artifact.path, /^[a-zA-Z0-9.-]+$/u);
  assert.ok(['gzip', 'identity'].includes(artifact.encoding));
  const stored = read(artifact.path);
  assert.equal(stored.length, artifact.bytes, artifact.path);
  assert.equal(sha256(stored), artifact.sha256, artifact.path);
  if (!artifact.original) continue;
  const bytes = artifact.encoding === 'gzip' ? gunzipSync(stored) : stored;
  assert.equal(bytes.length, artifact.original.bytes, artifact.original.path);
  assert.equal(sha256(bytes), artifact.original.sha256, artifact.original.path);
  originals.set(artifact.original.path, bytes);
  rawInventory.push(artifact.original);
}
rawInventory.sort((a, b) => a.path.localeCompare(b.path));
assert.equal(hash(rawInventory), index.rawArchiveInventoryHash);
const report = JSON.parse(originals.get('report.json'));
const inventory = JSON.parse(originals.get('inventory.json'));
const dataset = JSON.parse(originals.get('dataset.json'));
const summary = JSON.parse(read('summary.json'));
assert.equal(hash(report), index.reportHash);
assert.equal(hash(inventory), index.inventoryHash);
assert.equal(hash(dataset), index.datasetHash);
assert.equal(report.provenance.inventoryHash, index.inventoryHash);
assert.equal(report.datasetHash, index.datasetHash);
assert.equal(report.provenance.sourceCommit, index.productionCommit);
assert.equal(report.strategyProvenance.D.provenance.bundleSha256,
  index.productionStrategyBundleSha256);
assert.equal(summary.reportHash, index.reportHash);
assert.equal(summary.sourceCommit, index.productionCommit);
assert.equal(summary.inventoryHash, index.inventoryHash);
assert.equal(summary.datasetHash, index.datasetHash);
assert.deepEqual(summary.gate, report.gate);
assert.deepEqual(summary.semantics, report.semantics);
assert.deepEqual(summary.counts, {
  tasks: Object.values(dataset.splits).flat().length, repeats: report.repeats,
  trials: report.trials.length, implementations: inventory.catalog.length,
  configurations: inventory.scenarios.length
});
assert.deepEqual(summary.strategies, Object.fromEntries(Object.entries(report.summary)
  .map(([id, value]) => [id, {
    scored: value.scored, notRun: value.notRun, exposure: value.exposure,
    model: value.model, bySplit: value.bySplit
  }])));
if (args.includes('--sources')) {
  const root = new URL('../../../../', import.meta.url);
  for (const source of index.sourceFiles) {
    assert.equal(sha256(readFileSync(new URL(source.path, root))), source.sha256, source.path);
  }
}
console.log(JSON.stringify({ verifiedArtifacts: index.artifacts.length,
  verifiedSources: args.includes('--sources') ? index.sourceFiles.length : 0,
  reportHash: index.reportHash, trials: report.trials.length, gate: report.gate }, null, 2));
