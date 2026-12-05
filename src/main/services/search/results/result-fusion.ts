import type { SearchResult } from '../../../../shared/search-result';

/** Rank-only fusion. Duplicate rows from one source contribute once, using its best original rank. */
export function fuseSearchResults(lists: readonly (readonly SearchResult[])[], options: {k?: number; limit?: number} = {}): SearchResult[] {
  const k = options.k ?? 60;
  const limit = options.limit ?? 10;
  if (!Number.isFinite(k) || k < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Invalid result fusion options.');
  }
  const groups = new Map<string, SearchResult[]>();
  for (const result of lists.flat().slice(0, 1000)) {
    const group = groups.get(result.canonicalUrl) ?? [];
    group.push(result); groups.set(result.canonicalUrl, group);
  }
  const fused = [...groups.values()].map(group => {
    const representative = [...group].sort((a, b) => a.originalRank - b.originalRank ||
      a.provider.localeCompare(b.provider) || a.url.localeCompare(b.url))[0]!;
    const provenance = [...new Map(group.flatMap(item => item.provenance).map(source => [
      `${source.provider}\0${source.url}\0${source.originalRank}`, source
    ])).values()].sort((a, b) => a.provider.localeCompare(b.provider) || a.originalRank - b.originalRank || a.url.localeCompare(b.url));
    const bestRanks = new Map<string, number>();
    for (const source of provenance) bestRanks.set(source.provider, Math.min(bestRanks.get(source.provider) ?? Infinity, source.originalRank));
    const normalizedScore = [...bestRanks.values()].reduce((sum, rank) => sum + 1 / (k + rank), 0);
    return {...structuredClone(representative), normalizedScore, provenance: structuredClone(provenance.slice(0, 100))};
  });
  return fused.sort((a, b) => b.normalizedScore - a.normalizedScore || a.originalRank - b.originalRank ||
    a.canonicalUrl.localeCompare(b.canonicalUrl)).slice(0, limit);
}
