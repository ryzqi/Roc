import { z } from 'zod';
import { searchBudgetSchema, searchProviderIdSchema } from '../../../../shared/search';
import { searchProviderFailureCodes } from '../../../../shared/search-result';

export const searchEventSchema = z.object({
  type: z.enum(['search.request.started', 'search.provider.selected', 'search.credential.selected',
    'search.provider.succeeded', 'search.provider.failed', 'search.provider.fallback',
    'search.credential.invalid', 'search.quota.exhausted', 'search.cache.hit', 'search.request.completed']),
  requestId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/), queryHash: z.string().regex(/^[a-f0-9]{64}$/),
  providerId: searchProviderIdSchema.optional(), credentialId: z.uuid().nullable().optional(),
  code: z.enum([...searchProviderFailureCodes, 'cancelled',
    'search_local_budget_exhausted', 'search_provider_disabled', 'search_credential_missing',
    'search_credentials_unavailable', 'search_provider_cooldown', 'search_provider_not_registered',
    'search_execution_failed', 'search_free_budget_invalid', 'search_usage_invalid',
    'search_usage_write_failed', 'search_usage_corrupt', 'search_usage_missing', 'search_usage_completed',
    'search_quota_group_invalid', 'search_budget_contract_changed']).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  latencyMs: z.number().finite().nonnegative().optional(), usage: z.number().finite().nonnegative().optional(),
  usageUnit: searchBudgetSchema.shape.unit.optional(), success: z.boolean().optional(),
  resultCount: z.number().int().nonnegative().optional(), cacheHit: z.boolean().optional(), dispatched: z.boolean().optional(),
  occurredAt: z.iso.datetime().optional(), runId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional()
}).strict();
export type SearchEvent = z.infer<typeof searchEventSchema>;
