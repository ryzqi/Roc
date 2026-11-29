import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {hash, readJson, ROOT} from '../lib/common.mjs';
import {publicScientificSourceLock} from '../adapters/scientific-public/sources.mjs';
import {parsePublicScientificPipelineArgs, runPublicScientificPipeline, selectPublicScientificPipeline}
  from '../adapters/scientific-public-pipeline.mjs';

test('public PDF selection is the locked cohort prefix before any observed outcome', () => {
  const lock = readJson(publicScientificSourceLock), plan = selectPublicScientificPipeline({limit: 4});
  assert.equal(plan.sourceLockHash, hash(lock));
  assert.equal(plan.selected[0].paperId, '1910.06592');
  assert.deepEqual(plan.selected.map(pin => pin.paperId), lock.qasper.pdfCohort.slice(0, 4));
  assert.equal(plan.selectionHash, hash(plan.selected));
  assert.deepEqual(plan.scenarios, ['success', 'embedding-failure-recovery']);
  assert.equal(plan.declaredCohortSize, 45);
  assert.equal(plan.limit, 4);
  assert.equal(plan.partialCohort, true);
  assert.equal(hash(plan), hash(selectPublicScientificPipeline({limit: 4})));
  const complete = selectPublicScientificPipeline({limit: 45, scenario: 'success'});
  assert.equal(complete.selected.length, 45);
  assert.equal(complete.partialCohort, false);
  assert.deepEqual(complete.scenarios, ['success']);
});

test('frozen selection and controlled providers cannot be relabelled as scientific quality', () => {
  const plan = selectPublicScientificPipeline();
  for (const flag of ['scientificBaselineReady', 'releaseEligible', 'scientificQualityMeasured']) {
    assert.equal(plan.componentScope[flag], false);
    assert.throws(() => {plan.componentScope[flag] = true;}, TypeError);
  }
  assert.equal(plan.componentScope.controlledProviders.embedding.transport, 'in-process-no-network');
  assert.equal(plan.componentScope.controlledProviders.paperCard.modelRevision, null);
  assert.throws(() => {plan.selected[0].paperId = 'previously-successful-paper';}, TypeError);
  assert.throws(() => {plan.selected.pop();}, TypeError);
  assert.throws(() => {plan.scenarios.push('success');}, TypeError);
});

test('selection rejects outcome-based overrides, unknown scenarios and ambiguous limits', () => {
  for (const options of [{limit: 0}, {limit: 46}, {limit: 1.5}, {limit: '1'}, {limit: NaN},
    {scenario: 'restart-is-recovery'}, {selected: ['1910.06592']}, {successfulOnly: true},
    {questionId: 'known-answer'}, null, []]) {
    assert.throws(() => selectPublicScientificPipeline(options), /scientific_public_pipeline_/);
  }
});

test('controller argument validation keeps scenario, denominator and timeout explicit', () => {
  assert.deepEqual(parsePublicScientificPipelineArgs(['--limit', '3', '--scenario', 'embedding-failure-recovery',
    '--source-root', '/locked/originals', '--output', '/isolated/run', '--timeout-ms', '120000']),
  {limit: 3, scenario: 'embedding-failure-recovery', sourceRoot: '/locked/originals', outputRoot: '/isolated/run', timeoutMs: 120000});
  for (const args of [['--limit', '0'], ['--limit', '46'], ['--limit', '-1'], ['--limit', '1.0'],
    ['--limit', '1', '--limit', '2'], ['--scenario', 'success', '--scenario', 'both'],
    ['--scenario', 'recovery'], ['--source-root'], ['--output', '--limit'],
    ['--timeout-ms', '999'], ['--timeout-ms', '3600001'], ['--timeout-ms', '1e6'],
    ['--unknown', 'value']]) {
    assert.throws(() => parsePublicScientificPipelineArgs(args), /scientific_public_pipeline_/);
  }
});

test('plan and invalid controller requests perform no parser, provider or output work', async () => {
  const originalFetch = globalThis.fetch, originalConnect = net.Socket.prototype.connect;
  const attempted = [];
  globalThis.fetch = async () => {attempted.push('fetch'); throw new Error('unexpected_fetch');};
  net.Socket.prototype.connect = function () {attempted.push('socket'); throw new Error('unexpected_socket');};
  try {
    selectPublicScientificPipeline({limit: 2});
    await assert.rejects(runPublicScientificPipeline({limit: 46, sourceRoot: '/absent/source'}), /limit_invalid/);
    await assert.rejects(runPublicScientificPipeline({timeoutMs: 1, sourceRoot: '/absent/source'}), /timeout_invalid/);
    assert.deepEqual(attempted, []);
  } finally {globalThis.fetch = originalFetch; net.Socket.prototype.connect = originalConnect;}
  const temporary = mkdtempSync(join(tmpdir(), 'roc-public-pipeline-plan-'));
  try {
    const output = join(temporary, 'must-not-exist'), missingSource = join(temporary, 'missing-source');
    const cli = spawnSync(process.execPath, ['evaluation/adapters/scientific-public-pipeline.mjs', '--plan',
      '--limit', '2', '--source-root', missingSource, '--output', output], {cwd: ROOT, encoding: 'utf8'});
    assert.equal(cli.status, 0, cli.stderr);
    const plan = JSON.parse(cli.stdout);
    assert.equal(plan.limit, 2);
    assert.equal(plan.selected[0].paperId, '1910.06592');
    assert.equal(existsSync(output), false);
    assert.equal(existsSync(missingSource), false);
  } finally {rmSync(temporary, {recursive: true, force: true});}
});
