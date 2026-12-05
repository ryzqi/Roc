import { searchConfigSchema, type SearchConfig } from '../../../../shared/search';
import { RocDomainError } from '../../errors';
import { getProviderMetadata } from '../catalog/provider-catalog';
import { createDefaultSearchConfig } from './search-config-defaults';

export { searchConfigSchema };
export { toPublicSearchConfig } from '../../../../shared/search';

/** Validate ownership and policy after structural validation; never echo rejected input. */
export function parseSearchConfig(input: unknown): SearchConfig {
  const parsed = searchConfigSchema.safeParse(input);
  if (!parsed.success) throw invalidConfig();
  const config = parsed.data;
  const defaults = createDefaultSearchConfig();
  const ids = new Set<string>();
  const refs = new Set<string>();
  for (const [id, provider] of Object.entries(config.providers)) {
    const metadata = getProviderMetadata(id as keyof typeof config.providers);
    const budget = defaults.providers[metadata.id].budget;
    if (provider.quotaGroup !== `${id}:default` || provider.budget.unit !== budget.unit || provider.budget.period !== budget.period ||
        provider.budget.localHardLimit > budget.localHardLimit) {
      throw invalidConfig();
    }
    if (provider.credentials.filter(key => key.enabled).length > metadata.maxActiveKeys ||
      (metadata.maxActiveKeys === 0 && provider.credentials.length > 0)) throw invalidConfig();
    if (provider.endpoint !== null) {
      const endpoint = new URL(provider.endpoint);
      if (id !== 'searxng' || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw invalidConfig();
      }
    }
    if (id !== 'crossref' && provider.contactEmail !== '') throw invalidConfig();
    for (const key of provider.credentials) {
      if (ids.has(key.id) || refs.has(key.secretRef) || key.secretRef !== `search_${id}_${key.id}`) throw invalidConfig();
      ids.add(key.id);
      refs.add(key.secretRef);
    }
  }
  return config;
}

function invalidConfig(): RocDomainError {
  return new RocDomainError({code: 'search_config_invalid', message: '搜索配置无效或版本不受支持。',
    category: 'validation', retryable: false, userAction: '请检查 search-config.json；原文件保持不变。'});
}
