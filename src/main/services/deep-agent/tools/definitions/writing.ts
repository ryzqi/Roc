import {z} from 'zod';
import {prepareWritingContextRequestSchema, writingContextRequestSchema, writingContextResultSchema,
  writingGroundingResultSchema, writingImpactResultSchema} from '../../../../../shared/schemas/research-writing-context';

export const prepareWritingInput = prepareWritingContextRequestSchema.omit({projectId: true});
export const writingInput = writingContextRequestSchema.omit({projectId: true});
export const writingCheck = z.enum(['grounding', 'impact']);

type Inspection = z.infer<typeof writingInput>;
type Reference = {artifactId: string; contextId?: string};

// The caller owns access checks and cancellation. Both agents verify the same returned identities.
export function createWritingOperations(projectId: string, invoke: (
  action: 'prepareContext' | 'checkGrounding' | 'reviewImpact', request: Reference
) => Promise<unknown>) {
  function bound<T extends {projectId: string; artifactId: string; contextId: string}>(result: T, request: Reference): T {
    if (result.projectId !== projectId || result.artifactId !== request.artifactId ||
      request.contextId !== undefined && request.contextId !== result.contextId) throw new Error('research_writing_tool_binding_invalid');
    return result;
  }
  return {
    bound,
    prepare: async (request: z.infer<typeof prepareWritingInput>) =>
      bound(writingContextResultSchema.parse(await invoke('prepareContext', request)), request),
    grounding: async (request: Inspection) =>
      bound(writingGroundingResultSchema.parse(await invoke('checkGrounding', request)), request),
    impact: async (request: Inspection) =>
      bound(writingImpactResultSchema.parse(await invoke('reviewImpact', request)), request)
  };
}
