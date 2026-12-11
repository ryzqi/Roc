import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const api = await importTypeScriptModule('src/main/services/deep-agent/stream-consumers.ts', {platform: 'node', tempDir: '.runtime/tmp'});
const scope = (ordinal) => ({name: `child-${ordinal}`, path: [`child-${ordinal}`], ordinalPath: [ordinal]});
const state = () => api.createStreamConsumerState({usageAccumulator: api.createUsageAccumulator()});

test('source failure closes only open children once and preserves the original error', async () => {
  const error = new Error('original stream failure');
  async function* events() {
    yield {type: 'subagent_started', scope: scope(0)};
    yield {type: 'subagent_started', scope: scope(1)};
    yield {type: 'subagent_completed', scope: scope(0)};
    throw error;
  }
  const emitted = [];
  await assert.rejects(api.consumeDeepAgentEventStream({events: events(), state: state(), runId: 'run',
    callbacks: {emitRuntimeEvent(event) {emitted.push(event);}}}), candidate => candidate === error);
  assert.deepEqual(emitted.map(event => [event.identity.name, event.event.kind]), [
    ['child-0', 'started'], ['child-1', 'started'], ['child-0', 'completed'], ['child-1', 'failed']
  ]);
  assert.equal(emitted.at(-1).event.error, 'subagent_result_unconfirmed_after_stream_failure');
  assert.deepEqual(emitted.map(event => event.sequence), [1, 2, 3, 4]);
});

test('approval suspension is not projected as a child failure', async () => {
  const consumer = state();
  async function* events() {
    yield {type: 'subagent_started', scope: scope(0)};
    yield {type: 'run_interrupted', interrupts: [{id: 'approval', value: {}}]};
  }
  const emitted = [];
  await api.consumeDeepAgentEventStream({events: events(), state: consumer, runId: 'run',
    callbacks: {emitRuntimeEvent(event) {emitted.push(event);}}});
  assert.deepEqual(emitted.map(event => event.event.kind), ['started']);
  assert.equal(consumer.interrupted[0].id, 'approval');
});

test('a callback failure closes the source but is not mistaken for execution failure', async () => {
  const failure = new Error('sink failed');
  const emitted = [];
  let closed = false;
  async function* events() {
    try {
      yield {type: 'subagent_started', scope: scope(0)};
      yield {type: 'assistant_delta', scope: null, kind: 'text', text: 'hello'};
    } finally {closed = true;}
  }
  await assert.rejects(api.consumeDeepAgentEventStream({events: events(), state: state(), runId: 'run',
    callbacks: {emitRuntimeEvent(event) {emitted.push(event); if (event.type === 'assistant_block') throw failure;}}}),
    candidate => candidate === failure);
  assert.equal(closed, true);
  assert.deepEqual(emitted.filter(event => event.type === 'subagent_event').map(event => event.event.kind), ['started']);
});

test('failure while projecting an unconfirmed child cannot mask the root failure', async () => {
  const failure = new Error('source failed');
  async function* events() {yield {type: 'subagent_started', scope: scope(0)}; throw failure;}
  await assert.rejects(api.consumeDeepAgentEventStream({events: events(), state: state(), runId: 'run',
    callbacks: {emitRuntimeEvent(event) {if (event.event.kind === 'failed') throw new Error('sink failed');}}}),
    candidate => candidate === failure);
});
