import {isPageMargin} from '../../../shared/schemas/research-document-reading';
import type {PaperIRV2} from '../../../shared/schemas/research-paper-ir-v2';
import type {ResearchSourceLocator} from '../../../shared/schemas/research-source-locator';
import type {PaperBlockSemantic} from '../../../shared/schemas/research-paper-structure';
import {containsPaperSpan, irContentPlan} from './paper-content-policy';
import {researchContentHash} from './research-files';
import {chunkTokenCount} from './knowledge-chunks';
import {validatePaperIR} from './paper-ir-validation';
import {createScientificChunkSerializer, type ScientificChunkType, type ScientificSelection, type ScientificTextSource} from './scientific-text-serializer';

export const scientificChunkVersion = 'roc-scientific-chunks/2';
export const scientificChunkDefaults = {paragraphTokens: 450, tableTokens: 450, algorithmTokens: 450} as const;
export type ScientificChunkPolicy = {paragraphTokens: number; tableTokens: number; algorithmTokens: number};
export type ScientificChunk = {
  id: string; paperId: string; documentId: string; parseId: string; objectId: string; parentId: string | null;
  chunkType: ScientificChunkType; chunkVersion: string; policyHash: string; selection: ScientificSelection;
  sectionPath: string[]; semantic: PaperBlockSemantic; content: string; contentHash: string;
  embeddingText: string; inputVersion: string; embeddingTextHash: string;
  sourceLocator: ResearchSourceLocator; sources: ScientificTextSource[];
  relationIds: string[]; retrieval: boolean; oversized: boolean;
};
function safeEnd(text: string, end: number): number {
  return end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1] ?? '') ? end - 1 : end;
}
/** Exact half-open UTF-16 intervals; no tokenizer decode or whitespace rewrite. */
export function scientificTextSpans(text: string, tokens: number): Array<{start: number; end: number}> {
  if (!Number.isSafeInteger(tokens) || tokens < 16) throw new Error('research_scientific_budget_invalid');
  const paragraphs = [...text.matchAll(/\r?\n[ \t]*\r?\n/gu)].map(m => m.index + m[0].length);
  const sentences = [...text.matchAll(/(?:[.!?](?=\s)|[。！？])\s*/gu)].map(m => m.index + m[0].length);
  const spans = [];
  let paragraph = 0, sentence = 0;
  for (let start = 0; start < text.length;) {
    let end = safeEnd(text, Math.min(text.length, start + 2000));
    while (chunkTokenCount(text.slice(start, end)) > tokens) {
      end = safeEnd(text, start + Math.floor((end - start) * .75));
      if (end <= start) throw new Error('research_scientific_budget_invalid');
    }
    if (end < text.length) {
      while (paragraphs[paragraph] !== undefined && paragraphs[paragraph]! <= end) paragraph++;
      while (sentences[sentence] !== undefined && sentences[sentence]! <= end) sentence++;
      const boundary = paragraphs[paragraph - 1] ?? start;
      const sentenceEnd = sentences[sentence - 1] ?? start;
      if (boundary > start) end = boundary;
      else if (sentenceEnd > start + (end - start) / 2) end = sentenceEnd;
    }
    spans.push({start, end}); start = end;
  }
  return spans;
}
function groups<T>(items: readonly T[], text: (items: T[]) => string, budget: number): T[][] {
  const result: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    const next = [...current, item];
    if (current.length && chunkTokenCount(text(next)) > budget) {result.push(current); current = [item];}
    else current = next;
  }
  if (current.length) result.push(current);
  return result;
}
export function buildScientificChunks(input: PaperIRV2, overrides: Partial<ScientificChunkPolicy> = {}): ScientificChunk[] {
  const ir = validatePaperIR(input), policy = {...scientificChunkDefaults, ...overrides};
  for (const value of Object.values(policy)) if (!Number.isSafeInteger(value) || value < 16 || value > 8192) {
    throw new Error('research_scientific_budget_invalid');
  }
  const policyHash = researchContentHash(JSON.stringify(policy)), result: ScientificChunk[] = [];
  const plan = irContentPlan(ir);
  const serialize = createScientificChunkSerializer(ir, plan);
  const relations = new Map<string, string[]>();
  for (const relation of ir.relations) for (const id of new Set([relation.fromId, relation.toId])) {
    let ids = relations.get(id);
    if (!ids) relations.set(id, ids = []);
    ids.push(relation.id);
  }
  const blockMap = new Map(ir.blocks.map(b => [b.blockId, b]));
  const sectionMap = new Map(ir.sections.map(s => [s.id, s]));
  const path = (ids: readonly string[]) => ids.map(id => sectionMap.get(id)!.title);
  const add = (selection: ScientificSelection, locator: ResearchSourceLocator, parentId: string | null,
    sectionIds?: string[], retrieval = true): ScientificChunk => {
    const block = blockMap.get(locator.blockId)!;
    const sectionPath = path(sectionIds ?? block.sectionIds);
    const serialized = serialize(selection, sectionPath);
    const id = `scientific:${researchContentHash(JSON.stringify({version: scientificChunkVersion, policyHash,
      identity: ir.identity, selection, parentId}))}`;
    const budget = selection.type === 'table_row_group' ? policy.tableTokens :
      selection.type === 'algorithm' ? policy.algorithmTokens : policy.paragraphTokens;
    const chunk: ScientificChunk = {id, ...ir.identity, objectId: selection.objectId, parentId, chunkType: selection.type,
      chunkVersion: scientificChunkVersion, policyHash, selection, sectionPath, semantic: block.semantic,
      ...serialized, contentHash: researchContentHash(serialized.content), embeddingTextHash: researchContentHash(serialized.embeddingText),
      sourceLocator: {...locator, ...(selection.span ? {textSpan: selection.span} : {})},
      relationIds: [...relations.get(selection.objectId) ?? []],
      retrieval: retrieval && serialized.sources.some(s => s.text.trim()), oversized: chunkTokenCount(serialized.embeddingText) > budget};
    result.push(chunk); return chunk;
  };
  const algorithmBlocks = new Set(ir.algorithms.map(a => a.blockId));
  type Block = PaperIRV2['blocks'][number];
  type Part = {block: Block; start: number; end: number; sectionIds: string[]};
  let readingUnit: Part[] = [];
  const locatorFor = (part: Part) => part.block.sourceLocator;
  const flush = (): void => {
    const first = readingUnit[0];
    if (!first) return;
    const {block, start, end, sectionIds} = first;
    const selection = {objectId: block.id, type: 'paragraph' as const, span: {start, end},
      ...(readingUnit.length > 1 ? {parts: readingUnit.map(p => ({objectId: p.block.id, start: p.start, end: p.end}))} : {})};
    const parent = add(selection, locatorFor(first), null, sectionIds);
    if (parent.oversized) {
      // Fall back to exact, source-local children when the complete reading unit exceeds its budget.
      const children = readingUnit.flatMap(part => scientificTextSpans(part.block.text.slice(part.start, part.end),
        policy.paragraphTokens).map(span => ({part, span})));
      if (children.length > 1) {
        parent.retrieval = false;
        for (const {part, span} of children) add({objectId: part.block.id, type: 'paragraph',
          span: {start: part.start + span.start, end: part.start + span.end}}, locatorFor(part), parent.id, sectionIds);
      }
    }
    readingUnit = [];
  };
  for (const block of ir.blocks) {
    const entry = plan.get(block.blockId)!;
    if (!entry.include && isPageMargin(block.reading?.role)) continue;
    if (!['paragraph', 'heading'].includes(block.kind) || algorithmBlocks.has(block.blockId)) {flush(); continue;}
    if (!entry.include) {flush(); continue;}
    for (const part of entry.spans) {
      if (!block.text.slice(part.start, part.end).trim()) continue;
      const previous = readingUnit.at(-1);
      const sameSection = previous && previous.sectionIds.join('\0') === part.sectionIds.join('\0');
      const continuation = previous && previous.end === previous.block.text.length && part.start === 0 &&
        (previous.block.reading?.continuesTo === block.blockId && block.reading?.continuesFrom === previous.block.blockId ||
          continuesOnSamePage(previous.block, block));
      if (!sameSection || !continuation || readingUnit.length >= 32) flush();
      readingUnit.push({...part, block});
    }
  }
  flush();
  for (const table of ir.tables) {
    if (!plan.get(table.blockId)?.include) continue;
    const parent = add({objectId: table.id, type: 'table'}, table.sourceLocator, null);
    const rows = groups(table.data.rows.map(r => r.index), rows => serialize(
      {objectId: table.id, type: 'table_row_group', rows}, parent.sectionPath).embeddingText, policy.tableTokens);
    if (rows.length) {
      parent.retrieval = false;
      for (const selected of rows) add({objectId: table.id, type: 'table_row_group', rows: selected}, table.sourceLocator, parent.id);
    }
  }
  for (const figure of ir.figures) if (plan.get(figure.blockId)?.include) add({objectId: figure.id, type: 'figure'}, figure.sourceLocator, null);
  for (const equation of ir.equations) if (plan.get(equation.blockId)?.include) add({objectId: equation.id, type: 'equation'}, equation.sourceLocator, null);
  for (const algorithm of ir.algorithms) {
    if (!containsPaperSpan(plan, algorithm.blockId, {start: 0, end: algorithm.text.length})) continue;
    const parent = add({objectId: algorithm.id, type: 'algorithm'}, algorithm.sourceLocator, null);
    const steps = groups(algorithm.steps, items => items.map(s => s.text).join('\n'), policy.algorithmTokens);
    if (steps.length > 1) {
      parent.retrieval = false;
      for (const group of steps) add({objectId: algorithm.id, type: 'algorithm', steps: group.map(s => s.id)}, algorithm.sourceLocator, parent.id);
    }
  }
  const seenCaptions = new Set<string>();
  for (const visual of [...ir.figures.map(f => f.data), ...ir.tables.flatMap(t => t.visual ? [t.visual] : [])]) {
    if (!plan.get(visual.blockId)?.include) continue;
    for (const caption of visual.captions) {
      if (!containsPaperSpan(plan, caption.evidence.blockId, caption.evidence.textSpan)) continue;
      const block = blockMap.get(caption.evidence.blockId)!;
      const selection = {objectId: block.id, type: 'caption' as const, span: caption.evidence.textSpan};
      const key = JSON.stringify(selection);
      if (!seenCaptions.has(key)) {seenCaptions.add(key); add(selection, block.sourceLocator, null);}
    }
  }
  return result;
}

function continuesOnSamePage(left: PaperIRV2['blocks'][number], right: PaperIRV2['blocks'][number]): boolean {
  if (left.reading?.role !== 'body' || right.reading?.role !== 'body' ||
      !/[\p{L}\p{N},-]$/u.test(left.text.trimEnd()) || !/^\p{Ll}/u.test(right.text.trimStart())) return false;
  const a = left.sourceLocator.locations[0], b = right.sourceLocator.locations[0];
  if (!a?.bbox || !b?.bbox || a.page !== b.page ||
      a.coordinateOrigin !== 'TOPLEFT' || b.coordinateOrigin !== 'TOPLEFT') return false;
  const line = (a.bbox[3] - a.bbox[1]) / Math.max(1, left.text.split('\n').length);
  const gap = b.bbox[1] - a.bbox[3];
  return gap >= 0 && gap <= line * .7 && Math.abs(a.bbox[0] - b.bbox[0]) <= line &&
    b.bbox[0] < a.bbox[2];
}
