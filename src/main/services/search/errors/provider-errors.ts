import { isRetryableProviderHttpStatus } from '../../provider-request-retry';

export const providerErrorKinds = [
  'invalid_key', 'key_rate_limited', 'account_rate_limited', 'account_quota_exhausted',
  'provider_forbidden', 'provider_unavailable', 'network_timeout', 'invalid_request'
] as const;
export type ProviderErrorKind = typeof providerErrorKinds[number];

const messages: Record<ProviderErrorKind, string> = {
  invalid_key: '搜索服务凭据无效。',
  key_rate_limited: '此搜索凭据暂时受到限流。',
  account_rate_limited: '搜索服务账户暂时受到限流。',
  account_quota_exhausted: '搜索服务账户额度已耗尽。',
  provider_forbidden: '搜索服务拒绝了此请求。',
  provider_unavailable: '搜索服务暂时不可用。',
  network_timeout: '搜索服务请求超时，已保留本次预算预留。',
  invalid_request: '搜索服务不支持此请求。'
};

/** Upstream bodies and transport error messages must never enter credential diagnostics. */
export class SearchProviderError extends Error {
  readonly httpStatus: number | null;
  readonly retryAfterMs: number | null;
  readonly upstreamCode: string | null;
  readonly retryable: boolean;

  constructor(readonly kind: ProviderErrorKind, options: {
    httpStatus?: number; retryAfterMs?: number | null; upstreamCode?: string | null; retryable?: boolean;
  } = {}) {
    super(messages[kind]);
    this.name = 'SearchProviderError';
    this.httpStatus = options.httpStatus ?? null;
    this.retryAfterMs = options.retryAfterMs !== undefined && options.retryAfterMs !== null &&
      Number.isFinite(options.retryAfterMs) && options.retryAfterMs >= 0 ? options.retryAfterMs : null;
    // Numeric provider error codes carry useful diagnostics without echoing arbitrary response text.
    this.upstreamCode = options.upstreamCode !== undefined && options.upstreamCode !== null &&
      /^\d{3,8}$/.test(options.upstreamCode) ? options.upstreamCode : null;
    // Malformed responses and unknown exceptions are not evidence of a transient transport failure.
    this.retryable = options.retryable ?? (kind === 'key_rate_limited' || kind === 'account_rate_limited' ||
      kind === 'network_timeout' || (kind === 'provider_unavailable' && this.httpStatus !== null &&
        isRetryableProviderHttpStatus(this.httpStatus)));
  }
}

export function isSearchCancellation(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');
}
