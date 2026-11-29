import { ToolMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import type { RunCapabilityExecutionScopeV1, RunCapabilityManifestV1 } from '../../../shared/types';
import { refreshToolPrompt } from './context/prompt-blocks';
import { createResearchToolRouter } from './research-tool-routing';

export const PLAN_MODE_BLOCKED_TOOL_NAMES = [
  'write_file',
  'edit_file',
  'delete_file',
  'remember',
  'research_wiki_create',
  'research_wiki_draft',
  'research_wiki_resynthesize',
  'research_wiki_update_sources',
  'research_wiki_retry_paper',
  'research_request_paper_deep_knowledge',
  'research_prepare_writing_context',
  'run_shell_command',
  'execute',
  'propose_background_task',
  'schedule_background_task',
  'update_background_task',
  'cancel_background_task'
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

export function createRocPlanToolExposureMiddleware() {
  return createMiddleware({
    name: 'RocPlanToolExposureMiddleware',
    wrapModelCall: async (request, handler) => {
      if (request.tools === undefined) {
        return await handler(request);
      }
      return await handler({
        ...request,
        tools: filterPlanModeModelTools(request.tools)
      });
    }
  });
}

/** Framework middleware can register tools beyond Roc's custom tool list. Filter at the model boundary. */
export function createRocCapabilityToolExposureMiddleware(
  manifest: RunCapabilityManifestV1,
  scope: RunCapabilityExecutionScopeV1,
  routeResearchTools = false
) {
  const allowed = new Set(manifest.tools.filter(tool => tool.executionScopes.includes(scope)).map(tool => tool.modelVisibleName));
  const route = scope === 'main' && routeResearchTools ? createResearchToolRouter(manifest) : undefined;
  return createMiddleware({
    name: 'RocCapabilityToolExposureMiddleware',
    wrapModelCall: async (request, handler) => {
      const selected = route?.(request.messages);
      const tools = (request.tools ?? []).filter((tool): tool is typeof tool & { name: string } => {
        const name = readToolName(tool);
        return name !== null && allowed.has(name) && (selected?.has(name) ?? true);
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
