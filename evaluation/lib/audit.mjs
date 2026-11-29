import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { acquireCapabilitySources } from '../adapters/capability/acquire.mjs';
import { capabilityRelativePath, capabilitySourceIds } from '../adapters/capability/sources.mjs';
import { checkScientificRagCorpus } from './scientific-rag-corpus.mjs';
import { directory, EVAL_ROOT, hash, ROOT, sha256, writeJson } from './common.mjs';

const definitionPaths = {
  suites: join(EVAL_ROOT, 'lib/registry.json'),
  sources: join(EVAL_ROOT, 'datasets/registry.json'),
  sourceLock: join(EVAL_ROOT, 'datasets/sources.lock.json'),
  qasperLock: join(EVAL_ROOT, 'lib/sources.lock.json'),
  scientificCorpus: join(EVAL_ROOT, 'corpora/scientific-rag/manifest.json')
};
const requireDefinition = (condition, code) => {
  if (!condition) throw new Error(`evaluation_audit_${code}`);
};
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
function unique(records, label) {
  requireDefinition(Array.isArray(records) && records.length > 0, `${label}_missing`);
  requireDefinition(records.every(value => nonempty(value?.id))
    && new Set(records.map(value => value.id)).size === records.length, `${label}_duplicate_or_invalid`);
}

/** Validate definitions, not model quality. A registry entry or a local hash
 * cannot establish a reviewed task, a valid execution or a release baseline. */
export function validateEvaluationDefinitions(suites, sources, sourceLock) {
  requireDefinition(suites?.schemaVersion === 2 && sources?.schemaVersion === 2
    && sourceLock?.schemaVersion === 2, 'schema_invalid');
  requireDefinition(['manual', 'manual-and-ci'].includes(suites.trigger), 'trigger_invalid');
  unique(suites.tracks, 'tracks'); unique(suites.suites, 'suites');
  unique(sources.sources, 'sources'); unique(sourceLock.sources, 'source_locks');
  const registered = new Map(suites.suites.map(value => [value.id, value]));
  const membership = new Map();
  for (const track of suites.tracks) {
    requireDefinition(Array.isArray(track.suites) && new Set(track.suites).size === track.suites.length,
      'track_membership_invalid');
    for (const id of track.suites) {
      requireDefinition(registered.get(id)?.track === track.id, 'track_suite_mismatch');
      membership.set(id, (membership.get(id) ?? 0) + 1);
    }
  }
  for (const suite of suites.suites) {
    capabilityRelativePath(suite.id);
    requireDefinition(membership.get(suite.id) === 1 && nonempty(suite.adapter)
      && nonempty(suite.status) && nonempty(suite.source) && Array.isArray(suite.metrics),
    'suite_contract_invalid');
  }
  const locks = new Map(sourceLock.sources.map(value => [value.id, value]));
  requireDefinition(locks.size === sources.sources.length, 'source_lock_coverage_invalid');
  for (const source of sources.sources) {
    capabilityRelativePath(source.id);
    const lock = locks.get(source.id);
    requireDefinition(lock && Array.isArray(lock.artifacts)
      && ['verified', 'pending'].includes(lock.status), 'source_lock_missing_or_invalid');
    requireDefinition(!source.revision || source.revision === lock.revision, 'source_revision_mismatch');
    requireDefinition(!source.license || source.license === lock.license, 'source_license_mismatch');
    const names = new Set();
    for (const artifact of lock.artifacts) {
      capabilityRelativePath(artifact.path);
      requireDefinition(!names.has(artifact.path) && digest(artifact.sha256)
        && Number.isSafeInteger(artifact.bytes) && artifact.bytes >= 0, 'source_artifact_invalid');
      names.add(artifact.path);
    }
    if (lock.status === 'verified') {
      requireDefinition(nonempty(lock.revision) && nonempty(lock.license)
        && lock.artifacts.length > 0, 'verified_source_pin_missing');
      capabilityRelativePath(lock.revision);
    } else {
      requireDefinition(lock.revision === null && lock.artifacts.length === 0, 'pending_source_has_unverified_pins');
    }
  }
}

