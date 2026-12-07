// Build/acquisition scripts run directly in Node: keep retries independent of app runtime/bundling.
// Wrap only an idempotent network read, including its complete body, never installation or writes.
export class HttpReadError extends Error {
  constructor(status, headers, message = `script_download_http_${status}`) {
    super(message);
    this.status = status;
    // Retain only the server's retry hint, never credentials or signed URLs.
    this.retryAfter = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  }
}

function retryAfterMs(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  const text = String(value).trim();
  if (/^\d+(?:\.\d+)?$/u.test(text)) {
    const ms = Number(text) * 1000;
    return Number.isFinite(ms) ? ms : 0;
  }
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function retryable(error, visited = new Set()) {
  if (!(error instanceof Error) || visited.has(error)) return false;
  visited.add(error);
  if (error.name === 'AbortError' || error instanceof SyntaxError) return false;
  if (typeof error.status === 'number') {
    return [408, 425, 429].includes(error.status) || (error.status >= 500 && error.status <= 599);
  }
  if (error.name === 'TimeoutError') return true;
  if (typeof error.code === 'string') {
    if (/^(?:ECONN\w*|ENET\w*|EHOST\w*|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))$/u.test(error.code)) return true;
    return retryable(error.cause, visited);
  }
  if (error instanceof TypeError && /^(?:fetch failed|terminated)$/iu.test(error.message)) {
    return error.cause === undefined || retryable(error.cause, visited);
  }
  return retryable(error.cause, visited);
}

function wait(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let remaining = ms;
    let timer;
    const onAbort = () => {clearTimeout(timer); reject(signal.reason);};
    const schedule = () => {
      const chunk = Math.min(remaining, 2 ** 31 - 1);
      timer = setTimeout(() => {
        remaining -= chunk;
        if (remaining > 0) {schedule(); return;}
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, chunk);
    };
    signal?.addEventListener('abort', onAbort, {once: true});
    schedule();
  });
}

async function attemptRead(operation, signal, timeoutMs) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', cancel, {once: true});
  const timer = setTimeout(() => controller.abort(new DOMException('Network read timed out', 'TimeoutError')), timeoutMs);
  let onAbort;
  try {
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', onAbort, {once: true});
    });
    const value = await Promise.race([Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    }), cancelled]);
    controller.signal.throwIfAborted();
    return value;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    controller.signal.removeEventListener('abort', onAbort);
    controller.abort();
  }
}

export async function retryNetworkRead(operation, {signal, timeoutMs = 300_000} = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    signal?.throwIfAborted();
    try {return await attemptRead(operation, signal, timeoutMs);}
    catch (error) {
      signal?.throwIfAborted();
      if (attempt === 3 || !retryable(error)) throw error;
      const backoff = Math.min(8000, Math.round(1000 * 2 ** attempt * (1 + Math.random())));
      await wait(Math.max(backoff, retryAfterMs(error.retryAfter)), signal);
    }
  }
  throw new Error('script_download_failed');
}

export function fetchBytes(url, {headers, signal, timeoutMs} = {}) {
  return retryNetworkRead(async attemptSignal => {
    let response;
    let reader;
    const cancel = () => {void reader?.cancel(attemptSignal.reason).catch(() => {});};
    try {
      response = await fetch(url, {method: 'GET', headers, redirect: 'follow', signal: attemptSignal});
      attemptSignal.throwIfAborted();
      if (!response.ok) throw new HttpReadError(response.status, response.headers);
      if (!response.body) return Buffer.alloc(0);
      reader = response.body.getReader();
      attemptSignal.addEventListener('abort', cancel, {once: true});
      const chunks = [];
      while (true) {
        attemptSignal.throwIfAborted();
        const {value, done} = await reader.read();
        attemptSignal.throwIfAborted();
        if (done) return Buffer.concat(chunks);
        chunks.push(Buffer.from(value));
      }
    } finally {
      attemptSignal.removeEventListener('abort', cancel);
      if (reader) {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      } else if (response?.body) {
        await response.body.cancel().catch(() => {});
      }
    }
  }, {signal, timeoutMs});
}

/** Let CLI cancellation unwind finally blocks and dispose active reads/retry waits. */
export async function withScriptSignal(operation, signal) {
  const controller = new AbortController();
  const stop = () => controller.abort(new DOMException('Script cancelled', 'AbortError'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {return await operation(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);}
  finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
