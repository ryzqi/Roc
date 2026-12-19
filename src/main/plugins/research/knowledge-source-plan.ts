import {paperChunkSchema, type PaperChunk} from '../../../shared/schemas/research-paper-ir';
import {assertPaperTable} from '../../../shared/schemas/research-paper-table';
import {assertPaperEquationBlock} from '../../../shared/schemas/research-paper-equation';
import {assertPaperVisualBlock} from '../../../shared/schemas/research-paper-visual';
import {structuredSpans, spanLocator, knowledgeChunkVersion, chunkTokenCount} from './knowledge-chunks';
import {scientificRole} from './paper-ir';
import {researchContentHash} from './research-files';
import type {KnowledgeSourceWrite} from './knowledge-repository';

export type KnowledgeEmbeddingInput = {
  id: string; content: string; contentHash: string; embeddingInput: string; inputVersion: string;
};
type PlannedChunk = {
  id: string; index: number; retrieval: boolean; content: string; locator: string | null; semantic: PaperChunk;
  structure: {parentId: string | null; start: number; end: number; section: string | null} | null;
};

/** Plan the existing generic index without changing its live SQLite rows. */
export function planKnowledgeSource(input: Pick<KnowledgeSourceWrite, 'id' | 'content' | 'chunks'>,
  metadata: Record<string, unknown>, publicationHash?: string): PlannedChunk[] {
  const parents: PlannedChunk[] = [], children: PlannedChunk[] = [];
  const sourceHash = typeof metadata.sourceHash === 'string' ? metadata.sourceHash : publicationHash ?? researchContentHash(input.content);
  let childIndex = input.chunks.length;
  for (const [index, chunk] of input.chunks.entries()) {
    const id = `${input.id}:chunk:${index}`;
    const policy = chunk.semantic?.knowledgeSpans;
    if (policy?.some((span, i) => span.start >= span.end || span.end > chunk.content.length ||
        i > 0 && policy[i - 1]!.end > span.start)) throw new Error('research_paper_content_span_invalid');
    const parsed = chunk.semantic;
    const inheritedSection = parsed === undefined ? chunk.section ?? null : parsed.sectionPath.join(' / ') || null;
    const spans = policy === undefined
      ? (parsed && ['table', 'formula', 'figure'].includes(parsed.blockKind) ? []
        : structuredSpans(chunk.content, inheritedSection, parsed === undefined ? 'infer' : 'preserve'))
      : policy.flatMap(({start, end, section}) => structuredSpans(chunk.content.slice(start, end), section, 'preserve')
        .map(span => ({start: start + span.start, end: start + span.end, section})));
    // Preserve the original parent's section, even when a parser-authored subrange
    // assigns a different heading or says this range has no section at all.
    const section = parsed === undefined ? inheritedSection ?? spans[0]?.section ?? null : inheritedSection;
    const semantic = paperChunkSchema.parse(chunk.semantic ?? {paperId: input.id,
      parseId: typeof metadata.parseId === 'string' ? metadata.parseId : null,
      sourceHash,
      blockId: id, sectionPath: section?.split(' / ') ?? [], semanticRole: scientificRole(section),
      blockKind: 'paragraph', relatedBlockIds: []});
    if (semantic.table) assertPaperTable(semantic.table, semantic.blockId, chunk.locator ?? '');
    if (semantic.equation) assertPaperEquationBlock({id: semantic.blockId, kind: semantic.blockKind,
      locator: chunk.locator ?? '', equation: semantic.equation});
    if (semantic.visual) assertPaperVisualBlock({id: semantic.blockId, kind: semantic.blockKind,
      locator: chunk.locator ?? '', visual: semantic.visual});
    // Empty scientific objects have metadata/geometry, but no original text interval.
    const needsChildren = spans.length > 1 || policy !== undefined && spans.some(span =>
      span.start !== 0 || span.end !== chunk.content.length || span.section !== section);
    parents.push({id, index, retrieval: !needsChildren && policy?.length !== 0 && Boolean(chunk.content.trim()),
      content: chunk.content, locator: chunk.locator, semantic,
      structure: chunk.content.length ? {parentId: null, start: 0, end: chunk.content.length, section} : null});
    const {knowledgeSpans: _policy, sectionIds, ...childSemantic} = semantic;
    if (needsChildren) for (const span of spans) {
      const content = chunk.content.slice(span.start, span.end);
      if (!content.trim()) continue;
      const index = childIndex++;
      const sameSection = span.section === section;
      const inferredRole = scientificRole(span.section);
      children.push({id: `${input.id}:chunk:${index}`, index, retrieval: true, content, locator: spanLocator(chunk.locator, span),
        structure: {parentId: id, start: span.start, end: span.end, section: span.section},
        semantic: {...childSemantic, sectionPath: sameSection ? semantic.sectionPath : span.section?.split(' / ').slice(0, 12) ?? [],
          ...(sameSection && sectionIds !== undefined ? {sectionIds} : {}),
          semanticRole: sameSection || (parsed === undefined && inferredRole === 'unknown') ? semantic.semanticRole : inferredRole}});
    }
  }
  // Preserve original parent IDs for annotation and historical evidence; only children are retrieved.
  return [...parents, ...children];
}

export function knowledgeEmbeddingInput(title: string, section: string | null, role: string, content: string,
  budgets = new Map<string, string>()): string {
  const budget = (text: string): string => {
    const cached = budgets.get(text);
    if (cached !== undefined) return cached;
    let value = [...text].slice(0, 400).join('');
    while (chunkTokenCount(value) > 128) value = [...value].slice(0, Math.floor([...value].length * 0.75)).join('');
    budgets.set(text, value);
    return value;
  };
  return `Document: ${budget(title)}\nRole: ${role}\n${section ? `Section: ${budget(section)}\n` : ''}Text:\n${content}`;
}

export function knowledgeSourceEmbeddingInputs(input: KnowledgeSourceWrite,
  metadata: Record<string, unknown>): KnowledgeEmbeddingInput[] {
  const plan = planKnowledgeSource(input, metadata);
  const budgets = new Map<string, string>();
  return plan.filter(chunk => chunk.retrieval).map(chunk => ({
    id: chunk.id, content: chunk.content, contentHash: researchContentHash(chunk.content), inputVersion: knowledgeChunkVersion,
    embeddingInput: knowledgeEmbeddingInput(input.title, chunk.structure?.section ?? null, chunk.semantic.semanticRole, chunk.content, budgets)
  }));
}
