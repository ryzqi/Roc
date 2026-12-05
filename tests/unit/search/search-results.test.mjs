import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {normalizeSearchUrl, normalizeSearchResults} = await importTypeScriptModule('src/main/services/search/results/result-normalizer.ts', {platform: 'node'});
const {fuseSearchResults} = await importTypeScriptModule('src/main/services/search/results/result-fusion.ts', {platform: 'node'});
const {searchResponseSchema} = await importTypeScriptModule('src/shared/search-result.ts', {platform: 'node'});
const date = '2026-12-05T00:00:00.000Z';
const row = (url, rank = 1, changes = {}) => ({title: 'Result', url, snippet: 'Summary', publishedAt: null, originalRank: rank, ...changes});
const normalize = (providerId, items, request) => normalizeSearchResults({providerId, items}, {retrievedAt: date, request});

test('URL normalization removes only known tracking and fragments while preserving citation URL', () => {
  const original = 'https://EXAMPLE.com:443/article?item=1&utm_source=agent&item=2&fbclid=track#section';
  const {results} = normalize('tavily', [row(original)]);
  assert.equal(results[0].url, original);
  assert.equal(results[0].canonicalUrl, 'https://example.com/article?item=1&item=2');
  assert.equal(results[0].domain, 'example.com');
  assert.deepEqual(results[0].provenance, [{provider: 'tavily', url: original, originalRank: 1}]);
  assert.equal(results[0].untrusted, true);
  assert.match(results[0].id, /^[a-f0-9]{64}$/);
  assert.equal(normalizeSearchUrl('https://example.com./article').canonicalUrl, 'https://example.com/article');
  assert.equal(normalizeSearchUrl('https://example.com/article?b=1&a=2').canonicalUrl, 'https://example.com/article?b=1&a=2');
});

test('untrusted result URLs reject private literals, URL ambiguity and non-web schemes', () => {
  for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,secret', 'http://localhost/',
    'http://host.local/', 'http://host.internal/', 'https://intranet/', 'http://user:secret@example.com/',
    'https://example.com:444/', 'https://example.com/\nheader', 'https://example.com\\@127.0.0.1/',
    'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0.0.0.0/', 'http://10.0.0.1/',
    'http://172.16.0.1/', 'http://192.168.1.1/', 'http://169.254.169.254/', 'http://100.64.0.1/',
    'http://198.18.0.1/', 'http://224.0.0.1/', 'http://192.0.2.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[fc00::1]/', 'http://[fe80::1]/', 'http://[ff02::1]/', 'http://[2001:db8::1]/',
    'http://[2001::1234]/', 'http://[2002:7f00:1::1]/', 'http://[3fff::1]/']) {
    assert.equal(normalizeSearchUrl(value), null, value);
  }
  assert(normalizeSearchUrl('https://8.8.8.8/'));
  assert(normalizeSearchUrl('https://[2606:4700:4700::1111]/'));
  assert(normalizeSearchUrl('https://arxiv.org/abs/2401.00001'));
});

test('normalizer independently enforces include/exclude domains and drops malformed rows', () => {
  const {results, warnings, rejectedCount} = normalize('firecrawl', [row('https://docs.example.com/a'),
    row('https://bad.example.com/b'), row('https://notexample.com/c'), row('http://127.0.0.1/private'),
    row('https://example.com/d', 1, {title: ''})], {includeDomains: ['example.com'], excludeDomains: ['bad.example.com']});
  assert.deepEqual(results.map(result => result.url), ['https://docs.example.com/a']);
  assert.equal(rejectedCount, 2);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings.join(), /127\.0|private/);
});

test('normalizer preserves independent academic sources and safely parses publication times', () => {
  const {results} = normalize('openreview', [row('https://openreview.net/forum?id=paper', 2, {publishedAt: '2026-11-02'}),
    row('https://openreview.net/forum?id=other', 3, {publishedAt: 'not a date'})]);
  assert.equal(results[0].provider, 'openreview');
  assert.equal(results[0].publishedAt, '2026-11-02T00:00:00.000Z');
  assert.equal(results[1].publishedAt, null);
  assert.equal(results[0].retrievedAt, date);
  assert.equal(normalize('INVALID/source', [row('https://example.com/')]).results.length, 0);
});

test('RRF deduplicates canonical URLs and counts the best rank once per provider', () => {
  const tavily = normalize('tavily', [row('https://example.com/a?utm_source=a', 2),
    row('https://example.com/a?utm_source=b', 5), row('https://example.com/b', 1)]).results;
  const exa = normalize('exa', [row('https://example.com/a', 3)]).results;
  const fused = fuseSearchResults([tavily, exa]);
  assert.equal(fused.length, 2);
  assert.equal(fused[0].canonicalUrl, 'https://example.com/a');
  assert.equal(fused[0].normalizedScore, 1 / 62 + 1 / 63);
  assert.equal(fused[0].originalRank, 2);
  assert.equal(fused[0].provider, 'tavily');
  assert.equal(fused[0].provenance.length, 3);
  assert.deepEqual(fuseSearchResults([exa, [...tavily].reverse()]), fused);
  fused[0].provenance[0].url = 'changed';
  assert.notEqual(exa[0].provenance[0].url, 'changed');
});

test('fusion uses source ranks instead of incomparable scores and keeps deterministic ties', () => {
  const a = normalize('tavily', [row('https://example.com/z', 2), row('https://example.com/a', 1)]).results;
  const b = normalize('exa', [row('https://example.com/b', 1)]).results;
  a[0].normalizedScore = 9999;
  b[0].normalizedScore = 0;
  assert.deepEqual(fuseSearchResults([a, b]).map(item => item.url), ['https://example.com/a', 'https://example.com/b', 'https://example.com/z']);
  assert.equal(fuseSearchResults([a, b], {limit: 1}).length, 1);
  for (const options of [{k: NaN}, {k: -1}, {limit: 0}, {limit: 101}]) assert.throws(() => fuseSearchResults([a], options));
});

test('shared envelopes require provenance and untrusted markings while accepting academic references', () => {
  const result = normalize('dblp', [row('https://dblp.org/rec/paper')]).results[0];
  result.academic = {searchId: 'search1', executionId: 'exec1', candidateId: 'paper1', identity: 'doi:10.1/paper'};
  const response = {ok: true, query: 'paper', intent: 'academic', results: [result], providersUsed: ['dblp'], cacheHit: false, warnings: []};
  assert(searchResponseSchema.safeParse(response).success);
  assert.equal(searchResponseSchema.safeParse({...response, results: [{...result, untrusted: false}]}).success, false);
  assert.equal(searchResponseSchema.safeParse({...response, results: [{...result, provenance: []}]}).success, false);
  assert.equal(searchResponseSchema.safeParse({...response, secretRef: 'secret'}).success, false);
});
