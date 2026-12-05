import type { SearchProviderId } from '../../../../shared/search';
import { RocDomainError } from '../../errors';
import { getProviderMetadata } from './provider-catalog';

const officialDomains = new Set(['app.tavily.com', 'docs.tavily.com', 'www.firecrawl.dev', 'docs.firecrawl.dev',
  'dashboard.exa.ai', 'docs.exa.ai', 'jina.ai', 'openalex.org', 'developers.openalex.org',
  'www.semanticscholar.org', 'api.semanticscholar.org', 'account.ncbi.nlm.nih.gov', 'www.ncbi.nlm.nih.gov',
  'www.crossref.org', 'info.arxiv.org', 'europepmc.org', 'developer.mozilla.org', 'docs.searxng.org']);

export function getProviderOfficialLink(providerId: SearchProviderId, kind: 'key' | 'docs'): string {
  const provider = getProviderMetadata(providerId);
  const value = kind === 'key' ? provider.keyPortalUrl : provider.docsUrl;
  if (value === null) throw new RocDomainError({code: 'search_key_page_unavailable',
    message: '此服务不需要申请 API Key。', category: 'validation', retryable: false});
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !officialDomains.has(url.hostname)) {
    throw new RocDomainError({code: 'search_official_link_invalid', message: '搜索服务官方链接未通过校验。',
      category: 'permission', retryable: false});
  }
  return url.href;
}
