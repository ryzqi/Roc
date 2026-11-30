import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, ROOT } from './common.mjs';
import { assertDevelopmentStoragePath, loadDevelopmentPlan } from './development-plan.mjs';
import { runDevelopment, validateDevelopment } from './development.mjs';

export const developmentSchedules = Object.freeze({ daily: '17 18 * * 1-6', weekly: '17 18 * * 0' });
export function selectDevelopmentWorkflowPlan(options) {
  if (options.enabled !== 'true') fail('policy', 'development_workflow_disabled');
  if (options.ref !== 'refs/heads/main') fail('policy', 'development_workflow_main_required');
  const cadence = options.eventName === 'workflow_dispatch' ? options.manualPlan
    : options.eventName === 'schedule' ? Object.keys(developmentSchedules).find(key => developmentSchedules[key] === options.schedule) : null;
  if (!['daily', 'weekly'].includes(cadence)) fail('policy', 'development_workflow_trigger_invalid');
  const planPath = options[`${cadence}PlanPath`], planSha256 = options[`${cadence}PlanSha256`];
  if (typeof planPath !== 'string' || !isAbsolute(planPath) || /[\p{Cc}\p{Cf}]/u.test(planPath)
    || !/^[a-f0-9]{64}$/u.test(planSha256 ?? '')) fail('policy', 'development_workflow_approved_plan_required');
  return { cadence, planPath, planSha256 };
}
function externalPath(path, checkout, source) {
  const target = assertDevelopmentStoragePath(path, source);
  const inside = (parent, child) => {
    const value = relative(parent, child);
    return !value || value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value);
  };
  if (inside(checkout, target) || inside(target, checkout)) fail('policy', 'development_workflow_external_assets_required');
  return target;
}
export async function runDevelopmentWorkflow(options, { validate = validateDevelopment, execute = runDevelopment } = {}) {
  const selected = selectDevelopmentWorkflowPlan(options);
  const { plan } = loadDevelopmentPlan(selected.planPath, { expectedSha256: selected.planSha256, requireSha256: true });
  const checkout = realpathSync(options.checkoutRoot ?? ROOT);
  for (const path of [selected.planPath, plan.spec.dataset, plan.spec.rocRoot, options.outputRoot]) {
    externalPath(path, checkout, plan.manifest.source);
  }
  if (selected.cadence === 'weekly' ? plan.spec.profile !== 'full' : !['smoke', 'fast'].includes(plan.spec.profile)) {
    fail('policy', 'development_workflow_profile_changed');
  }
  const pinned = { planPath: selected.planPath, planSha256: selected.planSha256 };
  await validate(pinned);
  return execute({ ...pinned, outputRoot: options.outputRoot, summaryFile: options.summaryFile });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  runDevelopmentWorkflow({
    enabled: env.ROC_EVALUATION_DEVELOPMENT_ENABLED, ref: env.GITHUB_REF, eventName: env.GITHUB_EVENT_NAME,
    schedule: env.ROC_EVAL_SCHEDULE, manualPlan: env.ROC_EVAL_MANUAL_PLAN,
    dailyPlanPath: env.ROC_EVAL_DAILY_PLAN_PATH, dailyPlanSha256: env.ROC_EVAL_DAILY_PLAN_SHA256,
    weeklyPlanPath: env.ROC_EVAL_WEEKLY_PLAN_PATH, weeklyPlanSha256: env.ROC_EVAL_WEEKLY_PLAN_SHA256,
    checkoutRoot: env.GITHUB_WORKSPACE, outputRoot: env.ROC_EVAL_DEVELOPMENT_ROOT, summaryFile: env.GITHUB_STEP_SUMMARY
  }).then(result => {
    console.log(JSON.stringify(result, null, 2)); process.exitCode = result.exitCode;
  }).catch(error => {
    console.error(JSON.stringify({ status: 'incomplete', error: error.message })); process.exitCode = 2;
  });
}
