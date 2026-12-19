// 历史查询工具从固定 Git 基线加载；V2 查询归属与执行授权仍由当前宿主检查。
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {DispatchReviewQuery} from '../../../src/main/plugins/agent/review-query-tools';
import {createReviewQueryTools} from './frozen-research-tool-contracts';
export function createLegacyReviewQueryTools(input: {projectId: string; signal: AbortSignal; dispatchReviewQuery: DispatchReviewQuery}): StructuredToolInterface[] {
  return createReviewQueryTools(input);
}
