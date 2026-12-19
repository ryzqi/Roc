import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendCISummary, engineeringChecks, renderCISummary, runEvaluationCI, summaryCell } from '../lib/ci.mjs';
import { directory, fileInventory, hash, ROOT, writeJson } from '../lib/common.mjs';
import { inspectRun } from '../lib/report.mjs';
import { testArtifacts } from './test-artifacts.mjs';

// Synthetic sealed artifacts test the CI controller, never model quality or
// production runtime. No fixture below calls sourceIdentity or a real worker.
const root = testArtifacts('engineering-ci');
const auditReport = () => ({ schemaVersion: 1, kind: 'evaluation-readiness-audit', status: 'complete',
  qualityReady: false, suites: [{ id: 'fixture-suite', quality: 'blocked' }], sources: [{ id: 'fixture-source' }],
  scientificRag: { status: 'blocked', papers: 0, questions: 0 }, inputHashes: { registry: 'a'.repeat(64) },
  issues: [{ code: 'missing_human_review' }] });
function writeAudit(parent, report = auditReport()) {
  const result = directory(parent, 'audit');
  writeJson(join(result, 'audit.json'), report);
  writeFileSync(join(result, 'report.md'), 'Synthetic readiness report; quality remains blocked.\n');
  return { directory: result, ...report };
}
function sealedRun(parent, suite, { failed = false, tampered = false, link = false } = {}) {
  const result = directory(parent, suite), harness = suite === 'roc-harness';
  const metric = harness ? 'scenarioPassRate' : 'auditPassRate';
  const manifest = { suite, profile: harness ? 'smoke' : 'offline-audit', evidence: harness ? 'controlled-model' : 'engineering-fixture',
    source: { commit: 'fixture-commit', sourceHash: 'b'.repeat(64), lockfileHash: 'c'.repeat(64) } };
  const summary = { suite, status: 'complete', expected: 1, attempted: 1, scored: 1, invalid: 0, fatal: null,
    qualityConclusion: harness ? 'harness-only' : 'engineering-audit-only',
    metrics: { [metric]: failed ? 0 : 1 }, ...(harness ? { assessment: failed ? 'fail' : 'pass', passed: failed ? 0 : 1,
      usage: { inferenceRequests: 0 } } : { trialSetValid: true, regressionAcceptance: 'not_evaluated',
      usage: { requests: 0 }, modelCalls: 0, externalCalls: 0 }) };
  const trials = [{ status: harness ? failed ? 'failed' : 'passed' : 'scored', metrics: summary.metrics,
    checks: [{ id: 'fixture-check', passed: !failed }] }];
  writeJson(join(result, 'manifest.json'), manifest); writeJson(join(result, 'summary.json'), summary);
  writeJson(join(result, 'trials.json'), trials);
  writeFileSync(join(result, 'trace.txt'), 'public engineering fixture trace\n');
  const inventory = fileInventory(result);
  writeJson(join(result, 'seal.json'), { schemaVersion: 1, inventory, sha256: hash(inventory) });
  if (tampered) writeFileSync(join(result, 'trace.txt'), 'changed after sealing\n');
  if (link) symlinkSync(join(root, 'private-fixture.txt'), join(result, 'linked-secret.txt'));
  return result;
}
function executor(options = {}) {
  const calls = [];
  return { calls, execute: async (executable, args, config) => {
    calls.push({ executable, args, config });
    const suiteIndex = args.indexOf('--suite'), suite = suiteIndex === -1 ? null : args[suiteIndex + 1];
    if (suite && !options.missingRun) sealedRun(args[args.indexOf('--output-root') + 1], suite,
      suite === 'roc-harness' ? options : {});
    const testFailure = options.frameworkFailure && args.includes('evaluation/tests/') ||
      options.literatureFailure && args.includes('tests/integration/literature-writing-handoff.test.mjs');
    return { exitCode: testFailure ? 1 : options.failed && suite === 'roc-harness' ? 3 : 0, durationMs: 1,
      stdout: options.stdout ?? 'fixture stdout\n', stderr: 'fixture stderr\n' };
  } };
}
const optionsFor = name => ({ outputRoot: join(root, name) });
const checkFor = (result, id) => result.checks.find(check => check.id === id);

