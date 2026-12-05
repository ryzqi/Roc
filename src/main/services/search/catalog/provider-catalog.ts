import type { SearchProviderId, SearchProviderMetadata } from '../../../../shared/search';

type CatalogInput = Pick<SearchProviderMetadata, 'id' | 'name' | 'description' | 'capabilities' | 'docsUrl'> &
  Partial<Omit<SearchProviderMetadata, 'id' | 'name' | 'description' | 'capabilities' | 'docsUrl'>>;

function metadata(input: CatalogInput): SearchProviderMetadata {
  return {
    availability: 'ready', acceptsContactEmail: false,
    requiresApiKey: false, anonymousAccess: 'public', supportsMultipleKeys: false, maxActiveKeys: 0,
    keyPortalUrl: null, defaultEnabled: true, defaultPriority: 100,
    rateLimitScope: 'host', quotaScope: 'none', billingMode: 'free_only',
    freeRequestProfile: 'public_api', minimumIntervalMs: 1000,
    freePlan: {description: '无需凭据的公开接口；可用性与限流以官方政策为准。', quotaUnit: 'requests',
      noCreditCard: true, reset: 'none', policyUrl: input.docsUrl, verifiedAt: null},
    credentialTest: {estimatedUsage: 1, unit: 'requests', description: '一次最小请求；受供应商限流约束。'},
    ...input
  };
}

