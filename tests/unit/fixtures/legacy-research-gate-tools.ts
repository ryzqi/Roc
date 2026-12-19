// 固定 Git 基线的历史闸门图；当前宿主仍独立核验人工决定。
import type {StructuredToolInterface} from '@langchain/core/tools';
import {createResearchTools} from '../../../src/main/plugins/agent/research-tools';
import {createFrozenGateTools} from './frozen-research-tool-contracts';
export function createLegacyGateTools(input: Parameters<typeof createResearchTools>[0]): StructuredToolInterface[] {
  if (createResearchTools(input).some(entry => entry.name === 'research_approve_gate')) throw new Error('retired_gate_model_entry_restored');
  return createFrozenGateTools(input);
}
