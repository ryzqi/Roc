import {lookup} from 'node:dns/promises';
import type {LookupAddress} from 'node:dns';
import https, {Agent, request} from 'node:https';
import {isIP} from 'node:net';
import type {Duplex} from 'node:stream';
import {ReadTargetError} from '../search/errors/read-errors';
import {classifyProviderTransportError} from '../search/errors/error-classifier';
import {executeWithProviderRequestRetry, readProviderRetryAfterMs} from '../provider-request-retry';
import {isPublicNetworkAddress} from './public-network-address';

export type PublicReadOptions = {signal?: AbortSignal; form?: URLSearchParams; timeoutMs?: number; maxBytes?: number};
export type PublicReadResponse = {bytes: Uint8Array; finalUrl: string; contentType: string | null; status: number};
const defaultMaxBytes = 8_000_000;
const defaultTimeoutMs = 45_000;

/** Validate syntax without performing a request or including the supplied URL in errors. */
export function publicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    if (typeof raw !== 'string' || raw.length > 8192 || /[\u0000-\u0020\u007f\\]/u.test(raw)) throw new Error();
    url = new URL(raw);
  } catch {throw new ReadTargetError('unsafe_target', {terminal: true});}
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
    throw new ReadTargetError('unsafe_target', {terminal: true});
  return url;
}

function resolveAddresses(hostname: string, signal: AbortSignal): Promise<LookupAddress[]> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {signal.removeEventListener('abort', abort); reject(signal.reason);};
    signal.addEventListener('abort', abort, {once: true});
    void lookup(hostname, {all: true}).then(addresses => {
      signal.removeEventListener('abort', abort); resolve(addresses);
    }, error => {signal.removeEventListener('abort', abort); reject(error);});
  });
}

async function publicAddresses(url: URL, signal: AbortSignal): Promise<LookupAddress[]> {
  const addresses = await resolveAddresses(url.hostname.replace(/^\[|\]$/gu, ''), signal);
  if (addresses.length === 0 || addresses.some(row => !isPublicNetworkAddress(row.address)))
    throw new ReadTargetError('unsafe_address', {terminal: true});
  signal.throwIfAborted();
  return addresses;
}

/** Also used before remote readers; this validates but never fetches the target. */
export async function validatePublicTarget(raw: string, callerSignal?: AbortSignal): Promise<URL> {
  callerSignal?.throwIfAborted();
  const signal = callerSignal === undefined ? AbortSignal.timeout(defaultTimeoutMs)
    : AbortSignal.any([callerSignal, AbortSignal.timeout(defaultTimeoutMs)]);
  try {
    const url = publicHttpUrl(raw);
    await publicAddresses(url, signal);
    return url;
  } catch (error) {
    if (callerSignal?.aborted) throw callerSignal.reason;
    if (signal.aborted) throw new ReadTargetError('target_timeout');
    if (error instanceof ReadTargetError) throw error;
    throw new ReadTargetError('target_unavailable', {retryable: classifyProviderTransportError(error).retryable});
  }
}

function readingAgent(): {agent: Agent; dispose: () => void} {
  // Read the current global agent: macOS bootstrap can update its proxy settings.
  // Node applies NO_PROXY to the original host and lets the configured proxy
  // resolve it. Pinning local DNS into CONNECT defeats proxy DNS on restricted networks.
  const agent = new Agent({...https.globalAgent.options, keepAlive: false, timeout: 0});
  const sockets = new Set<Duplex>(), createConnection = agent.createConnection.bind(agent);
  agent.createConnection = (options, callback) => {
    const socket = createConnection(options, callback);
    if (socket) {sockets.add(socket); socket.once('close', () => sockets.delete(socket));}
    return socket;
  };
  return {agent, dispose() {
    agent.destroy();
    // Pending CONNECT sockets have not entered the agent's pool yet.
    for (const socket of sockets) socket.destroy();
  }};
}

