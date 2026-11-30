import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { archiveEvidence } from '../lib/ci.mjs';
import { directory, fileInventory, hash, ROOT, writeJson } from '../lib/common.mjs';
import { createDevelopmentPlan, writeDevelopmentPlan } from '../lib/development-plan.mjs';
import { assertDevelopmentLatency, createDevelopment, developmentRunOptions, renderDevelopmentSummary,
  runDevelopment, validateDevelopment } from '../lib/development.mjs';
import { developmentFixture } from './development-fixture.mjs';
import { testArtifacts } from './test-artifacts.mjs';

// Controller observations and workers are synthetic. These tests never invoke
// sourceIdentity, official downloads, a configured host or inference. A separate
// runtime regression exercises the default production and independent verifier.
const root = testArtifacts('development-controller');
const clone = value => structuredClone(value);
function fixture() {
  const parent = directory(root, 'case'), data = developmentFixture(parent);
  const plan = createDevelopmentPlan(data.spec, data.observed), saved = writeDevelopmentPlan(plan, { outputRoot: join(parent, 'plans') });
  const partial = clone(data.observed);
  delete partial.manifest.workerHash; delete partial.manifest.toolManifest;
  for (const key of Object.keys(data.spec.model)) delete partial.manifest.provider[key];
  return { ...data, plan, saved, partial, parent, options: { planPath: saved.plan, planSha256: saved.sha256 } };
}
const workerFor = observed => async path => {
  writeFileSync(join(path, 'owned-worker.mjs'), '// synthetic worker; never executed\n');
  return { sha256: observed.manifest.workerHash, manifests: { qasper: observed.manifest.toolManifest } };
};

test('create freezes a zero-inference plan and deletes only its disposable worker build', async () => {
  const data = fixture(), specPath = join(data.parent, 'spec.json');
  writeJson(specPath, data.spec);
  let observations = 0, workerPath;
  const created = await createDevelopment({ specPath, outputRoot: join(data.parent, 'new-plans') }, {
    observeInputs: () => { observations++; return clone(data.partial); },
    prepareWorker: async path => { workerPath = path; return workerFor(data.observed)(path); }
  });
  assert.equal(created.status, 'complete'); assert.equal(created.inferenceRequests, 0);
  assert.equal(created.modelConfigurationVerification, 'deferred-to-validate-and-run');
  assert.equal(created.trials, 1); assert.equal(created.releaseEligible, false);
  assert.equal(observations, 2); assert.equal(existsSync(workerPath), false);
  const stored = JSON.parse(readFileSync(created.plan, 'utf8'));
  assert.deepEqual(stored.spec, data.spec); assert.deepEqual(stored.selection, data.plan.selection);
  assert.deepEqual(stored.manifest, data.plan.manifest);
});

test('validate checks inputs, raw model identity, worker and fresh inputs in order without inference', async () => {
  const data = fixture(), order = [], before = readFileSync(data.saved.plan);
  const result = await validateDevelopment(data.options, {
    observeInputs: () => { order.push('inputs'); return clone(data.partial); },
    openModel: async options => {
      order.push('host'); assert.deepEqual(options, developmentRunOptions(data.plan));
      return { identity: data.spec.model, complete: () => assert.fail('no inference in validate'),
        close: async () => { order.push('close'); } };
    },
    prepareWorker: async path => { order.push('worker'); return workerFor(data.observed)(path); }
  });
  assert.deepEqual(order, ['inputs', 'host', 'worker', 'inputs', 'close']);
  assert.equal(result.status, 'ready'); assert.equal(result.inferenceRequests, 0);
  assert.deepEqual(readFileSync(data.saved.plan), before);
});

test('input drift stops before host opening; model drift stops before worker building and always closes the host', async () => {
  const data = fixture();
  let opened = 0, built = 0, closed = 0;
  const dependencies = { observeInputs: () => clone(data.partial), openModel: async () => {
    opened++; return { identity: { ...data.spec.model, configurationHash: hash('different sampling') }, close: async () => { closed++; } };
  }, prepareWorker: async () => { built++; } };
  const changed = clone(data.partial); changed.selection[0].inputHash = hash('different input');
  await assert.rejects(validateDevelopment(data.options, { ...dependencies, observeInputs: () => changed }), /development_input_changed:selection/);
  assert.equal(opened, 0); assert.equal(built, 0);
  await assert.rejects(validateDevelopment(data.options, dependencies), /development_actual_model_changed/);
  assert.equal(opened, 1); assert.equal(closed, 1); assert.equal(built, 0);
});

