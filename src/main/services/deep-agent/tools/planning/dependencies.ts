import type { ToolCatalog, ToolDependencyNode } from '../catalog';
import { compareCatalogStrings, freezeCatalogValue } from '../catalog/schema';
import { matchesConstraints, validateConstraints } from '../discovery/text';
import { readRuntimeFacts } from './facts';
import type { ToolDependencyPlan, ToolDependencyRequest, UnavailableToolDependency } from './types';

export function planToolDependencies(catalog: ToolCatalog, request: ToolDependencyRequest): ToolDependencyPlan {
  validateConstraints(request);
  const facts = readRuntimeFacts(catalog, request.facts);
  const descriptors = new Map(catalog.descriptors.map(tool => [tool.id, tool]));
  const nodes = new Map(catalog.dependencyGraph.map(node => [node.id, node]));
  if (nodes.size !== catalog.dependencyGraph.length) throw new Error('tool_catalog_dependency_identity_collision');
  const selectedIds = new Set<string>();
  const requested = new Set(request.selectedIds);
  const satisfied: { toolId: string; dependencyId: string }[] = [];
  const unavailable: UnavailableToolDependency[] = [];
  const eligible = (id: string): boolean => {
    const tool = descriptors.get(id);
    return tool !== undefined && matchesConstraints(tool, request);
  };
  const availableHandle = (handle: string): boolean => [...facts].some(([id, handles]) => eligible(id) && handles.has(handle));
  for (const [id, handles] of Object.entries(request.requiredHandles ?? {})) {
    const node = nodes.get(id);
    if (!node || !Array.isArray(handles) || !handles.every(handle => node.consumes.includes(handle))) {
      throw new Error('tool_planning_required_handles_invalid');
    }
  }
  for (const root of requested) {
    const localUnavailable: UnavailableToolDependency[] = [];
    const edges = new Map<string, string[]>();
    const visiting: string[] = [];
    const checked = new Set<string>();
    const inspect = (id: string, consumer: string): void => {
      const tool = descriptors.get(id);
      const node = nodes.get(id);
      if (!tool || !node) { localUnavailable.push({ toolId: consumer, dependencyId: id, reason: 'unknown_tool' }); return; }
      if (!request.allowedCanonicalIds.includes(id)) {
        localUnavailable.push({ toolId: consumer, dependencyId: id, reason: 'not_allowed' }); return;
      }
      if (!matchesConstraints(tool, request)) {
        localUnavailable.push({ toolId: consumer, dependencyId: id, reason: 'filtered' }); return;
      }
      if (visiting.includes(id)) {
        localUnavailable.push({ toolId: consumer, dependencyId: id, reason: 'cycle', path: [...visiting.slice(visiting.indexOf(id)), id] }); return;
      }
      if (checked.has(id)) return;
      visiting.push(id);
      const dependencies = new Set(node.prerequisites);
      for (const handle of request.requiredHandles?.[id] ?? []) {
        if (availableHandle(handle)) continue;
        const producers = [...nodes.values()].filter(candidate => candidate.produces.includes(handle));
        const explicit = producers.filter(candidate => dependencies.has(candidate.id));
        const candidates = explicit.length > 0 ? explicit : producers.filter(candidate => eligible(candidate.id));
        if (candidates.length === 1) dependencies.add(candidates[0].id);
        else localUnavailable.push({ toolId: id, handle,
          reason: candidates.length > 1 ? 'ambiguous_handle_provider' : 'missing_handle' });
      }
      const sorted = [...dependencies].sort(compareCatalogStrings);
      edges.set(id, sorted);
      for (const dependency of sorted) inspect(dependency, id);
      visiting.pop();
      checked.add(id);
    };
    inspect(root, root);
    if (localUnavailable.length) { unavailable.push(...localUnavailable); continue; }
    const localSelected = new Set<string>();
    const add = (id: string): void => {
      if (localSelected.has(id)) return;
      const node = nodes.get(id)!;
      for (const dependency of edges.get(id) ?? []) {
        if (isSatisfied(node, nodes.get(dependency)!, facts.get(dependency), request.requiredHandles?.[id])) {
          satisfied.push({ toolId: id, dependencyId: dependency });
        } else add(dependency);
      }
      localSelected.add(id);
    };
    add(root);
    for (const id of localSelected) selectedIds.add(id);
  }
  return freezeCatalogValue({ catalogVersion: catalog.catalogVersion, selectedIds: [...selectedIds],
    exposures: [...selectedIds].map(id => ({ id, exposureReason: requested.has(id) ? 'selected' : 'prerequisite',
      scores: null, confidence: 'high' as const })),
    satisfiedDependencies: unique(satisfied), unavailableDependencies: unique(unavailable) });
}

function isSatisfied(consumer: ToolDependencyNode, provider: ToolDependencyNode, actual: ReadonlySet<string> | undefined,
  required?: readonly string[]): boolean {
  if (!actual) return false;
  const linkedHandles = (required ?? consumer.consumes).filter(handle => provider.produces.includes(handle));
  return linkedHandles.every(handle => actual.has(handle));
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
}
