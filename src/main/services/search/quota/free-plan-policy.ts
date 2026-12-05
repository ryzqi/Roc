import { searchBudgetSchema, type SearchBudget, type SearchProviderId } from '../../../../shared/search';
import { RocDomainError } from '../../errors';
import { createDefaultSearchConfig } from '../config/search-config-defaults';

const defaults = createDefaultSearchConfig();

/** Settings may lower a local guard, but cannot change its unit, reset period or free ceiling. */
export function effectiveFreeBudget(providerId: SearchProviderId, budget: SearchBudget): SearchBudget {
  const parsed = searchBudgetSchema.safeParse(budget);
  const ceiling = defaults.providers[providerId].budget;
  if (!parsed.success || parsed.data.unit !== ceiling.unit || parsed.data.period !== ceiling.period) {
    throw new RocDomainError({code: 'search_free_budget_invalid', message: '搜索预算单位或周期不符合免费模式。',
      category: 'validation', retryable: false});
  }
  return {...parsed.data, localHardLimit: Math.min(parsed.data.localHardLimit, ceiling.localHardLimit)};
}
