import { closeSync, createReadStream, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readSync, writeSync } from 'node:fs';
import { readdir, rename, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { join } from 'node:path';
import type { RocPaths } from './paths';
import { PinoJsonlBackend } from '../infrastructure/pino-backend';
import { createLogRecord, type LogEvent, type LogEventContext, type LogRecordV1, type PluginLogger } from './log-record';

export type { LogEvent, LogEventContext } from './log-record';

export type LogRotationConfig = {
  maxFileSizeMb: number;
  maxFiles: number;
  compress: boolean;
};

type QueuedLog = { record: LogRecordV1; bytes: number };

const maxQueueSize = 1000;
const maxQueueBytes = 4 * 1024 * 1024;
const maxRecordBytes = 64 * 1024;
const batchSize = 100;
const archivePattern = /^app\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d+))?\.jsonl(?:\.gz)?$/u;
const priority = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 } as const;

export class LogService {
  private readonly appLogPath: string;
  private readonly rotation: LogRotationConfig;
  private backend: PinoJsonlBackend | null = null;
  private readonly queue: QueuedLog[] = [];
  private queueBytes = 0;
  private drain: Promise<void> | null = null;
  private scheduled: ReturnType<typeof setTimeout> | null = null;
  private closing: Promise<void> | null = null;
  private rotateRequested = false;
  private currentSizeBytes = 0;
  private writeFailed = false;
  private readonly counters = { written: 0, dropped: 0, writeFailures: 0, rotations: 0 };

  constructor(private readonly paths: Pick<RocPaths, 'logsDir'>, rotation: Partial<LogRotationConfig> = {}) {
    this.appLogPath = join(paths.logsDir, 'app.jsonl');
    this.rotation = { maxFileSizeMb: 50, maxFiles: 10, compress: false, ...rotation };
    if (!Number.isFinite(this.rotation.maxFileSizeMb) || this.rotation.maxFileSizeMb <= 0 ||
        !Number.isSafeInteger(this.rotation.maxFiles) || this.rotation.maxFiles < 0) {
      throw new Error('invalid_log_rotation_config');
    }
  }

  initialize(): void {
    if (this.backend !== null || this.closing !== null) return;
    try {
      this.writeFailed = false;
      mkdirSync(this.paths.logsDir, { recursive: true, mode: 0o700 });
      const file = openSync(this.appLogPath, 'a+', 0o600);
      try {
        this.currentSizeBytes = fstatSync(file).size;
        if (this.currentSizeBytes > 0) {
          const lastByte = Buffer.alloc(1);
          if (readSync(file, lastByte, 0, 1, this.currentSizeBytes - 1) === 1 && lastByte[0] !== 10) {
            // Keep the first record after an interrupted write independently readable.
            this.currentSizeBytes += writeSync(file, '\n');
          }
        }
      } finally {
        closeSync(file);
      }
      this.backend = new PinoJsonlBackend(this.appLogPath, {
        onWrite: line => {
          this.currentSizeBytes += Buffer.byteLength(line);
        },
        onDrop: () => this.recordDrop(),
        onError: () => this.recordFailure()
      });
      this.scheduleFlush();
    } catch {
      this.recordFailure();
    }
  }

  getHealth() {
    return {
      status: this.closing !== null ? 'closed' : this.backend === null || this.writeFailed
        ? 'unavailable' : this.counters.dropped + this.counters.writeFailures > 0 ? 'degraded' : 'healthy',
      queued: this.queue.length,
      queuedBytes: this.queueBytes,
      ...this.counters
    };
  }

  createPluginLogger(pluginId: string): PluginLogger {
    const event = (entry: LogEvent) => this.append({ service: pluginId, ...entry, pluginId });
    return {
      info: (message, metadata) => event({ level: 'info', message, metadata }),
      warn: (message, metadata) => event({ level: 'warn', message, metadata }),
      error: (message, metadata) => event({ level: 'error', message, metadata }),
      event
    };
  }

  append(event: LogEvent): void {
    if (this.closing !== null || this.writeFailed) {
      this.recordDrop();
      return;
    }
    try {
      let record = createLogRecord(event);
      let bytes = Buffer.byteLength(JSON.stringify(record));
      if (bytes > maxRecordBytes) {
        record = { ...record, metadata: { truncated: true } };
        bytes = Buffer.byteLength(JSON.stringify(record));
      }
      if (bytes > maxRecordBytes) {
        this.recordDrop();
        return;
      }
      const incoming = { record, bytes };
      while (this.queue.length >= maxQueueSize || this.queueBytes + bytes > maxQueueBytes) {
        const index = this.oldestLeastSevere();
        if (priority[this.queue[index].record.level] > priority[incoming.record.level]) {
          this.recordDrop();
          return;
        }
        this.removeQueued(index);
        this.recordDrop();
      }
      this.queue.push(incoming);
      this.queueBytes += bytes;
      this.scheduleFlush();
    } catch {
      this.recordDrop();
    }
  }

  debug(message: string, context: LogEventContext = {}): void {
    this.append({ ...context, level: 'debug', message });
  }

  info(message: string, context: LogEventContext = {}): void {
    this.append({ ...context, level: 'info', message });
  }

