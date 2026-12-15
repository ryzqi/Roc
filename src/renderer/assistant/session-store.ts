import type {ChatChangeRunInputRequest, ChatRunInput} from '../../shared/schemas/chat';
import type {
  ActiveChatRun,
  ChatAttachment,
  ChatResumeDecision,
  ChatRunMode,
  ChatRunEventsReplayPage,
  ChatStartRunIpcRequest,
  ChatStartRunResult,
  SequencedChatRunEvent,
  TaskThread,
  WorkflowHint
} from '../../shared/types';
import type { IpcLikeResult } from '../app/loaded-state';
import type { RocClient } from '../shared/roc-client';
import { clearThreadAssistantComposerDrafts } from './composer-draft';

/**
 * Assistant data layer (P4/T4.2–T4.7).
 *
 * Thin wrappers plus the one **contract correction** this phase found, which is worth
 * stating because the plan's wording does not match the backend:
 *
 *   `agent.sessions.list` is **not** "list the sessions" — its input is
 *   `{ threadId, limit }` and it returns that thread's messages. The only place that
 *   enumerates threads is `tasks.getSnapshot()`, whose `threads[]` carry
 *   `{ id, kind: 'chat' | 'background', title, goal, status, createdAt, updatedAt }`.
 *   So the 会话 tab lists `kind === 'chat'` threads from the snapshot, and loads a
 *   thread's messages through `listThreadMessages` when it is opened.
 *
 *   **There is no project association on a thread.** `taskThreadSchema` has no project
 *   field, so "按当前项目过滤" (T4.7) cannot be honoured from real data. The UI shows the
 *   real chat threads and says so; the missing field is registered as a backend task
 *   order rather than faked by filtering on a title/prefix heuristic.
 */

export type StartRunInput = {
  input: string;
  mode: ChatRunMode;
  threadId: string | null;
  enabledCapabilities: { mcpServers: string[]; skills: string[] };
  workflowHint?: WorkflowHint;
  researchProjectId?: string;
  attachments?: ChatAttachment[];
  explicitSkillIds?: string[];
};

export function startRun(client: RocClient, input: StartRunInput): Promise<IpcLikeResult<ChatStartRunResult>> {
  const request: ChatStartRunIpcRequest = { ...input };
  return client.api.chat.startRun({ ...request, dispatchKey: crypto.randomUUID() });
}

export function cancelRun(client: RocClient, runId: string): Promise<IpcLikeResult<{ runId: string; cancelled: boolean }>> {
  return client.api.chat.cancelRun(runId);
}

export type RunInputKind = 'steer' | 'follow_up';
export type RunInputReceipt = ChatRunInput;

export function changeRunInput(client: RocClient, input: ChatChangeRunInputRequest) {
  return client.api.chat.changeRunInput(input);
}

export function correctRun(
  client: RocClient,
  input: {runId: string; threadId: string; submissionId: string; content: string; kind: RunInputKind}
): Promise<IpcLikeResult<{sequence: number}>> {
  return client.api.chat.correctRun(input);
}

export function getRunInputs(
  client: RocClient,
  input: {runId: string; threadId: string}
): Promise<IpcLikeResult<{runId: string; threadId: string; items: RunInputReceipt[]}>> {
  return client.api.chat.runInputs(input);
}

export function resumeApproval(
  client: RocClient,
  input: { runId: string; threadId: string; interruptId: string; decisions: ChatResumeDecision[] }
): Promise<IpcLikeResult<{ runId: string; threadId: string; resumedAt: string }>> {
  return client.api.chat.resumeRun({ kind: 'approval', ...input });
}

export function resumeQuestion(
  client: RocClient,
  input: { runId: string; threadId: string; interruptId: string; answer: string }
): Promise<IpcLikeResult<{ runId: string; threadId: string; resumedAt: string }>> {
  return client.api.chat.resumeRun({ kind: 'question', ...input });
}

export function resumeCheckpoint(
  client: RocClient,
  input: { runId: string; threadId: string }
): Promise<IpcLikeResult<{ runId: string; threadId: string; resumedAt: string }>> {
  return client.api.chat.resumeRun({ kind: 'checkpoint', ...input });
}

export function getActiveRun(client: RocClient, threadId: string): Promise<IpcLikeResult<ActiveChatRun | null>> {
  return client.api.chat.getActiveRun({ threadId });
}

/**
 * Replays a run's events from `afterSequence`.
 *
 * The sequence cursor is required by the contract and it is also what makes reconnect
 * safe: a resumed panel asks for everything after the last sequence it has already
 * applied, so a re-delivered event cannot double-apply.
 */
export async function getRunEvents(
  client: RocClient,
  input: { runId: string; afterSequence: number }
): Promise<IpcLikeResult<{ runId: string; events: SequencedChatRunEvent[] }>> {
  // Bound each IPC payload. The durable log retains at most 10,000 events, so
  // concurrent live writes cannot keep a reconnect paging indefinitely.
  const events: SequencedChatRunEvent[] = [];
  let afterSequence = input.afterSequence;
  while (events.length < 10_000) {
    const page = await client.api.chat.getRunEvents({ ...input, afterSequence, limit: 500 });
    if (!page.ok) return page;
    events.push(...page.data.events);
    const last = page.data.events.at(-1);
    if (last === undefined || page.data.events.length < 500) break;
    if (last.sequence <= afterSequence) throw new Error('chat_replay_cursor_not_advanced');
    afterSequence = last.sequence;
  }
  return { ok: true, data: { runId: input.runId, events } };
}

export async function getRunEventsReplay(
  client: RocClient,
  input: { runId: string; afterSequence: number }
): Promise<IpcLikeResult<ChatRunEventsReplayPage>> {
  const events: SequencedChatRunEvent[] = [];
  let replayGap: Extract<ChatRunEventsReplayPage, { kind: 'replay_gap' }> | null = null;
  let afterSequence = input.afterSequence;
  // The durable log exposes at most 10,000 retained plus 128 pending events.
  while (events.length < 10_128) {
    const page = await client.api.chat.replayRunEvents({ ...input, afterSequence, limit: 500 });
    if (!page.ok) return page;
    if (page.data.runId !== input.runId) throw new Error('chat_replay_run_id_mismatch');
    if (page.data.kind === 'replay_gap') {
      replayGap = { ...page.data, events: [] };
      events.length = 0;
      afterSequence = page.data.snapshot.throughSequence;
    }
    events.push(...page.data.events);
    const last = page.data.events.at(-1);
    if (last === undefined || page.data.events.length < 500) break;
    if (last.sequence <= afterSequence) throw new Error('chat_replay_cursor_not_advanced');
    afterSequence = last.sequence;
  }
  return {
    ok: true,
    data: replayGap === null
      ? { kind: 'events', runId: input.runId, events }
      : { ...replayGap, events }
  };
}

/** Every thread the backend knows about; the caller filters by `kind`. */
export function listThreads(client: RocClient): Promise<IpcLikeResult<{ threads: TaskThread[] }>> {
  return client.api.tasks.getSnapshot();
}

export async function deleteThread(client: RocClient, threadId: string): Promise<IpcLikeResult<unknown>> {
  const result = await client.api.tasks.deleteThread({ threadId });
  if (result.ok) clearThreadAssistantComposerDrafts(threadId);
  return result;
}

