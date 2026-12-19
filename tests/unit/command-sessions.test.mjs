import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, realpath, rm, stat, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {ToolMessage} from '@langchain/core/messages';

let directory, api, sequence = 0;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/command-sessions-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './src/main/services/deep-agent/command-sessions';
    export {createAgentDeepAgentExecutor} from './src/main/plugins/agent/deep-agent-executor';
    export {setHarnessFactory} from 'command-executor-fixture';
    export * from './src/main/services/deep-agent/command-session-store';
    export * from './src/main/services/deep-agent/command-tool';
    export * from './src/main/services/deep-agent/prepared-tool-effect';
    export * from './src/main/services/deep-agent/tool-effect-store';
    export * from './src/main/services/deep-agent/tool-effect-idempotency';
    export {drainToolEffectExecutions} from './src/main/services/deep-agent/tool-effect-execution-scope';
    export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', logLevel: 'silent', plugins: [{name: 'command-executor-boundary', setup(build) {
      build.onResolve({filter: /^(\.\/run-harness|command-executor-fixture)$/}, () => ({path: 'harness', namespace: 'command-fixture'}));
      build.onResolve({filter: /stable-agent-stream$/}, args => /deep-agent-executor\.ts$/.test(args.importer) ? {path: 'stream', namespace: 'command-fixture'} : undefined);
      build.onLoad({filter: /.*/, namespace: 'command-fixture'}, ({path}) => ({contents: path === 'harness'
        ? 'let factory; export const setHarnessFactory = value => {factory = value;}; export const buildRunHarness = (...args) => factory(...args);'
        : 'export const adaptDeepAgentStream = value => value;'}));
    }}]});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});
function deferred() {let resolve, reject; const promise = new Promise((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};}
function policy(name, effectClass = 'none') {
  return {canonicalIdentity: `builtin:${name}`, modelVisibleName: name, resourceScope: 'workspace', effectClass,
    toolVersion: 'roc-command-session-v2', provenance: {kind: 'builtin', source: 'roc'}, executionScopes: ['main', 'subagent'],
    riskLevel: 'low', approvalPolicy: {kind: 'none'}, idempotencyStrategy: 'none', reconcileStrategy: 'none'};
}
async function fixture(t) {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON'); api.applyAgentDatabaseSchema(db);
  const runId = `run-${++sequence}`, threadId = `thread-${sequence}`;
  db.prepare("INSERT INTO agent_threads (id,kind,title,goal,status,created_at,updated_at) VALUES (?,'chat','fixture','fixture','active','now','now')").run(threadId);
  db.prepare("INSERT INTO agent_runs (id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json) VALUES (?,?,1,'fixture','running','now','{}')").run(runId, threadId);
  const workspace = join(directory, runId); await mkdir(workspace);
  const path = await realpath(workspace), identity = await stat(path);
  const owner = {runId, threadId, executionPath: 'main', manifestHash: 'a'.repeat(64), workspacePath: path, workspaceDev: String(identity.dev), workspaceIno: String(identity.ino)};
  const manifest = {manifestHash: owner.manifestHash, tools: [policy('execute', 'isolated_execution'), policy('read_command'), policy('cancel_command', 'external_call'), policy('other', 'workspace_mutation')]};
  const effects = new api.AgentToolEffectStore(db), sessions = new api.CommandSessionStore(db), controller = new AbortController();
  const options = {owner, executionPath: () => 'main', manifest, effects, sessions, signal: controller.signal};
  const manager = new api.CommandSessions(options);
  const prepared = api.createPreparedToolEffectMiddleware();
  const observations = [];
  const admission = api.createToolAdmissionMiddleware({runId, maxConcurrent: 1, manifest, workspacePath: path, workspaceHash: 'workspace',
    workspaceIdentity: {path, dev: owner.workspaceDev, ino: owner.workspaceIno}, researchProjectId: null, toolEffectStore: effects,
    observeAdmission: value => observations.push(value)});
  const invoke = (name, fn, args = {}) => prepared.wrapToolCall({toolCall: {name, id: `${name}-${sequence}`, args}, runtime: {signal: controller.signal}}, req => admission.wrapToolCall(req, fn));
  t.after(async () => {controller.abort(); await api.drainToolEffectExecutions(effects, runId); db.close();});
  return {db, options, manager, invoke, observations, controller, owner, effects, sessions};
}
function start(f, completion, overrides = {}) {
  return f.invoke('execute', () => f.manager.start({command: 'printf done', toolCallId: 'call-1', profile: 'isolated_write', wait: 'started',
    prepare: async () => async () => completion.promise, ...overrides}));
}
function result(f) {return {command: 'printf done', cwd: f.owner.workspacePath, output: 'done', exitCode: 0, usedRtk: false};}

test('acceptance retains resource and run slot until actual completion; controls remain reachable', async t => {
  const f = await fixture(t), completion = deferred(); t.after(() => completion.resolve(result(f)));
  const session = await start(f, completion);
  assert.equal(session.state, 'running'); assert.equal(session.effectOutcome, 'pending');
  assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'in_progress');
  assert.equal(f.observations.length, 0);
  let otherStarted = false;
  const other = f.invoke('other', async () => {otherStarted = true; return 'other';});
  await nextTurn(); assert.equal(otherStarted, false);
  assert.equal((await f.invoke('read_command', () => f.manager.read({sessionId: session.sessionId, wait: false}))).state, 'running');
  const waited = f.invoke('read_command', () => f.manager.read({sessionId: session.sessionId, wait: true}));
  completion.resolve(result(f));
  assert.deepEqual((await waited).result, result(f)); await other;
  assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'succeeded');
  assert.equal(f.observations.length, 2);
});

