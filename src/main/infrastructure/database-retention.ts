import type { Database as DatabaseConnection } from 'better-sqlite3';

import { RocSqliteCheckpointer } from '../services/deep-agent/sqlite-checkpointer';

export type RocDatabaseRetentionPolicy = {
  terminalRunRetentionDays: number;
  maxCheckpointsPerThread: number;
  autoMemoryAuditRetentionDays: number;
  /**
   * `settings.memory.sessionRetentionDays`. Backs the memory panel's "保留 N 天" line: the panel
   * has always displayed this window, so it has to be the window the retention pass actually
   * applies to `session_messages`.
   */
  sessionMessageRetentionDays: number;
};

export type RocDatabaseRetentionResult = {
  deleted: {
    agentEvents: number;
    agentRunEvents: number;
    agentOutbox: number;
    runTelemetry: number;
    checkpoints: number;
    checkpointWrites: number;
    toolEffects: number;
    contextArtifacts: number;
    sessionMessages: number;
    memoryAudit: number;
  };
};

export function runDatabaseRetention(input: {
  agentDb: DatabaseConnection;
  memoryDb: DatabaseConnection;
  policy: RocDatabaseRetentionPolicy;
  now: Date;
}): RocDatabaseRetentionResult {
  validatePolicy(input.policy);
  const terminalCutoff = cutoffIso(input.now, input.policy.terminalRunRetentionDays);
  const sessionCutoff = cutoffIso(input.now, input.policy.sessionMessageRetentionDays);
  const memoryAuditCutoff = cutoffIso(input.now, input.policy.autoMemoryAuditRetentionDays);
  const agentDeleted = runAgentRetention(input.agentDb, input.policy, terminalCutoff, sessionCutoff);
  const memoryAudit = runMemoryRetention(input.memoryDb, memoryAuditCutoff);
  return {
    deleted: {
      ...agentDeleted,
      memoryAudit
    }
  };
}

function runAgentRetention(
  agentDb: DatabaseConnection,
  policy: RocDatabaseRetentionPolicy,
  terminalCutoff: string,
  sessionCutoff: string
): Omit<RocDatabaseRetentionResult['deleted'], 'memoryAudit'> {
  return agentDb.transaction(() => {
    try {
      createProtectedThreadTempTable(agentDb, terminalCutoff);
      createOldRunTempTable(agentDb, terminalCutoff);
      const protectedThreadIds = agentDb.prepare('SELECT thread_id FROM retention_protected_threads').pluck().all() as string[];
      // The candidate set already lives in SQLite. Keep it there instead of taking
      // every old run across the JS boundary and opening nested transactions per table.
      const agentEvents = deleteRowsForOldRuns(agentDb, 'agent_events');
      deleteRowsForOldRuns(agentDb, 'agent_run_event_snapshots');
      const agentRunEvents = deleteRowsForOldRuns(agentDb, 'agent_run_event_snapshot_pending')
        + deleteRowsForOldRuns(agentDb, 'agent_run_events');
      deleteRowsForOldRuns(agentDb, 'agent_run_event_cursors');
      const agentOutbox = deleteRowsForOldRuns(agentDb, 'agent_outbox');
      const runTelemetry = deleteRowsForOldRuns(agentDb, 'agent_run_telemetry');
      const toolEffects = deleteOldToolEffects(agentDb);
      const contextArtifacts = deleteRowsForOldRuns(agentDb, 'context_artifacts');
      // Session messages age out by their own window, not the run window: a thread can be long
      // finished while its transcript is still recent. The protected-thread list keeps the
      // transcripts of runs that are still live (or awaiting an interrupt) intact.
      const sessionMessages = agentDb
        .prepare(
          `DELETE FROM session_messages
           WHERE created_at < ?
             AND thread_id NOT IN (SELECT thread_id FROM retention_protected_threads)`
        )
        .run(sessionCutoff).changes;
      const { checkpointWrites, checkpoints } = new RocSqliteCheckpointer(agentDb).deleteExcessCheckpoints({
        protectedThreadIds,
        maxCheckpointsPerThread: policy.maxCheckpointsPerThread
      });
      return {
        agentEvents,
        agentRunEvents,
        agentOutbox,
        runTelemetry,
        checkpoints,
        checkpointWrites,
        toolEffects,
        contextArtifacts,
        sessionMessages
      };
    } finally {
      dropTempTables(agentDb);
    }
  })();
}

