import type {RunCapabilityManifestToolV1} from '../../../../shared/types';
import {TOOL_GROUPS, PLAN_TOOL_GROUPS, type ToolGroup} from './groups';

/** Stable read/clarification primitives. Writes and execution remain explicit extensions.
 * Membership is never an authorization grant. */
export const CORE_TOOL_NAMES = Object.freeze([
  'read_file', 'ls', 'glob', 'grep', 'ask_user', 'select_tools'
] as const);
export const TOOL_SURFACE_VERSION = 3;
export const TOOL_EXTENSION_PAGE_SIZE = 7;
export const TOOL_SURFACE_MAX_TOOLS = CORE_TOOL_NAMES.length + TOOL_EXTENSION_PAGE_SIZE;

const coreNames: ReadonlySet<string> = new Set(CORE_TOOL_NAMES);
export const isCoreToolName = (name: string): boolean => coreNames.has(name);

/** Deterministic paging keeps even large MCP servers out of the ambient schema set.
 * Runtime schemas, execution scopes, role and Plan policy are resolved before this projection.
 * No descriptions, prompts, tool results or model-provided intent can grow authority here.
 */
export function buildToolSurface(input: {
  contracts: readonly RunCapabilityManifestToolV1[];
  present: ReadonlySet<string>;
  plan: boolean;
}): {core: readonly string[]; groups: ToolGroup[]} {
  const present = (name: string) => input.present.has(name);
  const core = CORE_TOOL_NAMES.filter(name => present(name) && input.contracts.some(contract =>
    contract.modelVisibleName === name && contract.canonicalIdentity === `builtin:${name}` &&
    contract.provenance.kind === 'builtin' && contract.effectClass === 'none'));
  const covered = new Set<string>([...core, ...TOOL_GROUPS.flatMap(group => [...group.names])]);
  const groups: ToolGroup[] = [];
  for (const definition of TOOL_GROUPS) {
    if (input.plan && !PLAN_TOOL_GROUPS.has(definition.id)) continue;
    const anchors: readonly string[] = 'anchors' in definition ? definition.anchors : definition.names;
    if (definition.id !== 'conversation' && !anchors.some(name => name !== 'ask_user' && present(name))) continue;
    const names = definition.names.filter(name => present(name) && !coreNames.has(name));
    names.forEach(name => covered.add(name));
    // Existing group identifiers remain valid for callers; basic filesystem groups now
    // select an empty extension instead of hiding all the other workspace primitives.
    groups.push(...pages(definition.id, names, false, definition.purpose));
  }
  const servers = [...new Set(input.contracts.flatMap(contract =>
    contract.provenance.kind === 'mcp' && present(contract.modelVisibleName) ? [contract.provenance.serverId] : []))].sort();
  for (const serverId of servers) {
    const names = input.contracts.filter(contract => contract.provenance.kind === 'mcp' &&
      contract.provenance.serverId === serverId && present(contract.modelVisibleName)).map(contract => contract.modelVisibleName).sort();
    names.forEach(name => covered.add(name));
    groups.push(...pages(`mcp:${serverId}`, names, true, 'Use this authorized MCP service'));
  }
  // A registered extension must not become unreachable merely because its developer
  // did not edit a central list. This is explicit discovery, never implicit dispatch.
  const other = [...input.present].filter(name => !covered.has(name)).sort();
  if (other.length) groups.push(...pages('extensions', other, false, 'Use other authorized runtime extensions'));
  if (groups.length === 0 && core.length > 0) groups.push({id: 'conversation', names: [], mcp: false, purpose: 'Use core workspace tools'});
  return {core, groups};
}

function pages(id: string, names: readonly string[], mcp: boolean, purpose: string): ToolGroup[] {
  const sorted = [...names].sort();
  const hint = (page: readonly string[]) => `${purpose}; tool names: ${JSON.stringify(page.map(name => name.length > 80 ? `${name.slice(0, 77)}...` : name))}`;
  if (sorted.length <= TOOL_EXTENSION_PAGE_SIZE) return [{id, names: sorted, mcp, purpose: sorted.length ? hint(sorted) : purpose}];
  return Array.from({length: Math.ceil(sorted.length / TOOL_EXTENSION_PAGE_SIZE)}, (_, index) => ({
    id: `${id}:page:${index + 1}`, names: sorted.slice(index * TOOL_EXTENSION_PAGE_SIZE, (index + 1) * TOOL_EXTENSION_PAGE_SIZE),
    mcp, purpose: `${hint(sorted.slice(index * TOOL_EXTENSION_PAGE_SIZE, (index + 1) * TOOL_EXTENSION_PAGE_SIZE))} (page ${index + 1}/${Math.ceil(sorted.length / TOOL_EXTENSION_PAGE_SIZE)})`
  }));
}

/** Stable core prefix improves cache reuse without keeping an unselected extension. */
export function orderToolSurface<T extends {name: string}>(tools: readonly T[]): T[] {
  const rank = (name: string) => {
    const index = CORE_TOOL_NAMES.findIndex(candidate => candidate === name);
    return index === -1 ? CORE_TOOL_NAMES.length : index;
  };
  return [...tools].sort((left, right) => rank(left.name) - rank(right.name) ||
    (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}
