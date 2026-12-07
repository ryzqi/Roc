import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const { createChatRunEventQueue } = await importTypeScriptModule(
  'src/main/plugins/agent/chat-run-event-queue.ts',
  { platform: 'node', tempDir: resolve('.runtime/tmp') }
);

function textDelta(text, blockId = 'text-run') {
  return {
    type: 'assistant_block',
    runId: 'run',
    block: { kind: 'text', blockId, phase: 'delta', text }
  };
}

function settleWithin(promise, milliseconds = 250) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('chat_run_event_queue_waiter_timeout')), milliseconds);
    })
  ]).finally(() => clearTimeout(timer));
}

test('failed queue delivers accepted buffered text before rejecting the next read', async () => {
  const queue = createChatRunEventQueue({ coalesceDelayMs: 60_000 });
  const iterator = queue[Symbol.asyncIterator]();
  const accepted = textDelta('partial response');
  const pending = iterator.next();

  assert.equal(queue.push(accepted), true);
  const failure = new Error('stream_failed');
  queue.fail(failure);

  assert.deepEqual(await pending, { done: false, value: accepted });
  await assert.rejects(iterator.next(), error => error === failure);
  assert.deepEqual(queue.stats().queuedEventCount, 0);
});

test('concurrent next calls are resolved in FIFO order without replacing earlier waiters', async () => {
  const queue = createChatRunEventQueue({ coalesceDelayMs: 60_000 });
  const iterator = queue[Symbol.asyncIterator]();
  const first = textDelta('first', 'block-first');
  const second = textDelta('second', 'block-second');

  const reads = [iterator.next(), iterator.next(), iterator.next()];
  assert.equal(queue.push(first), true);
  assert.equal(queue.push(second), true);
  queue.close();

  assert.deepEqual(await settleWithin(Promise.all(reads)), [
    { done: false, value: first },
    { done: false, value: second },
    { done: true, value: undefined }
  ]);
});

test('coalesced text is flushed on close and a null failure remains terminal', async () => {
  const queue = createChatRunEventQueue({ coalesceDelayMs: 60_000 });
  const iterator = queue[Symbol.asyncIterator]();
  assert.equal(queue.push(textDelta('hello ', 'same-block')), true);
  assert.equal(queue.push(textDelta('world', 'same-block')), true);
  queue.close();

  const combined = await iterator.next();
  assert.equal(combined.done, false);
  assert.equal(combined.value.block.text, 'hello world');
  assert.deepEqual(await iterator.next(), { done: true, value: undefined });

  const failedQueue = createChatRunEventQueue();
  const failedIterator = failedQueue[Symbol.asyncIterator]();
  const pending = failedIterator.next();
  failedQueue.fail(null);
  await pending.then(
    () => assert.fail('a null rejection must still fail the queue'),
    error => assert.equal(error, null)
  );
  await failedIterator.next().then(
    () => assert.fail('the terminal failure must be retained'),
    error => assert.equal(error, null)
  );
});

test('coalesced byte accounting agrees with JSON on every prefix, including a split surrogate', async () => {
  const queue = createChatRunEventQueue();
  let text = '';
  for (const chunk of ['汉', '"\\\n', '\u0001', '\uD83D', '', '\uDE00', '\uDC00', '🧭', '\uD83D', 'a', '\u2028']) {
    text += chunk;
    assert.equal(queue.push(textDelta(chunk)), true);
    assert.equal(queue.stats().queuedEventCount, 1);
    assert.equal(queue.stats().queuedBytes, Buffer.byteLength(JSON.stringify(textDelta(text))));
  }
  queue.close();
  const iterator = queue[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, textDelta(text));
  assert.equal(queue.stats().queuedBytes, 0);
});

test('coalescing does not discard individually admissible deltas at the per-event byte limit', async () => {
  const first = textDelta('中'), second = textDelta('文');
  const limit = Buffer.byteLength(JSON.stringify(first));
  const queue = createChatRunEventQueue({maxEventBytes: limit, maxBytes: 2 * limit});
  assert.equal(queue.push(first), true);
  assert.equal(queue.push(second), true);
  assert.equal(queue.stats().queuedBytes, 2 * limit);
  queue.close();
  const events = [];
  for await (const event of queue) events.push(event);
  assert.deepEqual(events, [first, second]);
});

test('tiny stream deltas never re-encode the growing prefix on the main thread', t => {
  const stringify = JSON.stringify;
  let encodedCharacters = 0;
  t.mock.method(JSON, 'stringify', function (value, ...rest) {
    encodedCharacters += typeof value === 'string' ? value.length : value?.block?.text?.length ?? 0;
    return stringify(value, ...rest);
  });
  const queue = createChatRunEventQueue();
  const tokens = 4096;
  for (let index = 0; index < tokens; index++) assert.equal(queue.push(textDelta('x')), true);
  assert.equal(queue.stats().queuedEventCount, 1);
  assert.ok(encodedCharacters <= tokens * 3, 'encoding work should be linear in incoming characters');
  queue.close();
});
