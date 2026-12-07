import { Buffer } from 'node:buffer';

import type { ChatRunEvent } from '../../../shared/types';

const defaultMaxEvents = 1_000;
const defaultMaxBytes = 8 * 1024 * 1024;
const defaultMaxEventBytes = 1 * 1024 * 1024;
const defaultCoalesceDelayMs = 16;
export const chatRunEventQueueMaxCoalescedChars = 8_192;
type QueuedEvent = { event: ChatRunEvent; bytes: number; lastCodeUnit: number };

export function createChatRunEventQueue(input: {
  coalesceDelayMs?: number;
  maxCoalescedChars?: number;
  maxEvents?: number;
  maxBytes?: number;
  maxEventBytes?: number;
} = {}): AsyncIterable<ChatRunEvent> & {
  close: () => void;
  fail: (error: unknown) => void;
  push: (event: ChatRunEvent) => boolean;
  stats: () => {
    highWaterMark: number;
    highWaterBytes: number;
    queuedEventCount: number;
    queuedBytes: number;
    maxEvents: number;
    maxBytes: number;
  };
} {
  const maxEvents = input.maxEvents ?? defaultMaxEvents;
  const maxBytes = input.maxBytes ?? defaultMaxBytes;
  const maxEventBytes = input.maxEventBytes ?? defaultMaxEventBytes;
  const maxCoalescedChars = input.maxCoalescedChars ?? chatRunEventQueueMaxCoalescedChars;
  const coalesceDelayMs = input.coalesceDelayMs ?? defaultCoalesceDelayMs;
  if (!Number.isInteger(maxEvents) || maxEvents <= 0) throw new Error('chat_run_event_queue_max_events_invalid');
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new Error('chat_run_event_queue_max_bytes_invalid');
  if (!Number.isInteger(maxEventBytes) || maxEventBytes <= 0 || maxEventBytes > maxBytes) {
    throw new Error('chat_run_event_queue_max_event_bytes_invalid');
  }
  if (!Number.isInteger(maxCoalescedChars) || maxCoalescedChars <= 0) {
    throw new Error('chat_run_event_queue_max_coalesced_chars_invalid');
  }
  if (!Number.isInteger(coalesceDelayMs) || coalesceDelayMs <= 0) {
    throw new Error('chat_run_event_queue_coalesce_delay_invalid');
  }

  const events: QueuedEvent[] = [];
  let nextEventIndex = 0;
  let queuedBytes = 0;
  let highWaterMark = 0;
  let highWaterBytes = 0;
  let closed = false;
  let failure: { error: unknown } | null = null;
  let deliveryTimer: ReturnType<typeof setTimeout> | null = null;
  const waiting: Array<{
    resolve: (result: IteratorResult<ChatRunEvent>) => void;
    reject: (error: unknown) => void;
  }> = [];

  const queue = {
    push: (event: ChatRunEvent): boolean => {
      if (closed || failure !== null) return false;
      const serialized = serializeEvent(event);
      if (serialized === null) {
        queue.fail(new Error('chat_run_event_queue_event_not_serializable'));
        return false;
      }
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > maxEventBytes) {
        queue.fail(new Error('chat_run_event_queue_event_too_large'));
        return false;
      }
      if (nextEventIndex > 0) {
        events.splice(0, nextEventIndex);
        nextEventIndex = 0;
      }
      if (event.type === 'run_usage') {
        const queuedUsageIndex = findQueuedUsageIndex(events, nextEventIndex, event.runId);
        if (queuedUsageIndex >= nextEventIndex) removeQueuedEvent(queuedUsageIndex);
      }
      const lastIndex = events.length - 1;
      const last = events[lastIndex];
      const text = event.type === 'assistant_block' && event.block.kind !== 'tool_call' ? event.block.text : undefined;
      const incoming: QueuedEvent = { event, bytes, lastCodeUnit: text?.charCodeAt(text.length - 1) ?? NaN };
      const coalesced = last === undefined ? null : coalesceTextDelta(last, incoming, maxCoalescedChars);
      // Coalescing is optional. If the combined event is too large, enqueue
      // this individually validated event under the normal count/byte limits.
      if (last !== undefined && coalesced !== null && coalesced.bytes <= maxEventBytes) {
        const nextBytes = queuedBytes - last.bytes + coalesced.bytes;
        if (nextBytes > maxBytes) {
          queue.fail(new Error('chat_run_event_queue_byte_overflow'));
          return false;
        }
        events[lastIndex] = coalesced;
        queuedBytes = nextBytes;
        highWaterBytes = Math.max(highWaterBytes, queuedBytes);
        if (waiting.length > 0) scheduleDelayedDelivery();
        return true;
      }
      if (events.length - nextEventIndex >= maxEvents) {
        queue.fail(new Error('chat_run_event_queue_overflow'));
        return false;
      }
      if (queuedBytes + bytes > maxBytes) {
        queue.fail(new Error('chat_run_event_queue_byte_overflow'));
        return false;
      }
      events.push(incoming);
      queuedBytes += bytes;
      highWaterMark = Math.max(highWaterMark, events.length - nextEventIndex);
      highWaterBytes = Math.max(highWaterBytes, queuedBytes);
      if (waiting.length > 0) {
        if (isCoalescibleTextDelta(event)) scheduleDelayedDelivery();
        else {
          clearDelayedDelivery();
          flushWaiting();
        }
      }
      return true;
    },
    close: (): void => {
      if (closed || failure !== null) return;
      closed = true;
      clearDelayedDelivery();
      flushWaiting();
    },
    fail: (error: unknown): void => {
      if (closed || failure !== null) return;
      failure = { error };
      clearDelayedDelivery();
      flushWaiting();
    },
    stats: () => ({
      highWaterMark,
      highWaterBytes,
      queuedEventCount: events.length - nextEventIndex,
      queuedBytes,
      maxEvents,
      maxBytes
    }),
    [Symbol.asyncIterator](): AsyncIterator<ChatRunEvent> {
      return {
        next: (): Promise<IteratorResult<ChatRunEvent>> => {
          if (nextEventIndex < events.length) return Promise.resolve(takeNextEvent());
          if (failure !== null) return Promise.reject(failure.error);
          if (closed) return Promise.resolve({ done: true, value: undefined });
          return new Promise<IteratorResult<ChatRunEvent>>((resolve, reject) => {
            waiting.push({ resolve, reject });
          });
        }
      };
    }
  };

  function removeQueuedEvent(index: number): void {
    const [removed] = events.splice(index, 1);
    queuedBytes -= removed.bytes;
  }

  function scheduleDelayedDelivery(): void {
    if (deliveryTimer !== null) return;
    deliveryTimer = setTimeout(() => {
      deliveryTimer = null;
      flushWaiting();
    }, coalesceDelayMs);
  }

  function clearDelayedDelivery(): void {
    if (deliveryTimer === null) return;
    clearTimeout(deliveryTimer);
    deliveryTimer = null;
  }

  function flushWaiting(): void {
    while (waiting.length > 0) {
      const current = waiting[0];
      if (current === undefined) return;
      if (nextEventIndex < events.length) {
        waiting.shift();
        current.resolve(takeNextEvent());
        continue;
      }
      if (failure !== null) {
        waiting.shift();
        current.reject(failure.error);
        continue;
      }
      if (closed) {
        waiting.shift();
        current.resolve({ done: true, value: undefined });
        continue;
      }
      return;
    }
  }

  function takeNextEvent(): IteratorResult<ChatRunEvent> {
    const entry = events[nextEventIndex];
    if (entry === undefined) throw new Error('chat_run_event_queue_empty');
    queuedBytes -= entry.bytes;
    nextEventIndex += 1;
    if (nextEventIndex === events.length) {
      events.length = 0;
      nextEventIndex = 0;
    }
    return { done: false, value: entry.event };
  }

  return queue;
}