type RunOwnedRetentionTable =
  | 'agent_events'
  | 'agent_run_event_snapshots'
  | 'agent_run_event_snapshot_pending'
  | 'agent_run_events'
  | 'agent_run_event_cursors'
  | 'agent_outbox'
  | 'agent_run_telemetry'
  | 'agent_tool_effect_reconciliations'
  | 'agent_tool_effects'
  | 'context_artifacts';

function deleteRowsForOldRuns(db: DatabaseConnection, table: RunOwnedRetentionTable): number {
  return db.prepare(`DELETE FROM ${table} WHERE run_id IN (SELECT run_id FROM temp.retention_old_runs)`).run().changes;
}

function deleteOldToolEffects(db: DatabaseConnection): number {
  // Independently check the exact run set before removing receipts. The thread
  // protection above keeps live work; this extra check also catches inconsistent historic links.
  const pending = db.prepare(`SELECT 1 FROM agent_tool_effects
    WHERE run_id IN (SELECT run_id FROM temp.retention_old_runs)
      AND status IN ('reserved','in_progress','unknown')
    LIMIT 1`).get();
  if (pending !== undefined) throw new Error('agent_tool_effect_pending_reconciliation');
  db.prepare(`DELETE FROM agent_tool_effect_results WHERE operation_id IN (
    SELECT operation_id FROM agent_tool_effects
    WHERE run_id IN (SELECT run_id FROM temp.retention_old_runs)
  )`).run();
  deleteRowsForOldRuns(db, 'agent_tool_effect_reconciliations');
  return deleteRowsForOldRuns(db, 'agent_tool_effects');
}

function createOldRunTempTable(agentDb: DatabaseConnection, terminalCutoff: string): void {
  agentDb.exec(`
    DROP TABLE IF EXISTS temp.retention_old_runs;
    CREATE TEMP TABLE retention_old_runs (
      run_id TEXT PRIMARY KEY
    );
  `);
  agentDb
    .prepare(
      `INSERT INTO retention_old_runs (run_id)
       SELECT id
       FROM agent_runs
       WHERE status IN ('failed','cancelled','completed','interrupted','archived')
         AND COALESCE(ended_at, started_at) < ?
         AND thread_id NOT IN (SELECT thread_id FROM retention_protected_threads)`
    )
    .run(terminalCutoff);
}

function createProtectedThreadTempTable(agentDb: DatabaseConnection, terminalCutoff: string): void {
  agentDb.exec(`
    DROP TABLE IF EXISTS temp.retention_protected_threads;
    CREATE TEMP TABLE retention_protected_threads (
      thread_id TEXT PRIMARY KEY
    );
  `);
  agentDb
    .prepare(
      `INSERT INTO retention_protected_threads (thread_id)
       SELECT DISTINCT thread_id
       FROM agent_runs
       WHERE status NOT IN ('failed','cancelled','completed','interrupted','archived')
          OR COALESCE(ended_at, started_at) >= ?
       UNION
       SELECT DISTINCT thread_id
       FROM agent_pending_interrupts
       UNION
       SELECT DISTINCT thread_id
       FROM agent_tool_effects
       WHERE status IN ('reserved','in_progress','unknown')`

    )
    .run(terminalCutoff);
}

function runMemoryRetention(memoryDb: DatabaseConnection, memoryAuditCutoff: string): number {
  return memoryDb
    .prepare('DELETE FROM memory_auto_audit WHERE created_at < ?')
    .run(memoryAuditCutoff).changes;
}

function dropTempTables(agentDb: DatabaseConnection): void {
  agentDb.exec(`
    DROP TABLE IF EXISTS temp.retention_old_runs;
    DROP TABLE IF EXISTS temp.retention_protected_threads;
  `);
}

function validatePolicy(policy: RocDatabaseRetentionPolicy): void {
  if (!Number.isSafeInteger(policy.terminalRunRetentionDays) || policy.terminalRunRetentionDays < 0) {
    throw new Error('database_retention_terminal_days_invalid');
  }
  if (!Number.isSafeInteger(policy.maxCheckpointsPerThread) || policy.maxCheckpointsPerThread < 1) {
    throw new Error('database_retention_checkpoint_limit_invalid');
  }
  if (!Number.isSafeInteger(policy.autoMemoryAuditRetentionDays) || policy.autoMemoryAuditRetentionDays < 0) {
    throw new Error('database_retention_memory_days_invalid');
  }
  if (!Number.isSafeInteger(policy.sessionMessageRetentionDays) || policy.sessionMessageRetentionDays < 0) {
    throw new Error('database_retention_session_days_invalid');
  }
}

function cutoffIso(now: Date, retentionDays: number): string {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  return cutoff.toISOString();
}
