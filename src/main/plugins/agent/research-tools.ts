import {artifactPageSchema, evidencePageSchema, artifactCountSchema} from '../research/research-read-pages';
import {splitsSurrogatePair} from '../../../shared/utf16';
import {selectedResearchBinding} from './research-tool-compatibility';
import {createWritingTools, WRITING_TOOL_DESCRIPTORS} from './writing-tools';
import {createPaperDeepTools, PAPER_DEEP_TOOL_DESCRIPTORS} from './paper-deep-tools';
import {createWikiTools, WIKI_TOOL_DESCRIPTORS} from './wiki-tools';
import {knowledgeSearchView} from '../research/knowledge-consumption';
import {knowledgeContextRequestSchema, knowledgeContextResultSchema} from '../../../shared/schemas/research-knowledge-context';
import {createScientificTools, scientificToolNames} from './scientific-tools';
import type {ResearchKnowledgeSearchResult} from '../../../shared/types';
import {researchDiagramRequestSchema, researchDiagramResultSchema} from '../../../shared/schemas/research-diagrams';
import {withResearchDiagramSignal} from '../research/diagram-service';
import type {ResearchGateReviewContext} from '../../../shared/schemas/research-gate-review';
import {researchArtifactVersionsSchema} from '../../../shared/schemas/research-artifact-version';
import {researchArtifactInspectResultSchema} from '../../../shared/schemas/research-artifact-inspector';
import { DynamicStructuredTool } from '@langchain/core/tools';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { Annotation, END, START, StateGraph, interrupt } from '@langchain/langgraph';
import { tool } from 'langchain';
import { z } from 'zod';

import { createLiteratureTools, createLiteratureProcessingTools, literatureProcessingToolNames } from './literature-tools';
import {createReviewTools, REVIEW_TOOL_DESCRIPTORS} from './review-tools';
import {createResearchWorkflowTools, RESEARCH_WORKFLOW_TOOL_DESCRIPTORS, workflowGuidance} from './research-workflow-tools';
import {createResearchProposalTools, RESEARCH_PROPOSAL_TOOL_DESCRIPTORS} from './research-proposal-tools';
import {createResearchResultTools, RESEARCH_RESULT_TOOL_DESCRIPTORS} from './research-result-tools';
import {createResearchImpactTools, RESEARCH_IMPACT_TOOL_DESCRIPTORS} from './research-impact-tools';
import {createResearchSubmissionTools,RESEARCH_SUBMISSION_TOOL_DESCRIPTORS} from './research-submission-tools';
import {createResearchCollaborationTools,RESEARCH_COLLABORATION_TOOL_DESCRIPTORS} from './research-collaboration-tools';
import {createReviewQueryTools, REVIEW_QUERY_TOOL_DESCRIPTORS, type DispatchReviewQuery} from './review-query-tools';
import { researchStageSchema, researchArtifactSchema } from '../../../shared/schemas/research';
import {researchStageRunSchema} from '../../../shared/schemas/research-runs';
import {referenceCheckRequestSchema, referenceCheckReportSchema} from '../../../shared/schemas/research-reference-check';
import {withLiteratureContext} from '../../services/literature-context';
import type { ResearchProseLintReport } from '../../../shared/schemas/research-prose';
import {researchTexLintRequestSchema} from '../../../shared/schemas/research-prose';
import type {
  ResearchArtifact,
  ResearchArtifactContent,
  ResearchEvidence,
  ResearchProject,
  ResearchStageRun,
  ResearchWorkflowSnapshot
} from '../../../shared/types';
import type { RocCapabilityRegistry } from '../../kernel/types';
import {runWithoutCapabilityOperationContext} from '../../kernel/capability-operation-context';
import {RocDomainError} from '../../services/errors';
import {registerResearchBatchReadTargets} from './research-batch-runtime';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';
import {toolDiscovery} from '../../services/deep-agent/tools/definitions/discovery';
import {researchEvidenceCaptureRequestSchema, researchEvidenceSchema} from '../../../shared/schemas/research-evidence';
import {artifactReadResultSchema, overviewResultSchema, runSummarySchema, texLintResultSchema, manuscriptLintResultSchema,
  evidenceListResultSchema, knowledgeSearchResultViewSchema, gateOutcomeSchema} from './research-tool-results';

/**
 * 对话代理在绑定研究项目后拿到的科研工具。工具本体只做两件事：
 * 把项目身份钉死在路由参数上，以及把 capability 的返回压成模型能读的规模。
 * 阶段推进与闸门都走界面同一条 capability，不另起一套流程。
 */
export type ResearchToolDescriptor = {
  name: string;
  scope: 'app' | 'workspace' | 'memory' | 'network' | 'external';
  effectClass: 'none' | 'network_read' | 'external_call' | 'host_execution' | 'workspace_mutation';
  riskLevel: 'none' | 'low' | 'medium' | 'high' | 'critical';
  executionScopes: Array<'main' | 'subagent'>;
};

const readScopes: ResearchToolDescriptor['executionScopes'] = ['main', 'subagent'];

