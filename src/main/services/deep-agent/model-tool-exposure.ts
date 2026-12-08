import { ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import type { RunCapabilityExecutionScopeV1, RunCapabilityManifestV1, RunExecutionMode } from '../../../shared/types';
import { refreshToolPrompt } from './context/prompt-blocks';
import { createResearchToolRouter } from './research-tool-routing';
import { BASE_PLAN_MODE_BLOCKED_TOOL_NAMES } from './base-tool-declarations';
import { WIKI_TOOL_DESCRIPTORS } from '../../plugins/agent/wiki-tools';
import { PAPER_DEEP_TOOL_DESCRIPTORS } from '../../plugins/agent/paper-deep-tools';
import { WRITING_TOOL_DESCRIPTORS } from '../../plugins/agent/writing-tools';
import { createRuntimeToolCatalog, describeCatalogTool, type CatalogCandidate } from './tools/runtime-catalog';
import type { ToolCatalog } from './tools/catalog';
import { createDynamicToolMenu } from './tools/dynamic-menu';
import type { DenseEmbeddingAdapter } from './tools/discovery';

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

export function createEffectiveToolPolicy(
  manifest: RunCapabilityManifestV1,
  scope: RunCapabilityExecutionScopeV1,
  mode: RunExecutionMode,
  options: {allowedToolNames?: readonly string[]; dense?: DenseEmbeddingAdapter; signal?: AbortSignal} = {}
) {
  const contracts = new Map(manifest.tools.map(tool => [tool.modelVisibleName, tool]));
  const authorizedTools = new Set(manifest.tools.filter(tool => tool.executionScopes.includes(scope) &&
    (options.allowedToolNames === undefined || options.allowedToolNames.includes(tool.modelVisibleName)))
    .map(tool => tool.modelVisibleName));
  const allowedTools = mode === 'plan'
    ? new Set([...authorizedTools].filter(isPlanModeModelVisibleToolName))
    : authorizedTools;
  const route = scope === 'main' && mode === 'run' ? createResearchToolRouter(manifest) : undefined;
  const menu = allowedTools.has('tool_search') ? createDynamicToolMenu({scope, allowedTools, ...options}) : undefined;
  let catalog: ToolCatalog | undefined;
  const observedVersions = new Map<string, string>();
  return {
    scope,
    contracts,
    authorizedTools,
    allowedTools,
    createSearchTool: () => menu?.searchTool,
    bindRuntimeTools(tools: readonly CatalogCandidate[]): ToolCatalog {
      const next = createRuntimeToolCatalog(manifest.tools, tools, allowedTools);
      for (const descriptor of next.descriptors) {
        const previous = observedVersions.get(descriptor.id);
        if (previous !== undefined && previous !== descriptor.descriptorVersion) {
          throw new Error(`tool_catalog_runtime_drift:${descriptor.name}`);
        }
        observedVersions.set(descriptor.id, descriptor.descriptorVersion);
      }
      catalog = next;
      menu?.bind(next);
      return next;
    },
    describeTool(name: string) {
      if (catalog === undefined) return undefined;
      const exposure = menu?.exposure(name);
      const descriptor = describeCatalogTool(catalog, name, exposure?.exposureReason ?? (route === undefined ? 'authorized_scope' : 'task_route'));
      if (!descriptor) return undefined;
      return {...descriptor,
        ...(exposure?.scores ? {retrievalScore: exposure.scores.total} : {})};
    },
    describeDiscovery: () => menu?.summary(),
    observeToolResult: (name: string, result: unknown) => menu?.observe(name, result),
    async planModelTools(messages: readonly BaseMessage[], signal?: AbortSignal): Promise<ReadonlySet<string>> {
      return menu && catalog ? menu.select(messages, signal) : new Set([...(route?.(messages) ?? allowedTools)].filter(name => allowedTools.has(name)));
    },
    selectModelTools(messages: readonly BaseMessage[]): ReadonlySet<string> {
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
        tools,
        ...(request.systemMessage === undefined ? {} : {
          systemMessage: refreshToolPrompt(request.systemMessage, tools.map(tool => tool.name), policy.describeDiscovery())
        })
      });
    },
    wrapToolCall: async (request, handler) => {
      try {
        const result = await handler(request);
        policy.observeToolResult(request.toolCall.name, result);
        return result;
      } catch (error) {
        policy.observeToolResult(request.toolCall.name, undefined);
        throw error;
      }
    }
  });
}

function readToolName(tool: unknown): string | null {
  if (tool === null || typeof tool !== 'object') {
    return null;
  }
  const name = Reflect.get(tool, 'name');
  return typeof name === 'string' ? name : null;
}

function readToolCallId(id: string | undefined): string {
  if (id === undefined || id.length === 0) {
    return 'unknown-tool-call';
  }
  return id;
}
