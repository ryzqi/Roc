import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test, { after } from 'node:test';
import { EVAL_ROOT, fileInventory, hash, readJson, ROOT, sha256 } from '../lib/common.mjs';

// Test-only module hooks intercept the existing adapter exports. No worker,
// compiler, sourceIdentity, parser model, database or provider is started.
const exportsByComponent = {
  parser: ['../../scripts/benchmark-scientific-public-parser.mjs', 'benchmarkScientificPublicParser'],
  'public-pdf-pipeline': ['../adapters/scientific-public-pipeline.mjs', 'runPublicScientificPipeline'],
  retrieval: ['../../scripts/benchmark-scientific-public-retrieval.mjs', 'benchmarkPublicScientificRetrieval'],
  'sciegqa-retrieval': ['../../scripts/benchmark-scientific-sciegqa-retrieval.mjs', 'benchmarkSciegqaRetrieval'],
  wiki: ['../../scripts/benchmark-scientific-public-wiki.mjs', 'benchmarkScientificPublicWiki'],
  context: ['../adapters/scientific-context-reads.mjs', 'captureScientificContextReads']
};
const dispatcherUrl = new URL('../lib/scientific-components.mjs', import.meta.url).href;
const adapterUrls = new Map(Object.entries(exportsByComponent)
  .map(([component, [path, name]]) => [new URL(path, dispatcherUrl).href, { component, name }]));
