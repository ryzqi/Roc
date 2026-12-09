import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, realpath, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {build} from 'esbuild';
import {ToolMessage} from '@langchain/core/messages';
import {tool} from '@langchain/core/tools';
// Initialize the real runnable AsyncLocalStorage; without this signal inheritance is mocked.
import '@langchain/langgraph';
import {z} from 'zod';

let directory, api, sequence = 0;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/prepared-tool-effect-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './src/main/services/deep-agent/prepared-tool-effect';
    export {drainToolEffectExecutions} from './src/main/services/deep-agent/tool-effect-execution-scope';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}

function policy(name, effectClass = 'none', resourceScope = 'memory') {
  return {canonicalIdentity: `memory:${name}`, modelVisibleName: name, resourceScope, effectClass,
    toolVersion: 'fixture-v1', provenance: {kind: 'builtin', source: 'roc'}, executionScopes: ['main', 'subagent'],
    riskLevel: 'low', approvalPolicy: {kind: 'none'}, idempotencyStrategy: 'none', reconcileStrategy: 'none'};
}

function fixture(overrides = {}) {
  // Only the existing scope's WeakMap identity is used; no effect-store writes are expected.
  const store = {}, controller = new AbortController(), observations = [];
  const options = {runId: `prepared-run-${++sequence}`, maxConcurrent: 1,
    manifest: {tools: [policy('batch'), policy('read'), policy('write', 'workspace_mutation'),
      policy('independent_read', 'none', 'network')]},
    workspaceHash: null, workspacePath: null, workspaceIdentity: null, researchProjectId: null,
    toolEffectStore: store, observeAdmission: value => observations.push(value), ...overrides};
  const prepared = api.createPreparedToolEffectMiddleware();
  const admission = api.createToolAdmissionMiddleware(options);
  return {options, controller, observations,
    invoke(name, handler, {signal = controller.signal, id = `${options.runId}:${name}`, actualTool} = {}) {
      const request = {toolCall: {name, args: {}, id, type: 'tool_call'}, tool: actualTool, runtime: {signal}};
      return prepared.wrapToolCall(request, value => admission.wrapToolCall(value, handler));
    },
    drain: () => api.drainToolEffectExecutions(options.toolEffectStore ?? store, options.runId)};
}

function message(content = 'done') {
  return new ToolMessage({content, tool_call_id: 'call'});
}

test('registration outside admission or without run tracking never starts a read', async () => {
  let starts = 0;
  const start = async () => {starts++;};
  await assert.rejects(api.registerPendingRead(start), /tool_admission_lease_missing/);
  const f = fixture({toolEffectStore: undefined});
  await assert.rejects(f.invoke('batch', () => api.registerPendingRead(start)), /tool_admission_execution_scope_missing/);
  assert.equal(starts, 0);
  assert.equal(f.observations.length, 1);
  assert.equal((await f.invoke('read', () => message())).content, 'done');
});

test('ordinary success and errors release before returning, and task keeps its bypass', async () => {
  for (const tracked of [false, true]) {
    const f = fixture(tracked ? {} : {toolEffectStore: undefined});
    const result = message();
    assert.equal(await f.invoke('read', () => result), result);
    assert.equal(f.observations.length, 1);
    const error = new Error('handler failed');
    await assert.rejects(f.invoke('read', () => {throw error;}), actual => actual === error);
    assert.equal(f.observations.length, 2);
    assert.equal(await f.invoke('task', () => result), result);
    assert.equal(f.observations.length, 2);
    await f.drain();
  }
});

test('registered reads preserve values, async rejection and synchronous failure', async () => {
  const f = fixture(), failure = new Error('read failed'), value = {source: 'actual read'};
  const result = await f.invoke('batch', async () => {
    assert.equal(await api.registerPendingRead(async () => value), value);
    await assert.rejects(api.registerPendingRead(async () => {throw failure;}), actual => actual === failure);
    await assert.rejects(api.registerPendingRead(() => {throw failure;}), actual => actual === failure);
    return message();
  });
  assert.equal(result.content, 'done');
  assert.equal(f.observations.length, 1);
  await f.drain();
});

