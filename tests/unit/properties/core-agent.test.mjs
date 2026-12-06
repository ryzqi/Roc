import assert from 'node:assert/strict';
import {after, mock} from 'node:test';
import {mkdtemp, mkdir, readFile, rm, stat} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {ChatOpenAI} from '@langchain/openai';
import {build} from 'esbuild';
import {fc, asyncProperty} from '../../property-support.mjs';

await mkdir(resolve('.runtime/tmp'), {recursive: true});
const directory = await mkdtemp(resolve('.runtime/tmp/core-agent-properties-'));
after(() => rm(directory, {recursive: true, force: true}));
await build({stdin: {contents: `
  export * from './tests/unit/fixtures/agent-resume-test-api';
  export {AtomicFilesystemBackend} from './src/main/services/deep-agent/atomic-filesystem-backend';
  export {createToolEffectIdempotencyMiddleware} from './src/main/services/deep-agent/tool-effect-idempotency';
  export {createCapabilityOperationContext, runWithCapabilityOperationContext} from './src/main/kernel/capability-operation-context';
`, resolveDir: process.cwd(), loader: 'ts'}, outfile: join(directory, 'api.mjs'), platform: 'node', format: 'esm',
bundle: true, packages: 'external', loader: {'.md': 'text'}, logLevel: 'silent'});
const api = await import(pathToFileURL(join(directory, 'api.mjs')).href);
const identifier = fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/);
const text = fc.string({maxLength: 160});
const usage = {callCount: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0};
function completed(message) {
  return {events: (async function* () {})(), outcome: Promise.resolve({status: 'completed', finalMessage: message,
    finalResponse: message, summarySource: {successfulToolNames: []}, usage})};
}
function open(executor) {
  const db = new Database(':memory:'); api.applyAgentDatabaseSchema(db);
  const eventBus = new api.EventBus({error() {}}), runEventLog = new api.AgentRunEventLog(db), store = new api.AgentToolEffectStore(db);
  const repository = new api.AgentSessionRepository(db, {runEventLog,
    checkpointer: {hasCheckpoint: () => true, readPendingInterrupts: () => []}});
  const base = {schemaVersion: 1, requestedCapabilities: {mcpServers: [], skills: []}, resolvedCapabilities: {mcpServers: [], skills: []},
    skippedCapabilities: [], tools: [], skills: [], mcpServers: [], untrustedContextPolicy: 'external_content_reference_only'};
  const manifest = {...base, manifestHash: api.createRunCapabilityManifestHash(base)};
  const model = {providerId: 'fixture', modelId: 'fixture', langChainHandle: {
    model: new ChatOpenAI({model: 'fixture', apiKey: 'fixture', maxRetries: 0}), modelId: 'fixture',
    provider: {id: 'fixture', name: 'Fixture', type: 'openai_compatible', enabled: true, models: [], endpoint: 'http://fixture.invalid/v1', credentialRef: null},
    runtime: {providerType: 'openai_compatible', baseUrl: null, streaming: false, modelKwargs: {}, contextWindowTokens: 65536, maxOutputTokens: 512}
  }};
  const runtime = new api.AgentPluginRuntime({repository, eventBus, runEventLog, executionGrantBroker: api.openExecutionGrantBroker(db),
    deepAgentExecutor: executor, effectReconciliationService: new api.EffectReconciliationService(store),
    modelFactory: {createDefaultModelHandle: async () => model, createModelHandleByProviderAndModel: async () => model},
    capabilityPreviewProvider: async () => ({runnable: false, modelId: 'fixture', builtInTools: [], toolCards: [], skillCards: [],
      subagents: [], interruptOn: {}, manifest, reason: 'Generated runtime property fixture'})});
  return {db, runtime, repository, store, eventBus, async close() {
    for (const {id} of db.prepare("SELECT id FROM agent_runs WHERE status IN ('running','dispatch_pending','recovering')").all()) {
      await runtime.cancelRun({runId: id});
    }
    await runtime.shutdown(); if (db.open) db.close();
  }};
}
function assertReleased(fixture, started) {
  assert.equal(fixture.runtime.getActiveRun({threadId: started.threadId}), null);
  assert.equal(fixture.runtime.runTelemetry.has(started.runId), false);
}

