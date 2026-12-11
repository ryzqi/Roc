import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';

import type { ContextArtifactStore } from './context-artifact-store';

const DEFAULT_CONTEXT_ARTIFACT_SLICE_CHARS = 4_000;
const MAX_CONTEXT_ARTIFACT_SLICE_CHARS = 12_000;
const MAX_CONTEXT_ARTIFACT_RESPONSE_BYTES = 16 * 1024;

const contextArtifactReadSchema = z.object({
  artifactId: z.string().trim().min(1).describe('Exact artifactId from a context-artifact reference; not a file path.'),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/u).describe('Exact SHA-256 from the same reference; required to verify content integrity.'),
  offset: z.number().int().nonnegative().optional().describe('Zero-based UTF-16 character offset, not a line or byte offset. Default 0; use the previous page\'s nextOffset to continue.'),
  limit: z.number().int().positive().max(MAX_CONTEXT_ARTIFACT_SLICE_CHARS).optional()
    .describe(`Maximum UTF-16 units to return, subject to the response byte limit. Default ${DEFAULT_CONTEXT_ARTIFACT_SLICE_CHARS}; maximum ${MAX_CONTEXT_ARTIFACT_SLICE_CHARS}.`)
}).strict();

type ContextArtifactReadToolInput = z.infer<typeof contextArtifactReadSchema>;

export function createContextArtifactReadTool(input: {
  artifactStore: ContextArtifactStore;
  threadId: string;
  workspaceHash: string | null;
}): DynamicStructuredTool<
  typeof contextArtifactReadSchema,
  ContextArtifactReadToolInput,
  ContextArtifactReadToolInput,
  string
> {
  return new DynamicStructuredTool<
    typeof contextArtifactReadSchema,
    ContextArtifactReadToolInput,
    ContextArtifactReadToolInput,
    string
  >({
    name: 'read_context_artifact',
    description:
      'Recover a bounded slice of retained context evidence in the current thread/workspace using artifactId and sha256 from its reference. The preview is incomplete. Start at offset 0, then pass nextOffset unchanged to continue; escaped or non-ASCII text can shorten a page; complete=true and nextOffset=null mark the end. Read only the pages needed for the task.',
    schema: contextArtifactReadSchema,
    func: async (request) => {
      const artifact = input.artifactStore.readArtifact({
        artifactId: request.artifactId,
        expectedSha256: request.sha256.toLowerCase(),
        threadId: input.threadId,
        workspaceHash: input.workspaceHash
      });
      if (artifact === null) {
        throw new Error('context_artifact_not_found_or_scope_mismatch');
      }

      const offset = request.offset === undefined ? 0 : request.offset;
      if (offset > artifact.content.length) {
        throw new Error('context_artifact_offset_out_of_range');
      }
      if (splitsSurrogatePair(artifact.content, offset)) {
        throw new Error('context_artifact_offset_splits_code_point: use nextOffset from the previous page');
      }
      const limit = request.limit ?? DEFAULT_CONTEXT_ARTIFACT_SLICE_CHARS;
      const upper = Math.min(artifact.content.length, offset + limit);
      const boundary = (index: number) => splitsSurrogatePair(artifact.content, index) ? index - 1 : index;
      const render = (end: number) => JSON.stringify({
        artifactId: artifact.artifactId,
        sha256: artifact.sha256,
        kind: artifact.kind,
        expiresAt: artifact.expiresAt,
        originalChars: artifact.originalChars,
        offset,
        content: artifact.content.slice(offset, end),
        nextOffset: end === artifact.content.length ? null : end,
        complete: end === artifact.content.length
      });
      const end = boundary(upper);
      if (end === offset && offset !== artifact.content.length) {
        throw new Error('context_artifact_limit_splits_code_point: increase limit to at least 2');
      }

      const fullPage = render(end);
      if (Buffer.byteLength(fullPage) <= MAX_CONTEXT_ARTIFACT_RESPONSE_BYTES) return fullPage;
      // Search complete Unicode prefixes. Check the full page separately because the
      // terminal nextOffset=null and complete=true can shorten the JSON envelope.
      let left = offset + 1, right = end - 1, best = offset, page = '';
      while (left <= right) {
        const candidate = left + Math.floor((right - left) / 2);
        const safeEnd = boundary(candidate);
        const value = render(safeEnd);
        if (Buffer.byteLength(value) <= MAX_CONTEXT_ARTIFACT_RESPONSE_BYTES) {
          best = safeEnd;
          page = value;
          left = candidate + 1;
        } else {
          right = candidate - 1;
        }
      }
      if (best <= offset) throw new Error('context_artifact_response_budget_exceeded');
      return page;
    }
  });
}

function splitsSurrogatePair(content: string, offset: number): boolean {
  const previous = content.charCodeAt(offset - 1), next = content.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}
