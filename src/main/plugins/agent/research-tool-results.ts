import {z} from 'zod';
import {researchArtifactSchema, researchProjectSchema, researchStageSchema, researchStageStatusSchema,
  researchWorkflowSnapshotSchema, researchKnowledgeSearchHitSchema, researchKnowledgeSearchResultSchema} from '../../../shared/schemas/research';
import {researchStageRunSchema, researchStageOutputSchema, stageHandoffSchema} from '../../../shared/schemas/research-runs';
import {researchArtifactInspectResultSchema} from '../../../shared/schemas/research-artifact-inspector';
import {researchEvidenceSchema} from '../../../shared/schemas/research-evidence';
import {researchProseLintReportSchema, researchProseFindingSchema} from '../../../shared/schemas/research-prose';

const count = z.number().int().nonnegative(), next = count.nullable();
export const artifactSummarySchema = researchArtifactSchema.pick({id: true, stage: true, kind: true, title: true, status: true, path: true, updatedAt: true})
  .extend({id: z.string().min(1)});
export const runSummarySchema = researchStageRunSchema.pick({taskId: true, stage: true, status: true, role: true, outputKind: true,
  error: true, outputArtifactIds: true, startedAt: true, endedAt: true}).extend({runId: researchStageRunSchema.shape.id});
export const overviewResultSchema = z.strictObject({
  project: researchProjectSchema.pick({id: true, title: true, language: true, status: true, workspacePath: true}).extend({goal: researchProjectSchema.shape.description}),
  currentStage: researchStageSchema, stageStatus: researchStageStatusSchema.nullable(), gateRequired: z.boolean(), gateApproved: z.boolean(),
  activeRunId: z.string().nullable(), lastError: z.string().nullable(), lastEvent: researchWorkflowSnapshotSchema.shape.lastEvent,
  stages: z.array(z.strictObject({stage: researchStageSchema, status: researchStageStatusSchema, artifacts: count})), artifactCount: count, nextAction: z.string(),
  nextActionActor: z.enum(['agent', 'human']).optional(), nextActionSubjectIds: z.array(z.string()).optional()
});
const snapshot = researchArtifactInspectResultSchema.shape.snapshot;
export const artifactReadResultSchema = z.union([
  z.strictObject({artifact: artifactSummarySchema, version: snapshot.shape.version, hasContent: z.boolean(),
    writingContexts: stageHandoffSchema.shape.writingContexts.optional(),
    sections: snapshot.shape.manuscript.unwrap().unwrap().shape.sections, claimsOffset: count, totalClaims: count, nextClaimsOffset: next, claims: snapshot.shape.claims}),
  z.strictObject({artifact: artifactSummarySchema, version: snapshot.shape.version, hasContent: z.literal(false), note: z.string()}),
  z.strictObject({artifact: artifactSummarySchema, version: snapshot.shape.version, hasContent: z.literal(true), title: researchStageOutputSchema.shape.title,
    verdict: researchStageOutputSchema.shape.verdict, markdown: z.string(), markdownOffset: count, markdownChars: count, nextMarkdownOffset: next,
    claimsOffset: count, totalClaims: count, nextClaimsOffset: next, sections: researchStageOutputSchema.shape.sections,
    claims: z.array(researchStageOutputSchema.shape.claims.element.pick({subjectType: true, status: true, content: true, evidenceIds: true}))})
]);
export const texLintResultSchema = researchProseLintReportSchema.extend({totalFindings: count, nextOffset: next});
export const manuscriptLintResultSchema = researchProseLintReportSchema.pick({artifactId: true, artifactTitle: true, language: true, valeVersion: true,
  target: true, cache: true, counts: true, truncated: true, droppedUnits: true}).extend({
  artifactId: z.string().min(1), findings: z.array(researchProseFindingSchema.pick({claimId: true, sectionIndex: true, sectionTitle: true, line: true,
    severity: true, check: true, message: true, match: true})), totalFindings: count, nextOffset: next
});
export const evidenceListResultSchema = z.strictObject({total: count, offset: count, nextOffset: next,
  evidence: z.array(researchEvidenceSchema.pick({id: true, title: true, sourceType: true, locator: true, documentId: true, chunkId: true, sourceVersion: true, excerpt: true})
    .extend({excerptChars: count, excerptTruncated: z.boolean()}))});
const ranking = researchKnowledgeSearchResultSchema.shape.ranking.shape;
export const knowledgeSearchResultViewSchema = researchKnowledgeSearchResultSchema.pick({query: true, generatedAt: true}).extend({
  coverage: ranking.coverage, degradation: ranking.degradation, route: ranking.route, reranker: ranking.reranker.shape.status,
  hits: z.array(researchKnowledgeSearchHitSchema.omit({keywordRank: true, vectorRank: true, rrfScore: true}).extend({
    contentChars: count, indexedVersion: ranking.candidates.element.shape.indexedVersion, score: researchKnowledgeSearchHitSchema.shape.rrfScore
  }))
});
export const gateOutcomeSchema = z.strictObject({decision: z.enum(['approve', 'revise', 'reject']), currentStage: researchStageSchema,
  status: researchStageStatusSchema.nullable(), next: z.string()});
