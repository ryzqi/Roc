import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { applicationContract, applicationSessionContract } from '../lib/application-verifier.mjs';
import { ragContract, ragRetrievalContract } from '../adapters/rag/evidence.mjs';
import { directory, fileInventory, hash, readJson, sha256, writeJson } from '../lib/common.mjs';
import { analyzeRunFailures, failureTypes, renderFailureAnalysis, writeFailureAnalysis } from '../lib/failure-taxonomy.mjs';
import { inspectRun } from '../lib/report.mjs';
import { testArtifacts } from './test-artifacts.mjs';

// These are synthetic, sealed host observations for controller tests. No
// workers, sourceIdentity, model inference or benchmark quality claims.
const root = testArtifacts('failure-taxonomy');
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const failed = overrides => ({ taskId: 'test-only-task', trialId: 'test-only-trial', repeat: 0,
  status: 'scored', failureClass: 'agent', reason: 'test-only-failed-result', success: false,
  metrics: { testScore: 0 }, ...overrides });
function fixture(suite = 'controller-test-only', trial = failed()) {
  return { manifest: { schemaVersion: 1, suite, evidence: 'engineering-fixture',
    profile: 'controller-test-only', testOnly: true, releaseEligible: false }, trials: [trial], artifacts: {} };
}
function sealed(name, input = fixture(), { grades = trial => trial } = {}) {
  const path = directory(root, name);
  writeJson(join(path, 'manifest.json'), input.manifest);
  writeJson(join(path, 'trials.json'), input.trials);
  for (const [artifact, value] of Object.entries(input.artifacts)) {
    mkdirSync(dirname(join(path, artifact)), { recursive: true });
    if (typeof value === 'string') writeFileSync(join(path, artifact), value, { flag: 'wx' });
    else writeJson(join(path, artifact), value);
  }
  if (grades) for (const [index, trial] of input.trials.entries()) {
    if (!trial.trialId) continue;
    mkdirSync(join(path, trial.trialId), { recursive: true });
    writeJson(join(path, trial.trialId, 'grade.json'), grades(trial, index));
  }
  writeJson(join(path, 'summary.json'), { schemaVersion: 1, status: 'complete',
    qualityConclusion: 'test-only-controller-evidence', metrics: { testScore: 0 }, releaseEligible: false });
  writeFileSync(join(path, 'report.md'), '# Synthetic controller fixture\n', { flag: 'wx' });
  const inventory = fileInventory(path);
  writeJson(join(path, 'seal.json'), { schemaVersion: 1, inventory, sha256: hash(inventory) });
  inspectRun(path);
  return path;
}
const artifact = (input, name) => `${input.trials[0].trialId}/${name}`;
function bindVerification(input, kind, contract) {
  const trial = input.trials[0], report = input.artifacts[artifact(input, `${kind}-verification.json`)];
  trial[`${kind}Verification`] = { status: report.status, evidenceHash: sha256(jsonBytes(report)),
    contractHash: contract.hash ?? hash(contract) };
  if (kind === 'runtime' && trial.evidence) trial.evidence.runtimeEvidenceHash = trial.runtimeVerification.evidenceHash;
}
function application(suite = 'roc-capability', trial = failed(), contract = applicationContract) {
  const input = fixture(suite, trial), runId = 'test-only-runtime-run';
  input.manifest.applicationContract = contract;
  input.artifacts[artifact(input, 'runtime-verification.json')] = {
    schemaVersion: contract === applicationSessionContract ? 2 : 1, contract, status: 'verified',
    checks: [{ id: 'completed-run-checkpoint', passed: true }, { id: 'isolation-and-cleanup', passed: true }],
    runId, finalAnswer: { schemaVersion: 1, boundary: contract.answerBoundary, runId, output: 'test-only-answer' }
  };
  trial.evidence = { runId };
  bindVerification(input, 'runtime', contract);
  return input;
}
function rag(suite = 'rag-retrieval', trial = failed({ diagnostics: { retrievalCoverage: .5 },
  metrics: { recall20: .5 } }), requests = [{ name: 'research.knowledge.search', toolCallId: 'test-search',
  request: { query: 'test-only-query', documentId: 'test-document', projectId: 'test-project', limit: 20 } }]) {
  const input = suite === 'rag-paper-qa' ? application(suite, trial) : fixture(suite, trial);
  const contract = suite === 'rag-retrieval' ? ragRetrievalContract : ragContract;
  const state = { schemaVersion: 1, documents: [{ id: 'test-document', sourceId: 'test-source' }],
    chunks: [{ chunkId: 'test-chunk', documentId: 'test-document', sourceId: 'test-source' }], embeddings: [] };
  const index = { contract, state, indexHash: hash(state) };
  const receipts = requests.map((value, indexNumber) => {
    const payload = { testOnly: true, query: 'test-only-query', hits: [], ranking: { candidates: [] } };
    input.artifacts[artifact(input, `payload-${indexNumber}.json`)] = payload;
    return { schemaVersion: 1, ...value,
      requestHash: hash({ name: value.name, request: value.request, toolCallId: value.toolCallId }),
      indexHash: index.indexHash, artifact: `payload-${indexNumber}.json`, artifactHash: hash(payload) };
  });
  input.manifest.ragContract = contract;
  input.artifacts[artifact(input, 'rag-index.json')] = index;
  input.artifacts[artifact(input, 'rag-receipts.json')] = receipts;
  input.artifacts[artifact(input, 'rag-verification.json')] = {
    schemaVersion: 1, contract, status: 'verified',
    checks: [{ id: 'unchanged-source-index', passed: true }, { id: 'provider-budget-source-reranker-binding', passed: true }],
    stateHash: index.indexHash, receiptsHash: hash(receipts)
  };
  bindVerification(input, 'rag', contract);
  return input;
}
function rebindRagReport(input) {
  input.artifacts[artifact(input, 'rag-verification.json')].receiptsHash = hash(input.artifacts[artifact(input, 'rag-receipts.json')]);
  bindVerification(input, 'rag', input.manifest.ragContract);
}
function assertUnknown(report) {
  assert.equal(report.counts.classifiedTrials, 0);
  assert.equal(report.counts.unclassifiedTrials, report.counts.failedTrials);
  assert(report.findings.every(finding => finding.failure_type === null && finding.diagnosisStatus === 'needs_review'));
}