test('same call reads its session without preparing or executing again; changed input refuses', async t => {
  const f = await fixture(t), completion = deferred(); t.after(() => completion.resolve(result(f)));
  const first = await start(f, completion);
  let preparations = 0;
  const request = {command: 'printf done', toolCallId: 'call-1', profile: 'isolated_write', wait: 'started', prepare: async () => {preparations++; throw new Error('unexpected');}};
  assert.equal((await f.manager.start(request)).sessionId, first.sessionId);
  await assert.rejects(f.manager.start({...request, command: 'printf changed'}), /command_session_input_changed/);
  assert.equal(preparations, 0);
  completion.resolve(result(f)); await f.manager.read({sessionId: first.sessionId, wait: true});
});

test('cancel is a persisted request, cannot release lease before actual termination, and leaves unknown effects fenced', async t => {
  const f = await fixture(t), completion = deferred(); t.after(() => completion.resolve(result(f)));
  let signal;
  const session = await start(f, completion, {prepare: async () => async value => {signal = value; return completion.promise;}});
  const cancelled = await f.invoke('cancel_command', () => f.manager.cancel({sessionId: session.sessionId}));
  assert.equal(signal.aborted, true); assert.equal(cancelled.state, 'running'); assert.equal(cancelled.cancellationRequested, true);
  assert.equal(f.observations.length, 0);
  completion.reject(new Error('terminated after partial effects'));
  const ended = await f.manager.read({sessionId: session.sessionId, wait: true});
  assert.equal(ended.state, 'unknown'); assert.equal(ended.effectOutcome, 'unknown');
  assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
  await assert.rejects(start(f, deferred(), {toolCallId: 'new-call'}), /reconcil/i);
});

