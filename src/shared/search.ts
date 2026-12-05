import { z } from 'zod';

export const searchProviderIds = ['tavily', 'firecrawl', 'exa', 'jina', 'openalex',
  'semantic_scholar', 'ncbi', 'crossref', 'arxiv', 'europe_pmc', 'direct', 'searxng'] as const;
export const searchProviderIdSchema = z.enum(searchProviderIds);
export type SearchProviderId = z.infer<typeof searchProviderIdSchema>;
export const searchRotationSchema = z.enum(['round_robin', 'failover', 'priority']);
export const searchBudgetSchema = z.object({
  unit: z.enum(['credits', 'usd', 'tokens', 'requests']),
  period: z.enum(['calendar_month', 'utc_day', 'lifetime']),
  localHardLimit: z.number().finite().nonnegative().max(1_000_000_000)
}).strict();
export type SearchBudget = z.infer<typeof searchBudgetSchema>;

const labelSchema = z.string().trim().min(1).max(40);
export const searchCredentialConfigSchema = z.object({
  id: z.uuid(),
  label: labelSchema,
  secretRef: z.string().regex(/^search_[a-z_]+_[0-9a-f-]{36}$/),
  enabled: z.boolean(),
  priority: z.number().int().min(0).max(1000),
  masked: z.string().max(32),
  createdAt: z.iso.datetime()
}).strict();
export type SearchCredentialConfig = z.infer<typeof searchCredentialConfigSchema>;
export const searchPublicCredentialSchema = searchCredentialConfigSchema.omit({ secretRef: true });

export const searchProviderPolicySchema = z.object({
  enabled: z.boolean(),
  priority: z.number().int().min(0).max(1000),
  rotation: searchRotationSchema,
  budget: searchBudgetSchema,
  contactEmail: z.union([z.literal(''), z.email().max(254)]),
  endpoint: z.url().max(2048).nullable()
}).strict();
export type SearchProviderPolicy = z.infer<typeof searchProviderPolicySchema>;
export const searchProviderConfigSchema = searchProviderPolicySchema.extend({
  quotaGroup: z.string().regex(/^[a-z_]+:default$/),
  credentials: z.array(searchCredentialConfigSchema).max(32)
}).strict();
export type SearchProviderConfig = z.infer<typeof searchProviderConfigSchema>;
export const searchConfigSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  mode: z.literal('free_only'),
  providers: z.record(searchProviderIdSchema, searchProviderConfigSchema)
}).strict();
export type SearchConfig = z.infer<typeof searchConfigSchema>;

export const searchPublicProviderConfigSchema = searchProviderConfigSchema.extend({
  credentials: z.array(searchPublicCredentialSchema).max(32)
});
export const searchPublicConfigSchema = searchConfigSchema.extend({
  providers: z.record(searchProviderIdSchema, searchPublicProviderConfigSchema)
});
export type SearchPublicConfig = z.infer<typeof searchPublicConfigSchema>;

export function toPublicSearchConfig(config: SearchConfig): SearchPublicConfig {
  return {
    ...config,
    providers: Object.fromEntries(Object.entries(config.providers).map(([id, provider]) => [id, {
      ...provider, credentials: provider.credentials.map(({secretRef: _secretRef, ...credential}) => credential)
    }])) as SearchPublicConfig['providers']
  };
}