asyncProperty(['e1a910e'], 'runs remain active across generated hour-scale clock advances until completion, cancellation or shutdown', [
  fc.integer({min: 3_600_001, max: 86_400_000}), fc.constantFrom('complete', 'cancel', 'shutdown'), identifier
], async (elapsed, action, value) => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), terminal = Promise.withResolvers(), failures = [];
  const fixture = open({execute(input) {
    input.abortSignal.addEventListener('abort', () => release.resolve(), {once: true});
    entered.resolve(input.abortSignal);
    return {events: (async function* () {await release.promise; input.abortSignal.throwIfAborted();})(),
      outcome: release.promise.then(() => ({status: 'completed', finalMessage: `finished:${value}`, finalResponse: `finished:${value}`,
        summarySource: {successfulToolNames: []}, usage}))};
  }});
  fixture.eventBus.subscribe('agent.run.completed', event => terminal.resolve(event.payload));
  fixture.eventBus.subscribe('agent.run.failed', event => {failures.push(event.payload); terminal.reject(new Error('unexpected_failed'));});
  void terminal.promise.catch(() => {});
  mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
  try {
    const started = await fixture.runtime.startRun({input: `Continue ${value}`, mode: 'chat', enabledCapabilities: {mcpServers: [], skills: []}});
    mock.timers.tick(0);
    const signal = await entered.promise, pending = fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    assert.ok(pending);
    mock.timers.tick(elapsed);
    assert.equal(signal.aborted, false);
    assert.equal(fixture.runtime.activeRunLifecycle.isActive(started.runId), true);
    assert.equal(fixture.repository.getRun(started.runId).status, 'running');
    if (action === 'complete') {
      release.resolve();
      assert.equal((await terminal.promise).assistantMessage, `finished:${value}`);
      await pending;
      assert.equal(fixture.repository.getRun(started.runId).status, 'completed');
      assert.equal(signal.aborted, false);
    } else if (action === 'cancel') {
      assert.equal((await fixture.runtime.cancelRun(started)).cancelled, true);
      assert.equal(fixture.repository.getRun(started.runId).status, 'cancelled');
      assert.equal(signal.aborted, true);
    } else {
      await fixture.runtime.shutdown();
      assert.equal(signal.aborted, true);
      assert.equal(signal.reason.message, 'agent_runtime_shutdown');
    }
    assert.equal(fixture.runtime.activeRunLifecycle.isActive(started.runId), false);
    assert.deepEqual(failures, []);
  } finally {release.resolve(); await fixture.close(); mock.timers.reset();}
}, {numRuns: 24});

asyncProperty(['a79943a'], 'failed and cancelled runs release ownership before generated verification delays and faults settle', [
  fc.constantFrom('failed', 'cancelled'), fc.boolean(), identifier
], async (status, verifierThrows, value) => {
  const entered = Promise.withResolvers(), verifying = Promise.withResolvers(), release = Promise.withResolvers(), notified = Promise.withResolvers();
  const fixture = open({execute(input) {
    if (status === 'failed') throw new Error('permanent_failure');
    entered.resolve();
    const outcome = new Promise((_resolve, reject) => input.abortSignal.addEventListener('abort', () => reject(input.abortSignal.reason), {once: true}));
    void outcome.catch(() => {});
    return {events: (async function* () {await outcome;})(), outcome};
  }});
  const verify = fixture.repository.taskContracts.verify.bind(fixture.repository.taskContracts);
  fixture.repository.taskContracts.verify = async (...args) => {
    verifying.resolve(); await release.promise;
    if (verifierThrows) throw new Error(`verification_fault:${value}`);
    return verify(...args);
  };
  fixture.eventBus.subscribe(`agent.run.${status}`, () => notified.resolve());
  let cancelling;
  try {
    const started = await fixture.runtime.startRun({input: `Task ${value}`, mode: 'chat', taskSource: 'workbench'});
    if (status === 'cancelled') {await entered.promise; cancelling = fixture.runtime.cancelRun(started);}
    await verifying.promise;
    assert.equal(fixture.repository.getRun(started.runId).status, status);
    assertReleased(fixture, started);
    assert.equal(fixture.runtime.activeRunLifecycle.readPendingInterrupts(started.runId), undefined);
    release.resolve();
    if (cancelling) assert.equal((await cancelling).cancelled, true);
    await notified.promise;
    assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, status);
    assertReleased(fixture, started);
  } finally {release.resolve(); await cancelling; await fixture.close();}
}, {numRuns: 30});

