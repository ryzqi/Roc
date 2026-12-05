import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {AgentRunExecutionBudget} = await importTypeScriptModule('src/main/plugins/agent/run-execution-budget.ts', {platform: 'node'});

test('execution budget aborts an in-flight request at the whole-run deadline and releases its parent listener', async () => {
  const parent = new AbortController();
  const budget = new AgentRunExecutionBudget(parent.signal, 20);
  const pending = new Promise(resolve => budget.signal.addEventListener('abort', resolve, {once: true}));

  assert.equal(getEventListeners(parent.signal, 'abort').length, 1);
  await pending;
  assert.equal(budget.timedOut, true);
  assert.equal(budget.signal.aborted, true);
  assert.equal(budget.signal.reason.message, 'agent_run_execution_budget_exceeded');

  budget.dispose();
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
});

test('parent cancellation is forwarded without being classified as a budget timeout', () => {
  const parent = new AbortController();
  const reason = new Error('user_cancelled');
  const budget = new AgentRunExecutionBudget(parent.signal, 1000);
  parent.abort(reason);

  assert.equal(budget.signal.aborted, true);
  assert.equal(budget.signal.reason, reason);
  assert.equal(budget.timedOut, false);
  budget.dispose();
});

test('invalid run deadlines fail at construction', () => {
  const parent = new AbortController();
  for (const timeoutMs of [0, -1, 1.5, NaN, Infinity, 2_147_483_648]) {
    assert.throws(() => new AgentRunExecutionBudget(parent.signal, timeoutMs), /agent_run_timeout_invalid/);
  }
});
