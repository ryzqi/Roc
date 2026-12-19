import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import Database from 'better-sqlite3';

const directory = mkdtempSync(resolve('.runtime/retired-run-'));
const bundle = join(directory, 'api.mjs');
await build({ stdin: { contents: `
  export * from './tests/unit/fixtures/agent-resume-test-api';
`, resolveDir: process.cwd(), sourcefile: 'retired-run-test-api.ts' }, outfile: bundle,
  bundle: true, packages: 'external', platform: 'node', format: 'esm', loader: {'.md': 'text'}, logLevel: 'silent' });
const api = await import(pathToFileURL(bundle).href);
after(() => rmSync(directory, { recursive: true, force: true }));

const empty = {mcpServers: [], skills: []};
const blocked = error => error?.code === 'agent_run_mode_unsupported' && error?.retryable === false;
const noEffects = () => assert.fail('A historical run must not reach a provider, approved tool, or executor.');

function fixture(checkpointReader = {hasCheckpoint: noEffects, readPendingInterrupts: noEffects}) {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  const runEventLog = new api.AgentRunEventLog(db, {maxEvents: 3, maxPendingEvents: 1});
  const repository = new api.AgentSessionRepository(db, {runEventLog, checkpointer: checkpointReader});
  const eventBus = new api.EventBus({error() {}});
  const runtime = new api.AgentPluginRuntime({
    repository, eventBus, runEventLog, executionGrantBroker: api.openExecutionGrantBroker(db),
    effectReconciliationService: {reconcileRun: noEffects},
    deepAgentExecutor: {execute: noEffects},
    modelFactory: {createDefaultModelHandle: noEffects, createModelHandleByProviderAndModel: noEffects}
  });
  return {db, runEventLog, runtime, repository};
}

function seedRun(f, retired, threadId) {
  const manifestBase = {schemaVersion: 1, requestedCapabilities: empty, resolvedCapabilities: empty,
    skippedCapabilities: [], tools: [], skills: [], mcpServers: [], untrustedContextPolicy: 'external_content_reference_only'};
  const taskContract = {contractVersion: 1, kind: 'task', objective: 'Read the reference.', constraints: [],
    criteria: [{id: 'A-1', description: 'Return relevant findings.', check: {kind: 'response'}}]};
  const manifest = {...manifestBase, manifestHash: api.createRunCapabilityManifestHash(manifestBase)};
  const run = f.repository.createTaskRun({
    threadKind: 'chat',
    threadId,
    userInput: taskContract.objective,
    capabilityPreview: {runnable: false, modelId: 'model', builtInTools: [], toolCards: [], skillCards: [],
      subagents: [], interruptOn: {}, manifest, reason: 'Local test fixture'},
    snapshot: {schemaVersion: 11, submissionHash: '0'.repeat(64), taskContract, runOrigin: 'chat',
      model: {providerId: 'provider', modelId: 'model'}, mode: 'run', workspace: null, capabilityManifest: manifest,
      modelConfig: {policyVersion: 1, contextWindowTokens: 65_536, maxOutputTokens: 512},
      workflowHint: null, explicitSkillIds: [], dispatchKey: null, researchProjectId: null}
  });
  if (retired) f.db.prepare("UPDATE agent_runs SET snapshot_json=json_set(snapshot_json,'$.mode','plan') WHERE id=?").run(run.id);
  f.runEventLog.recordRunEvent({type: 'run_started', runId: run.id, threadId: run.threadId,
    providerId: 'provider', modelId: 'model', mode: 'run', createdAt: run.startedAt});
  return run;
}

