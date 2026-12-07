import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const { AgentActiveRunLifecycle } = await importTypeScriptModule(
  'src/main/plugins/agent/active-run-lifecycle.ts',
  { platform: 'node', tempDir: resolve('.runtime/tmp') }
);

function createActivity() {
  let active = 0;
  let releases = 0;
  return {
    begin() {
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active -= 1;
        releases += 1;
      };
    },
    get active() {
      return active;
    },
    get releases() {
      return releases;
    }
  };
}

function activate(lifecycle, runId = 'run') {
  const abortController = new AbortController();
  lifecycle.activate({
    abortController,
    runId,
    request: {},
    threadId: 'thread'
  });
  return abortController;
}

test('shutdown aborts active runs before waiting for their pending work', async () => {
  const activity = createActivity();
  const lifecycle = new AgentActiveRunLifecycle(() => undefined, activity);
  const abortController = activate(lifecycle);
  let resolvePending;
  const pendingRun = new Promise(resolve => {
    resolvePending = resolve;
  });
  lifecycle.replacePendingInterrupts('run', [{ interruptId: 'approval' }]);
  lifecycle.trackPendingRun('run', pendingRun);

  let shutdownFinished = false;
  const shutdown = lifecycle.shutdown().then(() => {
    shutdownFinished = true;
  });

  assert.equal(abortController.signal.aborted, true);
  assert.equal(abortController.signal.reason.message, 'agent_runtime_shutdown');
  assert.equal(lifecycle.isActive('run'), false);
  assert.equal(shutdownFinished, false);
  assert.equal(lifecycle.readPendingInterrupts('run'), undefined);

  resolvePending();
  await shutdown;

  assert.equal(shutdownFinished, true);
  assert.equal(activity.active, 0);
  assert.equal(activity.releases, 1);
  assert.throws(() => activate(lifecycle, 'late-run'), /agent_runtime_shutting_down/);
});

test('shutdown cancels scheduled starts, is idempotent, and ignores later scheduling', async () => {
  const activity = createActivity();
  const lifecycle = new AgentActiveRunLifecycle(() => undefined, activity);
  let invoked = false;

  lifecycle.schedule('run', () => {
    invoked = true;
  });
  const shutdown = lifecycle.shutdown();
  assert.strictEqual(lifecycle.shutdown(), shutdown);
  await shutdown;
  await delay(10);

  assert.equal(invoked, false);
  assert.equal(activity.active, 0);
  assert.equal(activity.releases, 1);

  lifecycle.schedule('late-run', () => {
    invoked = true;
  });
  await delay(10);
  assert.equal(invoked, false);
  assert.equal(activity.active, 0);
});

test('shutdown waits for rejected pending runs without rejecting its own cleanup', async () => {
  const failures = [];
  const lifecycle = new AgentActiveRunLifecycle((error, runId) => {
    failures.push({ error, runId });
  });
  activate(lifecycle);
  lifecycle.trackPendingRun('run', Promise.reject(new Error('pending_run_failed')));

  await assert.doesNotReject(lifecycle.shutdown());

  assert.equal(failures.length, 1);
  assert.equal(failures[0].runId, 'run');
  assert.match(failures[0].error.message, /pending_run_failed/);
});

test('pending failure recovery remains tracked and its own rejection cannot escape', async () => {
  const activity = createActivity();
  const entered = Promise.withResolvers();
  const recover = Promise.withResolvers();
  const lifecycle = new AgentActiveRunLifecycle(async () => {
    entered.resolve();
    await recover.promise;
    throw new Error('recovery_failed');
  }, activity);
  activate(lifecycle);
  lifecycle.trackPendingRun('run', Promise.reject(new Error('execution_failed')));
  await entered.promise;
  assert.equal(activity.active, 1);
  assert.equal(lifecycle.hasPendingRun('run'), true);
  recover.resolve();
  await assert.doesNotReject(lifecycle.cancel('run'));
  assert.equal(lifecycle.hasPendingRun('run'), false);
  await lifecycle.shutdown();
  assert.equal(activity.active, 0);
});

for (const asynchronous of [false, true]) {
  test(`scheduled ${asynchronous ? 'async' : 'sync'} failure stays tracked through recovery`, {timeout: 1000}, async () => {
    const activity = createActivity();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const failure = new Error('scheduled_execution_failed');
    const lifecycle = new AgentActiveRunLifecycle(async (error, runId) => {
      assert.strictEqual(error, failure);
      assert.equal(runId, 'scheduled');
      entered.resolve();
      await release.promise;
      throw new Error('recovery_failed');
    }, activity);
    const controller = activate(lifecycle, 'scheduled');
    try {
      lifecycle.schedule('scheduled', asynchronous ? async () => { throw failure; } : () => { throw failure; });
      assert.equal(lifecycle.hasPendingRun('scheduled'), true, 'queued work must own its pending slot');
      await entered.promise;
      assert.equal(activity.active, 1);
      let stopped = false;
      const shutdown = lifecycle.shutdown().then(() => { stopped = true; });
      assert.equal(controller.signal.aborted, true);
      await delay(0);
      assert.equal(stopped, false, 'shutdown must wait for recovery');
      release.resolve();
      await shutdown;
      assert.equal(activity.active, 0);
      assert.equal(lifecycle.hasPendingRun('scheduled'), false);
    } finally { release.resolve(); await lifecycle.shutdown(); }
  });
}

test('shutdown aborts and waits for a scheduled async callback already in progress', {timeout: 1000}, async () => {
  const activity = createActivity();
  const entered = Promise.withResolvers();
  const lifecycle = new AgentActiveRunLifecycle(() => assert.fail('aborted callback should settle normally'), activity);
  const controller = activate(lifecycle);
  lifecycle.schedule('run', async () => {
    entered.resolve();
    await new Promise(resolve => controller.signal.addEventListener('abort', resolve, {once: true}));
  });
  await entered.promise;
  await lifecycle.shutdown();
  assert.equal(controller.signal.aborted, true);
  assert.equal(activity.active, 0);
});

test('an admission owns its shutdown drain, including a synchronous reentrant abort listener', async () => {
  const lifecycle = new AgentActiveRunLifecycle(() => {});
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  let reentrant;
  const preparation = lifecycle.admit(async controller => {
    controller.signal.addEventListener('abort', () => { reentrant = lifecycle.shutdown(); }, { once: true });
    entered.resolve();
    await released.promise;
    controller.signal.throwIfAborted();
  });
  const refused = assert.rejects(preparation, /agent_runtime_shutting_down/);
  await entered.promise;
  const stopping = lifecycle.shutdown();
  assert.equal(reentrant, stopping);
  await assert.rejects(lifecycle.admit(async () => assert.fail('admitted after shutdown')), /agent_runtime_shutting_down/);
  released.resolve();
  await Promise.all([refused, stopping]);
});
