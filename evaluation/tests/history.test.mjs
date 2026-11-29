import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileInventory, hash, readJson, ROOT, writeJson } from '../lib/common.mjs';
import { analyzeEvaluationHistory, historySpecSchema, renderHistorySummary, writeEvaluationHistory } from '../lib/history.mjs';
import { compareRuns, inspectRun, sealRun, summarize } from '../lib/report.mjs';

// Synthetic sealed scores exercise the controller's projection of existing
// comparison statistics. No workers, models, sourceIdentity or quality data.
function temporary(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roc-history-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function savedRun(root, name, { score = .7, evidence = 'live-model', mutate = () => {} } = {}) {
  const path = join(root, name), selection = Array.from({ length: 5 }, (_, index) =>
    ({ id: `test-${index}`, clusterId: `test-source-${index}` }));
  const manifest = { schemaVersion: 1, suite: 'controller-test-only', runId: hash(name), evidence,
    profile: 'full', split: 'development', selection, repeats: 3, metrics: ['testScore'], exclusions: [],
    source: { commit: 'a'.repeat(40), sourceHash: hash('test-only-source') },
    datasetIdentity: hash('test-only-data'), provider: { model: 'test-only-no-inference' },
    toolManifest: { tools: [{ modelVisibleName: 'read_file', effect: 'read' }] } };
  const trials = selection.flatMap(task => Array.from({ length: 3 }, (_, repeat) => ({
    taskId: task.id, clusterId: task.clusterId, repeat, status: 'scored',
    metrics: { testScore: score }, toolSchemaHash: hash('test-only-schema'), latencyMs: 10,
    usage: { requests: 1, inputTokens: 2, outputTokens: 3, totalTokens: 5,
      costUsd: null, knownCostUsd: 0, unknownCostRequests: 1, unknownUsageRequests: 0, pendingRequests: 0 }
  })));
  mutate(manifest, trials);
  mkdirSync(path);
  writeJson(join(path, 'manifest.json'), manifest); writeJson(join(path, 'trials.json'), trials);
  sealRun(path, summarize(manifest, trials));
  return inspectRun(path);
}
function reference(run) { return { path: run.path, sealHash: run.sealHash }; }
function specFile(root, baseline, entries, overrides = {}) {
  const path = join(root, 'history-spec.json');
  writeJson(path, { schemaVersion: 1, kind: 'evaluation-history', title: 'Test-only fixed baseline',
    baseline: reference(baseline), entries: entries.map((run, index) => ({ id: `candidate-${index}`, candidate: reference(run) })),
    ...overrides });
  return path;
}

test('history schema rejects implicit baselines, duplicate IDs, unpinned inputs and extra controls', () => {
  const spec = { schemaVersion: 1, kind: 'evaluation-history', title: 'test',
    baseline: { path: 'baseline', sealHash: 'a'.repeat(64) },
    entries: [{ id: 'candidate', candidate: { path: 'candidate', sealHash: 'b'.repeat(64) } }] };
  assert(historySpecSchema.safeParse(spec).success);
  for (const invalid of [{ ...spec, baseline: undefined }, { ...spec, latest: true },
    { ...spec, entries: [...spec.entries, ...spec.entries] },
    { ...spec, entries: [{ ...spec.entries[0], candidate: { path: 'candidate' } }] },
    { ...spec, entries: [{ ...spec.entries[0], protocol: { path: 'protocol' } }] }]) {
    assert.equal(historySpecSchema.safeParse(invalid).success, false);
  }
});

test('history keeps explicit order and exact existing statistics against one sealed baseline', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline');
  const improved = savedRun(root, 'improved', { score: .8 }), regressed = savedRun(root, 'regressed', { score: .5 });
  const spec = specFile(root, baseline, [regressed, improved]);
  const originals = [baseline, improved, regressed].map(run => fileInventory(run.path));
  const report = await analyzeEvaluationHistory(spec);
  assert.equal(report.status, 'complete'); assert.equal(report.assessment, 'rejected');
  assert.deepEqual(report.entries.map(entry => entry.candidate.sealHash), [regressed.sealHash, improved.sealHash]);
  for (const [index, candidate] of [regressed, improved].entries()) {
    assert.deepEqual(report.entries[index].comparison, compareRuns(baseline, candidate));
    assert.equal(report.entries[index].comparison.multiplicity.superiority, 'not-preregistered');
    assert.equal(report.entries[index].comparison.resources.candidate.costUsd.total, null);
    assert.equal(report.entries[index].comparison.resources.delta.costUsd, null);
    assert.equal(report.entries[index].releaseEligible, false);
  }
  assert.equal(report.entries[1].comparison.conclusion, 'non-inferior');
  assert.notEqual(report.entries[1].comparison.conclusion, 'superior');
  assert.deepEqual([baseline, improved, regressed].map(run => fileInventory(run.path)), originals);
  assert.equal(report.releaseEligible, false);
  const { historyHash, ...payload } = report;
  assert.equal(historyHash, hash(payload));
});