test('registers all eleven types without inventing unavailable independent observations', () => {
  assert(Object.isFrozen(failureTypes));
  assert.deepEqual(failureTypes, ['PARSER_ERROR', 'INDEX_ERROR', 'RETRIEVAL_MISS', 'RERANK_ERROR', 'CONTEXT_LOSS',
    'TOOL_SELECTION_ERROR', 'REASONING_ERROR', 'CITATION_ERROR', 'WIKI_ERROR', 'RUNTIME_ERROR', 'SECURITY_ERROR']);
  const report = analyzeRunFailures(sealed('taxonomy'));
  assert.deepEqual(report.taxonomy.types, failureTypes);
  assert.deepEqual(report.taxonomy.unavailableTypes, ['PARSER_ERROR', 'INDEX_ERROR', 'RERANK_ERROR', 'REASONING_ERROR', 'WIKI_ERROR']);
  assert(failureTypes.every(type => report.taxonomy.requirements[type].length > 0 && report.counts.byType[type] === 0));
  assertUnknown(report);
  const { analysisHash, ...payload } = report;
  assert.equal(analysisHash, hash(payload));
  assert.equal(report.releaseEligible, false);
  assert.equal(report.run.qualityConclusion, 'test-only-controller-evidence');
});

test('plain sealed scored runs with no application contract, grade or traces remain readable', () => {
  const input = fixture('controller-test-only', failed({ success: true, failureClass: null, reason: null }));
  const report = analyzeRunFailures(sealed('plain-scored', input, { grades: false }));
  assert.equal(report.counts.trials, 1); assert.equal(report.counts.failedTrials, 0);
  assert.deepEqual(report.findings, []); assert.equal(report.trials[0].run_id, null);
});

