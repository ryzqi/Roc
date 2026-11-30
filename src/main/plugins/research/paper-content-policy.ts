import {isPageMargin, type ResearchBlockReading} from '../../../shared/schemas/research-document-reading';
import type {PaperIRV2} from '../../../shared/schemas/research-paper-ir-v2';
import type {ScholarlyEnrichment} from '../../../shared/schemas/research-scholarly-parser';
import type {PaperStructure} from '../../../shared/schemas/research-paper-structure';

type Span = {start: number; end: number};
type Block = {id: string; kind: string; text: string; label?: string; reading?: ResearchBlockReading};
export type PaperContentSpan = Span & {sectionIds: string[]};
type Heading = {id: string; parentId: string | null; start: number; title: string; category: string};

const marginLabel = /^(?:page[ _-]?(?:header|footer|number)|running[ _-]?(?:header|footer)|header|footer)$/iu;
const decorationLabel = /^(?:logo|icon|decorative|decoration|watermark|ornament)$/iu;
const backMatter = /^(?:acknowledg(?:e)?ments?|funding(?: information)?|conflicts? of interest|competing interests|author contributions|致谢|利益冲突|作者贡献)$/iu;

function headingExcluded(heading: Heading): boolean {
  const title = heading.title.trim().replace(/^#{1,6}\s+|^(?:\d+(?:\.\d+)*[.)]?|[A-Z][.)])\s+/u, '').trim();
  return heading.category === 'references' || backMatter.test(title);
}

export function paperContentPlan(blocks: readonly Block[], structure: PaperStructure,
  referenceSpans: ReadonlyMap<string, Span[]> = new Map()): Map<string, {include: boolean; spans: PaperContentSpan[]}> {
  const sections = new Map(structure.sections.map(section => [section.id, section]));
  const headings = new Map<string, Heading[]>();
  for (const section of structure.sections) {
    const list = headings.get(section.blockId) ?? [];
    list.push(section);
    headings.set(section.blockId, list);
  }
  const path = (section: Heading): string[] => {
    const ids = [section.id];
    let parentId = section.parentId;
    while (parentId !== null) {
      const parent = sections.get(parentId)!;
      ids.unshift(parent.id);
      parentId = parent.parentId;
    }
    return ids;
  };
  const annotations = new Map(structure.blocks.map(block => [block.blockId, block.sectionIds]));
  let excludedSection = false;
  return new Map(blocks.map(block => {
    const spans: PaperContentSpan[] = [];
    if (isPageMargin(block.reading?.role) || marginLabel.test(block.label ?? '') || decorationLabel.test(block.label ?? '')) {
      return [block.id, {include: false, spans}];
    }
    const transitions = headings.get(block.id) ?? [];
    const excluded = (referenceSpans.get(block.id) ?? []).toSorted((a, b) => a.start - b.start);
    let sectionIds = annotations.get(block.id) ?? [];
    let start = 0;
    let include = !excludedSection;
    const keep = (from: number, to: number) => {
      if (to > from) spans.push({start: from, end: to, sectionIds});
    };
    const append = (end: number) => {
      if (excludedSection || end <= start) return;
      let cursor = start;
      for (const span of excluded) {
        if (span.end <= cursor) continue;
        if (span.start >= end) break;
        keep(cursor, span.start);
        cursor = Math.min(end, span.end);
      }
      keep(cursor, end);
    };
    for (const heading of transitions) {
      append(heading.start);
      start = heading.start;
      if (headingExcluded(heading)) excludedSection = true;
      else if (heading.category !== 'unknown' || block.kind === 'heading' &&
          !/^\s*(?:\[\d+\]|\d+[.)]\s|\p{L}+ et al\.)/iu.test(block.text)) excludedSection = false;
      if (!excludedSection) sectionIds = path(heading).filter(id => !headingExcluded(sections.get(id)!));
      include ||= !excludedSection;
    }
    append(block.text.length);
    return [block.id, {include: include && (!block.text.length || spans.some(span => block.text.slice(span.start, span.end).trim())), spans}];
  }));
}

export function irContentPlan(ir: PaperIRV2) {
  const referenceSpans = new Map<string, Span[]>();
  for (const ref of ir.references) {
    if (ref.origin !== 'grobid-matched' || !ref.sourceLocator.textSpan) continue;
    const spans = referenceSpans.get(ref.blockId) ?? [];
    spans.push(ref.sourceLocator.textSpan);
    referenceSpans.set(ref.blockId, spans);
  }
  const plan = paperContentPlan(ir.blocks.map(block => ({...block, id: block.blockId})), ir.structure, referenceSpans);
  const sectionIds = new Map(ir.sections.map(section => [section.originalId, section.id]));
  for (const entry of plan.values()) for (const span of entry.spans) {
    span.sectionIds = span.sectionIds.map(id => sectionIds.get(id)!);
  }
  return plan;
}

export function containsPaperSpan(plan: ReturnType<typeof paperContentPlan>, blockId: string, span: Span): boolean {
  let cursor = span.start;
  for (const source of plan.get(blockId)?.spans ?? []) {
    if (source.end <= cursor) continue;
    if (source.start > cursor) return false;
    cursor = source.end;
    if (cursor >= span.end) return span.end > span.start;
  }
  return false;
}

export function scholarlyReferenceSpans(enrichment?: ScholarlyEnrichment): Map<string, Span[]> {
  const result = new Map<string, Span[]>();
  for (const reference of enrichment?.resolutions ?? []) {
    if (reference.kind !== 'reference' || reference.status !== 'matched') continue;
    const spans = result.get(reference.blockId!) ?? [];
    spans.push({start: reference.start!, end: reference.end!});
    result.set(reference.blockId!, spans);
  }
  return result;
}
