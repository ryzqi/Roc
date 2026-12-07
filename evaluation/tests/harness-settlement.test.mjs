import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const options = { platform: 'node' };
const [{ settledHarnessTerminal }, { AgentActiveRunLifecycle }, { ResourceActivity }] = await Promise.all([
  'evaluation/runtime/harness-settlement.ts', 'src/main/plugins/agent/active-run-lifecycle.ts',
  'src/main/services/resource-activity.ts'
].map(path => importTypeScriptModule(path, options)));

test('terminal notification cannot advance the worker while that execution still owns the pending slot', async () => {
  const activity = new ResourceActivity();
  const lifecycle = new AgentActiveRunLifecycle(assert.fail, activity);
  const releaseResearch = activity.begin('research');
  const execution = Promise.withResolvers();
  const notification = Promise.withResolvers();
  lifecycle.trackPendingRun('one-run', execution.promise);
  const terminal = settledHarnessTerminal(notification.promise, activity);
  let observed = false;
  terminal.then(() => { observed = true; });
  notification.resolve('completed');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lifecycle.hasPendingRun('one-run'), true);
  assert.equal(observed, false);

  execution.resolve();
  assert.equal(await terminal, 'completed');
  assert.equal(lifecycle.hasPendingRun('one-run'), false);
  assert.equal(activity.isActive('research'), true);
  releaseResearch();
  await lifecycle.shutdown();
});

test('already settled notification needs no further activity transition', async () => {
  assert.equal(await settledHarnessTerminal(Promise.resolve('waiting_user'), new ResourceActivity()), 'waiting_user');
});