const importedAdapters = [];
const handlerSymbol = Symbol.for('roc.scientific-components.test-only-adapters');
let adapterHandler = () => { throw new Error('unexpected_test_adapter_execution'); };
globalThis[handlerSymbol] = (...args) => adapterHandler(...args);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    let url;
    try { url = new URL(specifier, context.parentURL).href; } catch { return nextResolve(specifier, context); }
    const adapter = adapterUrls.get(url);
    if (!adapter) return nextResolve(specifier, context);
    importedAdapters.push(adapter.component);
    return { url: `roc-scientific-component-test:${adapter.component}`, shortCircuit: true };
  },
  load(url, context, nextLoad) {
    const component = url.replace(/^roc-scientific-component-test:/u, '');
    if (component === url || !exportsByComponent[component]) return nextLoad(url, context);
    const [, name] = exportsByComponent[component];
    return { format: 'module', shortCircuit: true,
      source: `export const ${name} = (...args) => globalThis[Symbol.for('roc.scientific-components.test-only-adapters')]('${component}', args);` };
  }
});
const { executeScientificComponent, scientificComponentCatalog } = await import(dispatcherUrl);
after(() => { hooks.deregister(); delete globalThis[handlerSymbol]; });
const byId = new Map(scientificComponentCatalog.map(component => [component.id, component]));

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roc-scientific-components-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inputs = Object.fromEntries(['dataset', 'pdfRoot', 'correspondenceRoot', 'run']
    .map(role => [role, join(root, role)]));
  for (const path of Object.values(inputs)) {
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, 'source.txt'), `untouched ${path}`, { flag: 'wx' });
  }
  mkdirSync(join(inputs.run, 'code'));
  mkdirSync(join(inputs.run, 'empty-historical-directory'));
  writeFileSync(join(inputs.run, 'code/saved-runtime.mjs'), 'saved native execution bytes');
  writeFileSync(join(inputs.run, 'inputs.json'), JSON.stringify({
    pdfRoot: inputs.pdfRoot, correspondenceRoot: inputs.correspondenceRoot,
    sourceIdentities: [{ id: 'saved-paper', sourceHash: sha256('original PDF') }]
  }, null, 4) + '\n');
  writeFileSync(join(inputs.run, 'research.sqlite'), 'saved database bytes');
  writeFileSync(join(inputs.run, 'report.json'), '{"historical":"native report, not a unified seal"}\n');
  return { root, ...inputs, outputRoot: join(root, 'output') };
}
function options(component, f, extras = {}) {
  return { ...Object.fromEntries(byId.get(component).requiredInputs.map(key => [key, f[key]])),
    outputRoot: f.outputRoot, ...extras };
}
function usePublicSourceFixture(t, sourceRoot) {
  const fixed = join(EVAL_ROOT, 'local/sources/scientific-public');
  const originalLstat = fs.lstatSync, originalRealpath = fs.realpathSync;
  // The production path remains fixed. Map only that path to the test's
  // disposable source directory, without creating or reading local datasets.
  fs.lstatSync = (path, ...args) => originalLstat(path === fixed ? sourceRoot : path, ...args);
  fs.realpathSync = (path, ...args) => originalRealpath(path === fixed ? sourceRoot : path, ...args);
  syncBuiltinESMExports();
  t.after(() => {
    fs.lstatSync = originalLstat; fs.realpathSync = originalRealpath;
    syncBuiltinESMExports();
  });
}
function nativeReport(component, root, changes = {}) {
  const definition = byId.get(component);
  const report = { schemaVersion: 1, kind: definition.reportKind, status: definition.statuses[0], root,
    scientificBaselineReady: false, sourceLockHash: sha256('original source lock'),
    codeHashes: { 'native-adapter.mjs': sha256('original native code') },
    metrics: { nativeObservation: 0.125, unavailableMetric: null },
    limitations: ['original native limitation'], evidence: { bytesPreserved: true },
    rows: [{ status: 'observed', failure: null }] };
  if (component === 'parser') Object.assign(report, { pages: 2, failedPages: 0, cohortComplete: false });
  if (component === 'sciegqa-retrieval') Object.assign(report, { failedPapers: 0, qualityMetrics: null,
    metrics: { failedSearches: 0, candidateRegionBlockRecallAt10: 0.125 } });
  if (component === 'context') Object.assign(report, { databaseUnchanged: true,
    counts: { queries: 1, reads: 1, failedReads: 0 },
    limitations: ['New production repository reads; no historical or agent-assembled context.'] });
  return { ...report, ...changes };
}
function nativeOutput(component, args, changes = {}, { persist = true } = {}) {
  const parent = component === 'public-pdf-pipeline' ? args[0].outputRoot
    : component === 'parser' || component === 'context' ? args[0]
    : component === 'sciegqa-retrieval' ? args[2] : args[1];
  const root = component === 'context' ? parent : join(parent, `native-${component}`);
  if (component !== 'context') mkdirSync(root, { mode: 0o700 });
  const report = nativeReport(component, root, changes), reportFile = byId.get(component).reportFile;
  const evidencePath = join(root, 'original-receipt.bin');
  writeFileSync(evidencePath, Buffer.from([0, 255, 10, 73]), { flag: 'wx' });
  let reportBytes = null;
  if (reportFile && persist) {
    reportBytes = Buffer.from(JSON.stringify(report, null, 4) + '\n');
    writeFileSync(join(root, reportFile), reportBytes, { flag: 'wx' });
  }
  return { report, root, evidencePath, reportBytes };
}
function assertRestricted(result) {
  assert.equal(result.scientificBaselineReady, false);
  assert.equal(result.releaseEligible, false);
  assert.equal(result.componentScope.scientificBaselineReady, false);
  assert.equal(result.componentScope.releaseEligible, false);
  assert.equal(result.quality.status, 'blocked');
}
function assertArtifacts(result) {
  assert.ok(result.artifacts.length);
  for (const artifact of result.artifacts) {
    const bytes = readFileSync(join(result.root, artifact.path));
    assert.equal(bytes.length, artifact.bytes);
    assert.equal(sha256(bytes), artifact.sha256);
  }
  assert.deepEqual(readJson(join(result.root, 'component-summary.json')), result);
}

test('catalog and import stay component-only and lazy', () => {
  assert.deepEqual(scientificComponentCatalog.map(component => component.id),
    ['parser', 'public-pdf-pipeline', 'retrieval', 'sciegqa-retrieval', 'wiki', 'context']);
  assert.deepEqual(importedAdapters, []);
  assert.ok(Object.isFrozen(scientificComponentCatalog));
  for (const component of scientificComponentCatalog) {
    assert.ok(Object.isFrozen(component));
    assert.ok(Object.isFrozen(component.requiredInputs));
    assert.ok(Object.isFrozen(component.componentScope.limitations));
    assert.equal(component.componentScope.scientificBaselineReady, false);
    assert.equal(component.componentScope.releaseEligible, false);
  }
});

