import type { SearchRequest } from '../../../../shared/search-request';
import type { SearchProviderId } from '../../../../shared/search';

export type ProviderCredential = Readonly<{id: string; plaintext: string}>;
export type ProviderSearchItem = {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string | null;
  originalRank: number;
};
export type ProviderSearchResult = {
  providerId: SearchProviderId;
  items: ProviderSearchItem[];
  /** Upstream reported request charge, never the account's remaining balance. */
  actualUsage?: number;
  warnings: string[];
};
export interface SearchProvider {
  readonly id: SearchProviderId;
  readonly supportsAnonymous: boolean;
  estimateUsage(request: SearchRequest): number;
  search(request: SearchRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderSearchResult>;
}
export type ProviderExecutionContext = {
  signal?: AbortSignal;
  runId?: string | null;
  projectId?: string | null;
  requestId?: string;
  queryHash?: string;
};
