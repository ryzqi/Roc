import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {FirecrawlSearchProvider} = await importTypeScriptModule('src/main/services/search/providers/firecrawl-provider.ts', {platform: 'node'});
const request = changes => ({query: 'Roc search', intent: 'general', depth: 'basic', maxResults: 5, ...changes});
const signal = () => new AbortController().signal;
const web = (url = 'https://docs.example.test/start', changes = {}) => ({title: 'Documentation', url, description: 'Read the docs', ...changes});
const json = (rows, changes = {}) => Response.json({success: true, data: {web: rows}, creditsUsed: 2, ...changes});

test('Firecrawl search keeps the fixed basic profile and converts source ranks and usage', async () => {
  const provider = new FirecrawlSearchProvider({fetchImpl: async (url, init) => {
    assert.equal(url, 'https://api.firecrawl.dev/v2/search');
    assert.equal(init.headers.get('Authorization'), 'Bearer fixture-key');
    assert.deepEqual(JSON.parse(init.body), {
      query: 'Roc search', limit: 5, sources: ['web'], highlights: false, domainTools: false, timeout: 20_000
    });
    return json([web(undefined, {position: 7, score: 0.99, markdown: 'not requested'})]);
  }});
  assert.equal(provider.estimateUsage(request()), 2);
  const result = await provider.search(request(), {id: 'credential', plaintext: 'fixture-key'}, signal());
  assert.equal(result.providerId, 'firecrawl');
  assert.equal(result.actualUsage, 2);
  assert.deepEqual(result.items, [{title: 'Documentation', url: 'https://docs.example.test/start',
    snippet: 'Read the docs', publishedAt: null, originalRank: 7}]);
  assert.deepEqual(result.warnings, []);
});

test('anonymous Firecrawl requests omit Authorization entirely', async () => {
  let calls = 0;
  const provider = new FirecrawlSearchProvider({fetchImpl: async (_url, init) => {
    calls += 1;
    assert.equal(init.headers.has('Authorization'), false);
    return json([]);
  }});
  assert.equal(provider.supportsAnonymous, true);
  assert.deepEqual((await provider.search(request(), null, signal())).items, []);
  for (const plaintext of [' ', 'fixture-key\ninvalid', 'fixture-key\rinvalid']) {
    await assert.rejects(provider.search(request(), {id: 'empty', plaintext}, signal()), error => error.kind === 'invalid_key');
  }
  assert.equal(calls, 1);
});

test('Firecrawl news uses one news source and documented time filters without adding paid features', async () => {
  for (const [timeRange, tbs] of Object.entries({day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y'})) {
    const provider = new FirecrawlSearchProvider({fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.sources, ['news']);
      assert.equal(body.tbs, tbs);
      assert.equal(body.limit, 10);
      assert.equal(body.scrapeOptions, undefined);
      return json([], {data: {news: [{title: 'Announcement', url: 'https://news.example.test/',
        snippet: 'Latest release', date: '2026-12-05', position: 2}]}});
    }});
    const result = await provider.search(request({intent: 'news', maxResults: 10, timeRange}), null, signal());
    assert.equal(result.items[0].snippet, 'Latest release');
    assert.equal(result.items[0].publishedAt, '2026-12-05T00:00:00.000Z');
    assert.equal(result.items[0].originalRank, 2);
  }
});

test('include and exclude domain filters are enforced locally with hostname boundaries', async () => {
  const provider = new FirecrawlSearchProvider({fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.deepEqual(body.includeDomains, ['example.test']);
    assert.equal(body.excludeDomains, undefined);
    return json([web(), web('https://blocked.example.test/private'), web('https://example.test.evil.test/'),
      web('https://evil-example.test/'), web('https://EXAMPLE.TEST./original?q=1#fragment')]);
  }});
  const result = await provider.search(request({includeDomains: ['EXAMPLE.TEST'], excludeDomains: ['blocked.example.test']}), null, signal());
  assert.deepEqual(result.items.map(item => item.url), ['https://docs.example.test/start', 'https://EXAMPLE.TEST./original?q=1#fragment']);
  assert.deepEqual(result.items.map(item => item.originalRank), [1, 5]);
  assert.ok(result.warnings.some(warning => warning.includes('本地过滤')));
});

