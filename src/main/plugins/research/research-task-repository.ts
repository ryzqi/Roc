import { createHash, randomUUID } from 'node:crypto';
import { TOOL_PROTOCOL_VERSION } from '../../../shared/schemas/execution';
import {createExecutionEvent, executionPayloadHash, parseExecutionEvent, registerExecutionEventFunctions} from '../../infrastructure/execution-events';
import type { Database } from 'better-sqlite3';
import {
  researchTaskSchema, researchTaskExecutionSchema, researchTaskEventSchema, researchTaskEventsPageSchema, researchTaskListPageSchema,
  type ResearchTask, type ResearchTaskExecution
} from '../../../shared/schemas/research-tasks';
import type { ResearchStageRun } from '../../../shared/types';
import type { ConsumedResearchDispatchGrant } from '../../services/deep-agent/execution-grant-broker';
import { ExecutionGrantBroker, assertResearchDispatchGrant, assertReviewSearchDispatchGrant,
  type ConsumedReviewSearchDispatchGrant } from '../../services/deep-agent/execution-grant-broker';
import { researchDispatchRequestHash } from '../../services/research-dispatch-context';
import {reviewSearchDispatchRequestHash} from '../../services/research-review-dispatch-context';
import type {ResearchReviewSearchSnapshot, ResearchReviewSearchOwnership} from '../../../shared/schemas/research-review-search';
import { createRunModelConfig, parseRunExecutionSnapshot } from '../agent/run-execution-snapshot';
import type { RunModelConfig } from '../../services/deep-agent/run-usage-ledger';
import {ResearchTaskObservabilityStore} from './task-observability-store';
import {ResearchTaskFactsStore} from './task-facts-store';

import {ResearchTaskGraphRepository} from './execution/task-graph';
import {researchWorkerLease} from './execution/worker-context';
import {ResearchWorkerEffects} from './execution/worker-effects';
import {AgentToolEffectStore} from '../../services/deep-agent/tool-effect-store';
import type {CapabilityOperationContext} from '../../kernel/capability-operation-context';
import {researchProposalOriginSchema, type ResearchProposalOrigin} from '../../../shared/schemas/research-proposals';

type ExecutionIdentity = Pick<ResearchTaskExecution, 'kind' | 'executionId'>;
type ExecutionInput = Omit<ResearchTaskExecution, 'schemaVersion' | 'createdAt' | 'nodeBinding' | 'origin' | 'frozenInputs' | 'associationState'> &
  Partial<Pick<ResearchTaskExecution, 'nodeBinding' | 'origin' | 'frozenInputs' | 'associationState'>>;
type TaskRow = { id: string; project_id: string; status: string; snapshot_json: string };
const parseTaskRow = (row: TaskRow): ResearchTask => {
  const task = researchTaskSchema.parse(JSON.parse(row.snapshot_json));
  if (task.id !== row.id || task.projectId !== row.project_id || task.status !== row.status) {
    throw new Error('research_task_identity_corrupt');
  }
  return task;
};
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function parseChatSnapshot(raw: string) {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch (cause) { throw new Error('research_task_parent_snapshot_invalid', {cause}); }
  return parseRunExecutionSnapshot(value);
}

/** Task identity and accounting share the agent database. Domain runs keep their own storage. */
export class ResearchTaskRepository {
  readonly graph: ResearchTaskGraphRepository;
  readonly workerEffects: ResearchWorkerEffects;
  readonly facts: ResearchTaskFactsStore;
  readonly observability: ResearchTaskObservabilityStore;
  constructor(private readonly db: Database, private readonly now = () => new Date().toISOString()) {
    registerExecutionEventFunctions(db);
    this.graph = new ResearchTaskGraphRepository(db, this, now);
    this.workerEffects = new ResearchWorkerEffects(this.graph, new AgentToolEffectStore(db));
    this.facts = new ResearchTaskFactsStore(db);
    this.observability = new ResearchTaskObservabilityStore(db);
  }

