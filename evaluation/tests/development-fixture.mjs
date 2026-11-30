import { join } from 'node:path';
import { applicationContract } from '../lib/application-verifier.mjs';
import { hash } from '../lib/common.mjs';
import { qasperSourceContract } from '../lib/data.mjs';
import { developmentProfiles } from '../lib/development-plan.mjs';
import { validateProviderOptions } from '../lib/provider.mjs';

// Synthetic observations for controller counterexamples. None of these hashes
// or verified labels constitutes a real archive, worker, model score or source
// qualification. This helper never computes sourceIdentity or starts a worker.
export function developmentFixture(root, profile = 'smoke') {
  const contract = qasperSourceContract(), source = contract.source;
  const files = [
    { path: 'package.json', sha256: hash('synthetic package') },
    { path: 'pnpm-lock.yaml', sha256: hash('synthetic lock') },
    { path: 'src/main/example.ts', sha256: hash('synthetic source') },
    { path: 'evaluation/lib/sources.lock.json', sha256: contract.sourceLockSha256 },
    ...contract.derivation.files.map(file => ({ path: `evaluation/${file.path}`, sha256: file.sha256 }))
  ].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const sourceIdentity = { commit: 'a'.repeat(40), dirty: false, sourceHash: hash(files), files,
    lockfileHash: files.find(file => file.path === 'pnpm-lock.yaml').sha256,
    node: process.version, platform: 'darwin', arch: 'arm64' };
  const all = Array.from({ length: 60 }, (_, index) => ({
    id: `original-question-${index}`, clusterId: `original-paper-${Math.floor(index / 3)}`,
    taskHash: hash({ originalQuestion: index, hiddenReference: `reference-${index}` }),
    inputHash: hash({ originalQuestion: index, visible: `public-paper-${index}` })
  }));
  const selection = all.slice(0, developmentProfiles[profile].limit);
  const provenance = { ...source, adaptation: contract.adaptation, split: contract.split };
  const inventory = [
    { path: source.member, bytes: 1, sha256: source.memberSha256 },
    { path: 'source.tgz', bytes: 1, sha256: source.archiveSha256 },
    { path: 'tasks.json', bytes: 1, sha256: hash('synthetic adapted task bytes') }
  ].sort((a, b) => a.path.localeCompare(b.path));
  const datasetManifest = { schemaVersion: 1, suite: 'qasper', provenance, inventory,
    identity: hash({ suite: 'qasper', provenance, inventory }), total: all.length, supported: all.length };
  const qualification = {
    schemaVersion: 1, kind: 'locked-official-qasper-adaptation', sourceContract: contract,
    datasetIdentity: datasetManifest.identity, inventoryHash: hash(inventory), tasksSha256: inventory.find(file => file.path === 'tasks.json').sha256,
    status: 'verified', derivedDatasetIdentity: datasetManifest.identity, adaptedTasksHash: hash(all),
    taskCount: all.length, supportedTaskCount: all.length
  };
  const qasperQualification = { ...qualification, hash: hash(qualification) };
  const model = { source: 'roc-settings', providerId: 'synthetic-provider', providerType: 'openai_compatible',
    model: 'synthetic-model', configurationHash: hash('synthetic native configuration with its own sampling'),
    transport: 'roc-model-factory-stdio-v1', contextWindowTokens: 65536, maxOutputTokens: 4096, applicationName: 'Roc' };
  const budget = {
    maxModelRequests: 1000, maxInputTokens: 1000000, maxOutputTokens: 1000000, maxEstimatedCostUsd: 10,
    maxTaskDurationMs: 300000, maxRunDurationMs: 3600000,
    pricing: { schemaVersion: 1, version: 'synthetic-pricing-v1', currency: 'USD',
      rates: [{ providerId: model.providerId, model: model.model, inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 2 }] }
  };
  const spec = { schemaVersion: 1, suite: 'qasper', profile, split: 'development',
    dataset: join(root, 'synthetic-dataset'), rocRoot: join(root, 'synthetic-roc-source'), model,
    providerOptions: { maxInputBytes: 262144, requestTimeoutMs: 120000, taskTimeoutMs: 300000 }, concurrency: 2, budget };
  const manifest = {
    schemaVersion: 1, trigger: 'manual', command: ['synthetic'], runId: 'synthetic-seed',
    suite: 'qasper', profile, evidence: 'live-model', split: 'development', repeats: developmentProfiles[profile].repeats,
    source: sourceIdentity, selection: selection.map(({ id, clusterId }) => ({ id, clusterId })),
    exclusions: all.slice(selection.length).map(task => ({ id: task.id, reason: 'profile_limit' })),
    dataset: { path: spec.dataset, identity: datasetManifest.identity }, datasetIdentity: datasetManifest.identity,
    datasetProvenance: provenance, qasperQualification,
    provider: { ...validateProviderOptions({ ...spec.providerOptions, budget }), temperature: 0, ...model },
    environment: { platform: 'darwin', arch: 'arm64', node: process.version },
    metrics: ['answerF1', 'evidenceF1', 'citationValidity'], scorerHash: hash('synthetic native scorer pin'),
    adapter: 'qasper-roc-runtime-v3',
    permissions: { schemaVersion: 1, worker: 'macos-deny-default-no-network', credentials: 'privileged-host-only',
      configuration: 'read-only', externalExecution: 'none' },
    executionPolicy: { schemaVersion: 1, maxConcurrentTrials: 2, recovery: 'verify-existing-before-dispatch-v1',
      budget, taskTimeoutMs: spec.providerOptions.taskTimeoutMs },
    budget, applicationContract, workerHash: hash('synthetic worker bundle'),
    toolManifest: { manifestHash: hash('synthetic worker tool manifest'), tools: [
      { modelVisibleName: 'ls', executionScopes: ['main'], effectKind: 'read' },
      { modelVisibleName: 'read_file', executionScopes: ['main'], effectKind: 'read' }
    ] }
  };
  manifest.metricsHash = hash({ metrics: manifest.metrics, applicability: 'explicit-null-not-applicable-v1', scorerHash: manifest.scorerHash });
  manifest.taskSchemaHash = hash({ suite: 'qasper', adapter: manifest.adapter, taskSchemaVersion: 1 });
  return { spec, observed: { manifest, datasetManifest, qasperQualification, selection } };
}
