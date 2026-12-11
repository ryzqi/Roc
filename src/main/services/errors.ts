import { redactErrorText } from './error-redaction.ts';
import type { DefaultModelState, IpcResult, RocError, RocErrorCategory } from '../../shared/types';
import { getLogContext, type LogEvent, type LogEventContext } from './log-record.ts';
import type { LogService } from './log-service';

type ErrorLogService = Pick<LogService, 'append' | 'warn' | 'error'>;

let logServiceInstance: ErrorLogService | null = null;

export class RocDomainError extends Error {
  readonly code: string;
  readonly category: RocErrorCategory;
  readonly retryable: boolean;
  readonly userAction?: string;

  constructor(input: {
    code: string;
    message: string;
    category: RocErrorCategory;
    retryable: boolean;
    userAction?: string;
    cause?: unknown;
  }) {
    super(input.message, { cause: input.cause });
    this.name = 'RocDomainError';
    this.code = input.code;
    this.category = input.category;
    this.retryable = input.retryable;
    this.userAction = input.userAction;
  }
}

export function createDefaultModelError(state: DefaultModelState): RocDomainError {
  return new RocDomainError({
    code: state.status === 'missing' ? 'default_model_missing' : 'default_model_invalid',
    message: state.reason,
    category: 'validation',
    retryable: false,
    userAction: '请在设置页选择一个已启用 provider 下的已启用模型。'
  });
}

export type ErrorContext = {
  service?: string;
  component?: string;
  traceId?: string;
  runId?: string;
  threadId?: string;
  metadata?: Record<string, unknown>;
};

export function setLogService(logService: ErrorLogService | null): void {
  logServiceInstance = logService;
}

/**
 * 记一条 warn 级日志，走 `wrapIpc` / `toRocError` 用的同一个 LogService 单例。
 *
 * 用于「已经降级、但必须留下痕迹」的路径：吞掉异常是对的，无声吞掉不是。
 */
export function logWarn(message: string, context: ErrorContext = {}): void {
  logServiceInstance?.warn(message, { ...buildLogContext(context), eventName: 'app.operation.warning' });
}

export function logError(message: string, error: unknown, context: LogEventContext): void {
  logServiceInstance?.error(message,
    error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown error type.'), context);
}

export function emitLogEvent(event: LogEvent): void {
  logServiceInstance?.append(event);
}

export function toLogError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}

export function toRocError(error: unknown, context: ErrorContext = {}): RocError {
  if (error instanceof RocDomainError) {
    logServiceInstance?.warn('Domain error occurred.', {
      ...buildLogContext(context),
      eventName: 'app.operation.domain_error',
      error: {
        code: error.code,
        message: redactErrorText(error.message),
        category: error.category
      }
    });
    return {
      code: error.code,
      message: redactErrorText(error.message),
      category: error.category,
      retryable: error.retryable,
      userAction: error.userAction === undefined ? undefined : redactErrorText(error.userAction)
    };
  }

  if (error instanceof Error) {
    logServiceInstance?.error('Internal error.', error, { ...buildLogContext(context), eventName: 'app.operation.internal_error' });
    return {
      code: 'internal_error',
      message: 'Roc 内部错误，已记录到本地日志。',
      category: 'internal',
      retryable: false,
      userAction: '请查看 Roc 日志后重试。'
    };
  }

  logServiceInstance?.error('Unknown error type.', toLogError(error), {
    ...buildLogContext(context),
    eventName: 'app.operation.unknown_error',
    metadata: {
      ...context.metadata,
      error: String(error)
    }
  });
  return {
    code: 'unknown_error',
    message: 'Roc 遇到未知错误。',
    category: 'internal',
    retryable: false,
    userAction: '请查看 Roc 日志后重试。'
  };
}

export async function wrapIpc<T>(operation: () => Promise<T> | T): Promise<IpcResult<T>> {
  try {
    return { ok: true, data: await operation() };
  } catch (error) {
    return { ok: false, error: toRocError(error) };
  }
}

function buildLogContext(context: ErrorContext): LogEventContext {
  const logContext: LogEventContext = {
    service: context.service ?? (getLogContext()?.requestId === undefined ? 'unknown' : 'ipc')
  };
  if (context.component !== undefined) {
    logContext.component = context.component;
  }
  if (context.traceId !== undefined) {
    logContext.traceId = context.traceId;
  }
  if (context.runId !== undefined) {
    logContext.runId = context.runId;
  }
  if (context.threadId !== undefined) {
    logContext.threadId = context.threadId;
  }
  if (context.metadata !== undefined) {
    logContext.metadata = context.metadata;
  }
  return logContext;
}
