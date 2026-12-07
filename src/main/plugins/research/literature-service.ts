import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import {isWellFormedXml} from '../../infrastructure/xml-validation';
import { z } from 'zod';
import { researchLiteratureSchema } from '../../../shared/schemas/research';
import { literatureSearchInputSchema, type LiteraturePagePosition, type LiteratureSearchInput, type LiteratureSearchResult } from '../../../shared/schemas/literature-import';

import type { ResearchLiterature } from '../../../shared/types';
import { arxivQueryFromInput } from '../../../shared/arxiv-identifier';
import { readPaperPageMetadata } from './paper-page-metadata';
import { literatureIdentity, normalizeResearchDoi } from './literature-identity';
import {openAlexIdentifierObservations, semanticScholarIdentifierObservations} from './literature-provider-identifiers';
import {literatureRawIdentifiersSchema, type LiteratureIdentifierObservation, type LiteratureRawIdentifiers} from '../../../shared/schemas/literature-identifiers';
import { fuseLiterature, literatureSourcePriority, type RankedLiteratureRecord } from './literature-fusion';
import { arxivSearchPayload, crossrefSearchPayload, europePmcSearchPayload, openAlexSearchPayload, semanticScholarSearchPayload, type ArxivAtomEntry } from './literature-provider-schemas';
import { LiteratureResponseCache, type CachedLiteratureResponse } from './literature-response-cache';
import { arxivAbstractHost, createLiteratureProviderGovernor, LiteratureProviderAdmissionError, researchProviderHosts,
  type ResearchMetadataProvider, type LiteratureProviderGovernor } from './literature-provider-governor';
import { LiteratureRequestAuditError } from './literature-search-ledger';
import { betterBibtexKey } from './cite-key';
import {unknownLiteratureReview, openAlexReview, crossrefReview, arxivReview} from './literature-provider-review';
import {literatureReviewSchema, type LiteratureReview} from '../../../shared/schemas/literature-review';
import type { BibliographyEntry } from './library-repository';
import {routeLiteratureSources, type ResolvedLiteratureSearch} from './literature-query-planner';
import {literatureDateRange, literatureDateFilterUrl, type LiteratureDateRange} from './literature-date-filter';
import {searchDomainSource} from './literature-domain-sources';
import {AcademicProviderTransport, academicProviderForSource, classifyAcademicResponse} from '../../services/search/providers/academic/academic-provider-transport';
import {SearchProviderError} from '../../services/search/errors/provider-errors';
import {RocDomainError} from '../../services/errors';
import {literatureContext} from '../../services/literature-context';
import {parsePubmedSearch, parsePubmedArticles} from './literature-pubmed';
import {isRetryableResearchRequestFailure, ResearchHttpError, retryResearchRequest} from './research-request-retry';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type SourceOutcome = LiteratureSearchResult['sources'][number];
export type LiteratureProviderJsonReceipt = {
  fetchedAt: string | null; responseHash: string | null; cache: 'hit' | 'miss';
  requests: SourceOutcome['requests']; governance: SourceOutcome['governance'];
};
export type LiteratureProviderJsonResult<T> = LiteratureProviderJsonReceipt & (
  {status: 'ok'; value: T; errorCode: null; retryAfterMs: null} |
  {status: 'error'; value: null; errorCode: string; retryAfterMs: number | null}
);
type SearchOutcome = {
  records: RankedLiteratureRecord[]; sources: SourceOutcome[]; status: LiteratureSearchResult['status']; truncated: boolean; warnings: string[];
};
export type LiteratureRequestAudit = (phase: 'started' | 'finished', source: LiteratureSearchResult['sources'][number]['source'],
  receipt: LiteratureSearchResult['sources'][number]['requests'][number]) => void;
type SourceCompleted = (outcome: {source: SourceOutcome; records: RankedLiteratureRecord[]}) => void;
type ProviderContext = {signal: AbortSignal; timeoutMs: number; receipts: LiteratureSearchResult['sources'][number]['requests']; projectId: string | null;
  cacheHit: CachedLiteratureResponse | null; pendingCache: {key: string; response: CachedLiteratureResponse} | null;
  pendingCaches: Array<{key: string; response: CachedLiteratureResponse}>;
  source: ResearchMetadataProvider; requestType: 'academic' | 'paper_acquisition';
  fetchedAt: string | null; host: string; release: (() => void) | null;
  coverage: LiteratureSearchResult['sources'][number]['coverage'] | null;
  position: LiteraturePagePosition; rankOffset: number; url: string | null; visited: Set<string>;
  audit: ((phase: 'started' | 'finished', receipt: SourceOutcome['requests'][number]) => void) | undefined;
  identifiers: LiteratureIdentifierObservation[][] | null; rawIdentifiers: Array<LiteratureRawIdentifiers | null> | null;
  reviews: LiteratureReview[] | null};