  /** Derive proposal attribution from the live durable tool effect, never from wire arguments. */
  requireProposalOrigin(projectId: string, operation: CapabilityOperationContext): ResearchProposalOrigin {
    if (operation.capabilityName !== 'research.proposals.create' || operation.toolName !== 'research_propose_change') {
      throw new Error('research_proposal_operation_required');
    }
    const effect = this.db.prepare(`SELECT run_id,thread_id FROM agent_tool_effects
      WHERE operation_id=? AND idempotency_key=? AND tool_call_id=? AND tool_name=?
      AND canonical_tool_identity=? AND tool_version=? AND attempt_id=? AND lease_generation=?
      AND execution_path='main' AND effect_class='workspace_mutation' AND status='in_progress' AND identity_version=1`).get(operation.operationId, operation.idempotencyKey,
      operation.toolCallId, operation.toolName, operation.canonicalToolIdentity, operation.toolVersion,
      operation.attemptId, operation.leaseGeneration) as {run_id: string; thread_id: string} | undefined;
    if (effect === undefined) throw new Error('research_proposal_operation_required');
    const run = this.db.prepare('SELECT snapshot_json FROM agent_runs WHERE id=?').get(effect.run_id) as
      {snapshot_json: string} | undefined;
    if (run === undefined) throw new Error('research_proposal_origin_invalid');
    const snapshot = parseChatSnapshot(run.snapshot_json);
    const manifestHash = snapshot.capabilityManifest.manifestHash;
    this.requireReviewSearchParent({projectId, runId: effect.run_id, threadId: effect.thread_id, manifestHash});
    const tool = snapshot.capabilityManifest.tools.find(entry => entry.modelVisibleName === operation.toolName);
    if (tool === undefined || !tool.executionScopes.includes('main') || tool.canonicalIdentity !== operation.canonicalToolIdentity ||
        tool.toolVersion !== operation.toolVersion || tool.effectClass !== 'workspace_mutation') throw new Error('research_proposal_capability_denied');
    return researchProposalOriginSchema.parse({kind: 'chat', runId: effect.run_id, threadId: effect.thread_id,
      manifestHash, operationId: operation.operationId, idempotencyKey: operation.idempotencyKey,
      toolCallId: operation.toolCallId, toolName: operation.toolName,
      canonicalToolIdentity: operation.canonicalToolIdentity, toolVersion: operation.toolVersion});
  }

  get(id: string, projectId: string): ResearchTask {
    const row = this.db.prepare('SELECT id, project_id, status, snapshot_json FROM research_tasks WHERE id = ?').get(id) as TaskRow | undefined;
    if (row === undefined) throw new Error('research_task_not_found');
    const task = parseTaskRow(row);
    if (task.projectId !== projectId) throw new Error('research_task_project_mismatch');
    return task;
  }

  list(request: { projectId: string; afterTaskId: string | null; limit: number }) {
    let cursor: number | null = null;
    if (request.afterTaskId !== null) {
      this.get(request.afterTaskId, request.projectId);
      cursor = (this.db.prepare('SELECT rowid FROM research_tasks WHERE id = ?')
        .get(request.afterTaskId) as { rowid: number }).rowid;
    }
    const rows = this.db.prepare(`SELECT id,project_id,status,snapshot_json FROM research_tasks
      WHERE project_id = ? AND (? IS NULL OR rowid < ?) ORDER BY rowid DESC LIMIT ?`)
      .all(request.projectId, cursor, cursor, request.limit + 1) as TaskRow[];
    const tasks = rows.slice(0, request.limit).map(parseTaskRow);
    return researchTaskListPageSchema.parse({
      tasks, nextTaskId: tasks.at(-1)?.id ?? request.afterTaskId, hasMore: rows.length > request.limit
    });
  }

  findExecution(kind: ResearchTaskExecution['kind'], executionId: string, projectId: string): ResearchTaskExecution | null {
    const row = this.db.prepare('SELECT kind, execution_id, task_id, project_id, snapshot_json FROM research_task_executions WHERE kind = ? AND execution_id = ?')
      .get(kind, executionId) as { kind: string; execution_id: string; task_id: string; project_id: string; snapshot_json: string } | undefined;
    if (row === undefined) return null;
    const execution = researchTaskExecutionSchema.parse(JSON.parse(row.snapshot_json));
    if (execution.kind !== row.kind || execution.executionId !== row.execution_id ||
        execution.taskId !== row.task_id || execution.projectId !== row.project_id) {
      throw new Error('research_task_execution_identity_corrupt');
    }
    if (execution.projectId !== projectId) throw new Error('research_task_project_mismatch');
    return execution;
  }

  requireExecution(kind: ResearchTaskExecution['kind'], executionId: string, projectId: string): ResearchTaskExecution {
    const execution = this.findExecution(kind, executionId, projectId);
    if (execution === null) throw new Error('research_task_execution_unlinked');
    return execution;
  }

