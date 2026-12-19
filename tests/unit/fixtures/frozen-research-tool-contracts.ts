// 仅声明历史回放的测试合同；实现由 frozenResearchToolsPlugin 从固定 Git 对象装配。
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../../src/main/kernel/types';
import type {createResearchTools} from '../../../src/main/plugins/agent/research-tools';
import type {createResearchRoleTools} from '../../../src/main/plugins/research/role-tools';
import type {DispatchReviewQuery} from '../../../src/main/plugins/agent/review-query-tools';
export declare function createFrozenGateTools(input: Parameters<typeof createResearchTools>[0]): StructuredToolInterface[];
export declare function createFrozenExperimentReadTools(input: Parameters<typeof createResearchRoleTools>[0]): StructuredToolInterface[];
export declare function createResearchWorkflowTools(input: {capabilities: RocCapabilityRegistry; projectId: string; signal: AbortSignal}): StructuredToolInterface[];
export declare function createReviewQueryTools(input: {projectId: string; signal: AbortSignal; dispatchReviewQuery: DispatchReviewQuery}): StructuredToolInterface[];
