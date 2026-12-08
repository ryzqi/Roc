import type { ToolCatalog } from './types';

/** Validate discovery edges separately. Validation neither authorizes nor invokes a tool. */
export function validateToolDependencyGraph(catalog: Pick<ToolCatalog, 'dependencyGraph'>): void {
  const nodes = new Map(catalog.dependencyGraph.map(node => [node.id, node]));
  if (nodes.size !== catalog.dependencyGraph.length) throw new Error('tool_catalog_dependency_identity_collision');
  for (const node of nodes.values()) for (const id of node.prerequisites) {
    if (!nodes.has(id)) throw new Error(`tool_catalog_dependency_unknown:${node.id}:${id}`);
  }
  const complete = new Set<string>();
  const active = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): void => {
    if (active.has(id)) throw new Error(`tool_catalog_dependency_cycle:${[...path.slice(path.indexOf(id)), id].join(' -> ')}`);
    if (complete.has(id)) return;
    active.add(id);
    path.push(id);
    for (const dependency of nodes.get(id)!.prerequisites) visit(dependency);
    path.pop();
    active.delete(id);
    complete.add(id);
  };
  for (const id of nodes.keys()) visit(id);
}
