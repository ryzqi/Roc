import {createHash} from 'node:crypto';
import type {SearchConfigService} from '../../config/search-config-service';
import {classifyProviderHttpError} from '../../errors/error-classifier';
import {SearchProviderError} from '../../errors/provider-errors';
import type {ProviderExecutionContext} from '../provider-contract';
import type {DomainOperation, ProviderExecutor} from '../provider-executor';

export const academicProviderIds = ['openalex', 'crossref', 'semantic_scholar', 'ncbi', 'arxiv', 'europe_pmc'] as const;
export type AcademicProviderId = typeof academicProviderIds[number];
export type AcademicFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type AcademicRequest = {
  providerId: AcademicProviderId; url: string; accept: string;
  requestType: 'academic' | 'paper_acquisition'; fetchImpl?: AcademicFetch;
};

const endpoints: Record<AcademicProviderId, {origins: readonly string[]; path: RegExp; probe: string; accept: string}> = {
  openalex: {origins: ['https://api.openalex.org'], path: /^\/works(?:\/(?:[^/]+|https:\/\/doi\.org\/[^/]+))?\/?$/u,
    probe: 'https://api.openalex.org/works?search=Roc&per_page=1', accept: 'application/json'},
  crossref: {origins: ['https://api.crossref.org'], path: /^\/works(?:\/[^/]+)?\/?$/u,
    probe: 'https://api.crossref.org/works?query=Roc&rows=1', accept: 'application/json'},
  semantic_scholar: {origins: ['https://api.semanticscholar.org'], path: /^\/graph\/v1\/paper\/[^/]+(?:\/references)?$/u,
    probe: 'https://api.semanticscholar.org/graph/v1/paper/search?query=Roc&limit=1&fields=title', accept: 'application/json'},
  ncbi: {origins: ['https://eutils.ncbi.nlm.nih.gov'], path: /^\/entrez\/eutils\/(?:esearch|efetch)\.fcgi$/u,
    probe: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=Roc&retmode=json&retmax=1', accept: 'application/json'},
  arxiv: {origins: ['https://export.arxiv.org', 'https://arxiv.org'], path: /^\/(?:api\/query|abs\/[\w./-]+)$/u,
    probe: 'https://export.arxiv.org/api/query?search_query=all:Roc&max_results=1', accept: 'application/atom+xml'},
  europe_pmc: {origins: ['https://www.ebi.ac.uk'], path: /^\/europepmc\/webservices\/rest\/search$/u,
    probe: 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=Roc&format=json&pageSize=1', accept: 'application/json'}
};

export function academicProviderForSource(source: string): AcademicProviderId | null {
  const id = source === 'pubmed' ? 'ncbi' : source;
  return (academicProviderIds as readonly string[]).includes(id) ? id as AcademicProviderId : null;
}

/** Domain payloads remain in LiteratureSearchService; this boundary owns only auth and reliability. */
export class AcademicProviderTransport {
  constructor(private readonly executor: Pick<ProviderExecutor, 'executeOperation' | 'registerDomainTest'>,
    private readonly config: Pick<SearchConfigService, 'get'>, private readonly fetchImpl: AcademicFetch = fetch) {
    for (const providerId of academicProviderIds) this.executor.registerDomainTest(providerId, () => {
      const endpoint = endpoints[providerId];
      return this.operation({providerId, url: endpoint.probe, accept: endpoint.accept, requestType: 'academic'},
        (response, signal) => this.validateProbe(providerId, response, signal));
    });
  }

  async execute<T>(request: AcademicRequest, consume: (response: Response, signal: AbortSignal) => Promise<T>,
    context: ProviderExecutionContext = {}): Promise<T> {
    const result = await this.executor.executeOperation(this.operation(request, consume), {
      ...context, queryHash: context.queryHash ?? createHash('sha256').update(request.url).digest('hex')
    });
    return result.value;
  }

  private operation<T>(request: AcademicRequest, consume: (response: Response, signal: AbortSignal) => Promise<T>): DomainOperation<T> {
    return {providerId: request.providerId, supportsAnonymous: true, requestType: request.requestType,
      estimateUsage: () => { validateTarget(request); return request.providerId === 'openalex' ? 0.001 : 1; },
      invoke: async (credential, callerSignal) => {
        const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(20_000)]);
        // Never mutate the original URL used by cache keys or evidence receipts.
        const url = validateTarget(request);
        const headers = new Headers({Accept: request.accept});
        const settings = (await this.config.get()).providers[request.providerId];
        if (credential !== null) {
          if (request.providerId === 'openalex') headers.set('Authorization', `Bearer ${credential.plaintext}`);
          else if (request.providerId === 'semantic_scholar') headers.set('x-api-key', credential.plaintext);
          else if (request.providerId === 'ncbi') url.searchParams.set('api_key', credential.plaintext);
          else throw new SearchProviderError('invalid_request');
        }
        if (request.providerId === 'crossref' && settings.contactEmail) url.searchParams.set('mailto', settings.contactEmail);
        if (request.providerId === 'ncbi') url.searchParams.set('tool', 'Roc');
        signal.throwIfAborted();
        const pending = (request.fetchImpl ?? this.fetchImpl)(url.href, {method: 'GET', headers, signal,
          redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'}).then(response => {
          if (signal.aborted) { void response.body?.cancel().catch(() => undefined); signal.throwIfAborted(); }
          return response;
        });
        const response = await withAbort(pending, signal);
        signal.throwIfAborted();
        // Consumer records the HTTP status before classification, without seeing the authenticated URL.
        const value = await withAbort(consume(response, signal), signal);
        // An upstream echo must never turn the secret into cached metadata or a tool result.
        if (credential && JSON.stringify(value)?.includes(credential.plaintext)) throw new SearchProviderError('provider_unavailable');
        return {value};
      }};
  }

  private async validateProbe(providerId: AcademicProviderId, response: Response, signal: AbortSignal): Promise<void> {
    if (!response.ok) {
      throw await classifyAcademicResponse(providerId, response, signal);
    }
    if (!response.body) throw new SearchProviderError('provider_unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await withAbort(reader.read(), signal);
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 1024 * 1024) throw new SearchProviderError('provider_unavailable');
        chunks.push(next.value);
      }
    } finally { void reader.cancel().catch(() => undefined); }
    const body = Buffer.concat(chunks).toString('utf8');
    if (providerId === 'arxiv') {
      if (!/<(?:\w+:)?feed[\s>]/u.test(body) || !/<(?:\w+:)?totalResults>\d+<\//u.test(body)) {
        throw new SearchProviderError('provider_unavailable');
      }
      return;
    }
    let value: unknown;
    try { value = JSON.parse(body) as unknown; } catch { throw new SearchProviderError('provider_unavailable'); }
    if (value === null || typeof value !== 'object') throw new SearchProviderError('provider_unavailable');
    const data = value as Record<string, unknown>;
    const shape = providerId === 'openalex' ? data.results : providerId === 'semantic_scholar' ? data.data :
      providerId === 'crossref' ? object(data.message).items : providerId === 'europe_pmc' ? object(data.resultList).result :
      object(data.esearchresult).idlist;
    if (!Array.isArray(shape) || data.error !== undefined || object(data.esearchresult).ERROR !== undefined ||
        object(data.esearchresult).errorlist !== undefined) {
      throw new SearchProviderError('provider_unavailable');
    }
  }
}