test('cancellation before dispatch retains a verified not-started tombstone without blocking run completion or replaying work', async t => {
  const f = await fixture(t);
  const create = f.sessions.create.bind(f.sessions);
  f.sessions.create = (...args) => {
    const value = create(...args);
    queueMicrotask(() => f.controller.abort(new Error('cancel-before-dispatch')));
    return value;
  };
  let dispatched = 0;
  const returned = await start(f, deferred(), {prepare: async () => async () => {dispatched++; return result(f);}});
  await api.drainToolEffectExecutions(f.effects, f.owner.runId);
  assert.equal(dispatched, 0);
  const row = f.db.prepare('SELECT id,operation_id FROM agent_command_sessions').get();
  const session = f.sessions.read(f.owner, row.id);
  assert.deepEqual(returned, session);
  assert.equal(f.db.prepare('SELECT status FROM agent_command_sessions WHERE id=?').pluck().get(row.id), 'not_started');
  assert.equal(session.state, 'not_started');
  assert.equal(session.effectOutcome, 'not_applied');
  assert.equal(session.result, undefined);
  assert.deepEqual(f.effects.readUnresolvedOperations(f.owner.runId, f.owner.threadId), []);
  await api.awaitCommandSessionsForRun(f.sessions, f.owner.runId);

  const restartedSignal = new AbortController().signal;
  const restored = new api.CommandSessions({...f.options, signal: restartedSignal, sessions: new api.CommandSessionStore(f.db)});
  const retry = {command: 'printf done', toolCallId: 'call-1', profile: 'isolated_write', wait: 'completion',
    prepare: async () => {assert.fail('replay must not prepare or dispatch the unstarted call');}};
  assert.deepEqual(await restored.start(retry), session);
  assert.deepEqual(await restored.read({sessionId: row.id, wait: true}), session);
  await assert.rejects(restored.start({...retry, command: 'printf changed'}), /command_session_input_changed/);
  const foreign = new api.CommandSessions({...f.options, signal: restartedSignal, executionPath: () => 'subagent/other'});
  await assert.rejects(foreign.read({sessionId: row.id, wait: false}), /owner_mismatch/);
  await assert.rejects(foreign.cancel({sessionId: row.id}), /owner_mismatch/);

  // An unknown session cannot become not_started merely because its effect is retryable.
  f.db.prepare("UPDATE agent_command_sessions SET status='unknown' WHERE id=?").run(row.id);
  assert.equal(f.sessions.read(f.owner, row.id).state, 'unknown');
  await assert.rejects(api.awaitCommandSessionsForRun(f.sessions, f.owner.runId), /reconcil/i);
  assert.equal(dispatched, 0);
});

test('not-started settlement requires the exact unstarted operation and rolls back both records on storage failure', async t => {
  const f = await fixture(t);
  const begin = id => {
    const operation = f.effects.beginOperation({runId: f.owner.runId, threadId: f.owner.threadId,
      executionPath: 'main/command-session', checkpointId: id, toolCallId: id, toolName: 'execute',
      canonicalToolIdentity: 'builtin:execute:command_execution', toolVersion: 'roc-command-session-v2',
      args: {command: 'printf done', cwd: f.owner.workspacePath, profile: 'isolated_write'},
      effectClass: 'isolated_execution', reconcileStrategy: 'manual_confirmation'});
    const lease = operation.lease;
    const session = f.sessions.create(f.owner, {toolCallId: id, operationId: lease.operationId, inputHash: 'a'.repeat(64),
      toolName: 'execute', profile: 'isolated_write'});
    return {lease, session};
  };
  const first = begin('reserved');
  assert.throws(() => f.sessions.notStarted(f.owner, first.session.sessionId, 'wrong-operation', () => {
    assert.fail('wrong binding cannot abandon a reservation');
  }), /not_started_unverified/);
  f.db.exec("CREATE TRIGGER reject_not_started BEFORE UPDATE OF status ON agent_command_sessions WHEN NEW.status='not_started' BEGIN SELECT RAISE(ABORT,'fixture-storage-fault'); END");
  const abandon = () => f.effects.abandonReservation(first.lease, new Error('cancelled'));
  assert.throws(() => f.sessions.notStarted(f.owner, first.session.sessionId, first.lease.operationId, abandon), /fixture-storage-fault/);
  assert.equal(f.effects.readState(first.lease).status, 'reserved');
  assert.equal(f.sessions.read(f.owner, first.session.sessionId).state, 'running');
  f.db.exec('DROP TRIGGER reject_not_started');
  assert.equal(f.sessions.notStarted(f.owner, first.session.sessionId, first.lease.operationId, abandon).state, 'not_started');

  const second = begin('started');
  f.effects.markStarted(second.lease);
  assert.throws(() => f.sessions.notStarted(f.owner, second.session.sessionId, second.lease.operationId,
    () => f.effects.abandonReservation(second.lease, new Error('cancelled'))), /not_started_unverified/);
  assert.equal(f.effects.readState(second.lease).status, 'in_progress');
  assert.equal(f.sessions.read(f.owner, second.session.sessionId).state, 'running');
});