/** 工具名与权限的唯一来源：manifest 和工具装配都读这张表，避免两处漂移。 */
export const RESEARCH_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  ...WIKI_TOOL_DESCRIPTORS,
  ...PAPER_DEEP_TOOL_DESCRIPTORS,
  ...WRITING_TOOL_DESCRIPTORS,
  ...REVIEW_TOOL_DESCRIPTORS,
  ...RESEARCH_WORKFLOW_TOOL_DESCRIPTORS,
  ...RESEARCH_PROPOSAL_TOOL_DESCRIPTORS,
  ...RESEARCH_RESULT_TOOL_DESCRIPTORS,
  ...RESEARCH_IMPACT_TOOL_DESCRIPTORS,
  ...RESEARCH_SUBMISSION_TOOL_DESCRIPTORS,
  ...RESEARCH_COLLABORATION_TOOL_DESCRIPTORS,
  ...REVIEW_QUERY_TOOL_DESCRIPTORS,
  { name: scientificToolNames.search, scope: 'memory', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: scientificToolNames.context, scope: 'memory', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: scientificToolNames.validate, scope: 'memory', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_project_status', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_overview', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_list_artifacts', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_read_artifact', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_lint_manuscript', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_check_references', scope: 'network', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_render_diagram', scope: 'workspace', effectClass: 'workspace_mutation', riskLevel: 'medium', executionScopes: ['main'] },
  { name: 'research_lint_tex', scope: 'workspace', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_list_evidence', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_stage_runs', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_search_knowledge', scope: 'memory', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_read_knowledge_context', scope: 'memory', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_search_literature', scope: 'network', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_search_literature_plan', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_read_literature_search', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_add_literature', scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_get_literature_import', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_literature_status', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_cancel_literature_import', scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] },
  { name: literatureProcessingToolNames.get, scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main'] },
  { name: literatureProcessingToolNames.retry, scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] },
  { name: literatureProcessingToolNames.cancel, scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_capture_evidence', scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_run_stage', scope: 'app', effectClass: 'external_call', riskLevel: 'medium', executionScopes: ['main'] },
  { name: 'research_cancel_stage_run', scope: 'app', effectClass: 'external_call', riskLevel: 'medium', executionScopes: ['main'] },
  { name: 'research_approve_gate', scope: 'app', effectClass: 'external_call', riskLevel: 'high', executionScopes: ['main'] }
];

const GATE_TOOL_NAME = 'research_approve_gate';
const maxInlineChars = 12000;
const artifactListResult = defineToolResult(z.object({total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(), nextOffset: z.number().int().nonnegative().nullable(),
  artifacts: z.array(researchArtifactSchema.pick({id: true, stage: true, kind: true, title: true, status: true, path: true, updatedAt: true}))
}).strict(), {
  discovery: {domain: 'stage', taskTags: ['artifacts'], produces: ['artifact.artifactId']},
  handles: result => result.artifacts.length ? ['artifact.artifactId'] : []
});

const statusRunSchema = researchStageRunSchema.pick({taskId: true, projectId: true, stage: true, status: true,
  role: true, outputKind: true, error: true, outputArtifactIds: true, createdAt: true, startedAt: true, endedAt: true,
  parentRunId: true, retryOfRunId: true}).extend({runId: researchStageRunSchema.shape.id});
const projectStatusResultSchema = z.discriminatedUnion('view', [
  z.object({view: z.literal('summary'), readAt: z.string(), verification: z.literal('workflow_state'),
    data: overviewResultSchema,
    failures: z.array(z.object({stage: researchStageSchema, status: z.string(), runId: z.string().nullable(), error: z.string()}).strict()),
    limitations: z.array(z.string())}).strict(),
  z.object({view: z.literal('runs'), readAt: z.string(), verification: z.literal('stored_receipt'),
    data: z.union([statusRunSchema.extend(researchStageRunSchema.pick({inputArtifactIds: true, handoff: true}).shape),
      z.object({runs: z.array(statusRunSchema), offset: z.number().int().min(0).max(199),
      limit: z.number().int().min(1).max(50), nextOffset: z.number().int().nonnegative().nullable(),
      historyLimit: z.literal(200), historyLimitReached: z.boolean()}).strict()]),
    limitations: z.array(z.string()).optional()}).strict()
]);
const projectStatusResult = defineToolResult(projectStatusResultSchema, {
  handles: result => {
    if (result.view !== 'runs') return [];
    if ('runs' in result.data) return result.data.runs.length ? ['stage.runId'] : [];
    return ['stage.runId', ...(result.data.inputArtifactIds.length || result.data.outputArtifactIds.length ? ['artifact.artifactId'] : []),
      ...(result.data.handoff?.writingContexts.length ? ['writing.contextId'] : [])];
  }
});

const overviewResult = defineToolResult(overviewResultSchema);
const artifactReadResult = defineToolResult(artifactReadResultSchema, {
  handles: result => 'version' in result ? ['artifact.version', ...(result.writingContexts?.length ? ['writing.contextId'] : [])] : []
});
const diagramResult = defineToolResult(researchDiagramResultSchema);
const texLintResult = defineToolResult(texLintResultSchema);
const referencesResult = defineToolResult(referenceCheckReportSchema);
const manuscriptLintResult = defineToolResult(manuscriptLintResultSchema);
const evidenceListResult = defineToolResult(evidenceListResultSchema, {
  handles: result => result.evidence.length ? ['evidence.evidenceId'] : []
});
const stageRunResult = defineToolResult(runSummarySchema, {handles: () => ['stage.runId']});
const stageRunsResult = defineToolResult(z.union([runSummarySchema, z.strictObject({runs: z.array(runSummarySchema)})]), {
  handles: result => 'runId' in result || result.runs.length ? ['stage.runId'] : []
});
const knowledgeSearchResult = defineToolResult(knowledgeSearchResultViewSchema, {
  handles: result => result.hits.length ? ['knowledge.chunkId', 'knowledge.indexedVersion', 'knowledge.documentId'] : []
});
const knowledgeContextResult = defineToolResult(knowledgeContextResultSchema);
const captureEvidenceResult = defineToolResult(researchEvidenceSchema, {handles: () => ['evidence.evidenceId']});
const startRunResult = defineToolResult(runSummarySchema.extend({note: z.string()}), {handles: () => ['stage.runId']});
const gateResult = defineToolResult(gateOutcomeSchema);

export function createResearchTools(input: {
  capabilities: RocCapabilityRegistry;
  projectId: string;
  threadId?: string;
  runId?: string;
  signal: AbortSignal;
  dispatchStage: (request: import('../../../shared/types').ResearchStageRunStartRequest) => Promise<ResearchStageRun>;
  dispatchReviewQuery: DispatchReviewQuery;
  /** Omit only when building the complete inventory or testing historical implementations. */
  frozenToolNames?: ReadonlySet<string>;
}): StructuredToolInterface[] {
  const projectId = input.projectId;
  const invoke = async <TOutput>(name: string, request: unknown): Promise<TOutput> => {
    input.signal.throwIfAborted();
    const result = await input.capabilities.invoke<unknown, TOutput>(name, request, input.signal);
    input.signal.throwIfAborted();
    return result;
  };
  const workflow = async (): Promise<ResearchWorkflowSnapshot> =>
    await invoke<ResearchWorkflowSnapshot>('research.workflow.get', { id: projectId });
  const overview = async () => ({
    project: await invoke<ResearchProject>('research.projects.get', {id: projectId}),
    snapshot: await workflow(),
    artifactCount: artifactCountSchema.parse(await invoke('research.artifacts.count', {projectId}))
  });
  const getRun = (runId: string) => invoke<ResearchStageRun>('research.workflow.getRun', {projectId, runId});
  const listRuns = (limit: number) => invoke<ResearchStageRun[]>('research.workflow.listRuns', {projectId, limit});
  const workflowTools = createResearchWorkflowTools(input);
  const runFields = {
    runId: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(50).optional(),
    offset: z.number().int().min(0).max(199).optional()
  };
  const statusSchema = z.object({
    view: z.enum(['summary', 'runs']),
    ...runFields
  }).strict().pipe(z.discriminatedUnion('view', [
    z.object({view: z.literal('summary')}).strict(),
    z.object({view: z.literal('runs'), ...runFields}).strict().refine(
      request => request.runId === undefined || (request.offset === undefined && request.limit === undefined), 'research_run_pagination_requires_list')
  ]));

  const gateState = Annotation.Root({
    note: Annotation<string | undefined>(),
    reviewError: Annotation<string | null>(),
    outcome: Annotation<ReturnType<typeof summarizeGateOutcome> | null>()
  });
  const gateGraph = new StateGraph(gateState).addNode('review', async (state) => {
    const {note} = state;
    // These two calls only read review state. They must not publish the gate tool's
    // effect before interrupt(); the transition below retains its operation context.
    const snapshot = await runWithoutCapabilityOperationContext(workflow);
    const current = snapshot.stages.find((entry) => entry.stage === snapshot.currentStage);
    if (current === undefined) throw new Error('research_stage_not_found');
    if (current.status !== 'waiting_approval') {
      throw new Error(`research_gate_not_waiting_approval:${current.status}`);
    }
    const isReview = current.stage === 'review';
    const review = await runWithoutCapabilityOperationContext(() => invoke<ResearchGateReviewContext>('research.workflow.gateReview', {
      projectId, expectedStage: current.stage, artifactId: null
    }));
    const artifactLinks = review.artifactLinks;
    const searchPlanReview = review.searchPlan === null ? null : {
      searchPlan: review.searchPlan, searchPlanHash: review.searchPlanHash
    };
    const resume = interrupt({
      kind: 'approval',
      request: {
        actionRequests: [{
          name: GATE_TOOL_NAME,
          args: {
            projectId,
            stage: current.stage,
            artifactLinks,
            reviewError: state.reviewError,
            ...(searchPlanReview === null ? {} : searchPlanReview),
            summary: isReview
              ? '确认审稿结论：接受正文则进入导出，要求修订则回到修订阶段，退回则重跑本阶段。'
              : '确认本阶段产物是否可以进入下一阶段。'
          },
          description: '人工闸门'
        }],
        // 审稿阶段有第三态（要求修订）；其他阶段的闸门只有通过/退回。
        reviewConfigs: [{
          actionName: GATE_TOOL_NAME,
          allowedDecisions: isReview ? ['approve', 'revise', 'reject'] : ['approve', 'reject']
        }]
      }
    }) as { decisions?: Array<{ type?: unknown; message?: unknown; reviewedSearchPlanHash?: unknown; reviewedArtifactVersions?: unknown }> };
    try {
      const decision = resume.decisions?.[0];
      const type = decision?.type;
      const decisionNote = typeof decision?.message === 'string' ? decision.message : note;
      const reviewedArtifactVersions = (): Array<{artifactId: string; version: string}> => {
        const parsed = researchArtifactVersionsSchema.safeParse(decision?.reviewedArtifactVersions);
        if (!parsed.success) throw new Error('research_artifact_review_required');
        const expected = new Map(artifactLinks.map(link => [link.artifactId, link.expectedVersion]));
        if (parsed.data.length !== expected.size || parsed.data.some(value => !expected.has(value.artifactId))) {
          throw new Error('research_artifact_review_set_changed');
        }
        if (parsed.data.some(value => expected.get(value.artifactId) !== value.version)) {
          throw new Error('research_artifact_review_changed');
        }
        return parsed.data;
      };
      if (type === 'approve') {
        if ((searchPlanReview !== null && decision?.reviewedSearchPlanHash !== searchPlanReview.searchPlanHash) ||
            (searchPlanReview === null && decision?.reviewedSearchPlanHash !== undefined)) {
          throw new Error('research_search_plan_approval_changed');
        }
        const transitioned = await invoke<ResearchWorkflowSnapshot>('research.workflow.transition', {
          projectId,
          expectedStage: current.stage,
          action: 'approve', expectedArtifactVersions: reviewedArtifactVersions(),
          ...(searchPlanReview === null ? {} : {expectedSearchPlanHash: searchPlanReview.searchPlanHash}),
          ...(isReview ? { reviewDecision: 'accept' as const } : {})
        });
        return {outcome: summarizeGateOutcome('approve', transitioned), reviewError: null};
      }
      // 要求修订批准本轮审稿结论并进入正文修订；退回则重做审稿报告，
      // 不能要求用户先确认有误报告的证据关系，也不能将退回变成批准。
      if (isReview && type === 'revise') {
        const transitioned = await invoke<ResearchWorkflowSnapshot>('research.workflow.transition', {
          projectId,
          expectedStage: current.stage,
          action: 'approve', expectedArtifactVersions: reviewedArtifactVersions(),
          reviewDecision: 'revise' as const,
          ...(decisionNote === undefined ? {} : { note: decisionNote })
        });
        return {outcome: summarizeGateOutcome('revise', transitioned), reviewError: null};
      }
      if (type !== 'reject') {
        throw new Error('research_gate_decision_invalid');
      }
      const transitioned = await invoke<ResearchWorkflowSnapshot>('research.workflow.transition', {
        projectId,
        expectedStage: current.stage,
        action: 'reject', expectedArtifactVersions: reviewedArtifactVersions(),
        note: decisionNote ?? '用户要求重做本阶段。'
      });
      return {outcome: summarizeGateOutcome('reject', transitioned), reviewError: null};
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const code = error instanceof RocDomainError ? error.code : error.message;
      if (![
        'research_artifact_review_required', 'research_artifact_review_set_changed', 'research_artifact_review_changed',
        'research_search_plan_approval_changed', 'research_figure_review_changed', 'research_export_review_changed',
        'research_relation_review_required', 'research_relation_conflict',
        'research_export_semantic_snapshot_required', 'research_export_semantic_snapshot_changed'
      ].includes(code)) throw error;
      return {outcome: null, reviewError: error.message};
    }
  }).addEdge(START, 'review').addConditionalEdges('review', state => state.outcome === null ? 'review' : END).compile();

  return registerResearchBatchReadTargets([
    ...createWikiTools(input),
    ...createPaperDeepTools(input),
    ...createWritingTools(input),
    ...createReviewTools(input),
    ...workflowTools,
    ...createResearchProposalTools(input),
    ...createResearchResultTools(input),
    ...createResearchImpactTools(input),
    ...createResearchSubmissionTools(input),
    ...createResearchCollaborationTools(input),
    ...createReviewQueryTools(input),
    ...createScientificTools(input),
    projectStatusResult.bind(tool(async request => {
      if (request.view === 'summary') {
        const {project, snapshot, artifactCount} = await overview();
        return projectStatusResult.parse({view: request.view, readAt: new Date().toISOString(), verification: 'workflow_state',
          data: summarizeOverview(project, snapshot, artifactCount),
          failures: snapshot.stages.filter(stage => stage.lastError !== null)
            .map(stage => ({stage: stage.stage, status: stage.status, runId: stage.activeRunId, error: stage.lastError})),
          limitations: ['本次查询的持久状态；多次读取不是原子快照，项目状态不代表运行或工件检查通过。']});
      }
      const runStatus = (run: ResearchStageRun) => ({...summarizeRun(run), projectId: run.projectId,
        createdAt: run.createdAt, parentRunId: run.parentRunId, retryOfRunId: run.retryOfRunId});
      if (request.runId !== undefined) {
        const run = await getRun(request.runId);
        return projectStatusResult.parse({view: request.view, readAt: new Date().toISOString(), verification: 'stored_receipt',
          data: {...runStatus(run), inputArtifactIds: run.inputArtifactIds, ...(run.handoff && {handoff: run.handoff})}});
      }
      const offset = request.offset ?? 0, limit = request.limit ?? 10;
      // The existing repository exposes a recent-history window of at most 200,
      // not a total count or stable cursor. Never imply older history is exhausted.
      const queryLimit = Math.min(offset + limit + 1, 200);
      const runs = await listRuns(queryLimit);
      const end = Math.min(offset + limit, 200);
      return projectStatusResult.parse({view: request.view, readAt: new Date().toISOString(), verification: 'stored_receipt',
        data: {runs: runs.slice(offset, end).map(runStatus), offset, limit,
          nextOffset: runs.length > end ? end : null, historyLimit: 200,
          historyLimitReached: runs.length === 200},
        limitations: ['最近运行按当前顺序分页；新增运行会改变偏移。historyLimitReached 表示窗口已满，nextOffset=null 不证明更早历史不存在；已知 runId 可直接读取。']});
    }, {
      name: 'research_project_status', schema: statusSchema,
      metadata: {modelMetadataSource: 'roc', toolCatalog: {
        domain: 'stage', taskTags: ['overview', 'status'],
        aliases: ['项目状态', '阶段状态', 'research_overview', 'research_stage_runs'],
        produces: ['stage.runId', 'artifact.artifactId', 'writing.contextId'], exemplars: [
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {view: 'summary'}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {view: 'runs', offset: 0, limit: 10}}
      ]}},
      description: '只读项目状态。summary 查阶段、闸门与失败；runs 按 runId 读固定输入和回执，或分页读最近最多 200 次。handoff.reads 仅记录已完整返回的必读材料，缺回执不能推断已读。stored_receipt 不验证当前文件。'
    })),
    ...selectedResearchBinding(input.frozenToolNames, 'research_overview', name => overviewResult.bind(tool(async () => {
      const {project, snapshot, artifactCount} = await overview();
      return summarizeOverview(project, snapshot, artifactCount);
    }, {
      name,
      metadata: toolDiscovery('stage', ['overview']),
      description: '读取当前研究项目的目标、当前阶段、阶段状态、人工闸门、工件数量和下一步建议。任何阶段操作前先看这里。',
      schema: z.object({}).strict()
    }))),
    artifactListResult.bind(tool(async ({stage, offset = 0, limit = 30}) => {
      const {total, items} = artifactPageSchema.parse(await invoke('research.artifacts.listPage',
        {projectId, ...(stage === undefined ? {} : {stage}), offset, limit}));
      assertPageOffset(offset, total, 'research_artifact_offset_out_of_range');
      return artifactListResult.parse({total, offset, nextOffset: offset + limit < total ? offset + limit : null,
        artifacts: items.map(artifactSummary)});
    }, {
      name: 'research_list_artifacts',
      description: '分页列出当前项目的阶段产物摘要，可按 stage 过滤。跟随 nextOffset 续读；列表是实时的，项目变动可能改变偏移。',
      schema: z.object({stage: researchStageSchema.optional(), offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(60).optional()}).strict()
    })),
    artifactReadResult.bind(tool(async ({ artifactId, markdownOffset = 0, markdownLimit = maxInlineChars, claimsOffset = 0, claimsLimit = 40 }) => {
      const artifact = await invoke<ResearchArtifact>('research.artifacts.get', { id: artifactId });
      if (artifact.projectId !== projectId) throw new Error('research_artifact_project_mismatch');
      if (artifact.kind === 'manuscript') {
        const {snapshot} = researchArtifactInspectResultSchema.parse(await invoke('research.artifacts.inspect',
          {projectId, artifactId, expectedVersion: null}));
        if (snapshot.artifact.projectId !== projectId || snapshot.artifact.id !== artifactId) throw new Error('research_artifact_project_mismatch');
        assertPageOffset(markdownOffset, 0, 'research_artifact_markdown_offset_out_of_range');
        assertPageOffset(claimsOffset, snapshot.claims.length, 'research_artifact_claims_offset_out_of_range');
        return artifactReadResult.parse({artifact: artifactSummary(snapshot.artifact), version: snapshot.version, hasContent: snapshot.manuscript != null,
          ...(snapshot.origin?.handoff && {writingContexts: snapshot.origin.handoff.writingContexts}),
          sections: snapshot.manuscript?.sections ?? [], claimsOffset, totalClaims: snapshot.claims.length,
          nextClaimsOffset: claimsOffset + claimsLimit < snapshot.claims.length ? claimsOffset + claimsLimit : null,
          claims: snapshot.claims.slice(claimsOffset, claimsOffset + claimsLimit)});
      }
      const content = await invoke<ResearchArtifactContent | null>('research.artifacts.content', { projectId, artifactId });
      assertPageOffset(markdownOffset, content?.output.markdown.length ?? 0, 'research_artifact_markdown_offset_out_of_range');
      assertPageOffset(claimsOffset, content?.output.claims.length ?? 0, 'research_artifact_claims_offset_out_of_range');
      if (content === null) {
        return artifactReadResult.parse({ artifact: artifactSummary(artifact), hasContent: false, note: '该产物没有结构化内容，请直接读取工作目录文件。' });
      }
      const {markdown} = content.output;
      if (splitsSurrogatePair(markdown, markdownOffset)) throw new Error('research_artifact_markdown_offset_splits_code_point');
      let end = Math.min(markdown.length, markdownOffset + markdownLimit);
      if (splitsSurrogatePair(markdown, end)) end--;
      if (end === markdownOffset && end < markdown.length) throw new Error('research_artifact_markdown_limit_splits_code_point');
      return artifactReadResult.parse({
        artifact: artifactSummary(artifact),
        hasContent: true,
        title: content.output.title,
        verdict: content.output.verdict,
        markdown: markdown.slice(markdownOffset, end),
        markdownOffset,
        markdownChars: markdown.length,
        nextMarkdownOffset: end < markdown.length ? end : null,
        claimsOffset,
        totalClaims: content.output.claims.length,
        nextClaimsOffset: claimsOffset + claimsLimit < content.output.claims.length ? claimsOffset + claimsLimit : null,
        claims: content.output.claims.slice(claimsOffset, claimsOffset + claimsLimit).map((claim) => ({
          subjectType: claim.subjectType, status: claim.status, content: claim.content, evidenceIds: claim.evidenceIds
        })),
        sections: content.output.sections
      });
    }, {
      name: 'research_read_artifact',
      metadata: toolDiscovery('stage', ['artifacts'], {prerequisites: ['research:research_list_artifacts'],
        consumes: ['artifact.artifactId'], produces: ['artifact.version', 'writing.contextId']}),
      description: '用 artifactId 读取已保存产物。普通产物分别分页 markdown/claims；稿件返回章节、version 和完整 Claim 内容页。writingContexts 是成稿时的候选依据，用稿件 ID 和 contextId 调 research_inspect_writing 复核。沿各自 next 偏移续读，版本变化则重读。',
      schema: z.object({
        artifactId: z.string().trim().min(1).describe('Exact artifact ID from research_list_artifacts, a stage receipt, or an earlier artifact read; not a file path.'),
        markdownOffset: z.number().int().nonnegative().optional().describe('Zero-based UTF-16 character offset for non-manuscript markdown. Default 0; continue with nextMarkdownOffset.'),
        markdownLimit: z.number().int().min(1).max(maxInlineChars).optional().describe('Maximum markdown characters, 1–12000; default 12000. Manuscripts expose body text through claims instead.'),
        claimsOffset: z.number().int().nonnegative().optional().describe('Zero-based claim index. Default 0; continue with nextClaimsOffset. Section claimIndexes refer to this full list.'),
        claimsLimit: z.number().int().min(1).max(40).optional().describe('Maximum complete claims, 1–40; default 40. Use a smaller page for long paragraphs.')
      }).strict()
    })),
    diagramResult.bind(tool(async request => withResearchDiagramSignal(input.signal, async () =>
      diagramResult.parse(await invoke('research.diagrams.render', {...request, projectId}))), {
      name: 'research_render_diagram',
      description: '将工作区已保存的 .mmd 静态流程图/时序图/状态图/类图/ER图生成 SVG、PNG、PDF。输出在 diagrams/<id>，包含源码快照和哈希清单，可在文件栏打开。拒绝配置指令、HTML和外部资源。它不是定量数据图，不表示科研验证。expectedHash 可锁定源码版本。',
      schema: researchDiagramRequestSchema.omit({projectId: true})
    })),
    texLintResult.bind(tool(async ({offset, limit, ...request}) => {
      const report = await invoke<ResearchProseLintReport>('research.prose.lintTex', {...request, projectId});
      return texLintResult.parse({...report, findings: report.findings.slice(offset, offset + limit), totalFindings: report.findings.length,
        nextOffset: offset + limit < report.findings.length ? offset + limit : null});
    }, {
      name: 'research_lint_tex',
      metadata: toolDiscovery('writing', ['lint']),
      description: '检查项目工作区已保存的单个 .tex 文件。返回字节哈希、原文件行列位置和未展开宏/省略环境等覆盖限制；不含未保存编辑，不递归检查 input/include。expectedHash 可锁定版本。不能把无告警称为全文通过。',
      schema: researchTexLintRequestSchema.omit({projectId: true}).extend({offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(200).default(100)})
    })),
    referencesResult.bind(tool(async ({ids, titleSearch}) => withLiteratureContext({owner: `thread:${input.threadId ?? 'research'}`, projectId, signal: input.signal},
      async () => referencesResult.parse(await invoke('research.library.checkReferences', {projectId, ids, titleSearch}))), {
      name: 'research_check_references',
      metadata: toolDiscovery('writing', ['references']),
      description: '核对当前项目文库条目的 DOI、题名、作者和年份。最多10项；发送 DOI 到外部元数据服务。缺 DOI 时可设 titleSearch=true，发送题名和第一作者查询最多3个候选/服务，候选始终待人工复核。分别返回 Crossref/OpenAlex 的字段差异、撤稿观察、响应哈希和错误。consistent 只表示字段一致，不是可信度证明；unknown/needs_review 必须人工复核。只读，不改引用。',
      schema: referenceCheckRequestSchema.omit({projectId: true})
    })),
    manuscriptLintResult.bind(tool(async ({ artifactId, offset, limit }) => {
      const artifact = await invoke<ResearchArtifact>('research.artifacts.get', { id: artifactId });
      if (artifact.projectId !== projectId) throw new Error('research_artifact_project_mismatch');
      const report = await invoke<ResearchProseLintReport>('research.prose.lint', { projectId, artifactId });
      // 报告可能很长（上限 2000 条），按 severity 先给汇总再分页给明细，
      // 既不丢信息也不把整份报告塞进上下文。
      return manuscriptLintResult.parse({ artifactId, artifactTitle: report.artifactTitle, language: report.language,
        valeVersion: report.valeVersion, target: report.target, cache: report.cache, counts: report.counts, truncated: report.truncated,
        droppedUnits: report.droppedUnits,
        findings: report.findings.slice(offset, offset + limit).map((finding) => ({
          claimId: finding.claimId, sectionIndex: finding.sectionIndex, sectionTitle: finding.sectionTitle,
          line: finding.line, severity: finding.severity, check: finding.check,
          message: finding.message, match: finding.match
        })),
        totalFindings: report.findings.length,
        nextOffset: offset + limit < report.findings.length ? offset + limit : null });
    }, {
      name: 'research_lint_manuscript',
      metadata: toolDiscovery('writing', ['lint'], {prerequisites: ['research:research_list_artifacts'], consumes: ['artifact.artifactId']}),
      description: '用随包的确定性检查器检查正文的措辞与证据口径（模糊限定词、无出处的「有研究表明」、超出证据的论断、冗余表达）。'
        + '每条命中有 claimId 与行号。写审稿意见或修订前先跑一次，不要凭印象断言文稿没问题。',
      schema: z.object({ artifactId: z.string().trim().min(1), offset: z.number().int().nonnegative(),
        limit: z.number().int().min(1).max(200) }).strict()
    })),
    evidenceListResult.bind(tool(async ({ offset = 0, limit = 60 }) => {
      const {total, items} = evidencePageSchema.parse(await invoke('research.evidence.listPage',
        {projectId, offset, limit, previewChars: 800}));
      assertPageOffset(offset, total, 'research_evidence_offset_out_of_range');
      return evidenceListResult.parse({
        total,
        offset,
        nextOffset: offset + limit < total ? offset + limit : null,
        evidence: items.map(entry => ({
          id: entry.id, title: entry.title, sourceType: entry.sourceType, locator: entry.locator,
          documentId: entry.documentId, chunkId: entry.chunkId, sourceVersion: entry.sourceVersion,
          excerpt: entry.excerpt, excerptChars: entry.excerptChars,
          excerptTruncated: entry.excerpt.length < entry.excerptChars
        }))
      });
    }, {
      name: 'research_list_evidence',
      metadata: toolDiscovery('evidence', ['read', 'pagination'], {produces: ['evidence.evidenceId']}),
      description: '分页读取已保存的证据 ID、定位及至多 800 字符预览；按 nextOffset 续读。核实原文时按 documentId 检索并读取版本匹配的上下文。证据存在不等于人工确认支持。',
      schema: z.object({
        offset: z.number().int().nonnegative().optional().describe('Zero-based item offset. Default 0; use the previous response nextOffset to continue.'),
        limit: z.number().int().min(1).max(60).optional().describe('Maximum evidence entries per page, 1–60. Default 60; use a smaller page when only locating a few sources.')
      }).strict()
    })),
    ...selectedResearchBinding(input.frozenToolNames, 'research_stage_runs', name => stageRunsResult.bind(tool(async ({ runId, limit }) => {
      if (runId !== undefined) {
        return summarizeRun(await getRun(runId));
      }
      const runs = await listRuns(limit ?? 10);
      return stageRunsResult.parse({ runs: runs.map(summarizeRun) });
    }, {
      name,
      metadata: toolDiscovery('stage', ['status'], {produces: ['stage.runId']}),
      description: '查看阶段运行状态。传 runId 看单次；不传则列出最近若干次。启动阶段运行后用这个跟进。',
      schema: z.object({ runId: z.string().trim().min(1).optional(), limit: z.number().int().min(1).max(50).optional() }).strict()
    }))),
    knowledgeSearchResult.bind(tool(async ({ query, limit, documentId }) => {
      const result = await invoke<ResearchKnowledgeSearchResult>(
        'research.knowledge.search',
        { query, projectId, limit: limit ?? 6, ...(documentId ? {documentId} : {}), embeddingConfigId: null }
      );
      return [knowledgeSearchResult.parse(knowledgeSearchView(result)), result.ranking];
    }, {
      name: 'research_search_knowledge',
      metadata: toolDiscovery('evidence', ['retrieval'], {produces: ['knowledge.chunkId', 'knowledge.indexedVersion', 'knowledge.documentId']}),
      responseFormat: 'content_and_artifact',
      description: '检索当前项目和全局已索引材料（含文献、文件和笔记）。可按 documentId 限定。命中返回预览、chunkId、indexedVersion 和定位；查看 coverage/degradation，不把预览当完整原文。',
      schema: z.object({ query: z.string().trim().min(1), documentId: z.string().optional(), limit: z.number().int().min(1).max(20).optional() }).strict()
    })),
    knowledgeContextResult.bind(tool(async request => knowledgeContextResult.parse(await invoke('research.knowledge.context', {...request, projectId})), {
      name: 'research_read_knowledge_context',
      metadata: toolDiscovery('evidence', ['context'], {prerequisites: ['research:research_search_knowledge'],
        consumes: ['knowledge.chunkId', 'knowledge.indexedVersion']}),
      description: '用命中的 chunkId，把其 indexedVersion 传入 expectedIndexedVersion，读取父块及可选相邻块。版本变化须重新检索；预算内的文本不生成 evidenceId。',
      schema: knowledgeContextRequestSchema.omit({projectId: true})
    })),
    ...createLiteratureTools(input.capabilities, { owner: `thread:${input.threadId ?? projectId}`, projectId,
      runId: input.runId, signal: input.signal }, {
      search: 'research_search_literature', read: 'research_read_literature_search', add: 'research_add_literature',
      get: 'research_get_literature_import', cancel: 'research_cancel_literature_import'
    }, input.frozenToolNames),
    ...createLiteratureProcessingTools(input.capabilities, {owner: `thread:${input.threadId ?? projectId}`, projectId,
      runId: input.runId, signal: input.signal}, input.frozenToolNames),
    captureEvidenceResult.bind(tool(async request => {
      const evidence = await invoke<ResearchEvidence>('research.evidence.capture', { ...request, projectId });
      return captureEvidenceResult.parse({ ...evidence, excerpt: clip(evidence.excerpt, 4000) });
    }, {
      name: 'research_capture_evidence',
      metadata: toolDiscovery('evidence', ['capture'], {prerequisites: ['research:research_search_knowledge'],
        consumes: ['knowledge.chunkId'], produces: ['evidence.evidenceId']}),
      description: '核对原文后保存可定位片段，返回证据 id（evidenceId）。chunkId 必须真实；用同一次读取的 indexedVersion 填 expectedIndexedVersion 防止版本错用。笔记或无定位片段不可捕获，也不审核主张。',
      schema: researchEvidenceCaptureRequestSchema.omit({projectId: true})
    })),
    startRunResult.bind(tool(async ({ stage, instruction }) => {
      const snapshot = await workflow();
      const expectedStage = stage ?? snapshot.currentStage;
      const resolvedInstruction = instruction ?? await defaultStageInstruction(invoke, projectId, expectedStage);
      const run = await input.dispatchStage({
        projectId, expectedStage, instruction: resolvedInstruction, requestId: randomRequestId()
      });
      return startRunResult.parse({
        ...summarizeRun(run),
        note: '阶段运行已提交；按 runId 查运行回执，不把提交当作完成。'
      });
    }, {
      name: 'research_run_stage',
      metadata: toolDiscovery('stage', ['execution'], {prerequisites: ['research:research_overview'],
        aliases: ['启动当前阶段', '启动阶段运行', 'start research stage'], produces: ['stage.runId']}),
      description: '启动当前阶段的后台运行，返回 runId 和状态，不等待完成。stage 仅锁定当前阶段，不可跳阶段；已有活动运行时查询它而非重复提交。',
      schema: z.object({ stage: researchStageSchema.optional(), instruction: z.string().trim().min(1).max(10000).optional() }).strict()
    })),
    stageRunResult.bind(tool(async ({ runId }) => summarizeRun(await invoke<ResearchStageRun>('research.workflow.cancelRun', { projectId, runId })), {
      name: 'research_cancel_stage_run',
      metadata: toolDiscovery('stage', ['cancel'], {prerequisites: ['research:research_stage_runs'], consumes: ['stage.runId']}),
      description: '按 runId 取消排队或运行中的阶段任务，不回滚已提交产物。返回实际状态。',
      schema: z.object({ runId: z.string().trim().min(1) }).strict()
    })),
    // 闸门工具自己发 interrupt：用户在对话里点批准/退回，决定后才真正推进流程。
    // 这里不用 manifest 的 approvalPolicy，否则 approvalPolicy 会先拦一次工具调用，语义变成"是否允许调用这个工具"。
    gateResult.bind(new DynamicStructuredTool({
      name: GATE_TOOL_NAME,
      metadata: toolDiscovery('stage', ['gate'], {prerequisites: ['research:research_overview']}),
      description: '当前阶段为 waiting_approval 时，请用户审核所列工件版本。批准推进；退回重做本阶段；审稿阶段另可要求修订正文。工具不替用户决定。',
      schema: z.object({ note: z.string().trim().max(2000).optional() }),
      func: async ({note}, _runManager, config) => {
        const result = await gateGraph.invoke({note, reviewError: null, outcome: null}, config);
        if (result.outcome === null) throw new Error('research_gate_outcome_missing');
        return gateResult.parse(result.outcome);
      }
    }))
  ]);
}

