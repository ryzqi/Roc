import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {ExaSearchProvider} = await importTypeScriptModule('src/main/services/search/providers/exa-provider.ts', {platform: 'node'});
const request = {query: 'checkpoint architecture', intent: 'semantic', depth: 'basic', maxResults: 5};
const credential = {id: 'key-a', plaintext: 'synthetic-exa-key'};
const signal = () => new AbortController().signal;
const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: {'content-type': 'application/json', ...headers}
});
const result = {title: 'Checkpoint', url: 'https://docs.example.org/checkpoint', highlights: ['First', 'Second'],
  publishedDate: '2026-11-30T12:00:00Z', score: 0.9, text: 'Full content must not be copied', summary: 'No synthesis'};

test('Exa always uses Lite with at most ten results and indexed highlights only', async () => {
  let call;
  const provider = new ExaSearchProvider({fetchImpl: async (url, init) => {
    call = {url, ...init, headers: new Headers(init.headers), body: JSON.parse(init.body)};
    return response({results: [result], costDollars: {total: 0.004}});
  }});
  const value = await provider.search({...request, maxResults: 10}, credential, signal());
  assert.equal(call.url, 'https://api.exa.ai/search');
  assert.equal(call.method, 'POST');
  assert.equal(call.redirect, 'error');
  assert.equal(call.headers.get('x-api-key'), credential.plaintext);
  assert.equal(call.headers.get('authorization'), null);
  assert.deepEqual(call.body, {query: request.query, type: 'lite', numResults: 10, contents: {highlights: true}});
  assert(!JSON.stringify(call.body).includes(credential.plaintext));
  assert.equal(provider.estimateUsage(request), 0.004);
  assert.equal(value.actualUsage, undefined, 'Exa costDollars is only an estimate, never an actual charge or account balance');
  assert(value.warnings.some(warning => warning.includes('估算')));
  assert.deepEqual(value.items, [{title: result.title, url: result.url, snippet: 'First\nSecond',
    publishedAt: '2026-11-30T12:00:00.000Z', originalRank: 1}]);
});

test('Exa maps news, domain and time filters and explicitly reports unsupported language filtering', async () => {
  const now = Date.parse('2026-12-05T12:00:00.000Z');
  const provider = new ExaSearchProvider({now: () => now, fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.query, request.query);
    assert.equal(body.category, 'news');
    assert.deepEqual(body.includeDomains, ['example.org']);
    assert.deepEqual(body.excludeDomains, ['spam.example.org']);
    assert.equal(body.startPublishedDate, '2026-11-28T12:00:00.000Z');
    assert.equal(body.endPublishedDate, '2026-12-05T12:00:00.000Z');
    assert.equal(body.language, undefined);
    assert.equal(body.userLocation, undefined);
    return response({results: []});
  }});
  const value = await provider.search({...request, intent: 'news', timeRange: 'week',
    includeDomains: ['example.org'], excludeDomains: ['spam.example.org'], language: 'zh-CN'}, credential, signal());
  assert(value.warnings.some(warning => warning.includes('不支持语言过滤')));
});

test('Exa rejects anonymous, unsupported and oversized requests before sending network traffic', async () => {
  let calls = 0;
  const provider = new ExaSearchProvider({fetchImpl: async () => { calls++; throw new Error('must not fetch'); }});
  assert.equal(provider.supportsAnonymous, false);
  await assert.rejects(provider.search(request, null, signal()), error => error.kind === 'invalid_key');
  for (const plaintext of ['', ' ', 'key\r\nInjected: value']) {
    await assert.rejects(provider.search(request, {...credential, plaintext}, signal()), error => error.kind === 'invalid_key');
  }
  for (const patch of [{depth: 'advanced'}, {intent: 'academic'}, {maxResults: 11}, {maxResults: 0}, {query: ''}, {contents: {summary: true}}]) {
    assert.throws(() => provider.estimateUsage({...request, ...patch}), error => error.kind === 'invalid_request');
    await assert.rejects(provider.search({...request, ...patch}, credential, signal()), error => error.kind === 'invalid_request');
  }
  assert.equal(calls, 0);
});