/** Revalidate every hop, pin direct DNS, and preserve proxy DNS/TLS. No auth headers are accepted. */
export async function fetchPublicBytes(raw: string, options: PublicReadOptions = {}): Promise<PublicReadResponse> {
  const maxBytes = options.maxBytes ?? defaultMaxBytes, timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > defaultMaxBytes ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180_000)
    throw new ReadTargetError('invalid_read_limits', {terminal: true});
  options.signal?.throwIfAborted();
  const body = options.form?.toString();
  // ProviderExecutor establishes the same scope around its accounted retry loop.
  // Standalone reading retries here; an executor-owned read performs one HTTP attempt.
  return executeWithProviderRequestRetry(() => fetchPublicBytesAttempt(raw, options, maxBytes, timeoutMs, body), {
    signal: options.signal,
    shouldRetry: error => error instanceof ReadTargetError ? error.retryable : classifyProviderTransportError(error).retryable
  });
}

async function fetchPublicBytesAttempt(raw: string, options: PublicReadOptions, maxBytes: number,
  timeoutMs: number, body: string | undefined): Promise<PublicReadResponse> {
  const signal = options.signal === undefined ? AbortSignal.timeout(timeoutMs)
    : AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]);
  try {
    let url = publicHttpUrl(raw);
    for (let redirects = 0; redirects <= 4; redirects++) {
      signal.throwIfAborted();
      const hostname = url.hostname.replace(/^\[|\]$/gu, '');
      const address = (await publicAddresses(url, signal))[0]!;
      const transport = readingAgent();
      let result: PublicReadResponse & {location: string | null};
      let abortRequest: (() => void) | undefined;
      try {
        result = await new Promise((resolve, reject) => {
          abortRequest = () => reject(signal.reason);
          signal.addEventListener('abort', abortRequest, {once: true});
          signal.throwIfAborted();
          const req = request(url, {method: body === undefined ? 'GET' : 'POST',
            servername: isIP(hostname) ? '' : hostname, agent: transport.agent, signal,
            lookup: (_hostname, lookupOptions, done) => {
              if (typeof lookupOptions === 'object' && lookupOptions.all) done(null, [address]);
              else done(null, address.address, address.family);
            },
            headers: {'User-Agent': 'Roc/1.0 reader', Accept: 'application/atom+xml, application/rss+xml, application/json, text/html, application/pdf, */*',
              'Accept-Encoding': 'identity',
              ...(body === undefined ? {} : {'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'}), Host: url.host}}, res => {
            const status = res.statusCode ?? 0;
            const contentType = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'] : null;
            if ([301, 302, 303, 307, 308].includes(status)) {
              res.resume();
              if (!res.headers.location) reject(new ReadTargetError('redirect_missing_target', {terminal: true}));
              else resolve({bytes: new Uint8Array(), finalUrl: url.href, contentType, status, location: res.headers.location});
              return;
            }
            if (status < 200 || status >= 300) {
              res.resume(); reject(new ReadTargetError('target_http_error', {
                httpStatus: status, retryAfterMs: readProviderRetryAfterMs({headers: res.headers})
              })); return;
            }
            if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') {
              res.destroy(); reject(new ReadTargetError('unsupported_encoding', {terminal: true})); return;
            }
            const declaredLength = Number(res.headers['content-length']);
            if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
              res.destroy(); reject(new ReadTargetError('content_too_large', {terminal: true})); return;
            }
            const chunks: Buffer[] = []; let size = 0;
            res.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > maxBytes) res.destroy(new ReadTargetError('content_too_large', {terminal: true}));
              else chunks.push(chunk);
            });
            res.on('error', reject);
            res.on('end', () => resolve({bytes: new Uint8Array(Buffer.concat(chunks)), finalUrl: url.href, contentType, status, location: null}));
          });
          req.on('error', reject); req.end(body);
        });
      } finally {
        if (abortRequest) signal.removeEventListener('abort', abortRequest);
        transport.dispose();
      }
      if (result.location === null) {
        signal.throwIfAborted();
        return {bytes: result.bytes, finalUrl: result.finalUrl, contentType: result.contentType, status: result.status};
      }
      if (body !== undefined) throw new ReadTargetError('form_redirect_refused', {terminal: true});
      try {url = publicHttpUrl(new URL(result.location, url).href);}
      catch {throw new ReadTargetError('unsafe_target', {terminal: true});}
    }
    throw new ReadTargetError('redirect_limit', {terminal: true});
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (signal.aborted) throw new ReadTargetError('target_timeout');
    throw error;
  }
}
