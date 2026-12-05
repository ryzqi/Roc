import type { validatePublicTarget } from '../../network/public-http-reader';
import type { ReadProvider } from './read-contract';
import { DirectReadProvider } from './direct-reader-provider';
import { FirecrawlReadProvider } from './firecrawl-reader-provider';
import { JinaReadProvider } from './jina-reader-provider';
import type { SearchProviderId } from '../../../../shared/search';
import type { SearchProvider } from './provider-contract';
import { TavilySearchProvider } from './tavily-provider';
import { FirecrawlSearchProvider } from './firecrawl-provider';
import { ExaSearchProvider } from './exa-provider';

export function createSearchProviderRegistry(options: {fetchImpl?: typeof fetch} = {}): ReadonlyMap<SearchProviderId, SearchProvider> {
  const providers: SearchProvider[] = [new TavilySearchProvider(options), new FirecrawlSearchProvider(options), new ExaSearchProvider(options)];
  return new Map(providers.map(provider => [provider.id, provider]));
}

export function createReadProviderRegistry(options: {
  fetchImpl?: typeof fetch; validateTarget?: typeof validatePublicTarget;
} = {}): ReadonlyMap<SearchProviderId, ReadProvider> {
  const providers: ReadProvider[] = [new DirectReadProvider(), new FirecrawlReadProvider(options), new JinaReadProvider(options)];
  return new Map(providers.map(provider => [provider.id, provider]));
}
