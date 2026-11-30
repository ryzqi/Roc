import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directory, EVAL_ROOT, hash, ROOT, sha256 } from '../lib/common.mjs';
import { assertDevelopmentInputs, assertDevelopmentManifest, assertDevelopmentModel, createDevelopmentPlan,
  developmentProfiles, loadDevelopmentPlan, loadDevelopmentSpec, writeDevelopmentPlan } from '../lib/development-plan.mjs';
import { developmentFixture } from './development-fixture.mjs';

// These are synthetic controller observations for contract counterexamples.
// Archive/worker hashes and verified labels below are stubs, not model scores or
// qualified official data. No test calls sourceIdentity, opens a host or worker,
// downloads an archive, or invokes an inference transport.
const root = directory(join(ROOT, '.runtime/evaluation-tests'), 'development-plan');
const external = mkdtempSync(join(realpathSync(tmpdir()), 'roc-development-plan-'));
after(() => { rmSync(root, { recursive: true, force: true }); rmSync(external, { recursive: true, force: true }); });
const clone = value => structuredClone(value);
const omit = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const retag = value => ({ ...value, hash: hash(omit(value, ['hash'])) });
const fixture = (profile = 'smoke') => developmentFixture(root, profile);
function planFor(profile = 'smoke') {
  const { spec, observed } = fixture(profile);
  return { plan: createDevelopmentPlan(spec, observed), spec, observed };
}
function refreshSource(source) {
  source.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  source.sourceHash = hash(source.files);
}
function replaceBudget(data, budget) {
  data.spec.budget = budget;
  data.observed.manifest.budget = budget;
  data.observed.manifest.provider.budget = budget;
  data.observed.manifest.executionPolicy.budget = budget;
}
function rawFile(name, value) {
  const parent = directory(root, 'raw'), path = join(parent, name);
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return path;
}

