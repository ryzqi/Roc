import type { SearchProviderId } from '../../../../shared/search';
import { classifyProviderHttpError, classifyProviderTransportError } from '../errors/error-classifier';
import { SearchProviderError } from '../errors/provider-errors';

const SEARCH_ENDPOINTS: Partial<Record<SearchProviderId, string>> = {
  tavily: 'https://api.tavily.com/search',
  firecrawl: 'https://api.firecrawl.dev/v2/search',
  exa: 'https://api.exa.ai/search'
};
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;

type HttpFailure = {status: number; headers: Headers; body: unknown};
type ProviderJsonRequest = {
  providerId: SearchProviderId;
  url: string;
  body: Record<string, unknown>;
  timeoutMs?: number;
  headers?: HeadersInit;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  classifyError?: (input: HttpFailure) => SearchProviderError;
};

/** Also bounds streams or test transports that do not themselves observe AbortSignal. */
function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function cancelBody(body: ReadableStream<Uint8Array> | null): void {
  if (body !== null) void body.cancel().catch(() => undefined);
}

async function readResponse(response: Response, signal: AbortSignal): Promise<string | null> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && Number(declaredLength) > MAX_RESPONSE_BYTES) {
    cancelBody(response.body);
    throw new SearchProviderError('provider_unavailable');
  }
  // Never use an unbounded response.text() fallback when a transport omits the stream.
  if (response.body === null) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let size = 0;
  let text = '';
  let complete = false;
  try {
    while (true) {
      const chunk = await withAbort(reader.read(), signal);
      if (chunk.done) {
        complete = true;
        return text + decoder.decode();
      }
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new SearchProviderError('provider_unavailable');
      text += decoder.decode(chunk.value, {stream: true});
    }
  } finally {
    // Cancellation must not hold the caller open if a broken upstream stream never settles.
    if (!complete) void reader.cancel().catch(() => undefined);
    try { reader.releaseLock(); } catch { /* A pending read is already being cancelled. */ }
  }
}

/** Fixed provider origins, one attempt only. ProviderExecutor owns retries and per-attempt accounting. */
export async function postProviderJson(input: ProviderJsonRequest): Promise<unknown> {
  input.signal.throwIfAborted();
  const validEndpoint = SEARCH_ENDPOINTS[input.providerId] === input.url ||
    (input.providerId === 'firecrawl' && input.url === 'https://api.firecrawl.dev/v2/scrape') ||
    (input.providerId === 'jina' && input.url === 'https://r.jina.ai/');
  if (!validEndpoint) throw new SearchProviderError('invalid_request');
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) throw new SearchProviderError('invalid_request');

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new DOMException('Request timed out', 'TimeoutError')), timeoutMs);
  const signal = AbortSignal.any([input.signal, timeout.signal]);
  try {
    const headers = new Headers(input.headers);
    headers.set('Content-Type', 'application/json');
    headers.set('Accept', 'application/json');
    signal.throwIfAborted();
    const pendingResponse = (input.fetchImpl ?? fetch)(input.url, {
      method: 'POST', headers, body: JSON.stringify(input.body), signal,
      redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'
    }).then(response => {
      if (signal.aborted) {
        cancelBody(response.body);
        signal.throwIfAborted();
      }
      return response;
    });
    const response = await withAbort(pendingResponse, signal);
    let text: string | null;
    try {
      text = await readResponse(response, signal);
    } catch (error) {
      if (response.ok || signal.aborted) throw error;
      // A broken error body must not hide a known authentication/quota HTTP status.
      text = null;
    }
    let body: unknown = null;
    if (text !== null) {
      try { body = JSON.parse(text); } catch {
        if (response.ok) throw new SearchProviderError('provider_unavailable');
      }
    }
    if (!response.ok) {
      throw input.classifyError?.({status: response.status, headers: response.headers, body}) ??
        classifyProviderHttpError({providerId: input.providerId, status: response.status,
          retryAfter: response.headers.get('retry-after')});
    }
    if (text === null) throw new SearchProviderError('provider_unavailable');
    return body;
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason;
    if (timeout.signal.aborted) throw new SearchProviderError('network_timeout');
    throw classifyProviderTransportError(error);
  } finally {
    clearTimeout(timer);
  }
}
