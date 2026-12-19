import { z } from 'zod';
import {researchClaimCreateRequestSchema} from './research-evidence';
import {researchExperimentFileSchema} from './research-experiments';
import { researchArtifactKindSchema, researchStageSchema } from './research';
import { researchIdeaCanvasContentSchema } from './research-ideas';
import { researchSearchPlanSchema } from './research-search-plan';
import {scientificReviewOutputSchema} from './research-scientific-review';
import { executionNodeBindingSchema, executionOriginSchema, frozenExecutionInputsSchema, toolProtocolVersionSchema } from './execution';

export const stageExecutionSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  toolProtocolVersion: toolProtocolVersionSchema,
  nodeBinding: executionNodeBindingSchema,
  origin: executionOriginSchema,
  frozenInputs: frozenExecutionInputsSchema
}).strict();

const id = z.string().trim().min(1);
export const researchModelSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('app_default') }).strict(),
  z.object({ kind: z.literal('model'), providerId: id, modelId: id }).strict()
]);

export const researchStagePolicySchema = z.object({
  projectId: id,
  stage: researchStageSchema,
  tier: z.enum(['fast', 'balanced', 'deep']),
  model: researchModelSelectionSchema,
  maxSteps: z.number().int().min(2).max(100).optional(),
  timeoutMs: z.number().int().min(1000).max(600000).optional()
}).strict();

export const researchStagePoliciesRequestSchema = z.object({ projectId: id }).strict();
export const researchStageRunStartRequestSchema = z.object({
  projectId: id,
  expectedStage: researchStageSchema,
  instruction: z.string().trim().min(1).max(10000),
  requestId: id
}).strict();
export const researchStageRunIdRequestSchema = z.object({ projectId: id, runId: id }).strict();
export const researchStageRunRetryRequestSchema = researchStageRunIdRequestSchema.extend({ requestId: id }).strict();
export const researchStageRunsRequestSchema = z.object({ projectId: id, limit: z.number().int().positive().max(200) }).strict();

export const researchStageOutputSchema = z.object({
  title: z.string().trim().min(1).max(300),
  markdown: z.string().trim().min(1).max(60000),
  claims: researchClaimCreateRequestSchema.omit({projectId: true, artifactId: true}).array().max(200),
  sections: z.array(z.object({
    title: z.string().trim().min(1).max(300),
    claimIndexes: z.array(z.number().int().nonnegative()).min(1).max(200)
  }).strict()).max(100),
  ideaCanvas: researchIdeaCanvasContentSchema.optional(),
  searchPlan: researchSearchPlanSchema.optional(),
  scientificReview: scientificReviewOutputSchema.optional(),
  verdict: z.enum(['ready', 'revise', 'uncertain'])
}).strict();

export const writingHandleSchema = z.strictObject({
  contextId: id, basisDigest: z.string().regex(/^[a-f0-9]{64}$/u), sectionTitle: z.string().min(1).max(300),
  anchorArtifactId: id, createdAt: id.optional(), freshness: z.literal('stored_not_rechecked')
});

// Host observations only. A bounded sample of verified output bytes is not a
// reviewed metric, a full-file read, or a visual inspection.
const productionMaterialReceiptSchema = z.discriminatedUnion('status', [
  z.strictObject({
    artifactId: id, status: z.literal('result_text_observed'),
    file: researchExperimentFileSchema.extend({area: z.literal('output')}),
    offset: z.number().int().nonnegative(), chars: z.number().int().positive().max(8000),
    totalChars: z.number().int().positive()
  }),
  z.strictObject({
    artifactId: id, status: z.literal('result_text_unavailable'),
    reason: z.enum(['no_output_files', 'no_previewable_result_file', 'candidate_previews_unavailable'])
  })
]);
export const stageHandoffSchema = z.strictObject({
  reads: z.array(z.strictObject({artifactId: id, tool: z.enum(['read_artifact', 'read_review_report', 'inspect_production_input']),
    section: z.literal('summary').optional()})),
  writingContexts: z.array(writingHandleSchema).max(100),
  productionMaterials: z.array(productionMaterialReceiptSchema).optional()
});

export const researchStageRunSchema = z.object({
  id,
  executionSnapshot: stageExecutionSnapshotSchema.nullable(),
  taskId: id.nullable(),
  projectId: id,
  stage: researchStageSchema,
  requestId: id,
  parentRunId: id.nullable(),
  retryOfRunId: id.nullable(),
  reviewCycleId: id.nullable(),
  revisionRound: z.number().int().min(0).max(2),
  role: id,
  outputKind: researchArtifactKindSchema,
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted']),
  instruction: z.string(),
  skillIds: z.array(id),
  skillHash: id,
  toolNames: z.array(id),
  inputArtifactIds: z.array(id),
  handoff: stageHandoffSchema.optional(),
  outputArtifactIds: z.array(id),
  policy: researchStagePolicySchema,
  providerId: id.nullable(),
  modelId: id.nullable(),
  modelVersion: id.nullable(),
  error: z.string().nullable(),
  createdAt: id,
  startedAt: id.nullable(),
  endedAt: id.nullable()
}).strict();

export const researchArtifactContentRequestSchema = z.object({ projectId: id, artifactId: id }).strict();
export const researchArtifactContentSchema = z.object({
  artifactId: id,
  projectId: id,
  runId: id,
  output: researchStageOutputSchema,
  createdAt: id
}).strict();

export const researchReviewCycleSchema = z.object({
  projectId: id,
  originArtifactId: id,
  manuscriptArtifactId: id,
  revisionRound: z.number().int().min(0).max(2),
  status: z.enum(['reviewing', 'revision_required', 'accepted']),
  reportArtifactIds: z.array(id),
  updatedAt: id
}).strict();
