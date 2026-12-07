import { useCallback, useEffect, useRef, useState } from 'react';

import type { PersistedTaskEvent, TaskMessageHistoryPage } from '../../shared/types';
import type { RocClient } from '../shared/roc-client';

const historyPageLimit = 100;

// 向前追平新事件时只留最近这一窗。更早的仍可向上分页取回。
export const maxRetainedPersistedEvents = 400;

export function retainRecentPersistedEvents<T>(events: readonly T[], maxEvents = maxRetainedPersistedEvents): { events: T[]; dropped: number } {
  if (!Number.isInteger(maxEvents) || maxEvents < 1) {
    throw new Error('persisted_thread_history_limit_invalid');
  }
  if (events.length <= maxEvents) {
    return { events: [...events], dropped: 0 };
  }
  const dropped = events.length - maxEvents;
  return { events: events.slice(dropped), dropped };
}

export function retainOldestPersistedEvents<T>(events: readonly T[], maxEvents = maxRetainedPersistedEvents): { events: T[]; dropped: number } {
  if (!Number.isInteger(maxEvents) || maxEvents < 1) {
    throw new Error('persisted_thread_history_limit_invalid');
  }
  if (events.length <= maxEvents) {
    return { events: [...events], dropped: 0 };
  }
  const dropped = events.length - maxEvents;
  return { events: events.slice(0, maxEvents), dropped };
}

export type PersistedThreadHistory = {
  threadId: string | null;
  events: PersistedTaskEvent[];
  prependRevision: number;
  trimRevision: number;
  hasMoreBefore: boolean;
  tailTrimmed: boolean;
  windowEpoch: number;
  loadingInitial: boolean;
  loadingOlder: boolean;
  loadingLatest: boolean;
  error: string | null;
  loadOlder(): Promise<void>;
  reloadLatest(): Promise<void>;
};

type HistoryState = Omit<PersistedThreadHistory, 'loadOlder' | 'reloadLatest'>;

