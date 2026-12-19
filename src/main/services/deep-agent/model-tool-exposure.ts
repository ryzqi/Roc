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
import {createRuntimeToolCatalog, type CatalogCandidate} from './tools/runtime-catalog';
import {TOOL_GROUPS, toolGroupStateSchema, toolGroupMiddlewareStateSchema, type ToolGroup, type ToolGroupState} from './tools/groups';
import {buildToolSurface, CORE_TOOL_NAMES, isCoreToolName, orderToolSurface, TOOL_SURFACE_VERSION, TOOL_SURFACE_MAX_TOOLS} from './tools/surface';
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
  let boundNames: ReadonlySet<string> = allowedTools;
  const observations = new Map<string, {canonicalToolId: string; schemaHash: string; outputSchemaHash: string | null}>();
  const observedVersions = new Map<string, string>();
  const surface = () => buildToolSurface({contracts: manifest.tools, plan: mode === 'plan',
    present: new Set([...boundNames].filter(name => allowedTools.has(name)))});
  const availableGroups = (): ToolGroup[] => surface().groups;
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
    return {version: 3, authorityVersion, scopeId: scopeId(), group, callSequence: 0};
  };
  const selectedNames = (state?: unknown): ReadonlySet<string> => {
    const selected = readGroupState(state);
    const current = surface();
    return new Set([...current.core, ...(current.groups.find(candidate => candidate.id === selected.group)?.names ?? [])]);
  };
  const groupSchema = () => z.object({group: z.enum(availableGroups().map(candidate => candidate.id))
    .describe(availableGroups().map(group => `${group.id}: ${group.purpose ?? 'Use authorized extensions'}`).join('; '))}).strict();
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
      messages: [message(`已选择 ${args.group} 扩展；下一次模型调用生效，核心只读工具保留。切换不增加权限或批准执行。`, 'success')]}});
  }, {name: 'select_tools', description: 'Select one authorized extension group for the next model turn. Core read tools stay available; the previous extension group is replaced. No execution or permission grant.', schema: groupSchema()}) : undefined;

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
      try {
        const catalog = createRuntimeToolCatalog(manifest.tools, tools, boundNames);
        for (const descriptor of catalog.descriptors) {
          const previous = observedVersions.get(descriptor.modelVisibleName);
          if (previous !== undefined && previous !== descriptor.descriptorVersion) {
            throw new Error(`tool_catalog_runtime_drift:${descriptor.modelVisibleName}`);
          }
        }
        // Publish only a fully validated binding; a late invalid descriptor cannot leave
        // partially observed schemas available for dispatch or a usage receipt.
        for (const descriptor of catalog.descriptors) {
          observedVersions.set(descriptor.modelVisibleName, descriptor.descriptorVersion);
          observations.set(descriptor.modelVisibleName, {canonicalToolId: descriptor.id,
            schemaHash: descriptor.schemaHash, outputSchemaHash: descriptor.outputContract.hash});
        }
      } catch (error) {
        boundNames = new Set();
        throw error;
      }
      return observations;
    },
    describeTool(name: string) {
      const observed = observations.get(name);
      return observed === undefined ? undefined : {...observed, exposureReason: isCoreToolName(name) ? 'core' : 'fixed_group'};
    },
    describeDiscovery(roleReceipt?: ToolRoleReceipt, state?: unknown) {
      const groupState = readGroupState(state);
      const names = selectedNames(state);
      const mcpCount = [...names].filter(name => contracts.get(name)?.provenance.kind === 'mcp').length;
      return {mode: 'groups' as const, ...groupState, visibleCount: names.size, builtinCount: names.size - mcpCount, mcpCount, coreCount: surface().core.length, surfaceVersion: TOOL_SURFACE_VERSION,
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
        systemMessage: refreshToolPrompt(request.systemMessage, tools.map(candidate => candidate.name))
      })});
    }
  });
}