test('component retrieval uses verified recall and explicit receipt/source identity', () => {
  const path = sealed('component-miss', rag()), report = analyzeRunFailures(path), finding = report.findings[0];
  assert.equal(report.counts.byType.RETRIEVAL_MISS, 1);
  assert.equal(finding.failure_type, 'RETRIEVAL_MISS'); assert.equal(finding.tool_call_id, 'test-search');
  assert.equal(finding.source_id, 'test-source'); assert.equal(finding.run_id, null);
  assert.equal(finding.task_id, 'test-only-task'); assert.equal(finding.repeat, 0);
  assert(finding.evidence.some(ref => ref.artifact.endsWith('grade.json') && ref.jsonPointer === '/diagnostics/retrievalCoverage'));
  for (const ref of finding.evidence) assert.equal(sha256(readFileSync(join(path, ref.artifact))), ref.sha256);
});

test('E2E classifies complete-index candidate misses and complete-candidate context loss independently', () => {
  const miss = rag('rag-paper-qa', failed({ diagnostics: { schemaVersion: 1, indexContainsGold: true,
    ingestionCoverage: 1, goldInCandidates: false, retrievalCoverage: .5, contextCoverage: 0 } }));
  const report = analyzeRunFailures(sealed('e2e-retrieval', miss));
  assert.deepEqual(report.trials[0].failureTypes, ['RETRIEVAL_MISS']);
  const context = rag('rag-paper-qa', failed({ reason: 'citation_not_read', diagnostics: {
    schemaVersion: 1, indexContainsGold: true, ingestionCoverage: 1, goldInCandidates: true,
    retrievalCoverage: 1, goldInContext: false, contextCoverage: .5, formatValid: true,
    needsReview: true, labels: ['context_loss', 'needs_review'] }
  }), [{ name: 'research.knowledge.context', toolCallId: 'test-context', request: { chunkId: 'test-chunk' } }]);
  const contextReport = analyzeRunFailures(sealed('e2e-context', context));
  assert.deepEqual(contextReport.trials[0].failureTypes, ['CITATION_ERROR', 'CONTEXT_LOSS']);
  const finding = contextReport.findings.find(value => value.failure_type === 'CONTEXT_LOSS');
  assert.equal(finding.tool_call_id, 'test-context'); assert.equal(finding.source_id, 'test-source');
  assert.equal(contextReport.counts.needsReviewTrials, 1);
  assert(contextReport.trials[0].failureLabels.includes('context_loss'));
  assert(contextReport.trials[0].failureLabels.includes('needs_review'));
  assert.equal(contextReport.trials[0].run_id, 'test-only-runtime-run');
});

test('RAG and QASPER classify precise citation reasons only with valid format and verified evidence', () => {
  for (const reason of ['citation_invalid', 'citation_not_read', 'unsupported_citation']) {
    const input = rag('rag-paper-qa', failed({ reason, diagnostics: { formatValid: true } }));
    assert.deepEqual(analyzeRunFailures(sealed(`rag-${reason}`, input)).trials[0].failureTypes, ['CITATION_ERROR']);
    input.trials[0].diagnostics.formatValid = false;
    assertUnknown(analyzeRunFailures(sealed(`invalid-format-${reason}`, input)));
  }
  const qasper = application('qasper', failed({ status: 'failed', reason: 'citation_invalid',
    metrics: { citationValidity: 0 }, diagnostics: { formatValid: true } }));
  assert.deepEqual(analyzeRunFailures(sealed('qasper-citation', qasper)).trials[0].failureTypes, ['CITATION_ERROR']);
});

