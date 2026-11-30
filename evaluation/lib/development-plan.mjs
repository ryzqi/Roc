import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { directory, EVAL_ROOT, fail, hash, ROOT, sha256 } from './common.mjs';
import { budgetOptionsSchema } from './budget.mjs';
import { frozenModelIdentitySchema } from './comparison.mjs';
import { qasperSourceContract } from './data.mjs';
import { validateProviderOptions } from './provider.mjs';
import { applicationContract } from './application-verifier.mjs';

// This module freezes observations supplied by the controller. It never opens a
// model, computes sourceIdentity, selects tasks or executes a worker. The
// controller must read the official archive and derive the original selection
// independently, including on validation and immediately before dispatch.
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const text = z.string().min(1).max(8000).refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value));
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const relativePath = text.refine(value => !isAbsolute(value) && !value.includes('\\')
  && !value.split('/').some(part => ['', '.', '..'].includes(part)));
const absolutePath = text.refine(value => isAbsolute(value) && !value.includes('\\')
  && !value.split('/').slice(1).some(part => ['.', '..'].includes(part)));
const jsonObject = z.record(z.string(), z.json());
const budgetFields = Object.keys(budgetOptionsSchema.shape);
const modelFields = Object.keys(frozenModelIdentitySchema.shape);
const nominalProviderFields = ['maxInputBytes', 'requestTimeoutMs', 'taskTimeoutMs', 'budget', 'temperature'];
const runMetadataFields = ['runId', 'command', 'trigger', 'createdAt', 'startedAtMs'];
const workerFields = ['workerHash', 'toolManifest'];
const requiredManifestFields = [
  'schemaVersion', 'suite', 'profile', 'evidence', 'split', 'repeats', 'selection', 'exclusions',
  'source', 'dataset', 'datasetIdentity', 'datasetProvenance', 'qasperQualification',
  'provider', 'environment', 'metrics', 'scorerHash', 'adapter', 'metricsHash', 'taskSchemaHash',
  'permissions', 'executionPolicy', 'budget', 'applicationContract'
];
const forbiddenManifestFields = [
  'experiment', 'task', 'taskFilter', 'limit', 'fixture', 'resume', 'retrievalConfig', 'retrievalProvider',
  'componentSchemaHash', 'ragContract', 'capabilityContract', 'capabilityReadiness', 'datasetQualification',
  'taskToolManifests', 'taskApplicationContracts'
];
export const developmentProfiles = Object.freeze({
  smoke: Object.freeze({ limit: 1, repeats: 1, split: 'development' }),
  fast: Object.freeze({ limit: 5, repeats: 1, split: 'development' }),
  full: Object.freeze({ limit: 50, repeats: 3, split: 'development' })
});

