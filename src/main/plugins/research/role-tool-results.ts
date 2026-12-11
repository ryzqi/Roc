import {z} from 'zod';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';
import {researchTemplateSchema} from '../../../shared/schemas/research';
import {researchEvidenceSchema} from '../../../shared/schemas/research-evidence';
import {researchInspectedEvidenceSchema} from '../../../shared/schemas/research-evidence-source';
import {researchEvidenceRelationSchema} from '../../../shared/schemas/research-evidence-relations';
import {claimComparisonSchema} from '../../../shared/schemas/research-claim-comparison';
import {researchProductionInputFileSchema} from '../../../shared/schemas/research-production-inputs';
import {researchExperimentExecutionSchema, researchExperimentFileSchema, researchExperimentEnvironmentSchema,
  researchWorkspaceFileSchema} from '../../../shared/schemas/research-experiments';
import {researchFigureRunSchema, researchFigurePublicationSchema, researchFigureRendererEnvironmentSchema} from '../../../shared/schemas/research-figures';
import {researchExportExecutionSchema} from '../../../shared/schemas/research-exports';
import {researchPythonEnvironmentOperationSchema, researchPythonEnvironmentSnapshotSchema,
  researchPythonEnvironmentStatusSchema} from '../../../shared/schemas/research-python-environments';
import {writingContextResultSchema, writingGroundingResultSchema, writingImpactResultSchema} from '../../../shared/schemas/research-writing-context';
import {knowledgeSearchResultViewSchema} from '../agent/research-tool-results';
import {knowledgeContextResultSchema} from '../../../shared/schemas/research-knowledge-context';

const id = z.string().min(1), count = z.number().int().nonnegative(), hash = z.string().regex(/^[a-f0-9]{64}$/u);
const page = {content: z.string(), totalChars: count, nextOffset: count.nullable()};
// A bounded prefix may contain only whitespace even when the complete source is
// nonblank; the view must preserve that text rather than reject or normalize it.
const evidence = researchEvidenceSchema.extend({excerpt: z.string(), excerptChars: count});
const experiment = researchExperimentExecutionSchema.pick({ownerRunId: true, status: true, error: true, artifactId: true})
  .extend({experimentId: id, requestId: id, fileCount: count});
const figure = researchFigureRunSchema.pick({ownerRunId: true, status: true, error: true, artifactId: true})
  .extend({runId: id, requestId: id, fileCount: count});
const exportSummary = researchExportExecutionSchema.pick({ownerRunId: true, status: true, error: true, artifactId: true, approval: true})
  .extend({exportId: id, requestId: id});
const relation = researchEvidenceRelationSchema.shape;
const environment = researchPythonEnvironmentSnapshotSchema.shape;