test('unsupported run fails closed without loading its stored checkpoint or rewriting source data', async () => {
  const f = fixture();
  try {
    const run = seedRun(f, true);
    const scope = {runId: run.id, threadId: run.threadId};
    for (const status of ['dispatch_pending', 'running', 'waiting_user']) {
      f.repository.transitionRun({runId: run.id, status, endedAt: null});
    }
    const checkpoint = {v: 4, id: 'historical-checkpoint', ts: run.startedAt,
      channel_values: {}, channel_versions: {}, versions_seen: {}, updated_channels: []};
    await new api.RocSqliteCheckpointer(f.db).put({configurable: {thread_id: run.threadId, checkpoint_ns: ''}}, checkpoint,
      {source: 'input', step: 0, parents: {}}, {});
    const savedCheckpoint = f.db.prepare('SELECT * FROM langgraph_checkpoints WHERE thread_id=?').get(run.threadId);
    const savedSnapshot = f.db.prepare('SELECT snapshot_json FROM agent_runs WHERE id=?').pluck().get(run.id);
    const effectStore = new api.AgentToolEffectStore(f.db);
    const {lease} = effectStore.beginOperation({...scope, executionPath: 'main', checkpointId: checkpoint.id, toolCallId: 'legacy-call',
      toolName: 'write_file', canonicalToolIdentity: 'builtin:write_file', toolVersion: 'fixture-v1',
      args: {file_path: '/workspace/fixture.txt', content: 'fixture'}, effectClass: 'workspace_mutation', reconcileStrategy: 'retry_safe'});
    effectStore.markStarted(lease);
    const question = {interruptId: 'legacy-question', payload: {kind: 'question', question: 'More context?'}};
    f.repository.interruptProjection.record({...scope, interrupts: [question]});
    f.runEventLog.recordRunEvent({type: 'run_interrupted', ...scope, ...question});
    f.runEventLog.recordRunEvent({type: 'assistant_block', runId: run.id, block: {kind: 'text',
      blockId: 'text', phase: 'delta', text: 'Archived findings.'}});
    const context = {kind: 'question', ...scope, interruptId: question.interruptId, answer: 'Yes.'};
    assert.equal(f.runtime.getActiveRun({threadId: run.threadId}), null);
    await assert.rejects(f.runtime.resumeRun(context), blocked);
    assert.deepEqual(f.repository.reconcileStartupRuns().map(run => [run.status, run.id]), [['interrupted', run.id]]);
    assert.deepEqual(f.repository.reconcileStartupRuns(), []);
    assert.deepEqual(f.db.prepare('SELECT * FROM langgraph_checkpoints WHERE thread_id=?').get(run.threadId), savedCheckpoint);
    assert.equal(f.db.prepare('SELECT snapshot_json FROM agent_runs WHERE id=?').pluck().get(run.id), savedSnapshot);
    assert.equal(f.db.prepare('SELECT snapshot_error_code FROM agent_runs WHERE id=?').pluck().get(run.id), null);
    assert.deepEqual(f.repository.interruptProjection.readPending(scope).interrupts, [question]);
    assert.equal(effectStore.hasUnknown(run.id), true);
    await assert.rejects(f.runtime.resumeRun({kind: 'checkpoint', ...scope}), blocked);
    await assert.rejects(f.runtime.reconcileRunEffects(scope), blocked);
    await assert.rejects(f.runtime.startRun({input: 'Next task', mode: 'chat', threadId: run.threadId, enabledCapabilities: empty}), blocked);
    await assert.rejects(f.runtime.replayRunEvents({runId: run.id, afterSequence: 0}), blocked);
    assert.throws(() => f.runtime.getRunDiagnostics(scope), blocked);
  } finally { await f.runtime.shutdown(); f.db.close(); }
});

test('unsupported legacy thread kind does not permit a new run or conversion', async () => {
  const f = fixture();
  try {
    const run = seedRun(f, false);
    f.db.prepare("UPDATE agent_threads SET kind='plan' WHERE id=?").run(run.threadId);
    const row = f.db.prepare('SELECT * FROM agent_threads WHERE id=?').get(run.threadId);
    await assert.rejects(f.runtime.startRun({input: 'Next task', mode: 'chat', threadId: run.threadId, enabledCapabilities: empty}), blocked);
    assert.throws(() => f.repository.getRunExecutionSnapshot(run.id), blocked);
    assert.deepEqual(f.db.prepare('SELECT * FROM agent_threads WHERE id=?').get(run.threadId), row);
  } finally { await f.runtime.shutdown(); f.db.close(); }
});

for (const kind of ['checkpoint', 'question']) test(`ordinary ${kind} resume in mixed history requires the current checkpoint owner`, async () => {
  let owner = null;
  const f = fixture({hasCheckpoint: () => true, readPendingInterrupts: () => [],
    latestRootCheckpointRunId: async () => owner});
  try {
    const previous = seedRun(f, false);
    f.repository.transitionRun({runId: previous.id, status: 'interrupted', endedAt: previous.startedAt});
    const current = seedRun(f, false, previous.threadId);
    // Both runs existed before upgrade; the previous checkpoint could still be head.
    f.db.prepare("UPDATE agent_runs SET snapshot_json=json_set(snapshot_json,'$.mode','plan') WHERE id=?").run(previous.id);
    const scope = {runId: current.id, threadId: current.threadId};
    const request = {kind, ...scope};
    if (kind === 'checkpoint') {
      f.repository.transitionRun({runId: current.id, status: 'interrupted', endedAt: current.startedAt});
      f.repository.taskContracts.createUnverifiedReport(current.id, 'Interrupted before verification.');
      f.repository.taskContracts.saveHandoff(current.id, {reason: 'restart', checkpointPresent: true});
    } else {
      f.repository.transitionRun({runId: current.id, status: 'waiting_user', endedAt: null});
      f.repository.interruptProjection.record({...scope, interrupts: [
        {interruptId: 'mixed-question', payload: {kind: 'question', question: 'Continue?'}}
      ]});
      Object.assign(request, {interruptId: 'mixed-question', answer: 'Yes.'});
    }
    const predicates = [[null, 'agent_checkpoint_resume_owner_unverified'], [previous.id, 'agent_checkpoint_resume_superseded']];
    for (const [checkpointOwner, code] of predicates) {
      owner = checkpointOwner;
      await assert.rejects(f.runtime.resumeRun(request), error => error.code === code && error.retryable === false);
    }
    owner = current.id;
    f.runtime.options.modelFactory.createModelHandleByProviderAndModel = async () => { throw new Error('current checkpoint reaches existing resume flow'); };
    await assert.rejects(f.runtime.resumeRun(request), /current checkpoint reaches existing resume flow/);
    assert.equal(f.repository.getRun(current.id).status, kind === 'checkpoint' ? 'interrupted' : 'waiting_user');
  } finally { await f.runtime.shutdown(); f.db.close(); }
});