  authorizeStage(run: ResearchStageRun): void {
    new ExecutionGrantBroker(this.db, () => new Date(this.now())).authorizeResearchStage(run);
    const lease = researchWorkerLease();
    if (lease.executionId !== run.id) throw new Error('research_node_worker_mismatch');
    this.graph.assertLease(lease);
  }

  modelConfigForExecution(kind: 'chat' | 'stage', executionId: string, projectId: string): RunModelConfig {
    const execution = this.requireExecution(kind, executionId, projectId);
    if (execution.associationState !== 'confirmed' || execution.frozenInputs === null) {
      throw new Error('research_task_execution_not_confirmed');
    }
    if (this.get(execution.taskId, projectId).status !== 'active') throw new Error('research_task_not_active');
    const task = this.get(execution.taskId, projectId);
    return task.rootAgentRunId === null
      ? createRunModelConfig({contextWindowTokens: null})
      : this.rootChatModelConfig(task.rootAgentRunId);
  }

  executions(taskId: string, projectId: string): ResearchTaskExecution[] {
    this.get(taskId, projectId);
    return (this.db.prepare('SELECT kind, execution_id FROM research_task_executions WHERE task_id = ? ORDER BY created_at, rowid')
      .all(taskId) as Array<{ kind: ResearchTaskExecution['kind']; execution_id: string }>).map((row) => {
      const execution = this.requireExecution(row.kind, row.execution_id, projectId);
      if (execution.taskId !== taskId) throw new Error('research_task_execution_identity_corrupt');
      return execution;
    });
  }

  executionsForCleanup(taskId: string, projectId: string): { executions: ResearchTaskExecution[]; errors: unknown[] } {
    this.get(taskId, projectId);
    const rows = this.db.prepare('SELECT kind, execution_id FROM research_task_executions WHERE task_id = ? ORDER BY created_at, rowid')
      .all(taskId) as Array<{ kind: ResearchTaskExecution['kind']; execution_id: string }>;
    const executions: ResearchTaskExecution[] = [];
    const errors: unknown[] = [];
    for (const row of rows) {
      try {
        const execution = this.requireExecution(row.kind, row.execution_id, projectId);
        if (execution.taskId !== taskId) throw new Error('research_task_execution_identity_corrupt');
        executions.push(execution);
      } catch (error) { errors.push(error); }
    }
    return { executions, errors };
  }

  hasUnresolvedEffects(taskId: string, projectId: string): boolean {
    const executions = this.executions(taskId, projectId);
    const pending = this.db.prepare("SELECT 1 FROM agent_tool_effects WHERE run_id = ? AND status IN ('reserved','in_progress','unknown') LIMIT 1");
    return executions.some(execution => pending.get(execution.nodeBinding.kind === 'dag'
      ? execution.nodeBinding.nodeId : execution.executionId) !== undefined);
  }

  recoveryIssues(taskId: string, projectId: string): Array<'historical_execution_not_resumable' | 'research_execution_intent_uncommitted' | 'agent_tool_effect_receipt_missing'> {
    const executions = this.executions(taskId, projectId);
    const issues: Array<'historical_execution_not_resumable' | 'research_execution_intent_uncommitted' | 'agent_tool_effect_receipt_missing'> = [];
    if (executions.some(execution => execution.toolProtocolVersion !== TOOL_PROTOCOL_VERSION ||
        execution.associationState === 'historical' || execution.frozenInputs === null)) issues.push('historical_execution_not_resumable');
    if (executions.some(execution => execution.associationState === 'pending' || execution.associationState === 'failed')) issues.push('research_execution_intent_uncommitted');
    const missing = this.db.prepare(
      "SELECT 1 FROM agent_tool_effects e LEFT JOIN agent_tool_effect_results r ON r.operation_id=e.operation_id WHERE e.run_id=? AND e.status='succeeded' AND r.operation_id IS NULL LIMIT 1");
    if (executions.some(execution => missing.get(execution.nodeBinding.kind === 'dag'
      ? execution.nodeBinding.nodeId : execution.executionId) !== undefined)) issues.push('agent_tool_effect_receipt_missing');
    return issues;
  }

