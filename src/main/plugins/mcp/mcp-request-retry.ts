import { ProtocolError, SdkError, SdkErrorCode, SseError } from '@modelcontextprotocol/client';

import {
  classifyProviderRequestFailure,
  executeWithProviderRequestRetry,
  isRetryableProviderHttpStatus
} from '../../services/provider-request-retry';
import { isMcpTransportLimitError } from './mcp-bounded-fetch';

/** Only connection/discovery and protocol reads belong here; never tools/call. */
export function executeWithMcpReadRetry<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return executeWithProviderRequestRetry(operation, { signal, shouldRetry: isRetryableMcpReadFailure });
}

export function isRetryableMcpReadFailure(error: unknown): boolean {
  if (isMcpTransportLimitError(error) || error instanceof ProtocolError || error instanceof SyntaxError) return false;
  const classification = classifyProviderRequestFailure(error);
  if (classification.kind === 'abort') return false;
  if (classification.kind === 'http') return isRetryableProviderHttpStatus(classification.status);
  if (error instanceof SseError) {
    return typeof error.code === 'number' ? isRetryableProviderHttpStatus(error.code) : true;
  }
  if (error instanceof SdkError) {
    if (error.code === SdkErrorCode.RequestTimeout || error.code === SdkErrorCode.ConnectionClosed ||
        error.code === SdkErrorCode.NotConnected) return true;
    // Invalid protocol/schema/capability errors are terminal even if remote prose
    // mentions a network failure. Negotiation/send wrappers retain the real cause.
    return (error.code === SdkErrorCode.EraNegotiationFailed || error.code === SdkErrorCode.SendFailed) &&
      error.cause !== undefined && isRetryableMcpReadFailure(error.cause);
  }
  if (error instanceof AggregateError) {
    return error.message === 'mcp_http_sse_fallback_failed' && isRetryableMcpReadFailure(error.cause);
  }
  return classification.kind === 'network' || classification.kind === 'timeout' ||
    (error instanceof TypeError && error.message === 'terminated') ||
    (error instanceof Error && error.cause !== undefined && error.cause !== error && isRetryableMcpReadFailure(error.cause));
}

/** The SDK drops response headers; retain only the retry hint, never credentials. */
export class McpHttpReadError extends Error {
  readonly headers: { 'retry-after': string } | undefined;

  constructor(readonly status: number, retryAfter: string | null) {
    super(`mcp_http_request_failed: HTTP ${status}`);
    this.headers = retryAfter === null ? undefined : { 'retry-after': retryAfter };
  }
}
