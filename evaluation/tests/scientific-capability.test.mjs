import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  capabilityReadiness, e2eFamilyQuotas, prepareCapabilityDataset
} from '../adapters/capability/data.mjs';
import { capabilityEngineeringDataset, capabilityFixtureSourceHash } from '../adapters/capability/fixture.mjs';
import {
  capabilityInput, capabilityResearchContract, capabilityResearchReference, capabilityRetrievalConfig
} from '../adapters/capability/run.mjs';
import { loadDataset } from '../lib/data.mjs';
import { prepareApplication } from '../lib/application.mjs';
import { assertBenchmarkResearchContracts, benchmarkResearchContracts } from '../lib/runner.mjs';
import { scientificApplicationContractForTools, scientificResearchKind, scientificToolNames } from '../lib/scientific-tool-verifier.mjs';
import { handwrittenScientificState } from './scientific-research-fixture.mjs';

const temporary = t => {
  const root = mkdtempSync(join(tmpdir(), 'roc-scientific-capability-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const repin = task => {
  task.source.contentSha256 = capabilityFixtureSourceHash(task);
  task.source.revision = `sha256:${task.source.contentSha256}`;
};
const prepare = (dataset, root) => prepareCapabilityDataset(dataset,
  { suite: 'roc-e2e-research', cacheRoot: join(root, 'prepared') });

test('E2E fixtures do not pad reviewed quotas with unsupported or repeated tasks', t => {
  const fixture = handwrittenScientificState(temporary(t)), original = capabilityEngineeringDataset('roc-e2e-research');
  const scientific = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
  assert.deepEqual(original.tasks.map(task => task.id), ['e2e-literature-1']);
  assert(original.tasks[0].environment.tools.includes('research_search_knowledge'));
  assert.deepEqual(scientific.tasks.map(task => task.id), ['e2e-literature-1']);
  assert.deepEqual(scientific.provenance, original.provenance);
  assert.deepEqual(scientific.provenance.review, { draft: 1, reviewed: 0 });
  assert.deepEqual(e2eFamilyQuotas, { 'literature-research': 6, 'systematic-review': 6,
    'experiment-reproduction': 6, 'writing-publication': 6 });
  const [task] = scientific.tasks;
  assert.equal(task.family, 'literature-research');
  assert.equal(task.environment.research.kind, scientificResearchKind);
  assert.deepEqual(task.environment.research.documentIds, ['document-1']);
  assert.equal(task.unsupported, undefined); assert.equal(task.split, 'fixture');
  assert.equal(task.review.reviewers.length, 0);
  assert(Object.values(scientificToolNames).every(name => task.environment.tools.includes(name)));
  assert(task.expected.checks.some(check => check.kind === 'scientific-report'));
  assert(!task.expected.checks.some(check => check.kind === 'citation' || check.kind === 'file'));
  assert.equal(task.source.contentSha256, capabilityFixtureSourceHash(task));
});

test('scientific controls keep the first six distinct original PDFs in snapshot order', t => {
  const fixture = handwrittenScientificState(temporary(t), { paperCount: 8, sourceIndices: [1, 1] });
  const result = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
  assert.deepEqual(result.tasks.map(task => task.environment.research.documentIds), [
    ['document-1'], ['document-3'], ['document-4'], ['document-5'], ['document-6'], ['document-7']
  ]);
  assert.deepEqual(result.provenance.review, { draft: 6, reviewed: 0 });
});

test('both E2E preparation paths compile their actual production tool manifests offline', async t => {
  const fixture = handwrittenScientificState(temporary(t));
  for (const options of [{}, { scientificSnapshot: fixture.snapshot }]) {
    const { tasks } = capabilityEngineeringDataset('roc-e2e-research', options);
    const [task] = tasks, input = capabilityInput('roc-e2e-research', task);
    const artifact = await prepareApplication(temporary(t), {
      kind: input.kind, taskTools: [{ taskId: input.taskId, toolNames: input.toolNames, runMode: input.runMode }]
    });
    assert.deepEqual(artifact.taskManifests[0].manifest.tools.map(tool => tool.modelVisibleName).sort(),
      input.toolNames.toSorted());
    assert(input.toolNames.includes('read_evidence_context'));
    assert(!input.toolNames.some(name => /^research_read_(?:scientific|knowledge)_context$/u.test(name)));
  }
});

test('a legacy scientific fixture remains auditable under its exact tool contract only', async t => {
  const root = temporary(t), fixture = handwrittenScientificState(root);
  const input = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
  const historical = 'research_read_scientific_context', task = input.tasks[0];
  task.environment.tools = task.environment.tools.map(name => name === 'read_evidence_context' ? historical : name);
  const contextCheck = task.expected.checks.find(check => check.id === 'scientific-context');
  contextCheck.name = historical; delete contextCheck.args;
  const report = task.expected.checks.find(check => check.kind === 'scientific-report'), current = report.contract;
  report.contract = scientificApplicationContractForTools(task.environment.tools).hash;
  repin(task);
  const dataset = loadDataset(await prepare(input, root)), stored = structuredClone(dataset.tasks);
  assert.equal(capabilityReadiness(dataset).tasks[0].supported, true);
  assert.deepEqual(loadDataset(dataset.root).tasks, stored);
  report.contract = current; repin(task);
  await assert.rejects(() => prepare(input, root), /capability_scientific_report_scope_invalid/u);
});

test('model-visible capability input excludes snapshot, source roots, truth, review and transport credentials', t => {
  const fixture = handwrittenScientificState(temporary(t));
  const task = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot }).tasks[0];
  const input = capabilityInput('roc-e2e-research', task), publicBytes = JSON.stringify(input);
  assert(!publicBytes.includes(fixture.root)); assert(!publicBytes.includes(fixture.databasePath));
  for (const field of ['snapshotHash', 'stateHash', 'provenance', 'snapshot', 'reviewers', 'api_key', 'expected']) {
    assert(!Object.hasOwn(input, field)); assert(!publicBytes.includes(`"${field}":`));
  }
  assert(input.prompt.includes('Available document IDs: ["document-1"]'));
  assert.equal(input.files['request.json'], task.visible.files['request.json']);
  const reference = capabilityResearchReference(task, join(fixture.root, 'trial'));
  assert.equal(reference.projectId, fixture.projectId);
  assert.equal(reference.databasePath, join(fixture.root, 'trial/scientific-research/research.sqlite'));
  assert(reference.protectedPaths.includes(fixture.snapshot.provenance.sourceRoot));
  assert.equal(reference.researchContract.snapshotHash, fixture.snapshot.snapshotHash);
});

