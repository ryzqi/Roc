import type { SearchProviderFailureCode } from '../../../../shared/search-result';
import { RocDomainError } from '../../errors';
import { SearchProviderError } from '../errors/provider-errors';

export type SearchFailurePolicy = {code: SearchProviderFailureCode; allowFallback: boolean};

const executionFailures: Record<string, SearchProviderFailureCode> = {
  search_provider_disabled: 'provider_disabled',
  search_provider_not_registered: 'provider_unavailable',
  search_credential_missing: 'credential_missing',
  search_credentials_unavailable: 'credentials_unavailable',
  search_provider_cooldown: 'provider_cooldown',
  search_local_budget_exhausted: 'local_budget_exhausted'
};

/** No same-provider retries here. Broken accounting/configuration must stop further dispatch. */
export function searchFallbackPolicy(error: unknown): SearchFailurePolicy {
  if (error instanceof SearchProviderError) return {code: error.kind, allowFallback: true};
  if (error instanceof RocDomainError) {
    const code = executionFailures[error.code];
    if (code) return {code, allowFallback: true};
    return {code: 'configuration_unavailable', allowFallback: false};
  }
  return {code: 'provider_unavailable', allowFallback: true};
}