test('exclude-only filters use the upstream filter and filter descendants locally', async () => {
  const provider = new FirecrawlSearchProvider({fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.deepEqual(body.excludeDomains, ['example.test']);
    assert.equal(body.includeDomains, undefined);
    return json([web(), web('https://safe.test/')]);
  }});
  const result = await provider.search(request({excludeDomains: ['example.test']}), null, signal());
  assert.deepEqual(result.items.map(item => item.url), ['https://safe.test/']);
});

test('unsupported language and ambiguous dates are explicit; raw upstream warnings stay private', async () => {
  const provider = new FirecrawlSearchProvider({fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.language, undefined);
    assert.equal(body.lang, undefined);
    assert.equal(body.location, undefined);
    assert.equal(body.country, undefined);
    return json([web(undefined, {date: '2 hours ago'})], {warning: 'fixture-key failed upstream'});
  }});
  const result = await provider.search(request({language: 'zh-CN'}), null, signal());
  assert.equal(result.items[0].publishedAt, null);
  assert.equal(result.warnings.length, 3);
  assert.ok(result.warnings.some(warning => warning.includes('语言')));
  assert.ok(!JSON.stringify(result).includes('fixture-key'));
});

test('unsupported free-profile or oversized requests fail before network and quota estimation', async () => {
  let calls = 0;
  const provider = new FirecrawlSearchProvider({fetchImpl: async () => { calls += 1; return json([]); }});
  for (const value of [request({depth: 'advanced'}), request({intent: 'academic'}), request({query: 'x'.repeat(501)}),
    request({maxResults: 11}), request({includeDomains: ['https://example.test/']}), request({scrapeOptions: {}})]) {
    assert.throws(() => provider.estimateUsage(value), error => error.kind === 'invalid_request');
    await assert.rejects(provider.search(value, null, signal()), error => error.kind === 'invalid_request');
  }
  assert.equal(calls, 0);
});

test('malformed responses cannot become successful results or leak arbitrary provider errors', async () => {
  for (const value of [{success: false, error: 'fixture-key'}, {success: true, data: {}},
    {success: true, data: {web: [{url: 'javascript:alert(1)', title: 'bad'}]}}]) {
    const provider = new FirecrawlSearchProvider({fetchImpl: async () => Response.json(value)});
    await assert.rejects(provider.search(request(), null, signal()), error => {
      assert.equal(error.kind, 'provider_unavailable');
      assert.ok(!`${error.message}${JSON.stringify(error)}`.includes('fixture-key'));
      return true;
    });
  }
  const provider = new FirecrawlSearchProvider({fetchImpl: async () => json([
    null, web('https://fixture-key@example.test/'), web(), web('https://safe.test/')
  ], {creditsUsed: -100})});
  const result = await provider.search(request({maxResults: 1}), null, signal());
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].originalRank, 3);
  assert.equal(result.actualUsage, undefined);
  assert.equal(result.warnings.length, 2);
});

test('untrusted result fields and array sizes are bounded before reaching tool output', async () => {
  for (const change of [{title: 'a'.repeat(2001)}, {url: `https://example.test/${'a'.repeat(8192)}`},
    {description: 'a'.repeat(24001)}, {date: 'a'.repeat(101)}]) {
    const provider = new FirecrawlSearchProvider({fetchImpl: async () => json([web(undefined, change), web('https://valid.test/')])});
    const result = await provider.search(request(), null, signal());
    assert.deepEqual(result.items.map(item => item.url), ['https://valid.test/']);
    assert.equal(result.warnings.length, 1);
  }
  const provider = new FirecrawlSearchProvider({fetchImpl: async () => json(Array.from({length: 101}, () => web()))});
  await assert.rejects(provider.search(request(), null, signal()), error => error.kind === 'provider_unavailable');
});

test('rate limits are account-scoped with Retry-After and no local request retries', async () => {
  let calls = 0;
  const provider = new FirecrawlSearchProvider({now: () => Date.parse('2026-12-05T00:00:00Z'), fetchImpl: async () => {
    calls += 1;
    return Response.json({error: 'fixture-key'}, {status: 429, headers: {'Retry-After': 'Sat, 05 Dec 2026 00:02:00 GMT'}});
  }});
  await assert.rejects(provider.search(request(), null, signal()), error => {
    assert.equal(error.kind, 'account_rate_limited');
    assert.equal(error.retryAfterMs, 120_000);
    assert.equal(error.httpStatus, 429);
    return true;
  });
  assert.equal(calls, 1);
});
