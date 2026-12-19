import {tool} from '@langchain/core/tools';
import {z} from 'zod';
import type {RocCompositeBackend} from './backend';
import {validateRocFileToolPath} from './filesystem-tool-contract';
import {defineToolResult} from './tools/definitions/result-contract';

export const FILE_EDIT_TOOL_VERSION = 'roc-file-edit-v3';
const version = z.string().regex(/^[a-f0-9]{64}$/u);
const editResultSchema = z.object({path: z.string(), occurrences: z.number().int().positive()}).strict();
const editResult = defineToolResult(z.union([editResultSchema, editResultSchema.extend({
  previousVersion: version, version,
  changes: z.array(z.object({index: z.number().int().nonnegative(), occurrences: z.number().int().positive()}).strict()).min(1)
}), z.object({path: z.string(), state: z.literal('rejected'), effectOutcome: z.literal('not_applied'), error: z.string()}).strict()]));

const replacement = z.object({
  old_string: z.string().min(1).describe('Exact current text; preserve whitespace and enough context for a unique match.'),
  new_string: z.string(),
  replace_all: z.boolean().optional().describe('Replace every occurrence only when each occurrence should change.')
}).strict();

/** 单一事务入口：先验证整批替换，再发布一次。 */
export function createFileEditTool(backend: RocCompositeBackend, authority: {canWrite: boolean}) {
  return editResult.bind(tool(async input => {
    if (!authority.canWrite) throw new Error('edit_file_permission_denied');
    const validation = validateRocFileToolPath(input.file_path);
    if (!validation.ok) throw new Error(validation.error);
    if (input.file_path.startsWith('/skills')) throw new Error('edit_file_permission_denied');
    if (!backend.editTransaction) throw new Error('edit_transaction_unavailable');
    const result = await backend.editTransaction(input.file_path, input.edits.map(edit => ({oldString: edit.old_string,
      newString: edit.new_string, replaceAll: edit.replace_all})), input.expected_version);
    if (result.state === 'rejected') return editResult.parse({path: input.file_path, state: result.state,
      effectOutcome: result.effectOutcome, error: result.error});
    if (result.error !== undefined) throw new Error(result.error);
    return editResult.parse({path: input.file_path, occurrences: result.occurrences,
      previousVersion: result.previousVersion, version: result.version, changes: result.changes});
  }, {
    name: 'edit_file',
    description: 'Edit exact text through one atomic transaction. Always supply edits, including an array of length 1 for one replacement; top-level old_string/new_string are invalid. Read current text first. A missing or ambiguous match rejects the whole list. rejected/not_applied means no edit was published; correct the input before retrying. expected_version optionally requires the full 64-character SHA-256 from a previous transaction; omit it when unavailable. After success read back or run a focused check.',
    schema: z.object({
      file_path: z.string(), edits: z.array(replacement).min(1),
      expected_version: z.string().regex(/^[a-f0-9]{64}$/u).optional().describe('Optional full 64-character lowercase SHA-256 from a prior edit transaction result. Omit when unavailable; do not use the short read_file version or invent a hash. Rejects a changed file.')
    }).strict()
  }));
}
