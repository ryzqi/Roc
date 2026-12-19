import { randomUUID } from 'node:crypto';

import type { Database as DatabaseConnection } from 'better-sqlite3';

import type {
  AgentCapabilityPreview,
  ChatPersistedAttachment,
  ChatResumeDecision,
  ChatRunEvent,
  EnabledCapabilities,
  RunExecutionSnapshot,
  SessionMessageEntry,
  SessionMessagePhase,
  SessionMessageSearchRequest,
  SessionMessageSearchResult,
  TaskAcceptance,
  TaskEvent,
  TaskKind,
  TaskRun,
  TaskStatus
} from '../../../shared/types';
import { taskSourceFromRunSnapshot } from '../../../shared/agent-task-source';
import {
  approvalDecisionPayloadSchema,
  humanQuestionAnsweredPayloadSchema,
  taskEventSchema
} from '../../../shared/schemas/task-event';
import { parseStoredJsonObject } from '../../infrastructure/stored-json';
import type { RunFailure } from '../../services/deep-agent/types';
import type { CheckpointRecoveryReader } from '../../services/deep-agent/operation-recovery';
import { RocSqliteCheckpointer } from '../../services/deep-agent/sqlite-checkpointer';
import { AgentToolEffectStore } from '../../services/deep-agent/tool-effect-store';
import { TaskContractStore } from '../../services/deep-agent/task-contract-store';
import { RunUsageLedger, runInputEventId } from '../../services/deep-agent/run-usage-ledger';
import {hashToolInput as inputHash} from '../../services/deep-agent/tool-effect-store';
import type { ChatCorrectRunRequest, ChatRunInputsRequest, ChatChangeRunInputRequest } from '../../../shared/schemas/chat';
import { RocDomainError } from '../../services/errors';
import { AgentRunEventLog } from './run-event-log';
import type { PendingInterrupt } from './interrupt-projection';
import { AgentInterruptProjection, assertPendingInterrupts, assertCurrentApprovalPayload } from './interrupt-projection';
import { mapTaskRun, type TaskRunRow } from './task-run-mapper';
import {
  createRunExecutionSnapshot,
  parseRunExecutionSnapshot,
  type RunExecutionSnapshotSeed
} from './run-execution-snapshot';
import {
  AgentRunTelemetryAccumulator,
  AgentRunTelemetryRepository,
  assertAgentRunTelemetryIdentity,
  calculateAgentRunTelemetryDurationMs,
  type AgentRunTelemetryV1
} from './run-telemetry';

type TaskEventRow = {
  id: string;
  thread_id: string;
  run_id: string;
  type: TaskEvent['type'];
  payload_json: string;
  created_at: string;
};

type SessionMessageRow = {
  id: string;
  thread_id: string;
  thread_title: string | null;
  role: SessionMessageEntry['role'];
  content: string;
  phase: SessionMessagePhase;
  token_count: number | null;
  workspace_hash: string | null;
  created_at: string;
};

type SessionMessageSearchRow = SessionMessageRow & {
  snippet: string;
};

/** session_messages_fts 使用 trigram 分词，少于 3 个字符的词无法命中索引。 */
const TRIGRAM_MIN_TERM_CHARS = 3;
const SCAN_SNIPPET_CHARS = 160;
const SCAN_SNIPPET_LEAD_CHARS = 40;

type RunStateRow = {
  id: string;
  status: TaskStatus;
  state_version: number;
  thread_id: string;
};

type StartupRunRow = RunStateRow & {
  model_id: string | null;
  provider_id: string | null;
};

const unsupportedRunCode = 'agent_run_mode_unsupported';
const unsupportedRunMessage = '此运行的模式不受支持，不能继续。请开始新对话。';
// Reject unknown persisted modes before loading checkpoints or offering continuation.
// Never translate a stored mode into a supported mode.
const unsupportedStoredRun = `(t.kind NOT IN ('chat','background') OR json_extract(
  CASE WHEN json_valid(r.snapshot_json) THEN r.snapshot_json ELSE '{}' END, '$.mode') NOT IN ('run','task'))`;
const activeStartupStatuses = "('waiting_next_turn', 'dispatch_pending', 'running', 'recovering', 'waiting_user')";

type RestartEvidence = {
  hasCheckpoint: boolean;
  hasInFlightEffect: boolean;
};

type TerminalFailureInput = {
  code: string;
  diagnostic?: RunFailure['diagnostic'];
  endedAt: string;
  error: string;
  modelId: string;
  providerId: string;
  retryable: boolean;
  runId: string;
  status: 'failed' | 'interrupted';
  suggestion?: RunFailure['suggestion'];
};

export type ResumeDispatchAudit =
  | {
      type: 'approval_decision';
      payload: {
        interruptId: string;
        decisions: readonly ChatResumeDecision[];
      };
    }
  | {
      type: 'human_question_answered';
      payload: {
        interruptId: string;
        answer: string;
      };
      sessionMessage: {
        content: string;
        workspaceHash: string | null;
      };
    };

export type RecordedResumeValue =
  | {
      decisions: ChatResumeDecision[];
    }
  | {
      answer: string;
    };

const allowedRunTransitions: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  draft: [],
  pending_confirmation: [],
  dispatch_pending: ['running', 'waiting_user', 'recovering', 'failed', 'cancelled', 'interrupted'],
  running: ['waiting_user', 'recovering', 'completed', 'failed', 'cancelled', 'interrupted'],
  recovering: ['running', 'failed', 'cancelled', 'interrupted'],
  paused: [],
  waiting_user: ['dispatch_pending', 'running', 'cancelled', 'interrupted'],
  waiting_next_turn: ['dispatch_pending', 'running', 'waiting_user', 'recovering', 'completed', 'failed', 'cancelled', 'interrupted'],
  failed: [],
  cancelled: [],
  completed: [],
  interrupted: ['dispatch_pending'],
  archived: []
};

type AgentCheckpointReader = Pick<CheckpointRecoveryReader, 'hasCheckpoint' | 'readPendingInterrupts'> &
  Partial<Pick<RocSqliteCheckpointer, 'latestRootCheckpointRunId'>>;

export class AgentSessionRepository {
  private readonly runTelemetryRepository: AgentRunTelemetryRepository;
  private readonly checkpointer: AgentCheckpointReader;
  private readonly runEventLog: Pick<AgentRunEventLog, 'recordRunEvent'>;
  private readonly toolEffectStore: Pick<AgentToolEffectStore, 'hasUnknown' | 'markRestartedUnknown' | 'markStoppedUnknown'>;
  readonly taskContracts: TaskContractStore;
  readonly interruptProjection: AgentInterruptProjection;
  readonly usageLedger: RunUsageLedger;

  constructor(
    private readonly db: DatabaseConnection,
    dependencies: {
      checkpointer?: AgentCheckpointReader;
      interruptProjection?: AgentInterruptProjection;
      runEventLog?: Pick<AgentRunEventLog, 'recordRunEvent'>;
      toolEffectStore?: Pick<AgentToolEffectStore, 'hasUnknown' | 'markRestartedUnknown' | 'markStoppedUnknown'>;
    } = {}
  ) {
    this.checkpointer = dependencies.checkpointer ?? new RocSqliteCheckpointer(db);
    this.runEventLog = dependencies.runEventLog ?? new AgentRunEventLog(db);
    this.runTelemetryRepository = new AgentRunTelemetryRepository(db);
    this.runTelemetryRepository.pruneExpired(new Date().toISOString());
    this.toolEffectStore = dependencies.toolEffectStore ?? new AgentToolEffectStore(db);
    this.taskContracts = new TaskContractStore(db);
    this.usageLedger = new RunUsageLedger(db);
    this.interruptProjection =
      dependencies.interruptProjection ?? new AgentInterruptProjection(db, this.checkpointer);
  }

