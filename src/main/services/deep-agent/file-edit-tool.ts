import {tool} from '@langchain/core/tools';
import {z} from 'zod';
import type {RocCompositeBackend} from './backend';
import {validateRocFileToolPath} from './filesystem-tool-contract';
import {defineToolResult} from './tools/definitions/result-contract';

export const FILE_EDIT_TOOL_VERSION = 'roc-file-edit-v2';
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

/** One edit entry point: legacy exact replacement or an atomic list of replacements in one workspace file. */
export function createFileEditTool(backend: RocCompositeBackend, authority: {
  canWrite: boolean;
  replace: (input: {file_path: string; old_string: string; new_string: string; replace_all?: boolean}) => Promise<unknown>;
}) {
  return editResult.bind(tool(async input => {
    if (!authority.canWrite) throw new Error('edit_file_permission_denied');
    const validation = validateRocFileToolPath(input.file_path);
    if (!validation.ok) throw new Error(validation.error);
    if (input.file_path.startsWith('/skills')) throw new Error('edit_file_permission_denied');
    const edits = input.edits ?? [{old_string: input.old_string!, new_string: input.new_string!, replace_all: input.replace_all}];
    if (input.edits !== undefined || input.expected_version !== undefined) {
      if (!backend.editTransaction) throw new Error('edit_transaction_unavailable');
      const result = await backend.editTransaction(input.file_path, edits.map(edit => ({oldString: edit.old_string,
        newString: edit.new_string, replaceAll: edit.replace_all})), input.expected_version);
      if (result.state === 'rejected') return editResult.parse({path: input.file_path, state: result.state,
        effectOutcome: result.effectOutcome, error: result.error});
      if (result.error !== undefined) throw new Error(result.error);
      return editResult.parse({path: input.file_path, occurrences: result.occurrences,
        previousVersion: result.previousVersion, version: result.version, changes: result.changes});
    }
    const occurrences = await authority.replace({file_path: input.file_path, ...edits[0]});
    return editResult.parse({path: input.file_path, occurrences});
  }, {
    name: 'edit_file',
    description: 'Edit exact text in a file. Use old_string/new_string for one replacement, or edits for sequential replacements published atomically in one /workspace/ file. Read current text first. A missing or ambiguous match rejects the whole edits list. A rejected/not_applied result means no edit was published; read current text and correct the input before trying again. expected_version optionally requires the 64-character SHA-256 from a previous edit transaction; omit it when unavailable. Memory supports single replacement only. After success read back or run a focused check.',
    schema: z.object({
      file_path: z.string(), old_string: replacement.shape.old_string.optional(), new_string: z.string().optional(),
      replace_all: z.boolean().optional(), edits: z.array(replacement).min(1).optional(),
      expected_version: z.string().regex(/^[a-f0-9]{64}$/u).optional().describe('Optional full 64-character lowercase SHA-256 from a prior edit transaction result. Omit when unavailable; do not use the short read_file version or invent a hash. Rejects a changed file.')
    }).strict().superRefine((input, context) => {
      if (input.edits === undefined ? input.old_string === undefined || input.new_string === undefined
        : input.old_string !== undefined || input.new_string !== undefined || input.replace_all !== undefined) {
        context.addIssue({code: 'custom', message: 'Supply either edits or old_string/new_string, never both.'});
      }
    })
  }));
}