/** Exact model-facing projections; pagination content stays text with its original byte/offset semantics. */
export const roleResults = {
  writingContext: defineToolResult(writingContextResultSchema),
  writingGrounding: defineToolResult(writingGroundingResultSchema),
  writingImpact: defineToolResult(writingImpactResultSchema),
  writingInspection: defineToolResult(z.discriminatedUnion('check', [
    z.strictObject({check: z.literal('grounding'), result: writingGroundingResultSchema}),
    z.strictObject({check: z.literal('impact'), result: writingImpactResultSchema})
  ])),
  sourceLineage: defineToolResult(z.strictObject({kind: z.enum(['migration', 'replacement']), evidenceId: id, ...page})),
  evidencePage: defineToolResult(z.strictObject({evidenceId: id, ...page})),
  evidenceSource: defineToolResult(z.strictObject({evidenceId: id, sourceDigest: hash,
    referenceStatus: researchInspectedEvidenceSchema.shape.referenceStatus,
    excerptPage: z.strictObject({mode: z.enum(['quote', 'page']), totalChars: count, nextOffset: count.nullable(),
      reference: z.strictObject({evidenceId: id, sourceDigest: hash, start: count, end: count, quote: z.string()}).nullable()}), ...page})),
  claimComparison: defineToolResult(claimComparisonSchema),
  relations: defineToolResult(z.strictObject({total: count, items: z.array(z.strictObject({
    id: relation.id, claimId: relation.claimId, claimVersion: relation.claimVersion, evidenceId: relation.evidenceId,
    kind: relation.kind, status: relation.status, condition: relation.condition, version: relation.version,
    sourceDigest: relation.sourceDigest, proposer: relation.proposer, reviewer: relation.reviewer,
    reviewedAt: relation.reviewedAt, invalidatedReason: relation.invalidatedReason, excerpt: z.string(), excerptChars: count}))})),
  productionPage: defineToolResult(z.strictObject({artifactId: id, section: z.enum(['summary', 'files', 'environment']), ...page})),
  productionFile: defineToolResult(z.discriminatedUnion('binary', [
    z.strictObject({artifactId: id, file: researchProductionInputFileSchema, binary: z.literal(true), message: z.string()}),
    z.strictObject({artifactId: id, file: researchProductionInputFileSchema, binary: z.literal(false), ...page})])),
  reviewReport: defineToolResult(z.strictObject({artifactId: id, ...page, readProgress: z.strictObject({
    reports: z.array(z.strictObject({artifactId: id, complete: z.boolean(), nextUnreadOffset: count.nullable()})),
    allReportsRead: z.boolean(), nextAction: z.string()})})),
  knowledgeSearch: defineToolResult(z.union([
    knowledgeSearchResultViewSchema.extend({hits: z.array(knowledgeSearchResultViewSchema.shape.hits.element.extend({context: knowledgeContextResultSchema.optional()}))}),
    z.strictObject({scope: z.literal('frozen_review_evidence'), total: count,
      hits: z.array(z.strictObject({evidenceId: id, sourceDigest: hash, excerpt: z.string(), excerptChars: count}))})])),
  capturedEvidence: defineToolResult(evidence),
  evidenceList: defineToolResult(z.strictObject({total: count, items: z.array(evidence)})),
  artifactPage: defineToolResult(z.strictObject({artifactId: id, ...page})),
  workspaceRead: defineToolResult(researchWorkspaceFileSchema.pick({path: true, sha256: true, revision: true}).extend(page)),
  workspaceWrite: defineToolResult(researchWorkspaceFileSchema.pick({path: true, sha256: true, size: true, revision: true})),
  pythonOperation: defineToolResult(researchPythonEnvironmentOperationSchema),
  pythonStatus: defineToolResult(researchPythonEnvironmentStatusSchema),
  pythonEnvironments: defineToolResult(z.strictObject({total: count, items: z.array(z.strictObject({
    runtime: z.strictObject({kind: z.literal('python'), environmentId: environment.id, expectedHash: hash}),
    version: environment.version, platform: environment.platform, architecture: environment.architecture,
    recordedAt: environment.recordedAt, codeHash: environment.codeHash, lockFiles: environment.lockFiles}))})),
  experimentEnvironment: defineToolResult(researchExperimentEnvironmentSchema.pick({runtime: true, version: true, platform: true, architecture: true})
    .extend({expectedEnvironmentHash: hash, ...page})),
  experiment: defineToolResult(experiment),
  experimentRead: defineToolResult(experiment.extend({files: z.array(researchExperimentFileSchema), nextFileOffset: count.nullable(),
    file: researchExperimentFileSchema.extend(page).optional()})),
  figureEnvironment: defineToolResult(researchFigureRendererEnvironmentSchema.extend({expectedEnvironmentHash: hash})),
  figure: defineToolResult(figure),
  figurePublication: defineToolResult(researchFigurePublicationSchema.pick({artifactId: true, runId: true, status: true, replacesFigureId: true})
    .extend({figureId: id})),
  templateRead: defineToolResult(z.strictObject({path: z.string(), sha256: hash, ...page})),
  templateWrite: defineToolResult(z.strictObject({path: z.string(), sha256: hash, size: count})),
  templateCompile: defineToolResult(z.strictObject({templateId: researchTemplateSchema.shape.id,
    revision: researchTemplateSchema.shape.revision, status: researchTemplateSchema.shape.status, errors: researchTemplateSchema.shape.errors})),
  export: defineToolResult(exportSummary)
};