  createTaskRun(input: {
    userInput: string;
    capabilityPreview: AgentCapabilityPreview;
    snapshot: RunExecutionSnapshotSeed;
    threadKind: TaskKind;
    threadId?: string;
    researchProjectId?: string | null;
    attachments?: ChatPersistedAttachment[];
  }): TaskRun {
    const now = new Date().toISOString();
    const runId = `run_${randomUUID()}`;
    const eventId = `event_${randomUUID()}`;
    const existingThreadId = input.threadId === undefined ? null : requireNonEmpty(input.threadId, 'thread_id_empty');
    const threadId = existingThreadId === null ? `thread_${randomUUID()}` : existingThreadId;
    if (existingThreadId !== null) this.assertThreadAcceptsRun(existingThreadId);
    const hasExistingThread = existingThreadId !== null && this.hasActiveThread(threadId);
    if (existingThreadId !== null && this.findActiveRun(threadId) !== null) {
      throw createThreadRunConflictError(threadId);
    }
    const runNumber = existingThreadId === null || !hasExistingThread ? 1 : this.nextRunNumber(threadId);
    const snapshot = createRunExecutionSnapshot({
      runId,
      threadId,
      inputMessageId: eventId,
      snapshot: input.snapshot
    });
    if (snapshot.capabilityManifest.manifestHash !== input.capabilityPreview.manifest.manifestHash) {
      throw new Error('run_execution_snapshot_manifest_mismatch');
    }
    const enabledCapabilities = snapshot.capabilityManifest.resolvedCapabilities;
    const enabledCapabilitiesJson = JSON.stringify(enabledCapabilities);
    const taskRun: TaskRun = {
      id: runId,
      threadId,
      runNumber,
      userInput: input.userInput,
      status: 'waiting_next_turn',
      startedAt: now,
      endedAt: null,
      modelId: snapshot.model.modelId,
      enabledCapabilities
    };
    const userMessagePayload: {
      role: 'user';
      content: string;
      enabledCapabilities: EnabledCapabilities;
      attachments?: ChatPersistedAttachment[];
    } = {
      role: 'user',
      content: input.userInput,
      enabledCapabilities
    };
    if (input.attachments !== undefined && input.attachments.length > 0) {
      userMessagePayload.attachments = input.attachments;
    }

    try {
      this.db
        .transaction(() => {
        if (existingThreadId === null || !hasExistingThread) {
          this.db
            .prepare(
              `INSERT INTO agent_threads (id, kind, title, goal, status, created_at, updated_at, research_project_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(threadId, input.threadKind, input.userInput.trim().slice(0, 60), input.userInput, 'waiting_next_turn', now, now, input.researchProjectId === undefined ? null : input.researchProjectId);
        } else {
          this.db
            .prepare('UPDATE agent_threads SET status = ?, updated_at = ? WHERE id = ?')
            .run('waiting_next_turn', now, threadId);
        }

        this.db
          .prepare(
            `INSERT INTO agent_runs
             (id, thread_id, run_number, user_input, status, started_at, ended_at, provider_id, model_id,
              enabled_capabilities_json, workspace_path, task_source, workflow_hint, snapshot_json, snapshot_version,
              snapshot_error_code, state_version, run_origin, dispatch_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            runId,
            threadId,
            runNumber,
            input.userInput,
            'waiting_next_turn',
            now,
            null,
            snapshot.model.providerId,
            snapshot.model.modelId,
            enabledCapabilitiesJson,
            snapshot.workspace === null ? null : snapshot.workspace.path,
            taskSourceFromRunSnapshot(snapshot),
            snapshot.workflowHint,
            JSON.stringify(snapshot),
            snapshot.schemaVersion,
            null,
            1,
            snapshot.runOrigin,
            snapshot.dispatchKey
          );

        this.taskContracts.initialize(runId, snapshot.taskContract);

        this.runTelemetryRepository.save(
          new AgentRunTelemetryAccumulator({ existing: null, run: taskRun, snapshot }).snapshot(),
          now
        );

        this.db
          .prepare(
            `INSERT INTO agent_run_leases (thread_id, run_id, acquired_at)
             VALUES (?, ?, ?)`
          )
          .run(threadId, runId, now);

        this.insertEvent({
          id: eventId,
          threadId,
          runId,
          type: 'message',
          payload: userMessagePayload,
          createdAt: now
        });
        this.insertEvent({
          id: `event_${randomUUID()}`,
          threadId,
          runId,
          type: 'context_manifest',
          payload: {
            manifest: snapshot.capabilityManifest,
            requestedCapabilities: snapshot.capabilityManifest.requestedCapabilities,
            resolvedCapabilities: snapshot.capabilityManifest.resolvedCapabilities,
            skippedCapabilities: snapshot.capabilityManifest.skippedCapabilities,
            toolCards: input.capabilityPreview.toolCards,
            skillCards: input.capabilityPreview.skillCards,
            untrustedContextPolicy: snapshot.capabilityManifest.untrustedContextPolicy
          },
          createdAt: now
        });
        this.insertEvent({
          id: `event_${randomUUID()}`,
          threadId,
          runId,
          type: 'agent_update',
          payload: {
            status: 'running',
            providerId: snapshot.model.providerId,
            modelId: snapshot.model.modelId
          },
          createdAt: now
        });
        const runStartedEvent: ChatRunEvent = {
          type: 'run_started',
          runId,
          mode: snapshot.mode,
          threadId,
          providerId: snapshot.model.providerId,
          modelId: snapshot.model.modelId,
          createdAt: now
        };
        this.runEventLog.recordRunEvent(runStartedEvent, now);
        })();
    } catch (error) {
      if (isThreadLeaseConflict(error)) {
        throw createThreadRunConflictError(threadId);
      }
      throw error;
    }

    return taskRun;
  }

  findRun(id: string): TaskRun | null {
    const row = this.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id) as TaskRunRow | undefined;
    return row === undefined ? null : mapTaskRun(row);
  }

  getRun(id: string): TaskRun {
    const run = this.findRun(id);
    if (run === null) throw new Error('task_run_not_found');
    return run;
  }

  findWaitingUserRun(threadId: string): TaskRun | null {
    const row = this.db.prepare(
      `SELECT * FROM agent_runs WHERE thread_id = ? AND status = 'waiting_user'
       ORDER BY run_number DESC LIMIT 1`
    ).get(threadId) as TaskRunRow | undefined;
    return row === undefined || this.isUnsupportedRun(row.id) ? null : mapTaskRun(row);
  }

  isUnsupportedRun(runId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM agent_runs r JOIN agent_threads t ON t.id=r.thread_id
      WHERE r.id=? AND ${unsupportedStoredRun}`).get(runId) !== undefined;
  }

  assertRunMayExecute(runId: string): void {
    if (this.isUnsupportedRun(runId)) throw new RocDomainError({
      code: unsupportedRunCode, category: 'conflict', retryable: false, message: unsupportedRunMessage
    });
  }

  assertThreadAcceptsRun(threadId: string): void {
    // A fresh start on an existing thread still loads its LangGraph checkpoint.
    if (this.hasUnsupportedRunHistory(threadId)) throw new RocDomainError({
      code: unsupportedRunCode, category: 'conflict', retryable: false, message: unsupportedRunMessage
    });
  }

  private hasUnsupportedRunHistory(threadId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM agent_threads t WHERE t.id=? AND
      (t.kind NOT IN ('chat','background') OR EXISTS(SELECT 1 FROM agent_runs r WHERE r.thread_id=t.id AND ${unsupportedStoredRun}))`)
      .get(threadId) !== undefined;
  }

  getRunTelemetry(runId: string): AgentRunTelemetryV1 | null {
    this.assertRunMayExecute(runId);
    this.runTelemetryRepository.pruneExpired(new Date().toISOString());
    const telemetry = this.runTelemetryRepository.get(runId);
    if (telemetry === null) return null;
    assertAgentRunTelemetryIdentity(telemetry, this.getRun(runId), this.getRunExecutionSnapshot(runId));
    return telemetry;
  }

  saveLiveRunTelemetry(telemetry: AgentRunTelemetryV1, updatedAt: string): void {
    this.db.transaction(() => {
      const run = this.getRun(telemetry.correlation.runId);
      // Terminal transitions own their atomic telemetry write; late callbacks cannot overwrite it.
      if (isTerminalRunStatus(run.status) || telemetry.terminal.status !== null) return;
      this.saveTelemetryForRunState(telemetry, run, updatedAt);
    })();
  }

  findRunByDispatchKey(dispatchKey: string): TaskRun | null {
    const normalizedDispatchKey = requireNonEmpty(dispatchKey, 'agent_run_dispatch_key_empty');
    const row = this.db
      .prepare('SELECT * FROM agent_runs WHERE dispatch_key = ?')
      .get(normalizedDispatchKey) as TaskRunRow | undefined;
    if (row === undefined) {
      return null;
    }
    return mapTaskRun(row);
  }

  getRunTransitionState(runId: string): { stateVersion: number; status: TaskStatus } {
    const row = this.db
      .prepare('SELECT status, state_version FROM agent_runs WHERE id = ?')
      .get(runId) as { status: TaskStatus; state_version: number } | undefined;
    if (row === undefined) {
      throw new Error('task_run_not_found');
    }
    return {
      stateVersion: row.state_version,
      status: row.status
    };
  }

  getRunExecutionSnapshot(runId: string): RunExecutionSnapshot {
    this.assertRunMayExecute(runId);
    const row = this.db
      .prepare(
        `SELECT id, thread_id, status, state_version, provider_id, model_id,
                snapshot_json, snapshot_version, snapshot_error_code, started_at
         FROM agent_runs
         WHERE id = ?`
      )
      .get(runId) as
      | {
          id: string;
          thread_id: string;
          status: TaskStatus;
          state_version: number;
          provider_id: string | null;
          model_id: string | null;
          snapshot_json: string | null;
          snapshot_version: number | null;
          snapshot_error_code: string | null;
          started_at: string;
        }
      | undefined;
    if (row === undefined) {
      throw new Error('task_run_not_found');
    }
    if (row.snapshot_version !== 11) {
      this.quarantineRunSnapshot(row, 'run_execution_snapshot_unsupported_version');
      throw new Error('run_execution_snapshot_unsupported_version');
    }
    if (row.snapshot_json === null) {
      this.quarantineRunSnapshot(row, 'run_execution_snapshot_missing');
      throw new Error('run_execution_snapshot_missing');
    }
    let storedSnapshot: unknown;
    try {
      storedSnapshot = JSON.parse(row.snapshot_json) as unknown;
    } catch {
      this.quarantineRunSnapshot(row, 'run_execution_snapshot_json_invalid');
      throw new Error('run_execution_snapshot_json_invalid');
    }
    try {
      const snapshotVersion = (storedSnapshot as { schemaVersion?: unknown } | null)?.schemaVersion;
      if (snapshotVersion !== row.snapshot_version) {
        throw new Error('run_execution_snapshot_version_mismatch');
      }
      const snapshot = parseRunExecutionSnapshot(storedSnapshot);
      if (snapshot.runId !== row.id || snapshot.threadId !== row.thread_id) {
        throw new Error('run_execution_snapshot_identity_mismatch');
      }
      return snapshot;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '';
      // 旧协议不是损坏数据；保留原审批和未知效果，不执行隔离流程的状态写入。
      if (errorMessage === 'run_tool_protocol_unsupported') throw error;
      const code = [
        'run_execution_snapshot_identity_mismatch',
        'run_execution_snapshot_version_mismatch',
        'run_execution_snapshot_inputs_invalid'
      ].includes(errorMessage)
        ? errorMessage
        : 'run_execution_snapshot_corrupt';
      this.quarantineRunSnapshot(row, code);
      throw new Error(code);
    }
  }

