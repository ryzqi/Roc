import type { SearchCredentialConfig, SearchProviderConfig, SearchProviderId } from '../../../../shared/search';
import { getProviderMetadata } from '../catalog/provider-catalog';
import { KeyHealthStore, type KeyLease } from './key-health-store';

export type KeySelection = {credential: SearchCredentialConfig; lease: KeyLease};

export class ProviderKeyScheduler {
  private readonly cursors = new Map<SearchProviderId, string>();

  constructor(readonly health = new KeyHealthStore()) {}

  select(providerId: SearchProviderId, config: SearchProviderConfig,
    options: {excludedCredentialIds?: ReadonlySet<string>} = {}): KeySelection | null {
    if (!config.enabled) return null;
    const enabled = config.credentials.filter(credential => credential.enabled);
    const maximum = getProviderMetadata(providerId).maxActiveKeys;
    // A corrupt caller cannot turn a single-key academic provider into a rotation service.
    if (enabled.length > maximum) return null;
    let ordered = config.rotation === 'priority'
      ? [...enabled].sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      : [...enabled];
    if (config.rotation === 'round_robin') {
      const previous = this.cursors.get(providerId);
      const index = ordered.findIndex(credential => credential.id === previous);
      if (index !== -1) ordered = [...ordered.slice(index + 1), ...ordered.slice(0, index + 1)];
    }
    for (const credential of ordered) {
      if (options.excludedCredentialIds?.has(credential.id)) continue;
      const lease = this.health.acquire({providerId, quotaGroup: config.quotaGroup, credentialId: credential.id});
      if (lease !== null) {
        this.cursors.set(providerId, credential.id);
        return {credential: structuredClone(credential), lease};
      }
    }
    return null;
  }
}