function readDefinition(path) {
  const stat = lstatSync(path);
  requireDefinition(stat.isFile() && !stat.isSymbolicLink(), 'definition_not_regular');
  const bytes = readFileSync(path);
  return { value: JSON.parse(bytes), sha256: sha256(bytes) };
}
function suiteEntry(suite) {
  const local = !/^https:\/\//u.test(suite.source);
  requireDefinition(!local || existsSync(resolve(ROOT, suite.source)), 'suite_source_missing');
  const check = ['roc-s01', 'frozen-retrieval'].includes(suite.id);
  return {
    id: suite.id, track: suite.track, adapter: suite.adapter, status: suite.status,
    source: suite.source, metrics: suite.metrics,
    entrypoint: `pnpm evaluate ${check ? 'check' : 'run'} --suite ${suite.id}`,
    requiredInputs: check ? suite.id === 'frozen-retrieval' ? ['frozen corpus'] : []
      : ['roc-harness', 'roc-native'].includes(suite.id) ? [] : ['prepared dataset', 'explicit execution configuration'],
    evidenceScope: suite.evidence ?? suite.benchmarkProtocol ?? suite.scientificStatus ?? 'requires-runtime-evidence',
    qualityStatus: 'not_evaluated', releaseEligible: false
  };
}
function unregisteredSpecs(suites) {
  const known = new Set(suites.map(suite => suite.id));
  const parent = join(EVAL_ROOT, 'tasks');
  return readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory()
    && !known.has(entry.name) && existsSync(join(parent, entry.name, 'Task.md')))
    .map(entry => ({ id: entry.name, source: `evaluation/tasks/${entry.name}/Task.md`,
      status: 'spec-only', entrypoint: null, qualityStatus: 'not_evaluated' }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function auditEvaluation({ sourcesRoot = join(EVAL_ROOT, 'local/sources') } = {}) {
  const definitions = Object.fromEntries(Object.entries(definitionPaths)
    .map(([name, path]) => [name, readDefinition(path)]));
  const registry = definitions.suites.value, sourceRegistry = definitions.sources.value;
  const sourceLock = definitions.sourceLock.value;
  validateEvaluationDefinitions(registry, sourceRegistry, sourceLock);
  const qasper = sourceLock.sources.find(source => source.id === 'qasper');
  const canonicalQasper = definitions.qasperLock.value.qasper;
  requireDefinition(qasper?.revision === canonicalQasper?.version && qasper?.license === canonicalQasper?.license
    && qasper?.artifacts.find(file => file.path === 'source.tgz')?.sha256 === canonicalQasper?.archiveSha256
    && qasper.artifacts.find(file => file.path === canonicalQasper.member)?.sha256 === canonicalQasper.memberSha256,
  'qasper_locks_disagree');
  const issues = [], sources = [];
  for (const source of sourceRegistry.sources) {
    const lock = sourceLock.sources.find(value => value.id === source.id);
    const row = {
      id: source.id, priority: source.priority, declaredStatus: source.status,
      sourceLockStatus: lock.status, sourceLockHash: hash(lock),
      revision: lock.revision, license: lock.license, lockedArtifacts: lock.artifacts.length,
      adaptation: source.readiness?.adaptation ?? lock.adaptation?.status ?? 'pending',
      declaredReadiness: source.readiness ?? {},
      snapshotStatus: 'not-imported', sourceVerified: false,
      reviewStatus: 'requires-independent-task-review', qualityStatus: 'blocked',
      qualityReasons: ['registry_and_source_identity_do_not_qualify_tasks', 'scored_runtime_evidence_required']
    };
    if (lock.status === 'verified' && capabilitySourceIds.includes(source.id)) {
      const parent = join(resolve(sourcesRoot), source.id), target = join(parent, lock.revision);
      row.snapshotStatus = 'missing';
      if (existsSync(parent) || existsSync(target)) {
        try {
          const proof = await acquireCapabilitySources({ sourceIds: [source.id], root: sourcesRoot, offline: true });
          row.snapshotStatus = 'verified'; row.sourceVerified = proof.sources[0].sourceVerified === true;
          row.snapshotRoot = proof.sources[0].root;
        } catch (error) {
          row.snapshotStatus = /snapshot_missing/u.test(error.message) ? 'missing' : 'invalid';
          row.snapshotError = error.message;
        }
      }
      if (row.snapshotStatus !== 'verified') issues.push({ subject: source.id, code: `source_snapshot_${row.snapshotStatus}` });
    }
    if (source.readiness?.quality === 'blocked') issues.push({ subject: source.id, code: 'task_quality_qualification_blocked' });
    sources.push(row);
  }
  const scientificRag = await checkScientificRagCorpus(definitionPaths.scientificCorpus);
  for (const [name, path] of Object.entries(definitionPaths)) {
    requireDefinition(readDefinition(path).sha256 === definitions[name].sha256, 'inputs_changed_during_audit');
  }
  if (!scientificRag.corpusReady) issues.push({ subject: 'scientific-rag', code: 'reviewed_corpus_not_ready' });
  if (!scientificRag.scientificBaselineReady) issues.push({ subject: 'scientific-rag', code: 'scientific_baseline_not_ready' });
  const report = {
    schemaVersion: 1, kind: 'evaluation-readiness-audit', status: 'complete',
    executionMode: 'offline-readiness-audit', modelCalls: 0, externalCalls: 0,
    qualityReady: false, qualityConclusion: 'not_evaluated', releaseEligible: false,
    scope: 'definitions-and-local-source-identity; task review and scored runs are separate requirements',
    inputHashes: Object.fromEntries(Object.entries(definitions).map(([name, value]) => [name, value.sha256])),
    suites: registry.suites.map(suiteEntry), unregisteredTaskSpecs: unregisteredSpecs(registry.suites),
    sources, scientificRag, issues
  };
  return { ...report, auditHash: hash(report) };
}

function cell(value) {
  return String(value ?? 'unknown').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[&<>|`\\[\]]/gu, character => `&#${character.codePointAt(0)};`);
}
export function renderEvaluationAudit(report) {
  const suites = report.suites.map(suite =>
    `| ${cell(suite.id)} | ${cell(suite.status)} | ${cell(suite.entrypoint)} | ${cell(suite.evidenceScope)} |`).join('\n');
  const sources = report.sources.map(source =>
    `| ${cell(source.id)} | ${cell(source.sourceLockStatus)} | ${cell(source.snapshotStatus)} | ${cell(source.adaptation)} | ${cell(source.qualityStatus)} |`).join('\n');
  return `# Roc evaluation readiness\n\nAudit: ${cell(report.status)}. Model calls: 0. External calls: 0.\n\nQuality readiness: ${report.qualityReady ? 'ready' : 'blocked / not evaluated'}. Registry entries and source hashes do not establish reviewed task quality or release approval.\n\n## Registered entrypoints\n\n| Suite | Execution status | Entry | Evidence scope |\n| --- | --- | --- | --- |\n${suites}\n\n## Public sources\n\n| Source | Lock | Local snapshot | Adaptation | Task quality |\n| --- | --- | --- | --- | --- |\n${sources}\n\n## Scientific RAG\n\nCorpus ready: ${report.scientificRag.corpusReady}. Scientific baseline ready: ${report.scientificRag.scientificBaselineReady}. Verified PDFs: ${report.scientificRag.verifiedPapers}. Verified questions: ${report.scientificRag.verifiedQueries}.\n\nUnregistered Task Specs: ${report.unregisteredTaskSpecs.map(spec => cell(spec.id)).join(', ') || 'none'}.\n\nThe JSON retains source identities, input hashes, missing reviews, stage-specific requirements and all readiness issues. No quality scores or inferred resource measurements are generated.\n`;
}
export async function writeEvaluationAudit(outputRoot = join(EVAL_ROOT, 'local/audits'), options = {}) {
  const report = await auditEvaluation(options);
  const root = directory(outputRoot, 'readiness');
  writeJson(join(root, 'audit.json'), report);
  writeFileSync(join(root, 'report.md'), renderEvaluationAudit(report), { flag: 'wx', mode: 0o600 });
  return { directory: root, ...report };
}