test('engineering CI retains verified evidence and distinguishes blocked quality from a passing engineering audit', async () => {
  const fake = executor(), summaryFile = join(root, 'github-summary.md');
  writeFileSync(summaryFile, 'existing summary\n');
  const result = await runEvaluationCI({ ...optionsFor('pass'), summaryFile }, { ...fake, writeAudit });
  assert.equal(result.exitCode, 0, JSON.stringify(result.checks));
  assert.equal(result.status, 'complete'); assert.equal(result.assessment, 'pass');
  assert.equal(result.qualification.status, 'blocked'); assert.equal(result.qualification.qualityReady, false);
  assert.equal(result.qualityConclusion, 'unassessed'); assert.equal(result.releaseEligible, false);
  assert.equal(result.checks.length, 7); assert.equal(fake.calls.length, 6);
  const recorded = JSON.parse(readFileSync(join(result.artifacts, 'ci.json'), 'utf8'));
  assert.equal(recorded.qualification.issues[0].code, 'missing_human_review');
  const run = inspectRun(join(result.artifacts, 'runs/runtime-smoke'));
  assert.equal(run.summary.assessment, 'pass');
  assert.equal(checkFor(result, 'runtime-smoke').evidence.sealHash, run.sealHash);
  assert.equal(readFileSync(join(result.artifacts, 'logs/framework-tests.stdout.txt'), 'utf8'), 'fixture stdout\n');
  const summary = readFileSync(summaryFile, 'utf8');
  assert.match(summary, /^existing summary\n/);
  assert.match(summary, /Dataset qualification: blocked/);
  assert.match(summary, /Model quality and release approval remain unassessed/);
  assert.equal(summary.includes('public engineering fixture trace'), false);
});

test('failed framework checks stay nonzero while all independent engineering checks and audit still execute', async () => {
  const fake = executor({ frameworkFailure: true });
  const result = await runEvaluationCI(optionsFor('failed-framework'), { ...fake, writeAudit });
  assert.equal(result.exitCode, 3, JSON.stringify(result.checks)); assert.equal(result.assessment, 'fail');
  assert.equal(result.status, 'complete'); assert.equal(result.checks[0].exitCode, 1);
  assert.equal(result.checks[0].status, 'failed'); assert.equal(result.checks.at(-1).status, 'passed');
  assert.equal(fake.calls.length, 6);
  assert.equal(existsSync(join(result.artifacts, 'logs/framework-tests.stderr.txt')), true);
});

test('the paper-to-writing integration is an independent required engineering check', async () => {
  const result = await runEvaluationCI(optionsFor('failed-literature'), { ...executor({ literatureFailure: true }), writeAudit });
  const check = checkFor(result, 'literature-evidence-integration');
  assert.equal(result.exitCode, 3);
  assert.equal(check.status, 'failed');
  assert.equal(check.exitCode, 1);
  assert.equal(checkFor(result, 'runtime-smoke').status, 'passed');
  assert.equal(checkFor(result, 'data-readiness-audit').status, 'passed');
  assert.equal(existsSync(join(result.artifacts, 'logs/literature-evidence-integration.stderr.txt')), true);
});

test('sealed failed runtime gates retain their trace and cannot pass through a successful process exit', async () => {
  const fake = executor({ failed: true });
  const execute = async (...args) => ({ ...await fake.execute(...args), exitCode: 0 });
  const result = await runEvaluationCI(optionsFor('failed-gate'), { execute, writeAudit });
  assert.equal(result.exitCode, 3, JSON.stringify(result.checks)); assert.equal(checkFor(result, 'runtime-smoke').exitCode, 0);
  assert.equal(checkFor(result, 'runtime-smoke').status, 'failed'); assert.equal(checkFor(result, 'runtime-smoke').error, 'ci_engineering_gate_failed');
  assert.equal(inspectRun(join(result.artifacts, 'runs/runtime-smoke')).summary.assessment, 'fail');
  assert.equal(readFileSync(join(result.artifacts, 'runs/runtime-smoke/trace.txt'), 'utf8'), 'public engineering fixture trace\n');
});

test('stdout workflow markers and forged result paths remain log data and cannot supply missing sealed evidence', async () => {
  const forged = directory(root, 'external-forged');
  sealedRun(forged, 'roc-harness');
  const stdout = `::error::injected workflow command\n{"directory":"${forged}","status":"complete"}\nRUN_PATH=${forged}\n`;
  const fake = executor({ missingRun: true, stdout });
  const result = await runEvaluationCI(optionsFor('forged-stdout'), { ...fake, writeAudit });
  assert.equal(result.exitCode, 2); assert.equal(checkFor(result, 'runtime-smoke').status, 'incomplete');
  assert.equal(existsSync(join(result.artifacts, 'runs')), false);
  assert.equal(readFileSync(join(result.artifacts, 'logs/runtime-smoke.stdout.txt'), 'utf8'), stdout);
  assert.equal(renderCISummary(result).includes('::error::'), false);
  assert.equal(renderCISummary(result).includes(forged), false);
});