test('partial results retain both resources and the slot until every read settles, releasing once', async t => {
  const f = fixture(), writer = fixture(), first = deferred(), second = deferred();
  t.after(() => {first.resolve(); second.resolve();});
  const result = await f.invoke('batch', () => {
    void api.registerPendingRead(() => first.promise);
    void api.registerPendingRead(() => second.promise);
    return message('partial');
  });
  assert.equal(result.content, 'partial');
  assert.equal(f.observations.length, 0);
  let slotAdmitted = false, writerAdmitted = false, drained = false;
  // Network read has no resource conflict: only the retained per-run slot blocks it.
  const next = f.invoke('independent_read', () => {slotAdmitted = true; return message();});
  const write = writer.invoke('write', () => {writerAdmitted = true; return message();});
  const drain = f.drain().then(() => {drained = true;});
  await nextTurn();
  assert.deepEqual([slotAdmitted, writerAdmitted, drained], [false, false, false]);
  first.resolve('first complete');
  await nextTurn();
  assert.deepEqual([slotAdmitted, writerAdmitted, drained], [false, false, false]);
  assert.equal(f.observations.length, 0);
  // A late rejection is observed even when the partial-result caller no longer awaits it.
  second.reject(new Error('late backend error'));
  await Promise.all([next, write, drain]);
  await writer.drain();
  assert.deepEqual([slotAdmitted, writerAdmitted, drained], [true, true, true]);
  assert.equal(f.observations.filter(value => value.toolCallId.endsWith(':batch')).length, 1);
  assert.equal(f.observations.length, 2);
  assert.equal(writer.observations.length, 1);
  assert.ok([...f.observations, ...writer.observations].every(value => value.status === 'released'));
});

test('synchronous handler failure closes registration before a queued thunk starts', async () => {
  const f = fixture();
  const error = new Error('batch stopped waiting');
  let starts = 0, read;
  await assert.rejects(f.invoke('batch', () => {
    read = api.registerPendingRead(async () => {starts++;});
    throw error;
  }), actual => actual === error);
  await assert.rejects(read, /tool_admission_lease_closed/);
  await f.drain();
  assert.equal(starts, 0);
  assert.equal(f.observations.length, 1);
});

test('a batch error after dispatch retains the lease until the underlying read finishes', async t => {
  const f = fixture(), writer = fixture(), read = deferred(), started = deferred();
  t.after(() => read.resolve());
  const error = new Error('batch stopped waiting');
  await assert.rejects(f.invoke('batch', async () => {
    void api.registerPendingRead(() => {started.resolve(); return read.promise;});
    await started.promise;
    throw error;
  }), actual => actual === error);
  let written = false, drained = false;
  const write = writer.invoke('write', () => {written = true; return message();});
  const drain = f.drain().then(() => {drained = true;});
  await nextTurn();
  assert.deepEqual([written, drained, f.observations.length], [false, false, 0]);
  read.reject(new Error('late failure'));
  await Promise.all([write, drain]);
  assert.equal(f.observations.length, 1);
  await writer.drain();
});

test('drain tracks a late handler before it registers any reads', async t => {
  const f = fixture(), entered = deferred(), continueHandler = deferred(), read = deferred();
  t.after(() => {continueHandler.resolve(); read.resolve();});
  let drained = false;
  const response = f.invoke('batch', async () => {
    entered.resolve();
    await continueHandler.promise;
    void api.registerPendingRead(() => read.promise);
    return message('partial');
  });
  await entered.promise;
  const drain = f.drain().then(() => {drained = true;});
  await nextTurn();
  assert.equal(drained, false);
  continueHandler.resolve();
  assert.equal((await response).content, 'partial');
  await nextTurn();
  assert.equal(drained, false);
  read.resolve();
  await drain;
  assert.equal(f.observations.length, 1);
});

test('queued admission joins run tracking before its handler can execute', async t => {
  const f = fixture(), first = deferred(), second = deferred();
  t.after(() => {first.resolve(); second.resolve();});
  await f.invoke('batch', () => {
    void api.registerPendingRead(() => first.promise);
    return message('partial');
  });
  let started = false, drained = false;
  const queued = f.invoke('read', () => {
    started = true;
    void api.registerPendingRead(() => second.promise);
    return message('second partial');
  });
  const drain = f.drain().then(() => {drained = true;});
  await nextTurn();
  assert.deepEqual([started, drained], [false, false]);
  first.resolve();
  assert.equal((await queued).content, 'second partial');
  await nextTurn();
  assert.equal(drained, false);
  second.resolve();
  await drain;
  assert.equal(f.observations.length, 2);
});

