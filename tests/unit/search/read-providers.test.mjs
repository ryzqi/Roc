import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {testArtifacts} from '../../../evaluation/tests/test-artifacts.mjs';
const directory = testArtifacts('read-providers');
const outfile = join(directory, 'api.mjs');
await build({stdin: {contents: `
 export * from './src/main/services/search/providers/firecrawl-reader-provider';
 export * from './src/main/services/search/providers/jina-reader-provider';
 export * from './src/main/services/search/errors/read-errors';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', logLevel: 'silent'});
const {FirecrawlReadProvider, JinaReadProvider, ReadTargetError} = await import(outfile);
const request = {url: 'https://example.com/article'};
const signal = new AbortController().signal;
const credential = {id: 'fixture-key', plaintext: 'PRIVATE_READER_KEY'};
const validateTarget = async url => new URL(url);
const json = (body, status = 200) => new Response(JSON.stringify(body), {status});

test('Firecrawl scrape sends only a bounded basic profile to its fixed API origin', async () => {
  const calls = [], validated = [];
  const provider = new FirecrawlReadProvider({validateTarget: async url => {validated.push(url); return new URL(url);},
    fetchImpl: async (url, init) => {calls.push({url, init}); return json({success: true, data: {
      markdown: '# Page', metadata: {sourceURL: 'https://example.com/final', creditsUsed: 1}}});}});
  assert.equal(provider.estimateUsage(request), 1);
  const result = await provider.read({...request, noCache: true, targetSelector: 'main', removeSelector: ['nav']}, credential, signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.firecrawl.dev/v2/scrape');
  const {init} = calls[0];
  assert.equal(init.headers.get('authorization'), 'Bearer PRIVATE_READER_KEY');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(JSON.parse(init.body), {url: request.url, formats: ['markdown'], onlyMainContent: true,
    parsers: [], proxy: 'basic', skipTlsVerification: false, blockAds: true, timeout: 20000, maxAge: 0,
    includeTags: ['main'], excludeTags: ['nav']});
  assert.deepEqual(validated, [request.url, 'https://example.com/final']);
  assert.equal(result.actualUsage, 1);
  assert.equal(result.untrusted, true);
  assert.equal(result.contentHash, createHash('sha256').update(result.content).digest('hex'));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_READER_KEY/);
});

test('removed options are rejected before network or credit use', async () => {
  let calls = 0;
  const firecrawl = new FirecrawlReadProvider({validateTarget, fetchImpl: async () => {calls++; throw new Error('unexpected');}});
  const jina = new JinaReadProvider({validateTarget, fetchImpl: async () => {calls++; throw new Error('unexpected');}});
  for (const option of [{withIframe: false}, {responseMode: 'html'}, {engine: 'browser'}, {unknown: true}]) {
    assert.throws(() => firecrawl.estimateUsage({...request, ...option}), {code: 'unsupported_request'});
    await assert.rejects(firecrawl.read({...request, ...option}, credential, signal), {code: 'unsupported_request'});
  }
  for (const option of [{responseMode: 'readerlm-v2'}, {withGeneratedAlt: true}, {retainLinks: 'gpt-oss'},
    {engine: 'cf-browser-rendering'}, {preset: 'research'}, {maxTokens: 10001}]) {
    assert.throws(() => jina.estimateUsage({...request, ...option}), {code: 'unsupported_request'});
    await assert.rejects(jina.read({...request, ...option}, credential, signal), {code: 'unsupported_request'});
  }
  assert.equal(calls, 0);
});

test('Jina maps portable options and fixes its free token budget', async () => {
  let captured;
  const provider = new JinaReadProvider({validateTarget, fetchImpl: async (url, init) => {
    captured = {url, init}; return json({code: 200, data: {content: 'Hello', usage: {tokens: 3}}});
  }});
  assert.equal(provider.estimateUsage(request), 10000);
  const result = await provider.read({...request, targetSelector: ['main', 'article'], removeSelector: 'nav',
    responseMode: 'text', timeoutSeconds: 10, noCache: true, cacheToleranceSeconds: 60}, credential, signal);
  assert.equal(captured.url, 'https://r.jina.ai/');
  assert.deepEqual(JSON.parse(captured.init.body), request);
  const headers = captured.init.headers;
  assert.equal(headers.get('x-token-budget'), '10000');
  assert.equal(headers.get('x-max-tokens'), '10000');
  assert.equal(headers.get('x-target-selector'), 'main, article');
  assert.equal(headers.get('x-remove-selector'), 'nav');
  assert.equal(headers.get('x-respond-with'), 'text');
  assert.equal(headers.get('x-timeout'), '10');
  assert.equal(headers.get('x-no-cache'), 'true');
  assert.equal(headers.get('x-cache-tolerance'), '60');
  assert.equal(result.actualUsage, 3);
});

test('Jina 40103 diagnostics survive without retrying or exposing upstream secret text', async () => {
  for (const status of [401, 200]) {
    let calls = 0;
    const provider = new JinaReadProvider({validateTarget, fetchImpl: async () => {
      calls++; return json({code: 40103, message: 'PRIVATE_READER_KEY'}, status);
    }});
    await assert.rejects(provider.read(request, null, signal), error => {
      assert.equal(error.kind, 'invalid_key');
      assert.equal(error.upstreamCode, '40103');
      assert.equal(error.httpStatus, 401);
      assert.doesNotMatch(`${error.stack}${JSON.stringify(error)}`, /PRIVATE_READER_KEY/);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('both adapters reject unsafe targets before dispatch and validate remote redirects', async () => {
  for (const Provider of [FirecrawlReadProvider, JinaReadProvider]) {
    let calls = 0;
    const provider = new Provider({validateTarget: async () => {throw new ReadTargetError('unsafe_address', {terminal: true});},
      fetchImpl: async () => {calls++; throw new Error('unexpected');}});
    await assert.rejects(provider.read(request, credential, signal), {code: 'unsafe_address', terminal: true});
    assert.equal(calls, 0);
    const redirect = new Provider({validateTarget: async url => {
      if (url.includes('127.0.0.1')) throw new ReadTargetError('unsafe_address', {terminal: true});
      return new URL(url);
    }, fetchImpl: async () => json(Provider === FirecrawlReadProvider
      ? {success: true, data: {markdown: 'unsafe', metadata: {sourceURL: 'https://127.0.0.1/'}}}
      : {data: {content: 'unsafe', url: 'https://127.0.0.1/'}})});
    await assert.rejects(redirect.read(request, credential, signal), {code: 'unsafe_address'});
  }
});

test('target 404 is separate from provider health and malformed data remains unavailable', async () => {
  const target = new FirecrawlReadProvider({validateTarget, fetchImpl: async () => json({success: true,
    data: {markdown: 'Not found', metadata: {statusCode: 404}}})});
  await assert.rejects(target.read(request, null, signal), {code: 'target_http_error', httpStatus: 404});
  const malformed = new JinaReadProvider({validateTarget, fetchImpl: async () => json({data: {content: 12}})});
  await assert.rejects(malformed.read(request, null, signal), {kind: 'provider_unavailable'});
  const unavailable = new JinaReadProvider({validateTarget, fetchImpl: async () => json({code: 50301})});
  await assert.rejects(unavailable.read(request, null, signal), {kind: 'provider_unavailable', httpStatus: 503});
});

test('cancellation reaches adapter transport with no retry or key in target request', async () => {
  for (const Provider of [FirecrawlReadProvider, JinaReadProvider]) {
    const controller = new AbortController(); let calls = 0;
    const provider = new Provider({validateTarget, fetchImpl: async (_url, init) => {
      calls++; controller.abort(); assert.equal(init.signal.aborted, true); throw controller.signal.reason;
    }});
    await assert.rejects(provider.read(request, credential, controller.signal), {name: 'AbortError'});
    assert.equal(calls, 1);
  }
});