test('Exa preserves original rank, bounds result count and rejects unsafe URL forms', async () => {
  const provider = new ExaSearchProvider({fetchImpl: async () => response({results: [
    {...result, url: 'file:///etc/passwd'}, {...result, url: 'https://user:password@example.org/'},
    {...result, publishedDate: 'bad date'}, {...result, title: 'Second'}, {...result, title: 'Third'}
  ], notices: [{text: credential.plaintext}], warnings: [{message: credential.plaintext}]})});
  const value = await provider.search({...request, maxResults: 2}, credential, signal());
  assert.equal(value.items.length, 2);
  assert.deepEqual(value.items.map(item => item.originalRank), [3, 4]);
  assert.equal(value.items[0].publishedAt, null);
  assert(!JSON.stringify(value).includes(credential.plaintext));
});

test('Exa stops the account if upstream estimates exceed the fixed Lite request profile', async () => {
  const provider = new ExaSearchProvider({fetchImpl: async () => response({results: [result], costDollars: {total: 0.007}})});
  await assert.rejects(provider.search(request, credential, signal()), error => error.kind === 'account_quota_exhausted');
});

test('Exa classifies quota and uncertain rate-limit scopes as account-wide and never retries', async () => {
  for (const [status, kind] of [[400, 'invalid_request'], [401, 'invalid_key'], [403, 'provider_forbidden'],
    [402, 'account_quota_exhausted'], [429, 'account_rate_limited'], [503, 'provider_unavailable'], [504, 'network_timeout']]) {
    let calls = 0;
    const provider = new ExaSearchProvider({fetchImpl: async () => {
      calls++; return response({tag: 'API_KEY_BUDGET_EXCEEDED', error: credential.plaintext}, status, {'retry-after': '61'});
    }});
    await assert.rejects(provider.search(request, credential, signal()), error => {
      assert.equal(error.kind, kind);
      assert.equal(error.httpStatus, status);
      assert.equal(error.retryAfterMs, 61000);
      assert(!String(error).includes(credential.plaintext));
      assert(!JSON.stringify(error).includes(credential.plaintext));
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('Exa malformed success and transport failures are sanitized', async () => {
  const malformed = new ExaSearchProvider({fetchImpl: async () => response({error: credential.plaintext})});
  await assert.rejects(malformed.search(request, credential, signal()), error => error.kind === 'provider_unavailable' && !String(error).includes(credential.plaintext));
  for (const [name, kind] of [['Error', 'provider_unavailable'], ['TimeoutError', 'network_timeout']]) {
    const provider = new ExaSearchProvider({fetchImpl: async () => { const error = new Error(credential.plaintext); error.name = name; throw error; }});
    await assert.rejects(provider.search(request, credential, signal()), error => error.kind === kind && !String(error).includes(credential.plaintext));
  }
});

test('Exa treats fully malformed nonempty results as unavailable while preserving genuine empty results', async () => {
  const provider = new ExaSearchProvider({fetchImpl: async () => response({results: [null, {title: 42},
    {...result, url: 'file:///etc/passwd'}]})});
  await assert.rejects(provider.search(request, credential, signal()), error => error.kind === 'provider_unavailable');
  const empty = new ExaSearchProvider({fetchImpl: async () => response({results: []})});
  assert.deepEqual((await empty.search(request, credential, signal())).items, []);
});

test('Exa propagates cancellation without retry or credential invalidation', async () => {
  const controller = new AbortController(), reason = new DOMException('Cancelled', 'AbortError');
  let calls = 0;
  const provider = new ExaSearchProvider({fetchImpl: async (_url, init) => {
    calls++;
    return new Promise((_resolve, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true}); });
  }});
  const pending = provider.search(request, credential, controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(provider.search(request, credential, controller.signal), error => error === reason);
  assert.equal(calls, 1);
});
