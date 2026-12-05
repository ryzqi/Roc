import { randomUUID } from 'node:crypto';
import { searchRequestSchema, type SearchRequest } from '../../../../shared/search-request';
import { searchResponseSchema, type SearchFailureResponse, type SearchResponse } from '../../../../shared/search-result';
import { searchProviderIdSchema, type SearchProviderId } from '../../../../shared/search';
import type { SearchConfigService } from '../config/search-config-service';
import { isSearchCancellation, SearchProviderError } from '../errors/provider-errors';
import { searchEventSchema, type SearchEvent } from '../observability/search-events';
import type { SearchTelemetry } from '../observability/search-telemetry';
import type { ProviderExecutionContext } from '../providers/provider-contract';
import type { ProviderExecutor } from '../providers/provider-executor';
import { normalizeSearchResults } from '../results/result-normalizer';
import { fuseSearchResults } from '../results/result-fusion';
import { SearchCache, searchQueryHash } from '../results/search-cache';
import { searchFallbackPolicy } from './fallback-policy';
import { planSearch } from './query-planner';

export type SearchExecutionContext = ProviderExecutionContext;
export type AcademicSearch = (request: SearchRequest, context: SearchExecutionContext) => Promise<SearchResponse>;
type SearchRouterOptions = {
  config: Pick<SearchConfigService, 'get'>;
  executor: Pick<ProviderExecutor, 'execute'>;
  academicSearch?: AcademicSearch;
  telemetry?: SearchTelemetry;
  now?: () => number;
  cache?: SearchCache;
  registeredProviderIds?: readonly SearchProviderId[];
};
type EventContext = Pick<SearchEvent, 'requestId' | 'queryHash' | 'runId'>;

/** Sequential fallback, with all network/key retries and budget reservations owned by the executor. */
export class SearchRouter {
  private readonly cache: SearchCache;
  private readonly now: () => number;

  constructor(private readonly options: SearchRouterOptions) {
    this.now = options.now ?? Date.now;
    this.cache = options.cache ?? new SearchCache({now: this.now});
  }

  async search(input: unknown, context: SearchExecutionContext = {}): Promise<SearchResponse> {
    requireActive(context.signal);
    const parsed = searchRequestSchema.safeParse(input);
    const request: SearchRequest = parsed.success ? parsed.data : {query: '', intent: 'general', depth: 'basic', maxResults: 5};
    const runId = searchEventSchema.shape.runId.safeParse(context.runId);
    const events: EventContext = {requestId: randomUUID(), queryHash: searchQueryHash(request),
      ...(runId.success && runId.data !== undefined ? {runId: runId.data} : {})};
    const startedAt = this.now();
    this.emit(events, {type: 'search.request.started'});
    let response: SearchResponse;
    try {
      if (!parsed.success) {
        response = failure(request, 'search_invalid_request');
      } else if (request.intent === 'academic') {
        // Domain-owned cache and evidence IDs must not be reused across projects/threads here.
        response = await this.academic(request, {...context, ...events});
      } else {
        response = await this.web(request, context, events);
      }
      requireActive(context.signal);
      this.emit(events, {type: 'search.request.completed', success: response.ok, cacheHit: response.cacheHit,
        resultCount: response.results.length, latencyMs: Math.max(0, this.now() - startedAt)});
      return response;
    } catch (error) {
      if (isSearchCancellation(error, context.signal)) {
        this.emit(events, {type: 'search.request.completed', success: false, code: 'cancelled',
          latencyMs: Math.max(0, this.now() - startedAt)});
        throw cancellation();
      }
      // Unexpected local failures do not expose error text or become an Agent Run exception.
      this.emit(events, {type: 'search.request.completed', success: false, code: 'configuration_unavailable',
        latencyMs: Math.max(0, this.now() - startedAt)});
      return failure(request, 'search_configuration_unavailable');
    }
  }

