import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {pendingStageStartId, acknowledgeStageStart, stageHandoffFacts} = await importTypeScriptModule('src/renderer/project/stage-workflow-state.ts');
const {researchTaskReasonLabel} = await importTypeScriptModule('src/renderer/research/tasks/task-presentation.ts');

test('a lost stage start receipt retries the same request, then a known run retires the key', () => {
  const requests = new Map();
  const scope = {projectId: 'p', stage: 'reading', instruction: 'Read the same evidence'};
  let attempts = 0;
  const mint = () => 'request-' + ++attempts;
  const first = pendingStageStartId(requests, scope, mint);
  assert.equal(pendingStageStartId(requests, scope, mint), first);
  assert.equal(attempts, 1);
  const run = {...scope, requestId: first, parentRunId: null};
  for (const unrelated of [{...run, requestId: 'old'}, {...run, projectId: 'foreign'}, {...run, parentRunId: 'parent'}]) {
    assert.equal(acknowledgeStageStart(requests, unrelated), false);
  }
  assert.equal(pendingStageStartId(requests, scope, mint), first);
  assert.equal(acknowledgeStageStart(requests, run), true, 'persisted or acknowledged run is authoritative');
  const second = pendingStageStartId(requests, scope, mint);
  assert.notEqual(second, first);
  assert.equal(acknowledgeStageStart(requests, run), false, 'a late prior receipt cannot retire a new attempt');
  assert.equal(pendingStageStartId(requests, scope, mint), second);
});

test('handoff facts count frozen artifacts independently of tool-return receipts and preserve unknown', () => {
  const run = {
    executionSnapshot: {frozenInputs: {versions: [
      {id: 'paper', kind: 'artifact'}, {id: 'figure', kind: 'artifact'}, {id: 'other', kind: 'artifact'},
      {id: 'skill', kind: 'skill'}
    ]}},
    handoff: {reads: [
      {artifactId: 'paper', tool: 'read_artifact'}, {artifactId: 'paper', tool: 'read_artifact'},
      {artifactId: 'figure', tool: 'inspect_production_input', section: 'summary'}
    ], productionMaterials: [
      {artifactId: 'figure', status: 'result_text_observed'},
      {artifactId: 'table', status: 'result_text_unavailable'}
    ]},
    outputArtifactIds: ['out']
  };
  assert.deepEqual(stageHandoffFacts(run), {frozenArtifacts: 3, returnedMaterials: 1, returnedSummaries: 1, productionText: {observed: 1, unavailable: 1}, outputs: 1});
  assert.deepEqual(stageHandoffFacts({executionSnapshot: null, outputArtifactIds: []}),
    {frozenArtifacts: null, returnedMaterials: null, returnedSummaries: null, productionText: null, outputs: 0});
  assert.match(researchTaskReasonLabel('research_stage_input_not_approved'), /来源阶段/u);
  assert.match(researchTaskReasonLabel('research_stage_production_input_unavailable'), /材料回执/u);
});