  events(request: { taskId: string; projectId: string; afterSequence: number; limit: number }) {
    this.get(request.taskId, request.projectId);
    const rows = this.db.prepare(
      'SELECT stream_sequence, envelope_json FROM research_task_events WHERE task_id = ? AND stream_sequence > ? ORDER BY stream_sequence LIMIT ?')
      .all(request.taskId, request.afterSequence, request.limit + 1) as Array<{stream_sequence: number; envelope_json: string}>;
    const cursor = this.db.prepare('SELECT next_sequence FROM research_task_event_cursors WHERE task_id = ?')
      .get(request.taskId) as {next_sequence: number} | undefined;
    let expected = request.afterSequence + 1;
    let gap: {afterSequence: number; firstAvailableSequence: number} | null = null;
    const events = rows.slice(0, request.limit).map(row => {
      const event = researchTaskEventSchema.parse(parseExecutionEvent(row.envelope_json));
      if (event.sequence !== row.stream_sequence || event.streamId !== `task:${request.taskId}` ||
          event.payload.taskId !== request.taskId || event.taskId !== request.taskId || event.projectId !== request.projectId) throw new Error('research_task_event_identity_corrupt');
      if (event.sequence !== expected && gap === null) gap = {afterSequence: expected - 1, firstAvailableSequence: event.sequence};
      expected = event.sequence + 1;
      return event;
    });
    if (rows.length <= request.limit && expected < (cursor?.next_sequence ?? 1) && gap === null) {
      gap = {afterSequence: expected - 1, firstAvailableSequence: cursor!.next_sequence};
    }
    return researchTaskEventsPageSchema.parse({
      events, nextSequence: events.at(-1)?.sequence ?? request.afterSequence, hasMore: rows.length > request.limit, gap
    });
  }

  receiveEvent(input: {eventId: string; taskId: string; projectId: string; eventType: string; payload: Record<string, unknown>; payloadHash: string; createdAt: string}): void {
    if (executionPayloadHash(input.payload) !== input.payloadHash) throw new Error('research_outbox_payload_corrupt');
    this.db.transaction(() => {
      this.get(input.taskId, input.projectId);
      const identityHash = digest(input);
      const delivered = this.db.prepare('SELECT payload_hash FROM research_task_event_deliveries WHERE event_id=?').get(input.eventId) as {payload_hash: string} | undefined;
      if (delivered !== undefined) {
        if (delivered.payload_hash !== identityHash) throw new Error('research_outbox_identity_conflict');
        return;
      }
      const result = this.db.prepare('INSERT INTO research_task_events(task_id,event_type,created_at) VALUES(?,?,?)').run(input.taskId,input.eventType,input.createdAt);
      const row = this.db.prepare('SELECT stream_sequence FROM research_task_events WHERE sequence=?').get(result.lastInsertRowid) as {stream_sequence: number};
      const envelope = researchTaskEventSchema.parse(createExecutionEvent({streamId: `task:${input.taskId}`,
        projectId: input.projectId, taskId: input.taskId, runId: null,
        sequence: row.stream_sequence, eventType: input.eventType, actor: {kind: 'main', id: 'research-outbox'},
        correlationId: input.taskId, causationId: input.eventId, createdAt: input.createdAt,
        payload: {taskId: input.taskId, executionKind: null, executionId: null, callId: null, state: null, reason: null, detail: input.payload}}));
      this.db.prepare('UPDATE research_task_events SET envelope_json=? WHERE sequence=?').run(JSON.stringify(envelope),result.lastInsertRowid);
      this.db.prepare('INSERT INTO research_task_event_deliveries VALUES(?,?)').run(input.eventId,identityHash);
    }).immediate();
  }

  reconcileStageIntents(exists: (id: string, projectId: string) => boolean): void {
    const pending = this.db.prepare("SELECT execution_id,project_id FROM research_task_executions WHERE kind='stage' AND json_extract(snapshot_json,'$.associationState')='pending'")
      .all() as Array<{execution_id: string; project_id: string}>;
    for (const row of pending) {
      if (exists(row.execution_id, row.project_id)) continue;
      this.db.transaction(() => {
        const execution = this.requireExecution('stage', row.execution_id, row.project_id);
        this.db.prepare("UPDATE research_task_executions SET snapshot_json=? WHERE kind='stage' AND execution_id=?")
          .run(JSON.stringify({...execution, associationState: 'failed'}), row.execution_id);
        const task = this.get(execution.taskId, row.project_id);
        this.setStatus(task.id, task.projectId, 'interrupted', 'research_execution_intent_uncommitted', [task.status]);
      }).immediate();
    }
  }

  taskForChat(runId: string): ResearchTask | null {
    const row = this.db.prepare(`SELECT t.id,t.project_id,t.status,t.snapshot_json FROM research_task_executions e
      JOIN research_tasks t ON t.id = e.task_id WHERE e.kind = 'chat' AND e.execution_id = ?`)
      .get(runId) as TaskRow | undefined;
    if (row === undefined) return null;
    const task = parseTaskRow(row);
    const execution = this.requireExecution('chat', runId, task.projectId);
    if (execution.taskId !== task.id) throw new Error('research_task_execution_identity_corrupt');
    return task;
  }