export const searchProviderMetadataSchema = z.object({
  id: searchProviderIdSchema,
  name: z.string(),
  description: z.string(),
  capabilities: z.array(z.enum(['search', 'read', 'news', 'academic', 'paper_acquisition'])),
  availability: z.enum(['ready', 'planned']),
  acceptsContactEmail: z.boolean(),
  requiresApiKey: z.boolean(),
  anonymousAccess: z.enum(['none', 'limited', 'public', 'self_hosted']),
  supportsMultipleKeys: z.boolean(),
  maxActiveKeys: z.number().int().nonnegative(),
  keyPortalUrl: z.url().nullable(),
  docsUrl: z.url(),
  freePlan: z.object({
    description: z.string(),
    quotaUnit: searchBudgetSchema.shape.unit,
    noCreditCard: z.boolean(),
    reset: z.enum(['provider_defined', 'none']),
    policyUrl: z.url(),
    verifiedAt: z.iso.datetime().nullable()
  }).strict(),
  defaultEnabled: z.boolean(),
  defaultPriority: z.number().int(),
  rateLimitScope: z.enum(['key', 'account', 'host', 'provider']),
  quotaScope: z.enum(['account', 'none']),
  billingMode: z.literal('free_only'),
  freeRequestProfile: z.string(),
  minimumIntervalMs: z.number().int().nonnegative(),
  credentialTest: z.object({ estimatedUsage: z.number().nonnegative(), unit: searchBudgetSchema.shape.unit,
    description: z.string() }).strict()
}).strict();
export type SearchProviderMetadata = z.infer<typeof searchProviderMetadataSchema>;
export const searchSettingsSnapshotSchema = z.object({
  config: searchPublicConfigSchema,
  catalog: z.array(searchProviderMetadataSchema)
}).strict();
export type SearchSettingsSnapshot = z.infer<typeof searchSettingsSnapshotSchema>;
export const searchSettingsSaveRequestSchema = z.object({
  revision: z.number().int().nonnegative(),
  providers: z.partialRecord(searchProviderIdSchema, searchProviderPolicySchema.partial())
}).strict();
export type SearchSettingsSaveRequest = z.infer<typeof searchSettingsSaveRequestSchema>;
export const searchCredentialAddRequestSchema = z.object({
  providerId: searchProviderIdSchema, label: labelSchema,
  plaintext: z.string().min(1).max(4096)
}).strict();
export const searchCredentialRequestSchema = z.object({
  providerId: searchProviderIdSchema, credentialId: z.uuid()
}).strict();
export const searchCredentialEnableRequestSchema = searchCredentialRequestSchema.extend({enabled: z.boolean()});
export const searchCredentialRenameRequestSchema = searchCredentialRequestSchema.extend({label: labelSchema});
export const searchCredentialPriorityRequestSchema = searchCredentialRequestSchema.extend({priority: z.number().int().min(0).max(1000)});
export const searchCredentialSavedSchema = z.object({
  saved: z.literal(true), credential: searchPublicCredentialSchema
}).strict();
export const searchCredentialRemovedSchema = z.object({removed: z.literal(true)}).strict();
export const searchProviderRequestSchema = z.object({providerId: searchProviderIdSchema}).strict();
export const searchProviderRecoverRequestSchema = searchProviderRequestSchema.extend({
  credentialId: z.uuid().nullable(), confirmedProviderReset: z.literal(true)
});
export const searchProviderLinkRequestSchema = searchProviderRequestSchema.extend({kind: z.enum(['key', 'docs'])});
export const searchProviderLinkResultSchema = z.object({opened: z.literal(true)}).strict();
export const searchCredentialStatusSchema = z.enum(['untested', 'healthy', 'invalid', 'blocked', 'cooldown', 'quota_exhausted', 'disabled']);
export const searchProviderHealthSchema = z.enum(['healthy', 'degraded', 'cooldown', 'quota_exhausted', 'disabled']);
export const searchCredentialRuntimeSchema = z.object({
  credentialId: z.uuid(), status: searchCredentialStatusSchema,
  lastUsedAt: z.iso.datetime().nullable(), lastFailureCode: z.string().nullable(),
  cooldownUntil: z.iso.datetime().nullable()
}).strict();
export const searchProviderRuntimeSchema = z.object({
  providerId: searchProviderIdSchema, health: searchProviderHealthSchema,
  credentials: z.array(searchCredentialRuntimeSchema)
}).strict();
export const searchStatusSchema = z.object({providers: z.array(searchProviderRuntimeSchema)}).strict();
export const searchUsageSchema = z.object({providers: z.array(z.object({
  providerId: searchProviderIdSchema,
  quotaGroup: z.string(), periodStart: z.iso.datetime(),
  estimatedUsed: z.number().nonnegative(), localHardLimit: z.number().nonnegative(),
  estimatedRemaining: z.number().nonnegative(), unit: searchBudgetSchema.shape.unit,
  providerConfirmedRemaining: z.number().nonnegative().nullable(),
  providerConfirmedAt: z.iso.datetime().nullable()
}).strict())}).strict();
export const searchCredentialTestResultSchema = z.object({
  ok: z.boolean(), code: z.string(), message: z.string(),
  estimatedUsage: z.number().nonnegative(), unit: searchBudgetSchema.shape.unit
}).strict();

const metricCount = z.number().int().nonnegative();
export const searchMetricsSchema = z.object({
  requestCount: metricCount, successCount: metricCount, failureCount: metricCount,
  cacheHitCount: metricCount, rejectedEventCount: metricCount,
  providers: z.array(z.object({
    providerId: searchProviderIdSchema, requestCount: metricCount, successCount: metricCount, failureCount: metricCount,
    averageLatencyMs: z.number().finite().nonnegative(), p95LatencyMs: z.number().finite().nonnegative(),
    fallbackCount: metricCount, cacheHitCount: metricCount, estimatedUsage: z.number().finite().nonnegative(),
    usageUnit: searchBudgetSchema.shape.unit.nullable(), emptyResultCount: metricCount,
    lastSuccessAt: z.iso.datetime().nullable(), lastFailureAt: z.iso.datetime().nullable(),
    errorCounts: z.record(z.string(), metricCount)
  }).strict()),
  credentials: z.array(z.object({credentialId: z.uuid(), selectionCount: metricCount}).strict()).max(1024)
}).strict();
