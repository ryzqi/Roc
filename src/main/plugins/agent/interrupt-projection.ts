import type { Database as DatabaseConnection } from 'better-sqlite3';

import { chatInterruptPayloadSchema } from '../../../shared/schemas/chat';
import { hitlRequestSchema } from '../../../shared/schemas/hitl';
import {TOOL_PROTOCOL_VERSION} from '../../../shared/schemas/execution';
import type {
  ChatInterruptPayload,
  ChatRunEvent
} from '../../../shared/types';
import type {
  DeepAgentInterrupt
} from '../../services/deep-agent/deep-agent-stream-adapter';
import type { CheckpointRecoveryReader } from '../../services/deep-agent/operation-recovery';

export type PendingInterrupt = {
  interruptId: string;
  payload: ChatInterruptPayload;
};

export type PendingInterruptProjection = {
  runId: string;
  threadId: string;
  interrupts: PendingInterrupt[];
};

type PendingInterruptRow = {
  run_id: string;
  thread_id: string;
  interrupt_id: string;
  position: number;
  payload_json: string;
};

export class AgentInterruptProjection {
  constructor(
    private readonly db: DatabaseConnection,
    private readonly checkpointReader: Pick<CheckpointRecoveryReader, 'readPendingInterrupts'>
  ) {}

