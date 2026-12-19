import type { RunCapabilityManifestToolV1, RunCapabilityManifestV1 } from '../../../../../shared/types';
import { runCapabilityManifestToolSchema } from '../../../../../shared/schemas/agent';
import { assertMcpToolContractMatches, readMcpToolContractMetadata } from '../../../../plugins/mcp/mcp-tool-contract';
import { isRecord, readToolDiscovery } from './discovery';
import { compareCatalogStrings, copyCatalogJson, freezeCatalogValue, hashCatalogValue,
  NORMALIZED_TOOL_SCHEMA_VERSION, normalizeCatalogToolSchema } from './schema';
import type { RuntimeCatalogTool, ToolCard, ToolCatalog, ToolCatalogSnapshot, ToolDescriptor, ToolOutputContract } from './types';

export type * from './types';
export { NORMALIZED_TOOL_SCHEMA_VERSION, normalizeCatalogToolSchema } from './schema';
export { validateToolDependencyGraph } from './planner';
export const TOOL_CATALOG_FORMAT_VERSION = 1 as const;

/**
 * Bind a complete frozen manifest to actual runtime descriptors, including framework tools.
 * Callers choose the manifest/scope before calling this function. No policy is inferred, widened,
 * migrated, or written back. Runtime and manifest inputs are never frozen or mutated by the catalog.
 * Unavailable authorized tools and unbound runtime tools fail closed; aliases are search terms only.
 */
export function createToolCatalog(manifest: Pick<RunCapabilityManifestV1, 'tools'>, runtimeTools: readonly RuntimeCatalogTool[]): ToolCatalog {
  const descriptors = createToolDescriptors(manifest, runtimeTools);
  const cards = descriptors.map(toCard);
  const dependencyGraph = descriptors.map(({ id, prerequisites, consumes, produces }) => ({ id, prerequisites, consumes, produces }));
  return freezeCatalogValue({ formatVersion: TOOL_CATALOG_FORMAT_VERSION, normalizedSchemaVersion: NORMALIZED_TOOL_SCHEMA_VERSION,
    catalogVersion: 'tool-catalog-v1:' + hashCatalogValue(descriptors), descriptors, cards, dependencyGraph });
}

/** Same contract validation and fingerprints without rebuilding retrieval cards,
 * dependency graph and aggregate catalog hash at every model boundary. */
export function createToolDescriptors(
  manifest: Pick<RunCapabilityManifestV1, 'tools'>, runtimeTools: readonly RuntimeCatalogTool[]
): readonly ToolDescriptor[] {
  const identities = new Set<string>();
  const modelNames = new Set<string>();
  const names = new Map<string, RunCapabilityManifestToolV1>();
  for (const input of manifest.tools) {
    const policy = runCapabilityManifestToolSchema.parse(input);
    requireName(policy.canonicalIdentity);
    requireName(policy.modelVisibleName);
    if (identities.has(policy.canonicalIdentity)) throw new Error(`tool_catalog_identity_collision:${policy.canonicalIdentity}`);
    if (modelNames.has(policy.modelVisibleName)) throw new Error(`tool_catalog_name_collision:${policy.modelVisibleName}`);
    identities.add(policy.canonicalIdentity);
    modelNames.add(policy.modelVisibleName);
    bindName(names, policy.modelVisibleName, policy);
    if (policy.provenance.kind === 'mcp') {
      const contract = policy.mcpContract;
      if (contract === undefined) throw new Error(`mcp_manifest_contract_missing:${policy.modelVisibleName}`);
      if (contract.serverId !== policy.provenance.serverId || policy.canonicalIdentity !== `mcp:${contract.serverId}:${contract.remoteToolName}` ||
        contract.runtimeToolName !== `${contract.serverId}_${contract.remoteToolName}`) {
        throw new Error(`tool_catalog_mcp_identity_mismatch:${policy.modelVisibleName}`);
      }
      bindName(names, contract.runtimeToolName, policy);
    }
  }

  const runtimeNames = new Set<string>();
  const bound = new Set<string>();
  const descriptors: ToolDescriptor[] = [];
  for (const runtime of runtimeTools) {
    requireName(runtime.name);
    if (runtimeNames.has(runtime.name)) throw new Error(`tool_catalog_runtime_name_collision:${runtime.name}`);
    runtimeNames.add(runtime.name);
    const policy = names.get(runtime.name);
    if (policy === undefined) throw new Error(`tool_catalog_tool_not_authorized:${runtime.name}`);
    if (bound.has(policy.canonicalIdentity)) throw new Error(`tool_catalog_identity_collision:${policy.canonicalIdentity}`);
    bound.add(policy.canonicalIdentity);
    if (typeof runtime.description !== 'string' || runtime.description.trim().length === 0) {
      throw new Error(`tool_catalog_description_missing:${runtime.name}`);
    }
    if (policy.provenance.kind === 'mcp') {
      assertMcpToolContractMatches(policy.mcpContract!, readMcpToolContractMetadata(runtime), policy.modelVisibleName);
    }
    const schema = normalizeCatalogToolSchema(runtime.schema);
    const outputSchema = isRecord(runtime.metadata) ? runtime.metadata.outputSchema : undefined;
    const outputContract: ToolOutputContract = outputSchema === undefined || outputSchema === null
      ? { status: 'unknown', source: 'unknown', schema: null, hash: null, version: null }
      : { status: 'declared', source: 'runtime.metadata.outputSchema', ...normalizeCatalogToolSchema(outputSchema) };
    // Drop only absent optional fields. Values and missing reconcile/tool versions stay exactly as frozen.
    const authority = copyCatalogJson(Object.fromEntries(Object.entries(policy).filter(([, value]) => value !== undefined))) as RunCapabilityManifestToolV1;
    const discovery = readToolDiscovery(policy, runtime.metadata);
    const descriptor = {
      ...authority, id: policy.canonicalIdentity, name: runtime.name, description: runtime.description,
      normalizedSchemaVersion: schema.normalizedSchemaVersion, inputSchema: schema.schema,
      schemaHash: schema.hash, schemaVersion: schema.version, outputContract,
      ...discovery
    };
    descriptors.push(freezeCatalogValue({ ...descriptor, descriptorVersion: `tool-descriptor-v1:${hashCatalogValue(descriptor)}` }));
  }
  for (const policy of manifest.tools) {
    if (!bound.has(policy.canonicalIdentity)) throw new Error(`tool_catalog_authorized_descriptor_missing:${policy.modelVisibleName}`);
  }
  return Object.freeze(descriptors.sort((left, right) => compareCatalogStrings(left.id, right.id)));
}