test('corrupt seals and linked scratch artifacts are never copied to the upload directory', async () => {
  writeFileSync(join(root, 'private-fixture.txt'), 'must not be uploaded\n');
  for (const mode of ['tampered', 'link']) {
    const fake = executor({ [mode]: true });
    const result = await runEvaluationCI(optionsFor(`invalid-${mode}`), { ...fake, writeAudit });
    assert.equal(result.exitCode, 2); assert.equal(checkFor(result, 'runtime-smoke').status, 'incomplete');
    assert.equal(existsSync(join(result.artifacts, 'runs/runtime-smoke')), false);
    assert.equal(existsSync(join(result.artifacts, 'private-fixture.txt')), false);
    assert.equal(existsSync(join(result.artifacts, 'logs/runtime-smoke.stdout.txt')), true);
  }
});

test('a replaced output parent cannot redirect evidence discovery to an external sealed run', async () => {
  const external = directory(root, 'external-parent'); sealedRun(external, 'roc-harness');
  const fake = executor(), execute = async (executable, args, config) => {
    const child = await fake.execute(executable, args, config);
    if (args.includes('roc-harness')) {
      const parent = args[args.indexOf('--output-root') + 1];
      renameSync(parent, `${parent}-original`); symlinkSync(external, parent);
    }
    return child;
  };
  const result = await runEvaluationCI(optionsFor('replaced-parent'), { execute, writeAudit });
  assert.equal(result.exitCode, 2);
  assert.equal(checkFor(result, 'runtime-smoke').error, 'ci_result_parent_invalid');
  assert.equal(existsSync(join(result.artifacts, 'runs/runtime-smoke')), false);
});

test('malformed readiness audits are incomplete and cannot replace a blocked audit with fabricated qualification', async () => {
  const fake = executor();
  const result = await runEvaluationCI(optionsFor('invalid-audit'), { ...fake,
    writeAudit: parent => writeAudit(parent, { ...auditReport(), kind: 'untrusted-success', qualityReady: true }) });
  assert.equal(result.exitCode, 2);
  assert.equal(result.checks.at(-1).error, 'ci_readiness_audit_invalid');
  assert.equal(result.qualification.status, 'unassessed');
  assert.equal(result.qualification.qualityReady, null);
  assert.equal(existsSync(join(result.artifacts, 'readiness-audit')), false);
});

test('CI requires a fresh exact output root and preserves existing files and symlink targets', async () => {
  const outputRoot = join(root, 'existing-output'); mkdirSync(outputRoot);
  writeFileSync(join(outputRoot, 'keep.txt'), 'preserve me\n');
  let calls = 0;
  await assert.rejects(runEvaluationCI({ outputRoot }, { execute: () => { calls++; } }), { code: 'EEXIST' });
  assert.equal(calls, 0); assert.equal(readFileSync(join(outputRoot, 'keep.txt'), 'utf8'), 'preserve me\n');
  const link = join(root, 'existing-output-link'); symlinkSync(outputRoot, link);
  await assert.rejects(runEvaluationCI({ outputRoot: link }), { code: 'EEXIST' });
  assert.equal(readFileSync(join(outputRoot, 'keep.txt'), 'utf8'), 'preserve me\n');
});