/** Inspect only known error fields; upstream messages (which may echo a Key) never escape. */
export async function classifyAcademicResponse(providerId: AcademicProviderId, response: Response,
  signal: AbortSignal): Promise<SearchProviderError> {
  let invalidNcbiKey = false;
  if (providerId === 'ncbi' && response.status === 400 && response.body) {
    const reader = response.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const next = await withAbort(reader.read(), signal);
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 64 * 1024) break;
        chunks.push(next.value);
      }
      if (size <= 64 * 1024) invalidNcbiKey = object(JSON.parse(Buffer.concat(chunks).toString('utf8'))).error === 'API key invalid';
    } catch { signal.throwIfAborted(); }
    finally { void reader.cancel().catch(() => undefined); }
  } else { void response.body?.cancel().catch(() => undefined); }
  if (invalidNcbiKey) return new SearchProviderError('invalid_key', {httpStatus: 400});
  const remaining = response.headers.get('x-ratelimit-remaining');
  return classifyProviderHttpError({providerId, status: response.status, retryAfter: response.headers.get('retry-after'),
    quotaExhausted: providerId === 'openalex' && response.status === 429 && remaining !== null && /^0(?:\.0+)?$/u.test(remaining)});
}

function withAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', aborted);
    const aborted = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener('abort', aborted, {once: true});
    if (signal.aborted) aborted();
    pending.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function validateTarget(request: AcademicRequest): URL {
  let url: URL;
  try { url = new URL(request.url); } catch { throw new SearchProviderError('invalid_request'); }
  const endpoint = endpoints[request.providerId];
  if (!endpoint || !endpoint.origins.includes(url.origin) || !endpoint.path.test(url.pathname) || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some(key => /^(?:api[_-]?key|key|token|access_token|authorization)$/iu.test(key)) ||
      (request.providerId === 'ncbi' && url.searchParams.get('db') !== 'pubmed')) {
    throw new SearchProviderError('invalid_request');
  }
  return url;
}