export function getToolDescriptor(catalog: ToolCatalog, id: string): ToolDescriptor | undefined {
  return catalog.descriptors.find(descriptor => descriptor.id === id);
}

/** Retrieval accepts canonical IDs only; unknown IDs cannot be smuggled in as discovery aliases. */
export function getToolCards(catalog: ToolCatalog, ids?: readonly string[]): readonly ToolCard[] {
  if (ids === undefined) return catalog.cards;
  const requested = new Set(ids);
  for (const id of requested) if (getToolDescriptor(catalog, id) === undefined) throw new Error(`tool_catalog_tool_unknown:${id}`);
  return Object.freeze(catalog.cards.filter(card => requested.has(card.id)));
}

/** Compact freezeRevision payload. Descriptor hashes cover authority, MCP contracts and discovery metadata too. */
export function describeToolCatalog(catalog: ToolCatalog): ToolCatalogSnapshot {
  return freezeCatalogValue({ formatVersion: catalog.formatVersion, normalizedSchemaVersion: catalog.normalizedSchemaVersion,
    catalogVersion: catalog.catalogVersion,
    descriptors: catalog.descriptors.map(descriptor => ({
      id: descriptor.id, name: descriptor.name, modelVisibleName: descriptor.modelVisibleName,
      descriptorVersion: descriptor.descriptorVersion,
      inputSchemaHash: descriptor.schemaHash, inputSchemaVersion: descriptor.schemaVersion,
      outputContractStatus: descriptor.outputContract.status,
      outputSchemaHash: descriptor.outputContract.hash, outputSchemaVersion: descriptor.outputContract.version
    })) });
}

function toCard(descriptor: ToolDescriptor): ToolCard {
  const { inputSchema: _inputSchema, outputContract, ...card } = descriptor;
  return { ...card, outputContractStatus: outputContract.status,
    outputSchemaHash: outputContract.hash, outputSchemaVersion: outputContract.version };
}

function requireName(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) throw new Error('tool_catalog_identity_invalid');
}

function bindName(names: Map<string, RunCapabilityManifestToolV1>, name: string, policy: RunCapabilityManifestToolV1): void {
  const previous = names.get(name);
  if (previous !== undefined && previous.canonicalIdentity !== policy.canonicalIdentity) throw new Error(`tool_catalog_name_collision:${name}`);
  names.set(name, policy);
}
