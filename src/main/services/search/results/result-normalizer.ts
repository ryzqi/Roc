import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { searchSourceIdSchema, type SearchResult } from '../../../../shared/search-result';
import type { SearchRequest } from '../../../../shared/search-request';

const itemSchema = z.object({
  title: z.string().trim().min(1).max(2000), url: z.string().min(1).max(8192),
  snippet: z.string().max(24000), publishedAt: z.string().max(100).nullable(),
  originalRank: z.number().int().positive().max(1_000_000)
});
const trackingParameters = new Set(['fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid']);

/** Syntax/address screening only. The reader must separately resolve and pin DNS on every request/redirect. */
export function normalizeSearchUrl(raw: string): {canonicalUrl: string; domain: string} | null {
  if (raw.length > 8192 || /[\u0000-\u0020\u007f\\]/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    const domain = url.hostname.toLowerCase().replace(/\.$/, '');
    const address = domain.replace(/^\[|\]$/g, '');
    if (isIP(address)) {
      if (!publicLiteralAddress(address)) return null;
    } else if (domain.length > 253 || !domain.includes('.') ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(domain) ||
      ['localhost', 'local', 'internal', 'lan', 'home'].some(suffix => domain === suffix || domain.endsWith(`.${suffix}`))) return null;
    url.hostname = domain;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('utm_') || trackingParameters.has(key.toLowerCase())) url.searchParams.delete(key);
    }
    return {canonicalUrl: url.href, domain};
  } catch { return null; }
}

function publicLiteralAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a! < 224 &&
      !(a === 100 && b! >= 64 && b! <= 127) && !(a === 169 && b === 254) &&
      !(a === 172 && b! >= 16 && b! <= 31) && !(a === 192 && (b === 168 || b === 0 || b === 2)) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
  }
  const lower = address.toLowerCase();
  const [first, second = ''] = lower.split(':');
  // Exclude special-purpose 2001::/23 (including Teredo/ORCHID), documentation and 6to4.
  return /^[23]/.test(lower) && !(first === '2001' && parseInt(second || '0', 16) < 0x200) &&
    !lower.startsWith('2001:db8:') && !lower.startsWith('2002:') && !lower.startsWith('3fff:');
}

export function normalizeSearchResults(input: {providerId: string; items: readonly unknown[]; warnings?: readonly string[]},
  options: {request?: SearchRequest; retrievedAt?: string} = {}): {results: SearchResult[]; warnings: string[]; rejectedCount: number} {
  const warnings = [...new Set((input.warnings ?? []).filter(value => typeof value === 'string').map(value => value.slice(0, 500)))].slice(0, 30);
  if (!searchSourceIdSchema.safeParse(input.providerId).success) return {results: [], warnings: ['搜索结果来源标识无效。'], rejectedCount: input.items.length};
  const retrievedAt = options.retrievedAt ?? new Date().toISOString();
  const results: SearchResult[] = [];
  let rejectedCount = 0;
  for (const value of input.items.slice(0, 100)) {
    const parsed = itemSchema.safeParse(value);
    const normalized = parsed.success ? normalizeSearchUrl(parsed.data.url) : null;
    if (!parsed.success || normalized === null) { rejectedCount += 1; continue; }
    const {domain, canonicalUrl} = normalized;
    const include = options.request?.includeDomains ?? [], exclude = options.request?.excludeDomains ?? [];
    const matches = (filter: string) => domain === filter || domain.endsWith(`.${filter}`);
    if ((include.length > 0 && !include.some(matches)) || exclude.some(matches)) continue;
    const item = parsed.data;
    const timestamp = item.publishedAt === null ? NaN : Date.parse(item.publishedAt);
    results.push({id: createHash('sha256').update(canonicalUrl).digest('hex'), title: item.title,
      url: item.url, canonicalUrl, domain, snippet: item.snippet,
      publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
      retrievedAt, provider: input.providerId, originalRank: item.originalRank,
      normalizedScore: 1 / (60 + item.originalRank), untrusted: true,
      provenance: [{provider: input.providerId, url: item.url, originalRank: item.originalRank}]});
  }
  if (rejectedCount || input.items.length > 100) warnings.push('已跳过格式无效或非公开地址的搜索结果。');
  return {results, warnings, rejectedCount};
}
