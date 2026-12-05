import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {TavilySearchProvider} = await importTypeScriptModule('src/main/services/search/providers/tavily-provider.ts', {platform: 'node'});
const request = {query: 'LangGraph persistence', intent: 'documentation', depth: 'basic', maxResults: 5};
const credential = {id: 'key-a', plaintext: 'synthetic-tavily-key'};
const signal = () => new AbortController().signal;
const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: {'content-type': 'application/json', ...headers}
});
const result = {title: 'Persistence', url: 'https://docs.example.org/persistence', content: 'Checkpoint architecture', score: 0.91};

test('Tavily uses only Basic with fixed optional features disabled and authenticates only in the header', async () => {
  let call;
  const provider = new TavilySearchProvider({fetchImpl: async (url, init) => {
    call = {url, ...init, headers: new Headers(init.headers), body: JSON.parse(init.body)};
    return response({results: [{...result, published_date: 'Tue, 11 Mar 2025 17:00:00 GMT'}], usage: {credits: 1},
      answer: 'ignored', request_id: 'request-1'});
  }});
  const value = await provider.search(request, credential, signal());
  assert.equal(call.url, 'https://api.tavily.com/search');
  assert.equal(call.method, 'POST');
  assert.equal(call.redirect, 'error');
  assert.equal(call.headers.get('authorization'), `Bearer ${credential.plaintext}`);
  assert.equal(call.headers.get('x-tavily-access-mode'), null);
  assert.deepEqual(call.body, {query: request.query, search_depth: 'basic', max_results: 5, topic: 'general',
    auto_parameters: false, include_answer: false, include_raw_content: false, include_images: false,
    include_usage: true, include_published_date: true});
  assert(!JSON.stringify(call.body).includes(credential.plaintext));
  assert.equal(provider.estimateUsage(request), 1);
  assert.equal(value.actualUsage, 1);
  assert.deepEqual(value.items, [{title: result.title, url: result.url, snippet: result.content,
    publishedAt: '2025-03-11T17:00:00.000Z', originalRank: 1}]);
  assert.deepEqual(value.warnings, []);
});

test('Tavily official anonymous mode is explicit and never sends a credential', async () => {
  const provider = new TavilySearchProvider({fetchImpl: async (_url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-tavily-access-mode'), 'keyless');
    assert.equal(headers.get('authorization'), null);
    return response({results: []});
  }});
  assert.equal(provider.supportsAnonymous, true);
  const value = await provider.search(request, null, signal());
  assert.deepEqual(value.items, []);
  assert.equal(value.actualUsage, undefined);
});

test('Tavily maps news, date, domain and language filters without query rewriting', async () => {
  const provider = new TavilySearchProvider({fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.query, request.query);
    assert.equal(body.topic, 'news');
    assert.equal(body.time_range, 'week');
    assert.equal(body.filter_by_published_date, true);
    assert.deepEqual(body.include_domains, ['example.org']);
    assert.equal(body.include_domains_mode, 'restrict');
    assert.deepEqual(body.exclude_domains, ['spam.example.org']);
    assert.equal(body.language, 'zh-cn');
    assert.equal(body.filter_by_language, true);
    assert.equal(body.max_results, 10);
    return response({results: []});
  }});
  await provider.search({...request, intent: 'news', maxResults: 10, timeRange: 'week',
    includeDomains: ['example.org'], excludeDomains: ['spam.example.org'], language: 'zh-CN'}, credential, signal());
});

test('Tavily rejects unsupported depth, academic intent, bad limits and invalid credentials before network work', async () => {
  let calls = 0;
  const provider = new TavilySearchProvider({fetchImpl: async () => { calls++; throw new Error('must not fetch'); }});
  for (const patch of [{depth: 'advanced'}, {intent: 'academic'}, {maxResults: 11}, {maxResults: 0}, {query: ''}, {unknown: true}]) {
    assert.throws(() => provider.estimateUsage({...request, ...patch}), error => error.kind === 'invalid_request');
    await assert.rejects(provider.search({...request, ...patch}, credential, signal()), error => error.kind === 'invalid_request');
  }
  for (const plaintext of ['', ' ', 'key\r\nInjected: value']) {
    await assert.rejects(provider.search(request, {...credential, plaintext}, signal()), error => error.kind === 'invalid_key');
  }
  assert.equal(calls, 0);
});