  transitionRun(input: { endedAt: string | null; runId: string; status: TaskStatus }): TaskRun {
    return this.db.transaction(() =>
      this.transitionRunInTransaction({
        endedAt: input.endedAt,
        expected: null,
        runId: input.runId,
        status: input.status,
        updatedAt: new Date().toISOString()
      }).run
    )();
  }

  // 只有仍停在 dispatch_pending 的 run 才允许开跑：调度回调触发时 run 可能已被取消或已进入
  // waiting_user（状态表允许 waiting_user → running，光靠转移表挡不住），此时返回 null 表示这次调度作废。
  beginRunExecution(runId: string): TaskRun | null {
    return this.db.transaction(() => {
      if (this.readRunStatus(runId) !== 'dispatch_pending') {
        return null;
      }
      this.assertRunMayExecute(runId);
      return this.transitionRunInTransaction({
        endedAt: null,
        expected: null,
        runId,
        status: 'running',
        updatedAt: new Date().toISOString()
      }).run;
    })();
  }

  enqueueRunInput(input: ChatCorrectRunRequest): { sequence: number } {
    return this.db.transaction(() => {
      this.assertRunMayExecute(input.runId);
      const run = this.getRun(input.runId);
      if (input.threadId !== undefined && run.threadId !== input.threadId) throw new Error('run_input_thread_mismatch');
      if (input.submissionId.startsWith('task-handoff:')) throw new Error('run_input_submission_id_reserved');
      const existing = this.usageLedger.readRunInputs(run.id).find(item => item.submissionId === input.submissionId);
      const kind = input.kind ?? 'steer';
      const original = inputHash({kind, content: input.content});
      if (existing) {
        const saved = this.db.prepare('SELECT original_hash FROM agent_run_input_state WHERE sequence=?')
          .pluck().get(existing.sequence);
        if ((saved ?? inputHash({kind: existing.kind, content: existing.content})) !== original) throw new Error('run_correction_input_drift');
        return {sequence: existing.sequence};
      }
      const sequence = this.usageLedger.enqueueCorrection(run.id, input.submissionId, input.content);
      this.insertEvent({ id: runInputEventId(run.id, input.submissionId), runId: run.id, threadId: run.threadId,
        type: 'message', payload: { role: 'user', content: input.content, runInput: { submissionId: input.submissionId, kind } },
        createdAt: new Date().toISOString() });
      const message = this.recordSessionMessage({ threadId: run.threadId, role: 'user', content: input.content });
      this.db.prepare(`INSERT INTO agent_run_input_state(sequence, session_message_id, original_hash) VALUES(?,?,?)`)
        .run(sequence, message.id, original);
      return { sequence };
    }).immediate();
  }

  changeRunInput(input: ChatChangeRunInputRequest) {
    const {runId, threadId, submissionId, expectedRevision, content} = input;
    return this.db.transaction(() => {
      this.assertRunMayExecute(runId);
      const run = this.getRun(runId);
      if (run.threadId !== threadId) throw new Error('run_input_thread_mismatch');
      if (submissionId.startsWith('task-handoff:')) throw new Error('run_input_submission_id_reserved');
      const item = this.usageLedger.readRunInputs(runId).find(entry => entry.submissionId === submissionId);
      if (!item) throw new Error('run_input_missing');
      const change = inputHash({content});
      const previous = this.db.prepare('SELECT change_hash FROM agent_run_input_changes WHERE sequence=? AND revision=?')
        .pluck().get(item.sequence, expectedRevision);
      if (previous !== undefined || item.revision !== expectedRevision || item.status !== 'queued' ||
          !['dispatch_pending','running','recovering','waiting_user'].includes(run.status)) {
        return {threadId, runId, item, applied: previous === change};
      }
      const now = new Date().toISOString();
      const state = this.db.prepare(`UPDATE agent_run_input_state SET revision=revision+1, withdrawn_at=?
        WHERE sequence=? AND revision=? AND claimed_at IS NULL AND withdrawn_at IS NULL RETURNING session_message_id`)
        .get(content === null ? now : null, item.sequence, expectedRevision) as {session_message_id: string} | undefined;
      if (!state) throw new Error('run_input_change_conflict');
      const text = content ?? '已撤回补充指令';
      const inbox = this.db.prepare(`UPDATE agent_run_inbox SET content=? WHERE sequence=? AND run_id=? AND submission_id=? AND consumed_at IS NULL`)
        .run(text, item.sequence, runId, submissionId);
      const event = this.db.prepare(`UPDATE agent_events SET payload_json=json_set(payload_json,'$.content',?)
        WHERE id=? AND thread_id=? AND run_id=? AND type='message'`).run(text, runInputEventId(runId, submissionId), threadId, runId);
      const message = this.db.prepare(`UPDATE session_messages SET content=? WHERE id=? AND thread_id=? AND role='user'`)
        .run(text, state.session_message_id, threadId);
      if (!inbox.changes || !event.changes || !message.changes) throw new Error('run_input_change_conflict');
      this.db.prepare('INSERT INTO agent_run_input_changes(sequence,revision,change_hash,changed_at) VALUES(?,?,?,?)')
        .run(item.sequence, expectedRevision, change, now);
      item.content = text; item.revision++;
      if (content === null) item.status = 'withdrawn';
      return {threadId, runId, item, applied: true};
    }).immediate();
  }

  readRunInputs(input: ChatRunInputsRequest) {
    const run = this.getRun(input.runId);
    if (run.threadId !== input.threadId) throw new Error('run_input_thread_mismatch');
    return { ...input, items: this.usageLedger.readRunInputs(run.id).filter(item => !item.submissionId.startsWith('task-handoff:')) };
  }

  completeRunAtomically(input: {
    assistantMessage: string;
    validatedResponse?: string;
    durationMs: number;
    endedAt: string;
    modelId: string;
    providerId: string;
    runId: string;
    runStartedAt: string;
    summary: string;
    telemetry: AgentRunTelemetryV1;
    taskAcceptance: TaskAcceptance | null;
    workspaceHash: string | null;
  }): { event: TaskEvent; message: SessionMessageEntry; run: TaskRun; acceptanceEvent: TaskEvent | null; acceptanceRunEvent: ChatRunEvent | null } {
    return this.db.transaction(() => {
      // Submission and terminal transition share the SQLite write lock. An accepted input
      // either gets another graph turn, or its submission sees the terminal run and fails.
      if (this.usageLedger.hasPendingInputs(input.runId)) throw new Error('agent_run_pending_input');
      const transition = this.transitionRunInTransaction({
        endedAt: input.endedAt,
        expected: null,
        runId: input.runId,
        status: 'completed',
        updatedAt: input.endedAt
      });
      this.interruptProjection.record({
        runId: input.runId,
        threadId: transition.run.threadId,
        interrupts: []
      });
      this.saveTelemetryForRunState(input.telemetry, transition.run, input.endedAt);

      const message: SessionMessageEntry = {
        id: `smsg_${randomUUID()}`,
        threadId: transition.run.threadId,
        threadTitle: this.findThreadTitle(transition.run.threadId),
        role: 'assistant',
        content: input.assistantMessage,
        phase: 'visible',
        tokenCount: null,
        workspaceHash: input.workspaceHash,
        createdAt: input.endedAt
      };
      this.db
        .prepare(
          `INSERT INTO session_messages (id, thread_id, role, content, token_count, phase, workspace_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          message.id,
          message.threadId,
          message.role,
          message.content,
          message.tokenCount,
          message.phase,
          message.workspaceHash,
          message.createdAt
        );

      const event: TaskEvent = {
        id: `event_${randomUUID()}`,
        threadId: transition.run.threadId,
        runId: transition.run.id,
        type: 'message',
        payload: {
          role: 'assistant',
          content: input.assistantMessage,
          providerId: input.providerId,
          modelId: input.modelId
        },
        createdAt: input.endedAt
      };
      this.insertEvent(event);
      this.insertEvent({
        id: `event_${randomUUID()}`,
        threadId: transition.run.threadId,
        runId: transition.run.id,
        type: 'agent_update',
        payload: {
          providerId: input.providerId,
          modelId: input.modelId,
          finishReason: 'stop',
          durationMs: input.durationMs,
          summary: input.summary
        },
        createdAt: input.endedAt
      });

      let acceptanceEvent: TaskEvent | null = null;
      let acceptanceRunEvent: ChatRunEvent | null = null;
      if (input.taskAcceptance !== null) {
        this.taskContracts.saveReport(input.runId, input.taskAcceptance);
        acceptanceEvent = {
          id: `event_${randomUUID()}`,
          threadId: transition.run.threadId,
          runId: transition.run.id,
          type: 'task_acceptance',
          payload: input.taskAcceptance,
          createdAt: input.endedAt
        };
        this.insertEvent(acceptanceEvent);
        acceptanceRunEvent = { type: 'task_acceptance', runId: input.runId, report: input.taskAcceptance };
        this.runEventLog.recordRunEvent(acceptanceRunEvent, input.endedAt);
      }

      const runCompletedEvent: ChatRunEvent = {
        type: 'run_completed',
        runId: transition.run.id,
        threadId: transition.run.threadId,
        providerId: input.providerId,
        modelId: input.modelId,
        createdAt: input.runStartedAt,
        durationMs: input.durationMs,
        summary: input.summary,
        assistantMessage: input.assistantMessage,
        ...(input.validatedResponse === undefined ? {} : { validatedResponse: input.validatedResponse })
      };
      this.runEventLog.recordRunEvent(runCompletedEvent, input.endedAt);

      this.db
        .prepare(
          `INSERT INTO agent_outbox (id, event_type, run_id, thread_id, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          `outbox_${randomUUID()}`,
          'run_completed',
          transition.run.id,
          transition.run.threadId,
          JSON.stringify({
            assistantMessage: input.assistantMessage,
            ...(input.validatedResponse === undefined ? {} : { validatedResponse: input.validatedResponse }),
            durationMs: input.durationMs,
            finishReason: 'stop',
            modelId: input.modelId,
            providerId: input.providerId,
            summary: input.summary
          }),
          input.endedAt
        );

      return {
        event,
        message,
        run: transition.run,
        acceptanceEvent,
        acceptanceRunEvent
      };
    })();
  }

  recordTaskAcceptance(runId: string, report: TaskAcceptance): TaskEvent {
    return this.db.transaction(() => {
      const run = this.getRun(runId);
      this.taskContracts.saveReport(runId, report);
      const event = taskEventSchema.parse({
        id: `event_${randomUUID()}`,
        threadId: run.threadId,
        runId,
        type: 'task_acceptance',
        payload: report,
        createdAt: new Date().toISOString()
      });
      this.insertEvent(event);
      this.runEventLog.recordRunEvent({ type: 'task_acceptance', runId, report }, event.createdAt);
      return event;
    })();
  }

  hasCheckpoint(runId: string): boolean {
    return this.checkpointer.hasCheckpoint(this.getRun(runId).threadId);
  }

  async hasOwnedRetryCheckpoint(runId: string, threadId: string): Promise<boolean> {
    return await this.checkpointer.latestRootCheckpointRunId?.(threadId) === runId;
  }

  async assertCheckpointResumeThreadHead(run: TaskRun): Promise<void> {
    this.assertLatestThreadRun(run);
    const owner = await this.checkpointer.latestRootCheckpointRunId?.(run.threadId);
    if (owner != null && owner !== run.id) throw createSupersededCheckpointError();
    if (owner == null && this.hasUnsupportedRunHistory(run.threadId)) {
      throw new RocDomainError({code: 'agent_checkpoint_resume_owner_unverified', category: 'conflict', retryable: false,
        message: '无法确认此恢复点属于当前运行。请开始新对话。'});
    }
  }

  verifyMixedThreadCheckpointOwner(run: TaskRun): Promise<void> | null {
    // An interrupt in a mixed legacy thread can have come from the previous
    // graph. Only a checkpoint recorded for this exact run is resumable.
    return this.hasUnsupportedRunHistory(run.threadId) ? this.assertCheckpointResumeThreadHead(run) : null;
  }

  private assertLatestThreadRun(run: TaskRun): void {
    const newer = this.db.prepare('SELECT 1 FROM agent_runs WHERE thread_id=? AND run_number>? LIMIT 1')
      .get(run.threadId, run.runNumber);
    if (newer !== undefined) throw createSupersededCheckpointError();
  }

  hasDispatchedEffects(runId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM agent_tool_effects WHERE run_id=? AND status <> 'reserved' LIMIT 1`)
      .get(runId) !== undefined;
  }

  requiresEffectReconciliation(runId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM agent_tool_effects
      WHERE run_id = ? AND status IN ('in_progress', 'unknown') LIMIT 1`).get(runId) !== undefined;
  }