  record(input: {
    runId: string;
    threadId: string;
    interrupts: readonly PendingInterrupt[];
  }): void {
    if (input.interrupts.length > 0) {
      validatePendingInterrupts(input.interrupts);
    }
    const now = new Date().toISOString();
    this.db.prepare('DELETE FROM agent_pending_interrupts WHERE run_id = ?').run(input.runId);
    const insert = this.db.prepare(
      `INSERT INTO agent_pending_interrupts
       (run_id, thread_id, interrupt_id, position, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const [position, interrupt] of input.interrupts.entries()) {
      insert.run(
        input.runId,
        input.threadId,
        interrupt.interruptId,
        position,
        JSON.stringify(interrupt.payload),
        now,
        now
      );
    }
  }

  readPending(input: { runId: string; threadId: string }): PendingInterruptProjection {
    const rows = this.db
      .prepare(
        `SELECT run_id, thread_id, interrupt_id, position, payload_json
         FROM agent_pending_interrupts
         WHERE run_id = ?
         ORDER BY position ASC`
      )
      .all(input.runId) as PendingInterruptRow[];
    if (rows.some((row) => row.thread_id !== input.threadId)) {
      throw new Error('agent_pending_interrupt_thread_mismatch');
    }
    return {
      runId: input.runId,
      threadId: input.threadId,
      interrupts: rows.map((row) => ({
        interruptId: row.interrupt_id,
        payload: parsePendingInterruptPayload(row.payload_json)
      }))
    };
  }

  consume(input: { runId: string; interruptId: string }): void {
    const deleted = this.db
      .prepare('DELETE FROM agent_pending_interrupts WHERE run_id = ? AND interrupt_id = ?')
      .run(input.runId, input.interruptId).changes;
    if (deleted !== 1) {
      throw new Error('agent_pending_interrupt_missing');
    }
  }

  recoverFromCheckpoint(input: {
    runId: string;
    threadId: string;
    answeredInterruptIds: ReadonlySet<string> | null;
  }): PendingInterrupt[] | null {
    if (input.answeredInterruptIds === null) {
      return null;
    }
    const answeredInterruptIds = input.answeredInterruptIds;
    const checkpointInterrupts = this.checkpointReader.readPendingInterrupts(input.threadId);
    if (checkpointInterrupts === null) {
      return null;
    }
    let pendingInterrupts: PendingInterrupt[];
    try {
      const interrupts = checkpointInterrupts.map((interrupt): PendingInterrupt => {
        return {
          interruptId: interrupt.interruptId,
          payload: normalizeChatInterruptPayload(interrupt.payload)
        };
      });
      validatePendingInterrupts(interrupts);
      pendingInterrupts = interrupts.filter((interrupt) => !answeredInterruptIds.has(interrupt.interruptId));
    } catch {
      return null;
    }
    if (pendingInterrupts.length === 0) {
      return null;
    }
    const existing = this.readExistingInterrupts(input);
    if (!pendingInterruptCollectionsEqual(existing, pendingInterrupts)) {
      this.db.transaction(() => {
        this.record({ runId: input.runId, threadId: input.threadId, interrupts: pendingInterrupts });
      })();
    }
    return pendingInterrupts;
  }

  private readExistingInterrupts(input: { runId: string; threadId: string }): PendingInterrupt[] {
    return this.readPending(input).interrupts;
  }
}

export function assertPendingInterrupts(interrupts: readonly PendingInterrupt[]): void {
  if (interrupts.length === 0) {
    throw new Error('agent_pending_interrupt_collection_empty');
  }
  validatePendingInterrupts(interrupts);
}

export function normalizeChatInterruptPayload(payload: unknown): ChatInterruptPayload {
  const chatPayload = chatInterruptPayloadSchema.safeParse(payload);
  if (chatPayload.success) {
    return chatPayload.data;
  }
  const approvalRequest = hitlRequestSchema.safeParse(payload);
  if (approvalRequest.success) {
    return {
      kind: 'approval',
      request: approvalRequest.data
    };
  }
  throw new Error('agent_interrupt_payload_invalid');
}

export function projectDeepAgentInterrupts(
  interrupts: readonly DeepAgentInterrupt[]
): PendingInterrupt[] {
  if (interrupts.length === 0) {
    throw new Error('agent_interrupt_payload_missing');
  }
  const projected = interrupts.map((interrupt): PendingInterrupt => {
    const payload = normalizeChatInterruptPayload(interrupt.payload);
    return {interruptId: interrupt.interruptId, payload: payload.kind === 'approval'
      ? {...payload, request: {...payload.request, toolProtocolVersion: TOOL_PROTOCOL_VERSION,
        operation: approvalOperation(payload.request)}} : payload};
  });
  validatePendingInterrupts(projected);
  return projected;
}

function approvalOperation(request: Extract<ChatInterruptPayload, {kind: 'approval'}>['request']):
  NonNullable<typeof request.operation> {
  if (request.actionRequests.length === 1) {
    switch (request.actionRequests[0]?.name) {
      case 'research_approve_gate': return 'research.gate.review';
      case 'update_background_task': return 'background.task.update';
      case 'cancel_background_task': return 'background.task.cancel';
    }
  }
  return 'tool.review';
}

export function assertCurrentApprovalPayload(payload: ChatInterruptPayload): void {
  if (payload.kind === 'approval' && (payload.request.toolProtocolVersion !== TOOL_PROTOCOL_VERSION ||
    payload.request.operation !== approvalOperation(payload.request))) {
    throw new Error('agent_approval_protocol_unsupported');
  }
}

export function createRunInterruptedEvents(
  runId: string,
  threadId: string,
  interrupts: readonly PendingInterrupt[]
): Array<Extract<ChatRunEvent, { type: 'run_interrupted' }>> {
  return interrupts.map((interrupt) => ({
    type: 'run_interrupted',
    runId,
    threadId,
    interruptId: interrupt.interruptId,
    payload: interrupt.payload
  }));
}

function parsePendingInterruptPayload(payloadJson: string): ChatInterruptPayload {
  try {
    return normalizeChatInterruptPayload(JSON.parse(payloadJson) as unknown);
  } catch {
    throw new Error('agent_pending_interrupt_payload_invalid');
  }
}

function validatePendingInterrupts(interrupts: readonly PendingInterrupt[]): void {
  const interruptIds = new Set<string>();
  for (const interrupt of interrupts) {
    const interruptId = interrupt.interruptId.trim();
    if (interruptId.length === 0) {
      throw new Error('agent_pending_interrupt_id_empty');
    }
    if (interruptIds.has(interruptId)) {
      throw new Error('agent_pending_interrupt_id_duplicate');
    }
    interruptIds.add(interruptId);
  }
}

function pendingInterruptCollectionsEqual(
  left: readonly PendingInterrupt[],
  right: readonly PendingInterrupt[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (interrupt, index) =>
        interrupt.interruptId === right[index]?.interruptId &&
        JSON.stringify(interrupt.payload) === JSON.stringify(right[index]?.payload)
    )
  );
}