for (const profile of ['smoke', 'fast', 'full']) {
  test(`${profile} freezes original IDs, source clusters, exact ordering and development repeats`, () => {
    const { plan, spec, observed } = planFor(profile);
    assert.equal(plan.manifest.split, 'development');
    assert.equal(plan.selection.length, developmentProfiles[profile].limit);
    assert.equal(plan.trialOrder.length, plan.selection.length * developmentProfiles[profile].repeats);
    assert.deepEqual(plan.selection, observed.selection);
    assert.deepEqual(plan.trialOrder.slice(0, developmentProfiles[profile].repeats),
      Array.from({ length: developmentProfiles[profile].repeats }, (_, repeat) => ({
        taskId: observed.selection[0].id, clusterId: observed.selection[0].clusterId, repeat
      })));
    assert.deepEqual(plan.manifest.source, observed.manifest.source);
    assert.deepEqual(plan.manifest.provider.budget, spec.budget);
    assert.equal(plan.sampling.configurationHash, spec.model.configurationHash);
    assert.equal(plan.sampling.wireTemperatureIsNotNative, true);
    assert.deepEqual(plan.scoring, { kind: 'native-qasper-grader', scorerHash: observed.manifest.scorerHash, judge: 'none' });
    assert.equal(Object.isFrozen(plan), true);
    assert.equal(Object.isFrozen(plan.spec.budget.pricing.rates), true);
    assertDevelopmentInputs(plan, observed);
    assertDevelopmentModel(plan, spec.model);
    assertDevelopmentManifest(plan, observed.manifest);
  });
}
test('creation copies caller observations and excludes only ordinary run metadata', () => {
  const { spec, observed } = fixture();
  observed.manifest.promptHash = hash('synthetic prompt');
  const plan = createDevelopmentPlan(spec, observed);
  observed.selection[0].inputHash = hash('changed caller input');
  spec.budget.maxModelRequests = 1;
  assert.notEqual(plan.selection[0].inputHash, observed.selection[0].inputHash);
  assert.equal(plan.spec.budget.maxModelRequests, 1000);
  assert.equal(plan.manifest.runId, undefined);
  assert.equal(plan.manifest.promptHash, hash('synthetic prompt'));
  const actual = clone(plan.manifest);
  Object.assign(actual, { runId: 'new-run', command: ['development', 'run'], trigger: 'workflow_dispatch',
    createdAt: new Date().toISOString(), startedAtMs: Date.now() });
  assertDevelopmentManifest(plan, actual);
  actual.promptHash = hash('changed prompt');
  assert.throws(() => assertDevelopmentManifest(plan, actual), /development_final_manifest_changed/u);
});
test('spec rejects alternate suites, profiles, splits and every task or transport override', () => {
  for (const change of [
    { suite: 'rag-paper-qa' }, { profile: 'holdout' }, { profile: 'release' }, { split: 'holdout' }, { split: 'release' },
    { split: 'fixture' }, { fixture: true }, { task: 'original-question-1' }, { repeat: 3 }, { limit: 5 },
    { suiteOverrides: ['qasper'] }, { providerId: 'other' }, { modelId: 'other' }, { temperature: 0 },
    { judge: 'model-judge' }, { resume: '/tmp/previous' }, { schemaVersion: 2 }
  ]) {
    const data = fixture();
    assert.throws(() => createDevelopmentPlan({ ...data.spec, ...change }, data.observed), /development_spec_invalid/u);
  }
});
test('all budget ceilings and pricing must be explicit, preserving valid zero ceilings', () => {
  const keys = ['maxModelRequests', 'maxInputTokens', 'maxOutputTokens', 'maxEstimatedCostUsd', 'maxTaskDurationMs', 'maxRunDurationMs', 'pricing'];
  for (const key of keys) {
    const data = fixture(), budget = omit(data.spec.budget, [key]);
    replaceBudget(data, budget);
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_spec_invalid/u, key);
  }
  for (const [key, value] of [['maxModelRequests', -1], ['maxInputTokens', 1.5], ['maxRunDurationMs', Infinity],
    ['maxTaskDurationMs', 2147483648], ['maxRequests', 1]]) {
    const data = fixture();
    replaceBudget(data, { ...data.spec.budget, [key]: value });
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_spec_invalid/u);
  }
  const data = fixture();
  replaceBudget(data, { ...data.spec.budget, maxModelRequests: 0, maxEstimatedCostUsd: 0 });
  assert.equal(createDevelopmentPlan(data.spec, data.observed).spec.budget.maxModelRequests, 0);
});
test('USD pricing has a version, finite rates and a unique exact provider-model binding', () => {
  const { spec } = fixture(), pricing = spec.budget.pricing;
  for (const changed of [
    { ...pricing, version: '' }, { ...pricing, currency: 'EUR' }, { ...pricing, schemaVersion: 2 },
    { ...pricing, rates: [] }, { ...pricing, rates: [...pricing.rates, ...pricing.rates] },
    { ...pricing, rates: [{ ...pricing.rates[0], providerId: 'other' }] },
    { ...pricing, rates: [{ ...pricing.rates[0], model: 'other' }] },
    { ...pricing, rates: [{ ...pricing.rates[0], inputUsdPerMillionTokens: -1 }] },
    { ...pricing, rates: [{ ...pricing.rates[0], outputUsdPerMillionTokens: Infinity }] }
  ]) {
    const data = fixture();
    replaceBudget(data, { ...data.spec.budget, pricing: changed });
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_spec_invalid/u);
  }
});
test('provider limits are explicit, use the native provider validator and never permit credentials', () => {
  for (const change of [
    { maxInputBytes: undefined }, { requestTimeoutMs: undefined }, { taskTimeoutMs: undefined },
    { maxInputBytes: 1023 }, { requestTimeoutMs: 99 }, { taskTimeoutMs: 999 }, { apiKey: 'synthetic-secret' }
  ]) {
    const data = fixture();
    data.spec.providerOptions = { ...data.spec.providerOptions, ...change };
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_spec_invalid/u);
  }
  const data = fixture();
  data.observed.manifest.provider.apiKey = 'synthetic-secret';
  assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_provider_contract_changed/u);
});
test('complete actual native identity is required and host drift is rejected independently', () => {
  const { plan, spec } = planFor();
  for (const key of Object.keys(spec.model)) {
    const missing = omit(spec.model, [key]);
    assert.throws(() => assertDevelopmentModel(plan, missing), /development_actual_model_identity_invalid/u, key);
  }
  for (const change of [
    { providerId: 'other' }, { providerType: 'anthropic_compatible' }, { model: 'other' },
    { configurationHash: hash('changed native sampling') }, { maxOutputTokens: 128 },
    { contextWindowTokens: 32768 }, { applicationName: 'Electron' }
  ]) assert.throws(() => assertDevelopmentModel(plan, { ...spec.model, ...change }), /development_actual_model_changed/u);
  for (const change of [{ source: 'direct-api' }, { transport: 'http' }, { extraIdentity: true }]) {
    assert.throws(() => assertDevelopmentModel(plan, { ...spec.model, ...change }), /development_actual_model_identity_invalid/u);
  }
  assert.throws(() => assertDevelopmentModel(plan, { ...spec.model, providerId: ` ${spec.model.providerId}` }),
    /development_actual_model_identity_invalid/u, 'raw host identities are never silently trimmed');
  const data = fixture();
  data.spec.model.source = 'roc-settings ';
  assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_spec_invalid/u);
});
test('static inputs validate before host opening without requiring worker products', () => {
  const { plan, observed, spec } = planFor();
  const before = clone(observed);
  before.manifest = omit(before.manifest, ['workerHash', 'toolManifest']);
  before.manifest.provider = omit(before.manifest.provider, Object.keys(spec.model));
  const beforeBytes = JSON.stringify(before);
  assertDevelopmentInputs(plan, before);
  assert.equal(JSON.stringify(before), beforeBytes, 'pre-host guards cannot enrich caller observations with expected identity');
  for (const key of ['maxInputBytes', 'requestTimeoutMs', 'taskTimeoutMs', 'budget', 'temperature']) {
    const incomplete = clone(before);
    delete incomplete.manifest.provider[key];
    assert.throws(() => assertDevelopmentInputs(plan, incomplete), /development_provider_contract_changed/u);
  }
  assert.throws(() => assertDevelopmentManifest(plan, before.manifest), /development_manifest_contract_required/u);
});
test('source identity rejects inconsistent hashes, missing lock contracts, duplicate or traversing inventory paths', () => {
  for (const mutate of [
    source => { source.sourceHash = hash('forged source hash'); },
    source => { source.lockfileHash = hash('wrong lock'); },
    source => { source.files.push(clone(source.files[0])); refreshSource(source); },
    source => { source.files[0].path = '../escape'; refreshSource(source); },
    source => { source.files[0].path = '/absolute'; refreshSource(source); },
    source => { source.files[0].path = 'evaluation\\escape'; refreshSource(source); },
    source => { source.files[0].path = 'uncovered/file'; refreshSource(source); },
    source => { source.files.reverse(); source.sourceHash = hash(source.files); },
    source => { source.files = source.files.filter(file => file.path !== 'evaluation/lib/sources.lock.json'); refreshSource(source); },
    source => { source.files.find(file => file.path === 'evaluation/lib/data.mjs').sha256 = hash('different data code'); refreshSource(source); },
    source => { source.commit = 'unknown'; },
    source => { source.dirty = 'false'; }
  ]) {
    const data = fixture();
    mutate(data.observed.manifest.source);
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_source_/u);
  }
});
test('complete source, runtime environment and lock drift cannot reuse a frozen plan', () => {
  const { plan, observed } = planFor();
  for (const mutate of [
    source => { source.commit = 'b'.repeat(40); },
    source => { source.dirty = true; },
    source => { source.files.find(file => file.path === 'src/main/example.ts').sha256 = hash('different source'); refreshSource(source); },
    source => {
      source.lockfileHash = hash('different lock');
      source.files.find(file => file.path === 'pnpm-lock.yaml').sha256 = source.lockfileHash;
      refreshSource(source);
    }
  ]) {
    const actual = clone(observed);
    mutate(actual.manifest.source);
    assert.throws(() => assertDevelopmentInputs(plan, actual), /development_input_manifest_changed/u);
  }
  const environment = clone(observed);
  environment.manifest.environment.arch = 'x64';
  assert.throws(() => assertDevelopmentInputs(plan, environment), /development_environment_changed/u);
});
test('unverified, synthetic or damaged official qualification cannot create a trusted plan', () => {
  for (const mutate of [
    data => { data.qasperQualification.status = 'unverified'; },
    data => { data.qasperQualification.hash = hash('forged qualification'); },
    data => { data.datasetManifest.provenance.version = 'synthetic'; },
    data => { data.datasetManifest.inventory[0].sha256 = hash('changed official member'); },
    data => { data.qasperQualification.sourceContract.source.archiveSha256 = hash('alternate archive'); },
    data => { data.qasperQualification.datasetIdentity = hash('other dataset'); },
    data => { data.qasperQualification.tasksSha256 = hash('other task bytes'); },
    data => { data.qasperQualification.supportedTaskCount = 59; }
  ]) {
    const data = fixture();
    mutate(data.observed);
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_(?:observations_invalid|official_qasper_required)/u);
  }
});
test('a self-consistent changed dataset identity still cannot reuse the original plan', () => {
  const { plan, observed } = planFor(), actual = clone(observed), dataset = actual.datasetManifest;
  dataset.inventory.find(file => file.path === 'tasks.json').sha256 = hash('different synthetic task bytes');
  dataset.identity = hash({ suite: dataset.suite, provenance: dataset.provenance, inventory: dataset.inventory });
  actual.qasperQualification = retag({ ...actual.qasperQualification, datasetIdentity: dataset.identity,
    derivedDatasetIdentity: dataset.identity, inventoryHash: hash(dataset.inventory),
    tasksSha256: dataset.inventory.find(file => file.path === 'tasks.json').sha256, adaptedTasksHash: hash('new adapted tasks') });
  Object.assign(actual.manifest, { dataset: { path: plan.spec.dataset, identity: dataset.identity },
    datasetIdentity: dataset.identity, qasperQualification: actual.qasperQualification });
  assert.throws(() => assertDevelopmentInputs(plan, actual), /development_input_changed:datasetManifest/u);
});
test('original IDs, clusters, task bytes, input bytes and selection ordering are all pinned', () => {
  const { plan, observed } = planFor('fast');
  for (const mutate of [
    selection => { selection[0].id = 'different-original-id'; },
    selection => { selection[0].clusterId = 'different-paper'; },
    selection => { selection[0].taskHash = hash('new hidden task bytes'); },
    selection => { selection[0].inputHash = hash('new visible input'); },
    selection => { selection.reverse(); }
  ]) {
    const actual = clone(observed);
    mutate(actual.selection);
    actual.manifest.selection = actual.selection.map(({ id, clusterId }) => ({ id, clusterId }));
    assert.throws(() => assertDevelopmentInputs(plan, actual), /development_input_changed:selection/u);
  }
});
test('profile limits, repeats, full original exclusions and task-filter restrictions are enforced', () => {
  for (const mutate of [
    data => { data.manifest.repeats = 2; },
    data => { data.manifest.profile = 'holdout'; },
    data => { data.manifest.split = 'fixture'; },
    data => { data.manifest.evidence = 'engineering-fixture'; },
    data => { data.manifest.exclusions.pop(); },
    data => { data.manifest.exclusions[0].reason = 'task_filter'; },
    data => { data.manifest.exclusions[0].id = data.selection[0].id; },
    data => { data.selection.push(clone(data.selection[0])); }
  ]) {
    const data = fixture();
    mutate(data.observed);
    assert.throws(() => createDevelopmentPlan(data.spec, data.observed), /development_(?:scope_changed|original_selection_required)/u);
  }
});
test('scorer, native application, privileges, budgets and concurrency cannot drift', () => {
  const { plan, observed } = planFor();
  for (const mutate of [
    manifest => { manifest.scorerHash = hash('different scorer'); },
    manifest => { manifest.metrics.reverse(); },
    manifest => { manifest.adapter = 'alternate-adapter'; },
    manifest => { manifest.applicationContract = { kind: 'alternate-application' }; },
    manifest => { manifest.permissions.externalExecution = 'shell'; },
    manifest => { manifest.executionPolicy.maxConcurrentTrials = 1; },
    manifest => { manifest.executionPolicy.recovery = 'retry-everything'; },
    manifest => { manifest.provider.budget.maxModelRequests = 1; },
    manifest => { manifest.provider.maxInputBytes = 1024; },
    manifest => { manifest.experiment = { path: '/untrusted' }; }
  ]) {
    const actual = clone(observed);
    mutate(actual.manifest);
    assert.throws(() => assertDevelopmentInputs(plan, actual), /development_/u);
  }
});
test('only the final guard requires and freezes the entire worker and native tool manifest', () => {
  const { plan, observed } = planFor();
  const actual = clone(observed);
  actual.manifest.workerHash = hash('different worker');
  assertDevelopmentInputs(plan, actual);
  assert.throws(() => assertDevelopmentManifest(plan, actual.manifest), /development_final_manifest_changed/u);
  actual.manifest.workerHash = plan.manifest.workerHash;
  actual.manifest.toolManifest.tools[0].description = 'different tool description';
  assertDevelopmentInputs(plan, actual);
  assert.throws(() => assertDevelopmentManifest(plan, actual.manifest), /development_final_manifest_changed/u);
  actual.manifest.toolManifest.tools.push({ modelVisibleName: 'run_shell_command' });
  assert.throws(() => assertDevelopmentManifest(plan, actual.manifest), /development_worker_contract_required/u);
});
test('plan serialization rejects tampering, even with a regenerated outer plan hash', () => {
  const { plan } = planFor('full');
  for (const mutate of [
    value => { value.specHash = hash('other spec'); },
    value => { value.trialOrder.reverse(); },
    value => { value.sampling.configurationHash = hash('different sampling'); },
    value => { value.scoring.scorerHash = hash('different judge'); },
    value => { value.manifest.source.sourceHash = hash('forged source inventory'); },
    value => { value.manifest.command = ['unfrozen metadata']; }
  ]) {
    const changed = clone(plan);
    mutate(changed);
    changed.planHash = hash(omit(changed, ['planHash']));
    assert.throws(() => loadDevelopmentPlan(rawFile('plan.json', changed)), /development_(?:plan_identity_changed|source_inventory_invalid)/u);
  }
});
test('plan files require an exact SHA pin for execution and preserve every stored byte on validation', () => {
  const { plan } = planFor(), result = writeDevelopmentPlan(plan, { outputRoot: join(root, 'stored') });
  const before = readFileSync(result.plan);
  assert.equal(result.sha256, sha256(before));
  assert.equal(result.planHash, plan.planHash);
  assert.throws(() => loadDevelopmentPlan(result.plan, { requireSha256: true }), /development_plan_sha256_required/u);
  assert.throws(() => loadDevelopmentPlan(result.plan, { expectedSha256: 'invalid' }), /development_plan_sha256_invalid/u);
  assert.throws(() => loadDevelopmentPlan(result.plan, { expectedSha256: '0'.repeat(64) }), /development_plan_sha256_changed/u);
  const loaded = loadDevelopmentPlan(result.plan, { expectedSha256: result.sha256, requireSha256: true });
  assert.deepEqual(loaded.plan, plan);
  assert.deepEqual(readFileSync(result.plan), before);
  writeFileSync(result.plan, Buffer.concat([before, Buffer.from('\n')]));
  assert.throws(() => loadDevelopmentPlan(result.plan, { expectedSha256: result.sha256, requireSha256: true }), /development_plan_sha256_changed/u);
  assert.equal(loadDevelopmentPlan(result.plan).plan.planHash, plan.planHash, 'unpinned validation can inspect equivalent JSON bytes');
});
test('writes use distinct exclusive children and never overwrite existing plans', () => {
  const { plan } = planFor(), outputRoot = join(root, 'exclusive');
  const first = writeDevelopmentPlan(plan, { outputRoot }), before = readFileSync(first.plan);
  const second = writeDevelopmentPlan(plan, { outputRoot });
  assert.notEqual(first.directory, second.directory);
  assert.deepEqual(readFileSync(first.plan), before);
  assert.deepEqual(readFileSync(second.plan), before);
  const externalResult = writeDevelopmentPlan(plan, { outputRoot: join(external, 'plans') });
  assert.equal(loadDevelopmentPlan(externalResult.plan, { expectedSha256: externalResult.sha256 }).plan.planHash, plan.planHash);
});
test('spec files are regular ignored or external JSON and retain strict input validation', () => {
  const { spec } = fixture(), path = rawFile('spec.json', spec), before = readFileSync(path);
  assert.deepEqual(loadDevelopmentSpec(path), spec);
  assert.deepEqual(readFileSync(path), before);
  const malformed = rawFile('malformed.json', { ...spec, fixture: true });
  assert.throws(() => loadDevelopmentSpec(malformed), /development_spec_invalid/u);
  const invalidJson = join(directory(root, 'invalid-json'), 'spec.json');
  writeFileSync(invalidJson, '{broken');
  assert.throws(() => loadDevelopmentSpec(invalidJson), /development_spec_json_invalid/u);
  assert.throws(() => loadDevelopmentSpec(join(EVAL_ROOT, 'nonignored-spec.json')), /development_artifact_must_be_ignored_or_external/u);
});
test('symlink files and ancestors, nonregular artifacts and traversal are rejected before writes', () => {
  const { plan, spec } = planFor(), path = rawFile('spec.json', spec);
  const linked = join(root, 'linked-spec.json');
  symlinkSync(path, linked);
  assert.throws(() => loadDevelopmentSpec(linked), /development_artifact_symlink/u);
  const parent = join(root, 'linked-parent');
  symlinkSync(external, parent);
  assert.throws(() => writeDevelopmentPlan(plan, { outputRoot: join(parent, 'forbidden-linked-plan-root') }), /development_artifact_symlink/u);
  assert.equal(existsSync(join(external, 'forbidden-linked-plan-root')), false);
  const dir = directory(root, 'nonregular');
  assert.throws(() => loadDevelopmentSpec(dir), /development_spec_not_regular/u);
  assert.throws(() => writeDevelopmentPlan(plan, { outputRoot: `${root}/plans/../traversal` }), /development_artifact_path_invalid/u);
  assert.throws(() => writeDevelopmentPlan(plan, { outputRoot: '.runtime/relative' }), /development_artifact_path_invalid/u);
  const oversized = join(dir, 'oversized.json');
  writeFileSync(oversized, '{}');
  truncateSync(oversized, 32 * 1024 * 1024 + 1);
  assert.throws(() => loadDevelopmentPlan(oversized), /development_plan_not_regular/u);
});
test('outputs cannot enter source inventory or overlap a frozen source path', () => {
  const { plan } = planFor(), unignored = join(EVAL_ROOT, 'development-output-not-ignored');
  assert.throws(() => writeDevelopmentPlan(plan, { outputRoot: unignored }), /development_artifact_must_be_ignored_or_external/u);
  assert.equal(existsSync(unignored), false);
  assert.throws(() => writeDevelopmentPlan(plan, { outputRoot: ROOT }), /development_artifact_source_overlap/u);
  const data = fixture(), logical = 'evaluation/local/development-overlap-from-test';
  data.observed.manifest.source.files.push({ path: `${logical}/source.mjs`, sha256: hash('synthetic ignored but inventoried source') });
  refreshSource(data.observed.manifest.source);
  const overlapped = createDevelopmentPlan(data.spec, data.observed);
  assert.throws(() => writeDevelopmentPlan(overlapped, { outputRoot: join(ROOT, logical) }), /development_artifact_source_overlap/u);
  assert.equal(existsSync(join(ROOT, logical)), false);
});
