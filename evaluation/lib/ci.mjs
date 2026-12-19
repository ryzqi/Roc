import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { directory, EVAL_ROOT, fileInventory, hash, ROOT, sha256, writeJson } from './common.mjs';
import { command } from './process.mjs';
import { inspectRun } from './report.mjs';

const componentTests = [
  'tests/unit/execution-grant-broker.test.mjs',
  'tests/unit/checkpoint-write-order.test.mjs',
  'tests/unit/agent-effect-reconciliation.test.mjs',
  'tests/unit/context-contract-audit.test.mjs',
  'tests/unit/context-prompt-policy.test.mjs',
  'tests/unit/framework-capability-middleware.test.mjs',
  'tests/unit/run-capability-manifest.test.mjs',
  'tests/unit/tool-description-contracts.test.mjs',
  'tests/unit/context-compaction-pipeline.test.mjs',
  'tests/unit/dynamic-tool-menu.test.mjs',
  'tests/unit/deep-agent-stream-role.test.mjs',
  'tests/unit/deep-agent-stream-lifecycle.test.mjs',
  'tests/unit/tool-input-preflight.test.mjs',
  'tests/unit/research-batch-runtime.test.mjs',
  'tests/unit/memory-runtime.test.mjs',
  'tests/unit/memory-lifecycle.test.mjs',
  'tests/unit/research-download-lifecycle.test.mjs',
  'tests/unit/research-toolchain-packaging.test.mjs',
  'tests/unit/research-ovis-document-parser.test.mjs',
  'tests/unit/scientific-query-orchestrator.test.mjs',
  'tests/unit/scientific-retrieval.test.mjs',
  'tests/unit/scientific-context.test.mjs',
  'tests/unit/scientific-extraction-service.test.mjs',
  'tests/unit/wiki-scientific-synthesis.test.mjs',
  'tests/unit/research-paper-index-context.test.mjs',
  'tests/unit/research-stage-handoff-dag.test.mjs',
  'tests/unit/writing-context.test.mjs'
];
const literatureEvidenceTests = [
  'tests/integration/literature-auto-ingestion.test.mjs',
  'tests/integration/literature-writing-handoff.test.mjs'
];

// Fixed local engineering commands. This entry point never selects a configured
// generation/embedding/reranking provider or a quality/release profile.
export function engineeringChecks(scratch) {
  const cli = ['evaluation/lib/cli.mjs'];
  return [
    { id: 'framework-tests', args: ['--test', '--test-concurrency=2', 'evaluation/tests/'], timeoutMs: 1200000 },
    { id: 'component-tests', args: ['--test', '--test-concurrency=2', ...componentTests], timeoutMs: 300000 },
    { id: 'literature-evidence-integration', args: ['--test', '--test-concurrency=1', ...literatureEvidenceTests], timeoutMs: 300000 },
    { id: 'runtime-smoke', suite: 'roc-harness', args: [...cli, 'run', '--suite', 'roc-harness', '--profile', 'smoke'], timeoutMs: 300000 },
    { id: 's01-contract', suite: 'roc-s01', args: [...cli, 'check', '--suite', 'roc-s01'], timeoutMs: 120000 },
    { id: 'frozen-retrieval-contract', suite: 'frozen-retrieval', args: [...cli, 'check', '--suite', 'frozen-retrieval',
      '--corpus', 'tests/fixtures/local-retrieval-quality-context-role-v2.json'], timeoutMs: 120000 }
  ].map(check => check.suite ? { ...check, outputRoot: join(scratch, check.id),
    args: [...check.args, '--output-root', join(scratch, check.id)] } : check);
}

