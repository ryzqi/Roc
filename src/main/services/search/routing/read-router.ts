import { createHash, randomUUID } from 'node:crypto';
import type { SearchProviderId } from '../../../../shared/search';
import type { WebReadFailure, WebReadResponse } from '../../web-read-contract';
import { webReadRequestSchema } from '../../web-read-request-schema';
import { webReadResultSchema } from '../../web-read-result-schema';
import { validatePublicTarget } from '../../network/public-http-reader';
import { providerCatalog } from '../catalog/provider-catalog';
import type { SearchConfigService } from '../config/search-config-service';
import { ReadTargetError } from '../errors/read-errors';
import { isSearchCancellation, SearchProviderError } from '../errors/provider-errors';
import type { SearchTelemetry } from '../observability/search-telemetry';
import { searchEventSchema, type SearchEvent } from '../observability/search-events';
import type { ProviderExecutionContext } from '../providers/provider-contract';
import type { ProviderExecutor } from '../providers/provider-executor';
import { ReadCache, readRequestHash } from '../results/read-cache';
import { searchFallbackPolicy } from './fallback-policy';

type Options = {
  config: Pick<SearchConfigService, 'get'>; executor: Pick<ProviderExecutor, 'executeRead'>;
  registeredProviderIds: readonly SearchProviderId[]; telemetry?: SearchTelemetry;
  validateTarget?: typeof validatePublicTarget; cache?: ReadCache; now?: () => number;
};
export class ReadRouter {
  private readonly cache: ReadCache;
  private readonly now: () => number;
  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    this.cache = options.cache ?? new ReadCache(this.now);
  }
  async read(input: unknown, context: ProviderExecutionContext = {}): Promise<WebReadResponse> {
    context.signal?.throwIfAborted();
    const parsed = webReadRequestSchema.safeParse(input);
    if (!parsed.success) return failure('web_read_invalid_request');
    const request = parsed.data;
    const queryHash = readRequestHash(request), requestId = randomUUID(), started = this.now();
    const runId = searchEventSchema.shape.runId.safeParse(context.runId);
    const events = {queryHash, requestId, ...(runId.success ? {runId: runId.data} : {})};
    const emit = (detail: Omit<SearchEvent, 'requestId' | 'queryHash'>) => {
      try { this.options.telemetry?.record({...events, ...detail}); } catch { /* Never cause another request. */ }
    };
    emit({type: 'search.request.started'});
    let response: WebReadResponse = failure('web_read_configuration_unavailable');
    let cacheHit = false;
    try {
      // Mandatory even when Direct is disabled or this request is cached.
      await (this.options.validateTarget ?? validatePublicTarget)(request.url, context.signal);
      context.signal?.throwIfAborted();
      const config = await this.options.config.get();
      const cached = this.cache.get(queryHash, config.revision, request);
      if (cached) {
        response = cached; cacheHit = true;
        emit({type: 'search.cache.hit', cacheHit: true});
        return response;
      }
      const providers = providerCatalog.filter(provider => provider.capabilities.includes('read') &&
        config.providers[provider.id].enabled && this.options.registeredProviderIds.includes(provider.id))
        .map(provider => provider.id).sort((a, b) => a === 'direct' ? -1 : b === 'direct' ? 1 :
          config.providers[a].priority - config.providers[b].priority);
      const failures: WebReadFailure['error']['providers'] = [];
      for (const providerId of providers) {
        context.signal?.throwIfAborted();
        emit({type: 'search.provider.selected', providerId});
        try {
          const {credentialId: _credentialId, actualUsage: _actualUsage, ...value} = await this.options.executor.executeRead(
            providerId, request, {...context, ...events});
          context.signal?.throwIfAborted();
          const result = webReadResultSchema.parse(value);
          if (result.provider !== providerId || Buffer.byteLength(result.content) > 2 * 1024 * 1024 ||
              result.contentHash !== createHash('sha256').update(result.content).digest('hex')) throw new SearchProviderError('provider_unavailable');
          await (this.options.validateTarget ?? validatePublicTarget)(result.source, context.signal);
          response = {ok: true, ...result, warnings: [...result.warnings,
            ...(failures.length ? ['读取已切换至其他可用服务。'] : [])].slice(0, 32)};
          if (!request.noCache) this.cache.set(queryHash, config.revision, response);
          return response;
        } catch (error) {
          if (isSearchCancellation(error, context.signal)) throw error;
          if (error instanceof ReadTargetError) {
            failures.push({provider: providerId, code: /^[a-z_]{1,100}$/.test(error.code) ? error.code : 'target_unavailable',
              ...(error.httpStatus === null ? {} : {httpStatus: error.httpStatus})});
            if (error.terminal) { response = failure('web_read_unsafe_target', failures); return response; }
          } else {
            const policy = searchFallbackPolicy(error);
            failures.push({provider: providerId, code: policy.code,
              ...(error instanceof SearchProviderError && error.httpStatus !== null ? {httpStatus: error.httpStatus} : {}),
              ...(error instanceof SearchProviderError && error.upstreamCode !== null ? {upstreamCode: error.upstreamCode} : {})});
            if (!policy.allowFallback) { response = failure('web_read_configuration_unavailable', failures); return response; }
          }
          emit({type: 'search.provider.fallback', providerId});
        }
      }
      response = failure('web_read_providers_unavailable', failures);
      if (!request.noCache) this.cache.set(queryHash, config.revision, response);
      return response;
    } catch (error) {
      if (isSearchCancellation(error, context.signal)) throw new DOMException('Web read cancelled.', 'AbortError');
      response = failure(error instanceof ReadTargetError ? error.terminal ? 'web_read_unsafe_target' :
        'web_read_providers_unavailable' : 'web_read_configuration_unavailable');
      return response;
    } finally {
      emit({type: 'search.request.completed', success: response.ok, cacheHit, latencyMs: Math.max(0, this.now() - started),
        resultCount: response.ok ? 1 : 0});
    }
  }
}
function failure(code: WebReadFailure['error']['code'], providers: WebReadFailure['error']['providers'] = []): WebReadFailure {
  const messages = {web_read_invalid_request: '网页读取参数无效。', web_read_unsafe_target: '目标或重定向不符合公开 HTTPS 网络安全要求。',
    web_read_providers_unavailable: '当前没有能够完成此请求的读取服务。', web_read_configuration_unavailable: '读取配置或额度记录暂时不可用。'};
  return {ok: false, error: {code, message: messages[code], providers, retryable: false,
    suggestion: '请检查公开 HTTPS 地址、读取选项及设置中的搜索与网络服务。增强选项须由支持它的服务执行。'}};
}