  taskForChatScope(request: { runId: string; threadId: string; projectId: string }): ResearchTask | null {
    const task = this.taskForChat(request.runId);
    if (task === null) return null;
    const run = this.db.prepare('SELECT thread_id FROM agent_runs WHERE id = ?')
      .get(request.runId) as { thread_id: string } | undefined;
    if (run === undefined) throw new Error('task_run_not_found');
    if (run.thread_id !== request.threadId) throw new Error('research_task_thread_mismatch');
    if (task.projectId !== request.projectId) throw new Error('research_task_project_mismatch');
    return task;
  }

  chatDiagnostics(runId: string): {
    status: string; startedAt: string | null; endedAt: string | null; providerId: string | null; modelId: string | null; error: string | null;
  } {
    const row = this.db.prepare(`SELECT r.status,r.started_at startedAt,r.ended_at endedAt,
      r.provider_id providerId,r.model_id modelId,COALESCE(r.snapshot_error_code,json_extract(t.telemetry_json,'$.terminal.errorCode')) error
      FROM agent_runs r LEFT JOIN agent_run_telemetry t ON t.run_id = r.id WHERE r.id = ?`)
      .get(runId) as { status: string; startedAt: string | null; endedAt: string | null;
        providerId: string | null; modelId: string | null; error: string | null } | undefined;
    if (row === undefined) throw new Error('task_run_not_found');
    return row;
  }

  reconcileInterruptedChats(): void {
    const rows = this.db.prepare(`SELECT DISTINCT t.id,t.project_id FROM research_tasks t
      JOIN research_task_executions e ON e.task_id = t.id AND e.kind = 'chat'
      JOIN agent_runs r ON r.id = e.execution_id
      WHERE r.status = 'interrupted' AND t.status = 'active'`)
      .all() as Array<{ id: string; project_id: string }>;
    for (const row of rows) this.setStatus(row.id, row.project_id, 'interrupted',
      'research_task_interrupted_by_restart', ['active']);
  }

  setStatus(taskId: string, projectId: string, status: ResearchTask['status'], reason: string | null,
    allowed: ResearchTask['status'][]): ResearchTask {
    return this.db.transaction(() => {
      const task = this.get(taskId, projectId);
      if (!allowed.includes(task.status)) throw new Error('research_task_status_conflict');
      const changed = researchTaskSchema.parse({ ...task, status, statusReason: reason, updatedAt: this.now() });
      this.db.prepare('UPDATE research_tasks SET status = ?, snapshot_json = ? WHERE id = ?')
        .run(status, JSON.stringify(changed), taskId);
      return changed;
    }).immediate();
  }

  continueWith<T>(taskId: string, projectId: string, operation: () => T): T {
    const previous = this.get(taskId, projectId);
    this.db.transaction(() => {
      const reason = this.get(taskId, projectId).statusReason;
      if (reason === 'research_task_cleanup_failed' || reason === 'research_task_cleanup_pending') {
        throw new Error('research_task_cleanup_unconfirmed');
      }
      if (this.hasUnresolvedEffects(taskId, projectId)) throw new Error('research_task_effect_unresolved');
      const issue = this.recoveryIssues(taskId, projectId)[0];
      if (issue !== undefined) throw new Error(issue);
      this.setStatus(taskId, projectId, 'active', null, ['paused', 'interrupted', 'failed', 'cancelled']);
    }).immediate();
    // The dispatch must commit its agent intent before committing the research database.
    try { return operation(); } catch (error) {
      this.setStatus(taskId, projectId, previous.status, previous.statusReason, ['active']);
      throw error;
    }
  }

  confirmExecution(kind: ResearchTaskExecution['kind'], executionId: string, projectId: string, frozenInputs: ResearchTaskExecution['frozenInputs']): ResearchTaskExecution {
    return this.db.transaction(() => {
      const execution = this.requireExecution(kind, executionId, projectId);
      if (execution.frozenInputs === null || JSON.stringify(execution.frozenInputs) !== JSON.stringify(frozenInputs) ||
          !['pending', 'confirmed'].includes(execution.associationState)) throw new Error('research_task_execution_conflict');
      if (execution.associationState === 'confirmed') return execution;
      const confirmed = researchTaskExecutionSchema.parse({...execution, associationState: 'confirmed'});
      this.db.prepare('UPDATE research_task_executions SET snapshot_json = ? WHERE kind = ? AND execution_id = ?')
        .run(JSON.stringify(confirmed), kind, executionId);
      return confirmed;
    }).immediate();
  }