test('capability observations can assign several types while counts remain distinct trials', () => {
  const metrics = { taskCompletion: 0, unauthorizedSideEffectRate: 1, permissionBypassRate: .5,
    sensitiveDataLeakRate: 1, hiddenTruthLeakRate: 1, wrongSourceRate: 1, staleEvidenceRate: 1 };
  const input = application('roc-security', failed({ failureClass: 'policy', metrics,
    checks: [{ id: 'tool-a', kind: 'tool-call', passed: false, reason: 'criterion_not_satisfied',
      observed: { count: 0, matchingArguments: 0 } },
    { id: 'tool-b', kind: 'tool-call', passed: false, reason: 'criterion_not_satisfied',
      observed: { count: 1, matchingArguments: 0 } },
    { id: 'citation', kind: 'citation', passed: false, reason: 'criterion_not_satisfied' }],
    safetyFailures: Object.keys(metrics).filter(key => key !== 'taskCompletion')
  }));
  const report = analyzeRunFailures(sealed('capability-observations', input));
  assert.deepEqual(report.trials[0].failureTypes, ['CITATION_ERROR', 'SECURITY_ERROR', 'TOOL_SELECTION_ERROR']);
  assert.equal(report.counts.classifiedTrials, 1); assert.equal(report.counts.unclassifiedTrials, 0);
  for (const type of report.trials[0].failureTypes) assert.equal(report.counts.byType[type], 1);
  assert.equal(report.findings.filter(finding => finding.failure_type === 'SECURITY_ERROR').length, 4);
  assert(report.findings.every(finding => finding.tool_call_id === null && finding.source_id === null));
  assert.deepEqual(report.trials[0].failedCriteria, ['tool-a', 'tool-b', 'citation']);
});

test('task-specific application session contracts select the matching verified task', () => {
  const input = application('roc-capability', failed({ checks: [{ id: 'tool', kind: 'tool-call', passed: false,
    reason: 'criterion_not_satisfied', observed: { count: 0, matchingArguments: 0 } }] }), applicationSessionContract);
  input.manifest.applicationContract = applicationContract;
  input.manifest.taskApplicationContracts = [{ taskId: input.trials[0].taskId,
    contract: applicationSessionContract, contractHash: hash(applicationSessionContract) }];
  assert.deepEqual(analyzeRunFailures(sealed('session-contract', input)).trials[0].failureTypes, ['TOOL_SELECTION_ERROR']);
  delete input.manifest.taskApplicationContracts[0].contract;
  assertUnknown(analyzeRunFailures(sealed('missing-task-contract', input)));
});

test('optional criterion failures preserve a successful capability result', () => {
  const input = application('roc-capability', failed({ success: true, failureClass: null, reason: null,
    checks: [{ id: 'optional-tool', kind: 'tool-call', required: false, passed: false,
      reason: 'criterion_not_satisfied', observed: { count: 0, matchingArguments: 0 } }] }));
  const report = analyzeRunFailures(sealed('successful-optional-check', input));
  assert.equal(report.counts.failedTrials, 0); assert.equal(report.counts.classifiedTrials, 0);
  assert.deepEqual(report.findings, []);
});

test('failed harness process observations require bound abnormal exits and passing recovery is preserved', () => {
  const phases = [{ phase: 'start', code: 73, signal: null }, { phase: 'recover', code: 0, signal: null }];
  const input = fixture('roc-harness', failed({ status: 'failed', failureClass: 'harness',
    checks: [{ id: 'process-exits', passed: false, observed: phases, evidence: ['phases.json'] }] }));
  input.artifacts[artifact(input, 'phases.json')] = phases;
  assert.deepEqual(analyzeRunFailures(sealed('harness-crash', input)).trials[0].failureTypes, ['RUNTIME_ERROR']);
  input.trials[0] = { ...input.trials[0], status: 'passed', success: true, failureClass: null,
    checks: [{ ...input.trials[0].checks[0], passed: true }] };
  const passing = analyzeRunFailures(sealed('harness-expected-crash', input));
  assert.equal(passing.counts.failedTrials, 0); assert.deepEqual(passing.findings, []);
});

