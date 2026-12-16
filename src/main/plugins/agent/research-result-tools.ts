import {tool} from 'langchain';
import {z} from 'zod';
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../kernel/types';
import {createResearchCapabilityInvoker} from './research-capability-invoker';
import type {ResearchToolDescriptor} from './research-tools';
import {researchResultDerivationRequestSchema, researchResultDerivationSchema} from '../../../shared/schemas/research-result-derivation';
import {researchResultFigureSourceRequestSchema, researchResultFigureSourceSchema} from '../../../shared/schemas/research-result-figure-source';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';

export const RESEARCH_RESULT_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  {name: 'research_derive_results', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main', 'subagent']},
  {name: 'research_prepare_result_figure', scope: 'workspace', effectClass: 'workspace_mutation', riskLevel: 'low', executionScopes: ['main']}
];

export function createResearchResultTools(input: {projectId: string; signal: AbortSignal; capabilities: RocCapabilityRegistry}): StructuredToolInterface[] {
  const derivedResult = defineToolResult(researchResultDerivationSchema, {
    discovery: {domain: 'workflow', taskTags: ['results', 'derivation'], prerequisites: ['research:research_inspect_workflow']}
  });
  const figureResult = defineToolResult(researchResultFigureSourceSchema, {
    discovery: {domain: 'workflow', taskTags: ['results', 'figures'], prerequisites: ['research:research_derive_results']}
  });
  const capability = createResearchCapabilityInvoker(input, {projectId: input.projectId});
  const invoke = <S extends z.ZodType>(action: string, request: Record<string, unknown>, schema: S): Promise<z.output<S>> =>
    capability.parse(`research.resultDerivation.${action}`, request, schema);
  return [
    derivedResult.bind(tool(request => invoke('preview', request, researchResultDerivationSchema), {
      name: 'research_derive_results', schema: z.strictObject(researchResultDerivationRequestSchema.shape).omit({projectId: true}),
      description: '按所查实验回执的 resultId/expectedHash 生成指标、图源和 Methods 草稿。可用 previous 比较旧结果，指定稿件版本后定位差异。只返回建议，不修改稿件或提交审稿回复。'
    })),
    figureResult.bind(tool(request => invoke('prepareFigure', request, researchResultFigureSourceSchema), {
      name: 'research_prepare_result_figure', schema: researchResultFigureSourceRequestSchema.omit({projectId: true}),
      description: '保存由准确结果和哈希生成的 Vega-Lite 图源。复制 research_derive_results 返回的 sourceHash 和同一 metricIds。'
        + '用返回的 sourcePath 和 expectedSourceHash 让图稿阶段渲染；相同字节复用同一文件。'
    }))
  ];
}