test('session owner, original frozen profile and workspace inode are checked for reads and cancellation', async t => {
  const f = await fixture(t), completion = deferred(); t.after(() => completion.resolve(result(f)));
  const session = await start(f, completion); completion.resolve(result(f)); await f.manager.read({sessionId: session.sessionId, wait: true});
  const foreign = new api.CommandSessions({...f.options, owner: {...f.owner, runId: 'other-run'}});
  await assert.rejects(foreign.read({sessionId: session.sessionId, wait: false}), /owner_mismatch/);
  await assert.rejects(foreign.cancel({sessionId: session.sessionId}), /owner_mismatch/);
  const sibling = new api.CommandSessions({...f.options, executionPath: () => 'subagent/sibling'});
  await assert.rejects(sibling.read({sessionId: session.sessionId, wait: false}), /owner_mismatch/);
  await assert.rejects(sibling.cancel({sessionId: session.sessionId}), /owner_mismatch/);
  const denied = new api.CommandSessions({...f.options, manifest: {...f.options.manifest, tools: f.options.manifest.tools.filter(tool => tool.modelVisibleName !== 'execute')}});
  await assert.rejects(denied.cancel({sessionId: session.sessionId}), /profile_not_authorized/);
  await rename(f.owner.workspacePath, `${f.owner.workspacePath}-old`); await mkdir(f.owner.workspacePath);
  await assert.rejects(f.manager.read({sessionId: session.sessionId, wait: false}), /workspace_changed/);
});

test('startup marks unfinished sessions unknown and never adopts a PID or reexecutes the call', async t => {
  const f = await fixture(t);
  const hash = api.hashToolInput({command: 'printf done', cwd: f.owner.workspacePath, profile: 'isolated_write'});
  const session = f.sessions.create(f.owner, {toolCallId: 'call-1', operationId: 'interrupted', inputHash: hash, toolName: 'execute', profile: 'isolated_write'});
  assert.equal(f.sessions.reconcileStartup(), 1);
  const restored = new api.CommandSessions({...f.options, sessions: new api.CommandSessionStore(f.db)});
  let dispatched = false;
  const value = await restored.start({command: 'printf done', toolCallId: 'call-1', profile: 'isolated_write', wait: 'started', prepare: async () => {dispatched = true; throw new Error('unexpected');}});
  assert.equal(value.sessionId, session.sessionId); assert.equal(value.state, 'unknown'); assert.equal(dispatched, false);
});

test('failed finalization is reconciliation-required, never successful completion', async t => {
  const f = await fixture(t), completion = deferred(); t.after(() => completion.resolve(result(f)));
  const session = await start(f, completion);
  f.effects.finishSuccess = () => {throw new Error('acknowledgement lost');};
  completion.resolve(result(f));
  await assert.rejects(f.manager.read({sessionId: session.sessionId, wait: true}), /reconcil/i);
  assert.equal(f.sessions.read(f.owner, session.sessionId).state, 'unknown');
  assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
});

for (const [profile, name] of [
  ['isolated_write', 'execute'], ['isolated_read', 'run_isolated_read_command'], ['trusted_host', 'run_trusted_host_command']
]) test(`${name} binds the profile and isolates concurrent command receipts`, async () => {
  const calls = [];
  const execute = api.createRocCommandTool({executeAgentCommand: async input => {
    calls.push(input);
    return {sessionId: input.toolCallId, profile: input.profile, state: 'running',
      effectOutcome: 'pending', cancellationRequested: false};
  }}, profile);
  assert.equal(execute.name, name);
  const invoke = (id, command, toolCallId = id) => execute.invoke({type: 'tool_call', name, id,
    args: {command, cwd: id}}, {toolCallId});
  const results = await Promise.all(['one', 'two'].map(id => invoke(id, 'printf ok')));
  assert.deepEqual(results.map(message => JSON.parse(message.content).sessionId), ['one', 'two']);
  await assert.rejects(invoke('denied', 'rm file.txt'));
  await assert.rejects(invoke('wrong', 'printf ok', 'other'), /command_call_mismatch/);
  await assert.rejects(execute.invoke({command: 'printf ok'}), /command_call_mismatch/);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.toolCallId, call.cwd);
    assert.equal(call.wait, 'completion');
    assert.equal(call.profile, profile);
  }
});

test('model commands always await completion and reject wait or timeout overrides', () => {
  const adapter = {executeAgentCommand: async input => input};
  const current = api.createRocCommandTool(adapter, 'isolated_write');
  assert.deepEqual(current.schema.parse({command: 'printf ok'}), {command: 'printf ok'});
  assert.equal(current.schema.safeParse({command: 'printf ok', timeout: 1}).success, false);
  assert.equal(current.schema.safeParse({command: 'printf ok', wait: 'started'}).success, false);
});


