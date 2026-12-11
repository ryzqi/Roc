import type { ToolCatalog, ToolDescriptor } from '../catalog';

/** Selection constraints only narrow the frozen catalog. They never authorize execution. */
export type ToolDiscoveryConstraints = {
  readonly allowedCanonicalIds: readonly string[];
  readonly executionScope: ToolDescriptor['executionScopes'][number];
  readonly effects?: readonly ToolDescriptor['effectClass'][];
  readonly domains?: readonly string[];
  readonly resourceScopes?: readonly ToolDescriptor['resourceScope'][];
};

export type ToolDiscoveryRequest = ToolDiscoveryConstraints & {
  readonly query: string;
  readonly topK?: number;
  readonly signal?: AbortSignal;
  /** Hosts may resolve an explicitly named tool without asking an embedding provider to rank it. */
  readonly preferExact?: boolean;
  /** Ambient tool selection must not perform a separate provider call. */
  readonly lexicalOnly?: boolean;
};

/** Implemented by a real embedding provider. No local hash/token vector substitutes. */
export type DenseEmbeddingAdapter = {
  readonly version: string;
  readonly dimensions: number;
  embed(input: {
    readonly texts: readonly string[];
    readonly purpose: 'query' | 'document';
    readonly signal?: AbortSignal;
  }): Promise<{ readonly version: string; readonly vectors: readonly (readonly number[])[] }>;
};

export type DenseStatus =
  | { readonly status: 'available'; readonly version: string }
  | { readonly status: 'unavailable'; readonly reason: 'not_configured' | 'invalid_adapter' | 'invalid_response' | 'provider_error' | 'timeout' }
  | { readonly status: 'not_used'; readonly reason: 'empty_candidates' | 'empty_query' | 'exact_name' | 'local_menu' };

/** Heuristic retrieval evidence, not a calibrated probability or execution permission. */
export type ToolConfidence = 'exact' | 'high' | 'medium' | 'low' | 'none';
export type ToolRetrievalScores = {
  readonly exactName: number;
  readonly alias: number;
  readonly bm25: number;
  readonly dense: number | null;
  readonly total: number;
};
export type ToolRetrievalMatch = {
  readonly id: string;
  readonly exposureReason: 'exact_name' | 'alias' | 'hybrid' | 'bm25' | 'dense';
  readonly scores: ToolRetrievalScores;
  readonly confidence: ToolConfidence;
};
export type ToolDiscoveryResult = {
  readonly catalogVersion: string;
  readonly matches: readonly ToolRetrievalMatch[];
  readonly confidence: ToolConfidence;
  readonly dense: DenseStatus;
  readonly topK: number;
};
export type ToolDiscoveryOptions = {
  readonly dense?: DenseEmbeddingAdapter;
  readonly maxTopK?: number;
  /** LRU vector entries, shared by documents and queries; zero disables caching. */
  readonly maxCacheEntries?: number;
};
export type ToolDiscovery = {
  search(catalog: ToolCatalog, request: ToolDiscoveryRequest): Promise<ToolDiscoveryResult>;
  clearCache(): void;
};