  /** Commit the stop, fenced leases and recovery handoff as one durable decision. */
  interruptRunForEffectsAtomically(input: Omit<TerminalFailureInput, 'status'> & { telemetry: AgentRunTelemetryV1 }): {
    report: TaskAcceptance; event: TaskEvent;
  } {
    return this.db.transaction(() => {
      this.toolEffectStore.markStoppedUnknown(input.runId);
      this.writeTerminalFailureInTransaction({...input, status: 'interrupted'}, input.telemetry);
      this.taskContracts.createUnverifiedReport(input.runId, input.error);
      const handoff = this.taskContracts.saveHandoff(input.runId, {
        reason: 'effect_reconciliation', checkpointPresent: this.hasCheckpoint(input.runId)
      });
      const report = handoff.acceptanceReport!;
      return {report, event: this.recordTaskAcceptance(input.runId, report)};
    }).immediate();
  }

  failRunAtomically(input: Omit<TerminalFailureInput, 'status'> & { telemetry: AgentRunTelemetryV1 }): {
    event: TaskEvent;
    run: TaskRun;
  } {
    return this.db.transaction(() => this.writeTerminalFailureInTransaction({ ...input, status: 'failed' }, input.telemetry))();
  }

  interruptRunAtomically(input: Omit<TerminalFailureInput, 'status'> & { telemetry: AgentRunTelemetryV1 }): {
    event: TaskEvent;
    run: TaskRun;
  } {
    return this.db.transaction(() => this.writeTerminalFailureInTransaction({ ...input, status: 'interrupted' }, input.telemetry))();
  }

  reconcileStartupRuns(): TaskRun[] {
    const reconciled = this.interruptUnsupportedRunsAtStartup();
    const candidates = this.db
      .prepare(
        `SELECT id, thread_id, status, state_version, provider_id, model_id
         FROM agent_runs
         WHERE snapshot_json IS NOT NULL
           AND status IN ${activeStartupStatuses}`
      )
      .all() as StartupRunRow[];

    for (const candidate of candidates) {
      this.toolEffectStore.markRestartedUnknown(candidate.id);
      const evidence = this.readRestartEvidence(candidate);
      const canRecoverCheckpointInterrupts =
        evidence.hasCheckpoint &&
        !evidence.hasInFlightEffect &&
        (candidate.status === 'dispatch_pending' ||
          candidate.status === 'waiting_user' ||
          candidate.status === 'running');
      const checkpointInterrupts = canRecoverCheckpointInterrupts
        ? this.readRecoverableCheckpointInterrupts(candidate.id, candidate.thread_id)
        : null;
      if (
        candidate.status === 'dispatch_pending' &&
        evidence.hasCheckpoint &&
        !evidence.hasInFlightEffect &&
        checkpointInterrupts !== null
      ) {
        this.rollbackResumeDispatch({
          expectedStateVersion: candidate.state_version,
          expectedStatus: candidate.status,
          runId: candidate.id
        });
        this.ensureStartupHandoff(candidate.id, 'approval_pending');
        continue;
      }
      if (
        candidate.status === 'waiting_user' &&
        evidence.hasCheckpoint &&
        !evidence.hasInFlightEffect &&
        checkpointInterrupts !== null
      ) {
        this.verifyWaitingUserSnapshot(candidate.id);
        this.ensureStartupHandoff(candidate.id, 'approval_pending');
        continue;
      }
      if (
        candidate.status === 'running' &&
        evidence.hasCheckpoint &&
        !evidence.hasInFlightEffect &&
        checkpointInterrupts !== null
      ) {
        this.transitionRun({
          endedAt: null,
          runId: candidate.id,
          status: 'waiting_user'
        });
        this.verifyWaitingUserSnapshot(candidate.id);
        this.ensureStartupHandoff(candidate.id, 'approval_pending');
        continue;
      }
      const providerId = requireNonEmpty(candidate.provider_id, 'agent_run_provider_missing');
      const modelId = requireNonEmpty(candidate.model_id, 'agent_run_model_missing');
      const restartFailure = readRestartFailure(evidence);
      const endedAt = new Date().toISOString();
      const run = this.getRun(candidate.id);
      const existingTelemetry = this.runTelemetryRepository.get(candidate.id);
      if (existingTelemetry === null) {
        throw new Error('agent_run_telemetry_missing');
      }
      const telemetry = new AgentRunTelemetryAccumulator({
        existing: existingTelemetry,
        run,
        snapshot: this.getRunExecutionSnapshot(candidate.id)
      });
      telemetry.markTerminal({
        status: 'interrupted',
        durationMs: calculateAgentRunTelemetryDurationMs(run.startedAt, endedAt),
        errorCode: restartFailure.code,
        retryable: restartFailure.retryable,
        cancelSource: null
      });
      const terminal = this.interruptRunAtomically({
        code: restartFailure.code,
        endedAt,
        error: restartFailure.message,
        modelId,
        providerId,
        retryable: restartFailure.retryable,
        runId: candidate.id,
        telemetry: telemetry.snapshot()
      });
      this.ensureStartupHandoff(candidate.id, 'restart');
      reconciled.push(terminal.run);
    }

    return reconciled;
  }

  private interruptUnsupportedRunsAtStartup(): TaskRun[] {
    const unsupported = this.db.prepare(`
      SELECT r.id, r.thread_id, r.status, r.state_version, r.provider_id, r.model_id
      FROM agent_runs r JOIN agent_threads t ON t.id=r.thread_id
      WHERE ${unsupportedStoredRun} AND r.status IN ${activeStartupStatuses}
    `).all() as StartupRunRow[];
    return unsupported.map(row => this.db.transaction(() => {
      this.toolEffectStore.markRestartedUnknown(row.id);
      return this.writeTerminalFailureInTransaction({
        code: unsupportedRunCode, endedAt: new Date().toISOString(), error: unsupportedRunMessage,
        modelId: row.model_id, providerId: row.provider_id, retryable: false,
        runId: row.id, status: 'interrupted'
      }, null, {retainPendingRecords: true}).run;
    })());
  }

  private ensureStartupHandoff(runId: string, reason: 'approval_pending' | 'restart'): void {
    let changed = false;
    if (this.taskContracts.readReport(runId) === null) {
      this.taskContracts.createUnverifiedReport(runId, 'Process restarted before task acceptance was recorded.');
      changed = true;
    }
    if (this.taskContracts.readHandoff(runId) === null) {
      this.taskContracts.saveHandoff(runId, {
        reason,
        checkpointPresent: this.hasCheckpoint(runId)
      });
      changed = true;
    }
    if (changed) this.recordTaskAcceptance(runId, this.taskContracts.readReport(runId)!);
  }