export const developmentBudgetSchema = budgetOptionsSchema.superRefine((budget, context) => {
  for (const key of budgetFields) {
    if (budget[key] === undefined) context.addIssue({ code: 'custom', message: 'development_budget_field_required', path: [key] });
  }
});
export const developmentModelIdentitySchema = frozenModelIdentitySchema.superRefine((identity, context) => {
  for (const key of modelFields) {
    if (identity[key] === undefined) context.addIssue({ code: 'custom', message: 'development_model_identity_field_required', path: [key] });
  }
  if (identity.source !== 'roc-settings' || identity.transport !== 'roc-model-factory-stdio-v1') {
    context.addIssue({ code: 'custom', message: 'development_native_model_identity_required' });
  }
});
const declaredProviderSchema = z.strictObject({
  maxInputBytes: z.number(), requestTimeoutMs: z.number(), taskTimeoutMs: z.number()
}).superRefine((options, context) => {
  try { validateProviderOptions(options); }
  catch { context.addIssue({ code: 'custom', message: 'development_provider_limits_invalid' }); }
});
export const developmentSpecSchema = z.strictObject({
  schemaVersion: z.literal(1), suite: z.literal('qasper'),
  profile: z.enum(['smoke', 'fast', 'full']), split: z.literal('development'),
  dataset: absolutePath, rocRoot: absolutePath, model: developmentModelIdentitySchema,
  providerOptions: declaredProviderSchema, concurrency: z.number().int().min(1).max(8),
  budget: developmentBudgetSchema
}).superRefine((spec, context) => {
  if (!spec.budget.pricing?.rates.some(rate => rate.providerId === spec.model.providerId && rate.model === spec.model.model)) {
    context.addIssue({ code: 'custom', message: 'development_model_pricing_required', path: ['budget', 'pricing'] });
  }
});
const sourceSchema = z.strictObject({
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u), dirty: z.boolean(),
  sourceHash: digest, files: z.array(z.strictObject({ path: relativePath, sha256: digest.nullable() })).min(1),
  lockfileHash: digest, node: text, platform: z.literal('darwin'), arch: text
});
const inventorySchema = z.array(z.strictObject({ path: relativePath, bytes: count, sha256: digest })).min(1);
const datasetSchema = z.strictObject({
  schemaVersion: z.literal(1), suite: z.literal('qasper'), identity: digest, provenance: jsonObject,
  inventory: inventorySchema, total: count.positive(), supported: count.positive()
});
const qualificationSchema = z.strictObject({
  schemaVersion: z.literal(1), kind: z.literal('locked-official-qasper-adaptation'), sourceContract: jsonObject,
  datasetIdentity: digest, inventoryHash: digest, tasksSha256: digest, status: z.literal('verified'),
  derivedDatasetIdentity: digest, adaptedTasksHash: digest, taskCount: count.positive(),
  supportedTaskCount: count.positive(), hash: digest
});
const selectionSchema = z.array(z.strictObject({ id: text, clusterId: text, taskHash: digest, inputHash: digest })).min(1);
const trialOrderSchema = z.array(z.strictObject({ taskId: text, clusterId: text, repeat: count })).min(1);
const observedSchema = z.strictObject({
  manifest: jsonObject, datasetManifest: datasetSchema, qasperQualification: qualificationSchema, selection: selectionSchema
});
export const developmentPlanSchema = z.strictObject({
  schemaVersion: z.literal(1), kind: z.literal('roc-development-plan'), createdAt: z.string().datetime(),
  spec: developmentSpecSchema, specHash: digest, datasetManifest: datasetSchema,
  qasperQualification: qualificationSchema, selection: selectionSchema, trialOrder: trialOrderSchema,
  manifest: jsonObject,
  sampling: z.strictObject({
    configurationHash: digest, scope: z.literal('roc-native-configured-generation'), wireTemperatureIsNotNative: z.literal(true)
  }),
  scoring: z.strictObject({ kind: z.literal('native-qasper-grader'), scorerHash: digest, judge: z.literal('none') }),
  planHash: digest
});