export function usePersistedThreadHistory(input: {
  client: RocClient;
  threadId: string | null;
  latestPersistedThreadEventId: string | null;
  scope?: object;
}): PersistedThreadHistory {
  const generationRef = useRef(0);
  const catchUpGeneration = useRef<number | null>(null);
  // Distinct change tokens also cover A → B → A while an IPC request is pending.
  const latestSignalRef = useRef({id: input.latestPersistedThreadEventId});
  const stateRef = useRef<HistoryState>(emptyHistoryState(input.threadId));
  const [state, setState] = useState<HistoryState>(() => stateRef.current);

  const replaceState = useCallback((next: HistoryState): void => {
    stateRef.current = next;
    setState(next);
  }, []);

  // A new run can start before the previous read finishes. Keep one reader per
  // history window and recheck at its newest cursor if any signal arrived meanwhile.
  const catchUp = useCallback(async (threadId: string, generation: number): Promise<void> => {
    if (generationRef.current !== generation || catchUpGeneration.current === generation) return;
    catchUpGeneration.current = generation;
    try {
      let signal: typeof latestSignalRef.current;
      do {
        signal = latestSignalRef.current;
        await loadAfterPages(input.client, threadId, generation, generationRef, stateRef, replaceState);
      } while (generationRef.current === generation && latestSignalRef.current !== signal);
    } catch (error) {
      if (generationRef.current === generation) replaceState({...stateRef.current, error: errorMessage(error)});
    } finally {
      if (catchUpGeneration.current === generation) catchUpGeneration.current = null;
    }
  }, [input.client, replaceState]);

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    const initialSignal = {id: input.latestPersistedThreadEventId};
    latestSignalRef.current = initialSignal;
    const threadId = input.threadId;
    if (threadId === null) {
      replaceState(emptyHistoryState(null));
      return () => { generationRef.current += 1; };
    }
    replaceState({ ...emptyHistoryState(threadId), loadingInitial: true });
    void requestPage(input.client, { threadId, limit: historyPageLimit, cursor: null })
      .then((page) => {
        if (generationRef.current !== generation) {
          return;
        }
        validatePersistedPage(page, threadId);
        replaceState({
          threadId,
          events: page.items,
          prependRevision: 0,
          trimRevision: 0,
          hasMoreBefore: page.hasMoreBefore,
          tailTrimmed: false,
          windowEpoch: 0,
          loadingInitial: false,
          loadingOlder: false,
          loadingLatest: false,
          error: null
        });
        if (latestSignalRef.current !== initialSignal) {
          void catchUp(threadId, generation);
        }
      })
      .catch((error: unknown) => {
        if (generationRef.current !== generation) {
          return;
        }
        replaceState({
          ...stateRef.current,
          loadingInitial: false,
          error: errorMessage(error)
        });
      });
    return () => { generationRef.current += 1; };
  }, [input.client, input.threadId, input.scope, replaceState, catchUp]);

  useEffect(() => {
    if (latestSignalRef.current.id === input.latestPersistedThreadEventId) {
      return;
    }
    latestSignalRef.current = {id: input.latestPersistedThreadEventId};
    const threadId = input.threadId;
    if (threadId === null || stateRef.current.threadId !== threadId || stateRef.current.loadingInitial || stateRef.current.loadingLatest) {
      return;
    }
    void catchUp(threadId, generationRef.current);
  }, [input.latestPersistedThreadEventId, input.threadId, catchUp]);

  const loadOlder = useCallback(async (): Promise<void> => {
    const current = stateRef.current;
    if (
      current.threadId === null ||
      current.loadingInitial ||
      current.loadingOlder ||
      current.loadingLatest ||
      !current.hasMoreBefore
    ) {
      return;
    }
    const oldest = current.events[0];
    if (oldest === undefined) {
      throw new Error('task_history_oldest_sequence_missing');
    }
    const generation = generationRef.current;
    replaceState({ ...current, loadingOlder: true, error: null });
    try {
      const page = await requestPage(input.client, {
        threadId: current.threadId,
        limit: historyPageLimit,
        cursor: { direction: 'before', sequence: oldest.sequence }
      });
      if (generationRef.current !== generation) {
        return;
      }
      validatePersistedPage(page, current.threadId);
      const newest = page.items.at(-1);
      if (newest !== undefined && newest.sequence >= oldest.sequence) {
        throw new Error('task_history_before_cursor_not_decreased');
      }
      const merged = mergePersistedEvents(stateRef.current.events, page.items);
      const retained = retainOldestPersistedEvents(merged);
      replaceState({
        ...stateRef.current,
        events: retained.events,
        prependRevision: stateRef.current.prependRevision + 1,
        hasMoreBefore: page.hasMoreBefore,
        tailTrimmed: stateRef.current.tailTrimmed || retained.dropped > 0,
        loadingOlder: false,
        error: null
      });
    } catch (error) {
      if (generationRef.current !== generation) {
        return;
      }
      replaceState({ ...stateRef.current, loadingOlder: false, error: errorMessage(error) });
    }
  }, [input.client, replaceState]);

  const reloadLatest = useCallback(async (): Promise<void> => {
    const current = stateRef.current;
    if (current.threadId === null || (!current.tailTrimmed && current.error === null) || current.loadingInitial || current.loadingLatest) {
      return;
    }
    // A new window invalidates older-page and catch-up responses from the previous one.
    const generation = ++generationRef.current;
    const threadId = current.threadId;
    const initialSignal = latestSignalRef.current;
    replaceState({...current, loadingInitial: current.events.length === 0, loadingOlder: false, loadingLatest: true, error: null});
    try {
      const page = await requestPage(input.client, { threadId, limit: historyPageLimit, cursor: null });
      if (generationRef.current !== generation) {
        return;
      }
      validatePersistedPage(page, threadId);
      replaceState({
        ...stateRef.current,
        threadId,
        events: page.items,
        hasMoreBefore: page.hasMoreBefore,
        tailTrimmed: false,
        windowEpoch: stateRef.current.windowEpoch + 1,
        loadingInitial: false,
        loadingOlder: false,
        loadingLatest: false,
        error: null
      });
      if (latestSignalRef.current !== initialSignal) {
        await catchUp(threadId, generation);
      }
    } catch (error) {
      if (generationRef.current !== generation) {
        return;
      }
      replaceState({ ...stateRef.current, loadingInitial: false, loadingLatest: false, error: errorMessage(error) });
    }
  }, [input.client, replaceState, catchUp]);

  return { ...state, loadOlder, reloadLatest };
}

