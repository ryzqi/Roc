import {z} from 'zod';
import {StateSchema} from '@langchain/langgraph';

// LangChain 对每个 hook 仅投影其声明的状态；所有读取组的中间件必须共享此字段。
export const toolGroupMiddlewareStateSchema = new StateSchema({rocToolGroup: z.unknown().optional()});

/** Optional extensions to the stable core in surface.ts. Group IDs remain compatible;
 * tool contracts, schemas and execution authorization still come from the frozen manifest. */
export const TOOL_GROUPS = [
  {id: 'conversation', purpose: 'Clarify the user request', names: ['ask_user']},
  {id: 'known_file', purpose: 'Read a known file', names: ['read_file', 'ask_user']},
  {id: 'workspace', purpose: 'Find and inspect files; read only', names: ['read_file', 'ls', 'glob', 'grep', 'ask_user']},
  {id: 'authoring', purpose: 'Write or edit files and run authorized tests', names: ['read_file', 'edit_file', 'write_file', 'execute'], anchors: ['edit_file', 'write_file', 'execute']},
  {id: 'diagnosis', purpose: 'Inspect files and run isolated read-only commands', names: ['read_file', 'grep', 'run_isolated_read_command']},
  {id: 'web', purpose: 'Search and read public web sources', names: ['web_search', 'web_read', 'ask_user']},
  {id: 'recall', purpose: 'Read session context and memory', names: ['recall', 'read_context_artifact']},
  {id: 'project', purpose: 'Read project status and artifacts', names: ['research_project_status', 'artifact_read']},
  {id: 'literature_search', purpose: 'Find literature and read search results', names: ['research_search_literature', 'research_read_literature_search']},
  {id: 'literature_import', purpose: 'Import selected literature and read progress', names: ['research_add_literature', 'research_literature_status', 'ask_user']},
  {id: 'evidence', purpose: 'Search and validate scientific evidence', names: ['research_search_knowledge', 'research_search_scientific_knowledge', 'read_evidence_context', 'research_validate_scientific_evidence', 'inspect_evidence']},
  {id: 'evidence_capture', purpose: 'Capture evidence for this project', names: ['research_capture_evidence']},
  {id: 'writing', purpose: 'Prepare and inspect manuscript context', names: ['research_prepare_writing_context', 'research_inspect_writing', 'read_file', 'edit_file'], anchors: ['research_prepare_writing_context', 'research_inspect_writing']},
  {id: 'wiki_read', purpose: 'Read wiki pages and scientific objects', names: ['wiki_search', 'wiki_read', 'inspect_evidence']},
  {id: 'deep_read', purpose: 'Read published deep-reading results', names: ['research_read_paper_deep_knowledge']},
  {id: 'review_read', purpose: 'Read existing review progress and snapshots', names: ['research_review_read']},
  {id: 'memory_write', purpose: 'Save applicable memory', names: ['remember']},
  {id: 'delete', purpose: 'Delete an authorized workspace target', names: ['delete', 'ask_user']},
  {id: 'delegate', purpose: 'Delegate to authorized subagents', names: ['task']}
] as const;

export const PLAN_TOOL_GROUPS: ReadonlySet<string> = new Set([
  'conversation', 'known_file', 'workspace', 'web', 'recall', 'project', 'evidence', 'wiki_read', 'review_read'
]);

export const toolGroupStateSchema = z.object({
  version: z.literal(3), authorityVersion: z.string(), scopeId: z.string(), group: z.string(),
  callSequence: z.number().int().nonnegative()
}).strict();
export type ToolGroupState = z.infer<typeof toolGroupStateSchema>;
export type ToolGroup = Readonly<{
  id: string; names: readonly string[]; mcp: boolean; purpose: string; builtin?: boolean; serviceId?: string
}>;