function freshRoot(outputRoot) {
  if (outputRoot === undefined) return realpathSync(directory(join(EVAL_ROOT, 'local/ci'), 'engineering'));
  const requested = resolve(outputRoot);
  mkdirSync(dirname(requested), { recursive: true, mode: 0o700 });
  const root = join(realpathSync(dirname(requested)), basename(requested));
  // Existing outputs, including links and empty directories, are never reused.
  mkdirSync(root, { mode: 0o700 });
  return root;
}
function readRegularFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('ci_artifact_not_regular_file');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}
function onlyResultDirectory(parent) {
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || realpathSync(parent) !== parent) {
    throw new Error('ci_result_parent_invalid');
  }
  const entries = readdirSync(parent);
  if (entries.length !== 1) throw new Error('ci_requires_one_result_directory');
  const result = join(parent, entries[0]), stat = lstatSync(result);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('ci_result_directory_invalid');
  return result;
}
export function archiveEvidence(source, target) {
  const inventory = fileInventory(source);
  // Read every file before publishing any evidence. Partial or linked scratch
  // trees stay local and never enter the workflow's uploaded artifact directory.
  const files = inventory.map(file => {
    const bytes = readRegularFile(join(source, file.path));
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw new Error('ci_evidence_changed_during_archive');
    return { path: file.path, bytes };
  });
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  for (const file of files) {
    const destination = join(target, file.path);
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    const fd = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, file.bytes); } finally { closeSync(fd); }
  }
  if (hash(fileInventory(source)) !== hash(inventory) || hash(fileInventory(target)) !== hash(inventory)) {
    throw new Error('ci_evidence_changed_during_archive');
  }
  return { inventoryHash: hash(inventory), files: inventory.length };
}
function runEvidence(check, artifacts) {
  const source = onlyResultDirectory(check.outputRoot), run = inspectRun(source);
  const { manifest, summary, trials } = run;
  if (manifest.suite !== check.suite || summary.suite !== check.suite) throw new Error('ci_result_suite_mismatch');
  const harness = check.suite === 'roc-harness';
  if (manifest.evidence !== (harness ? 'controlled-model' : 'engineering-fixture')
    || manifest.profile !== (harness ? 'smoke' : 'offline-audit')) throw new Error('ci_result_scope_mismatch');
  const zeroInference = harness ? summary.usage?.inferenceRequests === 0
    : summary.usage?.requests === 0 && summary.modelCalls === 0 && summary.externalCalls === 0;
  if (!zeroInference) throw new Error('ci_unexpected_model_or_external_calls');
  const complete = summary.status === 'complete' && Number.isSafeInteger(summary.expected) && summary.expected > 0
    && summary.attempted === summary.expected && summary.scored === summary.expected && summary.invalid === 0
    && summary.fatal === null && trials.length === summary.expected;
  const passed = complete && (harness
    ? summary.assessment === 'pass' && summary.passed === summary.expected && summary.metrics?.scenarioPassRate === 1
      && trials.every(trial => trial.status === 'passed' && trial.metrics?.scenarioPassRate === 1
        && Array.isArray(trial.checks) && trial.checks.length > 0 && trial.checks.every(value => value.passed === true))
    : summary.regressionAcceptance === 'not_evaluated' && summary.trialSetValid === true
      && summary.metrics?.auditPassRate === 1 && trials.every(trial => trial.status === 'scored' && trial.metrics?.auditPassRate === 1));
  const artifact = join('runs', check.id);
  archiveEvidence(source, join(artifacts, artifact));
  return { directory: artifact, sealHash: run.sealHash, complete, passed,
    status: summary.status, assessment: summary.assessment ?? 'unassessed',
    evidence: manifest.evidence, qualityConclusion: summary.qualityConclusion,
    expected: summary.expected, scored: summary.scored, metrics: summary.metrics,
    source: { commit: manifest.source?.commit, sourceHash: manifest.source?.sourceHash,
      lockfileHash: manifest.source?.lockfileHash }, inferenceRequests: 0 };
}

