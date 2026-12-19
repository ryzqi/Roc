import {createHash} from 'node:crypto';
import type {RunCapabilityManifestToolV1} from '../../../../shared/types';
import {TOOL_GROUPS, PLAN_TOOL_GROUPS, type ToolGroup} from './groups';

/** Stable read/clarification primitives. Writes and execution remain explicit extensions.
 * Membership is never an authorization grant. */
export const CORE_TOOL_NAMES = Object.freeze([
  'read_file', 'ls', 'glob', 'grep', 'ask_user', 'select_tools'
] as const);
export const TOOL_SURFACE_VERSION = 4;
export const TOOL_EXTENSION_PAGE_SIZE = 7;
export const TOOL_SURFACE_MAX_TOOLS = CORE_TOOL_NAMES.length + TOOL_EXTENSION_PAGE_SIZE;
export const TOOL_GROUP_ID_LIMIT = 96;

const coreNames: ReadonlySet<string> = new Set(CORE_TOOL_NAMES);
export const isCoreToolName = (name: string): boolean => coreNames.has(name);

export type ToolSurface = {core: readonly string[]; groups: readonly ToolGroup[]};

/** Page membership follows frozen authority, not whichever definitions happen to be
 * registered on this turn. A missing tool cannot shift a different tool onto the selected page. */
export function buildToolSurface(input: {
  contracts: readonly RunCapabilityManifestToolV1[];
  authorized?: ReadonlySet<string>;
  present: ReadonlySet<string>;
  plan: boolean;
}): ToolSurface {
  const authorized = input.authorized ?? input.present;
  const present = (name: string) => authorized.has(name) && input.present.has(name);
  const contracts = new Map(input.contracts.map(contract => [contract.modelVisibleName, contract]));
  const core = CORE_TOOL_NAMES.filter(name => {
    const contract = contracts.get(name);
    return present(name) && contract?.canonicalIdentity === 'builtin:' + name &&
      contract.provenance.kind === 'builtin' && contract.effectClass === 'none';
  });
  const covered = new Set<string>([...CORE_TOOL_NAMES, ...TOOL_GROUPS.flatMap(group => [...group.names])]);
  const groups: ToolGroup[] = [];
  for (const definition of TOOL_GROUPS) {
    if (input.plan && !PLAN_TOOL_GROUPS.has(definition.id)) continue;
    const anchors: readonly string[] = 'anchors' in definition ? definition.anchors : definition.names;
    if (definition.id !== 'conversation' && !anchors.some(name => name !== 'ask_user' && present(name))) continue;
    const names = definition.names.filter(name => present(name) && !coreNames.has(name)).sort();
    // Keep the compatibility IDs for empty, core-only navigation groups.
    groups.push({id: definition.id, names, mcp: false, builtin: true, purpose: definition.purpose});
  }

  const servers = new Map<string, RunCapabilityManifestToolV1[]>();
  for (const contract of contracts.values()) {
    if (contract.provenance.kind !== 'mcp' || !authorized.has(contract.modelVisibleName)) continue;
    const server = contract.provenance.serverId;
    const tools = servers.get(server) ?? [];
    tools.push(contract);
    servers.set(server, tools);
    covered.add(contract.modelVisibleName);
  }
  for (const serverId of [...servers.keys()].sort()) {
    const names = servers.get(serverId)!.sort((left, right) =>
      compare(left.mcpContract?.remoteToolName ?? left.modelVisibleName, right.mcpContract?.remoteToolName ?? right.modelVisibleName) ||
      compare(left.modelVisibleName, right.modelVisibleName)).map(contract => contract.modelVisibleName);
    // Normal existing IDs still work. Unusual imported IDs must not become an
    // unbounded string or collide with the reserved ":page:" suffix.
    const safeId = /^[A-Za-z0-9._-]{1,64}$/u.test(serverId) ? serverId
      : '@' + createHash('sha256').update(JSON.stringify(serverId)).digest('hex').slice(0, 32);
    groups.push(...pages('mcp:' + safeId, names, present, {
      mcp: true, purpose: 'Use this authorized MCP service', serviceId: serverId
    }));
  }
  // Unmapped registered extensions are reachable explicitly, never auto-dispatched.
  const other = [...authorized].filter(name => !covered.has(name)).sort();
  groups.push(...pages('extensions', other, present, {mcp: false, purpose: 'Use other authorized runtime extensions'}));
  return {core, groups};
}

function pages(id: string, names: readonly string[], present: (name: string) => boolean, metadata: Omit<ToolGroup, 'id' | 'names'>): ToolGroup[] {
  const result: ToolGroup[] = [];
  for (let start = 0; start < names.length; start += TOOL_EXTENSION_PAGE_SIZE) {
    const page = names.slice(start, start + TOOL_EXTENSION_PAGE_SIZE).filter(present);
    if (page.length !== 0) result.push({
      ...metadata, id: names.length <= TOOL_EXTENSION_PAGE_SIZE ? id : id + ':page:' + (start / TOOL_EXTENSION_PAGE_SIZE + 1),
      names: page
    });
  }
  return result;
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Stable core prefix improves cache reuse without keeping an unselected extension. */
export function orderToolSurface<T extends {name: string}>(tools: readonly T[]): T[] {
  const rank = (name: string) => {
    const index = CORE_TOOL_NAMES.findIndex(candidate => candidate === name);
    return index === -1 ? CORE_TOOL_NAMES.length : index;
  };
  return [...tools].sort((left, right) => rank(left.name) - rank(right.name) || compare(left.name, right.name));
}
