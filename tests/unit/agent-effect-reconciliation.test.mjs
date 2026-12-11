import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, readFile, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {ChatOpenAI} from '@langchain/openai';
import {setTimeout as delay} from 'node:timers/promises';

let directory, api;
const usage = {callCount: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0};
before(async () => {
  directory = await mkdtemp(join(process.cwd(), '.runtime', 'agent-effect-recovery-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './tests/unit/fixtures/agent-resume-test-api';
    export { EffectReconciliationService } from './src/main/services/deep-agent/effect-reconciliation-service';
    export { AtomicFilesystemBackend } from './src/main/services/deep-agent/atomic-filesystem-backend';
    export { createToolEffectIdempotencyMiddleware } from './src/main/services/deep-agent/tool-effect-idempotency';
    export { runInputMessageId } from './src/main/services/deep-agent/run-usage-ledger';
    export { createCapabilityOperationContext, runWithCapabilityOperationContext } from './src/main/kernel/capability-operation-context';
  `, resolveDir: process.cwd(), sourcefile: 'agent-effect-recovery-test.ts'}, outfile, bundle: true, packages: 'external',
  platform: 'node', format: 'esm', loader: {'.md': 'text'}, logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => { if (directory) await rm(directory, {recursive: true, force: true}); });

function open(file, executor, serviceFactory, beforeResumeModel) {
  const db = new Database(file);
  api.applyAgentDatabaseSchema(db);
  const eventBus = new api.EventBus({error() {}});
  const runEventLog = new api.AgentRunEventLog(db);
  const store = new api.AgentToolEffectStore(db);
  const repository = new api.AgentSessionRepository(db, {runEventLog, checkpointer: {hasCheckpoint: () => true, readPendingInterrupts: () => []}});
  const base = {schemaVersion: 1, requestedCapabilities: {mcpServers: [], skills: []}, resolvedCapabilities: {mcpServers: [], skills: []},
    skippedCapabilities: [], tools: [], skills: [], mcpServers: [], untrustedContextPolicy: 'external_content_reference_only'};
  const manifest = {...base, manifestHash: api.createRunCapabilityManifestHash(base)};
  const model = {providerId: 'fixture', modelId: 'fixture', langChainHandle: {
    model: new ChatOpenAI({model: 'fixture', apiKey: 'fixture', maxRetries: 0}), modelId: 'fixture',
    provider: {id: 'fixture', name: 'Fixture', type: 'openai_compatible', enabled: true, models: [],
      endpoint: 'http://fixture.invalid/v1', credentialRef: null},
    runtime: {providerType: 'openai_compatible', baseUrl: null, streaming: false, modelKwargs: {},
      contextWindowTokens: 65536, maxOutputTokens: 512}
  }};
  const runtime = new api.AgentPluginRuntime({repository, eventBus, runEventLog,
    executionGrantBroker: api.openExecutionGrantBroker(db), deepAgentExecutor: executor,
    effectReconciliationService: serviceFactory?.(store) ?? new api.EffectReconciliationService(store),
    modelFactory: {createDefaultModelHandle: async () => model, createModelHandleByProviderAndModel: async () => {
      await beforeResumeModel?.(); return model;
    }},
    capabilityPreviewProvider: async () => ({runnable: false, modelId: 'fixture', builtInTools: [], toolCards: [], skillCards: [],
      subagents: [], interruptOn: {}, manifest, reason: 'Recovery integration fixture'})});
  return {db, runtime, repository, store, eventBus, ledger: new api.RunUsageLedger(db), async close() {
    for (const {id} of db.prepare("SELECT id FROM agent_runs WHERE status IN ('running','dispatch_pending','recovering')").all()) {
      await runtime.cancelRun({runId: id});
    }
    await runtime.shutdown(); if (db.open) db.close();
  }};
}

async function* consumeResumeInputOnStreamStart(fixture, runId) {
  // Preparing a stream happens before the continuation is committed. The
  // production executor does not run graph work until events are consumed.
  assert.equal(fixture.repository.getRun(runId).status, 'running');
  const inputs = fixture.ledger.pendingCorrections(runId, true);
  assert.equal(inputs.length, 1);
  fixture.ledger.consumeCorrections(runId,
    inputs.map(item => api.runInputMessageId(runId, item.submission_id)));
}

test('failed run releases memory before verification and still publishes when verification fails', {timeout: 5000}, async () => {
  const fixture = open(':memory:', {execute() { throw new Error('permanent_failure'); }});
  const verifying = Promise.withResolvers();
  const release = Promise.withResolvers();
  const notified = Promise.withResolvers();
  fixture.repository.taskContracts.verify = async () => {
    verifying.resolve(); await release.promise; throw new Error('verifier_unavailable');
  };
  fixture.eventBus.subscribe('agent.run.failed', () => notified.resolve());
  try {
    const started = await fixture.runtime.startRun({input: 'Fail safely.', mode: 'chat', taskSource: 'workbench'});
    await verifying.promise;
    assert.equal(fixture.repository.getRun(started.runId).status, 'failed');
    assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
    assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
    release.resolve();
    await notified.promise;
    assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'failed');
  } finally { release.resolve(); await fixture.close(); }
});

test('unexpected execution rejection terminates the run and releases lifecycle ownership', {timeout: 5000}, async () => {
  const fixture = open(':memory:', {execute() { assert.fail('must not dispatch'); }});
  fixture.runtime.executeRunInContext = async () => { throw new Error('unexpected_execution_failure'); };
  try {
    const started = await fixture.runtime.startRun({input: 'Fail before dispatch.', mode: 'chat', taskSource: 'workbench'});
    for (let i = 0; i < 100 && fixture.repository.getRun(started.runId).status !== 'failed'; i++) await delay(5);
    assert.equal(fixture.repository.getRun(started.runId).status, 'failed');
    assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
    assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
    assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'failed');
  } finally { await fixture.close(); }
});

test('completion survives postcommit pilot failure and releases telemetry', {timeout: 5000}, async () => {
  const fixture = open(':memory:', {execute() {
    fixture.runtime.options.pilot = {recordOutcome() { throw new Error('pilot_unavailable'); }};
    return {events: (async function* () {})(), outcome: Promise.resolve({status: 'completed', finalMessage: 'Done.',
      finalResponse: 'Done.', summarySource: {successfulToolNames: []}, usage})};
  }});
  let notified = false;
  fixture.eventBus.subscribe('agent.run.completed', () => { notified = true; });
  try {
    const started = await fixture.runtime.startRun({input: 'Complete safely.', mode: 'chat', taskSource: 'workbench'});
    for (let i = 0; i < 100 && !notified; i++) await delay(5);
    assert.equal(fixture.repository.getRun(started.runId).status, 'completed');
    assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
    assert.equal(notified, true);
  } finally { await fixture.close(); }
});

test('cancellation stays committed when task verification fails', {timeout: 5000}, async () => {
  const entered = Promise.withResolvers();
  const fixture = open(':memory:', {execute(input) {
    entered.resolve();
    const outcome = new Promise((_resolve, reject) => input.abortSignal.addEventListener('abort', () => reject(input.abortSignal.reason), {once: true}));
    void outcome.catch(() => {});
    return {events: (async function* () { await outcome; })(), outcome};
  }});
  fixture.repository.taskContracts.verify = async () => { throw new Error('verifier_unavailable'); };
  try {
    const started = await fixture.runtime.startRun({input: 'Cancel safely.', mode: 'chat', taskSource: 'workbench'});
    await entered.promise;
    assert.equal((await fixture.runtime.cancelRun(started)).cancelled, true);
    assert.equal(fixture.repository.getRun(started.runId).status, 'cancelled');
    assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
    assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
    assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'cancelled');
  } finally { await fixture.close(); }
});

test('unavailable failure persistence releases memory and leaves startup recovery evidence', {timeout: 5000}, async () => {
  const entered = Promise.withResolvers();
  const fixture = open(':memory:', {execute() { assert.fail('must not dispatch'); }});
  fixture.runtime.executeRunInContext = async () => { entered.resolve(); throw new Error('unexpected_failure'); };
  fixture.repository.failRunAtomically = () => { throw new Error('database unavailable'); };
  try {
    const started = await fixture.runtime.startRun({input: 'Preserve recovery evidence.', mode: 'chat', taskSource: 'workbench'});
    await entered.promise;
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    assert.equal(fixture.repository.getRun(started.runId).status, 'running');
    assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
    assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
    fixture.repository.reconcileStartupRuns();
    assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
  } finally { await fixture.close(); }
});

for (const storageUnavailable of [false, true]) {
  test(`scheduled database failure ${storageUnavailable ? 'leaves startup recovery evidence' : 'terminates without dispatch'}`, {timeout: 5000}, async () => {
    const fixture = open(':memory:', {execute() { assert.fail('must not dispatch after failed transition'); }});
    const entered = Promise.withResolvers();
    fixture.repository.beginRunExecution = () => {
      entered.resolve();
      throw Object.assign(new Error('database is locked'), {code: 'SQLITE_BUSY'});
    };
    if (storageUnavailable) fixture.repository.failRunAtomically = () => { throw new Error('storage unavailable'); };
    try {
      const started = await fixture.runtime.startRun({input: 'Fail safely before dispatch.', mode: 'chat', taskSource: 'workbench'});
      await entered.promise;
      await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
      assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
      assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
      assert.equal(fixture.repository.getRun(started.runId).status, storageUnavailable ? 'dispatch_pending' : 'failed');
      if (storageUnavailable) {
        fixture.repository.reconcileStartupRuns();
        assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
      } else {
        assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'failed');
      }
    } finally { await fixture.close(); }
  });
}

async function crashedRun() {
  const root = await mkdtemp(join(directory, 'case-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const entered = Promise.withResolvers();
  const first = open(join(root, 'before.db'), {execute(input) {
    entered.resolve();
    const outcome = new Promise((_resolve, reject) => input.abortSignal.addEventListener('abort', () => reject(input.abortSignal.reason), {once: true}));
    void outcome.catch(() => {});
    return {events: (async function* () { await outcome; })(), outcome};
  }});
  first.eventBus.subscribe('agent.run.failed', event => entered.reject(new Error(JSON.stringify(event.payload))));
  try {
    const started = await first.runtime.startRun({input: 'Write and preserve the result.', mode: 'chat', taskSource: 'workbench', workspacePath: workspace,
      enabledCapabilities: {mcpServers: [], skills: []}});
    await entered.promise;
    const operation = {...started, executionPath: 'main', checkpointId: 'checkpoint', toolCallId: 'write-once', toolName: 'write_file',
      canonicalToolIdentity: 'builtin:write_file', toolVersion: 'roc-runtime-tool-v1',
      args: {file_path: '/workspace/result.txt', content: 'written once'}, effectClass: 'workspace_mutation', reconcileStrategy: 'retry_safe'};
    const {lease} = first.store.beginOperation(operation);
    first.store.markStarted(lease);
    const context = api.createCapabilityOperationContext({...lease, recordReceipt: receipt => first.store.recordReceipt(lease, receipt)});
    const backend = new api.AtomicFilesystemBackend({rootDir: workspace, virtualMode: true});
    assert.equal((await api.runWithCapabilityOperationContext(context, () => backend.write('/result.txt', 'written once'))).error, undefined);
    await first.db.backup(join(root, 'reopened.db'));
    await first.runtime.cancelRun({runId: started.runId});
    await first.close();
    return {root, workspace, started, operation, path: join(root, 'reopened.db')};
  } catch (error) {
    await first.close(); await rm(root, {recursive: true, force: true}); throw error;
  }
}

test('production runtime reconciles interrupted write, refreshes handoff and resumes the original run once', {timeout: 15000}, async () => {
  const f = await crashedRun();
  let resumed = 0;
  const reopened = open(f.path, {execute(input) {
    resumed++;
    assert.equal(input.resumeFromCheckpoint, true);
    assert.equal(reopened.store.beginOperation(f.operation).kind, 'replay');
    return {events: consumeResumeInputOnStreamStart(reopened, input.run.id), outcome: Promise.resolve({status: 'completed', finalMessage: 'Recovered.',
      finalResponse: 'Recovered.', summarySource: {successfulToolNames: ['write_file']}, usage})};
  }});
  try {
    reopened.repository.reconcileStartupRuns();
    assert.equal(reopened.repository.getRun(f.started.runId).status, 'interrupted');
    assert.equal(reopened.repository.taskContracts.readReport(f.started.runId).checkpointResumeAvailable, false);
    await assert.rejects(reopened.runtime.resumeRun({kind: 'checkpoint', ...f.started}), /checkpoint_resume_unavailable/);
    const before = await stat(join(f.workspace, 'result.txt'));
    const result = await reopened.runtime.reconcileRunEffects(f.started);
    assert.equal(result.canResume, true);
    assert.equal(result.resolved[0].outcome, 'applied');
    assert.equal(reopened.repository.taskContracts.readHandoff(f.started.runId).pendingEffects.length, 0);
    const completed = Promise.withResolvers();
    reopened.eventBus.subscribe('agent.run.completed', event => completed.resolve(event.payload));
    reopened.eventBus.subscribe('agent.run.failed', event => completed.reject(new Error(JSON.stringify(event.payload))));
    await reopened.runtime.resumeRun({kind: 'checkpoint', ...f.started});
    await completed.promise;
    assert.equal(resumed, 1);
    assert.equal(reopened.db.prepare('SELECT count(*) FROM agent_runs').pluck().get(), 1);
    assert.equal((await stat(join(f.workspace, 'result.txt'))).ino, before.ino);
    assert.equal(await readFile(join(f.workspace, 'result.txt'), 'utf8'), 'written once');
    assert.equal((await reopened.runtime.reconcileRunEffects(f.started)).canResume, false);
  } finally { await reopened.close(); await rm(f.root, {recursive: true, force: true}); }
});

test('production reconciliation rejects wrong thread and active runs; pending reconciliation excludes resume', {timeout: 15000}, async () => {
  const f = await crashedRun();
  const entered = Promise.withResolvers();
  const continueVerification = Promise.withResolvers();
  let verified = 0;
  const reopened = open(f.path, {execute() { throw new Error('must_not_execute'); }}, store => ({async reconcileRun(input) {
    verified++; entered.resolve(); await continueVerification.promise;
    return new api.EffectReconciliationService(store).reconcileRun(input);
  }}));
  try {
    reopened.repository.reconcileStartupRuns();
    await assert.rejects(reopened.runtime.reconcileRunEffects({...f.started, threadId: 'wrong'}), /thread_mismatch/);
    for (const status of ['running', 'recovering', 'waiting_user', 'dispatch_pending']) {
      reopened.db.prepare('UPDATE agent_runs SET status=? WHERE id=?').run(status, f.started.runId);
      await assert.rejects(reopened.runtime.reconcileRunEffects(f.started), /run_not_interrupted/);
    }
    assert.equal(verified, 0);
    reopened.db.prepare("UPDATE agent_runs SET status='interrupted' WHERE id=?").run(f.started.runId);
    const pending = reopened.runtime.reconcileRunEffects(f.started);
    await entered.promise;
    await assert.rejects(reopened.runtime.resumeRun({kind: 'checkpoint', ...f.started}), /reconciliation_in_progress/);
    await assert.rejects(reopened.runtime.reconcileRunEffects(f.started), /reconciliation_in_progress/);
    continueVerification.resolve();
    assert.equal((await pending).canResume, true);
    assert.equal(verified, 1);
  } finally { continueVerification.resolve(); await reopened.close(); await rm(f.root, {recursive: true, force: true}); }
});

test('resume preparation excludes reconciliation and another resume before model creation finishes', {timeout: 15000}, async () => {
  const f = await crashedRun();
  const entered = Promise.withResolvers();
  const continueResume = Promise.withResolvers();
  let executions = 0;
  const reopened = open(f.path, {execute(input) {
    executions++;
    return {events: consumeResumeInputOnStreamStart(reopened, input.run.id), outcome: Promise.resolve({status: 'completed', finalMessage: 'Recovered.',
      finalResponse: 'Recovered.', summarySource: {successfulToolNames: ['write_file']}, usage})};
  }}, undefined, async () => { entered.resolve(); await continueResume.promise; });
  let pending;
  try {
    reopened.repository.reconcileStartupRuns();
    const result = await reopened.runtime.reconcileRunEffects(f.started);
    assert.equal(result.canResume, true);
    assert.deepEqual(result.unresolved, []);
    const reserved = {...f.operation, toolCallId: 'reserved-only'};
    reopened.store.beginOperation(reserved);
    assert.equal(reopened.store.readState(reserved).status, 'reserved');
    const completed = Promise.withResolvers();
    reopened.eventBus.subscribe('agent.run.completed', event => completed.resolve(event.payload));
    reopened.eventBus.subscribe('agent.run.failed', event => completed.reject(new Error(JSON.stringify(event.payload))));
    pending = reopened.runtime.resumeRun({kind: 'checkpoint', ...f.started});
    await entered.promise;
    await assert.rejects(reopened.runtime.reconcileRunEffects(f.started), /chat_resume_in_progress/);
    await assert.rejects(reopened.runtime.resumeRun({kind: 'checkpoint', ...f.started}), /chat_resume_in_progress/);
    assert.equal(executions, 0);
    continueResume.resolve();
    await pending;
    await completed.promise;
    await reopened.runtime.activeRunLifecycle.pendingRuns.get(f.started.runId);
    assert.equal(executions, 1);
    await assert.rejects(reopened.runtime.resumeRun({kind: 'checkpoint', ...f.started}), /run_not_interrupted/);
  } finally {
    continueResume.resolve();
    await pending?.catch(() => {});
    await reopened.close(); await rm(f.root, {recursive: true, force: true});
  }
});

test('reservation cleanup failure stops the run and preserves safe recovery without dispatch', async () => {
  const fixture = open(':memory:', {async execute({run}) {
    fixture.store.markStarted = () => { throw new Error('start unavailable'); };
    fixture.store.abandonReservation = () => { throw new Error('cleanup unavailable'); };
    const effects = api.createToolEffectIdempotencyMiddleware({runId: run.id, threadId: run.threadId, store: fixture.store,
      capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
        idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
    await effects.wrapToolCall({toolCall: {name: 'publish', id: 'call', args: {}}, runtime: {
      configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}
    }}, async () => assert.fail('unstarted tool must not execute'));
  }});
  const settled = Promise.withResolvers();
  fixture.eventBus.subscribe('agent.run.failed', () => settled.resolve());
  try {
    const started = await fixture.runtime.startRun({input: 'Publish.', mode: 'chat', taskSource: 'workbench',
      enabledCapabilities: {mcpServers: [], skills: []}});
    await settled.promise;
    assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
    assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
    assert.equal(fixture.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'failed_retryable');
    fixture.store.markRestartedUnknown(started.runId);
    assert.equal(fixture.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'failed_retryable');
    assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).acceptanceReport.checkpointResumeAvailable, true);
  } finally { await fixture.close(); }
});

for (const returnedSuccess of [false, true]) {
  test(`live UNKNOWN interrupts run even when executor ${returnedSuccess ? 'returns success' : 'throws'}`, {timeout: 15000}, async () => {
    const root = await mkdtemp(join(directory, 'live-'));
    const workspace = join(root, 'workspace');
    await mkdir(workspace);
    let operation;
    const fixture = open(join(root, 'agent.db'), {async execute({run}) {
      operation = {runId: run.id, threadId: run.threadId, executionPath: 'main', checkpointId: 'checkpoint',
        toolCallId: 'write-once', toolName: 'write_file', canonicalToolIdentity: 'builtin:write_file', toolVersion: 'v1',
        args: {file_path: '/result.txt', content: 'once'}, effectClass: 'workspace_mutation', reconcileStrategy: 'retry_safe'};
      const {lease} = fixture.store.beginOperation(operation);
      fixture.store.markStarted(lease);
      const context = api.createCapabilityOperationContext({...lease, recordReceipt: receipt => fixture.store.recordReceipt(lease, receipt)});
      const backend = new api.AtomicFilesystemBackend({rootDir: workspace, virtualMode: true});
      await api.runWithCapabilityOperationContext(context, () => backend.write('/result.txt', 'once'));
      fixture.store.finishUnknown(lease, new Error('response lost'));
      if (!returnedSuccess) throw new Error('response lost');
      return {events: (async function* () {})(), outcome: Promise.resolve({status: 'completed', finalMessage: 'Done.',
        finalResponse: 'Done.', summarySource: {successfulToolNames: ['write_file']}, usage})};
    }});
    const settled = Promise.withResolvers();
    fixture.eventBus.subscribe('agent.run.failed', () => settled.resolve());
    fixture.eventBus.subscribe('agent.run.completed', () => settled.resolve());
    try {
      const started = await fixture.runtime.startRun({input: 'Write once.', mode: 'chat', taskSource: 'workbench',
        workspacePath: workspace, enabledCapabilities: {mcpServers: [], skills: []}});
      await settled.promise;
      assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
      assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
      assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'effect_reconciliation');
      await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
      await assert.rejects(fixture.runtime.resumeRun({kind: 'checkpoint', ...started}), /checkpoint_resume_unavailable/);
      const before = await stat(join(workspace, 'result.txt'));
      assert.equal((await fixture.runtime.reconcileRunEffects(started)).canResume, true);
      assert.equal(fixture.store.beginOperation(operation).kind, 'replay');
      assert.equal((await stat(join(workspace, 'result.txt'))).ino, before.ino);
    } finally { await fixture.close(); await rm(root, {recursive: true, force: true}); }
  });
}

test('terminal runs can reconcile old UNKNOWN effects without reopening execution', {timeout: 15000}, async () => {
  for (const status of ['completed', 'failed', 'cancelled']) {
    const f = await crashedRun();
    const fixture = open(f.path, {execute() { assert.fail('must not execute'); }});
    try {
      fixture.repository.reconcileStartupRuns();
      fixture.db.prepare('UPDATE agent_runs SET status=? WHERE id=?').run(status, f.started.runId);
      const before = fixture.repository.getRun(f.started.runId);
      const result = await fixture.runtime.reconcileRunEffects(f.started);
      assert.equal(result.resolved[0].outcome, 'applied');
      assert.equal(result.canResume, false);
      assert.deepEqual(fixture.repository.getRun(f.started.runId), before);
      assert.equal(fixture.repository.taskContracts.readHandoff(f.started.runId).pendingEffects.length, 0);
    } finally { await fixture.close(); await rm(f.root, {recursive: true, force: true}); }
  }
});

test('resume refuses a settling execution before dispatch and succeeds after its notifications settle', {timeout: 15000}, async () => {
  const root = await mkdtemp(join(directory, 'live-race-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const notified = Promise.withResolvers();
  const releaseNotification = Promise.withResolvers();
  const completed = Promise.withResolvers();
  let executions = 0;
  const fixture = open(join(root, 'agent.db'), {async execute({run}) {
    executions++;
    if (executions > 1) {
      return {events: consumeResumeInputOnStreamStart(fixture, run.id), outcome: Promise.resolve({status: 'completed', finalMessage: 'Done.',
        finalResponse: 'Done.', summarySource: {successfulToolNames: ['write_file']}, usage})};
    }
    const operation = {runId: run.id, threadId: run.threadId, executionPath: 'main', checkpointId: 'checkpoint',
      toolCallId: 'write-once', toolName: 'write_file', canonicalToolIdentity: 'builtin:write_file', toolVersion: 'v1',
      args: {file_path: '/result.txt', content: 'once'}, effectClass: 'workspace_mutation', reconcileStrategy: 'retry_safe'};
    const {lease} = fixture.store.beginOperation(operation);
    fixture.store.markStarted(lease);
    const context = api.createCapabilityOperationContext({...lease,
      recordReceipt: receipt => fixture.store.recordReceipt(lease, receipt)});
    const backend = new api.AtomicFilesystemBackend({rootDir: workspace, virtualMode: true});
    await api.runWithCapabilityOperationContext(context, () => backend.write('/result.txt', 'once'));
    fixture.store.finishUnknown(lease, new Error('response lost'));
    throw new Error('response lost');
  }});
  fixture.eventBus.subscribe('agent.run.failed', async () => {
    notified.resolve(); await releaseNotification.promise;
  });
  fixture.eventBus.subscribe('agent.run.completed', () => completed.resolve());
  try {
    const started = await fixture.runtime.startRun({input: 'Write once.', mode: 'chat', taskSource: 'workbench', workspacePath: workspace});
    await notified.promise;
    assert.equal((await fixture.runtime.reconcileRunEffects(started)).canResume, true);
    await assert.rejects(fixture.runtime.resumeRun({kind: 'checkpoint', ...started}), /agent_run_execution_settling/);
    assert.equal(executions, 1);
    assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
    assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
    releaseNotification.resolve();
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    await fixture.runtime.resumeRun({kind: 'checkpoint', ...started});
    await completed.promise;
    assert.equal(executions, 2);
  } finally { releaseNotification.resolve(); await fixture.close(); await rm(root, {recursive: true, force: true}); }
});