test('scientific configuration and snapshot references fail closed without legacy fallback', t => {
  const fixture = handwrittenScientificState(temporary(t));
  const task = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot }).tasks[0];
  assert.equal(capabilityRetrievalConfig(task).mode, 'hybrid');
  assert.equal(capabilityResearchContract(task).kind, scientificResearchKind);
  const invalid = structuredClone(task); invalid.environment.research.configuration.mode = 'bm25';
  assert.throws(() => capabilityRetrievalConfig(invalid));
  assert.throws(() => capabilityResearchContract(invalid));
  for (const option of [null, fixture.databasePath, { ...fixture.snapshot, unknown: true }]) {
    assert.throws(() => capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: option }));
  }
  assert.throws(() => capabilityEngineeringDataset('roc-capability', { scientificSnapshot: fixture.snapshot }),
    /capability_scientific_snapshot_suite_invalid/u);
});

test('frozen run research contracts reject changed sources, scope, configuration and missing selected tasks', t => {
  const fixture = handwrittenScientificState(temporary(t), { paperCount: 2 });
  const { tasks } = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
  const frozen = { suite: 'roc-e2e-research', selection: tasks.map(({ id }) => ({ id })),
    capabilityResearch: benchmarkResearchContracts('roc-e2e-research', tasks) };
  assert.doesNotThrow(() => assertBenchmarkResearchContracts(frozen, [...tasks].reverse()));
  assert.equal(benchmarkResearchContracts('qasper', tasks), undefined);
  for (const mutate of [
    value => { delete value.capabilityResearch; },
    value => { value.capabilityResearch.pop(); },
    value => { value.capabilityResearch.push(structuredClone(value.capabilityResearch[0])); },
    value => { value.capabilityResearch[0].contract.documentIds = ['foreign-document']; },
    value => { value.capabilityResearch[0].contract.snapshotHash = '0'.repeat(64); },
    value => { value.capabilityResearch[0].contract.databaseSha256 = '0'.repeat(64); },
    value => { value.capabilityResearch[0].contract.configuration.embedding.revision++; },
    value => { value.capabilityResearch[0].contract.provenance.sourceRoot = '/different-source-root'; },
    value => { value.selection[0].id = 'missing-selected-task'; }
  ]) {
    const changed = structuredClone(frozen); mutate(changed);
    assert.throws(() => assertBenchmarkResearchContracts(changed, tasks),
      /capability_frozen_research_contracts_changed/u);
  }
});