test('strict component inputs/options reject before creating output or importing an adapter', async t => {
  const f = fixture(t), before = importedAdapters.length;
  for (const component of byId.keys()) {
    await assert.rejects(executeScientificComponent(component, options(component, f, { provider: 'unexpected' })), /options_invalid/);
    for (const key of byId.get(component).requiredInputs) {
      const missing = options(component, f); delete missing[key];
      await assert.rejects(executeScientificComponent(component, missing), /input_invalid/);
      await assert.rejects(executeScientificComponent(component, options(component, f, { [key]: '' })), /input_invalid/);
    }
    if (!['parser', 'public-pdf-pipeline'].includes(component)) {
      await assert.rejects(executeScientificComponent(component, options(component, f, { limit: 1 })), /options_invalid/);
    }
  }
  for (const limit of [0, -1, 0.5, '2', Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    await assert.rejects(executeScientificComponent('parser', { outputRoot: f.outputRoot, limit }), /limit_invalid/);
  }
  for (const value of [null, [], true, 'options']) {
    await assert.rejects(executeScientificComponent('parser', value), /options_invalid/);
  }
  await assert.rejects(executeScientificComponent('parser', { outputRoot: null }), /input_invalid:outputRoot/);
  const accessor = { outputRoot: f.outputRoot };
  Object.defineProperty(accessor, 'limit', { get() { throw new Error('getter_must_not_run'); } });
  await assert.rejects(executeScientificComponent('parser', accessor), /options_invalid/);
  await assert.rejects(executeScientificComponent('context', options('context', f, { pdfRoot: f.pdfRoot })), /options_invalid/);
  await assert.rejects(executeScientificComponent('e2e', { outputRoot: f.outputRoot }), /unknown/);
  assert.equal(importedAdapters.length, before);
  assert.equal(existsSync(f.outputRoot), false);
});

test('output containment in either direction, files and symlink ancestors are rejected before execution', async t => {
  const f = fixture(t), before = fileInventory(f.root), imports = importedAdapters.length;
  const link = join(f.root, 'output-link'), dangling = join(f.root, 'dangling');
  symlinkSync(f.dataset, link);
  symlinkSync(join(f.root, 'does-not-exist'), dangling);
  for (const outputRoot of [f.dataset, join(f.dataset, 'new-output'), f.root]) {
    await assert.rejects(executeScientificComponent('retrieval', options('retrieval', f, { outputRoot })), /output_overlaps_input/);
  }
  for (const outputRoot of [join(link, 'new-output'), join(dangling, 'new-output')]) {
    await assert.rejects(executeScientificComponent('retrieval', options('retrieval', f, { outputRoot })), /output_link/);
  }
  await assert.rejects(executeScientificComponent('parser', { outputRoot: join(f.dataset, 'source.txt') }), /output_not_directory/);
  await assert.rejects(executeScientificComponent('retrieval', options('retrieval', f, { dataset: link })), /input_directory_invalid/);
  for (const input of [f.run, f.pdfRoot, f.correspondenceRoot]) {
    await assert.rejects(executeScientificComponent('context', options('context', f, { outputRoot: join(input, 'new-output') })), /output_overlaps_input/);
  }
  rmSync(link); rmSync(dangling);
  assert.deepEqual(fileInventory(f.root), before);
  assert.equal(importedAdapters.length, imports);
  assert.equal(existsSync(f.outputRoot), false);
});

test('input aliases are physically resolved before source/output comparisons', async t => {
  const f = fixture(t), alias = join(f.root, 'input-alias');
  symlinkSync(f.root, alias);
  await assert.rejects(executeScientificComponent('retrieval', {
    dataset: join(alias, 'dataset'), outputRoot: join(f.dataset, 'new-output')
  }), /output_overlaps_input/);
  assert.equal(existsSync(join(f.dataset, 'new-output')), false);
});

test('fixed parser/public and SciEGQA inputs cannot be used as output parents', async t => {
  const f = fixture(t), imports = importedAdapters.length;
  for (const outputRoot of [join(EVAL_ROOT, 'local/sources/scientific-public'), join(ROOT, '.runtime/research-models')]) {
    await assert.rejects(executeScientificComponent('parser', { outputRoot }), /output_overlaps_input/);
  }
  await assert.rejects(executeScientificComponent('sciegqa-retrieval', options('sciegqa-retrieval', f,
    { outputRoot: join(EVAL_ROOT, 'local/corpora/sciegqa-bench-v1') })), /output_overlaps_input/);
  assert.equal(importedAdapters.length, imports);
});

test('PDF pipeline rejects protected output roots before output creation or adapter import', async t => {
  const f = fixture(t), imports = importedAdapters.length;
  usePublicSourceFixture(t, f.pdfRoot);
  for (const path of ['src', 'scripts', 'resources', '.git', 'release', '.runtime',
    'evaluation/corpora', 'evaluation/datasets', 'evaluation/local/sources/scientific-public']) {
    const parent = join(ROOT, path), outputRoot = join(parent, 'forbidden-component-output');
    await assert.rejects(executeScientificComponent('public-pdf-pipeline', { outputRoot }), /output_overlaps_input/);
    assert.equal(existsSync(outputRoot), false);
  }
  assert.equal(importedAdapters.length, imports);
  assert.equal(existsSync(f.outputRoot), false);
});

test('PDF pipeline forwards the frozen cohort and preserves the native nested run and failed status', async t => {
  const f = fixture(t), sourceRoot = f.pdfRoot;
  usePublicSourceFixture(t, sourceRoot);
  for (const failed of [false, true]) {
    let captured;
    adapterHandler = (id, args) => {
      assert.equal(id, 'public-pdf-pipeline');
      captured = { args, ...nativeOutput(id, args,
        { status: failed ? 'captured-with-pipeline-failures' : 'verified-engineering-observations' }) };
      return { root: captured.root, report: captured.report };
    };
    const result = await executeScientificComponent('public-pdf-pipeline',
      { outputRoot: f.outputRoot, limit: 1, scenario: 'both', timeoutMs: 600000 });
    assert.deepEqual(captured.args, [{ limit: 1, scenario: 'both', timeoutMs: 600000, sourceRoot,
      outputRoot: result.root }]);
    assert.equal(result.status, 'complete');
    assert.equal(result.exitCode, failed ? 3 : 0);
    assert.deepEqual(readFileSync(join(captured.root, 'report.json')), captured.reportBytes);
    assert.deepEqual(readJson(result.nativeReport.path), captured.report);
    assert.equal(result.nativeReport.root, captured.root);
    assert.equal(result.nativeReport.reportHash, hash(captured.report));
    assert.deepEqual(result.componentFailures, failed ? ['pdf-pipeline-failed'] : []);
    assertRestricted(result); assertArtifacts(result);
    assert.equal(result.inputPreservation.status, 'verified-unchanged');
  }
});

test('input links inside a source tree are rejected before a native adapter or output creation', async t => {
  const f = fixture(t), imports = importedAdapters.length;
  symlinkSync(join(f.pdfRoot, 'source.txt'), join(f.dataset, 'hidden-link'));
  await assert.rejects(executeScientificComponent('retrieval', options('retrieval', f)), /input_link_or_special_file/);
  assert.equal(importedAdapters.length, imports);
  assert.equal(existsSync(f.outputRoot), false);
});

test('all four new-run components forward exact existing exports and preserve native evidence', async t => {
  const f = fixture(t), sourceBefore = Object.fromEntries(['dataset', 'pdfRoot', 'correspondenceRoot']
    .map(role => [role, fileInventory(f[role])]));
  for (const component of ['parser', 'retrieval', 'sciegqa-retrieval', 'wiki']) {
    let captured;
    adapterHandler = (id, args) => {
      assert.equal(id, component);
      captured = { args, ...nativeOutput(id, args) };
      return captured.report;
    };
    const result = await executeScientificComponent(component, options(component, f, component === 'parser' ? { limit: 2 } : {}));
    assert.equal(result.status, 'complete');
    assert.equal(result.exitCode, 0);
    assertRestricted(result);
    assert.deepEqual(readJson(result.nativeReport.path), captured.report);
    assert.equal(result.nativeReport.root, captured.root);
    assert.equal(result.nativeReport.reportHash, hash(captured.report));
    assert.equal(result.nativeReport.sha256, sha256(readFileSync(result.nativeReport.path)));
    assert.deepEqual(readFileSync(captured.evidencePath), Buffer.from([0, 255, 10, 73]));
    assert.deepEqual(readFileSync(join(captured.root, byId.get(component).reportFile)), captured.reportBytes);
    assert.equal(result.inputPreservation.status, 'verified-unchanged');
    if (component === 'parser') assert.deepEqual(captured.args, [result.root, { limit: 2 }]);
    else if (component === 'sciegqa-retrieval') assert.deepEqual(captured.args, [f.pdfRoot, f.correspondenceRoot, result.root]);
    else assert.deepEqual(captured.args, [f.dataset, result.root]);
    assertArtifacts(result);
  }
  for (const [role, before] of Object.entries(sourceBefore)) assert.deepEqual(fileInventory(f[role]), before);
});

test('repeated invocations allocate fresh records under an existing parent and preserve earlier files', async t => {
  const f = fixture(t);
  mkdirSync(f.outputRoot);
  const sentinel = join(f.outputRoot, 'earlier-record.json');
  writeFileSync(sentinel, 'caller-owned original', { flag: 'wx' });
  adapterHandler = (component, args) => nativeOutput(component, args).report;
  const first = await executeScientificComponent('parser', { outputRoot: f.outputRoot });
  const firstInventory = fileInventory(first.root);
  const second = await executeScientificComponent('parser', { outputRoot: f.outputRoot, limit: null });
  assert.notEqual(first.root, second.root);
  assert.equal(dirname(first.root), f.outputRoot);
  assert.equal(dirname(second.root), f.outputRoot);
  assert.equal(readFileSync(sentinel, 'utf8'), 'caller-owned original');
  assert.deepEqual(fileInventory(first.root), firstInventory);
  assert.deepEqual(readJson(join(first.root, 'invocation.json')).inputs, { limit: null });
});

test('context opens only a byte-preserving copy and retains honest saved-run provenance', async t => {
  const f = fixture(t), originalFiles = fileInventory(f.run), sourceFiles = fileInventory(f.pdfRoot),
    correspondenceFiles = fileInventory(f.correspondenceRoot), originalInputs = readFileSync(join(f.run, 'inputs.json'));
  let captured;
  adapterHandler = (component, args) => {
    assert.equal(component, 'context');
    assert.notEqual(args[0], f.run);
    assert.deepEqual(fileInventory(args[0]), originalFiles);
    assert.ok(existsSync(join(args[0], 'empty-historical-directory')));
    assert.deepEqual(readFileSync(join(args[0], 'inputs.json')), originalInputs);
    // SQLite side effects remain in the execution copy, never the saved run.
    writeFileSync(join(args[0], 'research.sqlite-shm'), 'new readonly-open sidecar');
    captured = nativeOutput(component, args);
    return captured.report;
  };
  const result = await executeScientificComponent('context', options('context', f));
  assert.equal(result.status, 'complete');
  assert.equal(result.exitCode, 0);
  assertRestricted(result);
  assert.equal(result.sourceRun.root, f.run);
  assert.equal(result.sourceRun.identity, 'saved-native-run-inventory');
  assert.equal(Object.hasOwn(result.sourceRun, 'sealHash'), false);
  assert.equal(result.workingCopy.root, captured.root);
  assert.equal(result.nativeReport.root, captured.root);
  assert.notEqual(result.nativeReport.root, result.sourceRun.root);
  assert.equal(result.sourceRun.inventoryHash, result.workingCopy.initialInventoryHash);
  const runInventory = readJson(result.sourceRun.inventoryPath).inputs.find(input => input.role === 'run');
  assert.deepEqual(runInventory.files, originalFiles);
  assert.equal(result.sourceRun.inventoryHash, runInventory.inventoryHash);
  assert.equal(result.inputPreservation.status, 'verified-unchanged');
  assert.ok(result.componentScope.limitations.some(reason => /historical Agent context/u.test(reason)));
  assert.deepEqual(readJson(result.nativeReport.path), captured.report);
  assert.deepEqual(fileInventory(f.run), originalFiles);
  assert.deepEqual(fileInventory(f.pdfRoot), sourceFiles);
  assert.deepEqual(fileInventory(f.correspondenceRoot), correspondenceFiles);
  assertArtifacts(result);
});

test('copy drift is rejected before the context adapter receives a run', async t => {
  const f = fixture(t), original = fileInventory(f.run), copy = fs.cpSync;
  let calls = 0;
  adapterHandler = () => { calls++; throw new Error('adapter_must_not_run'); };
  t.mock.method(fs, 'cpSync', (...args) => {
    copy(...args);
    writeFileSync(join(args[1], 'research.sqlite'), 'changed during copy');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const result = await executeScientificComponent('context', options('context', f));
  assert.equal(result.status, 'incomplete');
  assert.equal(result.exitCode, 2);
  assert.match(result.failure.code, /context_copy_changed/u);
  assert.equal(result.inputPreservation.status, 'verified-unchanged');
  assert.equal(calls, 0);
  assert.deepEqual(fileInventory(f.run), original);
  assertRestricted(result);
  assertArtifacts(result);
});

test('source drift after context reads retains the raw report but cannot claim preserved input', async t => {
  const f = fixture(t);
  let captured;
  adapterHandler = (component, args) => {
    captured = nativeOutput(component, args);
    // Model an independent writer changing the historical source while a copy runs.
    writeFileSync(join(f.run, 'research.sqlite'), 'external source change');
    return captured.report;
  };
  const result = await executeScientificComponent('context', options('context', f));
  assert.equal(result.status, 'incomplete');
  assert.equal(result.exitCode, 2);
  assert.match(result.failure.code, /input_changed:run/u);
  assert.equal(result.inputPreservation.status, 'changed');
  assert.equal(result.inputPreservation.inputs.find(input => input.role === 'run').unchanged, false);
  assert.deepEqual(readJson(result.nativeReport.path), captured.report);
  assert.equal(readFileSync(join(result.workingCopy.root, 'research.sqlite'), 'utf8'), 'saved database bytes');
  assert.equal(readFileSync(join(f.run, 'research.sqlite'), 'utf8'), 'external source change');
  assertRestricted(result);
  assertArtifacts(result);
});

test('an empty input directory added during execution also counts as source drift', async t => {
  const f = fixture(t), beforeFiles = fileInventory(f.dataset);
  adapterHandler = (component, args) => {
    const native = nativeOutput(component, args);
    mkdirSync(join(f.dataset, 'external-empty-directory'));
    return native.report;
  };
  const result = await executeScientificComponent('retrieval', options('retrieval', f));
  assert.deepEqual(fileInventory(f.dataset), beforeFiles);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.exitCode, 2);
  assert.equal(result.inputPreservation.status, 'changed');
  assert.match(result.failure.code, /input_changed:dataset/u);
});

test('generic native exceptions retain partial evidence and are incomplete, not scored component failure', async t => {
  const f = fixture(t);
  adapterHandler = (component, args) => {
    const root = join(args[0], 'native-partial');
    mkdirSync(root);
    writeFileSync(join(root, 'failure.json'), '{"code":"dependency_missing","completedPages":0}\n');
    writeFileSync(join(root, 'receipt.json'), '{"status":"partially-dispatched"}\n');
    const error = new Error('native dependency unavailable'); error.code = 'ERR_MODULE_NOT_FOUND';
    throw error;
  };
  const result = await executeScientificComponent('parser', { outputRoot: f.outputRoot });
  assert.equal(result.status, 'incomplete');
  assert.equal(result.exitCode, 2);
  assert.equal(result.failure.code, 'ERR_MODULE_NOT_FOUND');
  assert.equal(result.failure.message, 'native dependency unavailable');
  assert.equal(result.nativeReport, null);
  assert.deepEqual(result.componentFailures, []);
  assert.ok(result.artifacts.some(artifact => artifact.path === 'native-partial/failure.json'));
  assert.ok(result.artifacts.some(artifact => artifact.path === 'native-partial/receipt.json'));
  assert.equal(result.inputPreservation.status, 'verified-unchanged');
  assertRestricted(result);
  assertArtifacts(result);
});

test('missing native report, unsupported status and unsupported qualification preserve returned data with exit 2', async t => {
  const f = fixture(t);
  for (const scenario of ['missing-report', 'unsupported-status', 'unsupported-qualification']) {
    let captured;
    adapterHandler = (component, args) => {
      captured = nativeOutput(component, args, scenario === 'unsupported-status'
        ? { status: 'unsupported', reason: 'original native unsupported reason', missingEvidence: ['independent-context-receipts'] }
        : scenario === 'unsupported-qualification' ? { scientificBaselineReady: true, releaseEligible: true } : {},
      { persist: scenario !== 'missing-report' });
      return captured.report;
    };
    const result = await executeScientificComponent('parser', { outputRoot: f.outputRoot });
    assert.equal(result.status, 'incomplete');
    assert.equal(result.exitCode, 2);
    assert.equal(result.inputPreservation.status, 'verified-unchanged');
    assert.deepEqual(readJson(result.nativeReport.path), captured.report);
    assertRestricted(result);
    assertArtifacts(result);
  }
});

test('completed explicit parser, context and search failures remain separate from blocked quality', async t => {
  const f = fixture(t);
  const scenarios = [
    ['parser', { failedPages: 1, rows: [{ status: 'failed', failure: { code: 'actual-page-parse-failed' } }] }],
    ['context', { status: 'captured-with-context-failures', counts: { queries: 1, reads: 1, failedReads: 1 },
      rows: [{ reads: [{ failure: { code: 'actual-context-read-failed' } }] }] }],
    ['sciegqa-retrieval', { failedPapers: 1, metrics: { failedSearches: 1, candidateRegionBlockRecallAt10: null } }]
  ];
  for (const [component, changes] of scenarios) {
    let captured;
    adapterHandler = (id, args) => {
      captured = nativeOutput(id, args, changes);
      return captured.report;
    };
    const result = await executeScientificComponent(component, options(component, f));
    assert.equal(result.status, 'complete');
    assert.equal(result.exitCode, 3);
    assert.ok(result.componentFailures.length);
    assert.equal(result.failure, null);
    assert.deepEqual(readJson(result.nativeReport.path), captured.report);
    assertRestricted(result);
    assertArtifacts(result);
  }
});

test('no thresholds or complete scientific verdict are invented from low component metrics', async t => {
  const f = fixture(t);
  adapterHandler = (component, args) => nativeOutput(component, args,
    { metrics: { evidenceRecallAt10: 0, sourceCopyExactRate: 0, generatedFactCoverage: null } }).report;
  for (const component of ['retrieval', 'wiki']) {
    const result = await executeScientificComponent(component, options(component, f));
    assert.equal(result.status, 'complete');
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.componentFailures, []);
    assertRestricted(result);
  }
});

test('relative input/output paths are normalized without changing native report roots', async t => {
  const f = fixture(t);
  let captured;
  adapterHandler = (component, args) => {
    captured = { args, ...nativeOutput(component, args) };
    return captured.report;
  };
  const result = await executeScientificComponent('retrieval', {
    dataset: relative(process.cwd(), f.dataset), outputRoot: relative(process.cwd(), f.outputRoot)
  });
  assert.deepEqual(captured.args, [f.dataset, result.root]);
  assert.equal(result.nativeReport.root, captured.report.root);
  assert.equal(dirname(result.root), f.outputRoot);
  assert.equal(result.status, 'complete');
});
