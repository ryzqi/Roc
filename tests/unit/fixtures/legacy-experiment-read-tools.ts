// 从固定 Git 对象抽取历史只读合同，不能回到 V2 的阶段目录。
import type {StructuredToolInterface} from '@langchain/core/tools';
import {createResearchRoleTools} from '../../../src/main/plugins/research/role-tools';
import {createFrozenExperimentReadTools} from './frozen-research-tool-contracts';
export function createLegacyExperimentReadTools(input: Parameters<typeof createResearchRoleTools>[0]): StructuredToolInterface[] {
  const names = ['list_python_environments', 'inspect_experiment_environment', 'get_experiment'];
  if (createResearchRoleTools(input).some(tool => names.includes(tool.name))) throw new Error('fixture_retired_experiment_tool_registered');
  return input.run.toolNames.includes('start_experiment') ? createFrozenExperimentReadTools(input) : [];
}