test('fixture, identical input and contract changes stay blocked without borrowed statistics', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline', { evidence: 'fixture' });
  const fixture = savedRun(root, 'fixture', { evidence: 'fixture', score: 1 });
  const changed = savedRun(root, 'changed', { evidence: 'fixture', mutate: manifest => { manifest.provider.model = 'changed'; } });
  const spec = specFile(root, baseline, [fixture, changed, baseline]);
  const report = await analyzeEvaluationHistory(spec);
  assert.equal(report.assessment, 'blocked');
  assert.equal(report.entries[0].comparison.conclusion, 'insufficient');
  assert.equal(report.entries[0].comparison.metrics.testScore.confidence95, null);
  assert.equal(report.entries[1].comparison.conclusion, 'incompatible');
  assert.deepEqual(report.entries[1].comparison.mismatches, ['provider']);
  assert.equal(report.entries[2].comparison.reason, 'same_run_is_not_independent_evidence');
  assert(report.entries.every(entry => entry.assessment === 'blocked' && entry.releaseEligible === false));
});

test('candidate seal drift, missing paths and linked evidence remain incomplete while retaining other entries', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline'), damaged = savedRun(root, 'damaged');
  const linked = savedRun(root, 'linked'), valid = savedRun(root, 'valid');
  const spec = specFile(root, baseline, [damaged, linked, valid], { entries: [
    { id: 'damaged', candidate: reference(damaged) }, { id: 'linked', candidate: reference(linked) },
    { id: 'missing', candidate: { path: join(root, 'missing'), sealHash: 'a'.repeat(64) } },
    { id: 'valid', candidate: reference(valid) }
  ] });
  appendFileSync(join(damaged.path, 'trials.json'), ' ');
  symlinkSync(join(valid.path, 'trials.json'), join(linked.path, 'outside.json'));
  const report = await analyzeEvaluationHistory(spec);
  assert.equal(report.status, 'incomplete'); assert.equal(report.assessment, 'blocked');
  assert.deepEqual(report.entries.map(entry => entry.status), ['incomplete', 'incomplete', 'incomplete', 'complete']);
  assert.match(report.entries[0].error, /run_evidence_changed/u);
  assert.match(report.entries[1].error, /artifact_link_or_special_file/u);
  assert.equal(report.entries[3].comparison.conclusion, 'non-inferior');
});

test('baseline pin changes and spec links are rejected before any history output', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline'), candidate = savedRun(root, 'candidate');
  const spec = specFile(root, baseline, [candidate], { baseline: { path: baseline.path, sealHash: '0'.repeat(64) } });
  await assert.rejects(() => writeEvaluationHistory(spec, { outputRoot: join(root, 'outputs') }), /history_run_seal_changed/u);
  assert.equal(existsSync(join(root, 'outputs')), false);
  symlinkSync(spec, join(root, 'link.json'));
  await assert.rejects(() => analyzeEvaluationHistory(join(root, 'link.json')), /history_spec_not_regular/u);
});