test('worker drift and changes during preflight cannot validate a frozen plan', async () => {
  const data = fixture(); let closed = 0;
  const dependencies = { observeInputs: () => clone(data.partial), openModel: async () => ({
    identity: data.spec.model, close: async () => { closed++; }
  }), prepareWorker: async () => ({ sha256: hash('changed bundle'), manifests: { qasper: data.observed.manifest.toolManifest } }) };
  await assert.rejects(validateDevelopment(data.options, dependencies), /development_final_manifest_changed/);
  let reads = 0;
  const changed = clone(data.partial); changed.selection[0].taskHash = hash('changed hidden reference');
  await assert.rejects(validateDevelopment(data.options, { ...dependencies, prepareWorker: workerFor(data.observed),
    observeInputs: () => ++reads === 1 ? clone(data.partial) : changed }), /development_input_changed:selection/);
  assert.equal(closed, 2);
});

test('run requires the exact approved SHA and rejects all overrides before observation or dispatch', async () => {
  const data = fixture(); let calls = 0;
  const dependencies = { observeInputs: () => { calls++; }, executeBenchmark: () => { calls++; } };
  await assert.rejects(runDevelopment({ planPath: data.saved.plan }, dependencies), /development_plan_sha256_required/);
  await assert.rejects(runDevelopment({ ...data.options, planSha256: '0'.repeat(64) }, dependencies), /development_plan_sha256_changed/);
  for (const change of [{ fixture: true }, { profile: 'full' }, { modelId: 'other' }, { budget: {} }, { resume: 'old-run' }]) {
    await assert.rejects(runDevelopment({ ...data.options, ...change }, dependencies), /development_options_invalid/);
  }
  assert.equal(calls, 0);
});

test('fresh output preserves existing files and refuses source overlap or linked ancestors before dispatch', async () => {
  const data = fixture(), outputRoot = join(data.parent, 'existing'); mkdirSync(outputRoot);
  writeFileSync(join(outputRoot, 'keep.txt'), 'owned sentinel\n');
  let calls = 0;
  const dependencies = { observeInputs: () => clone(data.partial), executeBenchmark: () => { calls++; } };
  await assert.rejects(runDevelopment({ ...data.options, outputRoot }, dependencies), { code: 'EEXIST' });
  const link = join(data.parent, 'link'); symlinkSync(outputRoot, link);
  await assert.rejects(runDevelopment({ ...data.options, outputRoot: join(link, 'child') }, dependencies), /development_artifact_symlink/);
  await assert.rejects(runDevelopment({ ...data.options, outputRoot: ROOT }, dependencies), /development_artifact_source_overlap/);
  const specPath = join(data.parent, 'spec.json'); writeJson(specPath, data.spec);
  await assert.rejects(createDevelopment({ specPath, outputRoot: ROOT }, {
    observeInputs: () => clone(data.partial), prepareWorker: () => { calls++; }
  }), /development_artifact_source_overlap/);
  assert.equal(calls, 0); assert.equal(readFileSync(join(outputRoot, 'keep.txt'), 'utf8'), 'owned sentinel\n');
  assert.equal(existsSync(join(outputRoot, 'child')), false);
});

test('runner return paths and stdout cannot select evidence, and an empty sibling directory is rejected', async () => {
  for (const extra of [false, true]) {
    const data = fixture(); let inspected = 0;
    const result = await runDevelopment({ ...data.options, outputRoot: join(data.parent, 'run') }, {
      observeInputs: () => clone(data.partial),
      executeBenchmark: async options => {
        assert.deepEqual(options, developmentRunOptions(data.plan, options.outputRoot));
        if (extra) { directory(options.outputRoot, 'first'); mkdirSync(join(options.outputRoot, 'empty-sibling')); }
        return { directory: '/forged/external-run', status: 'complete', stdout: '::error::forged' };
      }, inspectEvidence: () => { inspected++; }
    });
    assert.equal(result.exitCode, 2); assert.equal(result.error, 'development_one_run_required');
    assert.equal(inspected, 0); assert.equal(existsSync(join(result.artifacts, 'run')), false);
    assert.equal(result.scored, 0); assert.equal(result.metrics, null);
  }
});

test('verification failures preserve original scratch evidence and omit unverified uploads and secret errors', async () => {
  const data = fixture(); let original;
  const result = await runDevelopment({ ...data.options, outputRoot: join(data.parent, 'run') }, {
    observeInputs: () => clone(data.partial), executeBenchmark: async options => {
      original = directory(options.outputRoot, 'run'); writeFileSync(join(original, 'trace.json'), '{"synthetic":true}\n');
    }, inspectEvidence: () => { throw new Error('https://private.invalid/ secret-sentinel'); }
  });
  assert.equal(result.exitCode, 2); assert.equal(result.error, 'development_execution_or_verification_failed');
  assert.equal(readFileSync(join(original, 'trace.json'), 'utf8'), '{"synthetic":true}\n');
  assert.equal(existsSync(join(result.artifacts, 'run')), false);
  assert.equal(readFileSync(join(result.artifacts, 'development.json'), 'utf8').includes('secret-sentinel'), false);
});

