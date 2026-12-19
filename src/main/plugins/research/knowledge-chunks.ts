import {Tiktoken} from 'js-tiktoken/lite';
import ranks from 'js-tiktoken/ranks/cl100k_base';
import {paperHeading} from './paper-ir';

export const knowledgeChunkVersion = 'roc-paper-cl100k-4';
export const knowledgeChunkTokens = 512;
let tokenizer: Tiktoken | undefined;
export function chunkTokenCount(text: string): number {
  return (tokenizer ??= new Tiktoken(ranks)).encode(text, [], []).length;
}

export type TextSpan = {start: number; end: number; section: string | null};

/** Exact UTF-16 spans. Paragraph/heading boundaries are preferred; long lines remain bounded.
 * cl100k is a reproducible indexing budget, not a promise about every provider's tokenizer. */
export function structuredSpans(text: string, inheritedSection: string | null = null,
  headingPolicy: 'infer' | 'preserve' = 'infer'): TextSpan[] {
  const boundaries = new Set<number>([text.length]);
  const headings = new Map<number, string>();
  const hierarchy: string[] = inheritedSection?.split(' / ') ?? [];
  const descriptors = new Map<number, {level: number; title: string}>();
  const breaks = headingPolicy === 'infer'
    ? /^([ \t]*#{1,6})[ \t]+([^\r\n]+)|\\(subsubsection|subsection|section)\{([^}]+)\}|(?:\r?\n|\r)[ \t]*(?:\r?\n|\r)/gmu
    : /(?:\r?\n|\r)[ \t]*(?:\r?\n|\r)/gu;
  for (const match of text.matchAll(breaks)) {
    if (match[1] || match[3]) {
      const level = match[1] ? match[1].trim().length : ({section: 1, subsection: 2, subsubsection: 3}[match[3]!] ?? 1);
      descriptors.set(match.index, {level, title: (match[2] ?? match[4]!).trim()});
      boundaries.add(match.index);
    } else boundaries.add(match.index + match[0].length);
  }
  // Only unstructured content needs heading inference. A parsed section or
  // exact content-plan range must not be relabelled from prose/list markers.
  if (headingPolicy === 'infer') for (const match of text.matchAll(/^[^\r\n]+/gmu)) {
    const heading = paperHeading(match[0]);
    if (!heading) continue;
    descriptors.set(match.index, {level: heading.level, title: match[0].trim()});
    boundaries.add(match.index);
  }
  for (const [index, heading] of [...descriptors].sort(([a],[b]) => a-b)) {
    hierarchy.length = Math.min(hierarchy.length, heading.level - 1);
    hierarchy[heading.level - 1] = heading.title;
    headings.set(index, hierarchy.filter(Boolean).join(' / ').slice(0, 2000));
  }
  const points = [...boundaries].sort((a, b) => a - b);
  const spans: TextSpan[] = [];
  const headingPoints = [...headings.keys()];
  let start = 0, section = inheritedSection, boundaryIndex = 0, headingIndex = 0;
  while (start < text.length) {
    section = headings.get(start) ?? section;
    while (points[boundaryIndex]! <= start) boundaryIndex++;
    let end = Math.min(start + 2000, text.length);
    while (headingPoints[headingIndex] !== undefined && headingPoints[headingIndex]! <= start) headingIndex++;
    const nextHeading = headingPoints[headingIndex];
    if (nextHeading !== undefined) end = Math.min(end, nextHeading);
    const safeEnd = (value: number): number => value < text.length && /[\uD800-\uDBFF]/u.test(text[value - 1]!) ? value - 1 : value;
    end = safeEnd(end);
    const probeEnd = safeEnd(Math.min(start + 512, end));
    if (probeEnd < end && chunkTokenCount(text.slice(start, probeEnd)) > 160) end = probeEnd;
    while (chunkTokenCount(text.slice(start, end)) > knowledgeChunkTokens) end = safeEnd(start + Math.floor((end - start) * 0.75));
    // Prefer a whole paragraph when it fits; no decode/re-encode can alter original characters.
    let preferred = end;
    for (let i = boundaryIndex; points[i] !== undefined && points[i]! <= end; i++) preferred = points[i]!;
    if (preferred > start) end = preferred;
    spans.push({start, end, section});
    start = end;
  }
  return spans;
}

export function spanLocator(locator: string | null, span: Pick<TextSpan, 'start' | 'end'>): string {
  return `${locator ?? 'text'}; UTF-16 ${span.start + 1}-${span.end}`;
}
