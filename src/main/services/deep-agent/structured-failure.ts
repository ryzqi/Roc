import type { RocFailure } from '../failure';
import { toRunFailure } from './error-mapping';

export type { FailureCategory } from '../failure';
export type RetryCondition = 'http_408' | 'http_425' | 'http_429' | 'http_5xx' | 'network' | 'timeout' | 'stream_interrupted';
export type RetryStrategy = {
  maxAttempts: number;
  baseDelayMs: number;
  conditions: ReadonlySet<RetryCondition>;
  useCheckpointResume: boolean;
};
export type StructuredFailure = RocFailure & {
  retryCondition?: RetryCondition;
  retryStrategy?: RetryStrategy;
  telemetryTags: Record<string, string>;
  timestamp: number;
};

export function classifyFailure(error: unknown, strategy?: RetryStrategy): StructuredFailure {
  const failure = toRunFailure(error);
  const retryCondition = readRetryCondition(failure);
  const canRetry = failure.retryable && (failure.recoveryAction === 'retry' || failure.recoveryAction === 'checkpoint_resume');
  const http = failure.httpStatus;
  const stream = retryCondition === 'stream_interrupted';
  // Only transient provider failures have a run recovery strategy; interrupted streams resume checkpoints.
  const retryStrategy: RetryStrategy | undefined = !canRetry || retryCondition === undefined ? undefined : strategy ?? {
    maxAttempts: http === 429 || stream ? 3 : 5,
    baseDelayMs: http === 429 ? 2000 : stream ? 1000 : 500,
    conditions: new Set([retryCondition]),
    useCheckpointResume: stream
  };
  const subsystem = failure.category === 'checkpoint' ? 'checkpoint' :
    failure.code.startsWith('context_') ? 'context' :
    failure.code === 'tool_input_schema_invalid' ? 'validation' :
    failure.code.startsWith('web_') ? 'web' :
    stream ? 'stream' : http !== undefined ? 'http' : failure.category;
  return {
    ...failure,
    ...(retryCondition === undefined ? {} : { retryCondition }),
    ...(retryStrategy === undefined ? {} : { retryStrategy }),
    telemetryTags: { layer: failure.code.startsWith('web_') || failure.code.startsWith('tool_') ? 'tool' : failure.category,
      subsystem,
      ...(http === undefined ? {} : { status: String(http) }),
      ...(stream ? { recovery_mode: 'checkpoint' } : {}) },
    timestamp: Date.now()
  };
}

export function readRetryCondition(failure: RocFailure): RetryCondition | undefined {
  if (failure.code === 'provider_http_error') {
    const status = failure.httpStatus;
    return status === 408 ? 'http_408' : status === 425 ? 'http_425' : status === 429 ? 'http_429' :
      status !== undefined && status >= 500 && status <= 599 ? 'http_5xx' : undefined;
  }
  if (failure.code === 'provider_stream_terminated' || failure.code === 'provider_stream_idle') return 'stream_interrupted';
  if (failure.code === 'provider_request_timeout') return 'timeout';
  if (failure.code === 'provider_network_error') return 'network';
  return undefined;
}
