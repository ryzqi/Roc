import type { ToolCatalog } from '../catalog';
import { compareCatalogStrings, freezeCatalogValue } from '../catalog/schema';
import type { ToolDiscovery } from '../discovery/types';
import { boundedTopK, checkAbort, filteredTools, MAX_TOOL_SEARCH_TOP_K } from '../discovery/text';
import { planToolDependencies } from './dependencies';
import { readRuntimeFacts } from './facts';
import type { DynamicToolPlan, DynamicToolRequest, RelatedToolRequest } from './types';

export type * from './types';
export { createTrustedRuntimeFacts } from './facts';
export type { TrustedRuntimeFacts, ToolRuntimeObservation } from './facts';
export { planToolDependencies } from './dependencies';

/** Only forward, one-result-step neighbors; retrieval/graph metadata never invents successful results. */
export function getRelatedToolIds(catalog: ToolCatalog, request: RelatedToolRequest): readonly string[] {
  const tools = filteredTools(catalog, request);
  const allowed = new Set(tools.map(tool => tool.id));
  const facts = [...readRuntimeFacts(catalog, request.facts)].filter(([id]) => allowed.has(id));
  const completed = new Set(facts.map(([id]) => id));
  const handles = new Set(facts.flatMap(([, produced]) => [...produced]));
  const explicit = new Set(request.explicitTaskToolIds ?? []);
  return Object.freeze(tools.filter(tool => {
    if (completed.has(tool.id)) return false;
    const needsTaskIntent = !['none', 'network_read'].includes(tool.effectClass) || tool.domain === 'writing' || tool.taskTags.includes('writing');
    if (needsTaskIntent && !explicit.has(tool.id)) return false;
    return tool.prerequisites.some(id => completed.has(id)) || tool.consumes.some(handle => handles.has(handle));
  }).map(tool => tool.id).sort(compareCatalogStrings));
}

export async function planDynamicTools(catalog: ToolCatalog, discovery: ToolDiscovery, request: DynamicToolRequest): Promise<DynamicToolPlan> {
  checkAbort(request.signal);
  const baseCount = boundedTopK(request.topK);
  // Retrieve the larger medium-confidence pool once; the cap never applies to dependency closure.
  const deferred = new Set(request.deferredToolIds);
  const ambient = {...request, allowedCanonicalIds: request.allowedCanonicalIds.filter(id => !deferred.has(id))};
  const retrieval = await discovery.search(catalog, { ...ambient, preferExact: true,
    topK: Math.min(baseCount * 2, MAX_TOOL_SEARCH_TOP_K) });
  checkAbort(request.signal);
  if (retrieval.catalogVersion !== catalog.catalogVersion) throw new Error('tool_discovery_catalog_version_mismatch');
  const eligible = new Set(filteredTools(catalog, ambient).map(tool => tool.id));
  if (retrieval.matches.some(match => !eligible.has(match.id))) throw new Error('tool_discovery_result_not_allowed');
  const related = getRelatedToolIds(catalog, ambient);
  const explicit = request.explicitTaskToolIds ?? [];
  const lowConfidence = retrieval.confidence === 'low' || retrieval.confidence === 'none';
  const ranked = lowConfidence ? [] : retrieval.confidence === 'exact'
    ? retrieval.matches.filter(match => match.confidence === 'exact').slice(0, baseCount)
    : retrieval.matches.slice(0, retrieval.confidence === 'medium' ? baseCount * 2 : baseCount);
  const selected = [...new Set([...explicit, ...ranked.map(match => match.id), ...related])];
  const plan = planToolDependencies(catalog, { ...request, selectedIds: selected });
  const matches = new Map(ranked.map(match => [match.id, match]));
  return freezeCatalogValue({ ...plan, retrieval, confidence: retrieval.confidence,
    needsToolSearch: lowConfidence || plan.selectedIds.length === 0,
    exposures: plan.exposures.map(exposure => {
      const match = matches.get(exposure.id);
      if (match) return { ...match };
      if (explicit.includes(exposure.id)) return { ...exposure, exposureReason: 'explicit_task' };
      if (related.includes(exposure.id)) return { ...exposure, exposureReason: 'related_result' };
      return exposure;
    }) });
}