test('executor publishes completed only after accepted commands finish, and rejects an unknown command outcome', async t => {
  for (const cancel of [false, true]) {
    const f = await fixture(t), completion = deferred();
    t.after(() => completion.resolve(result(f)));
    await start(f, completion, {prepare: async () => async signal => {
      signal.addEventListener('abort', () => completion.reject(new Error('terminated')), {once: true});
      return completion.promise;
    }});
    api.setHarnessFactory(async () => ({kind: 'ready', callbacks: [], workspaceHash: 'workspace', source: 'chat',
      agent: {stream: async () => ({events: (async function* () {})(), output: Promise.resolve('Command accepted.')})}}));
    const executor = api.createAgentDeepAgentExecutor({toolEffectStore: f.effects, executionGrantBroker: {commandSessions: f.sessions},
      capabilities: {invoke: async () => undefined}});
    const execution = executor.execute({abortSignal: f.controller.signal, run: {id: f.owner.runId, threadId: f.owner.threadId, userInput: 'Fixture'},
      snapshot: {mode: 'chat', capabilityManifest: {resolvedCapabilities: {mcpServers: []}}}, modelHandle: {providerId: 'fixture', modelId: 'fixture'},
      observeModelUsage: () => {}});
    let settled = false;
    const consumed = (async () => {for await (const _event of execution.events) {} settled = true;})();
    const consumedResult = Promise.allSettled([consumed, execution.outcome]);
    await nextTurn(); assert.equal(settled, false);
    if (cancel) f.controller.abort(); else completion.resolve(result(f));
    const [events, outcome] = await consumedResult;
    if (cancel) {assert.equal(events.status, 'rejected'); assert.equal(outcome.status, 'rejected');}
    else {assert.equal(events.status, 'fulfilled'); assert.equal(outcome.status, 'fulfilled'); assert.equal(outcome.value.status, 'completed');}
  }
});

test('prepared execution scope derives main and child owners from trusted runtime identity and refuses missing identity', async () => {
  assert.throws(() => api.requirePreparedToolExecutionPath(), /execution_identity_missing/);
  const prepared = api.createPreparedToolEffectMiddleware();
  for (const [configurable, expected] of [
    [{checkpoint_ns: 'tools:call', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}, 'main'],
    [{checkpoint_ns: 'child:a|tools:call', checkpoint_map: {'child:a': 'checkpoint'}, ls_agent_type: 'subagent'}, 'subagent/child:a']
  ]) {
    const request = {toolCall: {name: 'read_command', id: 'id', args: {}}, runtime: {configurable}};
    await prepared.wrapToolCall(request, async () => {assert.equal(api.requirePreparedToolExecutionPath(), expected);});
  }
});