export class LiteratureSearchService {
  private readonly xmlParser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true });
  private readonly cache = new LiteratureResponseCache({maxEntries: 32, maxBytes: 32 * 1024 * 1024, ttlMs: 5 * 60_000}, Date.now);
  private readonly lifetime = new AbortController();
  private readonly active = new Set<Promise<unknown>>();
  private readonly failedResponses = new Map<string, {expiresAt: number; status: number}>();

  constructor(private readonly fetchImpl: FetchLike = fetch, private readonly governor: LiteratureProviderGovernor = createLiteratureProviderGovernor(),
    private readonly academicProviders: Pick<AcademicProviderTransport, 'execute'>) {}

  private readonly requests = new AsyncLocalStorage<ProviderContext>();

  async searchDetailed(input: unknown, signal?: AbortSignal, audit?: LiteratureRequestAudit, onSourceCompleted?: SourceCompleted): Promise<SearchOutcome> {
    this.lifetime.signal.throwIfAborted();
    const {request} = routeLiteratureSources(literatureSearchInputSchema.parse(input));
    const pending = this.executeSearch(request, signal, audit, onSourceCompleted);
    this.active.add(pending);
    try { return await pending; }
    finally { this.active.delete(pending); }
  }

  async shutdown(): Promise<void> {
    this.lifetime.abort(new Error('literature_service_closed'));
    await Promise.allSettled([...this.active]);
    this.cache.clear();
    this.failedResponses.clear();
  }

  /** Main-only provider reads share search admission, cache, receipts and shutdown. */
  async readProviderJson<T>(
    request: {source: ResearchMetadataProvider; url: string; projectId: string; timeoutMs: number},
    validate: (payload: unknown) => T, signal?: AbortSignal
  ): Promise<LiteratureProviderJsonResult<T>> {
    this.lifetime.signal.throwIfAborted();
    const pending = this.executeProviderJson(request, validate, signal);
    this.active.add(pending);
    try { return await pending; }
    finally { this.active.delete(pending); }
  }

  private async executeProviderJson<T>(
    request: {source: ResearchMetadataProvider; url: string; projectId: string; timeoutMs: number},
    validate: (payload: unknown) => T, signal: AbortSignal | undefined
  ): Promise<LiteratureProviderJsonResult<T>> {
    const host = researchProviderHosts[request.source];
    if (new URL(request.url).host !== host) throw new Error('literature_provider_url_invalid');
    const providerSignal = AbortSignal.any([this.lifetime.signal, ...(signal === undefined ? [] : [signal]),
      ...(academicProviderForSource(request.source) === null ? [] : [AbortSignal.timeout(request.timeoutMs)])]);
    const context: ProviderContext = {
      signal: providerSignal, timeoutMs: request.timeoutMs, receipts: [], projectId: request.projectId, host, audit: undefined,
      source: request.source, requestType: 'paper_acquisition', pendingCaches: [],
      cacheHit: null, pendingCache: null, fetchedAt: null, release: null, coverage: null,
      position: {kind: 'offset', value: 0}, rankOffset: 0, url: null, visited: new Set(),
      identifiers: null, rawIdentifiers: null, reviews: null
    };
    const receipt = (): LiteratureProviderJsonReceipt => ({
      fetchedAt: context.fetchedAt,
      responseHash: context.cacheHit?.responseHash ?? context.pendingCache?.response.responseHash ??
        context.receipts.at(-1)?.responseHash ?? null,
      cache: context.cacheHit === null || context.pendingCaches.length > 0 ? 'miss' : 'hit', requests: context.receipts, governance: this.governor.observe(host)
    });
    try {
      const value = await this.requests.run(context, async () => validate(await this.getJson(request.url)));
      providerSignal.throwIfAborted();
      if (context.cacheHit === null || context.pendingCaches.length > 0) this.governor.success(host);
      for (const pending of context.pendingCaches) this.cache.put(pending.key, pending.response);
      return {...receipt(), status: 'ok', value, errorCode: null, retryAfterMs: null};
    } catch (error) {
      this.lifetime.signal.throwIfAborted();
      signal?.throwIfAborted();
      const invalid = error instanceof z.ZodError || error instanceof Error &&
        (error.message === 'literature_provider_response_invalid' || error.message === 'research_doi_invalid' ||
          error.message.startsWith('scholarly_provider_'));
      if (invalid) this.governor.failure(host, null);
      const errorCode = providerSignal.aborted || error instanceof Error && error.name === 'TimeoutError' ? 'literature_provider_timeout' :
        error instanceof LiteratureProviderAdmissionError ? error.code :
        error instanceof ProviderError ? `literature_provider_http_${error.status}` :
        error instanceof SearchProviderError ? academicErrorCode(error) :
        error instanceof RocDomainError ? error.code :
        invalid ? 'literature_provider_response_invalid' :
        'literature_provider_transport_error';
      return {...receipt(), status: 'error', value: null, errorCode,
        retryAfterMs: error instanceof ProviderError || error instanceof SearchProviderError || error instanceof LiteratureProviderAdmissionError ? error.retryAfterMs : null};
    } finally { context.release?.(); context.release = null; }
  }

  private async executeSearch(request: ResolvedLiteratureSearch, signal?: AbortSignal, audit?: LiteratureRequestAudit,
    onSourceCompleted?: SourceCompleted): Promise<SearchOutcome> {
    const hasCollection = request.sources.some(source => source === 'acl' || source === 'cvf');
    const deadline = AbortSignal.any([this.lifetime.signal, ...(signal === undefined ? [] : [signal]), AbortSignal.timeout(hasCollection ? 60_000 : 30_000)]);
    const sources: LiteratureSearchResult['sources'] = [];
    const records: RankedLiteratureRecord[] = [];
    const selected = literatureSourcePriority.filter(source => request.sources.includes(source));
    for (let offset = 0; offset < selected.length; offset += 3) {
      const outcomes = await Promise.allSettled(selected.slice(offset, offset + 3)
        .map(async source => {
          const outcome = await this.executeSource(request, source, deadline, signal, audit);
          signal?.throwIfAborted();
          this.lifetime.signal.throwIfAborted();
          onSourceCompleted?.(outcome);
          return outcome;
        }));
      const rejection = outcomes.find(outcome => outcome.status === 'rejected');
      if (rejection?.status === 'rejected') throw rejection.reason;
      for (const outcome of outcomes) {
        if (outcome.status !== 'fulfilled') continue;
        sources.push(outcome.value.source);
        records.push(...outcome.value.records);
      }
    }
    signal?.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    // allSettled preserves requested priority; arrival order cannot change ranks.
    const failures = sources.filter((source) => source.status !== 'ok' && source.status !== 'empty').length;
    const limited = sources.some(source => source.coverage.state === 'limited' || source.status === 'partial' ||
      source.coverage.apiHitCount !== null && source.returnedCount < source.coverage.apiHitCount);
    const unknown = sources.some(source => source.coverage.state === 'unknown');
    return { records, sources, status: failures === 0 ? 'complete' : records.length === 0 && failures === sources.length ? 'failed' : 'partial',
      truncated: limited || fuseLiterature(records).length > request.limit,
      warnings: [...(failures === 0 ? [] : ['部分来源不可用；结果不代表穷尽检索。']),
        ...(limited ? ['当前候选未覆盖全部 API 命中；需要后续分页。'] : []),
        ...(unknown ? ['部分来源未报告总命中数或可核验的分页终点。'] : []),
        ...(['acl', 'cvf'] as const).filter(source => request.sources.includes(source)).map(source =>
          `${source.toUpperCase()} 仅检索官方集合 ${request.collections?.[source]}，命中数与分页终点仅代表该集合。`),
        ...(request.sources.some(source => ['openreview', 'dblp', 'acl', 'cvf'].includes(source)) ?
          ['新增领域来源采用本地年份校验；不保证日级筛选或全领域覆盖。'] : [])] };
  }

  private async executeSource(request: LiteratureSearchInput, source: typeof literatureSourcePriority[number], deadline: AbortSignal,
    signal: AbortSignal | undefined, audit: LiteratureRequestAudit | undefined): Promise<{source: SourceOutcome; records: RankedLiteratureRecord[]}> {
    const timeoutMs = source === 'acl' || source === 'cvf' ? 45_000 : 15_000;
    const providerSignal = academicProviderForSource(source) === null ? deadline : AbortSignal.any([deadline, AbortSignal.timeout(timeoutMs)]);
    const host = researchProviderHosts[source];
    let position = initialPage(source);
    const receipts: ProviderContext['receipts'] = [];
    const visited = new Set<string>();
    const records: RankedLiteratureRecord[] = [];
    const pages: SourceOutcome['pages'] = [];
    let coverage: SourceOutcome['coverage'] = {apiHitCount: null, validatedPages: 0, state: 'unknown', nextPage: position};
    let governanceHost: string = host;
    let stopReason: SourceOutcome['stopReason'] = 'page_limit';
    const pageCache = (context: ProviderContext): SourceOutcome['pages'][number]['cache'] => context.cacheHit === null || context.pendingCaches.length > 0 ? {state: 'miss'} :
      {state: 'hit', fetchedAt: context.cacheHit.fetchedAt, responseHash: context.cacheHit.responseHash};
    const pageBudget = this.governor.pageBudget(host, request.maxPages);
    for (let page = 0; page < pageBudget; page++) {
      const rankOffset = position.kind === 'page' ? (position.value - 1) * request.limit : position.kind === 'offset' ? position.value : records.length;
      const context: ProviderContext = {signal: providerSignal, timeoutMs, receipts, projectId: request.projectId ?? null, host,
        source, requestType: 'academic', pendingCaches: [],
        audit: audit === undefined ? undefined : (phase, receipt) => audit(phase, source, receipt),
        cacheHit: null, pendingCache: null, fetchedAt: null, release: null, coverage: null, position, rankOffset, url: null, visited,
        identifiers: null, rawIdentifiers: null, reviews: null};
      visited.add(JSON.stringify(position));
      try {
        providerSignal.throwIfAborted();
        const found = await this.requests.run(context, () => this.searchSource(source, request, position));
        const valid = found.map(record => researchLiteratureSchema.parse(record));
        for (const record of valid) literatureIdentity(record);
        if (valid.length > request.limit) throw new Error('literature_provider_response_invalid');
        if (context.coverage === null || context.url === null) throw new Error('literature_provider_coverage_missing');
        providerSignal.throwIfAborted();
        governanceHost = context.host;
        if (context.cacheHit === null || context.pendingCaches.length > 0) this.governor.success(governanceHost);
        for (const pending of context.pendingCaches) this.cache.put(pending.key, pending.response);
        records.push(...valid.map((record, index) => ({record, rank: context.rankOffset + index + 1,
          identifiers: context.identifiers === null ? [] : context.identifiers[index],
          rawIdentifiers: context.rawIdentifiers === null ? null : context.rawIdentifiers[index],
          review: context.reviews === null ? unknownLiteratureReview() : context.reviews[index]})));
        pages.push({position, rankOffset: context.rankOffset, url: context.url, returnedCount: valid.length, cache: pageCache(context), coverage: context.coverage});
        coverage = {...context.coverage, validatedPages: coverage.validatedPages + 1};
        if (coverage.state === 'reported_end') {
          if (coverage.apiHitCount !== records.length) coverage = {...coverage, state: 'unknown'};
          stopReason = 'reported_end';
          break;
        }
        if (coverage.nextPage === null) {
          stopReason = source === 'pubmed' && context.rankOffset + valid.length >= 10_000 ? 'provider_limit' : 'continuation_unavailable';
          break;
        }
        if (page + 1 === pageBudget) { if (pageBudget < request.maxPages) stopReason = 'provider_limit'; break; }
        if (source === 'semantic_scholar' && coverage.nextPage.kind === 'offset' && coverage.nextPage.value + request.limit > 1000) {
          stopReason = 'provider_limit';
          break;
        }
        position = coverage.nextPage;
      } catch (error) {
        if (error instanceof LiteratureRequestAuditError) throw error;
        this.lifetime.signal.throwIfAborted();
        signal?.throwIfAborted();
        const rateLimited = error instanceof ProviderError && error.status === 429 || error instanceof SearchProviderError &&
          (error.kind === 'account_rate_limited' || error.kind === 'key_rate_limited');
        const invalidPayload = error instanceof SyntaxError || error instanceof z.ZodError || error instanceof Error &&
          (error.message === 'literature_provider_response_invalid' || error.message === 'research_doi_invalid' ||
            /^research_(?:arxiv|pmid|europe_pmc)_identifier_invalid$/u.test(error.message));
        if (invalidPayload) this.governor.failure(context.host, null);
        if (context.url !== null) pages.push({position, rankOffset: context.rankOffset, url: context.url, returnedCount: 0, cache: pageCache(context),
          coverage: {state: 'failed', apiHitCount: null, validatedPages: 0, nextPage: null}});
        const timedOut = providerSignal.aborted || error instanceof Error && error.name === 'TimeoutError';
        return {records, source: {source, status: records.length > 0 ? 'partial' : timedOut ? 'timeout' : rateLimited ? 'rate_limited' : 'error',
          returnedCount: records.length, errorCode: timedOut ? 'literature_provider_timeout' : rateLimited ? 'literature_provider_rate_limited' :
            error instanceof LiteratureProviderAdmissionError || error instanceof RocDomainError ? error.code :
            error instanceof SearchProviderError ? academicErrorCode(error) : invalidPayload ? 'literature_provider_response_invalid' : 'literature_provider_error',
          retryAfterMs: error instanceof ProviderError || error instanceof SearchProviderError || error instanceof LiteratureProviderAdmissionError ? error.retryAfterMs : null,
          requests: receipts, pages, governance: this.governor.observe(context.host), stopReason: 'failed',
          coverage: {...coverage, state: 'failed', nextPage: position}}};
      } finally { context.release?.(); context.release = null; }
    }
    return {records, source: {source, status: records.length === 0 ? 'empty' : 'ok', returnedCount: records.length,
      errorCode: null, retryAfterMs: null, requests: receipts, pages, coverage, stopReason, governance: this.governor.observe(governanceHost)}};
  }

  private async searchSource(
    source: typeof literatureSourcePriority[number],
    request: LiteratureSearchInput,
    position: LiteraturePagePosition
  ): Promise<ResearchLiterature[]> {
    const {query, limit} = request;
    const dates = literatureDateRange(request);
    switch (source) {
      case 'openreview':
      case 'dblp':
      case 'acl':
      case 'cvf': {
        if (position.kind !== 'offset') throw new Error('literature_provider_response_invalid');
        const result = await searchDomainSource(source, request, position.value,
          (url, accept) => this.readResponse(url, accept), () => this.providerTimestamp());
        this.observeCoverage(result.total, result.records.length, result.nextOffset === null ? null : {kind: 'offset', value: result.nextOffset});
        return result.records;
      }
      case 'openalex':
        if (position.kind !== 'page') throw new Error('literature_provider_response_invalid');
        return this.searchOpenAlex(query, limit, position.value, dates);
      case 'crossref':
      case 'semantic_scholar':
      case 'arxiv':
        if (position.kind !== 'offset') throw new Error('literature_provider_response_invalid');
        return source === 'crossref' ? this.searchCrossref(query, limit, position.value, dates) :
          source === 'semantic_scholar' ? this.searchSemanticScholar(query, limit, position.value, dates) : this.searchArxiv(query, limit, position.value, dates);
      case 'pubmed':
        if (position.kind !== 'offset') throw new Error('literature_provider_response_invalid');
        return this.searchPubmed(query, limit, position.value, dates);
      case 'europe_pmc':
        if (position.kind !== 'cursor') throw new Error('literature_provider_response_invalid');
        return this.searchEuropePmc(query, limit, position.value, dates);
    }
  }

  private async searchOpenAlex(query: string, limit: number, page: number, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    const url = literatureDateFilterUrl(`https://api.openalex.org/works?search=${encodeURIComponent(query)}&per_page=${limit}&page=${page}`, 'openalex', dates);
    const payload = openAlexSearchPayload.parse(await this.getJson(url));
    const total = payload.meta?.count ?? null;
    this.observeCoverage(total, payload.results.length, total !== null && total > (page - 1) * limit + payload.results.length ? {kind: 'page', value: page + 1} : null);
    const timestamp = this.providerTimestamp();
    this.observeIdentifiers(payload.results.map(item => item.ids == null ? null : literatureRawIdentifiersSchema.parse(item.ids)),
      payload.results.map(item => openAlexIdentifierObservations(item.ids)));
    this.observeReviews(payload.results.map(openAlexReview));
    return payload.results.map((item) => ({
      id: `openalex:${item.id}`,
      source: 'openalex' as const,
      externalId: item.id,
      doi: optionalResearchDoi(item.doi),
      title: item.title,
      authors: (item.authorships ?? []).map((author) => author.author?.display_name ?? '').filter(Boolean),
      abstract: invertAbstract(item.abstract_inverted_index),
      publishedYear: item.publication_year ?? null,
      citationCount: item.cited_by_count ?? null,
      url: item.id ?? null,
      openAccessUrl: item.open_access?.oa_url ?? null,
      importedAt: timestamp,
      updatedAt: timestamp
    }));
  }

  private async searchCrossref(query: string, limit: number, offset: number, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    const url = literatureDateFilterUrl(`https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${limit}&offset=${offset}`, 'crossref', dates);
    const payload = crossrefSearchPayload.parse(await this.getJson(url));
    const total = payload.message['total-results'] ?? null;
    this.observeCoverage(total, payload.message.items.length,
      total !== null && total > offset + payload.message.items.length ? {kind: 'offset', value: offset + payload.message.items.length} : null);
    const timestamp = this.providerTimestamp();
    this.observeReviews(payload.message.items.map(crossrefReview));
    return payload.message.items.map((item) => ({
      id: `crossref:${item.DOI}`,
      source: 'crossref' as const,
      externalId: item.DOI,
      doi: optionalResearchDoi(item.DOI),
      title: item.title[0],
      authors: (item.author ?? []).map((author) => [author.given, author.family].filter(Boolean).join(' ')),
      abstract: item.abstract ?? null,
      publishedYear: item.published?.['date-parts']?.[0]?.[0] ?? null,
      citationCount: null,
      url: item.URL ?? null,
      openAccessUrl: null,
      importedAt: timestamp,
      updatedAt: timestamp
    }));
  }

  private async searchSemanticScholar(query: string, limit: number, offset: number, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    const url = literatureDateFilterUrl(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}&fields=title,authors,abstract,year,citationCount,externalIds,openAccessPdf,url`,
      'semantic_scholar', dates);
    const payload = semanticScholarSearchPayload.parse(await this.getJson(url));
    this.observeCoverage(payload.total ?? null, payload.data.length, payload.next === undefined ? null : {kind: 'offset', value: payload.next});
    const timestamp = this.providerTimestamp();
    this.observeIdentifiers(payload.data.map(item => item.externalIds == null ? null : literatureRawIdentifiersSchema.parse(item.externalIds)),
      payload.data.map(item => semanticScholarIdentifierObservations(item.externalIds)));
    return payload.data.map((item) => ({
      id: `semantic_scholar:${item.paperId}`,
      source: 'semantic_scholar' as const,
      externalId: item.paperId,
      doi: optionalResearchDoi(item.externalIds?.DOI),
      title: item.title,
      authors: (item.authors ?? []).map((author) => author.name),
      abstract: item.abstract ?? null,
      publishedYear: item.year ?? null,
      citationCount: item.citationCount ?? null,
      url: item.url ?? null,
      openAccessUrl: item.openAccessPdf?.url ?? null,
      importedAt: timestamp,
      updatedAt: timestamp
    }));
  }

  private async searchArxiv(query: string, limit: number, offset: number, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    const identifier = arxivQueryFromInput(query);
    if (identifier !== null) return this.searchExactArxiv(identifier, dates);
    const url = literatureDateFilterUrl(`https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&max_results=${limit}&start=${offset}`, 'arxiv', dates);
    const {totalResults, entry} = await this.readArxivFeed(url);
    const entries = normalizeArray(entry);
    this.observeReviews(entries.map(item => arxivReview(item.id)));
    this.observeCoverage(totalResults, entries.length,
      totalResults > offset + entries.length ? {kind: 'offset', value: offset + entries.length} : null);
    return entries.map(item => arxivAtomRecord(item, this.providerTimestamp()));
  }

  private async readArxivFeed(url: string): Promise<z.infer<typeof arxivSearchPayload>['feed']> {
    const xml = await this.readResponse(url, 'application/atom+xml, application/xml, text/xml');
    if (!isWellFormedXml(xml)) throw new Error('literature_provider_response_invalid');
    return arxivSearchPayload.parse(this.xmlParser.parse(xml)).feed;
  }

  private async searchExactArxiv(identifier: string, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    const context = this.requests.getStore()!;
    const url = new URL('https://export.arxiv.org/api/query');
    url.searchParams.set('id_list', identifier);
    url.searchParams.set('max_results', '1');

    let entry: ArxivAtomEntry | undefined;
    // Reserve time for the official abstract page when the Atom endpoint is slow.
    const deadline = context.signal;
    context.signal = AbortSignal.any([deadline, AbortSignal.timeout(8_000)]);
    try {
      const feed = await this.readArxivFeed(url.href);
      const entries = normalizeArray(feed.entry);
      if (entries.length !== feed.totalResults || entries.length > 1 ||
          entries.some(item => !matchesArxivLookup(identifier, arxivQueryFromInput(item.id)))) {
        throw new Error('literature_provider_response_invalid');
      }
      entry = entries[0];
      if (entry === undefined && context.cacheHit === null) this.governor.success(context.host);
    } catch (error) {
      if (error instanceof LiteratureRequestAuditError) throw error;
      deadline.throwIfAborted();
      if (error instanceof z.ZodError || error instanceof Error && error.message === 'literature_provider_response_invalid') {
        this.governor.failure(context.host, null);
      }
    } finally {
      context.signal = deadline;
    }
    if (entry !== undefined) {
      const record = arxivAtomRecord(entry, this.providerTimestamp());
      const resolvedId = arxivQueryFromInput(entry.id)!;
      return this.finishArxivLookup({...record, openAccessUrl: `https://${arxivAbstractHost}/pdf/${resolvedId}`},
        entry.published.slice(0, 10), dates);
    }

    // A single lookup may see the public abstract before the API indexes it.
    context.release?.();
    context.release = null;
    context.cacheHit = null;
    context.pendingCache = null;
    context.pendingCaches = [];
    context.fetchedAt = null;
    context.host = arxivAbstractHost;
    const abstractUrl = `https://${arxivAbstractHost}/abs/${identifier}`;
    let html: string;
    try {
      html = await this.readResponse(abstractUrl, 'text/html');
    } catch (error) {
      if (!(error instanceof ProviderError && error.status === 404) &&
          !(error instanceof SearchProviderError && error.httpStatus === 404)) throw error;
      this.observeCoverage(0, 0, null);
      return [];
    }

    const metadata = readPaperPageMetadata(html);
    const first = (key: string): string => normalizeWhitespace(metadata.get(key)?.[0] ?? '');
    const observedId = arxivQueryFromInput(first('citation_arxiv_id'));
    // arXiv publishes the current version in og:url, even when the citation ID is unversioned.
    const versionedId = arxivQueryFromInput(first('og:url'));
    const resolvedId = versionedId ?? observedId;
    const title = first('citation_title');
    if (observedId === null || resolvedId === null || !matchesArxivLookup(observedId, resolvedId) ||
        !matchesArxivLookup(identifier, resolvedId) || !title) {
      throw new Error('literature_provider_response_invalid');
    }
    const published = z.iso.date().safeParse(first('citation_date').replaceAll('/', '-'));
    const externalId = `https://${arxivAbstractHost}/abs/${resolvedId}`;
    const timestamp = this.providerTimestamp();
    const record: ResearchLiterature = {
      id: `arxiv:${externalId}`, source: 'arxiv', externalId,
      doi: optionalResearchDoi(first('citation_doi')), title,
      authors: (metadata.get('citation_author') ?? []).map(normalizeWhitespace).filter(Boolean),
      abstract: first('citation_abstract') || null, publishedYear: published.success ? Number(published.data.slice(0, 4)) : null,
      citationCount: null, url: externalId, openAccessUrl: `https://${arxivAbstractHost}/pdf/${resolvedId}`,
      importedAt: timestamp, updatedAt: timestamp
    };
    return this.finishArxivLookup(record, published.success ? published.data : null, dates, versionedId === null ? 'citation_arxiv_id' : 'og:url');
  }

  private finishArxivLookup(record: ResearchLiterature, published: string | null, dates: LiteratureDateRange, field?: string): ResearchLiterature[] {
    const matches = (dates.from === null || published !== null && published >= dates.from) &&
      (dates.to === null || published !== null && published <= dates.to);
    const records = matches ? [record] : [];
    this.observeReviews(records.map(item => arxivReview(item.externalId, field)));
    this.observeCoverage(records.length, records.length, null);
    return records;
  }

  private async searchPubmed(query: string, limit: number, offset: number, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    if (offset >= 10_000) throw new Error('literature_provider_response_invalid');
    const size = Math.min(limit, 10_000 - offset);
    const url = literatureDateFilterUrl(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(query)}&retmode=json&retmax=${size}&retstart=${offset}&sort=relevance`, 'pubmed', dates);
    const payload = parsePubmedSearch(await this.getJson(url), offset, size);
    const records = payload.ids.length === 0 ? [] : parsePubmedArticles(await this.readResponse(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${payload.ids.join(',')}&retmode=xml`,
      'application/xml, text/xml'), payload.ids, this.providerTimestamp());
    const next = offset + payload.ids.length;
    this.observeCoverage(payload.count, records.length, next < Math.min(payload.count, 10_000) ? {kind: 'offset', value: next} : null);
    return records;
  }

  private async searchEuropePmc(query: string, limit: number, cursor: string, dates: LiteratureDateRange): Promise<ResearchLiterature[]> {
    const source = 'europe_pmc' as const;
    const url = literatureDateFilterUrl(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&pageSize=${limit}&cursorMark=${encodeURIComponent(cursor)}`, source, dates);
    const payload = europePmcSearchPayload.parse(await this.getJson(url));
    this.observeCoverage(payload.hitCount ?? null, payload.resultList.result.length,
      payload.nextCursorMark === undefined ? null : {kind: 'cursor', value: payload.nextCursorMark});
    const timestamp = this.providerTimestamp();
    return payload.resultList.result.map((item) => {
      return {
        id: `${source}:${item.source}:${item.id}`,
        source,
        externalId: `${item.source}:${item.id}`,
        doi: optionalResearchDoi(item.doi),
        title: item.title,
        authors: item.authorString === undefined ? [] : item.authorString.split(',').map((author) => author.trim()).filter(Boolean),
        abstract: item.abstractText ?? null,
        publishedYear: item.pubYear === undefined ? null : Number(item.pubYear),
        citationCount: item.citedByCount ?? null,
        url: `https://europepmc.org/article/${item.source}/${item.id}`,
        openAccessUrl: item.isOpenAccess === 'Y' ? `https://europepmc.org/article/${item.source}/${item.id}` : null,
        importedAt: timestamp,
        updatedAt: timestamp
      };
    });
  }

  private async getJson(url: string): Promise<unknown> {
    const response = await this.readResponse(url, 'application/json');
    try { return JSON.parse(response) as unknown; }
    catch (cause) { throw new Error('literature_provider_response_invalid', { cause }); }
  }

  private async readResponse(url: string, accept: string): Promise<string> {
    const context = this.requests.getStore();
    if (context === undefined) throw new Error('literature_provider_context_missing');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.host !== context.host || !url.startsWith(`https://${context.host}/`)) {
      throw new Error('literature_provider_url_invalid');
    }
    context.url = url;
    context.signal.throwIfAborted();
    const key = JSON.stringify([context.projectId, url, accept]);
    const cached = this.cache.get(key);
    if (cached !== null) {
      context.cacheHit = cached;
      context.fetchedAt = cached.fetchedAt;
      return cached.body;
    }
    const failed = this.failedResponses.get(key);
    if (failed !== undefined && failed.expiresAt > Date.now()) throw new ProviderError(failed.status, failed.expiresAt - Date.now());
    this.failedResponses.delete(key);
    const attempt = async (signal: AbortSignal) => {
      signal.throwIfAborted();
      let release: (() => void) | null = null;
      const releaseAttempt = () => {
        const held = release;
        release = null;
        held?.();
        if (context.release === held) context.release = null;
      };
      try {
        // A PubMed page performs ESearch then EFetch. Never hold the host lock while
        // acquiring it for the second request; both responses are cached after validation.
        context.release?.();
        context.release = null;
        release = await this.governor.acquire(context.host, signal);
        signal.throwIfAborted();
        context.release = release;
        signal.addEventListener('abort', releaseAttempt, {once: true});
        const response = await this.readAttempt(url, accept, context, signal);
        signal.throwIfAborted();
        context.pendingCache = {key, response};
        context.pendingCaches.push(context.pendingCache);
        context.fetchedAt = response.fetchedAt;
        return response.body;
      }
      catch (error) {
        releaseAttempt();
        if (error instanceof ProviderError && [403, 404, 410].includes(error.status)) {
          if (this.failedResponses.size >= 128) this.failedResponses.delete(this.failedResponses.keys().next().value!);
          this.failedResponses.set(key, {expiresAt: Date.now() + 60_000, status: error.status});
        }
        throw error;
      } finally { signal.removeEventListener('abort', releaseAttempt); }
    };
    // The academic transport owns its scheduler and retry budget already.
    if (academicProviderForSource(context.source) !== null) return attempt(context.signal);
    return retryResearchRequest(attempt, {signal: context.signal, timeoutMs: context.timeoutMs,
      shouldRetry: error => !(error instanceof LiteratureRequestAuditError) &&
        this.governor.observe(context.host).state !== 'cooldown' && isRetryableResearchRequestFailure(error)});
  }

  private providerTimestamp(): string {
    const context = this.requests.getStore();
    if (context === undefined || context.fetchedAt === null) throw new Error('literature_provider_timestamp_missing');
    return context.fetchedAt;
  }

  private observeIdentifiers(raw: Array<LiteratureRawIdentifiers | null>, identifiers: LiteratureIdentifierObservation[][]): void {
    const context = this.requests.getStore();
    if (context === undefined) throw new Error('literature_provider_context_missing');
    context.rawIdentifiers = raw;
    context.identifiers = identifiers;
  }

  private observeReviews(reviews: LiteratureReview[]): void {
    const context = this.requests.getStore();
    if (context === undefined) throw new Error('literature_provider_context_missing');
    context.reviews = reviews.map(review => literatureReviewSchema.parse(review));
  }

  private observeCoverage(apiHitCount: number | null, returnedCount: number,
    nextPage: LiteratureSearchResult['sources'][number]['coverage']['nextPage']): void {
    const context = this.requests.getStore();
    if (context === undefined) throw new Error('literature_provider_context_missing');
    if (apiHitCount !== null && (apiHitCount < returnedCount || apiHitCount > context.rankOffset && returnedCount === 0)) {
      throw new Error('literature_provider_response_invalid');
    }
    if (nextPage !== null && (context.visited.has(JSON.stringify(nextPage)) ||
      nextPage.kind === 'offset' && context.position.kind === 'offset' &&
        (nextPage.value <= context.position.value || nextPage.value < context.rankOffset + returnedCount))) {
      throw new Error('literature_provider_response_invalid');
    }
    context.coverage = {apiHitCount, validatedPages: 1, nextPage,
      state: nextPage !== null || apiHitCount !== null && apiHitCount > context.rankOffset + returnedCount ? 'limited' :
        apiHitCount === null ? 'unknown' : 'reported_end'};
  }

  private async readAttempt(url: string, accept: string, context: ProviderContext, signal: AbortSignal): Promise<CachedLiteratureResponse> {
    type Receipt = ProviderContext['receipts'][number];
    let activeReceipt: Receipt | null = null;
    const providerId = academicProviderForSource(context.source);
    const finish = (receipt: Receipt, error?: unknown, operationSignal = signal) => {
      if (receipt.endedAt !== null) return;
      if (error !== undefined) receipt.errorCode = operationSignal.aborted ? this.lifetime.signal.aborted ? 'literature_provider_shutdown' :
        operationSignal.reason instanceof Error && operationSignal.reason.name === 'TimeoutError' ? 'literature_provider_timeout' : 'literature_provider_cancelled' :
        error instanceof ProviderError ? `literature_provider_http_${error.status}` :
        error instanceof SearchProviderError ? academicErrorCode(error) :
        error instanceof RocDomainError ? error.code : 'literature_provider_transport_error';
      receipt.endedAt = new Date().toISOString();
      context.audit?.('finished', receipt);
    };
    const fetchAttempt: FetchLike = async (target, init) => {
      // Admission failures have no HTTP attempt. Keep only the original, unauthenticated
      // URL in evidence, even when the platform injects a key into the outgoing URL.
      const receipt: Receipt = {attempt: context.receipts.length + 1, method: 'GET', url,
        startedAt: new Date().toISOString(), endedAt: null, status: null, retryAfterMs: null, responseHash: null, errorCode: null};
      activeReceipt = receipt;
      context.receipts.push(receipt);
      context.audit?.('started', receipt);
      const operationSignal = init?.signal ?? signal;
      try {
        operationSignal.throwIfAborted();
        // The academic transport retains ownership of its in-flight request lifecycle.
        if (providerId !== null) return await this.fetchImpl(target, init);
        return await new Promise<Response>((resolve, reject) => {
          const abort = () => reject(operationSignal.reason);
          operationSignal.addEventListener('abort', abort, {once: true});
          const cleanup = () => operationSignal.removeEventListener('abort', abort);
          Promise.resolve().then(() => {operationSignal.throwIfAborted(); return this.fetchImpl(target, init);}).then(response => {
            cleanup();
            if (operationSignal.aborted) {
              void response.body?.cancel().catch(() => undefined);
              reject(operationSignal.reason);
            } else resolve(response);
          }, error => {cleanup(); reject(error);});
        });
      } catch (error) { finish(receipt, error, operationSignal); throw error; }
    };
    try {
      const consume = async (response: Response, operationSignal: AbortSignal): Promise<CachedLiteratureResponse> => {
        const receipt = activeReceipt;
        if (receipt === null) throw new Error('literature_provider_receipt_missing');
        try {
          if (operationSignal.aborted) {
            void response.body?.cancel().catch(() => undefined);
            operationSignal.throwIfAborted();
          }
          receipt.status = response.status;
          this.governor.responseLimits(context.host, response.headers);
          if (!response.ok) {
            const header = response.headers.get('retry-after');
            const seconds = header === null ? NaN : Number(header);
            const retryAfterMs = header === null ? null : Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(header) - Date.now());
            receipt.retryAfterMs = retryAfterMs !== null && Number.isFinite(retryAfterMs) ? retryAfterMs : null;
            if (providerId !== null) throw await classifyAcademicResponse(providerId, response, operationSignal);
            void response.body?.cancel().catch(() => undefined);
            throw new ProviderError(response.status, receipt.retryAfterMs, response.headers);
          }
          if (response.body === null) throw new Error('literature_provider_body_missing');
          const reader = response.body.getReader();
          const cancel = () => { void reader.cancel().catch(() => undefined); };
          operationSignal.addEventListener('abort', cancel, {once: true});
          const chunks: Uint8Array[] = [];
          let size = 0;
          try {
            while (true) {
              operationSignal.throwIfAborted();
              const next = await reader.read();
              operationSignal.throwIfAborted();
              if (next.done) break;
              size += next.value.byteLength;
              const maxBytes = context.host === researchProviderHosts.acl || context.host === researchProviderHosts.cvf ? 16 * 1024 * 1024 : 4 * 1024 * 1024;
              if (size > maxBytes) throw new RocDomainError({code: 'literature_provider_response_too_large',
                message: '文献服务响应超过读取上限。', category: 'validation', retryable: false});
              chunks.push(next.value);
            }
          } finally {
            operationSignal.removeEventListener('abort', cancel);
            cancel();
            reader.releaseLock();
          }
          const bytes = Buffer.concat(chunks);
          receipt.responseHash = createHash('sha256').update(bytes).digest('hex');
          return {body: bytes.toString('utf8'), fetchedAt: new Date().toISOString(), responseHash: receipt.responseHash};
        } catch (error) { finish(receipt, error, operationSignal); throw error; }
        finally { finish(receipt); }
      };
      if (providerId !== null) {
        let runId: string | undefined;
        try { runId = literatureContext().runId; } catch { /* Standalone metadata callers have no Agent run. */ }
        return await this.academicProviders.execute({providerId, url, accept, requestType: context.requestType,
          fetchImpl: fetchAttempt}, consume, {signal, runId});
      }
      return await consume(await fetchAttempt(url, {method: 'GET', headers: {accept}, signal, redirect: 'error'}), signal);
    } catch (error) {
      const credentialFailure = error instanceof RocDomainError || error instanceof SearchProviderError &&
        error.kind !== 'provider_unavailable' && error.kind !== 'network_timeout';
      if (!credentialFailure && (!signal.aborted || signal.reason instanceof Error && signal.reason.name === 'TimeoutError')) {
        this.governor.failure(context.host, error instanceof ProviderError ? error.retryAfterMs : null);
      }
      if (activeReceipt !== null) finish(activeReceipt, error);
      throw error;
    }
  }
}

