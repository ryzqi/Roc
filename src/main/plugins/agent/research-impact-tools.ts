import {tool} from 'langchain';
import {z} from 'zod';
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../kernel/types';
import {createResearchCapabilityInvoker} from './research-capability-invoker';
import type {ResearchToolDescriptor} from './research-tools';
import {researchImpactInspectSchema, researchImpactReportSchema} from '../../../shared/schemas/research-impact';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';

export const RESEARCH_IMPACT_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  {name: 'research_inspect_impact', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main', 'subagent']}
];
export function createResearchImpactTools(input: {projectId: string; signal: AbortSignal; capabilities: RocCapabilityRegistry}): StructuredToolInterface[] {
  const result = defineToolResult(researchImpactReportSchema.extend({nextStep: z.string()}), {
    discovery: {domain: 'workflow', taskTags: ['impact', 'dependencies']}
  });
  const {invoke} = createResearchCapabilityInvoker(input, {projectId: input.projectId});
  return [result.bind(tool(async request => {
    const report = await invoke('research.impact.inspect', request, researchImpactReportSchema.parse);
    return result.parse({...report, nextStep: '在工件检查器查看影响与定向修复，确认目标和每个阶段的新输入；然后沿原任务创建新运行。旧批准不能重绑到新内容。'});
  }, {name: 'research_inspect_impact', schema: researchImpactInspectSchema.omit({projectId: true}),
    description: '读取准确工件、证据或结果版本的记录依赖。报告区分直接材料关系和宽泛的运行上下文，并列出受影响与保留的工件。'
      + '只覆盖已记录关系，不证明科学上无关，也不撤销历史交付。提议定向修复前先读取此报告；人工确认按报告哈希及明确输入继续。'}))];
}
