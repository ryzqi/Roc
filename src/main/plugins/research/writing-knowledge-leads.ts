import type {PrepareWritingContextRequest, WritingContextResult} from '../../../shared/schemas/research-writing-context';
import type {ScientificQueryResult} from '../../../shared/schemas/research-scientific-query';
import type {ResearchRepository} from './repository';

type KnowledgeLead = NonNullable<WritingContextResult['knowledgeLeads']>[number];
const routes = ['section_search', 'counter_search'] as const;
const clip = (text: string, limit: number): string => {
  const end = text.length > limit && /[\uD800-\uDBFF]/u.test(text[limit - 1]!) ? limit - 1 : limit;
  return text.slice(0, end);
};

/** Preserve generic index discoveries as navigation, never as scientific source refs or saved Evidence. */
export function writingKnowledgeLeads(repository: Pick<ResearchRepository, 'knowledge'>,
  request: Pick<PrepareWritingContextRequest, 'projectId' | 'documentIds'>,
  retrievals: readonly ScientificQueryResult[]): KnowledgeLead[] {
  // A broad fallback cannot establish membership in an explicitly selected scientific document scope.
  if (request.documentIds.length) return [];
  const byChunk = new Map<string, KnowledgeLead>();
  const ranked = retrievals.slice(0, routes.length).map((retrieval, index) => {
    const legacy = retrieval.legacy;
    if (!legacy) return [];
    if (retrieval.projectId !== request.projectId || legacy.ranking.projectId !== request.projectId) {
      throw new Error('research_writing_knowledge_project_mismatch');
    }
    repository.knowledge.assertSearchCurrent(legacy);
    const versions = new Map(legacy.ranking.candidates.map(candidate => [candidate.chunkId, candidate]));
    // Hydrate from the checked canonical index instead of trusting preview text in an intermediate result.
    const originals = new Map(repository.knowledge.searchCandidates(legacy).map(hit => [hit.chunkId, hit]));
    return legacy.hits.map(hit => {
      const original = originals.get(hit.chunkId), version = versions.get(hit.chunkId);
      if (!original || !version || original.documentId !== version.documentId ||
        original.locator !== version.locator || hit.documentId !== original.documentId) {
        throw new Error('research_writing_knowledge_source_mismatch');
      }
      let lead = byChunk.get(hit.chunkId);
      if (!lead) {
        const preview = clip(original.content, 420), locator = original.locator === null ? null : clip(original.locator, 2000);
        lead = {chunkId: original.chunkId, documentId: original.documentId, indexedVersion: version.indexedVersion,
          title: clip(original.title, 300), sourceType: original.sourceType, locator,
          locatorTruncated: locator !== original.locator, preview, contentChars: original.content.length,
          usage: 'navigation_only', evidenceCapture: original.sourceType === 'note' ? 'unsupported_note'
            : !original.locator?.trim() ? 'missing_locator' : 'requires_source_check', routes: []};
        byChunk.set(hit.chunkId, lead);
      }
      if (!lead.routes.includes(routes[index]!)) lead.routes.push(routes[index]!);
      return lead;
    });
  });
  // Reserve room for counter-search discoveries instead of letting one route occupy the whole budget.
  const selected = new Set<KnowledgeLead>();
  for (let offset = 0; selected.size < 8 && ranked.some(list => offset < list.length); offset++) {
    for (const list of ranked) if (list[offset] && selected.size < 8) selected.add(list[offset]!);
  }
  return [...selected];
}

/** Effect replay must not return a lead after its indexed version or project ownership changes. */
export function assertWritingKnowledgeLeadsCurrent(repository: Pick<ResearchRepository, 'knowledge'>, projectId: string,
  leads: readonly KnowledgeLead[]): void {
  for (const lead of leads) {
    const current = repository.knowledge.chunkVersion(lead.chunkId, projectId);
    if (current.documentId !== lead.documentId || current.indexedVersion !== lead.indexedVersion) {
      throw new Error('research_writing_knowledge_context_stale');
    }
  }
}