  warn(message: string, context: LogEventContext = {}): void {
    this.append({ ...context, level: 'warn', message });
  }

  error(message: string, error: Error, context: LogEventContext = {}): void {
    this.append({ level: 'error', message, error: { code: 'error', message: error.message, stack: error.stack }, ...context });
  }

  fatal(message: string, error: Error, context: LogEventContext = {}): void {
    this.append({ level: 'fatal', message, error: { code: 'fatal', message: error.message, stack: error.stack }, ...context });
  }

  flush(): Promise<void> {
    if (this.backend === null) return Promise.resolve();
    this.drain ??= this.flushQueued(this.backend).finally(() => {
      this.drain = null;
      if (this.queue.length > 0 || this.rotateRequested) this.scheduleFlush();
    });
    return this.drain;
  }

  async checkAndRotate(): Promise<void> {
    if (this.backend === null || this.closing !== null) return;
    this.rotateRequested = true;
    await this.flush();
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      if (this.scheduled !== null) clearTimeout(this.scheduled);
      this.scheduled = null;
      while (this.drain !== null || (this.backend !== null && this.queue.length > 0)) await this.flush();
      if (this.queue.length > 0) {
        this.recordDrop(this.queue.length);
        this.queue.length = 0;
        this.queueBytes = 0;
      }
      await this.backend?.close();
      this.backend = null;
    });
    return this.closing;
  }

  private scheduleFlush(): void {
    if (this.scheduled !== null || this.backend === null || this.closing !== null) return;
    this.scheduled = setTimeout(() => {
      this.scheduled = null;
      void this.flush();
    }, 25);
  }

  private oldestLeastSevere(): number {
    let lowest = 0;
    for (let index = 1; index < this.queue.length && priority[this.queue[lowest].record.level] > 0; index += 1) {
      if (priority[this.queue[index].record.level] < priority[this.queue[lowest].record.level]) lowest = index;
    }
    return lowest;
  }

  private removeQueued(index: number): QueuedLog {
    const [queued] = this.queue.splice(index, 1);
    this.queueBytes -= queued.bytes;
    return queued;
  }

  private async flushQueued(backend: PinoJsonlBackend): Promise<void> {
    let batch = 0;
    const flushBatch = async () => {
      await backend.flush();
      if (this.writeFailed) throw new Error('log_destination_unavailable');
      this.counters.written += batch;
      batch = 0;
    };
    try {
      do {
        this.rotateRequested = false;
        while (this.queue.length > 0) {
          const { record: { level, message, ...fields } } = this.removeQueued(0);
          const before = this.counters.dropped;
          backend.write(level, fields, message);
          if (this.counters.dropped === before) batch += 1;
          if (this.currentSizeBytes >= this.rotation.maxFileSizeMb * 1024 * 1024) {
            await flushBatch();
            await this.rotate(backend);
          } else if (batch >= batchSize) {
            await flushBatch();
          }
        }
        await flushBatch();
        if (this.currentSizeBytes >= this.rotation.maxFileSizeMb * 1024 * 1024) await this.rotate(backend);
      } while (this.queue.length > 0 || this.rotateRequested);
    } catch {
      if (!this.writeFailed) this.recordFailure();
      this.recordDrop(this.queue.length + batch);
      this.queue.length = 0;
      this.queueBytes = 0;
      this.rotateRequested = false;
    }
  }

  private async rotate(backend: PinoJsonlBackend): Promise<void> {
    const timestamp = new Date().toISOString().replace(/[:.]/gu, '-');
    let index = 0;
    let archive: string;
    do {
      const suffix = index === 0 ? timestamp : `${timestamp}-${index}`;
      archive = join(this.paths.logsDir, `app.${suffix}.jsonl`);
      index += 1;
    } while (existsSync(archive) || existsSync(`${archive}.gz`));

    await rename(this.appLogPath, archive);
    await backend.reopen();
    this.currentSizeBytes = 0;
    this.counters.rotations += 1;

    try {
      if (this.rotation.compress) {
        const temporary = `${archive}.gz.tmp`;
        try {
          await pipeline(createReadStream(archive), createGzip(), createWriteStream(temporary, { mode: 0o600 }));
          await rename(temporary, `${archive}.gz`);
          await unlink(archive);
        } finally {
          await unlink(temporary).catch(() => undefined);
        }
      }
      const files = await readdir(this.paths.logsDir);
      const archives = files.flatMap(name => {
        const match = archivePattern.exec(name);
        return match === null ? [] : [{ name, timestamp: match[1], sequence: Number(match[2] ?? 0) }];
      }).sort((left, right) => right.timestamp.localeCompare(left.timestamp) || right.sequence - left.sequence);
      for (const { name } of archives.slice(this.rotation.maxFiles)) await unlink(join(this.paths.logsDir, name));
    } catch {
      this.counters.writeFailures += 1;
    }
  }

  private recordDrop(count = 1): void {
    if (count === 0) return;
    if (this.counters.dropped === 0) console.warn('[LogService] Log records dropped. See logging health.');
    this.counters.dropped += count;
  }

  private recordFailure(): void {
    if (!this.writeFailed) console.error('[LogService] Log destination unavailable.');
    this.writeFailed = true;
    this.counters.writeFailures += 1;
  }
}
