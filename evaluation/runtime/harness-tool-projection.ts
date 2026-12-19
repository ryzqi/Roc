import {createEffectiveToolPolicy as productionPolicy} from '../../src/main/services/deep-agent/model-tool-exposure';

/**
 * Effect/recovery experiments hold the menu fixed across fault schedules. Keep
 * production registration, role authorization, execution grants, approval,
 * schema-drift detection and effect handling. Only group navigation is
 * controlled here; current menu discovery is its own evaluation lane.
 */
export function createEffectiveToolPolicy(...args: Parameters<typeof productionPolicy>): ReturnType<typeof productionPolicy> {
  const native = productionPolicy(...args);
  let visible: ReadonlySet<string> = new Set();
  return {...native,
    bindRuntimeTools(tools) {
      visible = new Set();
      const contracts = native.bindRuntimeTools(tools);
      visible = new Set([...contracts.keys()].filter(name => native.authorizedTools.has(name)));
      return contracts;
    },
    selectModelTools: () => visible,
    isToolInCurrentGroup: name => visible.has(name),
    describeDiscovery(receipt, state) {
      return {...native.describeDiscovery(receipt, state), visibleCount: visible.size,
        builtinCount: [...visible].filter(name => native.contracts.get(name)?.provenance.kind === 'builtin').length,
        mcpCount: [...visible].filter(name => native.contracts.get(name)?.provenance.kind === 'mcp').length};
    }
  };
}
