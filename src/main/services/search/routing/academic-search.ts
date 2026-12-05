import type { LiteratureSearchInput, LiteratureSearchResult } from '../../../../shared/schemas/literature-import';
import type { SearchRequest } from '../../../../shared/search-request';
import { searchResponseSchema, type SearchResponse, type SearchResult } from '../../../../shared/search-result';
import type { RocCapabilityRegistry } from '../../../kernel/types';
import { assertLiteratureActive, literatureContext } from '../../literature-context';
import type { ProviderExecutionContext } from '../providers/provider-contract';
import { normalizeSearchResults } from '../results/result-normalizer';

/** Projection only: the literature service retains domain routing, candidate identities and its ledger. */
export function createAcademicSearch(capabilities: Pick<RocCapabilityRegistry, 'invoke'>, now = Date.now) {
  return async (request: SearchRequest, execution: ProviderExecutionContext): Promise<SearchResponse> => {
    const context = literatureContext();
    assertLiteratureActive(context);
    execution.signal?.throwIfAborted();
    if (execution.projectId !== undefined && execution.projectId !== context.projectId) {
      throw new Error('literature_execution_context_mismatch');
    }
    if (request.query.length > 1000 || request.includeDomains?.length || request.excludeDomains?.length || request.language) {
      return failure(request, 'search_invalid_request', '学术检索支持最长 1000 字查询，暂不支持域名或语言过滤。');
    }
    const dateTo = new Date(now());
    const days = request.timeRange ? {day: 1, week: 7, month: 30, year: 365}[request.timeRange] : null;
    const input: LiteratureSearchInput = {query: request.query, limit: request.maxResults, maxPages: 1,
      projectId: context.projectId,
      ...(days === null ? {} : {dateFrom: new Date(dateTo.getTime() - days * 86_400_000).toISOString().slice(0, 10),
        dateTo: dateTo.toISOString().slice(0, 10)})};
    const found = await capabilities.invoke<LiteratureSearchInput, LiteratureSearchResult>(
      'research.literature.search', input, execution.signal ?? context.signal);
    assertLiteratureActive(context);
    execution.signal?.throwIfAborted();
    if (found.status === 'failed') return failure(request, 'search_academic_unavailable',
      '当前学术检索来源不可用；详细来源状态保留在文献检索记录中。');
    const warnings = [...found.warnings];
    if (days !== null) warnings.push('学术时间范围按 UTC 日期过滤；月按 30 天、年按 365 天计算，来源日期精度可能不同。');
    const results: SearchResult[] = [];
    for (const candidate of found.candidates.slice(0, request.maxResults)) {
      const origin = candidate.origins[0]!;
      const normalized = normalizeSearchResults({providerId: origin.source, items: [{
        title: candidate.record.title, url: candidate.record.url || candidate.record.openAccessUrl || '',
        snippet: candidate.record.abstract ?? '', publishedAt: null, originalRank: origin.rank
      }]}, {retrievedAt: origin.retrievedAt});
      warnings.push(...normalized.warnings);
      const result = normalized.results[0];
      if (!result) continue;
      const provenance = candidate.origins.flatMap(source => normalizeSearchResults({providerId: source.source, items: [{
        title: source.record.title, url: source.record.url || source.record.openAccessUrl || '', snippet: '',
        publishedAt: null, originalRank: source.rank
      }]}, {retrievedAt: source.retrievedAt}).results.flatMap(item => item.provenance));
      results.push({...result, normalizedScore: candidate.score,
        provenance: provenance.length ? provenance.slice(0, 100) : result.provenance,
        academic: {searchId: found.searchId, executionId: found.executionId,
          candidateId: candidate.candidateId, identity: candidate.identity}});
    }
    if (found.status === 'partial') warnings.push('部分学术来源未完成，结果及来源覆盖率保留在文献检索记录中。');
    return searchResponseSchema.parse({ok: true, query: request.query, intent: request.intent, results,
      providersUsed: found.sources.filter(source => ['ok', 'empty', 'partial'].includes(source.status)).map(source => source.source),
      cacheHit: false, warnings: [...new Set(warnings)].slice(0, 32).map(warning => warning.slice(0, 500))});
  };
}

function failure(request: SearchRequest, code: 'search_invalid_request' | 'search_academic_unavailable', message: string): SearchResponse {
  return {ok: false, query: request.query, intent: request.intent, results: [], providersUsed: [], cacheHit: false,
    warnings: [], error: {code, message, providers: [], retryable: false,
      suggestion: '请使用文献检索工具查看学术来源、查询参数和覆盖率。'}};
}