  markRunInterrupted(input: {
    interrupts: readonly PendingInterrupt[];
    runId: string;
    revokePendingExecutionGrants?: () => void;
    telemetry: AgentRunTelemetryV1;
    threadId: string;
  }): { events: TaskEvent[]; run: TaskRun } {
    assertPendingInterrupts(input.interrupts);
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      const transition = this.transitionRunInTransaction({
        endedAt: null,
        expected: null,
        runId: input.runId,
        status: 'waiting_user',
        updatedAt: now
      });
      if (transition.run.threadId !== input.threadId) {
        throw new Error('agent_pending_interrupt_thread_mismatch');
      }
      this.saveTelemetryForRunState(input.telemetry, transition.run, now);
      this.interruptProjection.record({
        runId: input.runId,
        threadId: input.threadId,
        interrupts: input.interrupts
      });
      const events = input.interrupts.map((interrupt) => taskEventSchema.parse({
        id: `event_${randomUUID()}`,
        threadId: input.threadId,
        runId: input.runId,
        type: interrupt.payload.kind === 'approval' ? 'approval_requested' : 'human_question_requested',
        payload:
          interrupt.payload.kind === 'approval'
            ? {
                interruptId: interrupt.interruptId,
                ...interrupt.payload.request
              }
            : {
                interruptId: interrupt.interruptId,
                question: interrupt.payload.question,
                context: interrupt.payload.context === undefined ? null : interrupt.payload.context,
                suggestedResponses:
                  interrupt.payload.suggestedResponses === undefined ? [] : interrupt.payload.suggestedResponses
              },
        createdAt: now
      }));
      for (const event of events) {
        this.insertEvent(event);
      }
      input.revokePendingExecutionGrants?.();
      return {
        events,
        run: transition.run
      };
    })();
  }

  // resume 派发是两阶段的：先把 run 移出 waiting_user 占位，再等调用方把执行流真正开起来，
  // 成功才提交 running 并消耗中断，失败必须退回 waiting_user 且保留中断。两阶段之间跨 await，
  // 所以这里持有 stateVersion 作 CAS —— await 期间 run 若被别处推进（cancel 等），
  // 提交与回滚都必须失败，光靠状态转移表挡不住（running → waiting_user 本身是合法转移）。
  async dispatchResume<TStream>(input: {
    audit: ResumeDispatchAudit;
    interruptId: string;
    openStream: (run: TaskRun) => Promise<TStream>;
    signal?: AbortSignal;
    runId: string;
  }): Promise<{ event: TaskEvent; run: TaskRun; stream: TStream }> {
    input.signal?.throwIfAborted();
    this.getRunExecutionSnapshot(input.runId);
    const ownerVerification = this.verifyMixedThreadCheckpointOwner(this.getRun(input.runId));
    if (ownerVerification !== null) {
      await ownerVerification;
      input.signal?.throwIfAborted();
    }
    const dispatch = this.beginResumeDispatch({
      expectedStateVersion: this.getRunTransitionState(input.runId).stateVersion,
      expectedStatus: 'waiting_user',
      interruptId: input.interruptId,
      runId: input.runId
    });
    let stream: TStream;
    try {
      stream = await input.openStream(dispatch.run);
      input.signal?.throwIfAborted();
    } catch (error) {
      this.rollbackResumeDispatch({
        expectedStateVersion: dispatch.stateVersion,
        expectedStatus: 'dispatch_pending',
        runId: input.runId
      });
      throw error;
    }
    let resumed: { event: TaskEvent; run: TaskRun };
    try {
      resumed = this.commitResumeDispatch({
        audit: input.audit,
        expectedStateVersion: dispatch.stateVersion,
        expectedStatus: 'dispatch_pending',
        interruptId: input.interruptId,
        runId: input.runId
      });
    } catch (error) {
      this.rollbackResumeDispatch({
        expectedStateVersion: dispatch.stateVersion,
        expectedStatus: 'dispatch_pending',
        runId: input.runId
      });
      throw error;
    }
    return { event: resumed.event, run: resumed.run, stream };
  }

  async dispatchCheckpointResume<TStream>(input: {
    openStream: (run: TaskRun) => Promise<TStream>;
    signal?: AbortSignal;
    continuation?: string;
    runId: string;
    telemetry: AgentRunTelemetryV1;
  }): Promise<{ run: TaskRun; stream: TStream }> {
    input.signal?.throwIfAborted();
    this.getRunExecutionSnapshot(input.runId);
    const previousRun = this.getRun(input.runId);
    await this.assertCheckpointResumeThreadHead(previousRun);
    input.signal?.throwIfAborted();
    const dispatch = this.beginCheckpointResumeDispatch({
      expectedStateVersion: this.getRunTransitionState(input.runId).stateVersion,
      runId: input.runId
    });
    let stream: TStream;
    try {
      stream = await input.openStream(dispatch.run);
      input.signal?.throwIfAborted();
    } catch (error) {
      this.rollbackCheckpointResumeDispatch({
        endedAt: previousRun.endedAt,
        expectedStateVersion: dispatch.stateVersion,
        runId: input.runId
      });
      throw error;
    }
    try {
      const run = this.commitCheckpointResumeDispatch({
        expectedStateVersion: dispatch.stateVersion,
        runId: input.runId,
        telemetry: input.telemetry,
        continuation: input.continuation
      });
      return { run, stream };
    } catch (error) {
      this.rollbackCheckpointResumeDispatch({
        endedAt: previousRun.endedAt,
        expectedStateVersion: dispatch.stateVersion,
        runId: input.runId
      });
      throw error;
    }
  }

  private beginCheckpointResumeDispatch(input: { expectedStateVersion: number; runId: string }):
    { run: TaskRun; stateVersion: number } {
    return this.db.transaction(() => {
      // Check again while claiming the run, after asynchronous model/checkpoint preparation.
      this.assertLatestThreadRun(this.getRun(input.runId));
      const transition = this.transitionRunInTransaction({
        endedAt: null,
        expected: { stateVersion: input.expectedStateVersion, status: 'interrupted' },
        runId: input.runId,
        status: 'dispatch_pending',
        updatedAt: new Date().toISOString()
      });
      if (this.interruptProjection.readPending({ runId: input.runId, threadId: transition.run.threadId }).interrupts.length > 0) {
        throw new Error('agent_pending_interrupt_collection_not_empty');
      }
      return transition;
    })();
  }

  private commitCheckpointResumeDispatch(input: {
    expectedStateVersion: number; runId: string; telemetry: AgentRunTelemetryV1; continuation?: string;
  }): TaskRun {
    return this.db.transaction(() => {
      // A failed or aborted stream preparation must leave the input inbox unchanged.
      if (input.continuation !== undefined) {
        this.taskContracts.enqueueCheckpointContinuation(input.runId, input.continuation, 'dispatch_pending');
      }
      const resumedAt = new Date().toISOString();
      const transition = this.transitionRunInTransaction({
        endedAt: null,
        expected: { stateVersion: input.expectedStateVersion, status: 'dispatch_pending' },
        runId: input.runId,
        status: 'running',
        updatedAt: resumedAt
      });
      this.saveTelemetryAfterCheckpointResume(input.telemetry, transition.run, resumedAt);
      return transition.run;
    })();
  }

  private saveTelemetryAfterCheckpointResume(telemetry: AgentRunTelemetryV1, run: TaskRun, updatedAt: string): void {
    const persisted = this.runTelemetryRepository.get(run.id);
    if (persisted === null) throw new Error('agent_run_telemetry_missing');
    const snapshot = this.getRunExecutionSnapshot(run.id);
    assertAgentRunTelemetryIdentity(persisted, run, snapshot);
    assertAgentRunTelemetryIdentity(telemetry, run, snapshot);
    if (persisted.terminal.status !== 'interrupted' || telemetry.terminal.status !== null) {
      throw new Error('agent_run_telemetry_checkpoint_resume_mismatch');
    }
    this.runTelemetryRepository.save(telemetry, updatedAt);
  }

  private rollbackCheckpointResumeDispatch(input: { endedAt: string | null; expectedStateVersion: number; runId: string }): TaskRun {
    return this.db.transaction(() => this.transitionRunInTransaction({
      endedAt: input.endedAt,
      expected: { stateVersion: input.expectedStateVersion, status: 'dispatch_pending' },
      runId: input.runId,
      status: 'interrupted',
      updatedAt: new Date().toISOString()
    }).run)();
  }

  private beginResumeDispatch(input: {
    expectedStateVersion: number;
    expectedStatus: TaskStatus;
    interruptId: string;
    runId: string;
  }): { run: TaskRun; stateVersion: number } {
    return this.db.transaction(() => {
      const transition = this.transitionRunInTransaction({
        endedAt: null,
        expected: { stateVersion: input.expectedStateVersion, status: input.expectedStatus },
        runId: input.runId,
        status: 'dispatch_pending',
        updatedAt: new Date().toISOString()
      });
      const pendingInterrupts = this.interruptProjection.readPending({
        runId: input.runId,
        threadId: transition.run.threadId
      }).interrupts;
      const pending = pendingInterrupts.find(interrupt => interrupt.interruptId === input.interruptId);
      if (pending === undefined) {
        throw new Error('agent_pending_interrupt_missing');
      }
      assertCurrentApprovalPayload(pending.payload);
      return transition;
    })();
  }

  private commitResumeDispatch(input: {
    audit: ResumeDispatchAudit;
    expectedStateVersion: number;
    expectedStatus: TaskStatus;
    interruptId: string;
    runId: string;
  }): { event: TaskEvent; run: TaskRun } {
    return this.db.transaction(() => {
      const createdAt = new Date().toISOString();
      const transition = this.transitionRunInTransaction({
        endedAt: null,
        expected: { stateVersion: input.expectedStateVersion, status: input.expectedStatus },
        runId: input.runId,
        status: 'running',
        updatedAt: createdAt
      });
      this.interruptProjection.consume({ runId: input.runId, interruptId: input.interruptId });
      if (input.audit.type === 'human_question_answered') {
        this.insertEvent({
          id: `event_${randomUUID()}`,
          threadId: transition.run.threadId,
          runId: transition.run.id,
          type: 'message',
          payload: {
            role: 'user',
            content: input.audit.sessionMessage.content
          },
          createdAt
        });
        this.db
          .prepare(
            `INSERT INTO session_messages (id, thread_id, role, content, token_count, phase, workspace_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            `smsg_${randomUUID()}`,
            transition.run.threadId,
            'user',
            input.audit.sessionMessage.content,
            null,
            'visible',
            input.audit.sessionMessage.workspaceHash,
            createdAt
          );
      }
      const event = taskEventSchema.parse({
        id: `event_${randomUUID()}`,
        threadId: transition.run.threadId,
        runId: transition.run.id,
        type: input.audit.type,
        payload: input.audit.payload,
        createdAt
      });
      this.insertEvent(event);
      return {
        event,
        run: transition.run
      };
    })();
  }

  private rollbackResumeDispatch(input: {
    expectedStateVersion: number;
    expectedStatus: TaskStatus;
    runId: string;
  }): { run: TaskRun; stateVersion: number } {
    return this.db.transaction(() => {
      const transition = this.transitionRunInTransaction({
        endedAt: null,
        expected: { stateVersion: input.expectedStateVersion, status: input.expectedStatus },
        runId: input.runId,
        status: 'waiting_user',
        updatedAt: new Date().toISOString()
      });
      if (this.interruptProjection.readPending({ runId: input.runId, threadId: transition.run.threadId }).interrupts.length === 0) {
        throw new Error('agent_pending_interrupt_collection_empty');
      }
      return transition;
    })();
  }

  cancelRunAtomically(input: {
    endedAt: string;
    runId: string;
    telemetry: AgentRunTelemetryV1;
  }): { event: TaskEvent; run: TaskRun } {
    return this.db.transaction(() => {
      const transition = this.transitionRunInTransaction({
        endedAt: input.endedAt,
        expected: null,
        runId: input.runId,
        status: 'cancelled',
        updatedAt: input.endedAt
      });
      this.interruptProjection.record({
        runId: input.runId,
        threadId: transition.run.threadId,
        interrupts: []
      });
      this.saveTelemetryForRunState(input.telemetry, transition.run, input.endedAt);
      const event: TaskEvent = {
        id: `event_${randomUUID()}`,
        threadId: transition.run.threadId,
        runId: transition.run.id,
        type: 'agent_update',
        payload: {
          status: 'cancelled',
          reason: 'user_cancelled'
        },
        createdAt: input.endedAt
      };
      this.insertEvent(event);

      const runCancelledEvent: ChatRunEvent = {
        type: 'run_cancelled',
        runId: transition.run.id,
        threadId: transition.run.threadId,
        reason: 'user_cancelled'
      };
      this.runEventLog.recordRunEvent(runCancelledEvent, input.endedAt);
      this.db
        .prepare(
          `INSERT INTO agent_outbox (id, event_type, run_id, thread_id, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          `outbox_${randomUUID()}`,
          'run_cancelled',
          transition.run.id,
          transition.run.threadId,
          JSON.stringify({ reason: 'user_cancelled' }),
          input.endedAt
        );
      return {
        event,
        run: transition.run
      };
    })();
  }

  clearPendingInterrupts(runId: string): void {
    const run = this.getRun(runId);
    this.interruptProjection.record({ runId, threadId: run.threadId, interrupts: [] });
  }

  getRecordedResumePayload(runId: string): Record<string, RecordedResumeValue> {
    const rows = this.db
      .prepare(
        `SELECT type, payload_json
         FROM agent_events
         WHERE run_id = ? AND type IN ('approval_decision', 'human_question_answered')
         ORDER BY sequence ASC`
      )
      .all(runId) as Array<{ type: 'approval_decision' | 'human_question_answered'; payload_json: string }>;
    const resumePayload: Record<string, RecordedResumeValue> = {};
    for (const row of rows) {
      const payload = parseRecordedResumePayload(row);
      if (Object.hasOwn(resumePayload, payload.interruptId)) {
        throw new Error('agent_resume_audit_interrupt_duplicate');
      }
      resumePayload[payload.interruptId] = payload.value;
    }
    return resumePayload;
  }

  recordNotificationFailure(code: string): void {
    const normalizedCode = requireNonEmpty(code, 'agent_notification_metric_code_empty');
    this.db
      .prepare(
        `INSERT INTO agent_notification_metrics (code, failure_count, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(code) DO UPDATE SET
           failure_count = agent_notification_metrics.failure_count + 1,
           updated_at = excluded.updated_at`
      )
      .run(normalizedCode, 1, new Date().toISOString());
  }

  recordEvent(input: { threadId: string; runId: string; type: TaskEvent['type']; payload: unknown }): TaskEvent {
    const createdAt = new Date().toISOString();
    const event = taskEventSchema.parse({
      id: `event_${randomUUID()}`,
      threadId: input.threadId,
      runId: input.runId,
      type: input.type,
      payload: input.payload,
      createdAt
    });
    this.db.transaction(() => {
      this.insertEvent(event);
    })();
    return event;
  }

  listThreadEvents(threadId: string): TaskEvent[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, run_id, type, payload_json, created_at
         FROM agent_events
         WHERE thread_id = ?
         ORDER BY sequence ASC, created_at ASC, id ASC`
      )
      .all(threadId) as TaskEventRow[];
    return rows.map(mapTaskEvent);
  }

  recordSessionMessage(input: {
    threadId: string;
    role: SessionMessageEntry['role'];
    content: string;
    tokenCount?: number | null;
    phase?: SessionMessagePhase;
    workspaceHash?: string | null;
  }): SessionMessageEntry {
    const createdAt = new Date().toISOString();
    const tokenCount = input.tokenCount === undefined ? null : input.tokenCount;
    const phase = input.phase === undefined ? 'visible' : input.phase;
    const workspaceHash = input.workspaceHash === undefined ? null : input.workspaceHash;
    const id = `smsg_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO session_messages (id, thread_id, role, content, token_count, phase, workspace_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.threadId, input.role, input.content, tokenCount, phase, workspaceHash, createdAt);
    return {
      id,
      threadId: input.threadId,
      threadTitle: this.findThreadTitle(input.threadId),
      role: input.role,
      content: input.content,
      phase,
      tokenCount,
      workspaceHash,
      createdAt
    };
  }

  // 压缩摘要落库时归到 pre_compaction_flush，与用户可见消息分开：它是给下一轮模型读的上下文，
  // 不是会话记录的一部分。listSessionMessages 按 phase 显式筛，所以"flush 是否进历史"是一个可测的决定。
  recordPreCompactionFlush(input: {
    content: string;
    threadId: string;
    tokenCount: number;
    workspaceHash: string | null;
  }): void {
    this.recordSessionMessage({
      content: requireNonEmpty(input.content, 'context_flush_content_empty'),
      phase: 'pre_compaction_flush',
      role: 'system',
      threadId: requireNonEmpty(input.threadId, 'context_flush_thread_id_empty'),
      tokenCount: input.tokenCount,
      workspaceHash: input.workspaceHash
    });
  }

  listSessionMessages(input: { threadId: string; limit?: number; phases?: readonly SessionMessagePhase[] }): SessionMessageEntry[] {
    const limit = input.limit === undefined ? 200 : input.limit;
    const phases = input.phases === undefined ? (['visible'] as const satisfies readonly SessionMessagePhase[]) : input.phases;
    if (phases.length === 0) {
      throw new Error('session_message_phases_empty');
    }
    const phasePlaceholders = phases.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        'SELECT sm.id, sm.thread_id, sm.role, sm.content, sm.token_count, sm.phase, sm.workspace_hash, sm.created_at,\n' +
          '                tt.title AS thread_title\n' +
          '         FROM session_messages sm\n' +
          '         LEFT JOIN agent_threads tt ON tt.id = sm.thread_id\n' +
          '         WHERE sm.thread_id = ? AND sm.phase IN (' + phasePlaceholders + ')\n' +
          '         ORDER BY sm.created_at ASC, sm.id ASC\n' +
          '         LIMIT ?'
      )
      .all(input.threadId, ...phases, limit) as SessionMessageRow[];
    return rows.map(mapSessionMessage);
  }

  searchSessionMessages(input: SessionMessageSearchRequest): SessionMessageSearchResult {
    const query = input.query.trim();
    if (query.length === 0) {
      return { query, total: 0, items: [] };
    }
    const limit = input.limit === undefined ? 10 : input.limit;
    const terms = extractSearchTerms(query);
    if (terms.length === 0) {
      return { query, total: 0, items: [] };
    }
    // trigram 索引最短匹配单位是 3 个字符，更短的词只能靠 LIKE 扫描。
    const indexedTerms = terms.filter((term) => [...term].length >= TRIGRAM_MIN_TERM_CHARS);
    const scanTerms = terms.filter((term) => [...term].length < TRIGRAM_MIN_TERM_CHARS);
    const rows =
      indexedTerms.length === 0
        ? this.scanRows(scanTerms, input, limit)
        : this.searchRows(indexedTerms, scanTerms, input, limit);
    return {
      query,
      total: rows.length,
      items: rows.map((row) => ({
        ...mapSessionMessage(row),
        snippet: row.snippet
      }))
    };
  }

  private searchRows(
    indexedTerms: readonly string[],
    scanTerms: readonly string[],
    input: SessionMessageSearchRequest,
    limit: number
  ): SessionMessageSearchRow[] {
    const params: unknown[] = [indexedTerms.map((term) => `"${term}"`).join(' ')];
    const filters = this.buildSearchFilters(input, scanTerms, params);
    const whereClause = filters.length === 0 ? '' : `AND ${filters.join(' AND ')}`;
    params.push(limit);
    return this.db
      .prepare(
        'SELECT sm.id, sm.thread_id, sm.role, sm.content, sm.token_count, sm.phase, sm.workspace_hash, sm.created_at,\n' +
          '                tt.title AS thread_title,\n' +
          "                snippet(session_messages_fts, 0, '**', '**', '...', 32) AS snippet\n" +
          '         FROM session_messages_fts\n' +
          '         JOIN session_messages sm ON sm.rowid = session_messages_fts.rowid\n' +
          '         LEFT JOIN agent_threads tt ON tt.id = sm.thread_id\n' +
          '         WHERE session_messages_fts MATCH ?\n' +
          '           ' + whereClause + '\n' +
          '         ORDER BY session_messages_fts.rank, sm.created_at DESC\n' +
          '         LIMIT ?'
      )
      .all(...params) as SessionMessageSearchRow[];
  }

  /** 查询词全部短于 3 个字符时 trigram 无法命中，退回 LIKE 扫描并在内存里生成摘要。 */
  private scanRows(
    scanTerms: readonly string[],
    input: SessionMessageSearchRequest,
    limit: number
  ): SessionMessageSearchRow[] {
    const params: unknown[] = [];
    const filters = this.buildSearchFilters(input, scanTerms, params);
    const whereClause = filters.length === 0 ? '' : `WHERE ${filters.join(' AND ')}`;
    params.push(limit);
    const rows = this.db
      .prepare(
        'SELECT sm.id, sm.thread_id, sm.role, sm.content, sm.token_count, sm.phase, sm.workspace_hash, sm.created_at,\n' +
          '                tt.title AS thread_title\n' +
          '         FROM session_messages sm\n' +
          '         LEFT JOIN agent_threads tt ON tt.id = sm.thread_id\n' +
          '         ' + whereClause + '\n' +
          '         ORDER BY sm.created_at DESC\n' +
          '         LIMIT ?'
      )
      .all(...params) as Array<Omit<SessionMessageSearchRow, 'snippet'>>;
    return rows.map((row) => ({ ...row, snippet: buildScanSnippet(row.content, scanTerms) }));
  }

  private buildSearchFilters(
    input: SessionMessageSearchRequest,
    scanTerms: readonly string[],
    params: unknown[]
  ): string[] {
    const filters: string[] = [];
    if (input.workspaceScope === 'current') {
      if (input.workspaceHash === undefined || input.workspaceHash === null || input.workspaceHash.trim().length === 0) {
        throw new Error('session_search_workspace_required');
      }
      filters.push('sm.workspace_hash = ?');
      params.push(input.workspaceHash);
    }
    if (input.threadId !== undefined) {
      filters.push('sm.thread_id = ?');
      params.push(input.threadId);
    }
    if (input.sinceDays !== undefined) {
      filters.push("sm.created_at >= datetime('now', '-' || ? || ' days')");
      params.push(input.sinceDays);
    }
    for (const term of scanTerms) {
      filters.push("sm.content LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLikeTerm(term)}%`);
    }
    return filters;
  }

  private nextRunNumber(threadId: string): number {
    const row = this.db.prepare('SELECT MAX(run_number) AS max_run_number FROM agent_runs WHERE thread_id = ?').get(threadId) as
      | { max_run_number: number | null }
      | undefined;
    if (row === undefined || row.max_run_number === null) {
      return 1;
    }
    return row.max_run_number + 1;
  }

  private nextEventSequence(threadId: string): number {
    const row = this.db
      .prepare('SELECT next_sequence FROM agent_thread_event_cursors WHERE thread_id = ?')
      .get(threadId) as
      | { next_sequence: number }
      | undefined;
    if (row === undefined) {
      this.db
        .prepare(
          `INSERT INTO agent_thread_event_cursors (thread_id, next_sequence)
           VALUES (?, ?)`
        )
        .run(threadId, 2);
      return 1;
    }
    this.db
      .prepare('UPDATE agent_thread_event_cursors SET next_sequence = ? WHERE thread_id = ?')
      .run(row.next_sequence + 1, threadId);
    return row.next_sequence;
  }

  private readRunStatus(runId: string): TaskStatus {
    const row = this.db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(runId) as { status: TaskStatus } | undefined;
    if (row === undefined) {
      throw new Error('task_run_not_found');
    }
    return row.status;
  }

  // expected 为 null 时在同一事务内自读当前状态作为 CAS 基线；只有跨 await 持有版本的调用方
  // （resume 两阶段派发）才需要显式传入，用来拒绝"await 期间 run 已被别处推进"。
  private transitionRunInTransaction(input: {
    endedAt: string | null;
    expected: { stateVersion: number; status: TaskStatus } | null;
    runId: string;
    status: TaskStatus;
    updatedAt: string;
  }): { run: TaskRun; stateVersion: number } {
    const current = this.db
      .prepare('SELECT id, thread_id, status, state_version FROM agent_runs WHERE id = ?')
      .get(input.runId) as RunStateRow | undefined;
    if (current === undefined) {
      throw new Error('task_run_not_found');
    }
    if (input.expected !== null && (current.status !== input.expected.status || current.state_version !== input.expected.stateVersion)) {
      throw createRunTransitionConflictError(input.runId);
    }
    if (!allowedRunTransitions[current.status].includes(input.status)) {
      throw createRunTransitionInvalidError({ currentStatus: current.status, nextStatus: input.status, runId: input.runId });
    }
    const nextStateVersion = current.state_version + 1;
    const update = this.db
      .prepare(
        `UPDATE agent_runs
         SET status = ?, ended_at = ?, state_version = ?
         WHERE id = ? AND status = ? AND state_version = ?`
      )
      .run(input.status, input.endedAt, nextStateVersion, input.runId, current.status, current.state_version);
    if (update.changes !== 1) {
      throw createRunTransitionConflictError(input.runId);
    }
    this.db
      .prepare('UPDATE agent_threads SET status = ?, updated_at = ? WHERE id = ?')
      .run(input.status, input.updatedAt, current.thread_id);
    if (isTerminalRunStatus(input.status)) {
      this.db.prepare('DELETE FROM agent_run_leases WHERE run_id = ?').run(input.runId);
    }
    return {
      run: this.getRun(input.runId),
      stateVersion: nextStateVersion
    };
  }

  private writeTerminalFailureInTransaction(
    input: Omit<TerminalFailureInput, 'modelId' | 'providerId'> & { modelId: string | null; providerId: string | null },
    telemetry: AgentRunTelemetryV1 | null,
    options?: {retainPendingRecords: true}
  ): {
    event: TaskEvent;
    run: TaskRun;
  } {
    const transition = this.transitionRunInTransaction({
      endedAt: input.endedAt,
      expected: null,
      runId: input.runId,
      status: input.status,
      updatedAt: input.endedAt
    });
    if (!options?.retainPendingRecords) {
      this.interruptProjection.record({runId: input.runId, threadId: transition.run.threadId, interrupts: []});
    }
    if (telemetry !== null) {
      this.saveTelemetryForRunState(telemetry, transition.run, input.endedAt);
    }

    const event: TaskEvent = {
      id: `event_${randomUUID()}`,
      threadId: transition.run.threadId,
      runId: transition.run.id,
      type: 'error',
      payload: {
        code: input.code,
        error: input.error,
        retryable: input.retryable,
        ...(input.diagnostic === undefined ? {} : { diagnostic: input.diagnostic }),
        ...(input.suggestion === undefined ? {} : { suggestion: input.suggestion })
      },
      createdAt: input.endedAt
    };
    this.insertEvent(event);

    const runFailedEvent: ChatRunEvent = {
      type: 'run_failed',
      runId: transition.run.id,
      threadId: transition.run.threadId,
      code: input.code,
      message: input.error,
      retryable: input.retryable,
      ...(input.diagnostic === undefined ? {} : { diagnostic: input.diagnostic }),
      ...(input.suggestion === undefined ? {} : { suggestion: input.suggestion })
    };
    this.runEventLog.recordRunEvent(runFailedEvent, input.endedAt);

    // Some very old archived rows have no model attribution; do not fabricate it.
    if (input.providerId !== null && input.modelId !== null) this.db
      .prepare(
        `INSERT INTO agent_outbox (id, event_type, run_id, thread_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        `outbox_${randomUUID()}`,
        'run_failed',
        transition.run.id,
        transition.run.threadId,
        JSON.stringify({
          code: input.code,
          error: input.error,
          modelId: input.modelId,
          providerId: input.providerId,
          retryable: input.retryable,
          ...(input.diagnostic === undefined ? {} : { diagnostic: input.diagnostic }),
          ...(input.suggestion === undefined ? {} : { suggestion: input.suggestion })
        }),
        input.endedAt
      );

    return {
      event,
      run: transition.run
    };
  }

  private saveTelemetryForRunState(telemetry: AgentRunTelemetryV1, run: TaskRun, updatedAt: string): void {
    const persisted = this.runTelemetryRepository.get(run.id);
    if (persisted === null) {
      throw new Error('agent_run_telemetry_missing');
    }
    const snapshot = this.getRunExecutionSnapshot(run.id);
    assertAgentRunTelemetryIdentity(persisted, run, snapshot);
    assertAgentRunTelemetryIdentity(telemetry, run, snapshot);
    if (persisted.terminal.status !== null) {
      throw new Error('agent_run_telemetry_terminal_status_mismatch');
    }
    if (isTerminalRunStatus(run.status)) {
      if (telemetry.terminal.status !== run.status) {
        throw new Error('agent_run_telemetry_terminal_status_mismatch');
      }
    } else if (telemetry.terminal.status !== null) {
      throw new Error('agent_run_telemetry_terminal_status_mismatch');
    }
    this.runTelemetryRepository.save(telemetry, updatedAt);
  }

  private insertEvent(event: TaskEvent): void {
    this.db
      .prepare(
        `INSERT INTO agent_events (id, thread_id, run_id, sequence, type, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.id,
        event.threadId,
        event.runId,
        this.nextEventSequence(event.threadId),
        event.type,
        JSON.stringify(event.payload),
        event.createdAt
      );
  }

  private quarantineRunSnapshot(
    row: {
      id: string;
      thread_id: string;
      status: TaskStatus;
      state_version: number;
      provider_id: string | null;
      model_id: string | null;
      snapshot_error_code: string | null;
    },
    code: string
  ): void {
    if (row.snapshot_error_code !== null) {
      return;
    }
    const now = new Date().toISOString();
    this.db.transaction(() => {
      if (isTerminalRunStatus(row.status)) {
        this.db.prepare('UPDATE agent_runs SET snapshot_error_code = ? WHERE id = ?').run(code, row.id);
      } else {
        this.writeTerminalFailureInTransaction({
          code,
          endedAt: now,
          error: `Run execution snapshot is unavailable: ${code}.`,
          modelId: requireNonEmpty(row.model_id, 'agent_run_model_missing'),
          providerId: requireNonEmpty(row.provider_id, 'agent_run_provider_missing'),
          retryable: false,
          runId: row.id,
          status: 'interrupted'
        }, null);
        this.db.prepare('UPDATE agent_runs SET snapshot_error_code = ? WHERE id = ?').run(code, row.id);
      }
      if (isTerminalRunStatus(row.status)) {
        this.insertEvent({
          id: `event_${randomUUID()}`,
          threadId: row.thread_id,
          runId: row.id,
          type: 'error',
          payload: { code },
          createdAt: now
        });
      }
    })();
  }

  private readRecoverableCheckpointInterrupts(runId: string, threadId: string): PendingInterrupt[] | null {
    return this.interruptProjection.recoverFromCheckpoint({
      runId,
      threadId,
      answeredInterruptIds: this.readAnsweredInterruptIds(runId)
    });
  }

  private readAnsweredInterruptIds(runId: string): Set<string> | null {
    try {
      return new Set(Object.keys(this.getRecordedResumePayload(runId)));
    } catch {
      return null;
    }
  }

  private readRestartEvidence(candidate: StartupRunRow): RestartEvidence {
    return {
      hasCheckpoint: this.checkpointer.hasCheckpoint(candidate.thread_id),
      hasInFlightEffect: this.toolEffectStore.hasUnknown(candidate.id)
    };
  }

  private verifyWaitingUserSnapshot(runId: string): void {
    try {
      this.getRunExecutionSnapshot(runId);
    } catch (error) {
      if (this.getRun(runId).status !== 'interrupted') {
        throw error;
      }
    }
  }

  private hasActiveThread(threadId: string): boolean {
    const row = this.db.prepare('SELECT id FROM agent_threads WHERE id = ? AND archived_at IS NULL').get(threadId) as
      | { id: string }
      | undefined;
    return row !== undefined;
  }

  private findActiveRun(threadId: string): { id: string; status: TaskStatus } | null {
    const row = this.db
      .prepare(
        `SELECT runs.id, runs.status
         FROM agent_run_leases AS leases
         JOIN agent_runs AS runs ON runs.id = leases.run_id
         WHERE leases.thread_id = ?`
      )
      .get(threadId) as { id: string; status: TaskStatus } | undefined;
    if (row === undefined) {
      return null;
    }
    return row;
  }

  private findThreadTitle(threadId: string): string | null {
    const row = this.db.prepare('SELECT title FROM agent_threads WHERE id = ?').get(threadId) as { title: string } | undefined;
    if (row === undefined) {
      return null;
    }
    return row.title;
  }
}

function isTerminalRunStatus(status: TaskStatus): boolean {
  return status === 'failed' || status === 'cancelled' || status === 'completed' || status === 'interrupted' || status === 'archived';
}

function readRestartFailure(evidence: RestartEvidence): { code: string; message: string; retryable: boolean } {
  if (evidence.hasInFlightEffect) {
    return {
      code: 'agent_run_interrupted_on_restart_effect_unknown',
      message: 'The run was interrupted because Roc restarted while a tool effect remained in progress.',
      retryable: false
    };
  }
  if (!evidence.hasCheckpoint) {
    return {
      code: 'agent_run_interrupted_on_restart_checkpoint_missing',
      message: 'The run was interrupted because Roc restarted without a recoverable checkpoint.',
      retryable: false
    };
  }
  return {
    code: 'agent_run_interrupted_on_restart',
    message: 'The run was interrupted because Roc restarted before it reached a terminal state.',
    retryable: true
  };
}

function createSupersededCheckpointError(): RocDomainError {
  return new RocDomainError({code: 'agent_checkpoint_resume_superseded', category: 'conflict', retryable: false,
    message: '此运行的恢复点不是当前会话的最新运行，无法安全续跑。',
    userAction: '请先核对旧运行回执，再在当前会话继续；不要重复执行已完成的操作。'});
}

function createThreadRunConflictError(threadId: string): RocDomainError {
  return new RocDomainError({
    code: 'thread_run_conflict',
    message: `Thread ${threadId} already has an active run.`,
    category: 'conflict',
    retryable: true,
    userAction: '请等待当前运行结束，或先取消当前运行。'
  });
}

function createRunTransitionConflictError(runId: string): RocDomainError {
  return new RocDomainError({
    code: 'agent_run_transition_conflict',
    message: `Run ${runId} changed before the requested transition completed.`,
    category: 'conflict',
    retryable: true,
    userAction: '请刷新运行状态后重试。'
  });
}

function createRunTransitionInvalidError(input: { currentStatus: TaskStatus; nextStatus: TaskStatus; runId: string }): RocDomainError {
  return new RocDomainError({
    code: 'agent_run_transition_invalid',
    message: `Run ${input.runId} cannot transition from ${input.currentStatus} to ${input.nextStatus}.`,
    category: 'conflict',
    retryable: false,
    userAction: '请检查运行状态机。'
  });
}

function isThreadLeaseConflict(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('agent_run_leases.thread_id') || error.message.includes('UNIQUE constraint failed: agent_runs.thread_id'));
}

function mapTaskEvent(row: TaskEventRow): TaskEvent {
  return taskEventSchema.parse({
    id: row.id,
    threadId: row.thread_id,
    runId: row.run_id,
    type: row.type,
    payload: parseStoredJsonObject(row.payload_json, 'task_event_payload_corrupt'),
    createdAt: row.created_at
  });
}

function mapSessionMessage(row: SessionMessageRow): SessionMessageEntry {
  return {
    id: row.id,
    threadId: row.thread_id,
    threadTitle: row.thread_title,
    role: row.role,
    content: row.content,
    phase: row.phase,
    tokenCount: row.token_count,
    workspaceHash: row.workspace_hash,
    createdAt: row.created_at
  };
}

function parseRecordedResumePayload(input: {
  type: 'approval_decision' | 'human_question_answered';
  payload_json: string;
}): { interruptId: string; value: RecordedResumeValue } {
  let payload: unknown;
  try {
    payload = JSON.parse(input.payload_json) as unknown;
  } catch {
    throw new Error('agent_resume_audit_payload_invalid');
  }
  if (input.type === 'approval_decision') {
    const parsed = approvalDecisionPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error('agent_resume_audit_payload_invalid');
    }
    return {
      interruptId: parsed.data.interruptId,
      value: { decisions: parsed.data.decisions }
    };
  }
  const parsed = humanQuestionAnsweredPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error('agent_resume_audit_payload_invalid');
  }
  return {
    interruptId: parsed.data.interruptId,
    value: { answer: parsed.data.answer }
  };
}