test('async descendants cannot start reads after the registration window closes or lease releases', async t => {
  const f = fixture(), read = deferred(), during = deferred(), afterRelease = deferred();
  t.after(() => {read.resolve(); during.resolve(); afterRelease.resolve();});
  let starts = 0, lateDuring, lateAfter;
  const start = async () => {starts++;};
  await f.invoke('batch', () => {
    void api.registerPendingRead(() => read.promise);
    lateDuring = during.promise.then(() => api.registerPendingRead(start));
    lateAfter = afterRelease.promise.then(() => api.registerPendingRead(start));
    return message('partial');
  });
  during.resolve();
  await assert.rejects(lateDuring, /tool_admission_lease_closed/);
  assert.equal(f.observations.length, 0);
  read.resolve();
  await f.drain();
  afterRelease.resolve();
  await assert.rejects(lateAfter, /tool_admission_lease_closed/);
  assert.equal(starts, 0);
  assert.equal(f.observations.length, 1);
});

test('old middleware stays closed after drain removes the execution-scope map entry', async () => {
  const f = fixture();
  await f.drain();
  let starts = 0;
  await assert.rejects(f.invoke('read', () => {starts++; return message();}), /execution_stopped/);
  assert.equal(starts, 0);
  assert.equal(f.observations.length, 0);
});

test('root abort blocks new reads but does not unlock a non-cooperating ordinary handler', async t => {
  const f = fixture(), writer = fixture(), entered = deferred(), finish = deferred();
  t.after(() => finish.resolve());
  const error = new Error('root cancelled');
  let starts = 0, written = false, drained = false;
  const response = f.invoke('read', async request => {
    entered.resolve();
    await finish.promise;
    assert.equal(request.runtime.signal, f.controller.signal);
    await assert.rejects(api.registerPendingRead(async () => {starts++;}), actual => actual === error);
    return message();
  });
  await entered.promise;
  f.controller.abort(error);
  const drain = f.drain().then(() => {drained = true;});
  const write = writer.invoke('write', () => {written = true; return message();});
  await nextTurn();
  assert.deepEqual([written, drained, f.observations.length], [false, false, 0]);
  finish.resolve();
  await Promise.all([response, write, drain]);
  assert.equal(starts, 0);
  assert.equal(f.observations.length, 1);
  await writer.drain();
});

test('queued and already-aborted admissions leave no slot leaks or duplicate releases', async t => {
  const f = fixture(), read = deferred(), waiting = new AbortController();
  t.after(() => read.resolve());
  await f.invoke('batch', () => {
    void api.registerPendingRead(() => read.promise);
    return message('partial');
  });
  const error = new Error('cancel queued');
  let starts = 0;
  const cancelled = f.invoke('read', () => {starts++; return message();}, {signal: waiting.signal});
  await nextTurn();
  assert.equal(starts, 0);
  waiting.abort(error);
  await assert.rejects(cancelled, actual => actual === error);
  await assert.rejects(f.invoke('read', () => {starts++; return message();}, {signal: waiting.signal}), actual => actual === error);
  const next = f.invoke('read', () => {starts++; return message();});
  await nextTurn();
  assert.equal(starts, 0);
  read.resolve();
  await next;
  await f.drain();
  assert.equal(starts, 1);
  assert.equal(f.observations.filter(value => value.status === 'released').length, 2);
  assert.equal(f.observations.filter(value => value.status === 'cancelled').length, 2);
});

test('waiting for a conflicting resource does not occupy a run execution slot', async t => {
  const blocker = fixture(), f = fixture(), read = deferred();
  t.after(() => read.resolve());
  await blocker.invoke('batch', () => {
    void api.registerPendingRead(() => read.promise);
    return message('partial');
  });
  let written = false;
  const write = f.invoke('write', () => {written = true; return message();});
  await nextTurn();
  assert.equal(written, false);
  assert.equal((await f.invoke('independent_read', () => message('independent'))).content, 'independent');
  assert.equal(written, false);
  read.resolve();
  await write;
  await Promise.all([blocker.drain(), f.drain()]);
  assert.equal(written, true);
});

