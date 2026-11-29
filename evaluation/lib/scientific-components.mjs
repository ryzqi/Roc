import { cpSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { directory, EVAL_ROOT, EvaluationError, fileInventory, hash, readJson, ROOT, sha256, writeJson } from './common.mjs';

const freeze = value => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const scope = (measurement, limitations) => ({
  kind: 'scientific-component-only', measurement, limitations,
  scientificBaselineReady: false, releaseEligible: false
});

/** Component execution is separate from scientific quality qualification.
 * The catalog describes the existing adapters, not a new RAG/Wiki runtime. */
export const scientificComponentCatalog = freeze([
  { id: 'parser', requiredInputs: [], optionalInputs: ['limit', 'outputRoot'],
    adapter: 'scripts/benchmark-scientific-public-parser.mjs', reportFile: 'run.json',
    reportKind: 'scientific-public-raster-parser-component-run', statuses: ['processed-unscored'],
    componentScope: scope('locked-public-raster-parser-execution', [
      'Real production parser over locked public raster pages; complete PDF parsing and gold quality remain unmeasured.',
      'A limit is a partial cohort, never a qualified scientific baseline.'
    ]) },
  { id: 'public-pdf-pipeline', requiredInputs: [], optionalInputs: ['limit', 'scenario', 'timeoutMs', 'outputRoot'],
    adapter: 'evaluation/adapters/scientific-public-pipeline.mjs', reportFile: 'report.json',
    reportKind: 'scientific-public-pdf-pipeline-component-run',
    statuses: ['verified-engineering-observations', 'captured-with-pipeline-failures'],
    componentScope: scope('locked-original-pdf-import-parse-index-wiki-restart-and-recovery', [
      'Real production services over the predeclared locked PDF cohort, with controlled offline embeddings and source-copy cards.',
      'Fresh service-process restart and actual embedding rejection/retry are separate from successful state retention.',
      'Native-text parsing, source integrity and pipeline completion do not establish OCR, generated text or scientific quality.'
    ]) },
  { id: 'retrieval', requiredInputs: ['dataset'], optionalInputs: ['outputRoot'],
    adapter: 'scripts/benchmark-scientific-public-retrieval.mjs', reportFile: 'report.json',
    reportKind: 'scientific-public-qasper-scoped-bm25-component-baseline', statuses: ['measured'],
    componentScope: scope('published-qasper-paper-scoped-text-bm25', [
      'Published paragraph evidence and production BM25 only; PDF locators, cross-paper retrieval and generated answers remain unmeasured.'
    ]) },
  { id: 'sciegqa-retrieval', requiredInputs: ['pdfRoot', 'correspondenceRoot'], optionalInputs: ['outputRoot'],
    adapter: 'scripts/benchmark-scientific-sciegqa-retrieval.mjs', reportFile: 'report.json',
    reportKind: 'scientific-sciegqa-production-pdf-bm25-component-baseline', statuses: ['measured-region-observations'],
    componentScope: scope('published-sciegqa-pdf-region-block-bm25-observations', [
      'Mechanical region/block observations preserve all selected papers and questions, including failures.',
      'Candidate region recall does not establish complete evidence spans, original glyph accuracy or answer quality.'
    ]) },
  { id: 'wiki', requiredInputs: ['dataset'], optionalInputs: ['outputRoot'],
    adapter: 'scripts/benchmark-scientific-public-wiki.mjs', reportFile: 'wiki-baseline.json',
    reportKind: 'scientific-public-wiki-source-component-baseline', statuses: ['measured'],
    componentScope: scope('public-source-copy-citation-and-invalidation-contracts', [
      'Source-copy and invalidation contracts only; no model-generated Wiki, independent complete fact set or scientific support approval.'
    ]) },
  { id: 'context', requiredInputs: ['run'], optionalInputs: ['outputRoot'],
    adapter: 'evaluation/adapters/scientific-context-reads.mjs', reportFile: null,
    reportKind: 'scientific-saved-ranking-new-production-context-reads',
    statuses: ['verified-new-context-observations', 'captured-with-context-failures'],
    componentScope: scope('new-production-context-reads-from-copied-saved-ranking', [
      'New production repository reads selected by fixed policy over a byte-preserving copy of a saved native SciEGQA run.',
      'These are separately read context items; historical Agent context, prompt assembly, synthesis and scientific span quality remain unmeasured.'
    ]) }
]);

const catalog = new Map(scientificComponentCatalog.map(entry => [entry.id, entry]));
const defaultOutputRoot = join(EVAL_ROOT, 'local/scientific-component-runs');
// These fixed input locations belong to the existing adapters. Keep guards
// available without eagerly importing their parser, SQLite or PDF dependencies.
const publicSourceRoot = join(EVAL_ROOT, 'local/sources/scientific-public');
const sciegqaCorpusRoot = join(EVAL_ROOT, 'local/corpora/sciegqa-bench-v1');
const parserModelRoot = join(ROOT, '.runtime/research-models');

const invalid = (code, failureClass = 'data') => {
  throw new EvaluationError(failureClass, `scientific_component_${code}`);
};
const contains = (parent, child) => {
  const path = relative(parent, child);
  return !path || path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};
function pathString(value, name) {
  if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value)) invalid(`input_invalid:${name}`);
  return resolve(value);
}
function inputDirectory(value, name) {
  const path = pathString(value, name), stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) invalid(`input_directory_invalid:${name}`);
  // Resolve macOS volume/path aliases before comparing physical input roots.
  return realpathSync(path);
}
function noOutputLinks(path) {
  const ancestors = [];
  for (let current = path;; current = dirname(current)) {
    ancestors.push(current);
    if (dirname(current) === current) break;
  }
  for (const current of ancestors.reverse()) {
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) invalid('output_link');
    if (stat && !stat.isDirectory()) invalid('output_not_directory');
  }
}
function physicalOutputPath(path) {
  noOutputLinks(path);
  return physicalPath(path);
}
function physicalPath(path) {
  let existing = path;
  while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
  return resolve(realpathSync(existing), relative(existing, path));
}
function regularArtifact(root, name) {
  const path = resolve(root, name);
  if (path === root || !contains(root, path)) invalid('native_artifact_path_invalid');
  for (let current = path; current !== root; current = dirname(current)) {
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) invalid(`native_artifact_missing_or_link:${name}`);
  }
  if (!lstatSync(path).isFile()) invalid(`native_artifact_not_regular:${name}`);
  return path;
}
function inventory(root) {
  const directories = ['.'];
  const visit = path => {
    for (const name of readdirSync(path).sort()) {
      const child = join(path, name), stat = lstatSync(child);
      if (stat.isSymbolicLink() || !stat.isFile() && !stat.isDirectory()) invalid('input_link_or_special_file');
      if (stat.isDirectory()) { directories.push(relative(root, child)); visit(child); }
    }
  };
  visit(root);
  const files = fileInventory(root);
  return { directories, files, inventoryHash: hash({ directories, files }) };
}
function snapshotInput(role, root) {
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(root) !== root) invalid(`input_changed:${role}`);
  return { role, root, rootIdentity: { device: stat.dev, inode: stat.ino }, ...inventory(root) };
}
function preservation(snapshots) {
  const inputs = snapshots.map(before => {
    try {
      const after = snapshotInput(before.role, before.root);
      return { role: before.role, root: before.root, beforeInventoryHash: before.inventoryHash,
        afterInventoryHash: after.inventoryHash, rootIdentityUnchanged: hash(before.rootIdentity) === hash(after.rootIdentity),
        unchanged: before.inventoryHash === after.inventoryHash && hash(before.rootIdentity) === hash(after.rootIdentity) };
    } catch (error) {
      return { role: before.role, root: before.root, beforeInventoryHash: before.inventoryHash,
        afterInventoryHash: null, rootIdentityUnchanged: false, unchanged: false, error: error.message };
    }
  });
  return { status: inputs.every(input => input.unchanged) ? 'verified-unchanged' : 'changed', inputs };
}
function requirePreserved(snapshots) {
  const result = preservation(snapshots);
  if (result.status !== 'verified-unchanged') invalid(`input_changed:${result.inputs.filter(input => !input.unchanged).map(input => input.role).join(',')}`);
  return result;
}
function configuration(component, options) {
  const definition = catalog.get(component);
  if (!definition) invalid('unknown', 'configuration');
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) invalid('options_invalid', 'configuration');
  const allowed = [...definition.requiredInputs, ...definition.optionalInputs];
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== 'string' || !allowed.includes(key)
      || !Object.hasOwn(Object.getOwnPropertyDescriptor(options, key), 'value')) invalid('options_invalid', 'configuration');
  }
  const inputs = Object.fromEntries(definition.requiredInputs.map(key => [key, inputDirectory(options[key], key)]));
  if (component === 'parser') {
    const limit = options.limit ?? null;
    if (limit !== null && (!Number.isSafeInteger(limit) || limit <= 0)) invalid('limit_invalid', 'configuration');
    inputs.limit = limit;
  }
  if (component === 'public-pdf-pipeline') {
    const limit = options.limit ?? 1, scenario = options.scenario ?? 'both', timeoutMs = options.timeoutMs ?? 600000;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 45) invalid('limit_invalid', 'configuration');
    if (!['success', 'embedding-failure-recovery', 'both'].includes(scenario)) invalid('scenario_invalid', 'configuration');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000) invalid('timeout_invalid', 'configuration');
    Object.assign(inputs, { limit, scenario, timeoutMs, sourceRoot: inputDirectory(publicSourceRoot, 'locked-public-sources') });
  }
  let savedInputsHash = null;
  if (component === 'context') {
    const bytes = readFileSync(regularArtifact(inputs.run, 'inputs.json')), saved = JSON.parse(bytes);
    inputs.pdfRoot = inputDirectory(saved.pdfRoot, 'saved-pdfRoot');
    inputs.correspondenceRoot = inputDirectory(saved.correspondenceRoot, 'saved-correspondenceRoot');
    savedInputsHash = sha256(bytes);
  }
  const outputRoot = physicalOutputPath(pathString(options.outputRoot === undefined ? defaultOutputRoot : options.outputRoot, 'outputRoot'));
  const sourceRoots = Object.entries(inputs).filter(([key]) => !['limit', 'scenario', 'timeoutMs'].includes(key));
  const protectedRoots = component === 'parser' ? [publicSourceRoot, parserModelRoot]
    : component === 'public-pdf-pipeline' ? [publicSourceRoot, ...['src', 'scripts', 'resources', '.git', 'release',
      '.runtime', 'evaluation/corpora', 'evaluation/datasets'].map(path => join(ROOT, path))]
    : ['context', 'sciegqa-retrieval'].includes(component) ? [sciegqaCorpusRoot] : [publicSourceRoot];
  for (const root of [...sourceRoots.map(([, path]) => path), ...protectedRoots]) {
    const path = physicalPath(root);
    if (contains(path, outputRoot) || contains(outputRoot, path)) invalid('output_overlaps_input', 'configuration');
  }
  const snapshots = sourceRoots.map(([role, root]) => snapshotInput(role, root));
  if (savedInputsHash && snapshots.find(input => input.role === 'run').files
    .find(file => file.path === 'inputs.json')?.sha256 !== savedInputsHash) invalid('saved_inputs_changed');
  return { definition, inputs, outputRoot, snapshots };
}
function copySavedRun(root, source) {
  const copy = join(root, 'source-run');
  // No source database is opened by SQLite: even readonly WAL side effects
  // are confined to this disposable execution copy. Saved metadata is not edited.
  cpSync(source.root, copy, { recursive: true, force: false, errorOnExist: true, dereference: false });
  const copied = inventory(copy);
  if (copied.inventoryHash !== source.inventoryHash) invalid('context_copy_changed');
  return { root: copy, initialInventoryHash: copied.inventoryHash, method: 'byte-preserving-saved-native-run-copy' };
}

