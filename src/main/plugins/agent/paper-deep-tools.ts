import {tool, type StructuredToolInterface} from '@langchain/core/tools';
import {z} from 'zod';
import type {RocCapabilityRegistry} from '../../kernel/types';
import {createResearchCapabilityInvoker} from './research-capability-invoker';
import type {ResearchToolDescriptor} from './research-tools';
import {paperCardKnowledgeReadRequestSchema, paperCardKnowledgeSchema} from '../../../shared/schemas/research-paper-card-knowledge';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';

export const PAPER_DEEP_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  {name: 'research_read_paper_deep_knowledge', scope: 'app', effectClass: 'none', riskLevel: 'low', executionScopes: ['main', 'subagent']}
];
export function createPaperDeepTools(input: {projectId: string; signal: AbortSignal; capabilities: RocCapabilityRegistry}): StructuredToolInterface[] {
  const readResult = defineToolResult(paperCardKnowledgeSchema.extend({scientificApproval: z.literal('unreviewed'), instruction: z.string()}), {
    discovery: {domain: 'scientific', taskTags: ['papers', 'deep', 'reading']}
  });
  const {invoke} = createResearchCapabilityInvoker(input, {projectId: input.projectId});
  return [readResult.bind(tool(async request => {
    const result = paperCardKnowledgeSchema.parse(await invoke('research.knowledge.deepRead', request));
    return readResult.parse({...result, scientificApproval: 'unreviewed', instruction: '保留作者陈述、来源推导、模型推断及unknown区分；正式写作须重新验证原文及Evidence/Claim。'});
  }, {name: 'research_read_paper_deep_knowledge',
    description: '读取当前论文深读结果、来源与完整原始对象及缺失条件；旧出版可保留可见，但stale不得作当前证据。',
    schema: paperCardKnowledgeReadRequestSchema.omit({projectId: true})}))];
}
