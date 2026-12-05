import { searchConfigSchema, type SearchBudget, type SearchConfig, type SearchProviderConfig, type SearchProviderId } from '../../../../shared/search';
import { providerCatalog } from '../catalog/provider-catalog';

function defaultBudget(id: SearchProviderId): SearchBudget {
  switch (id) {
    case 'tavily': case 'firecrawl': return {unit: 'credits', period: 'calendar_month', localHardLimit: 800};
    case 'exa': return {unit: 'usd', period: 'calendar_month', localHardLimit: 8};
    case 'openalex': return {unit: 'usd', period: 'utc_day', localHardLimit: 0.8};
    case 'jina': return {unit: 'tokens', period: 'lifetime', localHardLimit: 8_000_000};
    default: return {unit: 'requests', period: 'utc_day', localHardLimit: 10_000};
  }
}

export function createDefaultSearchConfig(): SearchConfig {
  const providers = Object.fromEntries(providerCatalog.map(provider => [provider.id, {
    enabled: provider.defaultEnabled, priority: provider.defaultPriority,
    rotation: provider.id === 'exa' ? 'failover' : 'round_robin',
    credentials: [], quotaGroup: `${provider.id}:default`, budget: defaultBudget(provider.id),
    contactEmail: '', endpoint: null
  } satisfies SearchProviderConfig]));
  return searchConfigSchema.parse({schemaVersion: 1, revision: 0, mode: 'free_only', providers});
}