test('summary rendering bounds and escapes untrusted Markdown, links, controls and HTML', () => {
  const malicious = 'bad\n| injected | ![image](https://evil.invalid/) `code` <script> &amp; \u001b[31m \u202e';
  const summary = renderCISummary({ status: 'complete', assessment: 'fail',
    checks: [{ id: malicious, status: malicious, error: malicious, exitCode: 1 }],
    qualification: { status: malicious } });
  for (const raw of ['![image]', 'https://', '<script>', '`code`', '\u001b', '\u202e', '\n| injected |']) {
    assert.equal(summary.includes(raw), false, raw);
  }
  assert.match(summary, /&#60;script&#62;/);
  assert.equal(summaryCell('x'.repeat(10000)).length, 240);
  const many = renderCISummary({ checks: Array.from({ length: 100 }, (_, index) => ({ id: `check-${index}` })) });
  assert.equal(many.includes('check-15'), true); assert.equal(many.includes('check-16'), false);
});

test('summary writes reject symlinks, non-files and absent targets without modifying their contents', () => {
  const target = join(root, 'summary-target.md'); writeFileSync(target, 'untouched\n');
  const link = join(root, 'summary-link.md'); symlinkSync(target, link);
  assert.throws(() => appendCISummary(link, {}), { code: 'ELOOP' });
  assert.equal(readFileSync(target, 'utf8'), 'untouched\n');
  assert.throws(() => appendCISummary(join(root, 'absent-summary.md'), {}), { code: 'ENOENT' });
  assert.equal(existsSync(join(root, 'absent-summary.md')), false);
  assert.throws(() => appendCISummary(root, {}));
});

test('the CI plan and workflow restrict execution and uploads to the engineering scope', () => {
  const checks = engineeringChecks('/owned/scratch');
  assert.equal(checks.filter(check => check.suite).length, 3);
  assert.equal(checks.find(check => check.id === 'runtime-smoke').args.includes('smoke'), true);
  const literature = checks.find(check => check.id === 'literature-evidence-integration');
  assert.deepEqual(literature.args, ['--test', '--test-concurrency=1',
    'tests/integration/literature-auto-ingestion.test.mjs', 'tests/integration/literature-writing-handoff.test.mjs']);
  const components = checks.find(check => check.id === 'component-tests').args;
  for (const scenario of ['research-paper-index-context', 'research-stage-handoff-dag', 'writing-context']) {
    assert.ok(components.includes(`tests/unit/${scenario}.test.mjs`), scenario);
  }
  for (const check of checks) {
    for (const forbidden of ['--provider-id', '--model-id', '--roc-root', '--dataset', '--fixture', 'release', 'holdout']) {
      assert.equal(check.args.includes(forbidden), false, forbidden);
    }
  }
  const workflow = readFileSync(join(ROOT, '.github/workflows/evaluation.yml'), 'utf8');
  assert.match(workflow, /pull_request:\s+branches:\s+- main/);
  assert.match(workflow, /push:\s+branches:\s+- main/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /permissions:\s+contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /pnpm install --frozen-lockfile/);
  assert.match(workflow, /if: always\(\)/);
  assert.doesNotMatch(workflow, /\$\{\{\s*runner\.temp/u, 'job-time env cannot reference the runner context');
  assert.match(workflow, /ROC_EVAL_CI_ROOT "\$RUNNER_TEMP" "\$GITHUB_RUN_ID" "\$GITHUB_RUN_ATTEMPT" >> "\$GITHUB_ENV"/u);
  assert.match(workflow, /path: \$\{\{ env\.ROC_EVAL_CI_ROOT \}\}\/artifacts\//);
  assert.match(workflow, /retention-days: 14/);
  assert.equal(workflow.includes('pull_request_target'), false);
  assert.equal(workflow.includes('secrets.'), false);
  assert.equal(workflow.includes('contents: write'), false);
  assert.equal(workflow.includes('pull_request.title'), false);
  assert.equal(workflow.includes('pull_request.body'), false);
  assert.equal(workflow.includes('/scratch/'), false);
  assert.equal([...workflow.matchAll(/uses:\s+\S+@(\S+)/g)].every(match => /^[a-f0-9]{40}$/.test(match[1])), true);
});

test('the engineering CLI exposes its fresh-output contract without invoking runtime checks', () => {
  const child = spawnSync(process.execPath, ['evaluation/lib/ci.mjs', '--help'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(child.error, undefined); assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /FRESH_DIRECTORY/);
  assert.match(child.stdout, /Engineering checks only/);
});

test('workflows running pinned-history consumers keep read-only full checkouts and fail early on missing inputs', () => {
  const preflight = '.github/scripts/check-frozen-research-history.sh';
  for (const name of ['evaluation', 'verify-mac', 'database-compatibility']) {
    const workflow = readFileSync(join(ROOT, '.github/workflows', `${name}.yml`), 'utf8');
    assert.match(workflow, /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\s+with:\s+(?:#[^\n]*\s+)?fetch-depth: 0\s+persist-credentials: false/u, name);
    assert.ok(workflow.includes(`run: bash ${preflight}`), name);
    assert.match(workflow, /permissions:\s+contents: read/u, name);
  }

  const hasPin = spawnSync('bash', [join(ROOT, preflight)], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(hasPin.status, 0, hasPin.stderr);
  assert.match(hasPin.stdout, /Frozen research test source verified: [0-9a-f]{40}/u);

  const missing = directory(root, 'missing-frozen-history');
  assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: missing }).status, 0);
  const sourcePath = 'evaluation/lib/tool-exposure/frozen-v1-source.mjs';
  mkdirSync(join(missing, 'evaluation/lib/tool-exposure'), {recursive: true});
  copyFileSync(join(ROOT, sourcePath), join(missing, sourcePath));
  const absent = spawnSync('bash', [join(ROOT, preflight)], { cwd: missing, encoding: 'utf8' });
  assert.equal(absent.status, 1, absent.stderr);
  assert.equal(absent.stdout, '');
  assert.match(absent.stderr, /Missing frozen research test source at [0-9a-f]{40}/u);
  assert.match(absent.stderr, /git fetch --no-write-fetch-head --no-tags --depth=1 origin [0-9a-f]{40}/u);
});