  linkStage(run: ResearchStageRun, dispatch: ConsumedResearchDispatchGrant | null): ResearchTaskExecution {
    return this.db.transaction(() => {
      const manifestHash = digest({ policy: run.policy, skillHash: run.skillHash, toolNames: run.toolNames });
      const contract = run.executionSnapshot;
      const previous = this.findExecution('stage', run.id, run.projectId);
      if (contract === null || contract.frozenInputs.manifestHash !== manifestHash) {
        throw new Error('research_stage_snapshot_invalid');
      }
      if (dispatch !== null) {
        assertResearchDispatchGrant(dispatch);
        if (dispatch.requestHash !== researchDispatchRequestHash({projectId: run.projectId, expectedStage: run.stage, instruction: run.instruction, requestId: run.requestId})) {
          throw new Error('research_dispatch_request_mismatch');
        }
      }
      if (previous !== null) {
        if (previous.manifestHash !== manifestHash || JSON.stringify(previous.frozenInputs) !== JSON.stringify(contract.frozenInputs) ||
            JSON.stringify(previous.nodeBinding) !== JSON.stringify(contract.nodeBinding) ||
            (dispatch !== null && (previous.parentKind !== 'chat' || previous.parentExecutionId !== dispatch.runId))) {
          throw new Error('research_task_execution_conflict');
        }
        return previous;
      }
      if (contract.nodeBinding.kind !== 'none') throw new Error('research_stage_snapshot_invalid');
      const attach = (execution: ResearchTaskExecution): ResearchTaskExecution => {
        const previousNode = run.retryOfRunId === null ? null : this.requireExecution('stage', run.retryOfRunId, run.projectId).nodeBinding;
        if (previousNode?.kind === 'none') throw new Error('historical_execution_not_resumable');
        const node = this.graph.register(execution, {stage: run.stage, role: run.role, readonly: run.parentRunId !== null,
          retryNodeId: previousNode?.kind === 'dag' ? previousNode.nodeId : null});
        const nodeBinding = {kind: 'dag' as const, nodeId: node.id, graphRevision: node.graphRevision};
        const linked = researchTaskExecutionSchema.parse({...execution, nodeBinding});
        this.db.prepare("UPDATE research_task_executions SET snapshot_json=? WHERE kind='stage' AND execution_id=?").run(JSON.stringify(linked), run.id);
        run.executionSnapshot = {...contract, nodeBinding};
        return linked;
      };
      const captured = {...contract, associationState: 'pending' as const};
      const {schemaVersion: _version, ...binding} = captured;
      if (dispatch !== null) {
        assertResearchDispatchGrant(dispatch);
        if (dispatch.projectId !== run.projectId) throw new Error('research_task_project_mismatch');
        if (dispatch.requestHash !== researchDispatchRequestHash({
          projectId: run.projectId, expectedStage: run.stage, instruction: run.instruction, requestId: run.requestId
        })) throw new Error('research_dispatch_request_mismatch');
        const chat = this.findExecution('chat', dispatch.runId, run.projectId);
        const task = chat === null ? this.createTask(run.projectId, run.instruction, dispatch.runId) : this.get(chat.taskId, run.projectId);
        this.link({ taskId: task.id, projectId: run.projectId, kind: 'chat', executionId: dispatch.runId,
          parentKind: null, parentExecutionId: null, associationSource: 'direct', manifestHash: dispatch.manifestHash });
        return attach(this.link({ taskId: task.id, projectId: run.projectId, kind: 'stage', executionId: run.id,
          parentKind: 'chat', parentExecutionId: dispatch.runId, associationSource: 'chat_dispatch', manifestHash, ...binding }));
      }
      const parentId = run.parentRunId ?? run.retryOfRunId;
      if (parentId !== null) {
        const parent = this.findExecution('stage', parentId, run.projectId);
        if (parent !== null) return attach(this.link({ taskId: parent.taskId, projectId: run.projectId, kind: 'stage', executionId: run.id,
          parentKind: 'stage', parentExecutionId: parentId,
          associationSource: run.parentRunId === null ? 'retry' : 'review', manifestHash, ...binding }));
        throw new Error('research_task_execution_unlinked');
      }
      const task = this.createTask(run.projectId, run.instruction, null);
      return attach(this.link({ taskId: task.id, projectId: run.projectId, kind: 'stage', executionId: run.id,
        parentKind: null, parentExecutionId: null, associationSource: 'direct', manifestHash, ...binding }));
    }).immediate();
  }