async function dispatch(component, inputs, root, copy) {
  if (component === 'parser') {
    const { benchmarkScientificPublicParser } = await import('../../scripts/benchmark-scientific-public-parser.mjs');
    return benchmarkScientificPublicParser(root, { limit: inputs.limit });
  }
  if (component === 'public-pdf-pipeline') {
    const { runPublicScientificPipeline } = await import('../adapters/scientific-public-pipeline.mjs');
    const { report } = await runPublicScientificPipeline({ ...inputs, outputRoot: root });
    return report;
  }
  if (component === 'retrieval') {
    const { benchmarkPublicScientificRetrieval } = await import('../../scripts/benchmark-scientific-public-retrieval.mjs');
    return benchmarkPublicScientificRetrieval(inputs.dataset, root);
  }
  if (component === 'sciegqa-retrieval') {
    const { benchmarkSciegqaRetrieval } = await import('../../scripts/benchmark-scientific-sciegqa-retrieval.mjs');
    return benchmarkSciegqaRetrieval(inputs.pdfRoot, inputs.correspondenceRoot, root);
  }
  if (component === 'wiki') {
    const { benchmarkScientificPublicWiki } = await import('../../scripts/benchmark-scientific-public-wiki.mjs');
    return benchmarkScientificPublicWiki(inputs.dataset, root);
  }
  const { captureScientificContextReads } = await import('../adapters/scientific-context-reads.mjs');
  return captureScientificContextReads(copy.root);
}
function verifyNativeReport(definition, report, root, copy) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || report.schemaVersion !== 1
    || report.kind !== definition.reportKind) invalid('native_report_contract_unsupported');
  if (!definition.statuses.includes(report.status)) invalid(`native_status_unsupported:${String(report.status)}`);
  if (report.scientificBaselineReady !== false || report.releaseEligible === true) invalid('native_qualification_unsupported');
  if (typeof report.root !== 'string') invalid('native_root_missing');
  const nativeRoot = resolve(report.root);
  if (nativeRoot === root || !contains(root, nativeRoot)) invalid('native_root_outside_record');
  noOutputLinks(nativeRoot);
  if (!lstatSync(nativeRoot, { throwIfNoEntry: false })?.isDirectory()) invalid('native_root_missing');
  if (definition.id === 'context') {
    if (nativeRoot !== copy.root || report.databaseUnchanged !== true) invalid('context_copy_contract_invalid');
  } else if (hash(readJson(regularArtifact(nativeRoot, definition.reportFile))) !== hash(report)) {
    invalid('native_report_changed');
  }
}
function completedFailures(component, report) {
  // These are explicitly captured execution failures, not thresholds invented
  // from a Recall score or an unqualified scientific quality metric.
  if (component === 'parser' && Number.isSafeInteger(report.failedPages) && report.failedPages > 0) return ['parser-pages-failed'];
  if (component === 'public-pdf-pipeline' && report.status === 'captured-with-pipeline-failures') return ['pdf-pipeline-failed'];
  if (component === 'context' && (report.status === 'captured-with-context-failures'
    || Number.isSafeInteger(report.counts?.failedReads) && report.counts.failedReads > 0)) return ['context-reads-failed'];
  if (component === 'sciegqa-retrieval') return [
    ...(Number.isSafeInteger(report.failedPapers) && report.failedPapers > 0 ? ['saved-pdf-parses-failed'] : []),
    ...(Number.isSafeInteger(report.metrics?.failedSearches) && report.metrics.failedSearches > 0 ? ['retrieval-searches-failed'] : [])
  ];
  return [];
}