function serializeEvent(event: ChatRunEvent): string | null {
  try {
    return JSON.stringify(event) ?? null;
  } catch {
    return null;
  }
}

function findQueuedUsageIndex(events: readonly QueuedEvent[], from: number, runId: string): number {
  for (let index = events.length - 1; index >= from; index -= 1) {
    const event = events[index]?.event;
    if (event?.type === 'run_usage' && event.runId === runId) return index;
  }
  return -1;
}

function isCoalescibleTextDelta(event: ChatRunEvent): boolean {
  return event.type === 'assistant_block' && (event.block.kind === 'text' || event.block.kind === 'reasoning') && event.block.phase === 'delta';
}

function coalesceTextDelta(previous: QueuedEvent, incoming: QueuedEvent, maxCoalescedChars: number): QueuedEvent | null {
  const left = previous.event, right = incoming.event;
  if (
    left.type === 'assistant_block' &&
    right.type === 'assistant_block' &&
    left.runId === right.runId &&
    (left.block.kind === 'text' || left.block.kind === 'reasoning') &&
    left.block.kind === right.block.kind &&
    left.block.blockId === right.block.blockId &&
    left.block.phase === 'delta' &&
    right.block.phase === 'delta' &&
    typeof left.block.text === 'string' &&
    typeof right.block.text === 'string' &&
    left.block.text.length + right.block.text.length <= maxCoalescedChars
  ) {
    // Only the appended string changes the left event's JSON representation.
    // At a split surrogate pair two 6-byte JSON escapes become one 4-byte UTF-8 scalar.
    const first = right.block.text.charCodeAt(0);
    const joinedSurrogate = first >= 0xDC00 && first <= 0xDFFF &&
      previous.lastCodeUnit >= 0xD800 && previous.lastCodeUnit <= 0xDBFF;
    const byteGrowth = Buffer.byteLength(JSON.stringify(right.block.text), 'utf8') - 2 - (joinedSurrogate ? 8 : 0);
    return { bytes: previous.bytes + byteGrowth,
      lastCodeUnit: right.block.text.length === 0 ? previous.lastCodeUnit : incoming.lastCodeUnit,
      event: { ...left, block: { ...left.block, text: left.block.text + right.block.text } } };
  }
  return null;
}
