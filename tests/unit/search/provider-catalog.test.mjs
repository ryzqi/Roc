import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {providerCatalog, getProviderMetadata} = await importTypeScriptModule('src/main/services/search/catalog/provider-catalog.ts');
const {getProviderOfficialLink} = await importTypeScriptModule('src/main/services/search/catalog/provider-key-links.ts', {platform: 'node'});
const {searchProviderIds, searchProviderMetadataSchema} = await importTypeScriptModule('src/shared/search.ts', {platform: 'node'});

test('catalog covers every provider and retains academic capabilities', () => {
  assert.deepEqual(new Set(providerCatalog.map(provider => provider.id)), new Set(searchProviderIds));
  for (const provider of providerCatalog) {
    searchProviderMetadataSchema.parse(provider);
    assert.equal(provider.billingMode, 'free_only');
    assert.equal(new URL(provider.docsUrl).protocol, 'https:');
    if (provider.keyPortalUrl) assert.equal(new URL(getProviderOfficialLink(provider.id, 'key')).protocol, 'https:');
    assert.equal(getProviderOfficialLink(provider.id, 'docs'), new URL(provider.docsUrl).href);
  }
  for (const id of ['openalex', 'semantic_scholar', 'ncbi', 'crossref', 'arxiv', 'europe_pmc']) {
    assert.ok(getProviderMetadata(id).capabilities.includes('academic'));
    assert.ok(!getProviderMetadata(id).capabilities.includes('search'));
  }
});

test('academic key policy remains single active key and optional providers stay disabled', () => {
  for (const id of ['openalex', 'semantic_scholar', 'ncbi']) {
    assert.equal(getProviderMetadata(id).maxActiveKeys, 1);
    assert.equal(getProviderMetadata(id).supportsMultipleKeys, false);
  }
  for (const id of ['jina', 'searxng']) assert.equal(getProviderMetadata(id).defaultEnabled, false);
  assert.equal(getProviderMetadata('tavily').quotaScope, 'account');
  assert.equal(getProviderMetadata('firecrawl').quotaScope, 'account');
  assert.equal(getProviderMetadata('jina').freePlan.reset, 'none');
  assert.throws(() => getProviderOfficialLink('crossref', 'key'), {code: 'search_key_page_unavailable'});
});

test('metadata callers cannot change returned official URLs', () => {
  const copy = getProviderMetadata('tavily');
  copy.keyPortalUrl = 'https://attacker.example/key';
  copy.capabilities.push('academic');
  assert.equal(getProviderOfficialLink('tavily', 'key'), 'https://app.tavily.com/home');
  assert.ok(!getProviderMetadata('tavily').capabilities.includes('academic'));
  assert.throws(() => providerCatalog.find(p => p.id === 'tavily').capabilities.push('academic'), TypeError);
});