test('cancelling resource admission releases its slot without releasing the active lease', async t => {
  const blocker = fixture(), f = fixture(), read = deferred();
  t.after(() => read.resolve());
  await blocker.invoke('batch', () => {
    void api.registerPendingRead(() => read.promise);
    return message('partial');
  });
  let starts = 0;
  const cancelled = f.invoke('write', () => {starts++; return message();});
  await nextTurn();
  f.controller.abort(new Error('cancel resource wait'));
  await assert.rejects(cancelled, /cancel resource wait/);
  assert.equal(starts, 0);
  assert.equal(blocker.observations.length, 0);
  assert.deepEqual(f.observations.map(value => value.status), ['cancelled']);
  await f.invoke('independent_read', () => message(), {signal: new AbortController().signal});
  assert.deepEqual(f.observations.map(value => value.status), ['cancelled', 'released']);
  read.resolve();
  await Promise.all([blocker.drain(), f.drain()]);
  assert.equal(blocker.observations.length, 1);
});

test('manifest failures release the acquired slot without dispatch', async () => {
  const f = fixture();
  await assert.rejects(f.invoke('absent', () => assert.fail('must not dispatch')), /tool_admission_manifest_missing/);
  assert.equal((await f.invoke('read', () => message())).content, 'done');
  assert.equal(f.observations.length, 1);
  await f.drain();
});

test('LangChain wrapper abort returns early, while the real invoke promise retains lease and drain', async t => {
  const f = fixture(), writer = fixture(), backend = deferred(), entered = deferred(), late = deferred(), lateFinished = deferred();
  t.after(() => {backend.resolve(); late.resolve();});
  const inert = new AbortController();
  let handlerFinished = false, newReads = 0, childSignal, read, actualBatch;
  const child = tool(async (_input, config) => {
    childSignal = config.signal;
    entered.resolve();
    await backend.promise;
    assert.equal(f.controller.signal.aborted, true); // captured backend root signal is still cancelled
    handlerFinished = true;
    return 'underlying finished';
  }, {name: 'actual_read', description: 'Controlled backend read', schema: z.object({})});
  const batch = tool(async () => {
    // Omitting signal (including undefined) would inherit the outer abort race.
    read = api.registerPendingRead(() => child.invoke({}, {signal: inert.signal}));
    actualBatch = (async () => {
      await late.promise;
      await assert.rejects(api.registerPendingRead(async () => {newReads++;}), /tool_admission_lease_closed/);
      lateFinished.resolve();
      return await read;
    })();
    return await actualBatch;
  }, {name: 'batch', description: 'Controlled batch', schema: z.object({})});
  const response = f.invoke('batch', request => batch.invoke({}, {signal: request.runtime.signal}), {actualTool: batch});
  await entered.promise;
  f.controller.abort(new Error('root cancelled'));
  await assert.rejects(response);
  assert.equal(handlerFinished, false);
  assert.equal(childSignal, inert.signal);
  assert.equal(childSignal.aborted, false);
  let written = false, drained = false;
  const write = writer.invoke('write', () => {written = true; return message();});
  const drain = f.drain().then(() => {drained = true;});
  late.resolve();
  await lateFinished.promise;
  await nextTurn();
  assert.deepEqual([written, drained, newReads, f.observations.length], [false, false, 0, 0]);
  backend.resolve();
  assert.equal(await read, 'underlying finished');
  await Promise.all([actualBatch, write, drain]);
  assert.equal(handlerFinished, true);
  assert.equal(f.observations.length, 1);
  await writer.drain();
});

test('research memory admission retains the research, workspace and memory union for late reads', async t => {
  const workspace = join(directory, 'workspace');
  await mkdir(workspace);
  const path = await realpath(workspace), info = await stat(path);
  const options = {workspaceHash: 'workspace-hash', workspacePath: workspace,
    workspaceIdentity: {path, dev: String(info.dev), ino: String(info.ino)}, researchProjectId: 'project'};
  const f = fixture({...options, manifest: {tools: [{...policy('batch'), canonicalIdentity: 'research:batch'}]}});
  const writer = fixture({...options, manifest: {tools: [
    {...policy('write', 'workspace_mutation', 'app'), canonicalIdentity: 'research:write'}]}});
  const read = deferred();
  t.after(() => read.resolve());
  await f.invoke('batch', () => {
    void api.registerPendingRead(() => read.promise);
    return message('partial');
  });
  let written = false;
  const write = writer.invoke('write', () => {written = true; return message();});
  await nextTurn();
  assert.equal(written, false);
  assert.equal(f.observations.length, 0);
  read.resolve();
  await Promise.all([write, f.drain()]);
  assert.deepEqual(f.observations[0].resourceKinds, ['memory', 'research', 'workspace']);
  assert.equal(f.observations.length, 1);
  await writer.drain();
});
