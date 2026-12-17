import type {BaseMessage} from '@langchain/core/messages';
import type {RunCapabilityExecutionScopeV1, RunCapabilityManifestV1, RunExecutionMode} from '../../src/shared/types';
import type {EffectiveToolPolicy} from '../../src/main/services/deep-agent/model-tool-exposure';

export type EvaluationToolStrategy = 'A' | 'B' | 'C' | 'D' | 'E';

/** A–C 属于冻结 V1 实验，必须使用冻结 bundle；不能用 V2 改写历史基准。 */
export function applyEvaluationToolPolicy(policy: EffectiveToolPolicy,
  _manifest: RunCapabilityManifestV1, _scope: RunCapabilityExecutionScopeV1, _mode: RunExecutionMode,
  strategy: EvaluationToolStrategy,
  _frozenRouter: (manifest: RunCapabilityManifestV1) => (messages: readonly BaseMessage[]) => ReadonlySet<string> | undefined
): EffectiveToolPolicy {
  if (strategy !== 'D' && strategy !== 'E') throw new Error(`evaluation_legacy_strategy_requires_frozen_v1_runtime:${strategy}`);
  return policy;
}
