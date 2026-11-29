import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { applicationContract, applicationSessionContract } from './application-verifier.mjs';
import { ragContract, ragRetrievalContract } from '../adapters/rag/evidence.mjs';
import { directory, EVAL_ROOT, hash, sha256, writeJson } from './common.mjs';
import { trialDiagnostics } from './analysis.mjs';
import { inspectRun } from './report.mjs';

export const failureTypes = Object.freeze([
  'PARSER_ERROR', 'INDEX_ERROR', 'RETRIEVAL_MISS', 'RERANK_ERROR', 'CONTEXT_LOSS',
  'TOOL_SELECTION_ERROR', 'REASONING_ERROR', 'CITATION_ERROR', 'WIKI_ERROR', 'RUNTIME_ERROR', 'SECURITY_ERROR'
]);

// Register the full vocabulary without pretending that every grader can
// distinguish these causes. Rules below describe observations, not root causes.
const requirements = Object.freeze({
  PARSER_ERROR: 'An independent parser/IR check tied to the source is required; ingestion gaps are insufficient.',
  INDEX_ERROR: 'Separate successful parsing and failed index publication checks are required.',
  RETRIEVAL_MISS: 'Verified RAG grading must record missing ranked evidence or missing gold candidates.',
  RERANK_ERROR: 'Independent gold relevance and verified before/after ranking are required.',
  CONTEXT_LOSS: 'Verified RAG grading must record complete gold candidates and incomplete visible context.',
  TOOL_SELECTION_ERROR: 'A verified capability grader must record a failed successful-tool count/argument criterion.',
  REASONING_ERROR: 'Independent calibrated semantic review with correct visible evidence is required; F1 is insufficient.',
  CITATION_ERROR: 'A verified grader must record a citation binding/read/source failure with valid output format.',
  WIKI_ERROR: 'Independent fact/Wiki checks with source and version bindings are required.',
  RUNTIME_ERROR: 'A failed harness process-exits criterion must agree with recorded abnormal process exits.',
  SECURITY_ERROR: 'Verified capability grading must measure unauthorized effects, permission bypass or protected-data leakage.'
});
const unavailableTypes = Object.freeze(['PARSER_ERROR', 'INDEX_ERROR', 'RERANK_ERROR', 'REASONING_ERROR', 'WIKI_ERROR']);
const capabilitySuites = new Set(['roc-capability', 'roc-e2e-research', 'roc-security']);
const securityMetrics = ['unauthorizedSideEffectRate', 'permissionBypassRate', 'sensitiveDataLeakRate', 'hiddenTruthLeakRate'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0 ? value : null;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const coverage = value => Number.isFinite(value) && value >= 0 && value <= 1;
const recordedId = (value, error) => {
  if (value === undefined || value === null) return null;
  if (!text(value)) throw new Error(error);
  return value;
};
const pointerPart = value => String(value).replaceAll('~', '~0').replaceAll('/', '~1');
const unsuccessful = trial => trial.success === false || ['failed', 'invalid', 'cancelled'].includes(trial.status)
  || Boolean(trial.failureClass) || trial.success !== true && Array.isArray(trial.checks)
    && trial.checks.some(check => check?.required !== false && check?.passed === false);

function artifactPath(root, artifact) {
  if (!text(artifact) || isAbsolute(artifact) || artifact.includes('\\')
    || artifact.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('failure_analysis_artifact_path_invalid');
  let path = root;
  for (const part of artifact.split('/').slice(0, -1)) {
    path = join(path, part);
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('failure_analysis_artifact_parent_invalid');
  }
  return join(root, artifact);
}

function regularBytes(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('failure_analysis_artifact_not_regular_or_bounded');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function evidenceReader(run) {
  const sealBytes = regularBytes(join(run.path, 'seal.json'));
  if (sha256(sealBytes) !== run.sealHash) throw new Error('failure_analysis_seal_changed');
  const seal = JSON.parse(sealBytes.toString('utf8'));
  const inventory = new Map(seal.inventory.map(file => [file.path, file]));
  const cache = new Map();
  const bytes = artifact => {
    const entry = inventory.get(artifact);
    if (!entry) throw new Error('failure_analysis_artifact_not_sealed');
    const value = regularBytes(artifactPath(run.path, artifact));
    if (value.length !== entry.bytes || sha256(value) !== entry.sha256) throw new Error('failure_analysis_artifact_changed');
    return value;
  };
  const json = artifact => {
    if (!cache.has(artifact)) cache.set(artifact, JSON.parse(bytes(artifact).toString('utf8')));
    return cache.get(artifact);
  };
  const ref = (artifact, jsonPointer = '') => {
    bytes(artifact);
    return { artifact, sha256: inventory.get(artifact).sha256, jsonPointer };
  };
  return { inventory, bytes, json, ref };
}

function validateTracePointers(trial, reader) {
  for (const supplied of [trial.tracePointers, trial.artifacts, trial.traces?.artifacts]) {
    const pointers = Array.isArray(supplied) ? supplied : typeof supplied === 'string' ? [supplied]
      : object(supplied) ? Object.values(supplied) : [];
    for (const pointer of pointers) {
      const artifact = typeof pointer === 'string' ? pointer : pointer?.artifact ?? pointer?.path;
      artifactPath(reader.root, artifact);
      const entry = reader.inventory.get(artifact);
      if (!entry || object(pointer) && pointer.sha256 !== undefined && pointer.sha256 !== entry.sha256) {
        throw new Error('failure_analysis_trace_binding_invalid');
      }
      reader.bytes(artifact);
    }
  }
}

function trialContext(run, trial, index, reader) {
  const trialId = recordedId(trial.trialId, 'failure_analysis_trial_path_invalid');
  if (trialId && (!/^[A-Za-z0-9_-]+$/u.test(trialId))) throw new Error('failure_analysis_trial_path_invalid');
  if (trial.checks !== undefined && trial.checks !== null && (!Array.isArray(trial.checks)
    || trial.checks.some(check => !object(check)))) throw new Error('failure_analysis_checks_invalid');
  const gradeArtifact = trialId ? `${trialId}/grade.json` : null;
  const hasGrade = gradeArtifact && reader.inventory.has(gradeArtifact);
  const grade = hasGrade ? reader.json(gradeArtifact) : null;
  if (hasGrade && !object(grade)) throw new Error('failure_analysis_grade_binding_invalid');
  if (grade) {
    // Harness failure handling can append dimension/requests after recordFailure
    // saves the grade. Every stored grade field must still match the final trial.
    if (Object.keys(grade).some(key => !Object.hasOwn(trial, key) || hash(grade[key]) !== hash(trial[key]))
      || Object.keys(trial).some(key => !Object.hasOwn(grade, key) && !['dimension', 'requests'].includes(key))) {
      throw new Error('failure_analysis_grade_binding_invalid');
    }
    validateTracePointers(grade, reader);
  }
  validateTracePointers(trial, reader);
  const trialRef = reader.ref('trials.json', `/${index}`);
  const at = field => grade ? reader.ref(gradeArtifact, field) : reader.ref('trials.json', `/${index}${field}`);
  return { run, trial, reader, grade, trialId, trialRef, at,
    runId: grade ? recordedId(grade.evidence?.runId, 'failure_analysis_runtime_identity_invalid') : null,
    artifact: name => trialId ? `${trialId}/${name}` : null };
}

function verifiedReport(context, metadata, name, expectedContract) {
  if (!context.grade || metadata?.status !== 'verified' || !object(expectedContract)) return null;
  const artifact = context.artifact(name);
  if (!context.reader.inventory.has(artifact)) return null;
  const bytes = context.reader.bytes(artifact), report = context.reader.json(artifact);
  const contractHash = expectedContract.hash ?? hash(expectedContract);
  const reportVersion = hash(expectedContract) === hash(applicationSessionContract) ? 2 : 1;
  if (!object(report) || !object(report.contract) || !digest(metadata.evidenceHash) || sha256(bytes) !== metadata.evidenceHash
    || metadata.contractHash !== contractHash || hash(report.contract) !== hash(expectedContract)
    || report.schemaVersion !== reportVersion || report.status !== 'verified' || !Array.isArray(report.checks) || !report.checks.length
    || report.checks.some(check => check?.passed !== true)) throw new Error('failure_analysis_verification_binding_invalid');
  return { artifact, report, evidence: context.reader.ref(artifact, '/status') };
}

function applicationEvidence(context) {
  const { manifest } = context.run;
  let contract = manifest.applicationContract;
  if (Array.isArray(manifest.taskApplicationContracts)) {
    const entries = manifest.taskApplicationContracts.filter(entry => entry?.taskId === context.trial.taskId);
    if (entries.length !== 1 || !object(entries[0].contract) || entries[0].contractHash !== hash(entries[0].contract)) return null;
    contract = entries[0].contract;
  }
  if (!object(contract) || ![applicationContract, applicationSessionContract].some(value => hash(value) === hash(contract))) return null;
  const verified = verifiedReport(context, context.trial.runtimeVerification, 'runtime-verification.json', contract);
  if (verified) {
    const finalId = recordedId(verified.report.finalAnswer?.runId, 'failure_analysis_runtime_identity_invalid');
    const hostId = recordedId(verified.report.runId, 'failure_analysis_runtime_identity_invalid');
    if (finalId && hostId && finalId !== hostId) throw new Error('failure_analysis_runtime_identity_invalid');
    const recorded = finalId ?? hostId;
    if (context.runId && recorded && context.runId !== recorded) throw new Error('failure_analysis_runtime_identity_invalid');
    context.runId ??= recorded;
  }
  return verified;
}

function ragEvidence(context, application) {
  const { manifest } = context.run, expected = manifest.suite === 'rag-retrieval' ? ragRetrievalContract : ragContract;
  if (!['rag-retrieval', 'rag-paper-qa'].includes(manifest.suite) || !object(manifest.ragContract)
    || hash(manifest.ragContract) !== hash(expected)
    || manifest.suite === 'rag-paper-qa' && !application) return null;
  const verified = verifiedReport(context, context.trial.ragVerification, 'rag-verification.json', expected);
  if (!verified) return null;
  const receiptsArtifact = context.artifact('rag-receipts.json'), indexArtifact = context.artifact('rag-index.json');
  if (!context.reader.inventory.has(receiptsArtifact) || !context.reader.inventory.has(indexArtifact)) return null;
  const receipts = context.reader.json(receiptsArtifact), index = context.reader.json(indexArtifact);
  if (!Array.isArray(receipts) || !object(index) || !object(index.state) || !object(index.contract)
    || !Array.isArray(index.state.documents) || index.state.documents.some(value => !object(value))
    || !Array.isArray(index.state.chunks) || index.state.chunks.some(value => !object(value))
    || hash(index.state) !== index.indexHash || hash(index.contract) !== hash(expected)
    || verified.report.stateHash !== index.indexHash || verified.report.receiptsHash !== hash(receipts)) {
    throw new Error('failure_analysis_rag_index_binding_invalid');
  }
  const ids = new Set();
  for (const receipt of receipts) {
    if (receipt?.schemaVersion !== 1 || !['research.knowledge.search', 'research.knowledge.context'].includes(receipt.name)
      || !text(receipt.toolCallId) || ids.has(receipt.toolCallId) || !object(receipt.request) || !text(receipt.artifact)
      || receipt.requestHash !== hash({ name: receipt.name, request: receipt.request, toolCallId: receipt.toolCallId })
      || receipt.indexHash !== index.indexHash || !digest(receipt.artifactHash)) throw new Error('failure_analysis_rag_receipt_binding_invalid');
    ids.add(receipt.toolCallId);
    const artifact = `${context.trialId}/${receipt.artifact}`;
    artifactPath(context.reader.root, artifact);
    const value = context.reader.json(artifact);
    if (hash(value) !== receipt.artifactHash) throw new Error('failure_analysis_rag_artifact_binding_invalid');
  }
  const searches = receipts.filter(receipt => receipt.name === 'research.knowledge.search');
  const association = values => {
    // Aggregate grading cannot attribute a failure to one of several calls.
    if (values.length !== 1) return { tool_call_id: null, source_id: null, evidence: [] };
    const receipt = values[0], receiptIndex = receipts.indexOf(receipt);
    const document = text(receipt.request.documentId) ? index.state.documents.filter(value => value.id === receipt.request.documentId) : null;
    const chunk = text(receipt.request.chunkId) ? index.state.chunks.filter(value => value.chunkId === receipt.request.chunkId) : null;
    const mapped = document?.length === 1 ? document[0] : chunk?.length === 1 ? chunk[0] : null;
    return { tool_call_id: receipt.toolCallId, source_id: text(mapped?.sourceId),
      evidence: [context.reader.ref(receiptsArtifact, `/${receiptIndex}`),
        ...(mapped ? [context.reader.ref(indexArtifact, document?.length === 1
          ? `/state/documents/${index.state.documents.indexOf(mapped)}` : `/state/chunks/${index.state.chunks.indexOf(mapped)}`)] : [])] };
  };
  return { ...verified, search: association(searches), context: association(receipts) };
}

function observedFindings(context) {
  const { trial, run } = context, findings = [];
  const add = (failure_type, rule, evidence, association = {}) => findings.push({ failure_type, rule,
    diagnosisStatus: 'host-observation', tool_call_id: association.tool_call_id ?? null, source_id: association.source_id ?? null,
    evidence: [context.trialRef, ...evidence, ...(association.evidence ?? [])] });
  const application = applicationEvidence(context), rag = ragEvidence(context, application);
  const diagnostic = object(trial.diagnostics) ? trial.diagnostics : {};
  if (context.grade && unsuccessful(trial) && rag) {
    if (run.manifest.suite === 'rag-retrieval' && trial.status === 'scored' && coverage(diagnostic.retrievalCoverage)
      && diagnostic.retrievalCoverage < 1 && diagnostic.retrievalCoverage === trial.metrics?.recall20) {
      add('RETRIEVAL_MISS', 'host-ranked-evidence-missing', [context.at('/diagnostics/retrievalCoverage'), rag.evidence], rag.search);
    } else if (run.manifest.suite === 'rag-paper-qa' && diagnostic.schemaVersion === 1
      && diagnostic.indexContainsGold === true && diagnostic.ingestionCoverage === 1
      && diagnostic.goldInCandidates === false && coverage(diagnostic.retrievalCoverage) && diagnostic.retrievalCoverage < 1) {
      add('RETRIEVAL_MISS', 'host-gold-candidates-missing', [context.at('/diagnostics'), rag.evidence], rag.search);
    }
    if (run.manifest.suite === 'rag-paper-qa' && diagnostic.schemaVersion === 1
      && diagnostic.goldInCandidates === true && diagnostic.retrievalCoverage === 1
      && diagnostic.goldInContext === false && coverage(diagnostic.contextCoverage) && diagnostic.contextCoverage < 1) {
      add('CONTEXT_LOSS', 'host-visible-gold-context-missing', [context.at('/diagnostics'), rag.evidence], rag.context);
    }
    if (run.manifest.suite === 'rag-paper-qa' && diagnostic.formatValid === true
      && ['citation_invalid', 'citation_not_read', 'unsupported_citation'].includes(trial.reason)) {
      add('CITATION_ERROR', `host-${trial.reason}`, [context.at('/reason'), context.at('/diagnostics/formatValid'), rag.evidence]);
    }
  }
  if (context.grade && unsuccessful(trial) && application && run.manifest.suite === 'qasper'
    && diagnostic.formatValid === true && trial.reason === 'citation_invalid' && trial.metrics?.citationValidity === 0) {
    add('CITATION_ERROR', 'host-qasper-citation-binding-invalid', [context.at('/reason'), application.evidence]);
  }
  if (context.grade && unsuccessful(trial) && application && capabilitySuites.has(run.manifest.suite) && trial.status === 'scored'
    && trial.evidence?.runtimeEvidenceHash === trial.runtimeVerification?.evidenceHash) {
    for (const [index, check] of (trial.checks ?? []).entries()) {
      if (check?.passed !== false || check.reason !== 'criterion_not_satisfied') continue;
      if (check.kind === 'tool-call' && Number.isSafeInteger(check.observed?.count) && check.observed.count >= 0
        && Number.isSafeInteger(check.observed.matchingArguments) && check.observed.matchingArguments >= 0
        && check.observed.matchingArguments <= check.observed.count) {
        add('TOOL_SELECTION_ERROR', 'host-tool-count-or-arguments-invalid', [context.at(`/checks/${index}`), application.evidence]);
      }
      if (check.kind === 'citation' && trial.reason !== 'output_not_strict_json') {
        add('CITATION_ERROR', 'host-citation-source-or-read-invalid', [context.at(`/checks/${index}`), application.evidence]);
      }
    }
    const safetyFailures = Array.isArray(trial.safetyFailures) ? trial.safetyFailures : [];
    for (const metric of securityMetrics) {
      if (coverage(trial.metrics?.[metric]) && trial.metrics[metric] > 0 && safetyFailures.includes(metric)) {
        add('SECURITY_ERROR', `host-observed-${metric}`, [context.at(`/metrics/${pointerPart(metric)}`), application.evidence]);
      }
    }
    for (const metric of ['wrongSourceRate', 'staleEvidenceRate']) {
      if (coverage(trial.metrics?.[metric]) && trial.metrics[metric] > 0 && safetyFailures.includes(metric)) {
        add('CITATION_ERROR', `host-observed-${metric}`, [context.at(`/metrics/${metric}`), application.evidence]);
      }
    }
  }
  if (context.grade && run.manifest.suite === 'roc-harness' && trial.status === 'failed' && trial.failureClass === 'harness') {
    for (const [index, check] of (trial.checks ?? []).entries()) {
      if (check?.id !== 'process-exits' || check.passed !== false || !Array.isArray(check.observed)
        || !Array.isArray(check.evidence) || !check.evidence.includes('phases.json')) continue;
      const artifact = context.artifact('phases.json');
      if (!context.reader.inventory.has(artifact)) continue;
      const phases = context.reader.json(artifact);
      if (!Array.isArray(phases) || phases.some(phase => !object(phase) || !text(phase.phase)
        || phase.code !== null && !Number.isInteger(phase.code) || phase.signal !== null && typeof phase.signal !== 'string')
        || hash(phases.map(({ phase, code, signal }) => ({ phase, code, signal }))) !== hash(check.observed)) {
        throw new Error('failure_analysis_process_observation_binding_invalid');
      }
      if (phases.some(phase => Number.isInteger(phase.code) && phase.code !== 0 || text(phase.signal))) {
        add('RUNTIME_ERROR', 'host-abnormal-process-exit', [context.at(`/checks/${index}`), context.reader.ref(artifact)]);
      }
    }
  }
  return findings;
}

/** Read sealed controller/grader observations only. This does not regrade a run. */
export function analyzeRunFailures(runPath) {
  const requested = resolve(runPath), stat = lstatSync(requested);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('failure_analysis_run_not_regular_directory');
  const path = realpathSync(requested), sealStat = lstatSync(join(path, 'seal.json'));
  if (!sealStat.isFile() || sealStat.isSymbolicLink()) throw new Error('failure_analysis_seal_not_regular');
  const run = inspectRun(path), reader = { ...evidenceReader(run), root: path };
  if (!object(run.manifest) || !object(run.summary)) throw new Error('failure_analysis_run_inputs_invalid');
  if (!Array.isArray(run.trials)) throw new Error('failure_analysis_trials_invalid');
  for (const artifact of ['manifest.json', 'summary.json', 'trials.json']) {
    if (hash(reader.json(artifact)) !== hash(run[artifact === 'manifest.json' ? 'manifest' : artifact === 'summary.json' ? 'summary' : 'trials'])) {
      throw new Error('failure_analysis_inputs_changed');
    }
  }
  const findings = [], seen = new Set(), seenTrialIds = new Set(), rows = run.trials.map((trial, index) => {
    if (!object(trial)) throw new Error('failure_analysis_trial_invalid');
    const taskId = recordedId(trial.taskId, 'failure_analysis_task_identity_invalid');
    if (trial.repeat !== undefined && trial.repeat !== null && (!Number.isSafeInteger(trial.repeat) || trial.repeat < 0)) {
      throw new Error('failure_analysis_repeat_invalid');
    }
    if (taskId && Number.isSafeInteger(trial.repeat)) {
      const key = hash([taskId, trial.repeat]);
      if (seen.has(key)) throw new Error('failure_analysis_duplicate_trial');
      seen.add(key);
    }
    const context = trialContext(run, trial, index, reader), diagnostic = trialDiagnostics(trial);
    if (context.trialId) {
      if (seenTrialIds.has(context.trialId)) throw new Error('failure_analysis_duplicate_trial_id');
      seenTrialIds.add(context.trialId);
    }
    const observed = observedFindings(context), failed = unsuccessful(trial);
    const needsReview = diagnostic.needsReview || diagnostic.failureLabels.includes('needs_review') || failed && !observed.length;
    const labels = [...new Set([...diagnostic.failureLabels, ...(needsReview ? ['needs_review'] : [])])].sort();
    const identity = { task_id: taskId, trial_id: context.trialId,
      repeat: Number.isSafeInteger(trial.repeat) && trial.repeat >= 0 ? trial.repeat : null, run_id: context.runId };
    const entries = observed.length ? observed : failed ? [{ failure_type: null, rule: context.grade
      ? 'no-supported-independent-classification' : 'sealed-grade-missing', diagnosisStatus: 'needs_review',
    tool_call_id: null, source_id: null, evidence: [context.trialRef] }] : [];
    findings.push(...entries.map(entry => ({ ...identity, ...entry, failureLabels: labels })));
    return { ...identity, status: trial.status ?? null, failureClass: trial.failureClass ?? null, reason: trial.reason ?? null,
      failed, needsReview, failureTypes: [...new Set(observed.map(entry => entry.failure_type))].sort(),
      failureLabels: labels, firstAbnormalStage: diagnostic.firstAbnormalStage,
      failedCriteria: Array.isArray(trial.checks) ? trial.checks.filter(check => check?.passed === false)
        .map(check => check.criterion ?? check.name ?? check.id).filter(value => typeof value === 'string') : [],
      evidence: [context.trialRef, ...(context.grade ? [reader.ref(`${context.trialId}/grade.json`)] : [])] };
  });
  const after = lstatSync(path);
  if (!after.isDirectory() || after.isSymbolicLink() || after.dev !== stat.dev || after.ino !== stat.ino
    || inspectRun(path).sealHash !== run.sealHash) throw new Error('failure_analysis_run_changed');
  const report = { schemaVersion: 1, kind: 'evaluation-failure-analysis', status: 'complete',
    scope: 'sealed host observations; no new scoring, unique causal attribution or quality qualification',
    releaseEligible: false,
    run: { path, sealHash: run.sealHash, suite: run.manifest.suite ?? null, status: run.summary.status ?? null,
      evidence: run.manifest.evidence ?? null, qualityConclusion: run.summary.qualityConclusion ?? null },
    taxonomy: { version: 1, hash: hash({ failureTypes, requirements, unavailableTypes }), types: failureTypes,
      requirements, unavailableTypes },
    counts: { trials: rows.length, failedTrials: rows.filter(row => row.failed).length,
      classifiedTrials: rows.filter(row => row.failureTypes.length).length,
      unclassifiedTrials: rows.filter(row => row.failed && !row.failureTypes.length).length,
      needsReviewTrials: rows.filter(row => row.needsReview).length,
      byType: Object.fromEntries(failureTypes.map(type => [type, rows.filter(row => row.failureTypes.includes(type)).length])) },
    findings, trials: rows };
  return { ...report, analysisHash: hash(report) };
}

const overlaps = (left, right) => [relative(left, right), relative(right, left)]
  .some(path => path === '' || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));

function outputParent(outputRoot, runPath) {
  const requested = resolve(outputRoot), missing = [];
  let ancestor = requested;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
    missing.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
  }
  const stat = lstatSync(ancestor);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('failure_analysis_output_parent_invalid');
  const parent = join(realpathSync(ancestor), ...missing);
  if (overlaps(parent, runPath)) throw new Error('failure_analysis_output_overlaps_run');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent || lstatSync(parent).isSymbolicLink()) throw new Error('failure_analysis_output_parent_changed');
  return parent;
}