// Summary inputs may contain task IDs, error messages and source metadata.
// Encode punctuation as entities so they cannot become HTML, links, Markdown
// structure or code fences; bound both length and the number of displayed rows.
export function summaryCell(value) {
  const text = String(value ?? 'unknown').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/gu, ' ').trim();
  return Array.from(text).slice(0, 240).map(character => /[\p{L}\p{N} -]/u.test(character)
    ? character : `&#${character.codePointAt(0)};`).join('');
}
export function renderCISummary(report) {
  const checks = (report.checks ?? []).slice(0, 16);
  const rows = checks.map(check =>
    `| ${summaryCell(check.id)} | ${summaryCell(check.status)} | ${summaryCell(check.exitCode)} | ${summaryCell(check.durationMs)} |`).join('\n');
  const failures = checks.filter(check => check.error).map(check =>
    `- ${summaryCell(check.id)}: ${summaryCell(check.error)}`).join('\n');
  const qualification = report.qualification ?? {};
  return `# Roc engineering evaluation\n\nEngineering assessment: ${summaryCell(report.assessment)}. Execution status: ${summaryCell(report.status)}.\n\nScope: deterministic production regressions (including the paper-to-writing evidence chain), controlled Runtime smoke and offline data contracts. Model quality and release approval remain unassessed.\n\n| Check | Status | Process exit | Duration ms |\n| --- | --- | --- | --- |\n${rows}\n\nDataset qualification: ${summaryCell(qualification.status)}; audited suites: ${summaryCell(qualification.suites)}; registered sources: ${summaryCell(qualification.sources)}.\n\n${failures ? `Failures:\n\n${failures}\n\n` : ''}Controller JSON, logs and validated sealed runs are in the uploaded engineering artifact. The readiness audit retains missing data, review and baseline requirements.\n`;
}
export function appendCISummary(path, report) {
  // GitHub creates this file. Do not create arbitrary paths or follow a link.
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('ci_summary_not_regular_file');
    writeFileSync(fd, renderCISummary(report), 'utf8');
  } finally { closeSync(fd); }
}
async function defaultAuditWriter(outputRoot) {
  const { writeEvaluationAudit } = await import('./audit.mjs');
  return writeEvaluationAudit(outputRoot);
}
function validateAudit(report) {
  if (report.schemaVersion !== 1 || report.kind !== 'evaluation-readiness-audit' || report.status !== 'complete'
    || typeof report.qualityReady !== 'boolean' || !Array.isArray(report.suites) || !Array.isArray(report.sources)
    || !Array.isArray(report.issues) || !report.scientificRag || !report.inputHashes) throw new Error('ci_readiness_audit_invalid');
}

