// 固定 Git 基线的历史回放，不复制旧实现，也不恢复 V2 模型入口。
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../../src/main/kernel/types';
import {createResearchWorkflowTools as replayWorkflow} from './frozen-research-tool-contracts';
export function createResearchWorkflowTools(input: {capabilities: RocCapabilityRegistry; projectId: string; signal: AbortSignal}): StructuredToolInterface[] {
  return replayWorkflow(input);
}