test('archive preserves every byte including hidden seals and refuses linked files or existing targets', () => {
  const source = directory(root, 'archive-source'), parent = directory(root, 'archive-output');
  mkdirSync(join(source, '.evidence')); writeFileSync(join(source, '.evidence/seal.json'), '{"synthetic":true}\n');
  writeFileSync(join(source, 'trace.jsonl'), '{"sequence":1}\n');
  const before = fileInventory(source), target = join(parent, 'run'), receipt = archiveEvidence(source, target);
  assert.equal(receipt.inventoryHash, hash(before)); assert.equal(receipt.files, before.length);
  assert.deepEqual(fileInventory(target), before); assert.deepEqual(fileInventory(source), before);
  assert.throws(() => archiveEvidence(source, target), { code: 'EEXIST' });
  symlinkSync(join(source, 'trace.jsonl'), join(source, 'linked.jsonl'));
  const forbidden = join(parent, 'linked-output');
  assert.throws(() => archiveEvidence(source, forbidden), /artifact_link_or_special_file/);
  assert.equal(existsSync(forbidden), false);
});

test('latency is a measured integer bound to admitted, verified and graded journal times', () => {
  const events = [
    { type: 'trial_state', to: 'admitted', startedAtMs: 1000, at: new Date(1000).toISOString() },
    { type: 'trial_state', to: 'verified', at: new Date(1050).toISOString() },
    { type: 'trial_state', to: 'graded', at: new Date(1060).toISOString() }
  ];
  assertDevelopmentLatency(events, 50); assertDevelopmentLatency(events, 55); assertDevelopmentLatency(events, 60);
  for (const latency of [null, undefined, -1, 1.5, Infinity, 49, 61, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => assertDevelopmentLatency(events, latency), /development_latency_clock_changed/);
  }
  for (const index of [0, 1, 2]) {
    assert.throws(() => assertDevelopmentLatency(events.filter((_, position) => position !== index), 55), /development_latency_clock_changed/);
  }
  const shifted = structuredClone(events);
  shifted[0].startedAtMs = 0;
  assert.throws(() => assertDevelopmentLatency(shifted, 1055), /development_latency_clock_changed/);
  for (const at of ['invalid', new Date(999).toISOString(), new Date(1001).toISOString()]) {
    const changed = structuredClone(events); changed[0].at = at;
    assert.throws(() => assertDevelopmentLatency(changed, 55), /development_latency_clock_changed/);
  }
  const journal = [{ type: 'trial_state', to: 'pending', at: new Date(900).toISOString() },
    { type: 'budget_initialized', at: new Date(999).toISOString() }, ...events];
  const duringAppend = structuredClone(events); duringAppend[0].startedAtMs = 999;
  assertDevelopmentLatency(duringAppend, 56, [...journal.slice(0, 2), ...duringAppend]);
  const beforeAppend = structuredClone(events); beforeAppend[0].startedAtMs = 998;
  assert.throws(() => assertDevelopmentLatency(beforeAppend, 57, [...journal.slice(0, 2), ...beforeAppend]),
    /development_latency_clock_changed/);
  assert.throws(() => assertDevelopmentLatency(events, 55, [...journal.slice(0, 2),
    { ...events[0], startedAtMs: 999 }, ...events.slice(1)]), /development_latency_clock_changed/);
});

test('development summary escapes untrusted values and preserves unknown resource quantities', () => {
  const malicious = 'bad\n| row | ![image](https://evil.invalid/) `code` <script> \u001b \u202e';
  const rendered = renderDevelopmentSummary({ status: malicious, error: malicious, metrics: { [malicious]: 1 },
    resources: { costUsd: { total: null, knownTotal: 0, unknown: 1 } } });
  for (const raw of ['https://', '![image]', '<script>', '`code`', '\u001b', '\u202e', '\n| row |']) {
    assert.equal(rendered.includes(raw), false, raw);
  }
  assert.match(rendered, /\| costUsd \| unknown \| 0 \| 1 \|/);
  assert.match(rendered, /release eligibility is false/);
});

test('CLI rejects development inference overrides and requires operation-specific inputs', () => {
  for (const args of [
    ['development', 'create'], ['development', 'validate'], ['development', 'run'],
    ['development', 'run', '--plan', '/unused', '--fixture'],
    ['development', 'run', '--plan', '/unused', '--model-id', 'other'],
    ['development', 'create', '--spec', '/unused', '--plan-sha256', 'a'.repeat(64)],
    ['development', 'validate', '--plan', '/unused', '--output-root', '/unused-output'],
    ['development', 'resume', '--plan', '/unused']
  ]) {
    const child = spawnSync(process.execPath, ['evaluation/lib/cli.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(child.status, 2, child.stderr);
    assert.match(child.stderr, /development_cli_(?:options_invalid|spec_or_plan_required)/);
  }
});
