import {z} from 'zod';
import {StateSchema} from '@langchain/langgraph';

// LangChain 对每个 hook 仅投影其声明的状态；所有读取组的中间件必须共享此字段。
export const toolGroupMiddlewareStateSchema = new StateSchema({rocToolGroup: z.unknown().optional()});

/** 组只引用现有模型入口；工具合同、schema 和执行授权仍由原声明提供。 */
export const TOOL_GROUPS = [
  {id: 'conversation', names: ['ask_user']},
  {id: 'known_file', names: ['read_file', 'ask_user']},
  {id: 'workspace', names: ['read_file', 'ls', 'glob', 'grep', 'ask_user']},
  {id: 'authoring', names: ['read_file', 'edit_file', 'write_file', 'execute'], anchors: ['edit_file', 'write_file', 'execute']},
  {id: 'diagnosis', names: ['read_file', 'grep', 'run_isolated_read_command']},
  {id: 'web', names: ['web_search', 'web_read', 'ask_user']},
  {id: 'recall', names: ['session_search', 'memory_search', 'read_context_artifact']},
  {id: 'project', names: ['research_project_status', 'research_inspect_workflow', 'research_list_artifacts', 'research_read_artifact', 'research_read_proposals']},
  {id: 'stage', names: ['research_run_stage', 'research_cancel_stage_run', 'research_approve_gate', 'research_propose_change']},
  {id: 'literature_search', names: ['research_search_literature', 'research_read_literature_search', 'research_search_literature_plan']},
  {id: 'literature_import', names: ['research_add_literature', 'research_literature_status', 'research_cancel_literature_import', 'research_retry_literature_processing', 'research_cancel_literature_processing', 'ask_user']},
  {id: 'evidence', names: ['research_search_knowledge', 'research_read_knowledge_context', 'research_search_scientific_knowledge', 'research_read_scientific_context', 'research_validate_scientific_evidence', 'research_list_evidence']},
  {id: 'evidence_capture', names: ['research_capture_evidence', 'research_batch_read']},
  {id: 'writing', names: ['research_prepare_writing_context', 'research_inspect_writing', 'research_lint_manuscript', 'research_lint_tex', 'research_check_references', 'read_file', 'edit_file'], anchors: ['research_prepare_writing_context', 'research_inspect_writing']},
  {id: 'wiki_read', names: ['research_wiki_search', 'research_wiki_search_science', 'research_wiki_read_content', 'research_wiki_read_relations', 'research_wiki_follow', 'research_wiki_lint', 'research_compare_claims']},
  {id: 'wiki_edit', names: ['research_wiki_create', 'research_wiki_draft', 'research_wiki_update_sources', 'research_wiki_resynthesize', 'research_wiki_retry_paper']},
  {id: 'deep_read', names: ['research_request_paper_deep_knowledge', 'research_read_paper_deep_knowledge']},
  {id: 'review_read', names: ['research_review_read', 'research_review_get_query']},
  {id: 'review', names: ['research_review_execute_query', 'research_review_cancel_query', 'research_review_suggest_title', 'research_review_suggest_fulltext']},
  {id: 'figures', names: ['research_render_diagram', 'research_prepare_external_figure', 'research_prepare_result_figure', 'research_derive_results']},
  {id: 'submission', names: ['research_submission_read', 'research_collaboration_read', 'research_inspect_impact']},
  {id: 'memory_write', names: ['remember']},
  {id: 'commands', names: ['read_command', 'cancel_command', 'run_trusted_host_command']},
  {id: 'schedule', names: ['resolve_background_task_time', 'read_background_task', 'propose_background_task', 'schedule_background_task', 'ask_user']},
  {id: 'schedule_change', names: ['read_background_task', 'update_background_task', 'cancel_background_task', 'ask_user']},
  {id: 'settings', names: ['roc_self_config', 'ask_user']},
  {id: 'delete', names: ['delete_file', 'ask_user']},
  {id: 'delegate', names: ['task']},
  {id: 'planning', names: ['write_todos']}
] as const;

export const PLAN_TOOL_GROUPS: ReadonlySet<string> = new Set([
  'conversation', 'known_file', 'workspace', 'web', 'recall', 'project', 'evidence', 'wiki_read', 'review_read', 'submission'
]);

export const toolGroupStateSchema = z.object({
  version: z.literal(2), authorityVersion: z.string(), scopeId: z.string(), group: z.string(),
  callSequence: z.number().int().nonnegative()
}).strict();
export type ToolGroupState = z.infer<typeof toolGroupStateSchema>;
export type ToolGroup = Readonly<{id: string; names: readonly string[]; mcp: boolean}>;
