import {createHash} from 'node:crypto';
import {artifactPageSchema, evidencePageSchema, artifactCountSchema} from '../research/research-read-pages';
import {claimComparisonToolSchema, claimComparisonSchema} from '../../../shared/schemas/research-claim-comparison';
import {splitsSurrogatePair} from '../../../shared/utf16';
import {createWritingTools, WRITING_TOOL_DESCRIPTORS} from './writing-tools';
import {createPaperDeepTools, PAPER_DEEP_TOOL_DESCRIPTORS} from './paper-deep-tools';
import {createWikiTools, WIKI_TOOL_DESCRIPTORS} from './wiki-tools';
import {knowledgeSearchView} from '../research/knowledge-consumption';
import {createScientificTools, scientificToolNames} from './scientific-tools';
import type {ResearchKnowledgeSearchResult} from '../../../shared/types';
import {researchArtifactInspectResultSchema} from '../../../shared/schemas/research-artifact-inspector';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { tool } from 'langchain';
import { z } from 'zod';

import { createLiteratureTools, createLiteratureProcessingTools } from './literature-tools';
import {createReviewTools, REVIEW_TOOL_DESCRIPTORS} from './review-tools';
import {workflowGuidance} from './research-workflow-guidance';
import type {DispatchReviewQuery} from './review-query-tools';
import { researchStageSchema, researchArtifactSchema } from '../../../shared/schemas/research';
import {researchReviewCycleSchema, researchStageRunSchema} from '../../../shared/schemas/research-runs';
import type {
  ResearchArtifact,
  ResearchArtifactContent,
  ResearchEvidence,
  ResearchProject,
  ResearchStageRun,
  ResearchWorkflowSnapshot
} from '../../../shared/types';
import type { RocCapabilityRegistry } from '../../kernel/types';
import {createResearchCapabilityInvoker} from './research-capability-invoker';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';
import {toolDiscovery} from '../../services/deep-agent/tools/definitions/discovery';
import {researchEvidenceCaptureRequestSchema, researchEvidenceSchema} from '../../../shared/schemas/research-evidence';
import {artifactReadResultSchema, overviewResultSchema, runSummarySchema,
  evidenceListResultSchema, knowledgeSearchResultViewSchema} from './research-tool-results';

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
  { name: scientificToolNames.search, scope: 'memory', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: scientificToolNames.context, scope: 'memory', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: scientificToolNames.validate, scope: 'memory', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_project_status', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'artifact_read', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'inspect_evidence', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_search_knowledge', scope: 'memory', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_search_literature', scope: 'network', effectClass: 'network_read', riskLevel: 'low', executionScopes: readScopes },
  { name: 'research_read_literature_search', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_add_literature', scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_literature_status', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main'] },
  { name: 'research_capture_evidence', scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main'] }
];

const maxInlineChars = 12000;
const artifactListResultSchema = z.object({total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(), nextOffset: z.number().int().nonnegative().nullable(),
  artifacts: z.array(researchArtifactSchema.pick({id: true, stage: true, kind: true, title: true, status: true, path: true, updatedAt: true}))
}).strict();
const artifactListResult = defineToolResult(artifactListResultSchema, {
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
  handles: result => ['artifact.version', ...('writingContexts' in result && result.writingContexts?.length ? ['writing.contextId'] : [])]
});
const evidenceListResult = defineToolResult(evidenceListResultSchema, {
  handles: result => result.evidence.length ? ['evidence.evidenceId'] : []
});
const inspectEvidenceResult = defineToolResult(z.discriminatedUnion('view', [
  z.object({view: z.literal('list'), data: evidenceListResultSchema}).strict(),
  z.object({view: z.literal('compare'), data: claimComparisonSchema}).strict()
]), {handles: result => {
  if (result.view === 'list') return evidenceListResult.contract.decodeHandles(JSON.stringify(result.data));
  return result.data.left.evidenceIds.length + result.data.right.evidenceIds.length ? ['evidence.evidenceId'] : [];
}});
const evidenceListRequestSchema = z.object({view: z.literal('list'),
  offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(60).default(60)}).strict();
const inspectEvidenceRequestSchema = z.object({view: z.enum(['list', 'compare']),
  offset: evidenceListRequestSchema.shape.offset.unwrap().optional(), limit: evidenceListRequestSchema.shape.limit.unwrap().optional(),
  leftClaimId: claimComparisonToolSchema.shape.leftClaimId.optional(), rightClaimId: claimComparisonToolSchema.shape.rightClaimId.optional(),
  expectedLeftVersion: claimComparisonToolSchema.shape.expectedLeftVersion.optional(), expectedRightVersion: claimComparisonToolSchema.shape.expectedRightVersion.optional()
}).strict().pipe(z.discriminatedUnion('view', [evidenceListRequestSchema,
  claimComparisonToolSchema.safeExtend({view: z.literal('compare')})]));
const stageRunResult = defineToolResult(runSummarySchema, {handles: () => ['stage.runId']});
const knowledgeSearchResult = defineToolResult(knowledgeSearchResultViewSchema, {
  handles: result => result.hits.length ? ['knowledge.chunkId', 'knowledge.indexedVersion', 'knowledge.documentId'] : []
});
const captureEvidenceResult = defineToolResult(researchEvidenceSchema, {handles: () => ['evidence.evidenceId']});

const artifactListRequestSchema = z.object({view: z.literal('list'), stage: researchStageSchema.optional(),
  offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(60).optional()}).strict();
const artifactPageVersion = researchArtifactInspectResultSchema.shape.snapshot.shape.version;
const artifactGetRequestSchema = z.object({view: z.literal('get'),
  artifactId: z.string().trim().min(1).describe('Exact artifact ID from artifact_read(view=list), a stage receipt, or an earlier artifact read; not a file path.'),
  expectedVersion: artifactPageVersion.optional().describe('Use the version returned by artifact_read for every continuation; omit on the first uncached page.'),
  markdownOffset: z.number().int().nonnegative().optional().describe('Zero-based UTF-16 character offset for non-manuscript markdown. Default 0; continue with nextMarkdownOffset.'),
  markdownLimit: z.number().int().min(1).max(maxInlineChars).optional().describe('Maximum markdown characters, 1–12000; default 12000. Manuscripts expose body text through claims instead.'),
  claimsOffset: z.number().int().nonnegative().optional().describe('Zero-based claim index. Default 0; continue with nextClaimsOffset. Section claimIndexes refer to this full list.'),
  claimsLimit: z.number().int().min(1).max(40).optional().describe('Maximum complete claims, 1–40; default 40. Use a smaller page for long paragraphs.')
}).strict().refine(request => !((request.markdownOffset ?? 0) > 0 || (request.claimsOffset ?? 0) > 0) ||
  request.expectedVersion !== undefined, 'research_artifact_page_version_required: read the first page and pass its version with the returned offset');
const artifactReadRequestSchema = z.object({view: z.enum(['list', 'get']),
  stage: artifactListRequestSchema.shape.stage, offset: artifactListRequestSchema.shape.offset, limit: artifactListRequestSchema.shape.limit,
  artifactId: artifactGetRequestSchema.shape.artifactId.optional(),
  expectedVersion: artifactGetRequestSchema.shape.expectedVersion,
  markdownOffset: artifactGetRequestSchema.shape.markdownOffset, markdownLimit: artifactGetRequestSchema.shape.markdownLimit,
  claimsOffset: artifactGetRequestSchema.shape.claimsOffset, claimsLimit: artifactGetRequestSchema.shape.claimsLimit
}).strict().pipe(z.discriminatedUnion('view', [artifactListRequestSchema, artifactGetRequestSchema]));
const mergedArtifactResult = defineToolResult(z.union([artifactListResultSchema, artifactReadResultSchema]), {
  handles: result => ('artifacts' in result ? artifactListResult : artifactReadResult).contract.decodeHandles(JSON.stringify(result))
});

export function createResearchTools(input: {
  capabilities: RocCapabilityRegistry;
  projectId: string;
  threadId?: string;
  runId?: string;
  signal: AbortSignal;
  dispatchStage: (request: import('../../../shared/types').ResearchStageRunStartRequest) => Promise<ResearchStageRun>;
  dispatchReviewQuery: DispatchReviewQuery;
}): StructuredToolInterface[] {
  const projectId = input.projectId;
  const {invoke} = createResearchCapabilityInvoker(input);
  const workflow = async (): Promise<ResearchWorkflowSnapshot> =>
    await invoke<ResearchWorkflowSnapshot>('research.workflow.get', { id: projectId });
  const overview = async () => ({
    project: await invoke<ResearchProject>('research.projects.get', {id: projectId}),
    snapshot: await workflow(),
    artifactCount: artifactCountSchema.parse(await invoke('research.artifacts.count', {projectId}))
  });
  const getRun = (runId: string) => invoke<ResearchStageRun>('research.workflow.getRun', {projectId, runId});
  const listRuns = (limit: number) => invoke<ResearchStageRun[]>('research.workflow.listRuns', {projectId, limit});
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

  return [
    ...createWikiTools(input),
    ...createPaperDeepTools(input),
    ...createWritingTools(input),
    ...createReviewTools(input),
    ...createScientificTools(input),
    projectStatusResult.bind(tool(async request => {
      if (request.view === 'summary') {
        const {project, snapshot, artifactCount} = await overview();
        const cycle = ['review', 'revision', 'export'].includes(snapshot.currentStage)
          ? researchReviewCycleSchema.nullable().parse(await invoke('research.workflow.reviewCycle', {projectId})) : undefined;
        if (cycle && cycle.projectId !== projectId) throw new Error('research_review_cycle_project_mismatch');
        return projectStatusResult.parse({view: request.view, readAt: new Date().toISOString(), verification: 'workflow_state',
          data: summarizeOverview(project, snapshot, artifactCount, cycle),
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
        aliases: ['项目状态', '阶段状态'],
        produces: ['stage.runId', 'artifact.artifactId', 'writing.contextId'], exemplars: [
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {view: 'summary'}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {view: 'runs', offset: 0, limit: 10}}
      ]}},
      description: '只读项目状态。summary 查阶段、闸门与失败；runs 按 runId 读固定输入和回执，或分页读最近最多 200 次。handoff.reads 仅记录已完整返回的必读材料，缺回执不能推断已读。stored_receipt 不验证当前文件。'
    })),
    mergedArtifactResult.bind(tool(async request => {
      if (request.view === 'list') {
        const {stage, offset = 0, limit = 30} = request;
        const {total, items} = artifactPageSchema.parse(await invoke('research.artifacts.listPage',
          {projectId, ...(stage === undefined ? {} : {stage}), offset, limit}));
        assertPageOffset(offset, total, 'research_artifact_offset_out_of_range');
        return artifactListResult.parse({total, offset,
          nextOffset: offset + limit < total ? offset + limit : null, artifacts: items.map(artifactSummary)});
      }
      const {artifactId, expectedVersion, markdownOffset = 0, markdownLimit = maxInlineChars, claimsOffset = 0, claimsLimit = 40} = request;
      const artifact = await invoke<ResearchArtifact>('research.artifacts.get', { id: artifactId });
      if (artifact.projectId !== projectId || artifact.id !== artifactId) throw new Error('research_artifact_project_mismatch');
      if (artifact.kind === 'manuscript') {
        const {snapshot, status} = researchArtifactInspectResultSchema.parse(await invoke('research.artifacts.inspect',
          {projectId, artifactId, expectedVersion: expectedVersion ?? null}));
        if (status !== 'current') throw new Error(artifactReadStale);
        assertPageVersion(expectedVersion, snapshot.version);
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
      // The ordinary artifact page contract hashes the exact bytes returned by the
      // existing content capability; manuscript pages use the inspector's pinned bundle.
      const version = createHash('sha256').update(JSON.stringify({artifact: artifactSummary(artifact), content})).digest('hex');
      assertPageVersion(expectedVersion, version);
      assertPageOffset(markdownOffset, content?.output.markdown.length ?? 0, 'research_artifact_markdown_offset_out_of_range');
      assertPageOffset(claimsOffset, content?.output.claims.length ?? 0, 'research_artifact_claims_offset_out_of_range');
      if (content === null) {
        return artifactReadResult.parse({ artifact: artifactSummary(artifact), version, hasContent: false, note: '该产物没有结构化内容，请直接读取工作目录文件。' });
      }
      const {markdown} = content.output;
      if (splitsSurrogatePair(markdown, markdownOffset)) throw new Error('research_artifact_markdown_offset_splits_code_point');
      let end = Math.min(markdown.length, markdownOffset + markdownLimit);
      if (splitsSurrogatePair(markdown, end)) end--;
      if (end === markdownOffset && end < markdown.length) throw new Error('research_artifact_markdown_limit_splits_code_point');
      return artifactReadResult.parse({
        artifact: artifactSummary(artifact),
        version,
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
      name: 'artifact_read',
      metadata: toolDiscovery('stage', ['artifacts'], {produces: ['artifact.artifactId', 'artifact.version', 'writing.contextId']}),
      description: 'view=list 分页列出当前项目实时工件摘要；view=get 用 artifactId 读取已保存产物。普通产物分别分页 markdown/claims；稿件返回章节、version 和完整 Claim 内容页。writingContexts 是成稿时的候选依据，用稿件 ID 和 contextId 调 research_inspect_writing 复核。续读沿各自 next 偏移并传本工具的 version 为 expectedVersion；版本变化必须从第 0 页重读。分页版本不能代替审批回执。',
      schema: artifactReadRequestSchema
    })),
    inspectEvidenceResult.bind(tool(async request => {
      if (request.view === 'compare') {
        const {view, ...fields} = request;
        return inspectEvidenceResult.parse({view, data: await invoke('research.claims.compare', {...fields, projectId})});
      }
      const {offset, limit} = request;
      const {total, items} = evidencePageSchema.parse(await invoke('research.evidence.listPage',
        {projectId, offset, limit, previewChars: 800}));
      assertPageOffset(offset, total, 'research_evidence_offset_out_of_range');
      return inspectEvidenceResult.parse({view: request.view, data: evidenceListResult.parse({
        total, offset, nextOffset: offset + limit < total ? offset + limit : null,
        evidence: items.map(entry => ({
          id: entry.id, title: entry.title, sourceType: entry.sourceType, locator: entry.locator,
          documentId: entry.documentId, chunkId: entry.chunkId, sourceVersion: entry.sourceVersion,
          excerpt: entry.excerpt, excerptChars: entry.excerptChars,
          excerptTruncated: entry.excerpt.length < entry.excerptChars
        }))
      })});
    }, {
      name: 'inspect_evidence',
      metadata: toolDiscovery('evidence', ['read', 'pagination', 'comparison'], {produces: ['evidence.evidenceId']}),
      description: 'view=list 分页读已保存证据 ID、定位及800字符预览，按 nextOffset 续读；compare 用两个准确 Claim 版本比较实验条件，不同条件不认定矛盾，unknown 不能判定，相反结论仅产生未审核冲突候选。引用原始 evidenceIds；证据存在不等于确认支持。仅传对应分支字段。',
      schema: inspectEvidenceRequestSchema
    })),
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
    ...createLiteratureTools(input.capabilities, { owner: `thread:${input.threadId ?? projectId}`, projectId,
      runId: input.runId, signal: input.signal }, {
      search: 'research_search_literature', read: 'research_read_literature_search', add: 'research_add_literature'
    }),
    ...createLiteratureProcessingTools(input.capabilities, {owner: `thread:${input.threadId ?? projectId}`, projectId,
      runId: input.runId, signal: input.signal}),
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
  ];
}

function artifactSummary(artifact: ResearchArtifact) {
  return {
    id: artifact.id, stage: artifact.stage, kind: artifact.kind, title: artifact.title,
    status: artifact.status, path: artifact.path, updatedAt: artifact.updatedAt
  };
}

const artifactReadStale = 'research_artifact_page_stale: artifact changed; discard previous pages and restart both offsets at 0';

function assertPageVersion(expectedVersion: string | undefined, version: string): void {
  if (expectedVersion !== undefined && expectedVersion !== version) throw new Error(artifactReadStale);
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

function summarizeOverview(project: ResearchProject, snapshot: ResearchWorkflowSnapshot, artifactCount: number,
  cycle?: z.infer<typeof researchReviewCycleSchema> | null) {
  const current = snapshot.stages.find((entry) => entry.stage === snapshot.currentStage);
  const next = workflowGuidance(snapshot, cycle).nextActions[0];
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
    nextAction: next?.instruction ?? (snapshot.projectStatus === 'completed' ? '项目已完成。' : '先核对当前阶段与人工闸门。'),
    ...(next && {nextActionActor: next.actor, nextActionSubjectIds: next.subjectIds})
  });
}

function clip(text: string, max: number = maxInlineChars): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…（已截断，共 ${text.length} 字符）`;
}