export async function runEvaluationCI({ outputRoot, summaryFile, signal } = {},
  { execute = command, writeAudit = defaultAuditWriter, progress = () => {} } = {}) {
  const root = freshRoot(outputRoot), artifacts = join(root, 'artifacts'), scratch = join(root, 'scratch');
  mkdirSync(artifacts, { mode: 0o700 }); mkdirSync(scratch, { mode: 0o700 });
  mkdirSync(join(artifacts, 'logs'), { mode: 0o700 });
  const report = { schemaVersion: 1, kind: 'roc-evaluation-ci', scope: 'engineering-only',
    startedAt: new Date().toISOString(), environment: { node: process.version, platform: process.platform, arch: process.arch },
    checks: [], qualification: { status: 'unassessed', qualityReady: null, suites: null, sources: null },
    qualityConclusion: 'unassessed', releaseEligible: false };
  for (const check of engineeringChecks(scratch)) {
    const started = Date.now(), result = { id: check.id,
      command: { executable: process.execPath, args: check.args, cwd: ROOT }, timeoutMs: check.timeoutMs,
      status: 'incomplete', exitCode: null, durationMs: null };
    progress(check.id, 'started');
    try {
      signal?.throwIfAborted();
      if (check.outputRoot) mkdirSync(check.outputRoot, { mode: 0o700 });
      const child = await execute(process.execPath, check.args, { cwd: ROOT, signal,
        timeoutMs: check.timeoutMs, maxBytes: 16 * 1024 * 1024 });
      result.exitCode = child.exitCode;
      result.logs = {};
      for (const stream of ['stdout', 'stderr']) {
        const log = join('logs', `${check.id}.${stream}.txt`);
        writeFileSync(join(artifacts, log), child[stream], { flag: 'wx', mode: 0o600 });
        result.logs[stream] = log;
      }
      result.status = child.exitCode === 0 ? 'passed' : child.exitCode === 2 || child.exitCode === null ? 'incomplete' : 'failed';
      if (child.exitCode !== 0) result.error = 'ci_child_check_failed';
      if (check.suite) {
        result.evidence = runEvidence(check, artifacts);
        if (!result.evidence.complete) { result.status = 'incomplete'; result.error = 'ci_run_incomplete'; }
        else if (!result.evidence.passed) { result.status = 'failed'; result.error = 'ci_engineering_gate_failed'; }
      }
    } catch (error) {
      result.status = 'incomplete'; result.error = error.message;
      result.failureClass = error.failureClass ?? 'infrastructure';
    }
    result.durationMs = Date.now() - started;
    report.checks.push(result); progress(check.id, result.status);
  }
  const auditStarted = Date.now(), auditCheck = { id: 'data-readiness-audit',
    command: { module: 'evaluation/lib/audit.mjs', export: 'writeEvaluationAudit', cwd: ROOT },
    status: 'incomplete', exitCode: null, durationMs: null };
  progress(auditCheck.id, 'started');
  try {
    signal?.throwIfAborted();
    const parent = join(scratch, 'readiness-audit');
    mkdirSync(parent, { mode: 0o700 });
    await writeAudit(parent);
    const source = onlyResultDirectory(parent);
    fileInventory(source);
    const audit = JSON.parse(readRegularFile(join(source, 'audit.json')));
    validateAudit(audit);
    archiveEvidence(source, join(artifacts, 'readiness-audit'));
    report.qualification = { status: audit.qualityReady ? 'ready' : 'blocked', qualityReady: audit.qualityReady,
      suites: audit.suites.length, sources: audit.sources.length, issues: audit.issues,
      inputHashes: audit.inputHashes, artifact: 'readiness-audit/audit.json' };
    auditCheck.status = 'passed'; auditCheck.exitCode = 0;
  } catch (error) { auditCheck.error = error.message; }
  auditCheck.durationMs = Date.now() - auditStarted;
  report.checks.push(auditCheck); progress(auditCheck.id, auditCheck.status);
  report.status = report.checks.some(check => check.status === 'incomplete') ? 'incomplete' : 'complete';
  report.assessment = report.checks.every(check => check.status === 'passed') ? 'pass' : 'fail';
  report.finishedAt = new Date().toISOString();
  if (summaryFile) {
    try { appendCISummary(summaryFile, report); }
    catch (error) {
      report.summaryError = error.message; report.status = 'incomplete'; report.assessment = 'fail';
    }
  }
  writeJson(join(artifacts, 'ci.json'), report);
  writeFileSync(join(artifacts, 'report.md'), renderCISummary(report), { flag: 'wx', mode: 0o600 });
  return { directory: root, artifacts, ...report, exitCode: report.status !== 'complete' ? 2 : report.assessment === 'pass' ? 0 : 3 };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const controller = new AbortController(), abort = () => controller.abort(new Error('ci_cancelled'));
  process.once('SIGINT', abort); process.once('SIGTERM', abort);
  try {
    const { values, positionals } = parseArgs({ options: { 'output-root': { type: 'string' }, help: { type: 'boolean' } } });
    if (positionals.length) throw new Error('ci_unexpected_arguments');
    if (values.help) console.log('pnpm evaluation:ci [--output-root FRESH_DIRECTORY]\nEngineering checks only; output contains artifacts/ and local scratch/.');
    else {
      const report = await runEvaluationCI({ outputRoot: values['output-root'],
        summaryFile: process.env.GITHUB_STEP_SUMMARY, signal: controller.signal },
      { progress: (id, status) => console.log(`[evaluation:ci] ${id}: ${status}`) });
      console.log(JSON.stringify({ directory: report.directory, artifacts: report.artifacts,
        status: report.status, assessment: report.assessment, qualification: report.qualification.status }));
      process.exitCode = report.exitCode;
    }
  } catch (error) {
    console.error(JSON.stringify({ status: 'incomplete', error: error.message })); process.exitCode = 2;
  } finally { process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort); }
}