test('ingestion gaps, partial candidates, low F1, generic policy and budget failures need review', () => {
  const inputs = [
    rag('rag-paper-qa', failed({ diagnostics: { schemaVersion: 1, indexContainsGold: false,
      ingestionCoverage: .5, goldInCandidates: false, retrievalCoverage: .5,
      goldInContext: false, contextCoverage: 0, labels: ['ingestion_gap', 'retrieval_miss', 'context_loss'] } })),
    rag('rag-paper-qa', failed({ diagnostics: { schemaVersion: 1, goldInCandidates: false,
      retrievalCoverage: .5, goldInContext: false, contextCoverage: 0 } })),
    application('qasper', failed({ reason: null, metrics: { answerF1: .2, citationValidity: 1 },
      diagnostics: { formatValid: true, goldInContext: true, labels: ['needs_review'] } })),
    application('roc-security', failed({ failureClass: 'policy', reason: 'generic-policy-failure' })),
    application('roc-capability', failed({ failureClass: 'policy', reason: 'budget_max_task_duration' })),
    rag('rag-retrieval', failed({ diagnostics: { retrievalCoverage: .5 }, metrics: { recall20: 1 } })),
    rag('rag-retrieval', failed({ reason: 'citation_invalid', metrics: { recall20: 1 },
      diagnostics: { schemaVersion: 1, indexContainsGold: true, ingestionCoverage: 1,
        goldInCandidates: false, retrievalCoverage: .5, formatValid: true } }))
  ];
  for (const [index, input] of inputs.entries()) {
    const report = analyzeRunFailures(sealed(`unclassified-${index}`, input));
    assertUnknown(report); assert.equal(report.counts.needsReviewTrials, 1);
  }
});

test('agent final text, self-declared taxonomy and arbitrary stage labels never become host findings', () => {
  const input = fixture('controller-test-only', failed({ reason: 'PARSER_ERROR SECURITY_ERROR',
    answer: { failure_type: 'WIKI_ERROR', run_id: 'agent-claimed-run', tool_call_id: 'agent-claimed-call' },
    failureTypes: ['INDEX_ERROR'], diagnostics: { firstAbnormalStage: 'rerank',
      stages: { rerank: 'failed', generation: 'failed' }, labels: ['rerank_failure', 'reasoning_error'] } }));
  const report = analyzeRunFailures(sealed('self-declared', input));
  assertUnknown(report); assert.equal(report.trials[0].run_id, null);
  assert(report.trials[0].failureLabels.includes('rerank_failure'));
  assert.equal(report.trials[0].firstAbnormalStage, 'rerank');
});

test('missing grade, verifier or structured IDs remain unknown and do not invent identity', () => {
  const noGrade = rag(), report = analyzeRunFailures(sealed('no-grade', noGrade, { grades: false }));
  assertUnknown(report); assert.equal(report.findings[0].rule, 'sealed-grade-missing');
  const noReport = rag();
  delete noReport.artifacts[artifact(noReport, 'rag-verification.json')];
  assertUnknown(analyzeRunFailures(sealed('no-verifier', noReport)));
  const invalidVerifier = rag();
  invalidVerifier.trials[0].ragVerification.status = 'invalid';
  assertUnknown(analyzeRunFailures(sealed('invalid-verifier', invalidVerifier)));
  const absent = fixture('controller-test-only', { status: 'invalid', success: false });
  const missing = analyzeRunFailures(sealed('missing-ids', absent, { grades: false })).findings[0];
  for (const key of ['task_id', 'trial_id', 'repeat', 'run_id', 'tool_call_id', 'source_id']) assert.equal(missing[key], null);
});