asyncProperty(['a79943a'], 'completion commits and releases telemetry before fallible pilot followups for generated answers', [
  identifier, text, fc.boolean()
], async (value, answer, throws) => {
  let followups = 0, observed;
  const finished = Promise.withResolvers();
  const fixture = open({execute({run}) {
    fixture.runtime.options.pilot = {recordOutcome(input) {
      followups++;
      // Check outside the best-effort callback so its error containment cannot swallow assertions.
      observed = {input, active: fixture.runtime.getActiveRun({threadId: run.threadId}),
        telemetry: fixture.runtime.runTelemetry.has(run.id), status: fixture.repository.getRun(run.id).status};
      if (throws) throw new Error(`pilot_fault:${value}`);
    }};
    return completed(`Answer ${value}: ${answer}`);
  }});
  fixture.eventBus.subscribe('agent.run.completed', event => finished.resolve(event.payload));
  try {
    const started = await fixture.runtime.startRun({input: `Complete ${value}`, mode: 'chat', taskSource: 'workbench'});
    assert.equal((await finished.promise).assistantMessage, `Answer ${value}: ${answer}`);
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    assert.equal(followups, 1);
    assert.equal(observed.input.runId, started.runId); assert.equal(observed.input.status, 'completed');
    assert.equal(observed.active, null); assert.equal(observed.telemetry, false); assert.equal(observed.status, 'completed');
    assertReleased(fixture, started);
    assert.equal(fixture.repository.getRun(started.runId).status, 'completed');
  } finally {await fixture.close();}
}, {numRuns: 24});

asyncProperty(['d182c7d'], 'scheduled transition and execution faults release memory while retaining recoverable rows if storage also fails', [
  fc.constantFrom('transition', 'execution'), fc.boolean(), identifier
], async (stage, storageUnavailable, value) => {
  const fixture = open({execute() {assert.fail('faulted dispatch must never call the executor');}}), entered = Promise.withResolvers();
  if (stage === 'transition') fixture.repository.beginRunExecution = () => {
    entered.resolve(); throw Object.assign(new Error(`database is locked:${value}`), {code: 'SQLITE_BUSY'});
  };
  else fixture.runtime.executeRunInContext = async () => {entered.resolve(); throw new Error(`unexpected_execution:${value}`);};
  if (storageUnavailable) fixture.repository.failRunAtomically = () => {throw new Error(`storage unavailable:${value}`);};
  try {
    const started = await fixture.runtime.startRun({input: `Fail safely ${value}`, mode: 'chat', taskSource: 'workbench'});
    await entered.promise;
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    assertReleased(fixture, started);
    assert.equal(fixture.repository.getRun(started.runId).status, storageUnavailable ? (stage === 'transition' ? 'dispatch_pending' : 'running') : 'failed');
    if (storageUnavailable) {
      fixture.repository.reconcileStartupRuns();
      assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
    } else assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'failed');
  } finally {await fixture.close();}
}, {numRuns: 24});