  private async web(request: SearchRequest, context: SearchExecutionContext, events: EventContext): Promise<SearchResponse> {
    const config = await this.options.config.get();
    requireActive(context.signal);
    const cached = this.cache.get(events.queryHash, config.revision);
    if (cached) {
      const providerId = searchProviderIdSchema.safeParse(cached.providersUsed[0]);
      this.emit(events, {type: 'search.cache.hit', cacheHit: true,
        ...(providerId.success ? {providerId: providerId.data} : {})});
      return cached;
    }
    const plan = planSearch(request, config, this.options.registeredProviderIds);
    const failures: SearchFailureResponse['error']['providers'] = [];
    for (const [index, providerId] of plan.providers.entries()) {
      requireActive(context.signal);
      this.emit(events, {type: 'search.provider.selected', providerId});
      try {
        const result = await this.options.executor.execute(providerId, plan.request, {...context, ...events});
        requireActive(context.signal);
        if (result.providerId !== providerId || !Array.isArray(result.items) || !Array.isArray(result.warnings)) {
          throw new SearchProviderError('provider_unavailable');
        }
        const normalized = normalizeSearchResults(result, {request: plan.request, retrievedAt: new Date(this.now()).toISOString()});
        if (result.items.length > 0 && normalized.rejectedCount === Math.min(result.items.length, 100)) {
          throw new SearchProviderError('provider_unavailable');
        }
        const response = searchResponseSchema.parse({ok: true, query: request.query, intent: request.intent,
          results: fuseSearchResults([normalized.results], {limit: request.maxResults}), providersUsed: [providerId], cacheHit: false,
          warnings: boundedWarnings([...plan.warnings, ...(failures.length ? ['已切换至其他可用搜索服务。'] : []), ...normalized.warnings])});
        this.cache.set(events.queryHash, config.revision, response);
        return response;
      } catch (error) {
        if (isSearchCancellation(error, context.signal)) throw cancellation();
        const policy = searchFallbackPolicy(error);
        failures.push({provider: providerId, code: policy.code});
        if (!policy.allowFallback) return failure(request, 'search_configuration_unavailable', failures, plan.warnings);
        if (index < plan.providers.length - 1) this.emit(events, {type: 'search.provider.fallback', providerId, code: policy.code});
      }
    }
    const response = failure(request, 'search_providers_unavailable', failures, plan.warnings);
    this.cache.set(events.queryHash, config.revision, response);
    return response;
  }

  private async academic(request: SearchRequest, context: SearchExecutionContext): Promise<SearchResponse> {
    if (!this.options.academicSearch) return failure(request, 'search_academic_unavailable');
    try {
      const response = searchResponseSchema.parse(await this.options.academicSearch(request, context));
      requireActive(context.signal);
      if (response.query !== request.query || response.intent !== 'academic') return failure(request, 'search_academic_unavailable');
      return response;
    } catch (error) {
      if (isSearchCancellation(error, context.signal)) throw cancellation();
      return failure(request, 'search_academic_unavailable');
    }
  }

  private emit(context: EventContext, detail: Omit<SearchEvent, 'requestId' | 'queryHash'>): void {
    try { this.options.telemetry?.record({...context, ...detail}); }
    catch { /* Observability must not interrupt a search or cause another dispatch. */ }
  }
}

function boundedWarnings(warnings: string[]): string[] { return [...new Set(warnings)].slice(0, 32).map(value => value.slice(0, 500)); }
function cancellation(): DOMException { return new DOMException('Search cancelled.', 'AbortError'); }
function requireActive(signal?: AbortSignal): void { if (signal?.aborted) throw cancellation(); }
function failure(request: SearchRequest, code: SearchFailureResponse['error']['code'],
  providers: SearchFailureResponse['error']['providers'] = [], warnings: string[] = []): SearchFailureResponse {
  const messages: Record<SearchFailureResponse['error']['code'], string> = {
    search_providers_unavailable: '当前没有可用的搜索服务。',
    search_invalid_request: '搜索请求参数无效。',
    search_configuration_unavailable: '搜索配置或额度记录暂时不可用。',
    search_academic_unavailable: '当前学术检索服务不可用。'
  };
  return {ok: false, query: request.query, intent: request.intent, results: [], providersUsed: [], cacheHit: false,
    warnings: boundedWarnings(warnings), error: {code, message: messages[code], providers, retryable: false,
      suggestion: code === 'search_invalid_request' ? '请检查查询内容与过滤条件。' : code === 'search_academic_unavailable'
        ? '请使用文献检索工具查看学术来源状态，或稍后重试。' : '请在设置中的搜索与网络页面检查服务、凭据和免费预算。'}};
}
