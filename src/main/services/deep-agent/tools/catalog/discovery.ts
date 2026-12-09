import type { RunCapabilityManifestToolV1 } from '../../../../../shared/types';
import { compareCatalogStrings, copyCatalogJson, freezeCatalogValue } from './schema';
import type { ToolDiscoveryMetadata, ToolExemplar } from './types';

/** Optional metadata.toolCatalog must be supplied by the local runtime factory, never remote tool prose. */
export function readToolDiscovery(tool: RunCapabilityManifestToolV1, metadata: unknown): ToolDiscoveryMetadata {
  const base: ToolDiscoveryMetadata = {
    domain: tool.provenance.kind === 'mcp' ? 'mcp' : 'unknown',
    taskTags: [], aliases: [], prerequisites: [], consumes: [], produces: [], exemplars: [],
    discoverySource: 'unknown'
  };
  let override: Record<string, unknown> = {};
  if (isRecord(metadata) && metadata.toolCatalog !== undefined) {
    if (metadata.modelMetadataSource !== 'roc') throw new Error(`tool_catalog_discovery_metadata_untrusted:${tool.modelVisibleName}`);
    if (!isRecord(metadata.toolCatalog)) throw new Error(`tool_catalog_discovery_metadata_invalid:${tool.modelVisibleName}`);
    override = metadata.toolCatalog;
    // Pick discovery fields explicitly; metadata cannot overwrite manifest authority or schema contracts.
  }
  const field = (key: keyof ToolDiscoveryMetadata): unknown => override[key] ?? base[key];
  return freezeCatalogValue({
    domain: textField(field('domain')),
    taskTags: stringSet(field('taskTags')), aliases: stringSet(field('aliases')),
    prerequisites: stringSet(field('prerequisites')), consumes: stringSet(field('consumes')), produces: stringSet(field('produces')),
    exemplars: exemplars(field('exemplars')),
    discoverySource: metadataHasDiscovery(metadata) ? 'runtime.metadata.toolCatalog' : base.discoverySource
  });
}

function metadataHasDiscovery(metadata: unknown): boolean {
  return isRecord(metadata) && metadata.toolCatalog !== undefined;
}

function textField(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error('tool_catalog_discovery_metadata_invalid');
  return value;
}

function stringSet(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('tool_catalog_discovery_metadata_invalid');
  return [...new Set(value.map(textField))].sort(compareCatalogStrings);
}

function exemplars(value: unknown): ToolExemplar[] {
  if (!Array.isArray(value)) throw new Error('tool_catalog_discovery_metadata_invalid');
  return value.map(example => {
    if (!isRecord(example) || !Object.hasOwn(example, 'input')) throw new Error('tool_catalog_discovery_metadata_invalid');
    return { source: textField(example.source), input: copyCatalogJson(example.input) };
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
