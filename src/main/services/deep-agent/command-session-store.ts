import { randomUUID } from 'node:crypto';
import type { Database as DatabaseConnection } from 'better-sqlite3';
import type { RocCommandProfile } from './command-tool-contract';
import { z } from 'zod';
import { AgentToolEffectStore } from './tool-effect-store';

const resultSchema = z.object({ command: z.string(), cwd: z.string(), output: z.string(),
  exitCode: z.number().int(), usedRtk: z.boolean(), truncated: z.boolean().optional(), bypassReason: z.string().optional() }).strict();
const sessionBase = z.object({sessionId: z.string().min(1), cancellationRequested: z.boolean(),
  profile: z.enum(['isolated_read', 'isolated_write', 'trusted_host'])}).strict();
export const commandSessionViewSchema = z.union([
  sessionBase.extend({state: z.literal('running'), effectOutcome: z.literal('pending')}),
  sessionBase.extend({state: z.literal('completed'), effectOutcome: z.literal('observed'), result: resultSchema}),
  sessionBase.extend({state: z.literal('not_started'), effectOutcome: z.literal('not_applied'),
    errorCode: z.literal('command_session_not_started')}),
  sessionBase.extend({state: z.literal('unknown'), effectOutcome: z.literal('unknown'), errorCode: z.string().optional()}),
  sessionBase.extend({state: z.literal('unknown'), effectOutcome: z.literal('reconciled'), errorCode: z.string().optional(),
    resolution: z.object({outcome: z.enum(['applied', 'not_applied']), reference: z.string()}).strict()})
]);

export type CommandSessionOwner = Readonly<{
  runId: string; threadId: string; manifestHash: string;
  workspacePath: string; workspaceDev: string; workspaceIno: string;
  executionPath: string;
}>;
export type CommandSessionResult = Readonly<{
  command: string; cwd: string; output: string; exitCode: number; usedRtk: boolean;
  truncated?: boolean; bypassReason?: string;
}>;
export type CommandSessionView = Readonly<z.infer<typeof commandSessionViewSchema>>;
type SessionRow = {
  id: string; run_id: string; thread_id: string; execution_path: string; tool_call_id: string; operation_id: string; input_hash: string;
  tool_name: string; profile: RocCommandProfile; workspace_path: string; workspace_dev: string; workspace_ino: string;
  manifest_hash: string; status: CommandSessionView['state']; cancellation_requested: number;
  result_json: string | null; error_code: string | null;
};

/** Durable state owns command completion; a launching tool receipt only acknowledges acceptance. */
export class CommandSessionStore {
  private readonly effects: AgentToolEffectStore;
  constructor(private readonly db: DatabaseConnection) { this.effects = new AgentToolEffectStore(db); }

  create(owner: CommandSessionOwner, input: {
    toolCallId: string; operationId: string; inputHash: string; toolName: string; profile: RocCommandProfile;
  }): CommandSessionView {
    const now = new Date().toISOString(), id = randomUUID();
    this.db.prepare(`INSERT INTO agent_command_sessions
      (id,run_id,thread_id,execution_path,tool_call_id,operation_id,input_hash,tool_name,profile,workspace_path,workspace_dev,
       workspace_ino,manifest_hash,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'running',?,?)`)
      .run(id, owner.runId, owner.threadId, owner.executionPath, input.toolCallId, input.operationId, input.inputHash, input.toolName, input.profile,
        owner.workspacePath, owner.workspaceDev, owner.workspaceIno, owner.manifestHash, now, now);
    return this.read(owner, id);
  }

  findCall(owner: CommandSessionOwner, toolCallId: string, inputHash: string, profile: RocCommandProfile): CommandSessionView | undefined {
    const row = this.db.prepare('SELECT * FROM agent_command_sessions WHERE run_id=? AND execution_path=? AND tool_call_id=?')
      .get(owner.runId, owner.executionPath, toolCallId) as SessionRow | undefined;
    if (row === undefined) return undefined;
    this.assertOwner(owner, row);
    if (row.input_hash !== inputHash || row.profile !== profile) throw new Error('command_session_input_changed');
    return this.view(row);
  }

  read(owner: CommandSessionOwner, id: string): CommandSessionView {
    return this.view(this.require(owner, id));
  }

  requestCancellation(owner: CommandSessionOwner, id: string): CommandSessionView {
    this.require(owner, id);
    this.db.prepare(`UPDATE agent_command_sessions SET cancellation_requested=1,updated_at=? WHERE id=? AND status='running'`)
      .run(new Date().toISOString(), id);
    return this.read(owner, id);
  }