test('saved definitions stay engineering-only and use actual PDF-connected clusters', async t => {
  const root = temporary(t), fixture = handwrittenScientificState(root, { paperCount: 3, sourceIndices: [1, 1] });
  const input = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
  const datasetPath = await prepare(input, root), readiness = capabilityReadiness(loadDataset(datasetPath));
  assert.equal(readiness.total, 2); assert.equal(readiness.supported, 2);
  assert.equal(readiness.review.draft, 2); assert.equal(readiness.review.reviewed, 0);
  assert.equal(readiness.specStatus, 'Draft'); assert.equal(readiness.status, 'engineering');
  assert.equal(readiness.holdoutDatasetReady, false); assert.equal(readiness.releaseDatasetReady, false);
  const literature = readiness.tasks.filter(task => task.family === 'literature-research');
  assert.deepEqual(input.tasks.map(task => task.environment.research.documentIds), [['document-1'], ['document-3']]);
  assert.notEqual(literature[0].sourceConnectedRoot, literature[1].sourceConnectedRoot);
  assert.deepEqual(readiness.missingHoldoutClusters, e2eFamilyQuotas);
  assert.deepEqual(readiness.missingReleaseClusters, e2eFamilyQuotas);
  for (const family of ['systematic-review', 'experiment-reproduction', 'writing-publication']) {
    assert.equal(readiness.familyCounts[family].definitions, 0);
    assert.equal(readiness.familyCounts[family].quota, 6);
  }
  assert(literature.every(task => task.scientificQuality === false && task.qualityBaselineEligible === false
    && task.engineeringSourceCorrespondence === true && task.qualified === false));
});

test('snapshot data is re-read on dataset load and cannot be replaced by a sealed descriptor', async t => {
  const root = temporary(t), fixture = handwrittenScientificState(root);
  const path = await prepare(capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot }), root);
  writeFileSync(join(fixture.libraryRoot, fixture.papers[0].assetFile), 'changed original asset');
  assert.throws(() => capabilityReadiness(loadDataset(path)), /scientific_snapshot_asset_changed/u);
});

test('scientific report cannot be weakened to visible template, legacy tools or unknown check fields', async t => {
  const root = temporary(t), fixture = handwrittenScientificState(root);
  for (const [index, mutation] of [
    [0, task => { task.visible.files['report.md'] = 'Predetermined answer\n'; }],
    [1, task => { task.environment.tools.push('research_search_knowledge'); }],
    [2, task => { task.expected.checks.find(check => check.kind === 'scientific-report').gold = 'Predetermined answer'; }],
    [3, task => { task.environment.research.documentIds = ['foreign-document']; }]
  ]) {
    const input = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
    mutation(input.tasks[0]); repin(input.tasks[0]);
    await assert.rejects(() => prepareCapabilityDataset(input, { suite: 'roc-e2e-research',
      cacheRoot: join(root, `invalid-${index}`) }));
  }
  const missing = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot });
  missing.tasks[0].environment.tools = ['read_file', 'write_file'];
  missing.tasks[0].expected.checks = missing.tasks[0].expected.checks.filter(check =>
    check.kind !== 'tool-call' || !Object.values(scientificToolNames).includes(check.name));
  repin(missing.tasks[0]);
  const readiness = capabilityReadiness(loadDataset(await prepare(missing, root)));
  assert.equal(readiness.tasks[0].supported, false);
  assert(readiness.tasks[0].unsupported.includes('production_scientific_report_tools_required'));
});

test('scientific multi-phase sessions remain explicitly unsupported before runtime dispatch', async t => {
  const root = temporary(t), fixture = handwrittenScientificState(root);
  const input = capabilityEngineeringDataset('roc-e2e-research', { scientificSnapshot: fixture.snapshot }), task = input.tasks[0];
  task.environment.session = { schemaVersion: 1, turns: [
    { id: 'initial', thread: 'new', prompt: task.visible.prompt },
    { id: 'followup', thread: 'continue', prompt: 'Continue the scientific source report.' }
  ] };
  repin(task);
  const readiness = capabilityReadiness(loadDataset(await prepare(input, root)));
  assert.equal(readiness.tasks[0].supported, false);
  assert(readiness.tasks[0].unsupported.includes('production_multiphase_scientific_research_evidence_unavailable'));
  assert.equal(readiness.fullDatasetReady, false);
});
