import { z } from 'zod';
import { searchRequestSchema, type SearchRequest } from '../../../../shared/search-request';
import { classifyProviderHttpError, parseRetryAfter } from '../errors/error-classifier';
import { SearchProviderError } from '../errors/provider-errors';
import type { ProviderCredential, ProviderSearchItem, ProviderSearchResult, SearchProvider } from './provider-contract';
import { postProviderJson } from './provider-http';

const responseSchema = z.object({results: z.array(z.unknown()).max(100), usage: z.unknown().optional()});
const itemSchema = z.object({
  title: z.string().max(2000), url: z.string().max(8192), content: z.string().max(24000).optional(),
  published_date: z.string().max(100).nullish()
});
const usageSchema = z.object({credits: z.number().nonnegative()});

/** Basic Search only. Official keyless access never carries an Authorization header. */
export class TavilySearchProvider implements SearchProvider {
  readonly id = 'tavily' as const;
  readonly supportsAnonymous = true;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {fetchImpl?: typeof fetch} = {}) { this.fetchImpl = options.fetchImpl ?? fetch; }

  estimateUsage(request: SearchRequest): number {
    validateRequest(request);
    return 1;
  }

  async search(input: SearchRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderSearchResult> {
    signal.throwIfAborted();
    const request = validateRequest(input);
    if (credential !== null && (!credential.plaintext.trim() || /[\r\n]/.test(credential.plaintext))) {
      throw new SearchProviderError('invalid_key');
    }
    const headers: Record<string, string> = credential === null
      ? {'X-Tavily-Access-Mode': 'keyless'} : {Authorization: `Bearer ${credential.plaintext}`};
    const raw = await postProviderJson({providerId: this.id, url: 'https://api.tavily.com/search', headers,
      signal, fetchImpl: this.fetchImpl,
      body: {
        query: request.query, search_depth: 'basic', max_results: request.maxResults,
        topic: request.intent === 'news' ? 'news' : 'general', auto_parameters: false,
        include_answer: false, include_raw_content: false, include_images: false,
        include_usage: true, include_published_date: true,
        ...(request.timeRange === undefined ? {} : {time_range: request.timeRange, filter_by_published_date: true}),
        ...(request.includeDomains?.length ? {include_domains: request.includeDomains, include_domains_mode: 'restrict'} : {}),
        ...(request.excludeDomains?.length ? {exclude_domains: request.excludeDomains} : {}),
        ...(request.language === undefined ? {} : {language: request.language.toLowerCase(), filter_by_language: true})
      },
      classifyError: ({status, headers: responseHeaders}) => {
        if (status === 434) return new SearchProviderError('provider_unavailable', {
          httpStatus: status, retryAfterMs: parseRetryAfter(responseHeaders.get('retry-after'))
        });
        return classifyProviderHttpError({providerId: this.id, status, quotaExhausted: status === 433,
          retryAfter: responseHeaders.get('retry-after')});
      }
    });
    const response = responseSchema.safeParse(raw);
    if (!response.success) throw new SearchProviderError('provider_unavailable');
    const warnings: string[] = [], items: ProviderSearchItem[] = [];
    for (const [index, rawItem] of response.data.results.entries()) {
      if (items.length >= request.maxResults) break;
      const item = itemSchema.safeParse(rawItem);
      if (!item.success || !isWebUrl(item.data.url)) {
        if (!warnings.includes('已丢弃无效的搜索结果。')) warnings.push('已丢弃无效的搜索结果。');
        continue;
      }
      const timestamp = item.data.published_date ? Date.parse(item.data.published_date) : NaN;
      items.push({title: item.data.title, url: item.data.url, snippet: item.data.content ?? '',
        publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null, originalRank: index + 1});
    }
    if (response.data.results.length > 0 && items.length === 0) throw new SearchProviderError('provider_unavailable');
    const usage = usageSchema.safeParse(response.data.usage);
    if (response.data.usage !== undefined && !usage.success) warnings.push('供应商消耗数据无效，使用 Roc 本地预算估算。');
    return {providerId: this.id, items, warnings, ...(usage.success ? {actualUsage: usage.data.credits} : {})};
  }
}

function validateRequest(input: SearchRequest): SearchRequest {
  const parsed = searchRequestSchema.safeParse(input);
  if (!parsed.success || parsed.data.depth !== 'basic' || parsed.data.intent === 'academic') {
    throw new SearchProviderError('invalid_request');
  }
  return parsed.data;
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch { return false; }
}