  complete(owner: CommandSessionOwner, id: string, result: CommandSessionResult, finishEffect: () => void): CommandSessionView {
    const validated = resultSchema.parse(result);
    return this.db.transaction(() => {
      this.require(owner, id);
      finishEffect();
      const changed = this.db.prepare(`UPDATE agent_command_sessions SET status='completed',result_json=?,updated_at=?
        WHERE id=? AND status='running'`).run(JSON.stringify(validated), new Date().toISOString(), id);
      if (changed.changes !== 1) throw new Error('command_session_transition_conflict');
      return this.read(owner, id);
    }).immediate();
  }

  unknown(owner: CommandSessionOwner, id: string, errorCode: string, finishEffect?: () => void): CommandSessionView {
    return this.db.transaction(() => {
      this.require(owner, id);
      finishEffect?.();
      this.db.prepare(`UPDATE agent_command_sessions SET status='unknown',error_code=?,updated_at=? WHERE id=? AND status='running'`)
        .run(errorCode, new Date().toISOString(), id);
      return this.read(owner, id);
    }).immediate();
  }

  /** A rolled-back reservation proves no dispatch; retain the call tombstone so replay cannot start it. */
  notStarted(owner: CommandSessionOwner, id: string, operationId: string, abandon: () => boolean): CommandSessionView {
    return this.db.transaction(() => {
      const row = this.require(owner, id);
      if (row.status !== 'running' || row.operation_id !== operationId || !abandon()) {
        throw new Error('command_session_not_started_unverified');
      }
      this.db.prepare(`UPDATE agent_command_sessions SET status='not_started',error_code='command_session_not_started',updated_at=? WHERE id=?`)
        .run(new Date().toISOString(), id);
      return this.read(owner, id);
    }).immediate();
  }

  reconcileStartup(): number {
    return this.db.prepare(`UPDATE agent_command_sessions SET status='unknown',error_code='command_session_interrupted',updated_at=?
      WHERE status='running'`).run(new Date().toISOString()).changes;
  }

  assertRunSettled(runId: string): void {
    const pending = this.db.prepare("SELECT * FROM agent_command_sessions WHERE run_id=? AND status IN ('running','unknown')").all(runId) as SessionRow[];
    if (pending.some(row => this.view(row).effectOutcome !== 'reconciled')) throw new Error('command_session_run_unresolved');
  }

  private view(row: SessionRow): CommandSessionView {
    const value = view(row);
    if (row.status !== 'unknown') return value;
    // Recovery uses the existing operator/provider receipt, including its hash
    // validation. It does not manufacture missing process output or restart work.
    const effect = this.effects.readState({runId: row.run_id, executionPath: `${row.execution_path}/command-session`,
      checkpointId: row.tool_call_id, toolCallId: row.tool_call_id});
    const receipt = effect.receipt;
    if (effect.operationId !== row.operation_id || receipt?.kind !== 'resolution' || receipt.operationId !== row.operation_id ||
      !((effect.status === 'succeeded' && receipt.outcome === 'applied') || (effect.status === 'failed_retryable' && receipt.outcome === 'not_applied'))) return value;
    return commandSessionViewSchema.parse({...value, effectOutcome: 'reconciled', resolution: {outcome: receipt.outcome, reference: receipt.reference}});
  }

  private require(owner: CommandSessionOwner, id: string): SessionRow {
    const row = this.db.prepare('SELECT * FROM agent_command_sessions WHERE id=?').get(id) as SessionRow | undefined;
    if (row === undefined) throw new Error('command_session_not_found');
    this.assertOwner(owner, row);
    return row;
  }

  private assertOwner(owner: CommandSessionOwner, row: SessionRow): void {
    if (row.run_id !== owner.runId || row.thread_id !== owner.threadId || row.execution_path !== owner.executionPath || row.manifest_hash !== owner.manifestHash ||
        row.workspace_path !== owner.workspacePath || row.workspace_dev !== owner.workspaceDev || row.workspace_ino !== owner.workspaceIno) {
      throw new Error('command_session_owner_mismatch');
    }
  }
}

function view(row: SessionRow): CommandSessionView {
  return commandSessionViewSchema.parse({sessionId: row.id, state: row.status, cancellationRequested: row.cancellation_requested === 1,
    effectOutcome: row.status === 'running' ? 'pending' : row.status === 'completed' ? 'observed'
      : row.status === 'not_started' ? 'not_applied' : 'unknown',
    profile: row.profile,
    ...(row.result_json === null ? {} : {result: resultSchema.parse(JSON.parse(row.result_json))}),
    ...(row.error_code === null ? {} : {errorCode: row.error_code})});
}
