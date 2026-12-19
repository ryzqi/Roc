import {AIMessage, ToolMessage, type BaseMessage} from '@langchain/core/messages';
import {createMiddleware, tool, type ToolRuntime} from 'langchain';
import {Command} from '@langchain/langgraph';
import type {RunCapabilityExecutionScopeV1, RunCapabilityManifestV1, RunExecutionMode} from '../../../shared/types';
import {isRecord} from '../../../shared/records';
import {refreshToolPrompt} from './context/prompt-blocks';
import {BASE_PLAN_MODE_BLOCKED_TOOL_NAMES} from './base-tool-declarations';
import {WIKI_TOOL_DESCRIPTORS} from '../../plugins/agent/wiki-tools';
import {PAPER_DEEP_TOOL_DESCRIPTORS} from '../../plugins/agent/paper-deep-tools';
import {WRITING_TOOL_DESCRIPTORS} from '../../plugins/agent/writing-tools';
import {createToolRolePolicy, type ToolRole, type ToolRoleReceipt} from './tools/roles';
import {readToolRoleExecution} from './tools/role-execution';
import type {ToolCatalog} from './tools/catalog';
import {bindRuntimeToolDescriptors, type CatalogCandidate} from './tools/runtime-catalog';
import {TOOL_GROUPS, toolGroupStateSchema, toolGroupMiddlewareStateSchema, type ToolGroup, type ToolGroupState} from './tools/groups';
import {buildToolSurface, CORE_TOOL_NAMES, orderToolSurface, TOOL_SURFACE_VERSION, TOOL_SURFACE_MAX_TOOLS} from './tools/surface';
import {browseToolGroups, groupToolReferences, LIST_TOOL_GROUPS, selectToolGroupSchema} from './tools/group-discovery';
import {hashToolInput} from './tool-effect-store';

export const PLAN_MODE_BLOCKED_TOOL_NAMES = [
  ...BASE_PLAN_MODE_BLOCKED_TOOL_NAMES, 'task', 'write_todos',
  ...[...WIKI_TOOL_DESCRIPTORS, ...PAPER_DEEP_TOOL_DESCRIPTORS, ...WRITING_TOOL_DESCRIPTORS]
    .filter(candidate => candidate.effectClass !== 'none' && candidate.effectClass !== 'network_read').map(candidate => candidate.name)
] as const;
const planBlocked = new Set<string>(PLAN_MODE_BLOCKED_TOOL_NAMES);
export function buildPlanModeBlockedToolMessage(name: string): string {
  return `Plan Mode blocks local mutation, execution, or task-commit tool calls: ${name}.`;
}
export function isPlanModeModelVisibleToolName(name: string): boolean {return !planBlocked.has(name);}
export function isPlanModeBlockedToolName(name: string): boolean {return planBlocked.has(name);}
export function filterPlanModeModelTools<T>(tools: readonly T[]): T[] {
  return tools.filter(candidate => isRecord(candidate) && typeof candidate.name === 'string' && isPlanModeModelVisibleToolName(candidate.name));
}
export function createRocPlanRuntimeToolGuardMiddleware() {
  return createMiddleware({name: 'RocPlanRuntimeToolGuardMiddleware', wrapToolCall: async (request, handler) => {
    if (isPlanModeModelVisibleToolName(request.toolCall.name)) return handler(request);
    return new ToolMessage({tool_call_id: request.toolCall.id ?? `unknown_${request.toolCall.name}`,
      name: request.toolCall.name, status: 'error', content: buildPlanModeBlockedToolMessage(request.toolCall.name)});
  }});
}

export type EffectiveToolPolicy = ReturnType<typeof createEffectiveToolPolicy>;
export type ToolDiscoveryMode = 'groups';
const safeThreadEntryGroups: ReadonlySet<string> = new Set(['conversation', 'known_file', 'workspace', 'project']);
const listGroupsHelp = 'Use select_tools({group:"list"}) to find an authorized extension.';
type ToolObservation = {canonicalToolId: string; schemaHash: string; outputSchemaHash: string | null};