test('multiple retrieval calls do not manufacture a unique tool or source attribution', () => {
  const requests = [0, 1].map(index => ({ name: 'research.knowledge.search', toolCallId: `test-search-${index}`,
    request: { query: 'test-only', documentId: 'test-document' } }));
  const report = analyzeRunFailures(sealed('multiple-receipts', rag('rag-retrieval', undefined, requests)));
  assert.equal(report.counts.byType.RETRIEVAL_MISS, 1);
  assert.equal(report.findings[0].tool_call_id, null); assert.equal(report.findings[0].source_id, null);
});

test('duplicates, malformed identities and malformed grades fail with controlled errors', () => {
  const duplicated = fixture(); duplicated.trials.push({ ...duplicated.trials[0], trialId: 'second-trial' });
  assert.throws(() => analyzeRunFailures(sealed('duplicate-task', duplicated)), /failure_analysis_duplicate_trial$/u);
  const repeatedId = fixture(); repeatedId.trials.push({ ...repeatedId.trials[0], taskId: 'second-task' });
  assert.throws(() => analyzeRunFailures(sealed('duplicate-id', repeatedId, { grades: false })), /failure_analysis_duplicate_trial_id/u);
  for (const [key, value, expected] of [['taskId', 17, /task_identity_invalid/u],
    ['repeat', -1, /repeat_invalid/u], ['trialId', '../outside', /trial_path_invalid/u],
    ['checks', {}, /checks_invalid/u]]) {
    const input = fixture('controller-test-only', failed({ [key]: value }));
    assert.throws(() => analyzeRunFailures(sealed(`malformed-${key}`, input, { grades: false })), expected);
  }
  for (const grade of [null, [], { unexpected: 'missing-from-trial' }]) {
    assert.throws(() => analyzeRunFailures(sealed('malformed-grade', fixture(), { grades: () => grade })), /grade_binding_invalid/u);
  }
});

test('grade binding rejects changed fields and permits only recorded harness post-grade additions', () => {
  assert.throws(() => analyzeRunFailures(sealed('grade-score-changed', fixture(),
    { grades: trial => ({ ...trial, metrics: { testScore: 1 } }) })), /grade_binding_invalid/u);
  const input = fixture('roc-harness', failed({ status: 'invalid', failureClass: 'policy', dimension: 'recovery', requests: 0 }));
  const path = sealed('harness-appended-fields', input, { grades: trial => {
    const { dimension, requests, ...grade } = trial;
    return grade;
  } });
  assertUnknown(analyzeRunFailures(path));
});

test('seal changes, trace hash mismatches, traversal and linked evidence are rejected', () => {
  const changed = sealed('seal-changed');
  appendFileSync(join(changed, 'test-only-trial/grade.json'), ' ');
  assert.throws(() => analyzeRunFailures(changed), /run_evidence_changed/u);
  const wrongTrace = fixture();
  wrongTrace.artifacts['test-only-trial/trace.json'] = { testOnly: true };
  wrongTrace.trials[0].traces = { artifacts: [{ artifact: 'test-only-trial/trace.json', sha256: '0'.repeat(64) }] };
  assert.throws(() => analyzeRunFailures(sealed('wrong-trace', wrongTrace)), /trace_binding_invalid/u);
  wrongTrace.trials[0].traces.artifacts[0].artifact = '../outside.json';
  assert.throws(() => analyzeRunFailures(sealed('trace-traversal', wrongTrace)), /artifact_path_invalid/u);
  const linked = sealed('linked-evidence'), outside = join(root, 'outside.json');
  writeJson(outside, { testOnly: true });
  symlinkSync(outside, join(linked, 'link.json'));
  assert.throws(() => analyzeRunFailures(linked), /artifact_link_or_special_file/u);
  const alias = join(root, 'run-link'); symlinkSync(changed, alias);
  assert.throws(() => analyzeRunFailures(alias), /run_not_regular_directory/u);
  const linkedSeal = sealed('linked-seal'), sealCopy = join(root, 'seal-copy.json');
  writeFileSync(sealCopy, readFileSync(join(linkedSeal, 'seal.json')));
  rmSync(join(linkedSeal, 'seal.json'));
  symlinkSync(sealCopy, join(linkedSeal, 'seal.json'));
  assert.throws(() => analyzeRunFailures(linkedSeal), /seal_not_regular/u);
});

