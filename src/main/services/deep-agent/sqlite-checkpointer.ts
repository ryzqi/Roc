import { emitLogEvent } from '../errors';
import { getLogContext } from '../log-record';
import type { RunnableConfig } from '@langchain/core/runnables';
import {
  BaseCheckpointSaver,
  copyCheckpoint,
  type Checkpoint,
  type CheckpointMetadata,
  type CheckpointTuple
} from '@langchain/langgraph';
import type { Database as DatabaseConnection } from 'better-sqlite3';
import type { CheckpointInterrupt, CheckpointRecoveryReader } from './operation-recovery';

type CheckpointRow = {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  checkpoint_type: string;
  checkpoint_blob: Buffer;
  metadata_type: string;
  metadata_blob: Buffer;
};

type WriteRow = {
  task_id: string;
  channel: string;
  value_type: string;
  value_blob: Buffer;
};

type StoredCheckpointRow = CheckpointRow & {
  created_at: string;
};

type StoredWriteRow = WriteRow & {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  idx: number;
  created_at: string;
  task_path: string;
};

type CheckpointDeleteResult = {
  checkpoints: number;
  checkpointWrites: number;
};

type CheckpointKey = {
  threadId: string;
  checkpointNs: string;
  checkpointId: string;
};

type CheckpointMetadataRow = Pick<
  CheckpointRow,
  'thread_id' | 'checkpoint_ns' | 'checkpoint_id' | 'metadata_type' | 'metadata_blob'
>;

type CheckpointListCursor = {
  threadId: string;
  checkpointNs: string;
  checkpointId: string;
};

const filteredListPageSize = 64;

const writesIndexByChannel = new Map<string, number>([
  ['__error__', -1],
  ['__scheduled__', -2],
  ['__interrupt__', -3],
  ['__resume__', -4]
]);

export class RocSqliteCheckpointer extends BaseCheckpointSaver implements CheckpointRecoveryReader {
  constructor(private readonly db: DatabaseConnection) {
    super();
  }

