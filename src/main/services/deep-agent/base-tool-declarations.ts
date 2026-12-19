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
  readonly registration: 'card';
  readonly planModeBlocked: boolean;
};

/**
 * Base tool names, framework registration, Plan Mode rules and runtime manifest facts.
 * Card selection and approval remain in tool-selection-policy. Research descriptors remain
 * authoritative for research tools and are supplied separately to MCP name reservation.
 * Declaration order preserves runtime manifest order, including conditional workflow tools.
 */
export const BASE_TOOL_DECLARATIONS = [
  { name: 'select_tools', registration: 'runtime', planModeBlocked: false,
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
  { name: 'recall', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main'], resourceScope: 'memory', effectClass: 'none' },
  { name: 'remember', registration: 'runtime', planModeBlocked: true,
    executionScopes: ['main'], resourceScope: 'memory', effectClass: 'external_call' },
  { name: 'read_context_artifact', registration: 'runtime', planModeBlocked: false,
    executionScopes: ['main', 'subagent'], resourceScope: 'memory', effectClass: 'none' },
  { name: ROC_COMMAND_TOOL_CONTRACTS.isolated_write.name, registration: 'card', planModeBlocked: true },
  { name: ROC_COMMAND_TOOL_CONTRACTS.isolated_read.name, registration: 'card', planModeBlocked: true },
  { name: 'web_search', registration: 'card', planModeBlocked: false },
  { name: 'web_read', registration: 'card', planModeBlocked: false },
  { name: 'delete', registration: 'card', planModeBlocked: true },
] as const satisfies readonly BaseToolDeclaration[];

// execute is supplied by the broker-backed command card, not the workspace filesystem.
export const DEEP_AGENT_BUILT_IN_TOOLS = Object.freeze(BASE_TOOL_DECLARATIONS
  .filter(tool => tool.registration === 'framework' || tool.name === 'delete').map(tool => tool.name));

export const DEEP_AGENT_RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set([...DEEP_AGENT_BUILT_IN_TOOLS, 'execute', 'delete']);

// 退出模型的旧身份仍不可由 MCP 重新占用；此名单不注册 schema 或执行入口。
export const RESERVED_MCP_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...BASE_TOOL_DECLARATIONS.map(tool => tool.name),
  'read_command', 'cancel_command', 'run_trusted_host_command', 'roc_self_config',
  'resolve_background_task_time', 'propose_background_task', 'schedule_background_task',
  'read_background_task', 'update_background_task', 'cancel_background_task',
  'research_get_workflow', 'research_run_stage', 'research_cancel_stage', 'research_complete_stage',
  'research_approve_gate', 'research_submit_proposal',
  'research_read_knowledge_context', 'research_read_scientific_context',
  'research_list_evidence', 'research_compare_claims',
  'research_wiki_search', 'research_wiki_search_science', 'research_wiki_read_content',
  'research_wiki_read_relations', 'research_wiki_follow',
  'research_wiki_create', 'research_wiki_draft', 'research_wiki_resynthesize',
  'research_wiki_retry_paper', 'research_wiki_update_sources', 'research_wiki_lint',
  'research_list_artifacts', 'research_read_artifact', 'research_batch_read',
  'research_review_execute_query', 'research_review_get_query', 'research_review_cancel_query',
  'research_review_suggest_title', 'research_review_suggest_fulltext',
  'research_retry_literature_processing', 'research_cancel_literature_processing',
  'research_request_paper_deep_knowledge',
  'research_lint_manuscript', 'research_lint_tex', 'research_check_references'
]);

export const BASE_PLAN_MODE_BLOCKED_TOOL_NAMES = Object.freeze(BASE_TOOL_DECLARATIONS
  .filter(tool => tool.planModeBlocked).map(tool => tool.name));

const runtimeToolDeclarations: readonly RuntimeBaseToolDeclaration[] = BASE_TOOL_DECLARATIONS
  .filter(tool => tool.registration === 'framework' || tool.registration === 'runtime');

export function selectRuntimeBaseToolDeclarations(input: {
  mode: ChatRunMode;
  workflowHint: WorkflowHint;
}): RuntimeBaseToolDeclaration[] {
  return runtimeToolDeclarations.filter(tool => (input.mode !== 'plan' ||
    (!tool.planModeBlocked && tool.name !== 'task')) &&
    (tool.workflowHints === undefined || (input.mode !== 'plan' && input.workflowHint !== null && tool.workflowHints.includes(input.workflowHint))));
}
