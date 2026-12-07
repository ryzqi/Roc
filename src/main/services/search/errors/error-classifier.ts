import type { SearchProviderId } from '../../../../shared/search';
import { classifyProviderRequestFailure } from '../../provider-request-retry';
import { SearchProviderError, type ProviderErrorKind } from './provider-errors';

/** Never shorten the provider's Retry-After, including values longer than local backoff. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (value === undefined || value === null || value.trim() === '') return null;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const milliseconds = Number(text) * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  if (/^[+-]?\d/.test(text)) return null;
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : null;
}

export function classifyProviderHttpError(input: {
  providerId: SearchProviderId;
  status: number;
  retryAfter?: string | null;
  /** Set only when the adapter has explicit upstream evidence of a key-scoped rate limit. */
  rateLimitScope?: 'key' | 'account';
  quotaExhausted?: boolean;
  upstreamCode?: string | null;
  now?: number;
}): SearchProviderError {
  let kind: ProviderErrorKind;
  if (input.status === 402 || (input.providerId === 'tavily' && input.status === 432) || input.quotaExhausted) {
    kind = 'account_quota_exhausted';
  } else if (input.status === 401) {
    kind = 'invalid_key';
  } else if (input.status === 403) {
    kind = 'provider_forbidden';
  } else if (input.status === 429) {
    kind = input.rateLimitScope === 'key' ? 'key_rate_limited' : 'account_rate_limited';
  } else if (input.status === 408 || input.status === 504) {
    kind = 'network_timeout';
  } else if (input.status === 425) {
    kind = 'provider_unavailable';
  } else if (input.status >= 400 && input.status < 500) {
    kind = 'invalid_request';
  } else {
    kind = 'provider_unavailable';
  }
  return new SearchProviderError(kind, {httpStatus: input.status,
    retryAfterMs: parseRetryAfter(input.retryAfter, input.now), upstreamCode: input.upstreamCode});
}

export function classifyProviderTransportError(error: unknown): SearchProviderError {
  if (error instanceof SearchProviderError) return error;
  const failure = classifyProviderRequestFailure(error);
  // Node/Undici can provide a code without a descriptive message, including on a cause.
  const code = transportCode(error);
  const timeout = failure.kind === 'timeout' || (failure.kind !== 'abort' &&
    (error instanceof Error && error.name === 'TimeoutError' || /^(?:ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)$/u.test(code)));
  const network = failure.kind === 'network' || (failure.kind !== 'abort' &&
    /^(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_SOCKET)$/u.test(code));
  return new SearchProviderError(timeout ? 'network_timeout' : 'provider_unavailable', {
    retryable: timeout || network
  });
}

function transportCode(error: unknown): string {
  if (!(error instanceof Error)) return '';
  const code: unknown = Reflect.get(error, 'code');
  if (typeof code === 'string') return code;
  const cause: unknown = error.cause;
  return cause !== null && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
}
