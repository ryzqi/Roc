import type { ToolCatalog } from '../catalog';

const runtimeFactsBrand = Symbol('trustedToolRuntimeFacts');
export type TrustedRuntimeFacts = { readonly catalogVersion: string; readonly [runtimeFactsBrand]: true };
export type ToolRuntimeObservation = {
  readonly source: 'runtime';
  readonly toolId: string;
  readonly outcome: 'success';
  /** Host-owned successful result reference, not tool prose or a model-generated ID. */
  readonly resultId: string;
  /** Host must verify these handles actually exist in the successful result. */
  readonly producedHandles: readonly string[];
};
type FactData = ReadonlyMap<string, ReadonlySet<string>>;
const facts = new WeakMap<TrustedRuntimeFacts, FactData>();

/**
 * Host-only trust boundary: call after validating runtime results, never with model arguments.
 * The opaque in-process token cannot be reconstructed from JSON, copied, or reused after catalog drift.
 * Declared produces metadata alone never creates a fact.
 */
export function createTrustedRuntimeFacts(catalog: ToolCatalog, observations: readonly ToolRuntimeObservation[]): TrustedRuntimeFacts {
  const data = new Map<string, Set<string>>();
  for (const observation of observations) {
    const tool = catalog.descriptors.find(candidate => candidate.id === observation.toolId);
    if (observation.source !== 'runtime' || observation.outcome !== 'success' || !tool ||
      typeof observation.resultId !== 'string' || observation.resultId.trim().length === 0 ||
      !Array.isArray(observation.producedHandles) || !observation.producedHandles.every(handle => tool.produces.includes(handle))) {
      throw new Error('tool_planning_runtime_observation_invalid');
    }
    const handles = data.get(tool.id) ?? new Set<string>();
    for (const handle of observation.producedHandles) handles.add(handle);
    data.set(tool.id, handles);
  }
  const token = Object.freeze({ catalogVersion: catalog.catalogVersion, [runtimeFactsBrand]: true as const });
  facts.set(token, data);
  return token;
}

export function readRuntimeFacts(catalog: ToolCatalog, token?: TrustedRuntimeFacts): FactData {
  if (token === undefined) return new Map();
  const data = facts.get(token);
  if (!data || token.catalogVersion !== catalog.catalogVersion) throw new Error('tool_planning_runtime_facts_untrusted_or_stale');
  return data;
}