/** Strict, lazy execution of existing scientific components. outputRoot is a
 * parent; every invocation gets a fresh record. No provider/Agent quality run
 * or scientific release qualification is implied by component completion. */
export async function executeScientificComponent(component, options = {}) {
  const { definition, inputs, outputRoot, snapshots } = configuration(component, options);
  // All input, option, path and overlap checks precede any output creation.
  const root = directory(outputRoot, `scientific-${component}`);
  const startedAt = new Date().toISOString();
  writeJson(join(root, 'invocation.json'), { schemaVersion: 1, component, inputs, outputRoot, startedAt,
    adapter: definition.adapter, componentScope: definition.componentScope });
  writeJson(join(root, 'source-inputs.json'), { schemaVersion: 1, kind: 'scientific-component-input-inventory', inputs: snapshots });
  const result = { schemaVersion: 1, kind: 'scientific-component-execution', component, root, startedAt,
    status: 'incomplete', exitCode: 2, adapter: definition.adapter, componentScope: definition.componentScope,
    quality: { status: 'blocked', reasons: ['Component observations do not establish independently reviewed complete scientific quality.'] },
    scientificBaselineReady: false, releaseEligible: false, nativeReport: null, componentFailures: [], failure: null };
  let copy;
  try {
    if (component === 'context') {
      const source = snapshots.find(input => input.role === 'run');
      result.sourceRun = { root: source.root, identity: 'saved-native-run-inventory', inventoryHash: source.inventoryHash,
        inventoryPath: join(root, 'source-inputs.json'), files: source.files.length };
      copy = copySavedRun(root, source);
      result.workingCopy = copy;
      requirePreserved(snapshots);
    }
    const report = await dispatch(component, inputs, root, copy);
    // Preserve the native report before any wrapper qualification/integrity
    // check. Its root, failures, metrics, nulls and limitations stay unchanged.
    const reportPath = join(root, 'native-report.json');
    writeJson(reportPath, report ?? null);
    result.nativeReport = { path: reportPath, sha256: sha256(readFileSync(reportPath)), reportHash: hash(report ?? null),
      kind: report?.kind ?? null, status: report?.status ?? null, root: report?.root ?? null };
    result.inputPreservation = requirePreserved(snapshots);
    verifyNativeReport(definition, report, root, copy);
    result.componentFailures = completedFailures(component, report);
    result.status = 'complete';
    result.exitCode = result.componentFailures.length ? 3 : 0;
  } catch (error) {
    // Missing dependencies, bad/corrupt inputs, process setup and generic native
    // exceptions are incomplete evidence, not independently scored failures.
    result.failure = { code: String(error?.code ?? error?.message ?? error),
      message: error instanceof Error ? error.message : String(error), failureClass: error?.failureClass ?? 'infrastructure' };
    result.inputPreservation = preservation(snapshots);
    writeJson(join(root, 'component-failure.json'), { status: 'incomplete', root,
      nativeReport: result.nativeReport, failure: result.failure, inputPreservation: result.inputPreservation });
  }
  result.completedAt = new Date().toISOString();
  try { result.artifacts = fileInventory(root); }
  catch (error) {
    result.status = 'incomplete'; result.exitCode = 2; result.artifacts = null;
    result.artifactFailure = { code: error.message };
  }
  writeJson(join(root, 'component-summary.json'), result);
  return result;
}
