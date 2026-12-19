import {z} from 'zod';
import type {RunCapabilityManifestToolV1} from '../../../../shared/types';
import type {ToolGroup} from './groups';
import {TOOL_GROUP_ID_LIMIT} from './surface';

export const LIST_TOOL_GROUPS = 'list';
export const TOOL_GROUP_LIST_PAGE_SIZE = 3;
const LABEL_LIMIT = 32;
const QUERY_LIMIT = 96;
const SEARCH_LABEL_LIMIT = 256;
const providerName = /^[A-Za-z0-9_-]{1,64}$/u;

/** Portable, stable schema. The current bound allowlist is checked at dispatch;
 * no provider-specific search API or growing enum is placed in every request. */
export const selectToolGroupSchema = z.object({
  group: z.string().min(1).max(TOOL_GROUP_ID_LIMIT).describe('Exact group ID (not a tool name), or "list" to browse without switching. Use "conversation" for core only.'),
  query: z.string().max(QUERY_LIMIT).optional().describe('Only for "list": short keywords from a group, service, or tool name, e.g. "paper lookup". Omit to see all groups.'),
  offset: z.int().nonnegative().optional().describe('Only for "list": pass the returned nextOffset with the same query. Omit for the first page.')
}).strict();

type ToolContracts = ReadonlyMap<string, RunCapabilityManifestToolV1>;
type ToolGroupBrowseInput = {query?: string; offset?: number};

export function browseToolGroups(groups: readonly ToolGroup[], contracts: ToolContracts, input: ToolGroupBrowseInput) {
  const query = searchText(input.query ?? '');
  const offset = input.offset ?? 0;
  const eligible = groups.filter(group => group.names.length !== 0 || group.id === 'conversation');
  const terms = query.split(' ');
  // Prefer exact group and callable identities. Keywords can span a service and
  // one tool, but not unrelated tools on the same page. Keep order for ties.
  const matches = !query ? eligible : eligible.map(group => ({
    group, rank: matchRank(group, contracts, query, terms)
  })).filter(item => item.rank > 0).sort((a, b) => b.rank - a.rank).map(item => item.group);
  const next = offset + TOOL_GROUP_LIST_PAGE_SIZE;
  return {
    selectionChanged: false,
    referenceOnly: true,
    groups: matches.slice(offset, next).map(group => ({
      group: group.id, purpose: group.purpose,
      ...(group.serviceId === undefined ? {} : {service: referenceLabel(group.serviceId)}),
      tools: groupToolReferences(group, contracts)
    })),
    nextOffset: next < matches.length ? next : null,
    note: offset > 0 && offset >= matches.length ? 'Offset no longer matches; start at offset 0.'
      : matches.length === 0 ? 'No matching authorized extension. Try a shorter query or omit it.'
        : 'Select a returned group ID to expose its tools on the next model turn.'
  };
}

function matchRank(group: ToolGroup, contracts: ToolContracts, query: string, terms: readonly string[]): number {
  const id = searchText(group.id);
  const service = searchText(group.serviceId ?? '');
  if (query === id) return 5;
  const names = group.names.flatMap(name => [name, contracts.get(name)?.mcpContract?.remoteToolName ?? ''])
    .map(searchText).filter(Boolean);
  if (names.includes(query)) return 4;
  if (query === service) return 3;
  const groupFields = [id, service, searchText(group.purpose)];
  if ([...groupFields, ...names].some(field => field.includes(query))) return 2;
  const missing = terms.filter(term => !groupFields.some(field => field.includes(term)));
  return missing.length === 0 || names.some(name => missing.every(term => name.includes(term))) ? 1 : 0;
}

/** Remote identifiers are inert, bounded labels. Do not send remote descriptions,
 * raw server commands/URLs, or an unregistered name as a callable. */
export function groupToolReferences(group: ToolGroup, contracts: ToolContracts) {
  return group.names.map(name => {
    const label = contracts.get(name)?.mcpContract?.remoteToolName;
    return {
      ...(providerName.test(name) ? {name} : {}),
      ...(label !== undefined || !providerName.test(name) ? {label: referenceLabel(label ?? name)} : {})
    };
  });
}

function referenceLabel(value: string): string {
  return Array.from(value.slice(0, SEARCH_LABEL_LIMIT).replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_')).slice(0, LABEL_LIMIT).join('');
}

function searchText(value: string): string {
  return value.slice(0, SEARCH_LABEL_LIMIT).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}