  linkOwned(input: ExecutionIdentity & { projectId: string; ownerRunId: string | null; goal: string; snapshot: unknown }): ResearchTaskExecution {
    return this.db.transaction(() => {
      const parent = input.ownerRunId === null ? null : this.requireExecution('stage', input.ownerRunId, input.projectId);
      const existing = this.findExecution(input.kind, input.executionId, input.projectId);
      const owner = parent ?? existing;
      const task = owner === null ? this.createTask(input.projectId, input.goal, null) : this.get(owner.taskId, input.projectId);
      return this.link({ taskId: task.id, projectId: input.projectId, kind: input.kind, executionId: input.executionId,
        parentKind: parent === null ? null : 'stage', parentExecutionId: input.ownerRunId,
        associationSource: parent === null ? 'direct' : 'owned', manifestHash: digest(input.snapshot),
        frozenInputs: {schemaVersion: 1, requestHash: digest(input.snapshot), manifestHash: digest(input.snapshot),
          policyHash: digest({owner: parent?.frozenInputs?.policyHash ?? null}),
          versions: [{kind: 'context', id: input.executionId, hash: digest(input.snapshot)}]} });
    }).immediate();
  }

  linkReviewSearch(snapshot: ResearchReviewSearchSnapshot, dispatch: ConsumedReviewSearchDispatchGrant): ResearchTaskExecution {
    assertReviewSearchDispatchGrant(dispatch);
    const {projectId} = snapshot.request;
    if (dispatch.projectId !== projectId || snapshot.actor.kind !== 'agent' || snapshot.actor.id !== dispatch.runId ||
        dispatch.requestHash !== reviewSearchDispatchRequestHash(snapshot.request)) throw new Error('research_dispatch_request_mismatch');
    return this.db.transaction(() => {
      const chat = this.findExecution('chat', dispatch.runId, projectId);
      const task = chat === null ? this.createTask(projectId, snapshot.parameters.query, dispatch.runId) : this.get(chat.taskId, projectId);
      this.link({taskId: task.id, projectId, kind: 'chat', executionId: dispatch.runId, parentKind: null,
        parentExecutionId: null, associationSource: 'direct', manifestHash: dispatch.manifestHash});
      return this.link({taskId: task.id, projectId, kind: 'review_search', executionId: snapshot.id,
        parentKind: 'chat', parentExecutionId: dispatch.runId, associationSource: 'chat_dispatch',
        manifestHash: digest({snapshot, parentManifestHash: dispatch.manifestHash}),
        origin: {kind: 'conversation', runId: dispatch.runId, grantId: dispatch.grantId, requestHash: dispatch.requestHash},
        frozenInputs: {schemaVersion: 1, requestHash: snapshot.requestHash,
          manifestHash: digest({snapshot, parentManifestHash: dispatch.manifestHash}), policyHash: snapshot.protocolVersionHash,
          versions: [{kind: 'plan', id: snapshot.request.versionId, hash: snapshot.protocolVersionHash},
            {kind: 'context', id: snapshot.id, hash: digest(snapshot)}]}});
    }).immediate();
  }

  assertReviewSearchActive(owner: ResearchReviewSearchOwnership, executionId: string, expectedExecutionHash: string): void {
    const execution = this.requireExecution('review_search', executionId, owner.projectId);
    const parent = this.requireExecution('chat', owner.runId, owner.projectId);
    if (execution.taskId !== parent.taskId || execution.parentKind !== 'chat' || execution.parentExecutionId !== owner.runId ||
        parent.manifestHash !== owner.manifestHash || execution.manifestHash !== expectedExecutionHash) throw new Error('research_review_owner_mismatch');
    if (this.get(execution.taskId, owner.projectId).status !== 'active') throw new Error('research_task_not_active');
    this.requireReviewSearchParent(owner);
  }

  assertReviewSearchParent(owner: Pick<ResearchReviewSearchOwnership, 'runId' | 'threadId' | 'projectId' | 'manifestHash'>): void {
    this.requireReviewSearchParent(owner);
  }