test('exports preserve all original bytes, create fresh records and reject output inside input runs', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline'), candidate = savedRun(root, 'candidate');
  const spec = specFile(root, baseline, [candidate]), before = [baseline, candidate].map(run => fileInventory(run.path));
  const outputRoot = join(root, 'outputs'), first = await writeEvaluationHistory(spec, { outputRoot });
  const bytes = readFileSync(join(first.directory, 'history.json'));
  const second = await writeEvaluationHistory(spec, { outputRoot });
  assert.notEqual(first.directory, second.directory);
  assert.deepEqual(readFileSync(join(first.directory, 'history.json')), bytes);
  assert.deepEqual([baseline, candidate].map(run => fileInventory(run.path)), before);
  await assert.rejects(() => writeEvaluationHistory(spec, { outputRoot: join(candidate.path, 'new') }), /history_output_overlaps_input/u);
  assert.equal(existsSync(join(candidate.path, 'new')), false);
});

test('PR summary bounds rows and encodes untrusted markup while preserving unknown values', () => {
  const injection = '</table>\n[click](https://example.invalid) | ```\u202e';
  const report = { title: injection, status: 'complete', assessment: 'blocked',
    baseline: { sealHash: 'a'.repeat(64) }, entries: Array.from({ length: 25 }, (_, index) => ({
      id: `${index}-${injection}`, assessment: 'blocked', comparison: { conclusion: 'insufficient',
        metrics: { [injection]: { baseline: null, candidate: 1, delta: null, confidence95: null, decision: 'insufficient' } } }
    })) };
  const text = renderHistorySummary(report);
  assert(!text.includes('</table>')); assert(!text.includes('[click]')); assert(!text.includes('```'));
  assert(!text.includes('\u202e')); assert.match(text, /unknown/u);
  assert(!text.includes('24-')); assert.match(text, /at most 20 entries/u);
});

test('Actions summary appends only to an existing regular file and refuses linked targets', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline'), candidate = savedRun(root, 'candidate');
  const spec = specFile(root, baseline, [candidate]), summaryFile = join(root, 'summary.md');
  appendFileSync(summaryFile, 'existing summary\n');
  await writeEvaluationHistory(spec, { outputRoot: join(root, 'outputs'), summaryFile });
  assert.match(readFileSync(summaryFile, 'utf8'), /^existing summary\n# Roc evaluation history/u);
  const original = readFileSync(summaryFile);
  symlinkSync(summaryFile, join(root, 'summary-link.md'));
  await assert.rejects(() => writeEvaluationHistory(spec, { outputRoot: join(root, 'outputs'),
    summaryFile: join(root, 'summary-link.md') }));
  assert.deepEqual(readFileSync(summaryFile), original);
  await assert.rejects(() => writeEvaluationHistory(spec, { outputRoot: join(root, 'outputs'),
    summaryFile: join(root, 'missing-summary.md') }));
  assert.equal(existsSync(join(root, 'missing-summary.md')), false);
});

test('history CLI records blocked comparisons with exit2 and rejects model/run options', async t => {
  const root = temporary(t), baseline = savedRun(root, 'baseline', { evidence: 'fixture' });
  const candidate = savedRun(root, 'candidate', { evidence: 'fixture' }), spec = specFile(root, baseline, [candidate]);
  const args = [join(ROOT, 'evaluation/lib/cli.mjs'), 'history', '--spec', spec, '--output-root', join(root, 'outputs')];
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.ifError(result.error); assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.assessment, 'blocked'); assert.equal(readJson(join(report.directory, 'history.json')).historyHash, report.historyHash);
  const invalid = spawnSync(process.execPath, [...args, '--fixture'], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  assert.equal(invalid.status, 2); assert.match(invalid.stderr, /history_options_invalid/u);
});