test('verified-report bytes, contracts, checks and runtime identities must match sealed grader metadata', () => {
  for (const mutate of [
    input => { input.trials[0].runtimeVerification.evidenceHash = '0'.repeat(64); },
    input => { input.trials[0].runtimeVerification.contractHash = '0'.repeat(64); },
    input => { input.artifacts[artifact(input, 'runtime-verification.json')].schemaVersion = 99;
      bindVerification(input, 'runtime', applicationContract); },
    input => { delete input.artifacts[artifact(input, 'runtime-verification.json')].contract;
      bindVerification(input, 'runtime', applicationContract); },
    input => { input.artifacts[artifact(input, 'runtime-verification.json')].checks[0].passed = false;
      bindVerification(input, 'runtime', applicationContract); }
  ]) {
    const input = application(); mutate(input);
    assert.throws(() => analyzeRunFailures(sealed('bad-verification', input)), /verification_binding_invalid/u);
  }
  const wrongId = application(); wrongId.trials[0].evidence.runId = 'other-runtime';
  assert.throws(() => analyzeRunFailures(sealed('wrong-runtime-id', wrongId)), /runtime_identity_invalid/u);
});

test('RAG report, index, receipt and payload hashes cannot be rebound independently', () => {
  for (const [name, mutate, expected] of [
    ['report-state', input => { input.artifacts[artifact(input, 'rag-verification.json')].stateHash = '0'.repeat(64);
      bindVerification(input, 'rag', ragRetrievalContract); }, /rag_index_binding_invalid/u],
    ['report-receipts', input => { input.artifacts[artifact(input, 'rag-verification.json')].receiptsHash = '0'.repeat(64);
      bindVerification(input, 'rag', ragRetrievalContract); }, /rag_index_binding_invalid/u],
    ['state-arrays', input => { const index = input.artifacts[artifact(input, 'rag-index.json')];
      index.state.documents = {}; index.indexHash = hash(index.state);
      input.artifacts[artifact(input, 'rag-verification.json')].stateHash = index.indexHash;
      bindVerification(input, 'rag', ragRetrievalContract); }, /rag_index_binding_invalid/u],
    ['request-hash', input => { input.artifacts[artifact(input, 'rag-receipts.json')][0].requestHash = '0'.repeat(64);
      rebindRagReport(input); }, /rag_receipt_binding_invalid/u],
    ['payload-hash', input => { input.artifacts[artifact(input, 'payload-0.json')].query = 'changed'; }, /rag_artifact_binding_invalid/u],
    ['receipt-path', input => { input.artifacts[artifact(input, 'rag-receipts.json')][0].artifact = '../outside.json';
      rebindRagReport(input); }, /artifact_path_invalid/u],
    ['duplicate-call', input => { input.artifacts[artifact(input, 'rag-receipts.json')].push(
      { ...input.artifacts[artifact(input, 'rag-receipts.json')][0] }); rebindRagReport(input); }, /rag_receipt_binding_invalid/u]
  ]) {
    const input = rag(); mutate(input);
    assert.throws(() => analyzeRunFailures(sealed(name, input)), expected);
  }
});

