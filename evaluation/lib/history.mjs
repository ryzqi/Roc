import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { directory, EVAL_ROOT, fail, hash, sha256, writeJson } from './common.mjs';
import { compareRuns, inspectRun } from './report.mjs';
import { experimentComparisonFields, readComparisonProtocol } from './comparison.mjs';
import { inspectExperiment } from './experiment.mjs';
import { summaryCell } from './ci.mjs';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const text = z.string().trim().min(1).max(8000);
const runReference = z.strictObject({ path: text, sealHash: digest });
const protocolReference = z.strictObject({ path: text, protocolHash: digest });
export const historySpecSchema = z.strictObject({
  schemaVersion: z.literal(1), kind: z.literal('evaluation-history'),
  title: z.string().trim().min(1).max(200),
  baseline: runReference,
  entries: z.array(z.strictObject({
    id: z.string().trim().min(1).max(200), candidate: runReference,
    protocol: protocolReference.optional()
  })).min(1).max(100)
}).refine(spec => new Set(spec.entries.map(entry => entry.id)).size === spec.entries.length,
{ message: 'history_entry_ids_must_be_unique' });

function regularDirectory(path) {
  const requested = resolve(path), stat = lstatSync(requested);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('state', 'history_input_directory_invalid');
  return realpathSync(requested);
}
function pinnedRun(reference, base) {
  const path = regularDirectory(resolve(base, reference.path)), run = inspectRun(path);
  if (run.sealHash !== reference.sealHash) fail('state', 'history_run_seal_changed');
  return run;
}
function readSpec(path) {
  const requested = resolve(path), stat = lstatSync(requested);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('data', 'history_spec_not_regular');
  const bytes = readFileSync(requested);
  const parsed = historySpecSchema.safeParse(JSON.parse(bytes));
  if (!parsed.success) fail('data', 'history_spec_invalid');
  return { path: realpathSync(requested), sha256: sha256(bytes), spec: parsed.data };
}
function contractHash(manifest) {
  return hash(Object.fromEntries(experimentComparisonFields(manifest).map(key => [key, manifest[key] ?? null])));
}
function runIdentity(run) {
  return { path: run.path, sealHash: run.sealHash, runId: run.manifest.runId ?? null,
    source: run.manifest.source ?? null, suite: run.manifest.suite, evidence: run.manifest.evidence,
    profile: run.manifest.profile ?? null, split: run.manifest.split ?? null,
    datasetIdentity: run.manifest.datasetIdentity ?? null, contractHash: contractHash(run.manifest),
    status: run.summary.status, metrics: run.summary.metrics, qualityConclusion: run.summary.qualityConclusion };
}
function failureDifference(before, after) {
  const names = new Set([...Object.keys(before.byType ?? {}), ...Object.keys(after.byType ?? {})]);
  return { baseline: before, candidate: after,
    delta: { failedTrials: after.failedTrials - before.failedTrials,
      classifiedTrials: after.classifiedTrials - before.classifiedTrials,
      needsReviewTrials: after.needsReviewTrials - before.needsReviewTrials,
      byType: Object.fromEntries([...names].map(name => [name, (after.byType[name] ?? 0) - (before.byType[name] ?? 0)])) } };
}
function entryAssessment(comparison) {
  if (comparison.acceptance) return comparison.acceptance.status;
  if (['non-inferior', 'superior'].includes(comparison.conclusion)) return 'comparison-only';
  return ['regression', 'inconclusive'].includes(comparison.conclusion) ? 'rejected' : 'blocked';
}
function validateUnchanged(spec, runs, protocols) {
  if (sha256(readFileSync(spec.path)) !== spec.sha256) fail('state', 'history_spec_changed');
  for (const run of runs) {
    if (inspectRun(run.path).sealHash !== run.sealHash) fail('state', 'history_run_changed_during_analysis');
  }
  for (const reference of protocols) readComparisonProtocol(reference);
}

/** Read-only history of comparisons against one explicitly pinned baseline.
 * No directory discovery, cross-contract averaging, rescoring or adoption. */
export async function analyzeEvaluationHistory(specPath) {
  const context = readSpec(specPath), base = dirname(context.path);
  const baseline = pinnedRun(context.spec.baseline, base), runs = [baseline], protocols = [];
  const { analyzeRunFailures } = await import('./failure-taxonomy.mjs');
  const baselineFailures = analyzeRunFailures(baseline.path).counts;
  const entries = [];
  for (const entry of context.spec.entries) {
    const row = { id: entry.id, candidate: { ...entry.candidate, path: resolve(base, entry.candidate.path) },
      protocol: entry.protocol ? { ...entry.protocol, path: resolve(base, entry.protocol.path) } : null,
      status: 'incomplete', assessment: 'blocked', releaseEligible: false };
    try {
      const candidate = pinnedRun(entry.candidate, base);
      runs.push(candidate);
      row.candidate = runIdentity(candidate);
      if (row.protocol) {
        row.protocol.path = regularDirectory(row.protocol.path);
        readComparisonProtocol(row.protocol);
        protocols.push(row.protocol);
      }
      row.comparison = compareRuns(baseline, candidate, row.protocol ? { protocol: row.protocol } : {});
      row.failureCounts = failureDifference(baselineFailures, analyzeRunFailures(candidate.path).counts);
      if (row.protocol) {
        // The existing inspector independently binds recorded assessments and
        // decisions to protocol and run seals. Its review remains local only.
        const experiment = inspectExperiment(row.protocol.path);
        row.experiment = { state: experiment.state, kind: experiment.kind,
          protocolHash: experiment.protocolHash, decision: experiment.decision ?? null };
      }
      row.status = 'complete'; row.assessment = entryAssessment(row.comparison);
    } catch (error) {
      row.error = error.message; row.failureClass = error.failureClass ?? 'infrastructure';
    }
    entries.push(row);
  }
  validateUnchanged(context, runs, protocols);
  const report = { schemaVersion: 1, kind: 'evaluation-history', title: context.spec.title,
    status: entries.every(entry => entry.status === 'complete') ? 'complete' : 'incomplete',
    assessment: entries.some(entry => entry.status !== 'complete' || entry.assessment === 'blocked') ? 'blocked'
      : entries.some(entry => entry.assessment === 'rejected') ? 'rejected' : 'comparisons-complete',
    spec: { path: context.path, sha256: context.sha256 },
    baseline: { ...runIdentity(baseline), failureCounts: baselineFailures }, entries,
    method: 'existing compareRuns; paired source-cluster statistics and original frozen gates',
    scope: 'explicit comparisons to one pinned baseline; entries retain their own contracts and qualification',
    qualityConclusion: 'per-entry-comparison-only', releaseEligible: false,
    limits: [
      'History order is the explicit spec order. No latest-run selection or winner is inferred.',
      'Scores are never averaged across entries, contracts, datasets, models or splits.',
      'Failure counts describe classified host observations; unclassified failures remain needs_review.',
      'Fixture evidence, incomplete samples, unknown costs and blocked protocols retain their original limits.',
      'A local experiment decision is not deployment, independent Holdout or release approval.'
    ] };
  return { ...report, historyHash: hash(report) };
}