function initialPage(source: typeof literatureSourcePriority[number]): LiteraturePagePosition {
  return source === 'openalex' ? {kind: 'page', value: 1} :
    source === 'europe_pmc' ? {kind: 'cursor', value: '*'} : {kind: 'offset', value: 0};
}

function academicErrorCode(error: SearchProviderError): string {
  return error.httpStatus !== null ? `literature_provider_http_${error.httpStatus}` : `search_${error.kind}`;
}

class ProviderError extends ResearchHttpError {
  constructor(status: number, readonly retryAfterMs: number | null, headers = new Headers()) { super(status, headers, `literature_provider_http_${status}`); }
}

function matchesArxivLookup(requested: string, actual: string | null): boolean {
  return actual !== null && (actual === requested || actual.replace(/v\d+$/u, '') === requested);
}

function arxivAtomRecord(item: ArxivAtomEntry, timestamp: string): ResearchLiterature {
  return {
    id: `arxiv:${item.id}`, source: 'arxiv', externalId: item.id, doi: optionalResearchDoi(item.doi),
    title: normalizeWhitespace(item.title), authors: normalizeArray(item.author).map(author => author.name),
    abstract: normalizeWhitespace(item.summary), publishedYear: Number(item.published.slice(0, 4)),
    citationCount: null, url: item.id, openAccessUrl: item.id, importedAt: timestamp, updatedAt: timestamp
  };
}

