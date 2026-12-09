import {z} from 'zod';
import {researchReviewProtocolInspectionSchema} from '../../../shared/schemas/research-systematic-review';
import {researchReviewSearchInspectionSchema, researchReviewSearchPoolResultSchema} from '../../../shared/schemas/research-review-search';
import {researchReviewCorpusInspectionSchema, researchReviewCorpusHitResultSchema} from '../../../shared/schemas/research-review-corpus';
import {researchReviewScreeningPlanInspectionSchema, researchReviewScreeningFrozenPhaseSchema,
  researchReviewScreeningSuggestionInspectionSchema} from '../../../shared/schemas/research-review-screening';
import {researchReviewFullTextFrozenPhaseSchema, researchReviewFullTextSuggestionInspectionSchema} from '../../../shared/schemas/research-review-fulltext-screening';
import {researchReviewFullTextBindingInspectionSchema} from '../../../shared/schemas/research-review-fulltext';
import {researchReviewExtractionInspectionSchema} from '../../../shared/schemas/research-review-extraction';
import {researchReviewPilotReportSchema} from '../../../shared/schemas/research-review-pilot';
import {researchReviewQualityPlanInspectionSchema, researchReviewQualityAssessmentInspectionSchema} from '../../../shared/schemas/research-review-quality';
import {researchReviewStudiesInspectionSchema} from '../../../shared/schemas/research-review-studies';
import {researchReviewReportInspectionSchema} from '../../../shared/schemas/research-review-report';
import {researchReviewLinksSchema} from '../../../shared/schemas/research-review-links';
import {researchDocumentRunSchema, researchDocumentBlockSchema} from '../../../shared/schemas/research-documents';
import {researchDocumentPreviewRequestSchema} from '../../../shared/schemas/research-document-preview';

const count = z.number().int().nonnegative();
const page = <S extends z.ZodType>(item: S) => z.strictObject({offset: count, limit: z.number().int().positive(),
  total: count, hasMore: z.boolean(), items: z.array(item)});
const list = <S extends z.ZodType>(item: S) => z.strictObject({limit: z.number().int().positive(), capped: z.boolean(), items: z.array(item)});
const corpus = researchReviewCorpusInspectionSchema;
const phase = researchReviewScreeningFrozenPhaseSchema;
const fulltext = researchReviewFullTextFrozenPhaseSchema;
const titlePage = z.strictObject(phase.shape).pick({plan: true, phase: true, counts: true, reviewHash: true, freezeHash: true}).extend({
  frozenAt: phase.shape.freeze.unwrap().shape.frozenAt.nullable(), page: page(phase.shape.items.element),
  frozenAuthorityPage: page(phase.shape.freeze.unwrap().shape.authority.shape.items.element).nullable(), reviewLinks: researchReviewLinksSchema
});
const fulltextPage = z.strictObject(fulltext.shape).pick({plan: true, phase: true, titleFreezeHash: true, counts: true, reviewHash: true, freezeHash: true}).extend({
  frozenAt: fulltext.shape.freeze.unwrap().shape.frozenAt.nullable(), page: page(fulltext.shape.items.element),
  frozenAuthorityPage: page(fulltext.shape.freeze.unwrap().shape.authority.shape.items.element).nullable(), reviewLinks: researchReviewLinksSchema
});
const report = researchReviewReportInspectionSchema;
const reportBody = report.shape.body.shape;
const reportBasis = report.pick({bodyHash: true, currentProtocol: true, sourcesCurrent: true}).extend({
  projectId: reportBody.projectId, corpusId: reportBody.corpusId, basis: reportBody.basis, counts: reportBody.counts,
  searchCoverageComplete: reportBody.searchCoverageComplete, reviewLinks: researchReviewLinksSchema
});
export const reviewReportPageSchemas = {
  counts: reportBasis,
  queries: reportBasis.extend({section: z.literal('queries'), page: page(reportBody.queries.element)}),
  records: reportBasis.extend({section: z.literal('records'), page: page(reportBody.records.element)}),
  exclusions: reportBasis.extend({section: z.literal('exclusions'), page: page(reportBody.exclusions.element)}),
  evidence: reportBasis.extend({section: z.literal('evidence'), page: page(reportBody.evidenceTable.element.extend({
    referenceStatus: report.shape.evidenceStatus.element
  }))})
};

/** Exact adapter projections, derived from the same schemas as their capability outputs. */
export const reviewReadResultSchemas = {
  protocols: list(researchReviewProtocolInspectionSchema),
  protocol: researchReviewProtocolInspectionSchema.extend({reviewLinks: researchReviewLinksSchema}),
  searches: list(researchReviewSearchInspectionSchema),
  search: researchReviewSearchInspectionSchema.safeExtend({reviewLinks: researchReviewLinksSchema}),
  search_pool: researchReviewSearchPoolResultSchema,
  corpora: list(corpus.pick({snapshotHash: true, currentProtocol: true, identifiedRecords: true, queryCount: true, searchCoverageComplete: true}).extend({
    corpusId: corpus.shape.snapshot.shape.id, versionId: corpus.shape.snapshot.shape.request.shape.versionId
  })),
  corpus: corpus.pick({snapshotHash: true, currentProtocol: true, identifiedRecords: true, queryCount: true, searchCoverageComplete: true}).extend({
    basis: corpus.shape.snapshot.omit({hits: true}), page: page(corpus.shape.snapshot.shape.hits.element), reviewLinks: researchReviewLinksSchema
  }),
  hit: researchReviewCorpusHitResultSchema,
  screening_plan: researchReviewScreeningPlanInspectionSchema,
  title_phase: titlePage,
  fulltext_phase: fulltextPage,
  title_suggestions: z.array(researchReviewScreeningSuggestionInspectionSchema),
  fulltext_suggestions: z.array(researchReviewFullTextSuggestionInspectionSchema),
  fulltext_binding: researchReviewFullTextBindingInspectionSchema,
  fulltext_content: z.strictObject({binding: researchReviewFullTextBindingInspectionSchema,
    selection: researchDocumentPreviewRequestSchema.omit({projectId: true}), coordinateHash: z.string().regex(/^[a-f0-9]{64}$/u).nullable(),
    run: researchDocumentRunSchema, pageCount: count, page: page(researchDocumentBlockSchema)}),
  extraction: researchReviewExtractionInspectionSchema,
  extraction_pilot: researchReviewPilotReportSchema,
  quality_plan: researchReviewQualityPlanInspectionSchema.nullable(),
  quality_assessment: researchReviewQualityAssessmentInspectionSchema.nullable(),
  studies: researchReviewStudiesInspectionSchema.nullable(),
  report: z.union(Object.values(reviewReportPageSchemas))
};
export const reviewReadResultSchema = z.union(Object.values(reviewReadResultSchemas));
