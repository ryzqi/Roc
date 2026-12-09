import type {BaseMessage} from '@langchain/core/messages';
import type {RunCapabilityExecutionScopeV1, RunCapabilityManifestV1, RunExecutionMode} from '../../src/shared/types';
import type {EffectiveToolPolicy} from '../../src/main/services/deep-agent/model-tool-exposure';
import type {ToolCatalog} from '../../src/main/services/deep-agent/tools/catalog';
import {createToolDiscovery} from '../../src/main/services/deep-agent/tools/discovery';

export type EvaluationToolStrategy = 'A' | 'B' | 'C' | 'D' | 'E';

/** Evaluation-only substitution at the policy seam, before usage capture and model dispatch. */
export function applyEvaluationToolPolicy(policy: EffectiveToolPolicy,
  manifest: RunCapabilityManifestV1, scope: RunCapabilityExecutionScopeV1, mode: RunExecutionMode,
  strategy: EvaluationToolStrategy,
  frozenRouter: (manifest: RunCapabilityManifestV1) => (messages: readonly BaseMessage[]) => ReadonlySet<string> | undefined
): EffectiveToolPolicy {
  if (strategy === 'D' || strategy === 'E') return policy;
  let catalog: ToolCatalog | undefined;
  let selected: ReadonlySet<string> = new Set();
  const discovery = createToolDiscovery();
  const router = strategy === 'B' && scope === 'main' && mode === 'run' ? frozenRouter(manifest) : undefined;
  return {...policy,
    bindRuntimeTools(tools) { catalog = policy.bindRuntimeTools(tools); return catalog; },
    selectModelTools: () => selected,
    async planModelTools(messages, signal) {
      if (!catalog) throw new Error('evaluation_tool_catalog_unbound');
      if (strategy === 'C') {
        const query = messages.map(message => [message.name, typeof message.content === 'string'
          ? message.content : JSON.stringify(message.content)].filter(Boolean).join(': ')).join('\n').slice(-4096);
        const result = await discovery.search(catalog, {query, topK: 5, executionScope: scope,
          allowedCanonicalIds: catalog.descriptors.map(tool => tool.id), signal});
        const ids = new Set(result.matches.map(match => match.id));
        selected = new Set(catalog.descriptors.filter(tool => ids.has(tool.id)).map(tool => tool.name));
      } else {
        const routed = router?.(messages);
        selected = new Set(catalog.descriptors.filter(tool => routed === undefined || routed.has(tool.name)).map(tool => tool.name));
      }
      if ([...selected].some(name => !policy.allowedTools.has(name))) throw new Error('evaluation_tool_authority_expansion');
      return selected;
    },
    describeTool(name) {
      const description = policy.describeTool(name);
      return description && {...description, exposureReason: `evaluation_strategy_${strategy}`};
    }
  };
}
