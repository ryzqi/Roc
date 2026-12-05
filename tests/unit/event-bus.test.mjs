import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {EventBus} = await importTypeScriptModule('src/main/kernel/event-bus.ts', {platform: 'node'});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

function event(payload = 0, type = 'agent.run.completed') {
  return {type, payload, source: '@roc/plugin-agent', createdAt: '2026-12-05T00:00:00.000Z'};
}

function fixture(options = {}) {
  const failures = [];
  return {failures, bus: new EventBus({error: (message, metadata) => failures.push({message, ...metadata})}, options)};
}

function deliveryFailure(code) {
  return error => error instanceof AggregateError && error.message === 'event_publish_failed' &&
    error.errors.some(failure => failure.message === code);
}

test('independent subscribers start promptly while publish still waits for every delivery', async () => {
  const {bus} = fixture();
  const slow = deferred(), seen = [];
  bus.subscribe('agent.run.completed', async () => {
    seen.push('slow-start');
    await slow.promise;
    seen.push('slow-done');
  });
  bus.subscribe('agent.run.completed', () => { seen.push('projection'); });
  let published = false;
  const pending = bus.publish(event()).then(() => { published = true; });
  assert.deepEqual(seen, ['slow-start', 'projection']);
  await Promise.resolve();
  assert.equal(published, false, 'lifecycle delivery must not become fire-and-forget');
  slow.resolve();
  await pending;
  assert.equal(published, true);
  assert.deepEqual(seen, ['slow-start', 'projection', 'slow-done']);
  assert.deepEqual(bus.getStatus(), {subscriptions: 2, pendingDeliveries: 0, activeHandlers: 0, timedOutSubscriptions: 0});
});

test('hung observer times out, rejects queued delivery and cannot accumulate new executions', async () => {
  const {bus, failures} = fixture({deliveryTimeoutMs: 20});
  const slow = deferred(), seen = [];
  let calls = 0;
  bus.subscribe('agent.run.completed', () => { calls++; return slow.promise; });
  bus.subscribe('agent.run.completed', current => { seen.push(current.payload); });
  const first = assert.rejects(bus.publish(event(1)), deliveryFailure('event_handler_timeout'));
  const queued = assert.rejects(bus.publish(event(2)), deliveryFailure('event_handler_unavailable'));
  await Promise.all([first, queued]);
  assert.equal(calls, 1);
  assert.deepEqual(bus.getStatus(), {subscriptions: 2, pendingDeliveries: 0, activeHandlers: 1, timedOutSubscriptions: 1});
  for (let index = 3; index <= 10; index++) {
    await assert.rejects(bus.publish(event(index)), deliveryFailure('event_handler_unavailable'));
  }
  assert.equal(calls, 1, 'timing out must not free a still-running handler slot');
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(failures.length, 10);
  assert.equal(failures[0].errorMessage, 'event_handler_timeout');
  slow.resolve();
  await Promise.resolve();
  assert.equal(bus.getStatus().timedOutSubscriptions, 0);
  await bus.publish(event(11));
  assert.equal(calls, 2, 'only actual settlement restores availability');
});

test('each subscriber processes a bounded FIFO without overlapping handlers', async () => {
  const {bus} = fixture({maxPendingPerSubscription: 2});
  const first = deferred(), seen = [];
  bus.subscribe('agent.run.completed', async current => {
    seen.push(`start-${current.payload}`);
    if (current.payload === 1) await first.promise;
    seen.push(`end-${current.payload}`);
  });
  const pending = [bus.publish(event(1)), bus.publish(event(2))];
  await assert.rejects(bus.publish(event(3)), deliveryFailure('event_handler_queue_full'));
  assert.deepEqual(seen, ['start-1']);
  assert.equal(bus.getStatus().pendingDeliveries, 2);
  first.resolve();
  await Promise.all(pending);
  assert.deepEqual(seen, ['start-1', 'end-1', 'start-2', 'end-2']);
  await bus.publish(event(4));
  assert.deepEqual(seen.slice(-2), ['start-4', 'end-4']);
});

test('unsubscribe settles accepted deliveries and prevents queued handlers from starting', async () => {
  const {bus} = fixture();
  const slow = deferred();
  let calls = 0;
  const unsubscribe = bus.subscribe('agent.run.completed', () => { calls++; return slow.promise; });
  const first = assert.rejects(bus.publish(event(1)), deliveryFailure('event_subscription_closed'));
  const second = assert.rejects(bus.publish(event(2)), deliveryFailure('event_subscription_closed'));
  unsubscribe();
  unsubscribe();
  await Promise.all([first, second]);
  slow.reject(new Error('late_failure'));
  await Promise.resolve();
  await bus.publish(event(3));
  assert.equal(calls, 1);
  assert.deepEqual(bus.getStatus(), {subscriptions: 0, pendingDeliveries: 0, activeHandlers: 0, timedOutSubscriptions: 0});
});

test('sync and async failures preserve aggregate order without suppressing other subscribers', async () => {
  const {bus, failures} = fixture();
  const failure = new Error('sync_failure');
  let delivered = false;
  bus.subscribe('agent.run.completed', () => { throw failure; });
  bus.subscribe('agent.run.completed', () => Promise.reject(undefined));
  bus.subscribe('agent.run.completed', () => { delivered = true; });
  await assert.rejects(bus.publish(event()), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0], failure);
    assert.equal(error.errors[1].message, 'undefined');
    return true;
  });
  assert.equal(delivered, true);
  assert.deepEqual(failures.map(item => item.errorMessage), ['sync_failure', 'undefined']);
});

test('logger failures preserve delivery error and reentrant publication to other types works', async () => {
  const failure = new Error('handler_failure');
  const bus = new EventBus({error() { throw new Error('logger_failure'); }});
  const seen = [];
  bus.subscribe('projection', () => { seen.push('projection'); });
  bus.subscribe('agent.run.completed', async () => {
    await bus.publish(event(null, 'projection'));
    throw failure;
  });
  await assert.rejects(bus.publish(event()), error => error.errors[0] === failure);
  assert.deepEqual(seen, ['projection']);
});

test('late rejection after timeout is observed without changing accepted delivery outcome', async () => {
  const {bus, failures} = fixture({deliveryTimeoutMs: 20});
  const slow = deferred();
  bus.subscribe('agent.run.completed', () => slow.promise);
  await assert.rejects(bus.publish(event()), deliveryFailure('event_handler_timeout'));
  slow.reject(new Error('late_handler_error'));
  await Promise.resolve();
  assert.equal(failures.length, 1);
  assert.equal(bus.getStatus().activeHandlers, 0);
  assert.equal(bus.getStatus().timedOutSubscriptions, 0);
});

test('invalid deadline and queue limits fail at configuration boundary', () => {
  for (const deliveryTimeoutMs of [0, -1, 1.5, NaN, Infinity, 2_147_483_648]) {
    assert.throws(() => fixture({deliveryTimeoutMs}), /event_bus_delivery_timeout_invalid/);
  }
  for (const maxPendingPerSubscription of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => fixture({maxPendingPerSubscription}), /event_bus_queue_limit_invalid/);
  }
});