  private requireReviewSearchParent(owner: Pick<ResearchReviewSearchOwnership, 'runId' | 'threadId' | 'projectId' | 'manifestHash'>) {
    const run = this.db.prepare(`SELECT r.status,r.thread_id,r.snapshot_json,r.snapshot_version,t.research_project_id
      FROM agent_runs r JOIN agent_threads t ON t.id=r.thread_id WHERE r.id=?`)
      .get(owner.runId) as {status: string; thread_id: string; snapshot_json: string; snapshot_version: number;
        research_project_id: string | null} | undefined;
    if (run === undefined || run.status !== 'running' || run.thread_id !== owner.threadId) throw new Error('research_dispatch_parent_not_active');
    if (this.db.prepare('SELECT 1 FROM agent_execution_run_fences WHERE run_id=?').get(owner.runId) !== undefined) {
      throw new Error('research_dispatch_parent_revoked');
    }
    const snapshot = parseChatSnapshot(run.snapshot_json);
    const {manifestHash, ...manifest} = snapshot.capabilityManifest;
    if (run.snapshot_version !== 11 || run.research_project_id !== owner.projectId ||
        snapshot.runId !== owner.runId || snapshot.threadId !== owner.threadId || snapshot.researchProjectId !== owner.projectId ||
        manifestHash !== owner.manifestHash || digest(manifest) !== owner.manifestHash) throw new Error('research_dispatch_parent_binding_invalid');
    return run;
  }

  private createTask(projectId: string, goal: string, rootAgentRunId: string | null): ResearchTask {
    const task = researchTaskSchema.parse({
      schemaVersion: 3, id: `research_task_${randomUUID()}`, projectId, goal, rootAgentRunId,
      status: 'active', statusReason: null, createdAt: this.now(), updatedAt: this.now()
    });
    this.db.prepare('INSERT INTO research_tasks (id, project_id, status, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(task.id, task.projectId, task.status, JSON.stringify(task), task.createdAt);
    return task;
  }

  private rootChatModelConfig(runId: string): RunModelConfig {
    const row = this.db.prepare('SELECT snapshot_json FROM agent_runs WHERE id = ?')
      .get(runId) as { snapshot_json: string | null } | undefined;
    if (row === undefined || row.snapshot_json === null) throw new Error('research_task_parent_snapshot_missing');
    return parseChatSnapshot(row.snapshot_json).modelConfig;
  }

  private link(input: ExecutionInput): ResearchTaskExecution {
    const task = this.get(input.taskId, input.projectId);
    if (input.parentKind !== null && input.parentExecutionId !== null) {
      const parent = this.requireExecution(input.parentKind, input.parentExecutionId, input.projectId);
      if (parent.taskId !== input.taskId) throw new Error('research_task_parent_mismatch');
    }
    const existing = this.findExecution(input.kind, input.executionId, input.projectId);
    const snapshot = input.kind === 'chat' ? this.db.prepare('SELECT snapshot_json FROM agent_runs WHERE id = ?').get(input.executionId) as {snapshot_json: string} | undefined : undefined;
    const chatSnapshot = snapshot === undefined ? null : parseChatSnapshot(snapshot.snapshot_json);
    const frozenInputs = input.frozenInputs ?? chatSnapshot?.frozenInputs;
    if (frozenInputs === undefined) throw new Error('research_execution_inputs_required');
    const candidate = researchTaskExecutionSchema.parse({schemaVersion: 3, nodeBinding: {kind: 'none'},
      origin: chatSnapshot?.origin ?? {kind: 'main', action: 'owned', requestId: input.executionId}, frozenInputs, associationState: 'confirmed',
      ...input, toolProtocolVersion: TOOL_PROTOCOL_VERSION, createdAt: existing?.createdAt ?? this.now()});
    if (existing !== null) {
      if (JSON.stringify(existing) !== JSON.stringify(candidate)) throw new Error('research_task_execution_conflict');
      return existing;
    }
    if (task.status !== 'active') throw new Error('research_task_not_active');
    const execution = candidate;
    this.db.prepare('INSERT INTO research_task_executions (kind, execution_id, task_id, project_id, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(execution.kind, execution.executionId, execution.taskId, execution.projectId, JSON.stringify(execution), execution.createdAt);
    if (execution.kind === 'chat' || execution.kind === 'stage') {
      const drift = this.db.prepare('SELECT 1 FROM agent_calls WHERE run_id = ? AND task_id IS NOT NULL AND task_id != ?')
        .get(execution.executionId, execution.taskId);
      if (drift !== undefined) throw new Error('research_task_call_association_conflict');
      this.db.prepare('UPDATE agent_calls SET task_id = ? WHERE run_id = ? AND execution_kind = ?')
        .run(execution.taskId, execution.executionId, execution.kind);
    }
    return execution;
  }
}
