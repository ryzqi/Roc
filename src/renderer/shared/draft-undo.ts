const equal = (a: unknown, b: unknown): boolean => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function identity(a: unknown, b: unknown): boolean {
  if (equal(a, b)) return true;
  if (!object(a) || !object(b)) return false;
  // A metric may appear at several manuscript or figure locations. Match the
  // location contract, so restoring one does not replace or suppress another.
  if (typeof a.claimId === 'string' && typeof a.start === 'number' && typeof a.end === 'number') {
    return a.claimId === b.claimId && a.start === b.start && a.end === b.end;
  }
  if (typeof a.markName === 'string' && typeof a.channel === 'string' && Array.isArray(a.scenePath)) {
    return a.markName === b.markName && a.channel === b.channel && equal(a.scenePath, b.scenePath);
  }
  for (const key of ['key', 'id', 'hitId', 'commentId', 'path', 'studyId']) {
    // Stable draft keys take precedence over editable, possibly repeated IDs.
    if (typeof a[key] === 'string' && a[key] !== '') return a[key] === b[key];
  }
  return false;
}

/** Restore only the removed draft data; preserve subsequent edits and newly added rows. */
export function restoreDraftRemoval<T>(current: T, before: T, after: T): T {
  if (equal(before, after)) return current;
  if (equal(current, after)) return before;
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(current)) {
    if (before.length === after.length) {
      return current.map((item, index) => {
        const at = after.findIndex(value => identity(value, item));
        const position = at >= 0 ? at : current.length === after.length ? index : -1;
        return position < 0 ? item : restoreDraftRemoval(item, before[position], after[position]);
      }) as T;
    }
    // Removal keeps the order of retained entries. Track occurrences, including repeated strings.
    const retained = new Set<number>();
    let cursor = 0;
    for (const value of after) {
      const index = before.findIndex((candidate, at) => at >= cursor && identity(candidate, value));
      if (index >= 0) {retained.add(index); cursor = index + 1;}
    }
    const result = [...current];
    const restored = new Map<unknown, number>();
    for (let index = 0; index < before.length; index++) {
      if (retained.has(index)) continue;
      const removed = before[index];
      if (object(removed) && result.some(value => identity(value, removed))) continue;
      if (!object(removed)) {
        const alreadyAdded = current.filter(value => equal(value, removed)).length - after.filter(value => equal(value, removed)).length;
        const occurrence = (restored.get(removed) ?? 0) + 1;
        restored.set(removed, occurrence);
        if (occurrence <= alreadyAdded) continue;
      }
      const following = before.slice(index + 1).find((_, offset) => retained.has(index + 1 + offset));
      const next = following === undefined ? -1 : result.findIndex(value => identity(value, following));
      result.splice(next >= 0 ? next : Math.min(index, result.length), 0, removed);
    }
    return result as T;
  }
  if (object(before) && object(after) && object(current)) {
    const result: Record<string, unknown> = {...current};
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(after, key)) {
        if (!Object.hasOwn(current, key)) result[key] = before[key];
      } else if (Object.hasOwn(current, key)) result[key] = restoreDraftRemoval(current[key], before[key], after[key]);
    }
    return result as T;
  }
  // A subsequently edited scalar wins over the old inverse patch.
  return current;
}