/** 闸门结果回给模型：说清落在哪个阶段，以及下一步该做什么。 */
function summarizeGateOutcome(decision: 'approve' | 'revise' | 'reject', snapshot: ResearchWorkflowSnapshot) {
  const stage = snapshot.stages.find((entry) => entry.stage === snapshot.currentStage);
  const next: Record<typeof decision, string> = {
    approve: snapshot.projectStatus === 'completed' ? '最后一道闸门已通过，项目已完成。' : '闸门已通过，可以开始下一阶段。',
    revise: '已要求修订。依据当前稿件和本轮报告运行修订阶段；修订稿获批后回到审稿阶段。',
    reject: '已退回，当前阶段需要重做。'
  };
  return gateResult.parse({
    decision,
    currentStage: snapshot.currentStage,
    status: stage?.status ?? null,
    next: next[decision]
  });
}

function artifactSummary(artifact: ResearchArtifact) {
  return {
    id: artifact.id, stage: artifact.stage, kind: artifact.kind, title: artifact.title,
    status: artifact.status, path: artifact.path, updatedAt: artifact.updatedAt
  };
}

function assertPageOffset(offset: number, total: number, errorCode: string): void {
  if (offset > total) throw new Error(errorCode);
}

function summarizeRun(run: ResearchStageRun) {
  return stageRunResult.parse({
    runId: run.id, taskId: run.taskId, stage: run.stage, status: run.status, role: run.role, outputKind: run.outputKind,
    error: run.error, outputArtifactIds: run.outputArtifactIds, startedAt: run.startedAt, endedAt: run.endedAt
  });
}

