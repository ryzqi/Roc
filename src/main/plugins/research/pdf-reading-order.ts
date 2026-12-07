import type {PdfBox} from './pdf-native-text';

export type PositionedBlock = {id: string; bbox: PdfBox | null};
type Located = PositionedBlock & {bbox: PdfBox};
const centerY = (box: PdfBox): number => (box[1] + box[3]) / 2;

type Extent = {count: number; top: number; bottom: number};
type Edge = {x: number; starts: Extent; ends: Extent};
const emptyExtent = (): Extent => ({count: 0, top: Infinity, bottom: -Infinity});
function extend(target: Extent, count: number, top: number, bottom: number): void {
  target.count += count;
  target.top = Math.min(target.top, top);
  target.bottom = Math.max(target.bottom, bottom);
}

/** Sweep the distinct endpoints once, preserving the old per-gap counts and vertical extents. */
function findColumnSplit(blocks: Located[], pageWidth: number, compare: () => void): number | null {
  if (blocks.length < 4) return null;
  const byX = new Map<number, Edge>();
  const edgeAt = (x: number): Edge => {
    let edge = byX.get(x);
    if (edge === undefined) {
      edge = {x, starts: emptyExtent(), ends: emptyExtent()};
      byX.set(x, edge);
    }
    return edge;
  };
  for (const {bbox: [left, top, right, bottom]} of blocks) {
    compare();
    extend(edgeAt(left).starts, 1, top, bottom);
    extend(edgeAt(right).ends, 1, top, bottom);
  }
  const edges = [...byX.values()].sort((a, b) => {compare(); return a.x - b.x;});
  for (let i = edges.length - 2; i >= 0; i--) {
    const right = edges[i + 1]!.starts;
    extend(edges[i]!.starts, right.count, right.top, right.bottom);
  }
  const left = emptyExtent();
  let split: number | null = null, bestScore = 0;
  for (let i = 1; i < edges.length; i++) {
    const before = edges[i - 1]!, after = edges[i]!, right = after.starts, gap = after.x - before.x;
    extend(left, before.ends.count, before.ends.top, before.ends.bottom);
    if (gap < pageWidth * 0.025) continue;
    const crossing = blocks.length - left.count - right.count;
    if (left.count < 2 || right.count < 2 || crossing > blocks.length * 0.35 ||
        Math.min(left.bottom, right.bottom) <= Math.max(left.top, right.top)) continue;
    const score = Math.min(left.count, right.count) * gap / (crossing + 1);
    if (score > bestScore) {split = (before.x + after.x) / 2; bestScore = score;}
  }
  return split;
}

function firstBand(boundaries: number[], y: number, compare: () => void): number {
  let low = 0, high = boundaries.length;
  while (low < high) {
    compare();
    const middle = low + Math.floor((high - low) / 2);
    if (y < boundaries[middle]!) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** Spatial columns within bands separated by spanning blocks. Array order is only a tie break. */
export function orderPdfBlocks<T extends PositionedBlock>(blocks: T[], pageWidth: number,
  compare: () => void = () => {}): {blocks: T[]; warnings: string[]} {
  const located: (T & Located)[] = [], unlocated: T[] = [];
  for (const block of blocks) {
    if (block.bbox === null) unlocated.push(block);
    else located.push(block as T & Located);
  }
  const warnings = unlocated.length ? ['native_geometry_unavailable'] : [];
  const split = findColumnSplit(located, pageWidth, compare);
  located.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0] || a.id.localeCompare(b.id));
  if (split === null) return {blocks: [...located, ...unlocated], warnings};

  const isSpanning = (block: Located) => block.bbox[0] < split && block.bbox[2] > split;
  const spanning = located.filter(isSpanning);
  let maxCenter = -Infinity;
  // Top order and center order differ for overlapping/tall headings. The old
  // scan gives each column item to the first heading with a strictly higher center.
  const boundaries = spanning.map(block => (maxCenter = Math.max(maxCenter, centerY(block.bbox))));
  const left = new Map<number, T[]>(), right = new Map<number, T[]>();
  for (const block of located) {
    if (isSpanning(block)) continue;
    const band = firstBand(boundaries, centerY(block.bbox), compare);
    const side = block.bbox[2] <= split ? left : right;
    const items = side.get(band);
    if (items) items.push(block);
    else side.set(band, [block]);
  }
  const ordered: T[] = [];
  for (let i = 0; i <= spanning.length; i++) {
    for (const block of left.get(i) ?? []) ordered.push(block);
    for (const block of right.get(i) ?? []) ordered.push(block);
    if (i < spanning.length) ordered.push(spanning[i]!);
  }
  for (const block of unlocated) ordered.push(block);
  return {blocks: ordered, warnings};
}
