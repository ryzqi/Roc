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
  mode: RunExecutionMode
) {
  const contracts = new Map(manifest.tools.map(tool => [tool.modelVisibleName, tool]));
  const authorizedTools = new Set(manifest.tools.filter(tool => tool.executionScopes.includes(scope))
    .map(tool => tool.modelVisibleName));
  const allowedTools = mode === 'plan'
    ? new Set([...authorizedTools].filter(isPlanModeModelVisibleToolName))
    : authorizedTools;
  const route = scope === 'main' && mode === 'run' ? createResearchToolRouter(manifest) : undefined;
  let catalog: ToolCatalog | undefined;
  const observedVersions = new Map<string, string>();
  return {
    scope,
    contracts,
    authorizedTools,
    allowedTools,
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
      return next;
    },
    describeTool(name: string) {
      return catalog === undefined ? undefined : describeCatalogTool(catalog, name, route === undefined ? 'authorized_scope' : 'task_route');
    },
    selectModelTools(messages: readonly BaseMessage[]): ReadonlySet<string> {
      return route?.(messages) ?? allowedTools;
    }
  };
}

/** Framework middleware can register tools beyond Roc's custom tool list. Filter at the model boundary. */
export function createRocToolExposureMiddleware(policy: EffectiveToolPolicy) {
  return createMiddleware({
    name: 'RocToolExposureMiddleware',
    wrapModelCall: async (request, handler) => {
      policy.bindRuntimeTools(request.tools ?? []);
      const selected = policy.selectModelTools(request.messages ?? []);
      const tools = (request.tools ?? []).filter((tool): tool is typeof tool & { name: string } => {
        const name = readToolName(tool);
        return name !== null && selected.has(name);
      });
      return handler({
        ...request,
        tools,
        ...(request.systemMessage === undefined ? {} : {
          systemMessage: refreshToolPrompt(request.systemMessage, tools.map(tool => tool.name))
        })
      });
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
