import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {postProviderJson} = await importTypeScriptModule('src/main/services/search/providers/provider-http.ts', {platform: 'node'});
const endpoint = 'https://api.firecrawl.dev/v2/search';
const base = () => ({providerId: 'firecrawl', url: endpoint, body: {query: 'request'}, signal: new AbortController().signal});
const failure = (kind, status) => error => error.kind === kind && (status === undefined || error.httpStatus === status);

test('JSON transport uses only the fixed endpoint and refuses redirect credential forwarding', async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    assert.equal(url, endpoint);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers.get('Authorization'), 'Bearer fixture-key');
    assert.equal(init.headers.get('Content-Type'), 'application/json');
    assert.deepEqual(JSON.parse(init.body), {query: 'request'});
    return Response.json({success: true});
  };
  assert.deepEqual(await postProviderJson({...base(), headers: {Authorization: 'Bearer fixture-key'}, fetchImpl}), {success: true});
  for (const url of ['http://api.firecrawl.dev/v2/search', `${endpoint}?token=fixture-key`,
    'https://api.firecrawl.dev.evil.test/v2/search', 'https://api.firecrawl.dev/v2/scrape',
    'https://api.tavily.com/search', 'https://127.0.0.1/v2/search']) {
    await assert.rejects(postProviderJson({...base(), url, fetchImpl}), failure('invalid_request'));
  }
  assert.equal(calls, 1);
});

test('transport enforces the byte limit on both declared and streamed response sizes', async () => {
  let cancelled = 0;
  const oversized = new ReadableStream({cancel() { cancelled += 1; }});
  await assert.rejects(postProviderJson({...base(), fetchImpl: async () => new Response(oversized, {
    headers: {'Content-Length': String(2 * 1024 * 1024 + 1)}
  })}), failure('provider_unavailable'));
  assert.equal(cancelled, 1);
  const streamed = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled += 1; }
  });
  await assert.rejects(postProviderJson({...base(), fetchImpl: async () => new Response(streamed, {
    headers: {'Content-Length': '1'}
  })}), failure('provider_unavailable'));
  assert.equal(cancelled, 2);
});

test('successful missing, malformed and invalid UTF-8 JSON bodies fail without unsafe text fallback', async () => {
  const responses = [new Response(null), new Response('not-json fixture-key'), new Response(new Uint8Array([0xff]))];
  for (const response of responses) {
    await assert.rejects(postProviderJson({...base(), fetchImpl: async () => response}), error => {
      assert.equal(error.kind, 'provider_unavailable');
      assert.ok(!error.message.includes('fixture-key'));
      return true;
    });
  }
});

test('HTTP failures retain status and Retry-After without exposing upstream content', async () => {
  for (const [status, kind] of [[401, 'invalid_key'], [402, 'account_quota_exhausted'],
    [429, 'account_rate_limited'], [503, 'provider_unavailable']]) {
    await assert.rejects(postProviderJson({...base(), fetchImpl: async () => new Response('fixture-key', {
      status, headers: {'Retry-After': '120'}
    })}), error => {
      assert.equal(error.kind, kind);
      assert.equal(error.httpStatus, status);
      assert.equal(error.retryAfterMs, 120_000);
      assert.ok(!JSON.stringify(error).includes('fixture-key'));
      return true;
    });
  }
  await assert.rejects(postProviderJson({...base(), fetchImpl: async () => new Response(null, {status: 401})}), failure('invalid_key', 401));
  await assert.rejects(postProviderJson({...base(), fetchImpl: async () => new Response(new Uint8Array([0xff]), {status: 401})}),
    failure('invalid_key', 401));
});

test('adapter classification receives bounded parsed failure details', async () => {
  const invalidKey = await postProviderJson({...base(), fetchImpl: async () => new Response(null, {status: 401})}).catch(error => error);
  let received;
  await assert.rejects(postProviderJson({...base(), fetchImpl: async () => Response.json({code: '40103'}, {status: 403}),
    classifyError(input) { received = input; return invalidKey; }
  }), error => error === invalidKey);
  assert.equal(received.status, 403);
  assert.deepEqual(received.body, {code: '40103'});
  assert.ok(received.headers instanceof Headers);
});

test('network and header construction errors are sanitized and never retried', async () => {
  let calls = 0;
  await assert.rejects(postProviderJson({...base(), fetchImpl: async () => {
    calls += 1;
    throw new Error('https://fixture-key@provider.test/?token=fixture-key');
  }}), error => {
    assert.equal(error.kind, 'provider_unavailable');
    assert.ok(!`${error.stack}${JSON.stringify(error)}`.includes('fixture-key'));
    return true;
  });
  assert.equal(calls, 1);
  await assert.rejects(postProviderJson({...base(), headers: {Authorization: 'fixture-key\ninvalid'}, fetchImpl: async () => {
    calls += 1;
    return Response.json({});
  }}), failure('provider_unavailable'));
  assert.equal(calls, 1);
});

test('caller cancellation propagates the original reason before dispatch and during a stalled body', async () => {
  const before = new AbortController();
  const reason = new Error('cancelled by user');
  before.abort(reason);
  let calls = 0;
  await assert.rejects(postProviderJson({...base(), signal: before.signal, fetchImpl: async () => {
    calls += 1;
    return Response.json({});
  }}), error => error === reason);
  assert.equal(calls, 0);

  let cancelled = false;
  let readStarted;
  const started = new Promise(resolve => { readStarted = resolve; });
  const controller = new AbortController();
  const stream = new ReadableStream({pull() { readStarted(); }, cancel() { cancelled = true; }}, {highWaterMark: 0});
  const request = postProviderJson({...base(), signal: controller.signal, fetchImpl: async () => new Response(stream)});
  await started;
  controller.abort(reason);
  await assert.rejects(request, error => error === reason);
  assert.equal(cancelled, true);
});

test('the total timeout bounds both an unresponsive fetch and an unfinished response stream', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const pendingFetch = postProviderJson({...base(), fetchImpl: () => new Promise(() => {})});
  t.mock.timers.tick(20_000);
  await assert.rejects(pendingFetch, failure('network_timeout'));

  let cancelled = false;
  let readStarted;
  const started = new Promise(resolve => { readStarted = resolve; });
  const stream = new ReadableStream({pull() { readStarted(); }, cancel() { cancelled = true; }}, {highWaterMark: 0});
  const pendingBody = postProviderJson({...base(), fetchImpl: async () => new Response(stream)});
  await started;
  await Promise.resolve();
  t.mock.timers.tick(20_000);
  await assert.rejects(pendingBody, failure('network_timeout'));
  assert.equal(cancelled, true);
});
