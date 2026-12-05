import { z } from 'zod';
import { searchRequestSchema, type SearchRequest } from '../../../../shared/search-request';
import { SearchProviderError } from '../errors/provider-errors';
import type { ProviderCredential, ProviderSearchItem, ProviderSearchResult, SearchProvider } from './provider-contract';
import { postProviderJson } from './provider-http';

const liteCost = 0.004;
const responseSchema = z.object({results: z.array(z.unknown()).max(100), costDollars: z.unknown().optional()});
const itemSchema = z.object({
  title: z.string().max(2000), url: z.string().max(8192),
  highlights: z.array(z.string().max(12000)).max(20).optional(), publishedDate: z.string().max(100).nullish()
});
const costSchema = z.object({total: z.number().nonnegative()});
const rangeDays = {day: 1, week: 7, month: 30, year: 365} as const;

/** Lite retrieves indexed highlights only: no synthesis, live fetch or extra content endpoints. */
export class ExaSearchProvider implements SearchProvider {
  readonly id = 'exa' as const;
  readonly supportsAnonymous = false;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(options: {fetchImpl?: typeof fetch; now?: () => number} = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  estimateUsage(request: SearchRequest): number {
    validateRequest(request);
    return liteCost;
  }

  async search(input: SearchRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderSearchResult> {
    signal.throwIfAborted();
    const request = validateRequest(input);
    if (credential === null || !credential.plaintext.trim() || /[\r\n]/.test(credential.plaintext)) {
      throw new SearchProviderError('invalid_key');
    }
    const now = this.now();
    const raw = await postProviderJson({providerId: this.id, url: 'https://api.exa.ai/search',
      headers: {'x-api-key': credential.plaintext}, signal, fetchImpl: this.fetchImpl,
      body: {
        query: request.query, type: 'lite', numResults: request.maxResults, contents: {highlights: true},
        ...(request.intent === 'news' ? {category: 'news'} : {}),
        ...(request.timeRange === undefined ? {} : {
          startPublishedDate: new Date(now - rangeDays[request.timeRange] * 86_400_000).toISOString(),
          endPublishedDate: new Date(now).toISOString()
        }),
        ...(request.includeDomains?.length ? {includeDomains: request.includeDomains} : {}),
        ...(request.excludeDomains?.length ? {excludeDomains: request.excludeDomains} : {})
      }
    });
    const response = responseSchema.safeParse(raw);
    if (!response.success) throw new SearchProviderError('provider_unavailable');
    const warnings: string[] = [], items: ProviderSearchItem[] = [];
    const cost = costSchema.safeParse(response.data.costDollars);
    // A changed price/profile must stop future calls; this is an estimate, not a confirmed bill or balance.
    if (cost.success && cost.data.total > liteCost + 1e-9) throw new SearchProviderError('account_quota_exhausted');
    if (response.data.costDollars !== undefined) warnings.push('Exa 返回的是费用估算；Roc 按 Lite 单次 $0.004 预留预算，未查询账户余额。');
    if (request.language !== undefined) warnings.push('Exa Lite 不支持语言过滤；本次按原始查询搜索。');
    for (const [index, rawItem] of response.data.results.entries()) {
      if (items.length >= request.maxResults) break;
      const item = itemSchema.safeParse(rawItem);
      if (!item.success || !isWebUrl(item.data.url)) {
        if (!warnings.includes('已丢弃无效的搜索结果。')) warnings.push('已丢弃无效的搜索结果。');
        continue;
      }
      const timestamp = item.data.publishedDate ? Date.parse(item.data.publishedDate) : NaN;
      items.push({title: item.data.title, url: item.data.url, snippet: (item.data.highlights ?? []).join('\n').slice(0, 24000),
        publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null, originalRank: index + 1});
    }
    if (response.data.results.length > 0 && items.length === 0) throw new SearchProviderError('provider_unavailable');
    return {providerId: this.id, items, warnings};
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
