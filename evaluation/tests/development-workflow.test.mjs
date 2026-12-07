import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ROOT } from '../lib/common.mjs';
import { createDevelopmentPlan, writeDevelopmentPlan } from '../lib/development-plan.mjs';
import { developmentSchedules, runDevelopmentWorkflow, selectDevelopmentWorkflowPlan } from '../lib/development-workflow.mjs';
import { developmentFixture } from './development-fixture.mjs';

const root = mkdtempSync(join(realpathSync(tmpdir()), 'roc-development-workflow-'));
after(() => rmSync(root, { recursive: true, force: true }));
const approved = {
  enabled: 'true', ref: 'refs/heads/main', eventName: 'workflow_dispatch', manualPlan: 'daily',
  dailyPlanPath: join(root, 'daily.json'), dailyPlanSha256: 'a'.repeat(64),
  weeklyPlanPath: join(root, 'weekly.json'), weeklyPlanSha256: 'b'.repeat(64)
};
test('trusted schedules and manual choices select only the exact externally approved plan', () => {
  for (const cadence of ['daily', 'weekly']) {
    const expected = { cadence, planPath: approved[`${cadence}PlanPath`], planSha256: approved[`${cadence}PlanSha256`] };
    assert.deepEqual(selectDevelopmentWorkflowPlan({ ...approved, manualPlan: cadence }), expected);
    assert.deepEqual(selectDevelopmentWorkflowPlan({ ...approved, eventName: 'schedule', schedule: developmentSchedules[cadence] }), expected);
  }
  assert.throws(() => selectDevelopmentWorkflowPlan({ ...approved, manualPlan: 'weekly', weeklyPlanPath: undefined }),
    /development_workflow_approved_plan_required/);
});
test('PRs, forks, alternate refs, disabled automation and unapproved inputs stop before any model work', () => {
  for (const change of [
    { enabled: 'false' }, { enabled: undefined }, { ref: 'refs/pull/1/merge' }, { ref: 'refs/heads/feature' },
    { eventName: 'pull_request' }, { eventName: 'pull_request_target' }, { manualPlan: 'release' },
    { eventName: 'schedule', schedule: '* * * * *' },
    { dailyPlanSha256: 'unapproved' }, { dailyPlanPath: 'relative.json' }, { dailyPlanPath: '/tmp/plan\nINJECTED=1' }
  ]) assert.throws(() => selectDevelopmentWorkflowPlan({ ...approved, ...change }), /development_workflow_/);
});
test('workflow validates then executes the same SHA pin and refuses weekly profile drift', async () => {
  const fixture = developmentFixture(root), plan = createDevelopmentPlan(fixture.spec, fixture.observed);
  const saved = writeDevelopmentPlan(plan, { outputRoot: join(root, 'plans') });
  const options = { ...approved, dailyPlanPath: saved.plan, dailyPlanSha256: saved.sha256,
    weeklyPlanPath: saved.plan, weeklyPlanSha256: saved.sha256, checkoutRoot: ROOT,
    outputRoot: join(root, 'fresh-run'), summaryFile: join(root, 'github-summary.md') };
  const calls = [], dependencies = {
    validate: async input => { calls.push({ action: 'validate', input }); },
    execute: async input => { calls.push({ action: 'run', input }); return { exitCode: 0, synthetic: true }; }
  };
  assert.deepEqual(await runDevelopmentWorkflow(options, dependencies), { exitCode: 0, synthetic: true });
  assert.deepEqual(calls, [
    { action: 'validate', input: { planPath: saved.plan, planSha256: saved.sha256 } },
    { action: 'run', input: { planPath: saved.plan, planSha256: saved.sha256, outputRoot: options.outputRoot, summaryFile: options.summaryFile } }
  ]);
  await assert.rejects(runDevelopmentWorkflow({ ...options, manualPlan: 'weekly' }, dependencies), /development_workflow_profile_changed/);
  await assert.rejects(runDevelopmentWorkflow({ ...options, outputRoot: join(ROOT, '.runtime/unapproved-workflow-output') }, dependencies),
    /development_workflow_external_assets_required/);
  assert.equal(calls.length, 2);
});
test('workflow keeps main-only opt-in protected runner execution separate from PR engineering and preserves complete inventories', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/evaluation-development.yml'), 'utf8');
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main' && vars\.ROC_EVALUATION_DEVELOPMENT_ENABLED == 'true'/);
  assert.match(workflow, /runs-on: \[self-hosted, macOS, ARM64, roc-evaluation-trusted\]/);
  assert.match(workflow, /environment: roc-evaluation-development/);
  assert.match(workflow, /permissions:\s+contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /node evaluation\/lib\/development-workflow\.mjs/);
  assert.doesNotMatch(workflow, /\$\{\{\s*runner\.temp/u, 'job-time env cannot reference the runner context');
  assert.match(workflow, /ROC_EVAL_DEVELOPMENT_ROOT "\$RUNNER_TEMP" "\$GITHUB_RUN_ID" "\$GITHUB_RUN_ATTEMPT" >> "\$GITHUB_ENV"/u);
  assert.match(workflow, /path: \$\{\{ env\.ROC_EVAL_DEVELOPMENT_ROOT \}\}\/artifacts\//);
  assert.match(workflow, /include-hidden-files: true/);
  for (const cadence of Object.values(developmentSchedules)) assert.equal(workflow.includes(`cron: '${cadence}'`), true);
  for (const forbidden of ['pull_request', 'contents: write', 'secrets.', '/scratch/', '--fixture', '--model-id']) {
    assert.equal(workflow.includes(forbidden), false, forbidden);
  }
  assert.equal([...workflow.matchAll(/uses:\s+\S+@(\S+)/g)].every(match => /^[a-f0-9]{40}$/u.test(match[1])), true);
  const engineering = readFileSync(join(ROOT, '.github/workflows/evaluation.yml'), 'utf8');
  assert.match(engineering, /include-hidden-files: true/);
});