export function createEffectiveToolPolicy(manifest: RunCapabilityManifestV1, scope: RunCapabilityExecutionScopeV1,
  mode: RunExecutionMode, options: {runId?: string; initialGroup?: string; allowedToolNames?: readonly string[];
    role?: ToolRole; roleCatalog?: ToolCatalog} = {}) {
  if (options.role !== undefined && scope !== 'subagent') throw new Error('tool_role_scope_invalid');
  const rolePolicy = options.role === undefined ? undefined : createToolRolePolicy(manifest, options.role, {
    catalog: options.roleCatalog, allowedCanonicalIds: manifest.tools.filter(candidate => options.allowedToolNames === undefined ||
      options.allowedToolNames.includes(candidate.modelVisibleName)).map(candidate => candidate.canonicalIdentity)
  });
  const contracts = new Map(manifest.tools.map(candidate => [candidate.modelVisibleName, candidate]));
  const authorizedTools = new Set(manifest.tools.filter(candidate => candidate.executionScopes.includes(scope) &&
    (rolePolicy === undefined || rolePolicy.allowedToolNames.includes(candidate.modelVisibleName)) &&
    (options.allowedToolNames === undefined || options.allowedToolNames.includes(candidate.modelVisibleName)))
    .map(candidate => candidate.modelVisibleName));
  const allowedTools = new Set(manifest.tools.filter(candidate => authorizedTools.has(candidate.modelVisibleName) &&
    (mode !== 'plan' || (isPlanModeModelVisibleToolName(candidate.modelVisibleName) &&
      ['none', 'network_read'].includes(candidate.effectClass)))).map(candidate => candidate.modelVisibleName));
  const authorityVersion = hashToolInput({version: TOOL_SURFACE_VERSION, core: CORE_TOOL_NAMES, groups: TOOL_GROUPS, contracts: manifest.tools,
    scope, mode, role: rolePolicy?.policyVersion ?? null, allowed: [...allowedTools].sort()});
  const projectSurface = (present: ReadonlySet<string>) => {
    const surface = buildToolSurface({contracts: manifest.tools, plan: mode === 'plan', authorized: allowedTools, present});
    const groupsById = new Map(surface.groups.map(group => [group.id, group]));
    if (groupsById.size !== surface.groups.length) throw new Error('tool_group_id_collision');
    const groupByName = new Map<string, ToolGroup>();
    for (const group of surface.groups) {
      for (const name of group.names) if (!groupByName.has(name)) groupByName.set(name, group);
    }
    return {
      ...surface, groupsById, groupByName, coreNames: new Set(surface.core),
      builtinGroups: surface.groups.filter(group => group.builtin && group.names.length > 0).map(group => group.id)
    };
  };
  let boundNames: ReadonlySet<string> = allowedTools;
  let surface = projectSurface(boundNames);
  let observations = new Map<string, ToolObservation>();
  const observedVersions = new Map<string, string>();
  const scopeId = (): string => {
    if (scope === 'main') return `main:${options.runId ?? 'preview'}`;
    const execution = readToolRoleExecution();
    if (execution !== undefined && (execution.role !== options.role ||
      (options.runId !== undefined && execution.runId !== options.runId))) throw new Error('tool_role_execution_mismatch');
    return execution === undefined ? `subagent:${options.runId ?? 'preview'}:unbound:${options.role ?? ''}`
      : `subagent:${execution.runId}:${execution.subagentId}:${execution.role}`;
  };
  const readGroupState = (state?: unknown): ToolGroupState => {
    const value = isRecord(state) ? state.rocToolGroup : undefined;
    const parsed = toolGroupStateSchema.safeParse(value);
    const currentScope = scopeId();
    if (parsed.success && parsed.data.authorityVersion === authorityVersion && parsed.data.scopeId === currentScope &&
      surface.groupsById.has(parsed.data.group)) return parsed.data;
    const initial = options.initialGroup === undefined ? undefined : surface.groupsById.get(options.initialGroup);
    // LangGraph threads may span runs. A previous main run's selection is not
    // inherited; the new run may use its own host-chosen read-only entry group.
    const newMainRun = parsed.success && scope === 'main' && options.runId !== undefined &&
      parsed.data.scopeId.startsWith('main:') && parsed.data.scopeId !== 'main:preview' && parsed.data.scopeId !== currentScope;
    const safeInitial = initial !== undefined && safeThreadEntryGroups.has(initial.id) &&
      initial.names.every(name => contracts.get(name)?.effectClass === 'none');
    const group = (value === undefined || (newMainRun && safeInitial) ? initial?.id : undefined)
      ?? (surface.groupsById.has('conversation') ? 'conversation' : surface.groups[0]?.id ?? 'conversation');
    return {version: 3, authorityVersion, scopeId: currentScope, group, callSequence: 0};
  };
  const namesForGroup = (id: string): ReadonlySet<string> =>
    new Set([...surface.core, ...(surface.groupsById.get(id)?.names ?? [])]);
  const selectedNames = (state?: unknown): ReadonlySet<string> => namesForGroup(readGroupState(state).group);
  const isToolInCurrentGroup = (name: string, state?: unknown): boolean => {
    const group = surface.groupsById.get(readGroupState(state).group);
    return surface.coreNames.has(name) || group?.names.includes(name) === true;
  };
  const selectTools = allowedTools.has('select_tools') ? tool((args, runtime: ToolRuntime<{
    messages: BaseMessage[]; rocToolGroup?: unknown
  }>) => {
    const message = (content: string, status: 'success' | 'error') => new ToolMessage({
      tool_call_id: runtime.toolCallId, name: 'select_tools', content, status
    });
    const last = runtime.state.messages.findLast(candidate => AIMessage.isInstance(candidate));
    if (AIMessage.isInstance(last) && (last.tool_calls ?? []).filter(call => call.name === 'select_tools').length > 1) {
      return message('同一轮只能切换一个工具组；请单独重试 select_tools。', 'error');
    }
    if (args.group === LIST_TOOL_GROUPS) {
      // Browsing is read-only: no Command, no sequence advance, no tool dispatch.
      return message(JSON.stringify({
        currentGroup: readGroupState(runtime.state).group,
        ...browseToolGroups(surface.groups, contracts, args)
      }), 'success');
    }
    if (args.query !== undefined || args.offset !== undefined) {
      return message('query and offset are only for group="list". Select an exact group ID without them.', 'error');
    }
    const target = surface.groupsById.get(args.group);
    if (target === undefined) return message('This extension is not available in this run. ' + listGroupsHelp, 'error');
    const current = readGroupState(runtime.state);
    const references = target.mcp ? '\nTool identities (reference data): ' + JSON.stringify(groupToolReferences(target, contracts)) : '';
    return new Command({update: {rocToolGroup: {...current, group: target.id, callSequence: current.callSequence + 1},
      messages: [message('已选择 ' + target.id + ' 扩展；下一次模型调用生效，核心只读工具保留。切换不增加权限或批准执行。' + references, 'success')]}});
  }, {
    name: 'select_tools',
    description: 'Browse authorized extensions without switching, or select one exact group ID. Call once per model turn. The new extension replaces the old one on the next turn; send the selected tool call separately. Core tools remain and approvals still apply.',
    schema: selectToolGroupSchema
  }) : undefined;

  return {
    scope, discovery: 'groups' as const, contracts, authorizedTools, allowedTools, rolePolicy,
    createSelectToolsTool: () => selectTools,
    readGroupState,
    isToolInCurrentGroup,
    describeBuiltinGroups: () => surface.builtinGroups,
    describeUnavailableCall(name: string, state?: unknown) {
      if (!isToolInCurrentGroup('select_tools', state)) {
        return 'The requested name is not an available tool. Use an exact name from the currently exposed schemas.';
      }
      const group = surface.groupByName.get(name);
      if (group === undefined || isToolInCurrentGroup(name, state)) {
        return 'The requested name is not an available tool. Use an exact exposed tool name. ' + listGroupsHelp;
      }
      return 'Tool was not run. First call select_tools({group:' + JSON.stringify(group.id) +
        '}) by itself, then retry on the next model turn if still needed. Selection does not grant permission.';
    },
    bindRuntimeTools(tools: readonly CatalogCandidate[]) {
      try {
        const nextNames = new Set(tools.flatMap(candidate => candidate !== null && typeof candidate === 'object' &&
          typeof candidate.name === 'string' && allowedTools.has(candidate.name) ? [candidate.name] : []));
        const descriptors = bindRuntimeToolDescriptors(manifest.tools, tools, nextNames);
        const nextObservations = new Map<string, ToolObservation>();
        for (const descriptor of descriptors) {
          const previous = observedVersions.get(descriptor.modelVisibleName);
          if (previous !== undefined && previous !== descriptor.descriptorVersion) {
            throw new Error('tool_catalog_runtime_drift:' + descriptor.modelVisibleName);
          }
          nextObservations.set(descriptor.modelVisibleName, {canonicalToolId: descriptor.id,
            schemaHash: descriptor.schemaHash, outputSchemaHash: descriptor.outputContract.hash});
        }
        // Only the pure projection is cached. Every runtime descriptor (including
        // nested schemas/metadata of an unchanged object) is revalidated above.
        if (nextNames.size !== boundNames.size || [...nextNames].some(name => !boundNames.has(name))) {
          surface = projectSurface(nextNames);
        }
        for (const descriptor of descriptors) observedVersions.set(descriptor.modelVisibleName, descriptor.descriptorVersion);
        boundNames = nextNames;
        observations = nextObservations;
      } catch (error) {
        boundNames = new Set();
        surface = projectSurface(boundNames);
        observations = new Map();
        throw error;
      }
      return observations;
    },
    describeTool(name: string) {
      const observed = observations.get(name);
      return observed === undefined ? undefined : {...observed, exposureReason: surface.coreNames.has(name) ? 'core' : 'fixed_group'};
    },
    describeDiscovery(roleReceipt?: ToolRoleReceipt, state?: unknown) {
      const groupState = readGroupState(state);
      const names = namesForGroup(groupState.group);
      const mcpCount = [...names].filter(name => contracts.get(name)?.provenance.kind === 'mcp').length;
      return {mode: 'groups' as const, ...groupState, visibleCount: names.size, builtinCount: names.size - mcpCount, mcpCount, coreCount: surface.core.length, surfaceVersion: TOOL_SURFACE_VERSION,
        ...(roleReceipt === undefined ? {} : {roleReceipt})};
    },
    selectModelTools: (_messages: readonly BaseMessage[], state?: unknown): ReadonlySet<string> => selectedNames(state)
  };
}

/** 只按冻结权限、实际注册、角色、模式和图状态求交集；不读取用户文字或工具结果推断意图。 */
export function createRocToolExposureMiddleware(policy: EffectiveToolPolicy) {
  return createMiddleware({
    name: 'RocToolExposureMiddleware',
    stateSchema: toolGroupMiddlewareStateSchema,
    beforeModel: state => ({rocToolGroup: policy.readGroupState(state)}),
    wrapModelCall: (request, handler) => {
      policy.bindRuntimeTools(request.tools ?? []);
      const selected = policy.selectModelTools(request.messages ?? [], request.state);
      const tools = orderToolSurface((request.tools ?? []).filter((candidate): candidate is typeof candidate & {name: string} =>
        candidate !== null && typeof candidate === 'object' && typeof candidate.name === 'string' && selected.has(candidate.name)));
      if (tools.length > TOOL_SURFACE_MAX_TOOLS) throw new Error('tool_surface_budget_exceeded');
      return handler({...request, tools, ...(request.systemMessage === undefined ? {} : {
        systemMessage: refreshToolPrompt(request.systemMessage, tools.map(candidate => candidate.name), policy.describeBuiltinGroups())
      })});
    }
  });
}
