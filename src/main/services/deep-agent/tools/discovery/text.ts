import type { ToolCatalog, ToolDescriptor } from '../catalog';
import { compareCatalogStrings } from '../catalog/schema';
import type { ToolDiscoveryConstraints } from './types';

export const MAX_TOOL_SEARCH_TOP_K = 50;

export function normalizeSearchText(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

/** ICU-independent Han unigrams/bigrams plus Unicode words; stable across process locales. */
export function tokenizeToolQuery(text: string): string[] {
  const normalized = normalizeSearchText(text.replace(/([a-z])([A-Z])/gu, '$1 $2').replace(/(\p{Script=Han}+)/gu, ' $1 '));
  const tokens: string[] = [];
  for (const match of normalized.matchAll(/\p{Script=Han}+|[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    if (/^\p{Script=Han}/u.test(word)) {
      const characters = [...word];
      tokens.push(...characters);
      for (let i = 1; i < characters.length; i++) tokens.push(characters[i - 1] + characters[i]);
    } else tokens.push(word);
  }
  return tokens;
}

export function mentionsExact(query: string, name: string): boolean {
  const needle = normalizeSearchText(name);
  if (!needle) return false;
  if (query === needle) return true;
  let start = query.indexOf(needle);
  while (start >= 0) {
    const before = [...query.slice(0, start)].at(-1) ?? '';
    const after = [...query.slice(start + needle.length)][0] ?? '';
    const identifier = /[\p{L}\p{N}_:.-]/u;
    const boundary = (character: string): boolean => !identifier.test(character) || /\p{Script=Han}/u.test(character);
    // Han phrases have no whitespace word boundaries; Latin identifiers must be whole.
    if ((/\p{Script=Han}/u.test(needle[0]) || boundary(before)) &&
      (/\p{Script=Han}/u.test(needle.at(-1)!) || boundary(after))) return true;
    start = query.indexOf(needle, start + 1);
  }
  return false;
}

export function toolSearchText(tool: ToolDescriptor): string {
  return [tool.id, tool.name, tool.modelVisibleName, ...tool.aliases, tool.domain,
    ...tool.taskTags, tool.description].join('\n');
}

export function validateConstraints(constraints: ToolDiscoveryConstraints): void {
  if (!Array.isArray(constraints.allowedCanonicalIds) ||
    !constraints.allowedCanonicalIds.every(id => typeof id === 'string' && id.trim().length > 0) ||
    !['main', 'subagent'].includes(constraints.executionScope)) throw new Error('tool_discovery_constraints_invalid');
  for (const list of [constraints.effects, constraints.domains, constraints.resourceScopes]) {
    if (list !== undefined && (!Array.isArray(list) || !list.every(value => typeof value === 'string' && value.length > 0))) {
      throw new Error('tool_discovery_constraints_invalid');
    }
  }
}

export function matchesConstraints(tool: ToolDescriptor, constraints: ToolDiscoveryConstraints): boolean {
  return constraints.allowedCanonicalIds.includes(tool.id) && tool.executionScopes.includes(constraints.executionScope) &&
    (constraints.effects === undefined || constraints.effects.includes(tool.effectClass)) &&
    (constraints.domains === undefined || constraints.domains.includes(tool.domain)) &&
    (constraints.resourceScopes === undefined || constraints.resourceScopes.includes(tool.resourceScope));
}

export function filteredTools(catalog: ToolCatalog, constraints: ToolDiscoveryConstraints): ToolDescriptor[] {
  validateConstraints(constraints);
  return catalog.descriptors.filter(tool => matchesConstraints(tool, constraints))
    .sort((a, b) => compareCatalogStrings(a.id, b.id));
}

export function boundedTopK(value: number | undefined, maximum = MAX_TOOL_SEARCH_TOP_K): number {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new Error('tool_discovery_top_k_invalid');
  return Math.min(value ?? 5, maximum);
}

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function abortError(): Error {
  const error = new Error('tool_discovery_aborted');
  error.name = 'AbortError';
  return error;
}

/** Also settles promptly when an adapter ignores AbortSignal. */
export async function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(abortError());
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
