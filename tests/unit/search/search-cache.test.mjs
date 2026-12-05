import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {SearchCache, searchQueryHash} = await importTypeScriptModule('src/main/services/search/results/search-cache.ts', {platform: 'node'});
const request = {query: 'Architecture', intent: 'general', depth: 'basic', maxResults: 5};
const response = {ok: true, query: request.query, intent: 'general', results: [], providersUsed: ['tavily'], cacheHit: false, warnings: []};

test('provider-independent query hashes include every meaningful filter and normalize domain order', () => {
  const key = searchQueryHash(request);
  for (const change of [{query: 'Different'}, {intent: 'news'}, {depth: 'advanced'}, {maxResults: 6}, {timeRange: 'day'},
    {includeDomains: ['example.com']}, {excludeDomains: ['example.com']}, {language: 'zh'}]) {
    assert.notEqual(searchQueryHash({...request, ...change}), key);
  }
  assert.equal(searchQueryHash({...request, includeDomains: ['example.com', 'arxiv.org', 'example.com']}),
    searchQueryHash({...request, includeDomains: ['arxiv.org', 'example.com']}));
  assert.equal(searchQueryHash({...request, apiKey: 'SECRET', provider: 'exa'}), key);
  assert.equal(searchQueryHash({...request, query: '  Architecture  '}), key);
});

test('cache TTL differs for general, news and transient failures', () => {
  for (const [result, ttl] of [[response, 900_000], [{...response, intent: 'news'}, 300_000],
    [{...response, ok: false, providersUsed: [], error: {code: 'search_providers_unavailable', message: 'Unavailable', providers: [],
      retryable: false, suggestion: 'Configure'}}, 30_000]]) {
    let now = 1000;
    const cache = new SearchCache({now: () => now});
    const key = searchQueryHash({...request, intent: result.intent});
    cache.set(key, 0, result);
    now += ttl - 1;
    assert.equal(cache.get(key, 0).cacheHit, true);
    now++;
    assert.equal(cache.get(key, 0), null);
  }
});

test('configuration revisions invalidate cache and callers cannot mutate stored responses', () => {
  const cache = new SearchCache(), key = searchQueryHash(request);
  const input = structuredClone(response);
  cache.set(key, 1, input);
  input.warnings.push('later change');
  assert.equal(cache.get(key, 2), null);
  const first = cache.get(key, 1);
  first.warnings.push('consumer change');
  assert.deepEqual(cache.get(key, 1).warnings, []);
  cache.clear();
  assert.equal(cache.get(key, 1), null);
});

test('bounded LRU evicts old entries and does not retain oversize results', () => {
  const cache = new SearchCache({maxEntries: 2});
  const hashes = ['A', 'B', 'C'].map(query => searchQueryHash({...request, query}));
  cache.set(hashes[0], 0, response);
  cache.set(hashes[1], 0, response);
  cache.get(hashes[0], 0);
  cache.set(hashes[2], 0, response);
  assert.equal(cache.get(hashes[1], 0), null);
  assert(cache.get(hashes[0], 0));
  const tiny = new SearchCache({maxBytes: 10});
  tiny.set(hashes[0], 0, response);
  assert.equal(tiny.get(hashes[0], 0), null);
  const disabled = new SearchCache({maxEntries: 0});
  disabled.set(hashes[0], 0, response);
  assert.equal(disabled.get(hashes[0], 0), null);
});

test('academic evidence identities never enter the generic search cache', () => {
  const cache = new SearchCache(), key = searchQueryHash({...request, intent: 'academic'});
  cache.set(key, 0, {...response, intent: 'academic', providersUsed: ['openalex']});
  assert.equal(cache.get(key, 0), null);
  assert.throws(() => new SearchCache({maxEntries: Infinity}));
  assert.throws(() => new SearchCache({maxBytes: -1}));
});
