import { z } from 'zod';
import { searchRequestSchema, type SearchRequest } from '../../../../shared/search-request';
import { classifyProviderHttpError } from '../errors/error-classifier';
import { SearchProviderError } from '../errors/provider-errors';
import type { ProviderCredential, ProviderSearchItem, ProviderSearchResult, SearchProvider } from './provider-contract';
import { postProviderJson } from './provider-http';

const ENDPOINT = 'https://api.firecrawl.dev/v2/search';
const TIME_FILTERS = {day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y'} as const;
const responseSchema = z.object({
  success: z.literal(true),
  data: z.object({web: z.array(z.unknown()).max(100).optional(), news: z.array(z.unknown()).max(100).optional()}),
  warning: z.unknown().optional(), creditsUsed: z.unknown().optional()
});
const itemSchema = z.object({
  title: z.string().trim().min(1).max(2000), url: z.string().max(8192),
  description: z.string().max(24000).nullish(), snippet: z.string().max(24000).nullish(),
  date: z.string().max(100).nullish(), position: z.unknown().optional()
});

function validateRequest(request: SearchRequest): SearchRequest {
  const parsed = searchRequestSchema.safeParse(request);
  if (!parsed.success || parsed.data.depth !== 'basic' || parsed.data.intent === 'academic' || parsed.data.query.length > 500) {
    throw new SearchProviderError('invalid_request');
  }
  return parsed.data;
}

function matchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function publicationDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/\b\d{4}\b/.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export class FirecrawlSearchProvider implements SearchProvider {
  readonly id = 'firecrawl' as const;
  readonly supportsAnonymous = true;

  constructor(private readonly options: {fetchImpl?: typeof fetch; now?: () => number} = {}) {}

  estimateUsage(request: SearchRequest): number {
    validateRequest(request);
    // One source, at most ten results, without scrape or enrichment features.
    return 2;
  }

  async search(request: SearchRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderSearchResult> {
    signal.throwIfAborted();
    const parsed = validateRequest(request);
    if (credential !== null && (!credential.plaintext.trim() || /[\r\n]/.test(credential.plaintext))) {
      throw new SearchProviderError('invalid_key');
    }
    const source = parsed.intent === 'news' ? 'news' : 'web';
    const includeDomains = parsed.includeDomains ?? [];
    const excludeDomains = parsed.excludeDomains ?? [];
    const warnings: string[] = [];
    if (parsed.language) warnings.push('Firecrawl 不支持语言过滤；本次结果未按语言限制。');
    if (includeDomains.length > 0 && excludeDomains.length > 0) {
      warnings.push('Firecrawl 的排除域名已在本地过滤，返回结果数量可能减少。');
    }
    const body: Record<string, unknown> = {
      query: parsed.query, limit: parsed.maxResults, sources: [source],
      highlights: false, domainTools: false, timeout: 20_000
    };
    if (parsed.timeRange) body.tbs = TIME_FILTERS[parsed.timeRange];
    if (includeDomains.length > 0) body.includeDomains = includeDomains;
    else if (excludeDomains.length > 0) body.excludeDomains = excludeDomains;
    const response = responseSchema.safeParse(await postProviderJson({
      providerId: this.id, url: ENDPOINT, body, signal, fetchImpl: this.options.fetchImpl,
      headers: credential === null ? undefined : {Authorization: `Bearer ${credential.plaintext}`},
      classifyError: ({status, headers}) => classifyProviderHttpError({
        providerId: this.id, status, retryAfter: headers.get('retry-after'), now: this.options.now?.()
      })
    }));
    if (!response.success) throw new SearchProviderError('provider_unavailable');
    const rows = response.data.data[source];
    if (rows === undefined) throw new SearchProviderError('provider_unavailable');
    if (typeof response.data.warning === 'string' && response.data.warning.trim()) warnings.push('Firecrawl 返回了上游警告，结果可能不完整。');

    const items: ProviderSearchItem[] = [];
    let malformed = 0;
    let unparsedDate = false;
    for (const [index, value] of rows.entries()) {
      const parsedRow = itemSchema.safeParse(value);
      if (!parsedRow.success) {
        malformed += 1;
        continue;
      }
      const row = parsedRow.data;
      let url: URL;
      try {
        url = new URL(row.url);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
      } catch {
        malformed += 1;
        continue;
      }
      // Apply both filters locally as well: upstream filtering is not a trust boundary.
      const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
      if ((includeDomains.length > 0 && !includeDomains.some(domain => matchesDomain(hostname, domain))) ||
        excludeDomains.some(domain => matchesDomain(hostname, domain))) continue;
      const publishedAt = publicationDate(row.date);
      if (typeof row.date === 'string' && row.date.trim() && publishedAt === null) unparsedDate = true;
      const snippet = source === 'news' ? row.snippet : row.description;
      items.push({
        title: row.title, url: row.url,
        snippet: typeof snippet === 'string' ? snippet : '', publishedAt,
        originalRank: Number.isSafeInteger(row.position) && Number(row.position) > 0 ? Number(row.position) : index + 1
      });
    }
    if (rows.length > 0 && malformed === rows.length) throw new SearchProviderError('provider_unavailable');
    if (malformed > 0) warnings.push('Firecrawl 的部分结果格式无效，已跳过。');
    if (unparsedDate) warnings.push('Firecrawl 的部分发布日期无法确认，已留空。');
    const actualUsage = typeof response.data.creditsUsed === 'number' && Number.isSafeInteger(response.data.creditsUsed) &&
      response.data.creditsUsed >= 0 ? response.data.creditsUsed : undefined;
    if (response.data.creditsUsed !== undefined && actualUsage === undefined) {
      warnings.push('Firecrawl 消耗数据无效，使用 Roc 本地预算估算。');
    }
    return {providerId: this.id, items: items.slice(0, parsed.maxResults), warnings,
      ...(actualUsage === undefined ? {} : {actualUsage})};
  }
}