  override async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    return await observeCheckpoint('read', () => this.readTuple(config));
  }

  private async readTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const key = readCheckpointKeyForGet(config);
    if (key.threadId === null) {
      return undefined;
    }
    const checkpointId =
      key.checkpointId === null ? this.readLatestCheckpointId(key.threadId, key.checkpointNs) : key.checkpointId;
    if (checkpointId === null) {
      return undefined;
    }
    const row = this.db
      .prepare(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                checkpoint_type, checkpoint_blob, metadata_type, metadata_blob
         FROM langgraph_checkpoints
         WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`
      )
      .get(key.threadId, key.checkpointNs, checkpointId) as CheckpointRow | undefined;
    if (row === undefined) {
      return undefined;
    }
    return await this.rowToTuple(row, await this.readMetadata(row));
  }

  override async *list(
    config: RunnableConfig,
    options?: Parameters<BaseCheckpointSaver['list']>[1]
  ): AsyncGenerator<CheckpointTuple> {
    const key = readCheckpointKeyForList(config);
    if (options?.limit !== undefined && options.limit <= 0) {
      return;
    }
    if (options?.filter !== undefined) {
      yield* this.listFiltered(key, options, options.filter);
      return;
    }
    const rows = this.listRows(key, options);
    for (const row of rows) {
      yield await this.rowToTuple(row, await this.readMetadata(row));
    }
  }

  override async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: Parameters<BaseCheckpointSaver['put']>[3]
  ): Promise<RunnableConfig> {
    return await observeCheckpoint('save', () => this.saveCheckpoint(config, checkpoint, metadata));
  }

  private async saveCheckpoint(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata): Promise<RunnableConfig> {
    const key = readCheckpointKeyForPut(config, checkpoint);
    const parentCheckpointId =
      config.configurable !== undefined && typeof config.configurable.checkpoint_id === 'string'
        ? config.configurable.checkpoint_id
        : null;
    const preparedCheckpoint = copyCheckpoint(checkpoint);
    // Runnable configurable values are not guaranteed to be included in framework checkpoint metadata.
    const runId = config.configurable?.run_id;
    const boundMetadata = key.checkpointNs === '' && typeof runId === 'string' && runId.length > 0
      ? {...metadata, roc_run_id: runId} : metadata;
    const [[checkpointType, checkpointBytes], [metadataType, metadataBytes]] = await Promise.all([
      this.serde.dumpsTyped(preparedCheckpoint),
      this.serde.dumpsTyped(boundMetadata)
    ]);
    this.db
      .prepare(
        `INSERT INTO langgraph_checkpoints
         (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
          checkpoint_type, checkpoint_blob, metadata_type, metadata_blob, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
           parent_checkpoint_id = excluded.parent_checkpoint_id,
           checkpoint_type = excluded.checkpoint_type,
           checkpoint_blob = excluded.checkpoint_blob,
           metadata_type = excluded.metadata_type,
           metadata_blob = excluded.metadata_blob`
      )
      .run(
        key.threadId,
        key.checkpointNs,
        key.checkpointId,
        parentCheckpointId,
        checkpointType,
        Buffer.from(checkpointBytes),
        metadataType,
        Buffer.from(metadataBytes),
        new Date().toISOString()
      );
    return {
      configurable: {
        thread_id: key.threadId,
        checkpoint_ns: key.checkpointNs,
        checkpoint_id: key.checkpointId
      }
    };
  }

  override async putWrites(
    config: RunnableConfig,
    writes: Parameters<BaseCheckpointSaver['putWrites']>[1],
    taskId: string,
    taskPath?: string
  ): Promise<void> {
    await observeCheckpoint('save_writes', () => this.saveCheckpointWrites(config, writes, taskId, taskPath));
  }

  private async saveCheckpointWrites(config: RunnableConfig, writes: Parameters<BaseCheckpointSaver['putWrites']>[1],
    taskId: string, taskPath?: string): Promise<void> {
    const key = readCheckpointKeyForWrites(config);
    requireStorageKey(taskId, 'agent_checkpoint_task_id_missing');
    // `taskPath` 是 langgraph 1.5 起 writes 的排序首键（`(task_path, task_id, idx)`）。
    // 根任务的路径是空字符串；升级前的旧行也落成 ''，所以它们会被当作根任务写入，
    // 按 task_id/idx 重新排序（旧实现按插入顺序返回，这一点不再保留——上游契约要求排序键）。
    const storedTaskPath = taskPath ?? '';
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO langgraph_checkpoint_writes
       (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value_type, value_blob, created_at, task_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO NOTHING`
    );
    const upsertSpecialWrite = this.db.prepare(
      `INSERT INTO langgraph_checkpoint_writes
       (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value_type, value_blob, created_at, task_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET
         channel = excluded.channel,
         value_type = excluded.value_type,
         value_blob = excluded.value_blob,
         created_at = excluded.created_at,
         task_path = excluded.task_path`
    );
    const serializedWrites = await Promise.all(
      writes.map(async ([channel, value], index) => {
        const [valueType, valueBytes] = await this.serde.dumpsTyped(value);
        const mappedIndex = writesIndexByChannel.get(channel);
        return {
          channel,
          index: mappedIndex === undefined ? index : mappedIndex,
          special: mappedIndex !== undefined,
          valueType,
          valueBytes
        };
      })
    );
    this.db.transaction(() => {
      for (const write of serializedWrites) {
        const statement = write.special ? upsertSpecialWrite : insert;
        statement.run(
          key.threadId,
          key.checkpointNs,
          key.checkpointId,
          taskId,
          write.index,
          write.channel,
          write.valueType,
          Buffer.from(write.valueBytes),
          now,
          storedTaskPath
        );
      }
    })();
  }

  override async deleteThread(threadId: string): Promise<void> {
    this.deleteThreadCheckpoints(threadId);
  }

  deleteThreadCheckpoints(threadId: string): CheckpointDeleteResult {
    requireStorageKey(threadId, 'agent_checkpoint_thread_id_missing');
    return this.db.transaction(() => {
      const checkpointWrites = this.db.prepare('DELETE FROM langgraph_checkpoint_writes WHERE thread_id = ?').run(threadId)
        .changes;
      const checkpoints = this.db.prepare('DELETE FROM langgraph_checkpoints WHERE thread_id = ?').run(threadId).changes;
      return { checkpoints, checkpointWrites };
    })();
  }

  deleteExcessCheckpoints(input: {
    protectedThreadIds: readonly string[];
    maxCheckpointsPerThread: number;
  }): CheckpointDeleteResult {
    if (!Number.isSafeInteger(input.maxCheckpointsPerThread) || input.maxCheckpointsPerThread < 1) {
      throw new Error('agent_checkpoint_retention_limit_invalid');
    }
    return this.db.transaction(() => {
      this.db.exec(`
        CREATE TEMP TABLE checkpoint_retention_protected_threads (thread_id TEXT PRIMARY KEY);
        CREATE TEMP TABLE checkpoint_retention_pruned (
          thread_id TEXT NOT NULL,
          checkpoint_ns TEXT NOT NULL,
          checkpoint_id TEXT NOT NULL,
          PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
        ) WITHOUT ROWID;
      `);
      try {
        const insertProtectedThread = this.db.prepare(
          'INSERT OR IGNORE INTO temp.checkpoint_retention_protected_threads (thread_id) VALUES (?)'
        );
        for (const threadId of input.protectedThreadIds) insertProtectedThread.run(threadId);
        // The thread limit includes subgraph checkpoints, but the latest root is
        // the continuation point for the next turn even if a child was saved later.
        const toPrune = this.db.prepare(`
          INSERT INTO temp.checkpoint_retention_pruned
          WITH eligible AS (
            SELECT thread_id, checkpoint_ns, checkpoint_id, created_at,
                   MAX(CASE WHEN checkpoint_ns = '' THEN checkpoint_id END)
                     OVER (PARTITION BY thread_id) AS latest_root
            FROM langgraph_checkpoints
            WHERE thread_id NOT IN (SELECT thread_id FROM temp.checkpoint_retention_protected_threads)
          ), ranked AS (
            SELECT thread_id, checkpoint_ns, checkpoint_id,
                   ROW_NUMBER() OVER (
                     PARTITION BY thread_id
                     ORDER BY CASE WHEN checkpoint_ns = '' AND checkpoint_id = latest_root THEN 0 ELSE 1 END,
                              created_at DESC, checkpoint_id DESC, checkpoint_ns ASC
                   ) AS checkpoint_rank
            FROM eligible
          )
          SELECT thread_id, checkpoint_ns, checkpoint_id FROM ranked WHERE checkpoint_rank > ?
        `).run(input.maxCheckpointsPerThread).changes;
        if (toPrune === 0) return {checkpoints: 0, checkpointWrites: 0};

        // Intentional cuts start a new retained chain; unrelated missing parents
        // are still corruption and remain visible to integrity validation.
        this.db.exec(`
          UPDATE langgraph_checkpoints
          SET parent_checkpoint_id = NULL
          WHERE (thread_id, checkpoint_ns, parent_checkpoint_id) IN
            (SELECT thread_id, checkpoint_ns, checkpoint_id FROM temp.checkpoint_retention_pruned)
        `);
        const checkpointWrites = this.db.prepare(`
          DELETE FROM langgraph_checkpoint_writes
          WHERE (thread_id, checkpoint_ns, checkpoint_id) IN
            (SELECT thread_id, checkpoint_ns, checkpoint_id FROM temp.checkpoint_retention_pruned)
        `).run().changes;
        const checkpoints = this.db.prepare(`
          DELETE FROM langgraph_checkpoints
          WHERE (thread_id, checkpoint_ns, checkpoint_id) IN
            (SELECT thread_id, checkpoint_ns, checkpoint_id FROM temp.checkpoint_retention_pruned)
        `).run().changes;
        return { checkpoints, checkpointWrites };
      } finally {
        this.db.exec('DROP TABLE temp.checkpoint_retention_pruned; DROP TABLE temp.checkpoint_retention_protected_threads;');
      }
    })();
  }

  restoreFrom(source: DatabaseConnection | null): void {
    if (source === null) {
      return;
    }
    const hasCheckpointsTable = hasTable(source, 'langgraph_checkpoints');
    const hasWritesTable = hasTable(source, 'langgraph_checkpoint_writes');
    if (hasCheckpointsTable !== hasWritesTable) {
      throw new Error('agent_checkpoint_restore_incomplete_schema');
    }
    const checkpoints = hasCheckpointsTable
      ? readSourceRows<StoredCheckpointRow>(
          source,
          `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint_type,
             checkpoint_blob, metadata_type, metadata_blob, created_at
           FROM langgraph_checkpoints`
        )
      : [];
    const writes = hasWritesTable
      ? readSourceRows<StoredWriteRow>(
          source,
          // 升级前的备份没有 `task_path` 列；先检查列，再查询旧/新两种表形状。
          `SELECT thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value_type, value_blob, created_at,
             ${hasTableColumn(source, 'langgraph_checkpoint_writes', 'task_path') ? 'task_path' : "'' AS task_path"}
           FROM langgraph_checkpoint_writes`
        )
      : [];
    const insertCheckpoint = this.db.prepare(
      `INSERT INTO langgraph_checkpoints (
        thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint_type,
        checkpoint_blob, metadata_type, metadata_blob, created_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertWrite = this.db.prepare(
      `INSERT INTO langgraph_checkpoint_writes (
        thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value_type, value_blob, created_at, task_path
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    this.db.transaction(() => {
      for (const row of checkpoints) {
        try {
          insertCheckpoint.run(
            row.thread_id,
            row.checkpoint_ns,
            row.checkpoint_id,
            row.parent_checkpoint_id,
            row.checkpoint_type,
            row.checkpoint_blob,
            row.metadata_type,
            row.metadata_blob,
            row.created_at
          );
        } catch (error) {
          if (isDuplicateRowError(error)) {
            continue;
          }
          throw error;
        }
      }
      for (const row of writes) {
        try {
          insertWrite.run(
            row.thread_id,
            row.checkpoint_ns,
            row.checkpoint_id,
            row.task_id,
            row.idx,
            row.channel,
            row.value_type,
            row.value_blob,
            row.created_at,
            row.task_path
          );
        } catch (error) {
          // 重复行跳过；其余错误必须响：以前这里一律 `continue`，一个列对不上就会**静默**恢复出
          // 空的写入集，看起来跟「备份里本来就没内容」一模一样。
          if (isDuplicateRowError(error)) {
            continue;
          }
          throw error;
        }
      }
    })();
  }

  readPendingInterrupts(threadId: string): CheckpointInterrupt[] | null {
    const rows = this.db
      .prepare(
        `SELECT value_type, value_blob
         FROM langgraph_checkpoint_writes
         WHERE thread_id = ?
           AND checkpoint_ns = ''
           AND checkpoint_id = (
             SELECT checkpoint_id
             FROM langgraph_checkpoints
             WHERE thread_id = ? AND checkpoint_ns = ''
             ORDER BY checkpoint_id DESC
             LIMIT 1
           )
           AND channel = '__interrupt__'
         ORDER BY task_path ASC, task_id ASC, idx ASC`
      )
      .all(threadId, threadId) as Array<Pick<WriteRow, 'value_type' | 'value_blob'>>;
    if (rows.length === 0) {
      return null;
    }
    if (rows.some((row) => row.value_type !== 'json')) {
      throw new Error('agent_checkpoint_interrupt_value_type_invalid');
    }
    try {
      const values = rows.flatMap((row) => {
        const value = JSON.parse(row.value_blob.toString('utf8')) as unknown;
        return Array.isArray(value) ? value : [value];
      });
      return values.map((value) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw new Error('agent_checkpoint_interrupt_invalid');
        }
        const record = value as Record<string, unknown>;
        const interruptId = record.id;
        if (typeof interruptId !== 'string' || interruptId.trim().length === 0) {
          throw new Error('agent_checkpoint_interrupt_id_invalid');
        }
        return {
          interruptId,
          payload: record.value
        };
      });
    } catch {
      throw new Error('agent_checkpoint_interrupt_invalid');
    }
  }

  hasCheckpoint(threadId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM langgraph_checkpoints WHERE thread_id = ? AND checkpoint_ns = '' LIMIT 1")
      .get(threadId) as { 1: number } | undefined;
    return row !== undefined;
  }

  validateCheckpointIntegrity(threadId: string): {
    valid: boolean;
    issues: string[];
  } {
    const issues: string[] = [];

    // 1. 检查 checkpoint 链完整性
    const checkpoints = this.db
      .prepare(
        `SELECT checkpoint_ns, checkpoint_id, parent_checkpoint_id
         FROM langgraph_checkpoints
         WHERE thread_id = ?`
      )
      .all(threadId) as Array<{
      checkpoint_ns: string;
      checkpoint_id: string;
      parent_checkpoint_id: string | null;
    }>;

    const idsByNamespace = new Map<string, Set<string>>();
    for (const checkpoint of checkpoints) {
      let ids = idsByNamespace.get(checkpoint.checkpoint_ns);
      if (ids === undefined) {
        ids = new Set();
        idsByNamespace.set(checkpoint.checkpoint_ns, ids);
      }
      ids.add(checkpoint.checkpoint_id);
    }
    for (const cp of checkpoints) {
      if (cp.parent_checkpoint_id !== null && !idsByNamespace.get(cp.checkpoint_ns)?.has(cp.parent_checkpoint_id)) {
        issues.push(
          `Checkpoint ${JSON.stringify([cp.checkpoint_ns, cp.checkpoint_id])} 引用缺失的父节点 ${JSON.stringify([
            cp.checkpoint_ns,
            cp.parent_checkpoint_id
          ])}`
        );
      }
    }

    // 2. 检查孤立的 writes
    const orphanedWrites = this.db
      .prepare(
        `SELECT DISTINCT w.checkpoint_ns, w.checkpoint_id
         FROM langgraph_checkpoint_writes w
         LEFT JOIN langgraph_checkpoints c
           ON w.thread_id = c.thread_id
           AND w.checkpoint_ns = c.checkpoint_ns
           AND w.checkpoint_id = c.checkpoint_id
         WHERE w.thread_id = ? AND c.checkpoint_id IS NULL`
      )
      .all(threadId) as Array<{ checkpoint_ns: string; checkpoint_id: string }>;

    if (orphanedWrites.length > 0) {
      issues.push(
        `发现 ${orphanedWrites.length} 个孤立的 write 批次: ${orphanedWrites
          .map((write) => JSON.stringify([write.checkpoint_ns, write.checkpoint_id]))
          .join(', ')}`
      );
    }

    return { valid: issues.length === 0, issues };
  }

  async latestRootCheckpointRunId(threadId: string): Promise<string | null> {
    const row = this.db.prepare(`SELECT thread_id, checkpoint_ns, checkpoint_id, metadata_type, metadata_blob
      FROM langgraph_checkpoints WHERE thread_id=? AND checkpoint_ns=''
      ORDER BY checkpoint_id DESC LIMIT 1`).get(threadId) as CheckpointMetadataRow | undefined;
    if (row === undefined) return null;
    const metadata = await this.readMetadata(row);
    const owner = (metadata as CheckpointMetadata & {roc_run_id?: unknown}).roc_run_id;
    return typeof owner === 'string' && owner.length > 0 ? owner : null;
  }

  private readLatestCheckpointId(threadId: string, checkpointNs: string): string | null {
    const row = this.db
      .prepare(
        `SELECT checkpoint_id
         FROM langgraph_checkpoints
         WHERE thread_id = ? AND checkpoint_ns = ?
         ORDER BY checkpoint_id DESC
         LIMIT 1`
      )
      .get(threadId, checkpointNs) as { checkpoint_id: string } | undefined;
    return row === undefined ? null : row.checkpoint_id;
  }

  private async *listFiltered(
    key: ReturnType<typeof readCheckpointKeyForList>,
    options: NonNullable<Parameters<BaseCheckpointSaver['list']>[1]>,
    filter: Record<string, unknown>
  ): AsyncGenerator<CheckpointTuple> {
    let cursor: CheckpointListCursor | undefined;
    let remaining = options.limit;
    while (true) {
      const rows = this.listMetadataPage(key, options, cursor);
      for (const row of rows) {
        const metadata = await this.readMetadata(row);
        if (!matchesMetadataFilter(metadata, filter)) {
          continue;
        }
        const checkpointRow = this.readCheckpointRow(row.thread_id, row.checkpoint_ns, row.checkpoint_id);
        if (checkpointRow === undefined) {
          continue;
        }
        yield await this.rowToTuple(checkpointRow, metadata);
        if (remaining !== undefined) {
          remaining -= 1;
          if (remaining <= 0) {
            return;
          }
        }
      }
      if (rows.length < filteredListPageSize) {
        return;
      }
      const lastRow = rows[rows.length - 1];
      if (lastRow === undefined) {
        return;
      }
      cursor = {
        checkpointId: lastRow.checkpoint_id,
        checkpointNs: lastRow.checkpoint_ns,
        threadId: lastRow.thread_id
      };
    }
  }

  private listMetadataPage(
    key: ReturnType<typeof readCheckpointKeyForList>,
    options: Parameters<BaseCheckpointSaver['list']>[1],
    cursor: CheckpointListCursor | undefined
  ): CheckpointMetadataRow[] {
    const { clauses, params } = createListPredicate(key, options);
    if (cursor !== undefined) {
      clauses.push(
        `(checkpoint_id < ?
          OR (checkpoint_id = ? AND thread_id > ?)
          OR (checkpoint_id = ? AND thread_id = ? AND checkpoint_ns > ?))`
      );
      params.push(
        cursor.checkpointId,
        cursor.checkpointId,
        cursor.threadId,
        cursor.checkpointId,
        cursor.threadId,
        cursor.checkpointNs
      );
    }
    const whereClause = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;
    params.push(filteredListPageSize);
    return this.db
      .prepare(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, metadata_type, metadata_blob
         FROM langgraph_checkpoints
         ${whereClause}
         ORDER BY checkpoint_id DESC, thread_id ASC, checkpoint_ns ASC
         LIMIT ?`
      )
      .all(...params) as CheckpointMetadataRow[];
  }

  private listRows(
    key: ReturnType<typeof readCheckpointKeyForList>,
    options: Parameters<BaseCheckpointSaver['list']>[1]
  ): CheckpointRow[] {
    const { clauses, params } = createListPredicate(key, options);
    const whereClause = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;
    const sqlLimit = options?.limit;
    const limitClause = sqlLimit === undefined ? '' : 'LIMIT ?';
    if (sqlLimit !== undefined) {
      params.push(sqlLimit);
    }
    return this.db
      .prepare(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                checkpoint_type, checkpoint_blob, metadata_type, metadata_blob
         FROM langgraph_checkpoints
         ${whereClause}
         ORDER BY checkpoint_id DESC, thread_id ASC, checkpoint_ns ASC
         ${limitClause}`
      )
      .all(...params) as CheckpointRow[];
  }

  private readCheckpointRow(threadId: string, checkpointNs: string, checkpointId: string): CheckpointRow | undefined {
    return this.db
      .prepare(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                checkpoint_type, checkpoint_blob, metadata_type, metadata_blob
         FROM langgraph_checkpoints
         WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`
      )
      .get(threadId, checkpointNs, checkpointId) as CheckpointRow | undefined;
  }

  private async readMetadata(row: CheckpointMetadataRow): Promise<CheckpointMetadata> {
    return await this.serde.loadsTyped(row.metadata_type, row.metadata_blob);
  }

  private async rowToTuple(row: CheckpointRow, metadata: CheckpointMetadata): Promise<CheckpointTuple> {
    const pendingWrites = await this.readPendingWrites(row.thread_id, row.checkpoint_ns, row.checkpoint_id);
    const tuple: CheckpointTuple = {
      config: {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.checkpoint_id
        }
      },
      checkpoint: await this.serde.loadsTyped(row.checkpoint_type, row.checkpoint_blob),
      metadata,
      pendingWrites
    };
    if (row.parent_checkpoint_id !== null) {
      tuple.parentConfig = {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.parent_checkpoint_id
        }
      };
    }
    return tuple;
  }

  private async readPendingWrites(
    threadId: string,
    checkpointNs: string,
    checkpointId: string
  ): Promise<NonNullable<CheckpointTuple['pendingWrites']>> {
    // 顺序是 langgraph 的 writes 排序键 `(task_path, task_id, idx)` —— 与活执行应用写入的顺序
    // 一致，所以重放一次 superstep 不会因为 uuid5 任务 id 与运行无关的排列而变形。
    //
    // SQLite 默认的 BINARY 排序比较 UTF-8 字节，对**合法 UTF-8 文本**而言 UTF-8 字节序就是
    // 码点序（含星平面字符），与上游 `compareWritesSortKeys` 的语义一致（它特意不用 UTF-16
    // 码元序）。唯一的偏差是孤立代理项：绑定时会规范成 U+FFFD，排到 U+FFFD 的位置。
    // `taskPathStr` 由图上的节点名拼成，走不到那个情况。
    const rows = this.db
      .prepare(
        `SELECT task_id, channel, value_type, value_blob
         FROM langgraph_checkpoint_writes
         WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?
         ORDER BY task_path ASC, task_id ASC, idx ASC`
      )
      .all(threadId, checkpointNs, checkpointId) as WriteRow[];
    const pendingWrites: NonNullable<CheckpointTuple['pendingWrites']> = [];
    for (const row of rows) {
      pendingWrites.push([row.task_id, row.channel, await this.serde.loadsTyped(row.value_type, row.value_blob)]);
    }
    return pendingWrites;
  }
}

function createListPredicate(
  key: ReturnType<typeof readCheckpointKeyForList>,
  options: Parameters<BaseCheckpointSaver['list']>[1]
): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (key.threadId !== null) {
    clauses.push('thread_id = ?');
    params.push(key.threadId);
  }
  if (key.checkpointNs !== null) {
    clauses.push('checkpoint_ns = ?');
    params.push(key.checkpointNs);
  }
  if (key.checkpointId !== null) {
    clauses.push('checkpoint_id = ?');
    params.push(key.checkpointId);
  }
  if (options?.before?.configurable !== undefined && typeof options.before.configurable.checkpoint_id === 'string') {
    clauses.push('checkpoint_id < ?');
    params.push(options.before.configurable.checkpoint_id);
  }
  return { clauses, params };
}

function matchesMetadataFilter(metadata: CheckpointMetadata | undefined, filter: Record<string, unknown>): boolean {
  if (metadata === undefined) {
    return false;
  }
  const metadataRecord: Record<string, unknown> = Object.fromEntries(Object.entries(metadata));
  return Object.entries(filter).every(([key, value]) => metadataRecord[key] === value);
}

function readCheckpointKeyForGet(config: RunnableConfig): {
  threadId: string | null;
  checkpointNs: string;
  checkpointId: string | null;
} {
  const configurable = config.configurable;
  if (configurable === undefined) {
    return { threadId: null, checkpointNs: '', checkpointId: null };
  }
  if (configurable.thread_id === undefined) {
    return { threadId: null, checkpointNs: '', checkpointId: null };
  }
  const threadId = requireStorageKey(configurable.thread_id, 'agent_checkpoint_thread_id_missing');
  const checkpointNs = readCheckpointNamespace(configurable.checkpoint_ns);
  const checkpointId =
    typeof configurable.checkpoint_id === 'string' && configurable.checkpoint_id.length > 0
      ? configurable.checkpoint_id
      : null;
  return {
    threadId,
    checkpointNs,
    checkpointId
  };
}

function readCheckpointKeyForList(config: RunnableConfig): {
  threadId: string | null;
  checkpointNs: string | null;
  checkpointId: string | null;
} {
  const configurable = config.configurable;
  if (configurable === undefined) {
    return { threadId: null, checkpointNs: null, checkpointId: null };
  }
  return {
    threadId:
      configurable.thread_id === undefined
        ? null
        : requireStorageKey(configurable.thread_id, 'agent_checkpoint_thread_id_missing'),
    checkpointNs: configurable.checkpoint_ns === undefined ? null : readCheckpointNamespace(configurable.checkpoint_ns),
    checkpointId:
      configurable.checkpoint_id === undefined
        ? null
        : requireStorageKey(configurable.checkpoint_id, 'agent_checkpoint_id_missing')
  };
}

function readCheckpointKeyForPut(config: RunnableConfig, checkpoint: Checkpoint): CheckpointKey {
  if (config.configurable === undefined) {
    throw new Error('agent_checkpoint_config_missing');
  }
  return {
    threadId: requireStorageKey(config.configurable.thread_id, 'agent_checkpoint_thread_id_missing'),
    checkpointNs: readCheckpointNamespace(config.configurable.checkpoint_ns),
    checkpointId: requireStorageKey(checkpoint.id, 'agent_checkpoint_id_missing')
  };
}

function readCheckpointKeyForWrites(config: RunnableConfig): CheckpointKey {
  if (config.configurable === undefined) {
    throw new Error('agent_checkpoint_config_missing');
  }
  return {
    threadId: requireStorageKey(config.configurable.thread_id, 'agent_checkpoint_thread_id_missing'),
    checkpointNs: readCheckpointNamespace(config.configurable.checkpoint_ns),
    checkpointId: requireStorageKey(config.configurable.checkpoint_id, 'agent_checkpoint_id_missing')
  };
}

function readCheckpointNamespace(value: unknown): string {
  if (value === undefined) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new Error('agent_checkpoint_namespace_invalid');
  }
  return value;
}

function requireStorageKey(value: unknown, code: string): string {
  if (typeof value !== 'string') {
    throw new Error(code);
  }
  if (value.length === 0) {
    throw new Error(code);
  }
  if (value === '__proto__') {
    throw new Error('agent_checkpoint_storage_key_reserved');
  }
  if (value === 'constructor') {
    throw new Error('agent_checkpoint_storage_key_reserved');
  }
  if (value === 'prototype') {
    throw new Error('agent_checkpoint_storage_key_reserved');
  }
  return value;
}

function readSourceRows<TRow>(source: DatabaseConnection, sql: string): TRow[] {
  return source.prepare(sql).all() as TRow[];
}

/**
 * better-sqlite3 把约束冲突抛成 `SQLITE_CONSTRAINT_*`。恢复备份时只有「这一行已经存在」该被忽略，
 * 其余错误（列不存在、类型不对、外键、磁盘）必须往上抛。
 */
function isDuplicateRowError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/**
 * Only checkpoint tables absent from an older backup are optional during restore.
 * Table names passed here are internal literals, never user input.
 */
function hasTable(source: DatabaseConnection, table: string): boolean {
  const objects = source
    .prepare(
      `SELECT type, 'main' AS schema_name FROM sqlite_master WHERE name = ?
       UNION ALL
       SELECT type, 'temp' AS schema_name FROM sqlite_temp_master WHERE name = ?`
    )
    .all(table, table) as Array<{ type: string; schema_name: string }>;
  if (objects.length === 0) {
    return false;
  }
  if (objects.length !== 1 || objects[0].type !== 'table' || objects[0].schema_name !== 'main') {
    throw new Error('agent_checkpoint_restore_invalid_schema_object');
  }
  return true;
}

/**
 * 旧写入表没有 `task_path` 时用根任务空路径补齐；表名只能传本文件里的字面量。
 */
function hasTableColumn(source: DatabaseConnection, table: string, column: string): boolean {
  const rows = source.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

async function observeCheckpoint<T>(operation: 'read' | 'save' | 'save_writes', action: () => Promise<T>): Promise<T> {
  if (getLogContext()?.runId === undefined) return await action();
  const startedAt = performance.now();
  let outcome = 'failed';
  try {
    const result = await action();
    outcome = operation === 'read' && result === undefined ? 'missing' : 'completed';
    return result;
  } finally {
    emitLogEvent({
      level: outcome === 'failed' ? 'warn' : 'debug', service: 'agent-checkpoint', eventName: `agent.checkpoint.${operation}`,
      message: 'Agent checkpoint operation finished.', durationMs: performance.now() - startedAt, metadata: { outcome }
    });
  }
}