const catalog: SearchProviderMetadata[] = [
  metadata({id: 'tavily', name: 'Tavily', description: '网页与新闻搜索', capabilities: ['search', 'news'],
    requiresApiKey: false, anonymousAccess: 'limited', supportsMultipleKeys: true, maxActiveKeys: 32, defaultPriority: 10,
    keyPortalUrl: 'https://app.tavily.com/home', docsUrl: 'https://docs.tavily.com/',
    rateLimitScope: 'account', quotaScope: 'account', freeRequestProfile: 'basic_no_answer_no_raw_content', minimumIntervalMs: 600,
    freePlan: {description: '官方免 Key 模式有独立限制；Key 的免费额度按账户共享。额度与重置以控制台为准，须关闭 PAYG 与自动充值。',
      quotaUnit: 'credits', noCreditCard: true, reset: 'provider_defined', policyUrl: 'https://docs.tavily.com/documentation/api-credits', verifiedAt: '2026-12-05T00:00:00.000Z'},
    credentialTest: {estimatedUsage: 1, unit: 'credits', description: '最小 Basic Search，预计消耗 1 credit。'}}),
  metadata({id: 'firecrawl', name: 'Firecrawl', description: '网页搜索与单页读取', capabilities: ['search', 'read', 'news'],
    requiresApiKey: false, anonymousAccess: 'limited', supportsMultipleKeys: true, maxActiveKeys: 32, defaultPriority: 20,
    keyPortalUrl: 'https://www.firecrawl.dev/app', docsUrl: 'https://docs.firecrawl.dev/',
    rateLimitScope: 'account', quotaScope: 'account', freeRequestProfile: 'search_no_scrape_or_single_page_markdown', minimumIntervalMs: 1000,
    freePlan: {description: '官方免 Key 模式有独立限制；免费额度按账户或团队共享，供应商账期与 Roc 日历月预算可能不同。须关闭自动充值。',
      quotaUnit: 'credits', noCreditCard: true, reset: 'provider_defined', policyUrl: 'https://docs.firecrawl.dev/billing', verifiedAt: '2026-12-05T00:00:00.000Z'},
    credentialTest: {estimatedUsage: 2, unit: 'credits', description: '一次最小搜索，预计最多消耗 2 credits。'}}),
  metadata({id: 'exa', name: 'Exa', description: '语义搜索', capabilities: ['search'],
    requiresApiKey: true, anonymousAccess: 'none', supportsMultipleKeys: true, maxActiveKeys: 32, defaultPriority: 30,
    keyPortalUrl: 'https://dashboard.exa.ai/api-keys', docsUrl: 'https://docs.exa.ai/',
    rateLimitScope: 'account', quotaScope: 'account', freeRequestProfile: 'lite_highlights_only_no_summary', minimumIntervalMs: 1000,
    freePlan: {description: 'Lite 搜索；周期免费额度与一次性赠送额度以控制台为准，不能视为同一额度。须关闭付费与自动充值。',
      quotaUnit: 'usd', noCreditCard: true, reset: 'provider_defined', policyUrl: 'https://exa.ai/docs/admin/pricing', verifiedAt: '2026-12-05T00:00:00.000Z'},
    credentialTest: {estimatedUsage: 0.004, unit: 'usd', description: '一次 Lite Search，Roc 预算估算 $0.004。'}}),
  metadata({id: 'jina', name: 'Jina Reader', description: '可选网页读取', capabilities: ['read'],
    anonymousAccess: 'limited', supportsMultipleKeys: false, maxActiveKeys: 1, defaultEnabled: false, defaultPriority: 40,
    keyPortalUrl: 'https://jina.ai/api-dashboard/key-manager', docsUrl: 'https://jina.ai/reader/',
    rateLimitScope: 'account', quotaScope: 'account', freeRequestProfile: 'reader_only',
    freePlan: {description: '免费 Token 可能为一次性赠送且限非商业用途；默认关闭，使用前核对官方政策。',
      quotaUnit: 'tokens', noCreditCard: true, reset: 'none', policyUrl: 'https://jina.ai/reader/', verifiedAt: null},
    credentialTest: {estimatedUsage: 10000, unit: 'tokens', description: '一次读取，预留 10,000 tokens，并发送服务端 Token 上限；不自动验证。'}}),
  metadata({id: 'openalex', name: 'OpenAlex', description: '学术作品、作者与引用关系', capabilities: ['academic'],
    maxActiveKeys: 1, defaultPriority: 10, keyPortalUrl: 'https://openalex.org/settings/api',
    docsUrl: 'https://developers.openalex.org/', quotaScope: 'account', rateLimitScope: 'account',
    freeRequestProfile: 'academic_metadata_only',
    freePlan: {description: '每个应用最多一个免费 Key；每日预算以官方账户为准，不通过多账户轮换扩大额度。',
      quotaUnit: 'usd', noCreditCard: true, reset: 'provider_defined', policyUrl: 'https://developers.openalex.org/', verifiedAt: null},
    credentialTest: {estimatedUsage: 0.001, unit: 'usd', description: '一次学术元数据请求；预留 $0.001 本地预算。'}}),
  metadata({id: 'semantic_scholar', name: 'Semantic Scholar', description: '学术论文检索与引用图谱',
    capabilities: ['academic'], maxActiveKeys: 1, defaultPriority: 40,
    keyPortalUrl: 'https://www.semanticscholar.org/product/api', docsUrl: 'https://api.semanticscholar.org/api-docs/',
    rateLimitScope: 'key', freeRequestProfile: 'academic_metadata_only', minimumIntervalMs: 1000}),
  metadata({id: 'ncbi', name: 'PubMed / NCBI', description: '生物医学文献检索', capabilities: ['academic'],
    maxActiveKeys: 1, defaultPriority: 50, keyPortalUrl: 'https://account.ncbi.nlm.nih.gov/settings/',
    docsUrl: 'https://www.ncbi.nlm.nih.gov/books/NBK25501/', rateLimitScope: 'account', minimumIntervalMs: 350}),
  metadata({id: 'crossref', name: 'Crossref', description: 'DOI 与学术元数据', capabilities: ['academic'], acceptsContactEmail: true,
    defaultPriority: 20, docsUrl: 'https://www.crossref.org/documentation/retrieve-metadata/rest-api/', minimumIntervalMs: 1000}),
  metadata({id: 'arxiv', name: 'arXiv', description: '预印本检索与公开论文获取', capabilities: ['academic', 'paper_acquisition'],
    defaultPriority: 30, docsUrl: 'https://info.arxiv.org/help/api/', minimumIntervalMs: 3000}),
  metadata({id: 'europe_pmc', name: 'Europe PMC', description: '生命科学文献与开放全文', capabilities: ['academic', 'paper_acquisition'],
    defaultPriority: 60, docsUrl: 'https://europepmc.org/RestfulWebService'}),
  metadata({id: 'direct', name: 'Direct Reader', description: '本机读取公开网页与 PDF', capabilities: ['read'],
    defaultPriority: 0, docsUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP', freeRequestProfile: 'public_http_only', minimumIntervalMs: 0}),
  metadata({id: 'searxng', name: 'SearXNG', description: '用户自托管元搜索', capabilities: ['search'], availability: 'planned',
    anonymousAccess: 'self_hosted', defaultEnabled: false, defaultPriority: 100, docsUrl: 'https://docs.searxng.org/', freeRequestProfile: 'self_hosted_json',
    freePlan: {description: '用户自行部署；不使用随机公共实例，托管成本由用户管理。',
      quotaUnit: 'requests', noCreditCard: true, reset: 'none', policyUrl: 'https://docs.searxng.org/', verifiedAt: null}})
];

// A single main-process catalog owns all official URLs and provider policy.
export const providerCatalog: readonly SearchProviderMetadata[] = deepFreeze(catalog);
export function getProviderMetadata(id: SearchProviderId): SearchProviderMetadata {
  const provider = providerCatalog.find(entry => entry.id === id);
  if (provider === undefined) throw new Error('Unknown search provider.');
  return structuredClone(provider);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
