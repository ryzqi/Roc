import type { SearchConfig, SearchProviderId } from '../../../../shared/search';
import type { SearchRequest } from '../../../../shared/search-request';
import { providerCatalog } from '../catalog/provider-catalog';

export type SearchPlan = {
  domain: 'web' | 'academic';
  request: SearchRequest;
  providers: SearchProviderId[];
  warnings: string[];
};

/** Provider choice belongs to the platform; the caller supplies intent and filters only. */
export function planSearch(request: SearchRequest, config: SearchConfig, registeredProviderIds?: readonly SearchProviderId[]): SearchPlan {
  if (request.intent === 'academic') {
    return {domain: 'academic', request: structuredClone(request), providers: [], warnings: []};
  }
  const webProviders = providerCatalog.filter(provider => provider.capabilities.includes('search') &&
    (registeredProviderIds === undefined || registeredProviderIds.includes(provider.id)));
  const providers = webProviders.map(provider => provider.id).filter(id => config.providers[id].enabled).sort((a, b) => {
    if (request.intent === 'semantic' && (a === 'exa' || b === 'exa')) return a === 'exa' ? -1 : 1;
    return config.providers[a].priority - config.providers[b].priority ||
      webProviders.findIndex(provider => provider.id === a) - webProviders.findIndex(provider => provider.id === b);
  });
  return {domain: 'web', request: {...structuredClone(request), depth: 'basic'}, providers,
    warnings: request.depth === 'advanced' ? ['免费模式已将深度搜索调整为基础搜索。'] : []};
}