function parse(schema, value, code, failureClass = 'policy') {
  const result = schema.safeParse(value);
  // Shared schemas may trim public identifiers. A frozen contract must retain
  // the observed identity exactly rather than silently normalizing it.
  if (!result.success || hash(result.data) !== hash(value)) fail(failureClass, code);
  return result.data;
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function without(value, fields) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
}
function scientificManifest(manifest) {
  return without(manifest, runMetadataFields);
}
function sourceNamespace(path) {
  return ['package.json', 'pnpm-lock.yaml', 'src', 'scripts', 'resources', 'evaluation'].includes(path)
    || /^(?:src|scripts|resources|evaluation)\//u.test(path);
}
function assertSource(source, contract) {
  source = parse(sourceSchema, source, 'development_source_identity_invalid', 'state');
  const paths = source.files.map(file => file.path);
  if (new Set(paths).size !== paths.length || hash(paths) !== hash([...paths].sort())
    || paths.some(path => !sourceNamespace(path)) || source.sourceHash !== hash(source.files)
    || !source.files.some(file => file.path === 'pnpm-lock.yaml' && file.sha256 === source.lockfileHash)
    || !source.files.some(file => file.path === 'package.json' && file.sha256 !== null)) {
    fail('state', 'development_source_inventory_invalid');
  }
  const expected = [
    { path: 'evaluation/lib/sources.lock.json', sha256: contract.sourceLockSha256 },
    ...contract.derivation.files.map(file => ({ path: `evaluation/${file.path}`, sha256: file.sha256 }))
  ];
  if (expected.some(file => !source.files.some(actual => actual.path === file.path && actual.sha256 === file.sha256))) {
    fail('state', 'development_source_data_contract_mismatch');
  }
}
function assertDataset(dataset, qualification) {
  const contract = qasperSourceContract(), source = contract.source;
  const provenance = { ...source, adaptation: contract.adaptation, split: contract.split };
  const paths = dataset.inventory.map(file => file.path), expected = ['source.tgz', source.member, 'tasks.json'];
  const byPath = new Map(dataset.inventory.map(file => [file.path, file]));
  const identity = hash({ suite: 'qasper', provenance: dataset.provenance, inventory: dataset.inventory });
  if (hash(qualification.sourceContract) !== hash(contract) || hash(dataset.provenance) !== hash(provenance)
    || paths.length !== expected.length || new Set(paths).size !== paths.length
    || expected.some(path => !byPath.has(path))
    || byPath.get('source.tgz')?.sha256 !== source.archiveSha256 || byPath.get(source.member)?.sha256 !== source.memberSha256
    || dataset.supported > dataset.total || dataset.identity !== identity
    || qualification.datasetIdentity !== identity || qualification.derivedDatasetIdentity !== identity
    || qualification.inventoryHash !== hash(dataset.inventory) || qualification.tasksSha256 !== byPath.get('tasks.json')?.sha256
    || qualification.taskCount !== dataset.total || qualification.supportedTaskCount !== dataset.supported
    || qualification.hash !== hash(without(qualification, ['hash']))) {
    fail('data', 'development_official_qasper_required');
  }
  return contract;
}
function providerForSpec(spec) {
  return { ...validateProviderOptions({ ...spec.providerOptions, budget: spec.budget }), temperature: 0, ...spec.model };
}
function assertProvider(spec, provider, { partial = false } = {}) {
  if (!provider || Array.isArray(provider) || typeof provider !== 'object') fail('policy', 'development_provider_contract_required');
  const expected = providerForSpec(spec), keys = Object.keys(provider);
  if (keys.some(key => !Object.hasOwn(expected, key))
    || nominalProviderFields.some(key => !Object.hasOwn(provider, key))
    || !partial && modelFields.some(key => !Object.hasOwn(provider, key))
    || keys.some(key => hash(provider[key]) !== hash(expected[key]))) fail('policy', 'development_provider_contract_changed');
}
function assertScope(spec, manifest, dataset, qualification, selection, { worker = true, partialProvider = false } = {}) {
  const profile = developmentProfiles[spec.profile];
  const required = worker ? [...requiredManifestFields, ...workerFields] : requiredManifestFields;
  if (required.some(key => manifest[key] === null || manifest[key] === undefined)
    || forbiddenManifestFields.some(key => Object.hasOwn(manifest, key))) fail('policy', 'development_manifest_contract_required');
  if (manifest.schemaVersion !== 1 || manifest.suite !== 'qasper' || manifest.profile !== spec.profile
    || manifest.evidence !== 'live-model' || manifest.split !== 'development' || manifest.repeats !== profile.repeats
    || !Array.isArray(manifest.selection) || !Array.isArray(manifest.exclusions)
    || selection.length > profile.limit || new Set(selection.map(task => task.id)).size !== selection.length
    || hash(manifest.selection) !== hash(selection.map(({ id, clusterId }) => ({ id, clusterId })))) {
    fail('policy', 'development_scope_changed');
  }
  const excludedIds = manifest.exclusions.map(item => item?.id), selectedIds = new Set(selection.map(item => item.id));
  if (excludedIds.some(id => !text.safeParse(id).success || selectedIds.has(id)) || new Set(excludedIds).size !== excludedIds.length
    || selection.length + excludedIds.length !== dataset.total
    || manifest.exclusions.some(item => !text.safeParse(item?.reason).success || item.reason === 'task_filter')
    || selection.length !== Math.min(profile.limit, dataset.supported - manifest.exclusions.filter(item => item.reason === 'other_split').length)) {
    fail('policy', 'development_original_selection_required');
  }
  const contract = assertDataset(dataset, qualification);
  assertSource(manifest.source, contract);
  if (hash(manifest.dataset) !== hash({ path: spec.dataset, identity: dataset.identity })
    || manifest.datasetIdentity !== dataset.identity || hash(manifest.datasetProvenance) !== hash(dataset.provenance)
    || hash(manifest.qasperQualification) !== hash(qualification)) fail('data', 'development_dataset_contract_changed');
  assertProvider(spec, manifest.provider, { partial: partialProvider });
  if (hash(manifest.budget) !== hash(spec.budget)
    || manifest.executionPolicy?.schemaVersion !== 1 || manifest.executionPolicy.maxConcurrentTrials !== spec.concurrency
    || manifest.executionPolicy.recovery !== 'verify-existing-before-dispatch-v1'
    || manifest.executionPolicy.taskTimeoutMs !== spec.providerOptions.taskTimeoutMs
    || hash(manifest.executionPolicy.budget) !== hash(spec.budget)) fail('policy', 'development_execution_policy_changed');
  if (hash(manifest.permissions) !== hash({
    schemaVersion: 1, worker: 'macos-deny-default-no-network', credentials: 'privileged-host-only',
    configuration: 'read-only', externalExecution: 'none'
  })) fail('policy', 'development_permissions_changed');
  if (!digest.safeParse(manifest.scorerHash).success
    || hash(manifest.metrics) !== hash(['answerF1', 'evidenceF1', 'citationValidity'])
    || manifest.adapter !== 'qasper-roc-runtime-v3'
    || manifest.metricsHash !== hash({ metrics: manifest.metrics, applicability: 'explicit-null-not-applicable-v1', scorerHash: manifest.scorerHash })
    || manifest.taskSchemaHash !== hash({ suite: 'qasper', adapter: manifest.adapter, taskSchemaVersion: 1 })
    || hash(manifest.applicationContract) !== hash(applicationContract)) fail('policy', 'development_native_scoring_contract_changed');
  if (['node', 'platform', 'arch'].some(key => manifest.environment?.[key] !== manifest.source[key])) {
    fail('policy', 'development_environment_changed');
  }
  if (worker && (!digest.safeParse(manifest.workerHash).success
    || !digest.safeParse(manifest.toolManifest?.manifestHash).success
    || !Array.isArray(manifest.toolManifest.tools)
    || hash(manifest.toolManifest.tools.map(tool => tool?.modelVisibleName).sort()) !== hash(['ls', 'read_file']))) {
    fail('policy', 'development_worker_contract_required');
  }
}
function trialOrder(spec, selection) {
  return selection.flatMap(task => Array.from({ length: developmentProfiles[spec.profile].repeats }, (_, repeat) => ({
    taskId: task.id, clusterId: task.clusterId, repeat
  })));
}
function validatePlan(value) {
  const plan = parse(developmentPlanSchema, value, 'development_plan_invalid', 'state');
  if (plan.specHash !== hash(plan.spec) || plan.planHash !== hash(without(plan, ['planHash']))
    || hash(plan.trialOrder) !== hash(trialOrder(plan.spec, plan.selection))
    || plan.sampling.configurationHash !== plan.spec.model.configurationHash
    || plan.scoring.scorerHash !== plan.manifest.scorerHash
    || hash(plan.manifest) !== hash(scientificManifest(plan.manifest))) fail('state', 'development_plan_identity_changed');
  assertScope(plan.spec, plan.manifest, plan.datasetManifest, plan.qasperQualification, plan.selection);
  return plan;
}