function requireNonEmpty(value: string | null, code: string): string {
  if (value === null) {
    throw new Error(code);
  }
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw new Error(code);
  }
  return normalized;
}

/** 拆出查询词：标点和空白只作分隔符，词内部原样保留，交给 trigram 或 LIKE 做子串匹配。 */
function extractSearchTerms(query: string): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const match of query.matchAll(/[\p{L}\p{N}_]+/gu)) {
    const term = match[0];
    if (seen.has(term)) {
      continue;
    }
    seen.add(term);
    terms.push(term);
  }
  return terms;
}

function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/gu, (character) => `\\${character}`);
}

/** LIKE 扫描分支没有 FTS 的 snippet()，这里按第一个命中词就地截取一段上下文。 */
function buildScanSnippet(content: string, scanTerms: readonly string[]): string {
  const lowerContent = content.toLowerCase();
  let matchIndex = -1;
  let matchLength = 0;
  for (const term of scanTerms) {
    const index = lowerContent.indexOf(term.toLowerCase());
    if (index >= 0 && (matchIndex < 0 || index < matchIndex)) {
      matchIndex = index;
      matchLength = term.length;
    }
  }
  if (matchIndex < 0) {
    return content.length <= SCAN_SNIPPET_CHARS ? content : `${content.slice(0, SCAN_SNIPPET_CHARS)}...`;
  }
  const start = Math.max(0, matchIndex - SCAN_SNIPPET_LEAD_CHARS);
  const end = Math.min(content.length, matchIndex + matchLength + SCAN_SNIPPET_CHARS - SCAN_SNIPPET_LEAD_CHARS);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < content.length ? '...' : '';
  const highlighted = `${content.slice(start, matchIndex)}**${content.slice(matchIndex, matchIndex + matchLength)}**${content.slice(matchIndex + matchLength, end)}`;
  return `${prefix}${highlighted}${suffix}`;
}
