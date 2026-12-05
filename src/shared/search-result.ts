import { z } from 'zod';
import { searchRequestSchema } from './search-request';

/** Academic source identities remain source identities, independent of web provider registration. */
export const searchSourceIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const searchProviderFailureCodes = [
  'invalid_key', 'key_rate_limited', 'account_rate_limited', 'account_quota_exhausted',
  'provider_forbidden', 'provider_unavailable', 'network_timeout', 'invalid_request',
  'credential_missing', 'credentials_unavailable', 'provider_disabled', 'provider_cooldown',
  'local_budget_exhausted', 'configuration_unavailable'
] as const;
export const searchProviderFailureCodeSchema = z.enum(searchProviderFailureCodes);
export type SearchProviderFailureCode = z.infer<typeof searchProviderFailureCodeSchema>;
export const searchProvenanceSchema = z.object({
  provider: searchSourceIdSchema, url: z.string().max(8192), originalRank: z.number().int().positive()
}).strict();
export const searchAcademicReferenceSchema = z.object({
  searchId: z.string().min(1).max(200), executionId: z.string().min(1).max(200),
  candidateId: z.string().min(1).max(200), identity: z.string().min(1).max(1000)
}).strict();
export const searchResultSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/), title: z.string().max(2000),
  url: z.string().max(8192), canonicalUrl: z.string().max(8192), domain: z.string().max(253),
  snippet: z.string().max(24000), content: z.string().max(100000).optional(),
  publishedAt: z.iso.datetime().nullable(), retrievedAt: z.iso.datetime(),
  provider: searchSourceIdSchema, originalRank: z.number().int().positive(),
  normalizedScore: z.number().finite().nonnegative(), contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  untrusted: z.literal(true), provenance: z.array(searchProvenanceSchema).min(1).max(100),
  academic: searchAcademicReferenceSchema.optional()
}).strict();
export type SearchResult = z.infer<typeof searchResultSchema>;

const responseBase = z.object({
  query: z.string().max(2000), intent: searchRequestSchema.shape.intent,
  providersUsed: z.array(searchSourceIdSchema).max(32), cacheHit: z.boolean(),
  warnings: z.array(z.string().max(500)).max(32)
});
export const searchSuccessResponseSchema = responseBase.extend({
  ok: z.literal(true), results: z.array(searchResultSchema).max(10)
}).strict();
export const searchFailureResponseSchema = responseBase.extend({
  ok: z.literal(false), results: z.array(searchResultSchema).length(0),
  error: z.object({
    code: z.enum(['search_providers_unavailable', 'search_invalid_request',
      'search_configuration_unavailable', 'search_academic_unavailable']),
    message: z.string().max(300),
    providers: z.array(z.object({provider: searchSourceIdSchema, code: searchProviderFailureCodeSchema}).strict()).max(32),
    retryable: z.literal(false), suggestion: z.string().max(300)
  }).strict()
}).strict();
export const searchResponseSchema = z.discriminatedUnion('ok', [searchSuccessResponseSchema, searchFailureResponseSchema]);
export type SearchResponse = z.infer<typeof searchResponseSchema>;
export type SearchFailureResponse = z.infer<typeof searchFailureResponseSchema>;