export function createDevelopmentPlan(spec, observed) {
  spec = parse(developmentSpecSchema, spec, 'development_spec_invalid');
  observed = parse(observedSchema, observed, 'development_observations_invalid', 'state');
  const manifest = scientificManifest(observed.manifest);
  assertScope(spec, manifest, observed.datasetManifest, observed.qasperQualification, observed.selection);
  const plan = {
    schemaVersion: 1, kind: 'roc-development-plan', createdAt: new Date().toISOString(), spec, specHash: hash(spec),
    datasetManifest: observed.datasetManifest, qasperQualification: observed.qasperQualification,
    selection: observed.selection, trialOrder: trialOrder(spec, observed.selection), manifest,
    // The admission envelope's nominal temperature is not the factory's actual
    // sampling configuration. The native configuration hash binds that setting.
    sampling: { configurationHash: spec.model.configurationHash, scope: 'roc-native-configured-generation', wireTemperatureIsNotNative: true },
    scoring: { kind: 'native-qasper-grader', scorerHash: manifest.scorerHash, judge: 'none' }
  };
  return freeze(validatePlan({ ...plan, planHash: hash(plan) }));
}
export function assertDevelopmentInputs(value, observations) {
  const plan = validatePlan(value), observed = parse(observedSchema, observations, 'development_observations_invalid', 'state');
  assertScope(plan.spec, observed.manifest, observed.datasetManifest, observed.qasperQualification, observed.selection,
    { worker: false, partialProvider: true });
  for (const key of ['datasetManifest', 'qasperQualification', 'selection']) {
    if (hash(plan[key]) !== hash(observed[key])) fail('state', `development_input_changed:${key}`);
  }
  const expected = without(plan.manifest, workerFields), actual = without(scientificManifest(observed.manifest), workerFields);
  assertProvider(plan.spec, actual.provider, { partial: true });
  // Identity fields may be absent before the actual host is opened. Its identity
  // has a separate mandatory guard; all declared limits remain mandatory here.
  actual.provider = plan.manifest.provider;
  if (hash(expected) !== hash(actual)) fail('state', 'development_input_manifest_changed');
  return true;
}
export function assertDevelopmentModel(value, actualHostIdentity) {
  const plan = validatePlan(value);
  const identity = parse(developmentModelIdentitySchema, actualHostIdentity, 'development_actual_model_identity_invalid');
  if (hash(identity) !== hash(plan.spec.model)) fail('policy', 'development_actual_model_changed');
  return true;
}
export function assertDevelopmentManifest(value, manifest) {
  const plan = validatePlan(value), actual = parse(jsonObject, manifest, 'development_manifest_invalid', 'state');
  assertScope(plan.spec, actual, plan.datasetManifest, plan.qasperQualification, plan.selection);
  if (hash(plan.manifest) !== hash(scientificManifest(actual))) fail('state', 'development_final_manifest_changed');
  return true;
}

