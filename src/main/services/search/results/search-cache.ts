import { createHash } from 'node:crypto';
import { searchResponseSchema, type SearchResponse } from '../../../../shared/search-result';
import type { SearchRequest } from '../../../../shared/search-request';

/** Canonical intent includes every supported filter; provider credentials are never cache key material. */
export function searchQueryHash(request: SearchRequest): string {
  return createHash('sha256').update(JSON.stringify({
    query: request.query.trim().normalize('NFC'), intent: request.intent, depth: request.depth,
    maxResults: request.maxResults, timeRange: request.timeRange ?? null,
    includeDomains: [...new Set(request.includeDomains ?? [])].sort(),
    excludeDomains: [...new Set(request.excludeDomains ?? [])].sort(), language: request.language ?? null
  })).digest('hex');
}

/** Memory-only bounded LRU. Academic search owns its own cache and evidence identities. */
export class SearchCache {
  private readonly entries = new Map<string, {value: SearchResponse; expiresAt: number; bytes: number}>();
  private bytes = 0;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(options: {now?: () => number; maxEntries?: number; maxBytes?: number} = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? 128;
    this.maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 0 ||
        !Number.isSafeInteger(this.maxBytes) || this.maxBytes < 0) throw new Error('Invalid search cache bounds.');
  }

  get(queryHash: string, revision: number): SearchResponse | null {
    const key = `${revision}:${queryHash}`, entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) { this.remove(key); return null; }
    this.entries.delete(key); this.entries.set(key, entry);
    return {...structuredClone(entry.value), cacheHit: true};
  }

  set(queryHash: string, revision: number, value: SearchResponse): void {
    const result = searchResponseSchema.parse(value);
    if (result.intent === 'academic' || !/^[a-f0-9]{64}$/.test(queryHash)) return;
    const ttl = !result.ok ? 30_000 : result.intent === 'news' ? 5 * 60_000 : 15 * 60_000;
    const bytes = Buffer.byteLength(JSON.stringify(result));
    if (bytes > this.maxBytes) return;
    const key = `${revision}:${queryHash}`;
    this.remove(key);
    for (const [oldKey, entry] of this.entries) if (entry.expiresAt <= this.now()) this.remove(oldKey);
    while (this.entries.size > 0 && (this.entries.size >= this.maxEntries || this.bytes + bytes > this.maxBytes)) {
      this.remove(this.entries.keys().next().value!);
    }
    if (this.maxEntries < 1) return;
    this.entries.set(key, {value: structuredClone(result), expiresAt: this.now() + ttl, bytes});
    this.bytes += bytes;
  }

  clear(): void { this.entries.clear(); this.bytes = 0; }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) { this.bytes -= entry.bytes; this.entries.delete(key); }
  }
}
