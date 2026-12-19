import {AIMessage, ToolMessage, type BaseMessage} from '@langchain/core/messages';
import {createMiddleware, tool, type ToolRuntime} from 'langchain';
import {Command} from '@langchain/langgraph';
import {z} from 'zod';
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
import type {CatalogCandidate} from './tools/runtime-catalog';
import {TOOL_GROUPS, PLAN_TOOL_GROUPS, toolGroupStateSchema, toolGroupMiddlewareStateSchema, type ToolGroup, type ToolGroupState} from './tools/groups';
import {normalizeToolSchema} from './context/context-capacity';
import {hashToolInput} from './tool-effect-store';
import {assertMcpToolContractMatches, readMcpToolContractMetadata} from '../../plugins/mcp/mcp-tool-contract';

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
  const authorityVersion = hashToolInput({version: 2, groups: TOOL_GROUPS, contracts: manifest.tools,
    scope, mode, role: rolePolicy?.policyVersion ?? null, allowed: [...allowedTools].sort()});
  let boundNames: ReadonlySet<string> = allowedTools;
  const observations = new Map<string, {canonicalToolId: string; schemaHash: string; outputSchemaHash: string | null}>();
  const observedVersions = new Map<string, string>();
  const availableGroups = (): ToolGroup[] => {
    const present = (name: string) => boundNames.has(name) && allowedTools.has(name);
    const groups: ToolGroup[] = TOOL_GROUPS.flatMap(definition => {
      if (mode === 'plan' && !PLAN_TOOL_GROUPS.has(definition.id)) return [];
      const anchors: readonly string[] = 'anchors' in definition ? definition.anchors : definition.names;
      if (definition.id !== 'conversation' && !anchors.some(name => name !== 'ask_user' && present(name))) return [];
      const names = [...definition.names.filter(name => present(name)), ...(present('select_tools') ? ['select_tools'] : [])].sort();
      if (names.length === 0) return [];
      if (names.length > 8) throw new Error(`tool_group_too_large:${definition.id}`);
      return [{id: definition.id, names, mcp: false}];
    });
    const servers = new Set(manifest.tools.flatMap(candidate => candidate.provenance.kind === 'mcp' && present(candidate.modelVisibleName)
      ? [candidate.provenance.serverId] : []));
    for (const serverId of servers) {
      const names = manifest.tools.filter(candidate => candidate.provenance.kind === 'mcp' &&
        candidate.provenance.serverId === serverId && present(candidate.modelVisibleName)).map(candidate => candidate.modelVisibleName);
      groups.push({id: `mcp:${serverId}`, names: [...names, ...(present('select_tools') ? ['select_tools'] : [])].sort(), mcp: true});
    }
    // 受限合同中会话组可能只剩选择器；有实际工具组时不多花一轮空选择。
    const meaningful = groups.filter(group => group.id !== 'conversation' || group.names.some(name => name !== 'select_tools'));
    return meaningful.length === 0 ? groups : meaningful;
  };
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
    if (parsed.success && parsed.data.authorityVersion === authorityVersion && parsed.data.scopeId === scopeId() &&
      availableGroups().some(group => group.id === parsed.data.group)) return parsed.data;
    const initial = value === undefined ? options.initialGroup : undefined;
    const groups = availableGroups();
    const group = initial !== undefined && groups.some(candidate => candidate.id === initial) ? initial
      : groups.find(candidate => candidate.id === 'conversation')?.id
        ?? groups.find(candidate => candidate.id === 'workspace')?.id ?? groups[0]?.id ?? 'conversation';
    return {version: 2, authorityVersion, scopeId: scopeId(), group, callSequence: 0};
  };
  const selectedNames = (state?: unknown): ReadonlySet<string> => {
    const selected = readGroupState(state);
    return new Set(availableGroups().find(candidate => candidate.id === selected.group)?.names ?? []);
  };
  const groupSchema = () => z.object({group: z.enum(availableGroups().map(candidate => candidate.id))
    .describe(availableGroups().map(group => `${group.id}: ${TOOL_GROUPS.find(definition => definition.id === group.id)?.purpose ?? 'Use this authorized MCP service'}`).join('; '))}).strict();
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
    if (!availableGroups().some(candidate => candidate.id === args.group)) {
      return message('该工具组当前不可用；只能选择本次 schema 中获准且实际绑定的组。', 'error');
    }
    const current = readGroupState(runtime.state);
    return new Command({update: {rocToolGroup: {...current, group: args.group, callSequence: current.callSequence + 1},
      messages: [message(`已选择 ${args.group}；下一次模型调用生效。切换不增加权限或批准执行。`, 'success')]}});
  }, {name: 'select_tools', description: 'Select one authorized task group for the next model turn. No execution or permission grant.', schema: groupSchema()}) : undefined;

  return {
    scope, discovery: 'groups' as const, contracts, authorizedTools, allowedTools, rolePolicy,
    createSelectToolsTool: () => selectTools,
    readGroupState,
    isToolInCurrentGroup: (name: string, state?: unknown) => selectedNames(state).has(name),
    bindRuntimeTools(tools: readonly CatalogCandidate[]) {
      boundNames = new Set(tools.flatMap(candidate => candidate !== null && typeof candidate === 'object' &&
        typeof candidate.name === 'string' && allowedTools.has(candidate.name) ? [candidate.name] : []));
      if (selectTools) selectTools.schema = groupSchema();
      observations.clear();
      for (const candidate of tools) {
        if (candidate === null || typeof candidate !== 'object' || typeof candidate.name !== 'string' || !boundNames.has(candidate.name)) continue;
        if (observations.has(candidate.name)) throw new Error(`tool_group_runtime_name_collision:${candidate.name}`);
        if (typeof candidate.description !== 'string') throw new Error(`tool_group_definition_invalid:${candidate.name}`);
        const contract = contracts.get(candidate.name);
        if (contract === undefined) throw new Error(`tool_group_contract_missing:${candidate.name}`);
        if (contract.provenance.kind === 'mcp') {
          if (!contract.mcpContract) throw new Error(`mcp_manifest_contract_missing:${candidate.name}`);
          assertMcpToolContractMatches(contract.mcpContract, readMcpToolContractMetadata(candidate), candidate.name);
        }
        const schemaHash = hashToolInput(normalizeToolSchema(candidate.schema));
        const outputSchemaHash = isRecord(candidate.metadata) && candidate.metadata.outputSchema !== undefined
          ? hashToolInput(candidate.metadata.outputSchema) : null;
        const version = hashToolInput({schemaHash, outputSchemaHash, description: candidate.description});
        const previous = observedVersions.get(candidate.name);
        if (previous !== undefined && previous !== version) throw new Error(`tool_catalog_runtime_drift:${candidate.name}`);
        observedVersions.set(candidate.name, version);
        observations.set(candidate.name, {canonicalToolId: contract.canonicalIdentity, schemaHash, outputSchemaHash});
      }
      return observations;
    },
    describeTool(name: string) {
      const observed = observations.get(name);
      return observed === undefined ? undefined : {...observed, exposureReason: 'fixed_group'};
    },
    describeDiscovery(roleReceipt?: ToolRoleReceipt, state?: unknown) {
      const groupState = readGroupState(state);
      const names = selectedNames(state);
      const mcpCount = [...names].filter(name => contracts.get(name)?.provenance.kind === 'mcp').length;
      return {mode: 'groups' as const, ...groupState, visibleCount: names.size, builtinCount: names.size - mcpCount, mcpCount,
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
      const tools = (request.tools ?? []).filter((candidate): candidate is typeof candidate & {name: string} =>
        candidate !== null && typeof candidate === 'object' && typeof candidate.name === 'string' && selected.has(candidate.name)).sort((left, right) => left.name.localeCompare(right.name, 'en'));
      return handler({...request, tools, ...(request.systemMessage === undefined ? {} : {
        systemMessage: refreshToolPrompt(request.systemMessage, tools.map(candidate => candidate.name))
      })});
    }
  });
}
