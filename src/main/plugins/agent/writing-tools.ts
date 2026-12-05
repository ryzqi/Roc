import {tool, type StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../kernel/types';
import type {ResearchToolDescriptor} from './research-tools';
import {prepareWritingContextRequestSchema, writingContextRequestSchema, writingContextResultSchema,
  writingGroundingResultSchema, writingImpactResultSchema} from '../../../shared/schemas/research-writing-context';

export const WRITING_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  {name: 'research_prepare_writing_context', scope: 'app', effectClass: 'external_call', riskLevel: 'low', executionScopes: ['main']},
  ...['research_check_draft_grounding', 'research_review_writing_impact'].map(name => ({name,
    scope: 'app' as const, effectClass: 'none' as const, riskLevel: 'low' as const,
    executionScopes: ['main', 'subagent'] as ResearchToolDescriptor['executionScopes']}))
];

const artifactId = prepareWritingContextRequestSchema.shape.artifactId
  .describe('Exact manuscript artifact ID from research_list_artifacts or research_read_artifact; not a file path.');
const writingInspectionSchema = writingContextRequestSchema.omit({projectId: true}).extend({
  artifactId,
  contextId: writingContextRequestSchema.shape.contextId
    .describe('Exact contextId returned by research_prepare_writing_context for this artifact; may come from an earlier conversation.')
});

export function createWritingTools(input: {projectId: string; signal: AbortSignal; capabilities: RocCapabilityRegistry}): StructuredToolInterface[] {
  const invoke = async (name: string, request: {artifactId: string}): Promise<unknown> => {
    input.signal.throwIfAborted();
    const result = await input.capabilities.invoke(`research.writing.${name}`, {...request, projectId: input.projectId}, input.signal);
    input.signal.throwIfAborted();
    return result;
  };
  const bound = <T extends {projectId: string; artifactId: string; contextId: string}>(result: T,
    request: {artifactId: string; contextId?: string}): T => {
    if (result.projectId !== input.projectId || result.artifactId !== request.artifactId ||
      request.contextId !== undefined && result.contextId !== request.contextId) throw new Error('research_writing_tool_binding_invalid');
    return result;
  };
  return [tool(async request => bound(writingContextResultSchema.parse(await invoke('prepareContext', request)), request), {
    name: 'research_prepare_writing_context',
    description: '为现有稿件的指定章节准备并保存写作依据。先用 research_list_artifacts 定位 artifactId；返回 contextId、原文来源、Evidence、已审核 Claim、反面证据和缺口。不生成或保存正文。contextId 可跨会话用于核验或影响分析；incomplete 表示依据有缺口，ready 也不替代科学支持审核。',
    schema: prepareWritingContextRequestSchema.omit({projectId: true}).extend({
      artifactId,
      sectionTitle: prepareWritingContextRequestSchema.shape.sectionTitle.describe('Title of the manuscript section being written or revised.'),
      sectionGoal: prepareWritingContextRequestSchema.shape.sectionGoal.describe('Specific question or argument this section must address, including relevant comparison conditions.'),
      documentIds: prepareWritingContextRequestSchema.shape.documentIds.describe('Optional document IDs from local knowledge search. Omit for the full authorized corpus; do not use literature candidate IDs or citation keys.')
    })
  }), tool(async request => bound(writingGroundingResultSchema.parse(await invoke('checkGrounding', request)), request), {
    name: 'research_check_draft_grounding',
    description: '正文保存后，用同一 artifactId 和准备写作时返回的 contextId 核验来源、数字、单位、条件及人工审核问题。只读已存稿件，不含未保存编辑；返回章节、段落和 Claim 定位。incomplete 必须报告具体缺口，检查不代替保存、科学审核或导出闸门。',
    schema: writingInspectionSchema
  }), tool(async request => bound(writingImpactResultSchema.parse(await invoke('reviewImpact', request)), request), {
    name: 'research_review_writing_impact',
    description: '来源或稿件变化后，用同一 artifactId/contextId 比较当前状态与持久写作依据，定位受影响章节。只读，不改写正文或历史修订。changed 表示依据已变化；按 impacts 和 requiresHumanRevision 决定复核范围，current 不等于科学结论已审核。',
    schema: writingInspectionSchema
  })];
}