const display = value => value === null || value === undefined ? 'unknown' : typeof value === 'object' ? JSON.stringify(value) : value;
function table(columns, rows) {
  return `| ${columns.join(' | ')} |\n| ${columns.map(() => '---').join(' | ')} |\n${rows.map(row =>
    `| ${row.map(value => summaryCell(display(value))).join(' | ')} |`).join('\n')}\n`;
}
export function renderHistorySummary(report) {
  const entries = report.entries.slice(0, 20);
  const rows = entries.flatMap(entry => {
    const metrics = Object.entries(entry.comparison?.metrics ?? {}).slice(0, 12);
    return metrics.length ? metrics.map(([name, metric]) => [entry.id, entry.assessment, name,
      metric.baseline, metric.candidate, metric.delta, metric.confidence95,
      metric.sampleSize?.clusters, metric.sampleSize?.repeats, metric.decision])
      : [[entry.id, entry.assessment, entry.comparison?.conclusion ?? entry.status, null, null, null, null, null, null,
        entry.comparison?.reason ?? entry.error ?? entry.comparison?.mismatches]];
  });
  const safety = entries.map(entry => [entry.id, entry.comparison?.safety?.passed,
    entry.failureCounts?.baseline.failedTrials, entry.failureCounts?.candidate.failedTrials,
    entry.failureCounts?.candidate.needsReviewTrials,
    entry.comparison?.resources?.baseline.costUsd?.total, entry.comparison?.resources?.candidate.costUsd?.total,
    entry.comparison?.resources?.candidate.costUsd?.unknown,
    entry.comparison?.resources?.candidate.latencyMs?.p95]);
  return `# Roc evaluation history\n\n${summaryCell(report.title)}. Status: ${summaryCell(report.status)}; assessment: ${summaryCell(report.assessment)}.\n\nFixed baseline seal: ${summaryCell(report.baseline.sealHash)}. Baseline commit: ${summaryCell(report.baseline.source?.commit)}.\n\n${table(['Entry', 'Assessment', 'Metric / state', 'Baseline', 'Candidate', 'Delta', '95% CI', 'Clusters', 'Repeats', 'Decision / reason'], rows)}\n${table(['Entry', 'Safety passed', 'Baseline failures', 'Candidate failures', 'Needs review', 'Baseline USD', 'Candidate USD', 'Unknown cost trials', 'Candidate P95 ms'], safety)}\nThe JSON retains every entry, adjusted intervals, original acceptance/resource gates, protocol reviews, failure counts and input seals. This summary displays at most 20 entries and 12 metrics per entry. No cross-contract trend, adoption or release approval is inferred.\n`;
}
function within(parent, path) {
  const rel = relative(parent, path);
  return rel === '' || rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
function canonicalOutputParent(path) {
  let existing = resolve(path);
  while (!existsSync(existing)) existing = dirname(existing);
  if (!lstatSync(existing).isDirectory() || lstatSync(existing).isSymbolicLink()) fail('policy', 'history_output_parent_invalid');
  return resolve(realpathSync(existing), relative(existing, resolve(path)));
}
export async function writeEvaluationHistory(specPath, { outputRoot = join(EVAL_ROOT, 'local/history'), summaryFile } = {}) {
  const report = await analyzeEvaluationHistory(specPath), parent = canonicalOutputParent(outputRoot);
  const inputDirectories = [report.baseline.path, ...report.entries.map(entry => entry.candidate.path),
    ...report.entries.flatMap(entry => entry.protocol ? [entry.protocol.path] : [])];
  if (inputDirectories.some(path => within(path, parent))) fail('policy', 'history_output_overlaps_input');
  const root = directory(parent, 'history');
  writeJson(join(root, 'history.json'), report);
  const markdown = renderHistorySummary(report);
  writeFileSync(join(root, 'report.md'), markdown, { flag: 'wx', mode: 0o600 });
  if (summaryFile) {
    // GitHub creates this file; do not follow links or create arbitrary targets.
    const fd = openSync(summaryFile, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) fail('policy', 'history_summary_not_regular');
      writeFileSync(fd, markdown, 'utf8');
    } finally { closeSync(fd); }
  }
  return { directory: root, ...report, exitCode: report.status !== 'complete' || report.assessment === 'blocked' ? 2
    : report.assessment === 'rejected' ? 3 : 0 };
}