asyncProperty(['7d94522'], 'pre-dispatch reservation faults never invoke generated external calls and remain retryable after restart', [
  identifier, identifier, text, fc.boolean()
], async (toolName, callId, payload, cleanupThrows) => {
  let dispatches = 0;
  const fixture = open({async execute({run}) {
    fixture.store.markStarted = () => {throw new Error('start unavailable');};
    if (cleanupThrows) fixture.store.abandonReservation = () => {throw new Error('cleanup unavailable');};
    const middleware = api.createToolEffectIdempotencyMiddleware({runId: run.id, threadId: run.threadId, store: fixture.store,
      capabilityManifest: {tools: [{modelVisibleName: toolName, canonicalIdentity: `external.${toolName}`, toolVersion: 'v1',
        idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
    await middleware.wrapToolCall({toolCall: {name: toolName, id: callId, args: {payload}}, runtime: {
      configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}
    }}, async () => {dispatches++; assert.fail('an unstarted external call cannot execute');});
  }});
  const settled = Promise.withResolvers();
  fixture.eventBus.subscribe('agent.run.failed', () => settled.resolve());
  try {
    const started = await fixture.runtime.startRun({input: `Publish ${toolName}`, mode: 'chat', taskSource: 'workbench', enabledCapabilities: {mcpServers: [], skills: []}});
    await settled.promise;
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    assert.equal(dispatches, 0); assertReleased(fixture, started);
    assert.equal(fixture.repository.getRun(started.runId).status, cleanupThrows ? 'interrupted' : 'failed');
    assert.equal(fixture.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'failed_retryable');
    fixture.store.markRestartedUnknown(started.runId);
    assert.equal(fixture.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'failed_retryable');
    if (cleanupThrows) assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).acceptanceReport.checkpointResumeAvailable, true);
  } finally {await fixture.close();}
}, {numRuns: 24});

asyncProperty(['932ebec'], 'live uncertain writes interrupt both successful and failing executions then reconcile by evidence without rewriting', [
  identifier, text, fc.boolean()
], async (filename, content, returnedSuccess) => {
  const root = await mkdtemp(join(directory, 'unknown-')), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const virtualPath = `/${filename}.txt`, file = join(workspace, `${filename}.txt`);
  let operation;
  const fixture = open({async execute({run}) {
    operation = {runId: run.id, threadId: run.threadId, executionPath: 'main', checkpointId: 'checkpoint',
      toolCallId: 'write-once', toolName: 'write_file', canonicalToolIdentity: 'builtin:write_file', toolVersion: 'v1',
      args: {file_path: virtualPath, content}, effectClass: 'workspace_mutation', reconcileStrategy: 'retry_safe'};
    const {lease} = fixture.store.beginOperation(operation); fixture.store.markStarted(lease);
    const context = api.createCapabilityOperationContext({...lease, recordReceipt: receipt => fixture.store.recordReceipt(lease, receipt)});
    const backend = new api.AtomicFilesystemBackend({rootDir: workspace, virtualMode: true});
    assert.equal((await api.runWithCapabilityOperationContext(context, () => backend.write(virtualPath, content))).error, undefined);
    fixture.store.finishUnknown(lease, new Error('response lost'));
    if (!returnedSuccess) throw new Error('response lost');
    return completed(`Wrote ${filename}`);
  }});
  const settled = Promise.withResolvers();
  fixture.eventBus.subscribe('agent.run.failed', () => settled.resolve());
  fixture.eventBus.subscribe('agent.run.completed', () => settled.resolve());
  try {
    const started = await fixture.runtime.startRun({input: `Write ${filename}`, mode: 'chat', taskSource: 'workbench', workspacePath: workspace,
      enabledCapabilities: {mcpServers: [], skills: []}});
    await settled.promise;
    assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
    assertReleased(fixture, started);
    assert.equal(fixture.repository.taskContracts.readHandoff(started.runId).reason, 'effect_reconciliation');
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    await assert.rejects(fixture.runtime.resumeRun({kind: 'checkpoint', ...started}), /checkpoint_resume_unavailable/);
    const before = await stat(file);
    const result = await fixture.runtime.reconcileRunEffects(started);
    assert.equal(result.canResume, true); assert.equal(result.resolved[0].outcome, 'applied');
    assert.equal(fixture.store.beginOperation(operation).kind, 'replay');
    assert.equal((await stat(file)).ino, before.ino);
    assert.equal(await readFile(file, 'utf8'), content);
    assert.deepEqual(fixture.repository.taskContracts.readHandoff(started.runId).pendingEffects, []);
  } finally {await fixture.close(); await rm(root, {recursive: true, force: true});}
}, {numRuns: 24});