test('outer launch receipt is replayable while separate command effect remains in progress', async t => {
  const f = await fixture(t), completion = deferred(); t.after(() => completion.resolve(result(f)));
  const manifest = {...f.options.manifest, tools: f.options.manifest.tools.map(tool => tool.modelVisibleName === 'execute'
    ? {...tool, idempotencyStrategy: 'tool_call', reconcileStrategy: 'manual_confirmation'} : tool)};
  const idempotency = api.createToolEffectIdempotencyMiddleware({runId: f.owner.runId, threadId: f.owner.threadId, store: f.effects, capabilityManifest: manifest});
  const request = {toolCall: {name: 'execute', id: 'launch-call', args: {command: 'printf done', wait: 'started'}},
    runtime: {configurable: {checkpoint_ns: 'tools:launch', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
  let dispatched = 0;
  const launch = await f.invoke('execute', () => idempotency.wrapToolCall(request, async () => {
    const session = await f.manager.start({command: 'printf done', toolCallId: 'launch-call', profile: 'isolated_write', wait: 'started',
      prepare: async () => async () => {dispatched++; return completion.promise;}});
    return new ToolMessage({tool_call_id: 'launch-call', name: 'execute', content: JSON.stringify(session)});
  }));
  const rows = f.db.prepare('SELECT execution_path,status,receipt_json FROM agent_tool_effects ORDER BY execution_path').all();
  assert.equal(rows.find(row => row.execution_path === 'main').status, 'succeeded');
  assert.equal(rows.find(row => row.execution_path === 'main/command-session').status, 'in_progress');
  assert.equal(JSON.parse(rows.find(row => row.execution_path === 'main').receipt_json).capabilityName, 'command.session.accept');
  const replay = await idempotency.wrapToolCall(request, () => {throw new Error('launch replayed');});
  assert.equal(replay.content, launch.content); assert.equal(dispatched, 1);
  completion.resolve(result(f));
  const session = JSON.parse(launch.content);
  assert.equal((await f.manager.read({sessionId: session.sessionId, wait: true})).state, 'completed');
});

test('an unstarted command settles the launch without an unknown effect and replays its terminal receipt', async t => {
  const f = await fixture(t);
  const create = f.sessions.create.bind(f.sessions);
  f.sessions.create = (...args) => {
    const session = create(...args);
    queueMicrotask(() => f.controller.abort(new Error('cancel-before-dispatch')));
    return session;
  };
  const manifest = {...f.options.manifest, tools: f.options.manifest.tools.map(tool => tool.modelVisibleName === 'execute'
    ? {...tool, idempotencyStrategy: 'tool_call', reconcileStrategy: 'manual_confirmation'} : tool)};
  const idempotency = api.createToolEffectIdempotencyMiddleware({runId: f.owner.runId, threadId: f.owner.threadId,
    store: f.effects, capabilityManifest: manifest});
  const request = {toolCall: {name: 'execute', id: 'launch-call', args: {command: 'printf done', wait: 'started'}},
    runtime: {configurable: {checkpoint_ns: 'tools:launch', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
  const launch = await f.invoke('execute', () => idempotency.wrapToolCall(request, async () => {
    const session = await f.manager.start({command: 'printf done', toolCallId: 'launch-call', profile: 'isolated_write', wait: 'started',
      prepare: async () => async () => assert.fail('cancelled reservation cannot dispatch')});
    return new ToolMessage({tool_call_id: 'launch-call', name: 'execute', content: JSON.stringify(session)});
  }));
  assert.equal(JSON.parse(launch.content).state, 'not_started');
  assert.deepEqual(f.effects.readUnresolvedOperations(f.owner.runId, f.owner.threadId), []);
  await api.awaitCommandSessionsForRun(f.sessions, f.owner.runId);
  const replay = await idempotency.wrapToolCall(request, () => assert.fail('terminal launch cannot dispatch again'));
  assert.equal(replay.content, launch.content);
});

test('validated effect reconciliation releases the run completion gate without fabricating command output or reexecution', async t => {
  for (const outcome of ['applied', 'not_applied']) {
    const f = await fixture(t), completion = deferred();
    const session = await start(f, completion);
    completion.reject(new Error('interrupted'));
    assert.equal((await f.manager.read({sessionId: session.sessionId, wait: true})).state, 'unknown');
    await assert.rejects(api.awaitCommandSessionsForRun(f.sessions, f.owner.runId), /reconcil/i);
    const [operation] = f.effects.readUnresolvedOperations(f.owner.runId, f.owner.threadId);
    f.effects.reconcile({operation: {...operation, canonicalToolIdentity: operation.canonicalToolIdentity, toolVersion: operation.toolVersion,
      args: {command: 'printf done', cwd: f.owner.workspacePath, profile: 'isolated_write'}, reconcileStrategy: 'manual_confirmation'}, expectedLeaseGeneration: operation.state.leaseGeneration,
      receipt: {schemaVersion: 1, kind: 'resolution', source: 'operator', outcome, operationId: operation.state.operationId,
        reference: 'manual-verification', evidenceHash: api.hashToolInput({verified: true}), recordedAt: new Date().toISOString()},
      ...(outcome === 'applied' ? {result: {verified: true}} : {})});
    await api.awaitCommandSessionsForRun(f.sessions, f.owner.runId);
    const restored = await f.manager.read({sessionId: session.sessionId, wait: false});
    assert.equal(restored.state, 'unknown'); assert.equal(restored.result, undefined);
    assert.equal(restored.effectOutcome, 'reconciled'); assert.equal(restored.resolution.outcome, outcome);
    f.db.prepare("UPDATE agent_tool_effects SET receipt_json='{}' WHERE operation_id=?").run(operation.state.operationId);
    await assert.rejects(api.awaitCommandSessionsForRun(f.sessions, f.owner.runId), /reconcil/i);
  }
});
