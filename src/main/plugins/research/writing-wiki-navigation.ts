import type {PrepareWritingContextRequest, WritingContextReceipt, WritingWikiNavigation} from '../../../shared/schemas/research-writing-context';
import type {ResearchRepository} from './repository';

export const wikiWritingBudgetMs = 3000;
export const wikiWritingFocusBudgetMs = 12000;
const pageLimit = 4;
const hintLimit = 6;
export const wikiWritingPaperLimit = 6;
const zhWords = new Intl.Segmenter('zh', {granularity: 'word'});
const genericWords = new Set(['论文','研究','希望','需要','分析','比较','结果','这一','章节','说明','讨论','评估']);
/** Keep the rich goal for the semantic route; FTS also needs multi-character Chinese term anchors. */
function wikiWritingLexicalQuery(query: string): string {
  const fragments = [...new Set([...zhWords.segment(query)].flatMap(({segment, isWordLike}) =>
    isWordLike && /^\p{Script=Han}{2,}$/u.test(segment) && !genericWords.has(segment) ? [segment] : []))].slice(0, 12);
  return fragments.length ? `${query} ${fragments.join(' ')}` : query;
}
type Navigation = { view: WritingWikiNavigation; stamps: WritingContextReceipt['wiki'] };
const unavailable = (): Navigation => ({view: {
  status: 'unavailable', mode: null, degradation: 'wiki_unavailable', hints: [], focusedDocumentIds: [], recoveredDocumentIds: []
}, stamps: []});

/** A read of current compiled sections, not a new claim store or an evidence capture. */
export async function writingWikiNavigation(repository: Pick<ResearchRepository, 'wiki' | 'evidence' | 'scientificExtraction'>,
  request: PrepareWritingContextRequest, signal: AbortSignal): Promise<Navigation> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(wikiWritingBudgetMs)]);
  const {projectId, sectionTitle, sectionGoal, documentIds} = request;
  const scope = new Set(documentIds);
  const query = `${sectionGoal.slice(0, 220)}\n${sectionTitle}`.slice(0, 300);
  try {
    const search = await repository.wiki.search(projectId, query, 0, {},
      {signal: deadline, limit: pageLimit, lexicalQuery: wikiWritingLexicalQuery(query)});
    deadline.throwIfAborted();
    const hints: WritingWikiNavigation['hints'] = [], stamps: Navigation['stamps'] = [];
    const allowed = new Map<string, boolean>();
    const authorized = (id: string): boolean => {
      if (scope.size && !scope.has(id)) return false;
      if (!allowed.has(id)) {
        try {repository.scientificExtraction.authorizeDocument(projectId, id); allowed.set(id, true);}
        catch {allowed.set(id, false);}
      }
      return allowed.get(id)!;
    };
    for (const hit of search.pages.slice(0, pageLimit)) {
      if (hints.length >= hintLimit) break;
      if (hit.projectId !== projectId) continue;
      try {
        const page = await repository.wiki.readCurrent(projectId, hit.id, deadline);
        deadline.throwIfAborted();
        if (page.page.projectId !== projectId || page.page.id !== hit.id ||
          page.page.revision !== hit.revision || page.current?.revision !== hit.revision) continue;
        const matched = new Set(hit.matches.map(match => match.sectionId));
        const accepted = page.current.sections.filter(section => section.status === 'current' && matched.has(section.id));
        const conflicts = new Set(page.lint.filter(item => item.code === 'conflict_candidate').map(item => item.sectionId));
        const pageHints: WritingWikiNavigation['hints'] = [];
        for (const section of accepted) {
          if (hints.length + pageHints.length >= hintLimit) break;
          const claims = section.claimIds.map(id => repository.evidence.getClaim(id));
          if (claims.some(claim => claim.projectId !== projectId || scope.size > 0 && !claim.evidenceIds.length)) continue;
          const evidenceIds = new Set([...section.evidenceIds, ...claims.flatMap(claim => claim.evidenceIds)]);
          const evidenceDocuments = [...evidenceIds].map(evidenceId => {
            const view = repository.evidence.inspectEvidence(evidenceId, projectId);
            return view.referenceStatus === 'recorded' ? view.sourceLocator?.documentId : undefined;
          });
          // Never expose a partially scoped synthesis as if all its sources were in scope.
          // Claim-only sections cannot prove scope from these fields.
          if (evidenceDocuments.some(id => id === undefined)) continue;
          const sourceDocumentIds = [...new Set([
            ...(section.paperSources ?? []).map(source => source.documentId),
            ...(section.paperKnowledgeSources ?? []).map(source => source.documentId),
            ...(section.scientificStatements ?? []).flatMap(statement => 'source' in statement ? [statement.source.documentId] : []),
            ...(section.scientificExplanation?.statements ?? []).flatMap(statement => statement.sourceRefs.map(ref => ref.documentId)),
            ...evidenceDocuments.filter((id): id is string => id !== undefined)
          ])];
          if (!sourceDocumentIds.length || sourceDocumentIds.length > 24 || !sourceDocumentIds.every(authorized)) continue;
          const excerpt = section.body.slice(0, 400).trim();
          if (!excerpt) continue;
          pageHints.push({pageId: hit.id, revision: hit.revision, pageTitle: page.page.title.slice(0, 300),
            sectionId: section.id, sectionTitle: section.title, excerpt, sourceDocumentIds,
            conflictCandidate: page.page.kind === 'dispute' || conflicts.has(section.id)});
        }
        hints.push(...pageHints);
        if (pageHints.length) stamps.push({pageId: hit.id, revision: hit.revision, basisDigest: page.basisDigest});
      } catch (error) {
        deadline.throwIfAborted();
        // A concurrent delete/recompile must not suppress the independent original route.
        if (!(error instanceof Error) || !/^(wiki_(?:page_not_found|revision_conflict|basis_changed)|research_evidence_not_found)(?::|$)/u.test(error.message)) throw error;
      }
    }
    return {view: {status: hints.length ? 'matched' : 'no_match', mode: search.mode === 'list' ? null : search.mode,
      degradation: search.degradation, hints, focusedDocumentIds: [], recoveredDocumentIds: []}, stamps};
  } catch {
    signal.throwIfAborted();
    return unavailable();
  }
}

/** Preserve the breadth and counterevidence passes. Only fill a paper-coverage gap using exact Wiki source IDs. */
export function wikiFocusDocuments(navigation: WritingWikiNavigation, alreadyFound: ReadonlySet<string>): string[] {
  const ordered = [...navigation.hints.filter(hint => hint.conflictCandidate), ...navigation.hints.filter(hint => !hint.conflictCandidate)];
  return [...new Set(ordered.flatMap(hint => hint.sourceDocumentIds).filter(id => !alreadyFound.has(id)))];
}