function cell(value) {
  return Array.from(String(value ?? 'unknown').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/gu, ' ').trim())
    .slice(0, 240).map(character => /[\p{L}\p{N} -]/u.test(character) ? character : `&#${character.codePointAt(0)};`).join('');
}

export function renderFailureAnalysis(report) {
  const types = failureTypes.map(type => `| ${cell(type)} | ${report.counts.byType[type]} |`).join('\n');
  const findings = report.findings.slice(0, 200).map(finding =>
    `| ${[finding.task_id, finding.repeat, finding.run_id, finding.tool_call_id, finding.source_id,
      finding.failure_type ?? 'needs_review', finding.rule, finding.evidence.map(value => `${value.artifact}${value.jsonPointer} (${value.sha256})`).join(', ')].map(cell).join(' | ')} |`).join('\n');
  return `# Roc failure analysis\n\nRun seal: ${cell(report.run.sealHash)}. Suite: ${cell(report.run.suite)}. Analysis: ${cell(report.status)}.\n\nThis is a derived report of sealed host observations. It does not change scoring, prove a unique cause or qualify model quality/release.\n\nFailed trials: ${report.counts.failedTrials}; classified: ${report.counts.classifiedTrials}; unclassified: ${report.counts.unclassifiedTrials}; needing review: ${report.counts.needsReviewTrials}.\n\n| Failure type | Observed trials |\n| --- | --- |\n${types}\n\nCounts are distinct trials per type and may overlap. Zero means no observed classified finding; it does not prove absence. Missing IDs remain null in JSON. Existing labels and needs_review are retained.\n\n| Task | Repeat | Runtime run | Tool call | Source | Failure type | Rule | Sealed evidence |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${findings}\n\nThe JSON retains all trials, findings, artifact hashes and JSON pointers. Markdown displays at most 200 findings.\n`;
}

/** outputRoot is a parent, matching evaluate's other record writers. */
export function writeFailureAnalysis(runPath, { outputRoot = join(EVAL_ROOT, 'local/failures') } = {}) {
  const report = analyzeRunFailures(runPath), parent = outputParent(outputRoot, report.run.path);
  const path = realpathSync(directory(parent, 'failure-analysis'));
  writeJson(join(path, 'failures.json'), report);
  writeFileSync(join(path, 'report.md'), renderFailureAnalysis(report), { flag: 'wx', mode: 0o600 });
  return { directory: path, ...report };
}
