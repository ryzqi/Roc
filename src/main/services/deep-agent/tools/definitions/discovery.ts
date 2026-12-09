import type {ToolDiscoveryMetadata} from '../catalog/types';

/** Local tool factories own discovery facts; the catalog never infers them from a name. */
export function toolDiscovery(domain: string, taskTags: readonly string[],
  details: Partial<Omit<ToolDiscoveryMetadata, 'domain' | 'taskTags' | 'discoverySource'>> = {}) {
  return {modelMetadataSource: 'roc', toolCatalog: {domain, taskTags, ...details}};
}
