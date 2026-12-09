import type { ChatRunMode, RunCapabilityManifestToolV1, WorkflowHint } from '../../../shared/types';
import { ROC_COMMAND_TOOL_CONTRACTS } from './command-tool-contract';

export type RuntimeBaseToolDeclaration = {
  readonly name: string;
  readonly registration: 'framework' | 'runtime';
  readonly planModeBlocked: boolean;
  readonly executionScopes: readonly RunCapabilityManifestToolV1['executionScopes'][number][];
  readonly resourceScope: RunCapabilityManifestToolV1['resourceScope'];
  readonly effectClass: RunCapabilityManifestToolV1['effectClass'];
  readonly workflowHints?: readonly NonNullable<WorkflowHint>[];
};

export type BaseToolDeclaration = RuntimeBaseToolDeclaration | {
  readonly name: string;
  readonly registration: 'card' | 'blocked_framework';
  readonly planModeBlocked: boolean;
};

/**
 * Base tool names, framework registration, Plan Mode rules and runtime manifest facts.
 * Card selection and approval remain in tool-selection-policy. Research descriptors remain
 * authoritative for research tools and are supplied separately to MCP name reservation.
 * Declaration order preserves runtime manifest order, including conditional workflow tools.
 */
export const BASE_TOOL_DECLARATIONS = [
  { name: 'tool_search', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'app', effectClass: 'none' },
  { name: 'write_todos', registration: 'framework', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'app', effectClass: 'none' },
  { name: 'task', registration: 'framework', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'none' },
  { name: 'ls', registration: 'framework', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'workspace', effectClass: 'none' },
  { name: 'read_file', registration: 'framework', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'workspace', effectClass: 'none' },
  { name: 'write_file', registration: 'framework', planModeBlocked: true,
    executionScopes: ['main', 'subagent'], resourceScope: 'workspace', effectClass: 'workspace_mutation' },
  { name: 'edit_file', registration: 'framework', planModeBlocked: true,
    executionScopes: ['main', 'subagent'], resourceScope: 'workspace', effectClass: 'workspace_mutation' },
  { name: 'glob', registration: 'framework', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'workspace', effectClass: 'none' },
  { name: 'grep', registration: 'framework', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'workspace', effectClass: 'none' },
  { name: 'ask_user', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'none' },
  { name: 'session_search', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'memory', effectClass: 'none' },
  { name: 'memory_search', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'memory', effectClass: 'none' },
  { name: 'remember', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main'], resourceScope: 'memory', effectClass: 'external_call' },
  { name: 'read_context_artifact', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'memory', effectClass: 'none' },
  { name: 'read_command', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main', 'subagent'], resourceScope: 'app', effectClass: 'none' },
  { name: 'cancel_command', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main', 'subagent'], resourceScope: 'app', effectClass: 'external_call' },
  { name: 'resolve_background_task_time', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'none', workflowHints: ['propose_background_task'] },
  { name: 'propose_background_task', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'external_call', workflowHints: ['propose_background_task'] },
  { name: 'schedule_background_task', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'external_call', workflowHints: ['propose_background_task'] },
  { name: 'read_background_task', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'none',
    workflowHints: ['propose_background_task', 'background_task_change'] },
  { name: 'update_background_task', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'external_call', workflowHints: ['background_task_change'] },
  { name: 'cancel_background_task', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main'], resourceScope: 'app', effectClass: 'external_call', workflowHints: ['background_task_change'] },
  { name: ROC_COMMAND_TOOL_CONTRACTS.isolated_write.name, registration: 'card', planModeBlocked: true },
  { name: ROC_COMMAND_TOOL_CONTRACTS.isolated_read.name, registration: 'card', planModeBlocked: true },
  { name: ROC_COMMAND_TOOL_CONTRACTS.trusted_host.name, registration: 'card', planModeBlocked: true },
  { name: 'web_search', registration: 'card', planModeBlocked: false },
  { name: 'web_read', registration: 'card', planModeBlocked: false },
  { name: 'delete_file', registration: 'card', planModeBlocked: true },
  { name: 'roc_self_config', registration: 'card', planModeBlocked: false },
  { name: 'execute', registration: 'blocked_framework', planModeBlocked: true }
] as const satisfies readonly BaseToolDeclaration[];

/**
 * Roc-visible built-in DeepAgents tool allowlist.
 *
 * Deep Agents can also expose a native `execute` filesystem tool, but Roc must not expose it:
 * filesystem permissions do not constrain shell commands. Roc shell access is provided through
 * the three brokered command tools: `run_shell_command`, `run_isolated_read_command`, and
 * `run_trusted_host_command`.
 */
export const DEEP_AGENT_BUILT_IN_TOOLS = Object.freeze(BASE_TOOL_DECLARATIONS
  .filter(tool => tool.registration === 'framework').map(tool => tool.name));

export const DEEP_AGENT_RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set(BASE_TOOL_DECLARATIONS
  .filter(tool => tool.registration === 'framework' || tool.registration === 'blocked_framework').map(tool => tool.name));

export const RESERVED_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(BASE_TOOL_DECLARATIONS.map(tool => tool.name));

export const BASE_PLAN_MODE_BLOCKED_TOOL_NAMES = Object.freeze(BASE_TOOL_DECLARATIONS
  .filter(tool => tool.planModeBlocked).map(tool => tool.name));

const runtimeToolDeclarations: readonly RuntimeBaseToolDeclaration[] = BASE_TOOL_DECLARATIONS
  .filter(tool => tool.registration === 'framework' || tool.registration === 'runtime');

export function selectRuntimeBaseToolDeclarations(input: {
  mode: ChatRunMode;
  workflowHint: WorkflowHint;
}): RuntimeBaseToolDeclaration[] {
  // Plan Mode retains registered runtime contracts; model exposure and dispatch guards enforce its restrictions.
  return runtimeToolDeclarations.filter(tool => tool.workflowHints === undefined ||
    (input.mode !== 'plan' && input.workflowHint !== null && tool.workflowHints.includes(input.workflowHint)));
}
