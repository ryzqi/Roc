import {isRetryableProviderHttpStatus} from '../../provider-request-retry';

/** Target/content failures never invalidate a provider credential or trip its circuit. */
export class ReadTargetError extends Error {
  readonly terminal: boolean;
  readonly httpStatus: number | null;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;
  readonly headers?: Readonly<{'retry-after': string}>;
  constructor(readonly code: string, options: {
    terminal?: boolean; httpStatus?: number; retryable?: boolean; retryAfterMs?: number | null;
  } = {}) {
    super('网页目标无法读取。');
    this.name = 'ReadTargetError';
    this.terminal = options.terminal ?? false;
    this.httpStatus = options.httpStatus ?? null;
    this.retryAfterMs = options.retryAfterMs != null && Number.isFinite(options.retryAfterMs) && options.retryAfterMs >= 0
      ? options.retryAfterMs : null;
    // Expose only the normalized delay, never arbitrary upstream response headers.
    if (this.retryAfterMs !== null) this.headers = {'retry-after': String(this.retryAfterMs / 1000)};
    this.retryable = !this.terminal && (options.retryable ?? (this.httpStatus !== null
      ? isRetryableProviderHttpStatus(this.httpStatus) : code === 'target_timeout' || code === 'target_unavailable'));
  }
}
