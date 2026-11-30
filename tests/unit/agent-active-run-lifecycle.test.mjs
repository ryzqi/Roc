import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const { AgentActiveRunLifecycle } = await importTypeScriptModule(
  'src/main/plugins/agent/active-run-lifecycle.ts',
  {
    platform: 'node',
    tempDir: join(repositoryRoot, '.runtime/tmp')
  }
);

function createLifecycle() {
  const notifications = [];
  let releaseCount = 0;
  const activity = {
    begin: () => () => {
      releaseCount += 1;
    }
  };
  const lifecycle = new AgentActiveRunLifecycle(
    (error, runId) => notifications.push({ error, runId }),
    activity
  );
  const abortController = new AbortController();
  const request = { mode: 'chat' };
  lifecycle.activate({
    abortController,
    runId: 'run-1',
    request,
    threadId: 'thread-1'
  });
  return {
    abortController,
    lifecycle,
    notifications,
    request,
    get releaseCount() {
      return releaseCount;
    }
  };
}

test('cancel waits for a pending execution to settle before returning', async () => {
  const fixture = createLifecycle();
  let resolvePending;
  const pendingRun = new Promise(resolve => {
    resolvePending = resolve;
  });
  fixture.lifecycle.trackPendingRun('run-1', pendingRun);

  let cancellationSettled = false;
  const cancellation = fixture.lifecycle.cancel('run-1').then(result => {
    cancellationSettled = true;
    return result;
  });

  assert.equal(fixture.abortController.signal.aborted, true);
  await Promise.resolve();
  assert.equal(cancellationSettled, false);

  resolvePending();
  const result = await cancellation;

  assert.deepEqual(result, {
    abortController: fixture.abortController,
    metadata: { request: fixture.request, threadId: 'thread-1' }
  });
  assert.equal(fixture.releaseCount, 1);
  assert.deepEqual(fixture.notifications, []);
});

test('cancel still returns metadata when the pending execution rejects', async () => {
  const fixture = createLifecycle();
  let rejectPending;
  const pendingRun = new Promise((_resolve, reject) => {
    rejectPending = reject;
  });
  fixture.lifecycle.trackPendingRun('run-1', pendingRun);

  const cancellation = fixture.lifecycle.cancel('run-1');
  assert.equal(fixture.abortController.signal.aborted, true);

  rejectPending(new Error('detached_execution_failed'));
  const result = await cancellation;

  assert.deepEqual(result, {
    abortController: fixture.abortController,
    metadata: { request: fixture.request, threadId: 'thread-1' }
  });
  assert.equal(fixture.releaseCount, 1);
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.notifications[0].runId, 'run-1');
  assert.equal(fixture.notifications[0].error.message, 'detached_execution_failed');
});