function optionalResearchDoi(doi: string | null | undefined): string | null {
  if (doi === undefined || doi === null || doi.trim().length === 0) return null;
  return normalizeResearchDoi(doi);
}

function invertAbstract(value: Record<string, number[]> | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const words: Array<{ word: string; position: number }> = [];
  for (const [word, positions] of Object.entries(value)) for (const position of positions) words.push({ word, position });
  words.sort((left, right) => left.position - right.position);
  return words.map((item) => item.word).join(' ') || null;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function normalizeArray<T>(value: T | T[] | null | undefined): T[] {
  return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
}

/**
 * **引用键不再是身份哈希**。
 *
 * 键由 `cite-key.ts` 按 Better BibTeX 公式生成，并带上传入的已占用集合——同一批导入里
 * 两篇同作者同年同标题开头的文献会依次得到 `…a`、`…b`，而不是把冲突留到导出时才报
 * `research_export_citation_key_conflict`。
 */
export function bibliographyFromRecord(record: ResearchLiterature, taken: Set<string>): BibliographyEntry {
  return {
    citationKey: betterBibtexKey({ authors: record.authors, publishedYear: record.publishedYear, title: record.title }, taken),
    entryType: 'article',
    preambles: [],
    csl: null,
    title: record.title,
    authors: record.authors,
    doi: record.doi,
    publishedYear: record.publishedYear,
    abstract: record.abstract,
    url: record.url,
    fields: {
      title: record.title,
      ...(record.authors.length === 0 ? {} : { author: record.authors.join(' and ') }),
      ...(record.doi === null ? {} : { doi: record.doi }),
      ...(record.publishedYear === null ? {} : { year: String(record.publishedYear) }),
      ...(record.abstract === null ? {} : { abstract: record.abstract }),
      ...(record.url === null ? {} : { url: record.url })
    }
  };
}
