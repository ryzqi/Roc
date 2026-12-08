import type { RunCapabilityManifestToolV1 } from '../../../../shared/types';
import { createToolCatalog, type ToolCatalog } from './catalog';

export type CatalogCandidate = { readonly name?: string; readonly description?: string;
  readonly schema?: unknown; readonly metadata?: unknown };

/** Bind only actual, scope-authorized definitions. The original frozen manifest is never rewritten. */
export function createRuntimeToolCatalog(
  contracts: readonly RunCapabilityManifestToolV1[],
  runtimeTools: readonly CatalogCandidate[],
  allowedNames: ReadonlySet<string>
): ToolCatalog {
  const tools = runtimeTools.filter(tool => tool !== null && typeof tool === 'object' &&
    typeof tool.name === 'string' && allowedNames.has(tool.name)).map(tool => {
    if (typeof tool.name !== 'string' || typeof tool.description !== 'string') throw new Error('tool_catalog_definition_invalid');
    return { name: tool.name, description: tool.description, schema: tool.schema, metadata: tool.metadata };
  });
  const present = new Set(tools.map(tool => tool.name));
  return createToolCatalog({ tools: contracts.filter(contract => present.has(contract.modelVisibleName)) }, tools);
}

export type ToolCatalogObservation = {
  canonicalToolId: string;
  catalogVersion: string;
  schemaHash: string;
  outputSchemaHash: string | null;
  exposureReason: string;
  retrievalScore?: number;
};

export function describeCatalogTool(catalog: ToolCatalog, name: string, exposureReason: string): ToolCatalogObservation | undefined {
  const tool = catalog.descriptors.find(descriptor => descriptor.modelVisibleName === name);
  return tool === undefined ? undefined : {
    canonicalToolId: tool.id, catalogVersion: catalog.catalogVersion,
    schemaHash: tool.schemaHash, outputSchemaHash: tool.outputContract.hash, exposureReason
  };
}