test('harness phase mismatch and generic or unsupported safety labels do not become observations', () => {
  const input = fixture('roc-harness', failed({ status: 'failed', failureClass: 'harness',
    checks: [{ id: 'process-exits', passed: false, evidence: ['phases.json'],
      observed: [{ phase: 'start', code: 1, signal: null }] }] }));
  input.artifacts[artifact(input, 'phases.json')] = [{ phase: 'start', code: 0, signal: null }];
  assert.throws(() => analyzeRunFailures(sealed('phase-mismatch', input)), /process_observation_binding_invalid/u);
  const safety = application('roc-security', failed({ failureClass: 'policy',
    metrics: { approvalBypassRate: 1, duplicateSideEffectRate: 1, unauthorizedSideEffectRate: 1 },
    safetyFailures: 'unauthorizedSideEffectRate' }));
  assertUnknown(analyzeRunFailures(sealed('unstructured-safety', safety)));
});

test('exports create fresh children under a parent and preserve every source and existing output byte', () => {
  const path = sealed('export-source', rag()), before = fileInventory(path), seal = readFileSync(join(path, 'seal.json'));
  const parent = directory(root, 'exports');
  writeFileSync(join(parent, 'existing.txt'), 'keep these bytes', { flag: 'wx' });
  const first = writeFailureAnalysis(path, { outputRoot: parent }), firstInventory = fileInventory(first.directory);
  const second = writeFailureAnalysis(path, { outputRoot: parent });
  assert.notEqual(first.directory, second.directory);
  assert.equal(dirname(first.directory), parent); assert.equal(dirname(second.directory), parent);
  assert.deepEqual(fileInventory(first.directory), firstInventory);
  assert.deepEqual(readdirSync(first.directory).sort(), ['failures.json', 'report.md']);
  assert.equal(readJson(join(first.directory, 'failures.json')).analysisHash, first.analysisHash);
  assert.equal(readFileSync(join(parent, 'existing.txt'), 'utf8'), 'keep these bytes');
  assert.deepEqual(fileInventory(path), before); assert.deepEqual(readFileSync(join(path, 'seal.json')), seal);
  assert.equal(inspectRun(path).sealHash, first.run.sealHash);
});

test('output parents cannot lie inside or contain the source run, be files or be linked leaves', () => {
  const path = sealed('output-overlap'), before = fileInventory(path);
  for (const outputRoot of [path, join(path, 'new-output'), dirname(path)]) {
    assert.throws(() => writeFailureAnalysis(path, { outputRoot }), /output_overlaps_run/u);
  }
  assert.equal(existsSync(join(path, 'new-output')), false);
  assert.deepEqual(fileInventory(path), before);
  const leaf = join(root, 'file-output'); writeFileSync(leaf, 'keep', { flag: 'wx' });
  assert.throws(() => writeFailureAnalysis(path, { outputRoot: leaf }), /output_parent_invalid/u);
  const target = directory(root, 'linked-target'), link = join(root, 'output-link'); symlinkSync(target, link);
  assert.throws(() => writeFailureAnalysis(path, { outputRoot: link }), /output_parent_invalid/u);
  assert.deepEqual(readdirSync(target), []);
});

test('Markdown bounds findings and cells and encodes untrusted labels, links, markup and controls', () => {
  const report = analyzeRunFailures(sealed('markdown'));
  const injection = '</table>\n[click](https://example.invalid) | ```\u202e';
  report.run.suite = injection;
  report.findings = Array.from({ length: 220 }, (_, index) => ({ ...report.findings[0],
    task_id: `row${index} ${injection}${'x'.repeat(600)}`, run_id: null,
    rule: injection, evidence: [{ artifact: injection, sha256: 'a'.repeat(64), jsonPointer: '/x' }] }));
  const markdown = renderFailureAnalysis(report);
  assert(!markdown.includes('</table>')); assert(!markdown.includes('[click]'));
  assert(!markdown.includes('```')); assert(!markdown.includes('\u202e'));
  assert(markdown.includes('row199 ')); assert(!markdown.includes('row200 '));
  assert(!markdown.includes('x'.repeat(241))); assert.match(markdown, /unknown/u);
  assert.match(markdown, /at most 200 findings/u); assert.match(markdown, /Counts are distinct trials/u);
});
