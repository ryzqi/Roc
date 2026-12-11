import { compareCatalogStrings, freezeCatalogValue } from '../catalog/schema';
import { createDenseRetriever } from './dense';
import { boundedTopK, checkAbort, filteredTools, MAX_TOOL_SEARCH_TOP_K, mentionsExact,
  normalizeSearchText, tokenizeToolQuery, toolSearchText } from './text';
import type { DenseStatus, ToolConfidence, ToolDiscovery, ToolDiscoveryOptions, ToolRetrievalMatch } from './types';
import type { ToolDescriptor } from '../catalog';

export type * from './types';
export { tokenizeToolQuery, MAX_TOOL_SEARCH_TOP_K } from './text';
export { createToolSearchDefinition, searchToolCards, summarizeToolParameters } from './tool-search';
export type * from './tool-search';

export function createToolDiscovery(options: ToolDiscoveryOptions = {}): ToolDiscovery {
  const maxTopK = options.maxTopK ?? MAX_TOOL_SEARCH_TOP_K;
  const maxCacheEntries = options.maxCacheEntries ?? 256;
  if (!Number.isSafeInteger(maxTopK) || maxTopK < 1 || maxTopK > MAX_TOOL_SEARCH_TOP_K ||
    !Number.isSafeInteger(maxCacheEntries) || maxCacheEntries < 0 || maxCacheEntries > 4096) {
    throw new Error('tool_discovery_options_invalid');
  }
  const dense = createDenseRetriever(options.dense, maxCacheEntries);
  // The implicit menu and explicit discovery (possibly domain-filtered) alternate.
  // Bound the cache without rebuilding the last authorized index on every switch.
  const indexes = new Map<string, ReturnType<typeof indexDocuments>>();
  return Object.freeze({
    clearCache() { dense.clearCache(); indexes.clear(); },
    async search(catalog, request) {
      checkAbort(request.signal);
      if (typeof request.query !== 'string' || request.query.length > 4096) throw new Error('tool_discovery_query_invalid');
      const topK = boundedTopK(request.topK, maxTopK);
      const tools = filteredTools(catalog, request);
      const query = normalizeSearchText(request.query);
      if (!query || tools.length === 0) return freezeCatalogValue({ catalogVersion: catalog.catalogVersion, matches: [],
        confidence: 'none', dense: { status: 'not_used', reason: !query ? 'empty_query' : 'empty_candidates' }, topK });
      if (request.preferExact) {
        const exact = tools.filter(tool => [tool.id, tool.name, tool.modelVisibleName].some(name => mentionsExact(query, name)));
        if (exact.length) return freezeCatalogValue({catalogVersion: catalog.catalogVersion,
          matches: exact.slice(0, topK).map(tool => ({id: tool.id, exposureReason: 'exact_name' as const,
            confidence: 'exact' as const, scores: {exactName: 1, alias: 0, bm25: 0, dense: null, total: 4}})),
          confidence: 'exact', dense: {status: 'not_used', reason: 'exact_name'}, topK});
      }
      const queryTokens = [...new Set(tokenizeToolQuery(query))];
      const indexKey = JSON.stringify([catalog.catalogVersion, tools.map(tool => [tool.id, tool.descriptorVersion])]);
      const index = indexes.get(indexKey) ?? indexDocuments(tools);
      indexes.delete(indexKey);
      indexes.set(indexKey, index);
      if (indexes.size > 4) indexes.delete(indexes.keys().next().value!);
      const {lengths, frequencies, documentFrequency, averageLength} = index;
      const semantic: {status: DenseStatus; scores: ReadonlyMap<string, number>} = request.lexicalOnly
        ? {status: {status: 'not_used', reason: 'local_menu'}, scores: new Map()}
        : await dense.score(catalog.catalogVersion, tools, query, request.signal);
      checkAbort(request.signal);
      const matches: ToolRetrievalMatch[] = [];
      for (let index = 0; index < tools.length; index++) {
        const tool = tools[index];
        const exactName = Number([tool.id, tool.name, tool.modelVisibleName].some(name => mentionsExact(query, name)));
        const alias = Number(tool.aliases.some(name => mentionsExact(query, name)));
        let bm25 = 0;
        let matchedTerms = 0;
        for (const token of queryTokens) {
          const frequency = frequencies[index].get(token) ?? 0;
          if (!frequency) continue;
          matchedTerms++;
          const occurrences = documentFrequency.get(token)!;
          const inverse = Math.log(1 + (tools.length - occurrences + 0.5) / (occurrences + 0.5));
          bm25 += inverse * frequency * 2.2 / (frequency + 1.2 * (0.25 + 0.75 * lengths[index] / averageLength));
        }
        const denseScore = semantic.scores.get(tool.id) ?? null;
        const positiveDense = Math.max(0, denseScore ?? 0);
        if (!exactName && !alias && bm25 === 0 && positiveDense === 0) continue;
        // Exact name and alias tiers cannot be overtaken by lexical/dense score scaling.
        const total = exactName * 4 + alias * 2 + bm25 / (1 + bm25) + positiveDense * 0.5;
        const coverage = matchedTerms / (queryTokens.length || 1);
        const confidence: ToolConfidence = exactName ? 'exact' : alias ? 'high'
          : coverage >= 0.75 && matchedTerms >= 2 ? 'high' : coverage >= 0.35 ? 'medium' : 'low';
        matches.push({ id: tool.id, scores: { exactName, alias, bm25, dense: denseScore, total }, confidence,
          exposureReason: exactName ? 'exact_name' : alias ? 'alias' : bm25 > 0 && positiveDense > 0 ? 'hybrid'
            : bm25 > 0 ? 'bm25' : 'dense' });
      }
      matches.sort((a, b) => b.scores.total - a.scores.total || compareCatalogStrings(a.id, b.id));
      return freezeCatalogValue({ catalogVersion: catalog.catalogVersion, matches: matches.slice(0, topK),
        confidence: matches[0]?.confidence ?? 'none', dense: semantic.status, topK });
    }
  } satisfies ToolDiscovery);
}

function indexDocuments(tools: readonly ToolDescriptor[]) {
  const documents = tools.map(tool => tokenizeToolQuery(toolSearchText(tool)));
  const frequencies = documents.map(tokens => {
    const frequency = new Map<string, number>();
    for (const token of tokens) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    return frequency;
  });
  const documentFrequency = new Map<string, number>();
  for (const frequency of frequencies) for (const token of frequency.keys()) {
    documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
  }
  const lengths = documents.map(document => document.length);
  return {frequencies, documentFrequency, lengths,
    averageLength: lengths.reduce((sum, length) => sum + length, 0) / lengths.length || 1};
}