test('Tavily limits normalized results, preserves upstream rank and never copies untrusted error fields', async () => {
  const provider = new TavilySearchProvider({fetchImpl: async () => response({results: [
    {...result, url: 'javascript:alert(1)'}, {...result, url: 'https://user:password@example.org/'},
    {...result, published_date: 'bad date'}, {...result, title: 'Second'}, {...result, title: 'Third'}
  ], usage: {credits: -1}, error: credential.plaintext})});
  const value = await provider.search({...request, maxResults: 2}, credential, signal());
  assert.equal(value.items.length, 2);
  assert.deepEqual(value.items.map(item => item.originalRank), [3, 4]);
  assert.equal(value.items[0].publishedAt, null);
  assert.equal(value.actualUsage, undefined);
  assert(value.warnings.length > 0);
  assert(!JSON.stringify(value).includes(credential.plaintext));
});

test('Tavily classifies HTTP errors conservatively, honors Retry-After and never retries in the adapter', async () => {
  for (const [status, kind] of [[401, 'invalid_key'], [403, 'provider_forbidden'], [402, 'account_quota_exhausted'],
    [429, 'account_rate_limited'], [432, 'account_quota_exhausted'], [433, 'account_quota_exhausted'],
    [434, 'provider_unavailable'], [500, 'provider_unavailable'], [503, 'provider_unavailable'], [504, 'network_timeout']]) {
    let calls = 0;
    const provider = new TavilySearchProvider({fetchImpl: async () => {
      calls++; return response({detail: {error: credential.plaintext}}, status, {'retry-after': '37'});
    }});
    await assert.rejects(provider.search(request, credential, signal()), error => {
      assert.equal(error.kind, kind);
      assert.equal(error.httpStatus, status);
      assert.equal(error.retryAfterMs, 37000);
      assert(!String(error).includes(credential.plaintext));
      assert(!JSON.stringify(error).includes(credential.plaintext));
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('Tavily rejects malformed success responses and safely maps transport timeout', async () => {
  const malformed = new TavilySearchProvider({fetchImpl: async () => response({message: credential.plaintext})});
  await assert.rejects(malformed.search(request, credential, signal()), error => error.kind === 'provider_unavailable' && !String(error).includes(credential.plaintext));
  const timeout = new TavilySearchProvider({fetchImpl: async () => { throw new DOMException(credential.plaintext, 'TimeoutError'); }});
  await assert.rejects(timeout.search(request, credential, signal()), error => error.kind === 'network_timeout' && !String(error).includes(credential.plaintext));
});

test('Tavily treats fully malformed nonempty results as unavailable while preserving genuine empty results', async () => {
  const provider = new TavilySearchProvider({fetchImpl: async () => response({results: [null, {title: 42},
    {...result, url: 'javascript:alert(1)'}]})});
  await assert.rejects(provider.search(request, credential, signal()), error => error.kind === 'provider_unavailable');
  const empty = new TavilySearchProvider({fetchImpl: async () => response({results: []})});
  assert.deepEqual((await empty.search(request, credential, signal())).items, []);
});

test('Tavily propagates cancellation before and during the request without provider-state errors', async () => {
  const controller = new AbortController(), reason = new DOMException('Cancelled', 'AbortError');
  let calls = 0;
  const provider = new TavilySearchProvider({fetchImpl: async (_url, init) => {
    calls++;
    return new Promise((_resolve, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true}); });
  }});
  const pending = provider.search(request, credential, controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(provider.search(request, credential, controller.signal), error => error === reason);
  assert.equal(calls, 1);
});
