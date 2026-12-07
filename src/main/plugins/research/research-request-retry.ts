import {classifyProviderRequestFailure, executeWithProviderRequestRetry, isRetryableProviderHttpStatus} from '../../services/provider-request-retry';

/** Keep transport status and Retry-After available until the request budget is exhausted. */
export class ResearchHttpError extends Error {
  constructor(readonly status: number, readonly headers: Headers, message: string) { super(message); }
}

export function isRetryableResearchRequestFailure(error: unknown): boolean {
  if (error instanceof SyntaxError) return false;
  const failure = classifyProviderRequestFailure(error);
  return failure.kind === 'http' ? isRetryableProviderHttpStatus(failure.status) :
    failure.kind === 'network' || failure.kind === 'timeout';
}

/** Only transport and response-body reads belong here; parsing and writes stay with the caller. */
export async function retryResearchRequest<T>(operation: (signal: AbortSignal) => Promise<T>, options: {
  signal: AbortSignal; timeoutMs: number; shouldRetry?: (error: unknown) => boolean;
}): Promise<T> {
  return executeWithProviderRequestRetry(async () => {
    options.signal.throwIfAborted();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new DOMException('Research request timed out.', 'TimeoutError')), options.timeoutMs);
    const signal = AbortSignal.any([options.signal, timeout.signal]);
    try {
      return await new Promise<T>((resolve, reject) => {
        const aborted = () => reject(signal.reason);
        signal.addEventListener('abort', aborted, {once: true});
        const cleanup = () => signal.removeEventListener('abort', aborted);
        Promise.resolve().then(() => { signal.throwIfAborted(); return operation(signal); }).then(value => {
          cleanup();
          if (signal.aborted) reject(signal.reason); else resolve(value);
        }, error => { cleanup(); reject(error); });
      });
    } finally { clearTimeout(timer); }
  }, {signal: options.signal, shouldRetry: options.shouldRetry ?? isRetryableResearchRequestFailure});
}

/** Bound memory and cancel a stalled body as soon as an attempt or its caller ends. */
export async function readResearchResponseBytes(response: Response, signal: AbortSignal, options: {
  maxBytes: number; missingBody: string; tooLarge: string;
}): Promise<Buffer> {
  if (signal.aborted) {
    void response.body?.cancel().catch(() => undefined);
    signal.throwIfAborted();
  }
  if (response.body === null) throw new Error(options.missingBody);
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, {once: true});
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > options.maxBytes) throw new Error(options.tooLarge);
      chunks.push(next.value);
    }
    return Buffer.concat(chunks);
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