function summarizeOverview(project: ResearchProject, snapshot: ResearchWorkflowSnapshot, artifactCount: number) {
  const current = snapshot.stages.find((entry) => entry.stage === snapshot.currentStage);
  return overviewResult.parse({
    project: {
      id: project.id, title: project.title, goal: project.description, language: project.language,
      status: project.status, workspacePath: project.workspacePath
    },
    currentStage: snapshot.currentStage,
    stageStatus: current?.status ?? null,
    gateRequired: current?.gateRequired ?? false,
    gateApproved: current?.gateApproved ?? false,
    activeRunId: current?.activeRunId ?? null,
    lastError: current?.lastError ?? null,
    lastEvent: snapshot.lastEvent,
    stages: snapshot.stages.map((entry) => ({ stage: entry.stage, status: entry.status, artifacts: entry.artifactIds.length })),
    artifactCount,
    nextAction: workflowGuidance(snapshot).nextActions[0]?.instruction ??
      (snapshot.projectStatus === 'completed' ? '项目已完成。' : '先核对当前阶段与人工闸门。')
  });
}

/** 阶段指令留空时用研究目标，与界面「没有手写指令就用研究目标」一致。 */
async function defaultStageInstruction(
  invoke: <TOutput>(name: string, request: unknown) => Promise<TOutput>,
  projectId: string,
  stage: string
): Promise<string> {
  const project = await invoke<ResearchProject>('research.projects.get', { id: projectId });
  return `继续研究项目「${project.title}」的${stage}阶段。研究目标：${project.description}`;
}

function clip(text: string, max: number = maxInlineChars): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…（已截断，共 ${text.length} 字符）`;
}

function randomRequestId(): string {
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