async function loadAfterPages(
  client: RocClient,
  threadId: string,
  generation: number,
  generationRef: React.RefObject<number>,
  stateRef: React.RefObject<HistoryState>,
  replaceState: (state: HistoryState) => void
): Promise<void> {
  let newest = stateRef.current.events.at(-1);
  let hasMoreAfter = true;
  while (hasMoreAfter) {
    const page = await requestPage(client, {
      threadId,
      limit: historyPageLimit,
      // "after 0" is not a valid IPC cursor. For a previously empty thread
      // request the current tail again, retaining its older-page availability.
      cursor: newest === undefined ? null : { direction: 'after', sequence: newest.sequence }
    });
    if (generationRef.current !== generation) {
      return;
    }
    validatePersistedPage(page, threadId);
    const pageNewest = page.items.at(-1);
    if (pageNewest === undefined) {
      if (page.hasMoreAfter) throw new Error('task_history_after_page_empty_with_more');
      if (stateRef.current.error !== null) replaceState({...stateRef.current, error: null});
      return;
    }
    if (newest !== undefined && pageNewest.sequence <= newest.sequence) {
      throw new Error('task_history_after_cursor_not_advanced');
    }
    const merged = mergePersistedEvents(stateRef.current.events, page.items);
    const retained = retainRecentPersistedEvents(merged);
    replaceState({
      ...stateRef.current,
      events: retained.events,
      trimRevision: retained.dropped > 0 ? stateRef.current.trimRevision + 1 : stateRef.current.trimRevision,
      hasMoreBefore: stateRef.current.hasMoreBefore || retained.dropped > 0 || (newest === undefined && page.hasMoreBefore),
      tailTrimmed: page.hasMoreAfter ? stateRef.current.tailTrimmed : false,
      error: null
    });
    hasMoreAfter = page.hasMoreAfter;
    if (!hasMoreAfter) {
      return;
    }
    newest = pageNewest;
  }
}

async function requestPage(
  client: RocClient,
  request: Parameters<RocClient['api']['tasks']['getThreadMessages']>[0]
): Promise<TaskMessageHistoryPage> {
  const result = await client.api.tasks.getThreadMessages(request);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.data;
}

export function validatePersistedPage(page: TaskMessageHistoryPage, threadId: string): void {
  let previousSequence = 0;
  const ids = new Set<string>();
  for (const event of page.items) {
    if (event.threadId !== threadId) {
      throw new Error('task_history_thread_mismatch');
    }
    if (!Number.isInteger(event.sequence) || event.sequence <= previousSequence) {
      throw new Error('task_history_sequence_non_monotonic');
    }
    if (ids.has(event.id)) {
      throw new Error('task_history_event_id_duplicate');
    }
    ids.add(event.id);
    previousSequence = event.sequence;
  }
  const first = page.items[0];
  const last = page.items.at(-1);
  const expectedOldest = first === undefined ? null : first.sequence;
  const expectedNewest = last === undefined ? null : last.sequence;
  if (page.oldestSequence !== expectedOldest || page.newestSequence !== expectedNewest) {
    throw new Error('task_history_page_metadata_mismatch');
  }
}

export function mergePersistedEvents(
  current: readonly PersistedTaskEvent[],
  incoming: readonly PersistedTaskEvent[]
): PersistedTaskEvent[] {
  const byId = new Map(current.map((event) => [event.id, event]));
  const bySequence = new Map(current.map((event) => [event.sequence, event]));
  for (const event of incoming) {
    const sameId = byId.get(event.id);
    if (sameId !== undefined && sameId.sequence !== event.sequence) {
      throw new Error('task_history_event_id_sequence_conflict');
    }
    const sameSequence = bySequence.get(event.sequence);
    if (sameSequence !== undefined && sameSequence.id !== event.id) {
      throw new Error('task_history_sequence_id_conflict');
    }
    byId.set(event.id, event);
    bySequence.set(event.sequence, event);
  }
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}

function emptyHistoryState(threadId: string | null): HistoryState {
  return {
    threadId,
    events: [],
    prependRevision: 0,
    trimRevision: 0,
    hasMoreBefore: false,
    tailTrimmed: false,
    windowEpoch: 0,
    loadingInitial: false,
    loadingOlder: false,
    loadingLatest: false,
    error: null
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
