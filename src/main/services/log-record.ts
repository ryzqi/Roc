import { AsyncLocalStorage } from 'node:async_hooks';
import type { PinoLogLevel } from '../infrastructure/pino-backend';

export type LogCorrelation = {
  traceId?: string;
  requestId?: string;
  runId?: string;
  threadId?: string;
};

export type LogEventContext = LogCorrelation & {
  eventName?: string;
  service?: string;
  component?: string;
  pluginId?: string;
  source?: 'main' | 'renderer' | 'worker' | 'python';
  error?: { code: string; message: string; stack?: string; category?: string };
  metadata?: Record<string, unknown>;
  durationMs?: number;
  memoryMb?: number;
};

export type LogEvent = LogEventContext & { level: PinoLogLevel; message: string };

export type LogRecordV1 = LogEvent & {
  schemaVersion: 1;
  timestamp: string;
  createdAt: string;
  eventName: string;
  source: NonNullable<LogEventContext['source']>;
};

export type PluginLogger = {
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
  error(message: string, metadata?: Record<string, unknown>): void;
  event?(event: LogEvent): void;
};

const correlation = new AsyncLocalStorage<LogCorrelation>();

export function getLogContext(): LogCorrelation | undefined {
  return correlation.getStore();
}

export function withLogContext<T>(context: LogCorrelation, action: () => T): T {
  return correlation.run({ ...correlation.getStore(), ...context }, action);
}

export function withoutLogContext<T>(action: () => T): T {
  return correlation.exit(action);
}

export function captureLogContext(): <T>(action: () => T) => T {
  const captured = correlation.getStore() ?? {};
  return action => correlation.run(captured, action);
}

const redacted = '[REDACTED]';
const sensitiveKey = /^(?:(?:.*(?:apikey|password|secret|credential)|(?:access|refresh|auth|bearer|session|id|csrf)?token)s?|authorization|proxyauthorization|cookies?|setcookie|(?:request|response)?headers|(?:request|response)body|env|environment|argv|prompt|messages|content|(?:tool|raw)?(?:input|output)|stdout|stderr|privatekey)$/iu;
const secretAssignment = /(["']?\b(?:[\w-]*(?:api[_-]?key|private[_-]?key|password|secret|credential|token)|authorization|(?:set[_-]?)?cookie)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^,;\r\n}\]]+)/giu;

export function redactLogText(value: string): string {
  return value.slice(0, 8192)
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gu, redacted)
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, redacted)
    .replace(/\b(?:sk-|nvapi-|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]+/gu, redacted)
    .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/gu, '$1[REDACTED]@')
    .replace(secretAssignment, '$1[REDACTED]');
}

function sanitize(value: unknown, budget: { entries: number; chars: number }, ancestors: WeakSet<object>, depth = 0): unknown {
  if (--budget.entries < 0 || budget.chars <= 0 || depth > 8) return '[TRUNCATED]';
  if (typeof value === 'string') {
    const clean = redactLogText(value.slice(0, budget.chars));
    budget.chars -= clean.length;
    return clean;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return undefined;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[BINARY]';
  if (ancestors.has(value)) return '[CIRCULAR]';
  ancestors.add(value);
  try {
    if (value instanceof Error) {
      return { message: sanitize(value.message, budget, ancestors, depth + 1),
        stack: sanitize(value.stack, budget, ancestors, depth + 1) };
    }
    if (Array.isArray(value)) {
      const entries: unknown[] = [];
      for (let index = 0; index < Math.min(value.length, 64) && budget.entries > 0; index += 1) {
        const entry = Object.getOwnPropertyDescriptor(value, index);
        entries.push(sanitize(entry?.value, budget, ancestors, depth + 1) ?? null);
      }
      return entries;
    }
    const record: Record<string, unknown> = Object.create(null);
    let count = 0;
    for (const key in value) {
      if (count >= 64 || budget.entries <= 0) break;
      const entry = Object.getOwnPropertyDescriptor(value, key);
      if (entry === undefined || !Object.hasOwn(entry, 'value')) continue;
      count += 1;
      const normalized = key.replace(/[-_]/gu, '');
      const cleanKey = redactLogText(key.slice(0, 160));
      budget.chars -= cleanKey.length;
      record[cleanKey] = sensitiveKey.test(normalized)
        ? redacted : sanitize(entry.value, budget, ancestors, depth + 1);
    }
    return record;
  } finally {
    ancestors.delete(value);
  }
}

export function createLogRecord(event: LogEvent): LogRecordV1 {
  const timestamp = new Date().toISOString();
  const inherited = getLogContext();
  const { metadata, ...rest } = event;
  const fields = sanitize({
    ...rest, traceId: rest.traceId ?? inherited?.traceId, requestId: rest.requestId ?? inherited?.requestId,
    runId: rest.runId ?? inherited?.runId, threadId: rest.threadId ?? inherited?.threadId
  }, { entries: 40, chars: 24_000 }, new WeakSet()) as LogEvent;
  const safeMetadata = metadata === undefined ? undefined :
    sanitize(metadata, { entries: 256, chars: 20_000 }, new WeakSet()) as Record<string, unknown>;
  return {
    ...fields,
    metadata: safeMetadata,
    schemaVersion: 1,
    timestamp,
    createdAt: timestamp,
    eventName: typeof fields.eventName === 'string' && /^[a-z][a-z0-9_.-]{0,127}$/u.test(fields.eventName)
      ? fields.eventName : fields.pluginId === undefined ? 'app.log' : 'plugin.log',
    source: fields.source ?? 'main'
  };
}
