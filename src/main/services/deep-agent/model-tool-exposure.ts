import { ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { createMiddleware, providerToolSearchMiddleware } from 'langchain';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { tool } from '@langchain/core/tools';
import type { RunCapabilityExecutionScopeV1, RunCapabilityManifestV1, RunExecutionMode } from '../../../shared/types';
import { refreshToolPrompt } from './context/prompt-blocks';
import { createResearchToolRouter } from './research-tool-routing';
import { BASE_PLAN_MODE_BLOCKED_TOOL_NAMES } from './base-tool-declarations';
import { WIKI_TOOL_DESCRIPTORS } from '../../plugins/agent/wiki-tools';
import { PAPER_DEEP_TOOL_DESCRIPTORS } from '../../plugins/agent/paper-deep-tools';
import { WRITING_TOOL_DESCRIPTORS } from '../../plugins/agent/writing-tools';
import { createRuntimeToolCatalog, describeCatalogTool, type CatalogCandidate } from './tools/runtime-catalog';
import type { ToolCatalog } from './tools/catalog';
import { CORE_TOOLS, createDynamicToolMenu, orderModelToolList } from './tools/dynamic-menu';
import type { DenseEmbeddingAdapter } from './tools/discovery';
import { createToolRolePolicy, type ToolRole, type ToolRoleReceipt } from './tools/roles';
import { readToolRoleExecution, type ToolRoleExecution } from './tools/role-execution';
import {readToolResultContract, type ToolResultContract} from './tools/definitions/result-contract';

// Preserve the existing research family guards without duplicating their tool names or effects.
export const PLAN_MODE_BLOCKED_TOOL_NAMES = [
  ...BASE_PLAN_MODE_BLOCKED_TOOL_NAMES,
  ...[...WIKI_TOOL_DESCRIPTORS, ...PAPER_DEEP_TOOL_DESCRIPTORS, ...WRITING_TOOL_DESCRIPTORS]
    .filter(tool => tool.effectClass !== 'none' && tool.effectClass !== 'network_read').map(tool => tool.name)
] as const;

const PLAN_MODE_BLOCKED_TOOL_SET = new Set<string>(PLAN_MODE_BLOCKED_TOOL_NAMES);

export function buildPlanModeBlockedToolMessage(toolName: string): string {
  return `Plan Mode blocks local mutation, execution, or task-commit tool calls: ${toolName}.`;
}

export function filterPlanModeModelTools<TTool>(tools: readonly TTool[]): TTool[] {
  return tools.filter((tool) => {
    const name = readToolName(tool);
    return name !== null && isPlanModeModelVisibleToolName(name);
  });
}

export function isPlanModeModelVisibleToolName(name: string): boolean {
  return !isPlanModeBlockedToolName(name);
}

export function isPlanModeBlockedToolName(name: string): boolean {
  return PLAN_MODE_BLOCKED_TOOL_SET.has(name);
}

export function createRocPlanRuntimeToolGuardMiddleware() {
  return createMiddleware({
    name: 'RocPlanRuntimeToolGuardMiddleware',
    wrapToolCall: async (request, handler) => {
      if (isPlanModeModelVisibleToolName(request.toolCall.name)) {
        return await handler(request);
      }
      return new ToolMessage({
        tool_call_id: readToolCallId(request.toolCall.id),
        name: request.toolCall.name,
        content: buildPlanModeBlockedToolMessage(request.toolCall.name),
        status: 'error'
      });
    }
  });
}

export type EffectiveToolPolicy = ReturnType<typeof createEffectiveToolPolicy>;

// Compatible gateways often identify as ChatOpenAI/ChatAnthropic without implementing
// server tools. Only use the native protocol on verified endpoints and model families.
function supportsNativeDiscovery(model?: BaseChatModel): boolean {
  if (!model || typeof model.getName !== 'function' || !('model' in model) || typeof model.model !== 'string') return false;
  if (model.getName() === 'ChatAnthropic' && 'apiUrl' in model) {
    return (model.apiUrl === 'https://api.anthropic.com' || model.apiUrl === 'https://api.anthropic.com/') &&
      /^claude-(?:(?:sonnet|opus)-4|haiku-4-5)(?:-|$)/u.test(model.model);
  }
  if (model.getName() !== 'ChatOpenAI' || !('clientConfig' in model)) return false;
  const config = model.clientConfig;
  return !!config && typeof config === 'object' && 'baseURL' in config &&
    (config.baseURL === 'https://api.openai.com/v1' || config.baseURL === 'https://api.openai.com/v1/') &&
    /^gpt-5\.[4-9](?:-\d{4}-\d{2}-\d{2})?$/u.test(model.model);
}

// Install after Roc's schema accounting. Provider-side search is a server tool
// without a client schema, and must never become a local dispatch target.
export function createProviderDiscoveryMiddleware() {
  return createMiddleware({
    name: 'ProviderToolSearch',
    wrapModelCall: (request, handler) => {
      const searchableTools = request.tools.flatMap(tool =>
        typeof tool.name === 'string' && !CORE_TOOLS.has(tool.name) ? [tool.name] : []);
      if (!searchableTools.length) return handler(request);
      const native = providerToolSearchMiddleware({searchableTools});
      if (!native.wrapModelCall) throw new Error('framework_tool_search_missing');
      return native.wrapModelCall(request, handler);
    }
  });
}

export function createEffectiveToolPolicy(
  manifest: RunCapabilityManifestV1,
  scope: RunCapabilityExecutionScopeV1,
  mode: RunExecutionMode,
  options: {model?: BaseChatModel; allowedToolNames?: readonly string[]; dense?: DenseEmbeddingAdapter; signal?: AbortSignal;
    role?: ToolRole; roleCatalog?: ToolCatalog} = {}
) {
  if (options.role !== undefined && scope !== 'subagent') throw new Error('tool_role_scope_invalid');
  const rolePolicy = options.role === undefined ? undefined : createToolRolePolicy(manifest, options.role, {
    catalog: options.roleCatalog,
    allowedCanonicalIds: manifest.tools.filter(tool => options.allowedToolNames === undefined ||
      options.allowedToolNames.includes(tool.modelVisibleName)).map(tool => tool.canonicalIdentity)
  });
  const contracts = new Map(manifest.tools.map(tool => [tool.modelVisibleName, tool]));
  const authorizedTools = new Set(manifest.tools.filter(tool => tool.executionScopes.includes(scope) &&
    (rolePolicy === undefined || rolePolicy.allowedToolNames.includes(tool.modelVisibleName)) &&
    (options.allowedToolNames === undefined || options.allowedToolNames.includes(tool.modelVisibleName)))
    .map(tool => tool.modelVisibleName));
  const allowedTools = mode === 'plan'
    ? new Set([...authorizedTools].filter(isPlanModeModelVisibleToolName))
    : authorizedTools;
  // Research menus enforce prerequisites and frozen handles that provider search cannot express.
  const providerSearch = scope === 'main' && allowedTools.has('tool_search') && supportsNativeDiscovery(options.model) &&
    !manifest.tools.some(t => t.canonicalIdentity.startsWith('research:') || t.modelVisibleName === 'tool_search_tool_bm25');
  if (providerSearch) {
    allowedTools.delete('tool_search');
    authorizedTools.delete('tool_search');
  }
  const route = scope === 'main' && mode === 'run' ? createResearchToolRouter(manifest) : undefined;
  const createState = () => ({catalog: undefined as ToolCatalog | undefined,
    resultContracts: new Map<string, ToolResultContract>(),
    menu: allowedTools.has('tool_search') ? createDynamicToolMenu({scope, allowedTools, ...options}) : undefined});
  const defaultState = createState();
  const childStates = new WeakMap<ToolRoleExecution, ReturnType<typeof createState>>();
  const state = () => {
    const execution = rolePolicy && readToolRoleExecution();
    if (!execution) return defaultState; // host inspection; production usage requires an execution identity
    if (execution.role !== rolePolicy!.role) throw new Error('tool_role_execution_mismatch');
    let current = childStates.get(execution);
    if (!current) { current = createState(); childStates.set(execution, current); }
    return current;
  };
  const template = defaultState.menu?.searchTool;
  const searchTool = template && tool((args, config) => state().menu!.searchTool.invoke(args, config), {
    name: template.name, description: template.description, schema: template.schema, metadata: template.metadata
  });
  const observedVersions = new Map<string, string>();
  return {
    scope,
    providerSearch,
    rolePolicy,
    contracts,
    authorizedTools,
    allowedTools,
    createSearchTool: () => searchTool,
    bindRuntimeTools(tools: readonly CatalogCandidate[]): ToolCatalog {
      const next = createRuntimeToolCatalog(manifest.tools, tools, allowedTools);
      for (const descriptor of next.descriptors) {
        const previous = observedVersions.get(descriptor.id);
        if (previous !== undefined && previous !== descriptor.descriptorVersion) {
          throw new Error(`tool_catalog_runtime_drift:${descriptor.name}`);
        }
        observedVersions.set(descriptor.id, descriptor.descriptorVersion);
      }
      const current = state();
      // Keep stable catalog identity after checking every supplied definition for drift.
      current.catalog = current.catalog?.catalogVersion === next.catalogVersion ? current.catalog : next;
      current.resultContracts.clear();
      for (const runtime of tools) {
        if (runtime === null || typeof runtime !== 'object' || typeof runtime.name !== 'string' || !allowedTools.has(runtime.name)) continue;
        const contract = readToolResultContract(runtime);
        if (contract) current.resultContracts.set(runtime.name, contract);
      }
      const {menu} = current;
      menu?.bind(current.catalog);
      return current.catalog;
    },
    describeTool(name: string) {
      const {catalog, menu} = state();
      if (catalog === undefined) return undefined;
      const exposure = menu?.exposure(name);
      const descriptor = describeCatalogTool(catalog, name, exposure?.exposureReason ?? (route === undefined ? 'authorized_scope' : 'task_route'));
      if (!descriptor) return undefined;
      return {...descriptor,
        ...(exposure?.scores ? {retrievalScore: exposure.scores.total} : {})};
    },
    // The receipt is per invocation. Never store it on the shared per-role menu:
    // parallel children of the same role must retain distinct ledger identities.
    describeDiscovery: (roleReceipt?: ToolRoleReceipt) => {
      const summary = state().menu?.summary();
      return roleReceipt === undefined ? summary : {...summary, roleReceipt};
    },
    observeToolResult: (name: string, callId: string | undefined, result: unknown) => {
      const current = state();
      current.menu?.observe(name, callId, result, current.resultContracts.get(name));
    },
    async planModelTools(messages: readonly BaseMessage[], signal?: AbortSignal): Promise<ReadonlySet<string>> {
      const {catalog, menu} = state();
      return menu && catalog ? menu.select(messages, signal) : new Set([...(route?.(messages) ?? allowedTools)].filter(name => allowedTools.has(name)));
    },
    selectModelTools(messages: readonly BaseMessage[]): ReadonlySet<string> {
      const {catalog, menu} = state();
      return menu && catalog ? menu.selected() : new Set([...(route?.(messages) ?? allowedTools)].filter(name => allowedTools.has(name)));
    }
  };
}

/** Framework middleware can register tools beyond Roc's custom tool list. Filter at the model boundary. */
export function createRocToolExposureMiddleware(policy: EffectiveToolPolicy) {
  return createMiddleware({
    name: 'RocToolExposureMiddleware',
    wrapModelCall: async (request, handler) => {
      policy.bindRuntimeTools(request.tools ?? []);
      const selected = await policy.planModelTools(request.messages ?? [], request.runtime?.signal);
      const tools = (request.tools ?? []).filter((tool): tool is typeof tool & { name: string } => {
        const name = readToolName(tool);
        return name !== null && selected.has(name);
      });
      return handler({
        ...request,
        tools: selected.has('tool_search') ? orderModelToolList(tools) : tools,
        ...(request.systemMessage === undefined ? {} : {
          systemMessage: refreshToolPrompt(request.systemMessage, tools.map(tool => tool.name))
        })
      });
    },
    wrapToolCall: async (request, handler) => {
      try {
        const result = await handler(request);
        policy.observeToolResult(request.toolCall.name, request.toolCall.id, result);
        return result;
      } catch (error) {
        policy.observeToolResult(request.toolCall.name, request.toolCall.id, undefined);
        throw error;
      }
    }
  });
}

function readToolName(tool: unknown): string | null {
  if (tool === null || typeof tool !== 'object') {
    return null;
  }
  return 'name' in tool && typeof tool.name === 'string' ? tool.name : null;
}

function readToolCallId(id: string | undefined): string {
  if (id === undefined || id.length === 0) {
    return 'unknown-tool-call';
  }
  return id;
}
