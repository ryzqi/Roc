import type { SearchProviderId } from '../../../../shared/search';
import type { SearchProvider } from './provider-contract';
import { TavilySearchProvider } from './tavily-provider';
import { FirecrawlSearchProvider } from './firecrawl-provider';
import { ExaSearchProvider } from './exa-provider';

export function createSearchProviderRegistry(options: {fetchImpl?: typeof fetch} = {}): ReadonlyMap<SearchProviderId, SearchProvider> {
  const providers: SearchProvider[] = [new TavilySearchProvider(options), new FirecrawlSearchProvider(options), new ExaSearchProvider(options)];
  return new Map(providers.map(provider => [provider.id, provider]));
}