function physicalPath(value) {
  parse(absolutePath, value, 'development_artifact_path_invalid');
  const target = resolve(value), parts = target.split(sep).filter(Boolean);
  let current = sep;
  for (const part of parts) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) fail('policy', 'development_artifact_symlink');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  let existing = target, suffix = [];
  for (;;) {
    try { return join(realpathSync(existing), ...suffix); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(existing);
      if (parent === existing) throw error;
      suffix.unshift(relative(parent, existing)); existing = parent;
    }
  }
}
export function assertDevelopmentStoragePath(value, source) {
  const target = physicalPath(value), root = realpathSync(ROOT), path = relative(root, target);
  if (!path) fail('policy', 'development_artifact_source_overlap');
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) return target;
  let ignored;
  try {
    execFileSync('git', ['check-ignore', '--quiet', '--no-index', '--', path], { cwd: root, stdio: 'ignore' });
    ignored = true;
  } catch (error) { if (error.status !== 1) throw error; ignored = false; }
  if (!ignored) fail('policy', 'development_artifact_must_be_ignored_or_external');
  if (sourceNamespace(path)) {
    const tracked = execFileSync('git', ['ls-files', '--cached', '--', path], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 });
    if (tracked.trim()) fail('policy', 'development_artifact_source_overlap');
  }
  if (source?.files.some(file => file.path === path || file.path.startsWith(`${path}/`))) {
    fail('policy', 'development_artifact_source_overlap');
  }
  return target;
}
function readRegular(value, code) {
  const path = assertDevelopmentStoragePath(value);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) fail('state', code);
    const bytes = readFileSync(fd);
    if (bytes.length !== stat.size) fail('state', code);
    return { path, bytes };
  } finally { closeSync(fd); }
}
function jsonBytes(bytes, code) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { fail('state', code); }
}
export function loadDevelopmentSpec(specPath) {
  const { bytes } = readRegular(specPath, 'development_spec_not_regular');
  return freeze(parse(developmentSpecSchema, jsonBytes(bytes, 'development_spec_json_invalid'), 'development_spec_invalid'));
}
export function loadDevelopmentPlan(planPath, { expectedSha256, requireSha256 = false } = {}) {
  if (requireSha256 && expectedSha256 === undefined) fail('policy', 'development_plan_sha256_required');
  if (expectedSha256 !== undefined) parse(digest, expectedSha256, 'development_plan_sha256_invalid');
  const { path, bytes } = readRegular(planPath, 'development_plan_not_regular'), actualSha256 = sha256(bytes);
  if (expectedSha256 !== undefined && expectedSha256 !== actualSha256) fail('state', 'development_plan_sha256_changed');
  const plan = validatePlan(jsonBytes(bytes, 'development_plan_json_invalid'));
  assertDevelopmentStoragePath(path, plan.manifest.source);
  return { plan: freeze(plan), sha256: actualSha256 };
}
export function writeDevelopmentPlan(value, { outputRoot = join(EVAL_ROOT, 'local/development-plans') } = {}) {
  const plan = validatePlan(value), parent = assertDevelopmentStoragePath(outputRoot, plan.manifest.source);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  assertDevelopmentStoragePath(parent, plan.manifest.source);
  const root = directory(parent, 'plan'), path = join(root, 'plan.json'), bytes = Buffer.from(JSON.stringify(plan, null, 2) + '\n');
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  const directoryFd = openSync(root, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
  const result = loadDevelopmentPlan(path, { expectedSha256: sha256(bytes), requireSha256: true });
  return { directory: root, plan: path, sha256: result.sha256, planHash: plan.planHash };
}
