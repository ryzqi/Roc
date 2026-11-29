import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { auditEvaluation, renderEvaluationAudit, validateEvaluationDefinitions, writeEvaluationAudit } from '../lib/audit.mjs';
import { hash, readJson, ROOT } from '../lib/common.mjs';
import { testArtifacts } from './test-artifacts.mjs';

const root = testArtifacts('evaluation-audit');
const definitions = () => [
  readJson(new URL('../lib/registry.json', import.meta.url)),
  readJson(new URL('../datasets/registry.json', import.meta.url)),
  readJson(new URL('../datasets/sources.lock.json', import.meta.url))
];
test('readiness audit validates all entrypoints without granting quality from registered source pins', async () => {
  const report = await auditEvaluation({ sourcesRoot: join(root, 'absent-sources') });
  assert.equal(report.status, 'complete');
  assert.equal(report.modelCalls, 0); assert.equal(report.externalCalls, 0);
  assert.equal(report.qualityReady, false); assert.equal(report.releaseEligible, false);
  assert.equal(report.suites.length, definitions()[0].suites.length);
  assert.equal(report.sources.length, definitions()[1].sources.length);
  for (const id of ['bfcl', 'scifact', 'locomo', 'injecagent', 'qasper']) {
    const source = report.sources.find(value => value.id === id);
    assert.equal(source.sourceLockStatus, 'verified');
    assert.equal(source.snapshotStatus, 'missing');
    assert.equal(source.sourceVerified, false);
    assert.equal(source.qualityStatus, 'blocked');
  }
  assert.equal(report.scientificRag.scientificBaselineReady, false);
  assert.ok(report.unregisteredTaskSpecs.some(spec => spec.id === 'scientific-e2e' && spec.entrypoint === null));
  const { auditHash, ...payload } = report;
  assert.equal(auditHash, hash(payload));
});
test('definition audit rejects duplicate IDs, omitted suite membership and incomplete source-lock coverage', () => {
  const mutations = [
    ([registry]) => { registry.suites.push(structuredClone(registry.suites[0])); },
    ([registry]) => { registry.tracks[0].suites.shift(); },
    ([, , lock]) => { lock.sources.pop(); },
    ([, sources]) => { sources.sources[0].revision = 'wrong-revision'; },
    ([, , lock]) => { lock.sources[0].artifacts[0].sha256 = 'bad-hash'; },
    ([, , lock]) => { lock.sources[0].artifacts.push(structuredClone(lock.sources[0].artifacts[0])); }
  ];
  for (const mutate of mutations) {
    const input = definitions(); mutate(input);
    assert.throws(() => validateEvaluationDefinitions(...input), /evaluation_audit_/);
  }
  assert.doesNotThrow(() => validateEvaluationDefinitions(...definitions()));
});
test('audit writer retains JSON hashes and explicit blocked scientific qualification', async () => {
  const report = await writeEvaluationAudit(root, { sourcesRoot: join(root, 'absent-sources') });
  const saved = readJson(join(report.directory, 'audit.json'));
  assert.equal(saved.auditHash, report.auditHash);
  assert.equal(saved.qualityReady, false);
  assert.match(renderEvaluationAudit(saved), /blocked \/ not evaluated/u);
  const malicious = structuredClone(saved);
  malicious.sources[0].id = '<script>|[source](bad)\n`';
  const text = renderEvaluationAudit(malicious);
  assert.equal(text.includes('<script>'), false);
  assert.equal(text.includes('[source](bad)'), false);
  assert.equal(text.includes('\n`'), false);
});

test('a damaged local snapshot remains invalid and cannot be credited as verified source identity', async () => {
  const sourcesRoot = join(root, 'damaged-sources');
  const bfcl = definitions()[2].sources.find(source => source.id === 'bfcl');
  const snapshot = join(sourcesRoot, 'bfcl', bfcl.revision);
  mkdirSync(snapshot, { recursive: true });
  writeFileSync(join(snapshot, 'LICENSE'), 'damaged bytes\n');
  const report = await auditEvaluation({ sourcesRoot });
  const source = report.sources.find(value => value.id === 'bfcl');
  assert.equal(source.snapshotStatus, 'invalid');
  assert.equal(source.sourceVerified, false);
  assert.equal(source.qualityStatus, 'blocked');
  assert.ok(report.issues.some(issue => issue.subject === 'bfcl' && issue.code === 'source_snapshot_invalid'));
});

test('the canonical audit CLI writes an offline report and rejects model/run options', () => {
  const child = spawnSync(process.execPath, ['evaluation/lib/cli.mjs', 'audit',
    '--sources-root', join(root, 'absent-sources'), '--output-root', root],
  { cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.status, 'complete');
  assert.equal(report.qualityReady, false);
  assert.equal(report.modelCalls, 0);
  assert.equal(report.externalCalls, 0);
  assert.equal(readJson(join(report.directory, 'audit.json')).auditHash, report.auditHash);
  for (const options of [['--fixture'], ['--suite', 'qasper'], ['--provider-id', 'unused']]) {
    const invalid = spawnSync(process.execPath, ['evaluation/lib/cli.mjs', 'audit', ...options],
      { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
    assert.equal(invalid.status, 2);
    assert.equal(JSON.parse(invalid.stderr).error, 'offline_audit_options_invalid');
  }
});
