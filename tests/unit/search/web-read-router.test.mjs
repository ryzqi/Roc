import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {testArtifacts} from '../../../evaluation/tests/test-artifacts.mjs';
const outfile = join(testArtifacts('web-read-router'), 'api.mjs');
await build({stdin: {contents: `
 export * from './src/main/services/search/routing/read-router';
 export * from './src/main/services/search/results/read-cache';
 export * from './src/main/services/search/config/search-config-defaults';
 export * from './src/main/services/search/errors/read-errors';
 export * from './src/main/services/search/errors/provider-errors';
 export * from './src/main/services/errors';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', logLevel: 'silent'});
const api = await import(outfile);
const request = {url: 'https://example.com/source'};
function value(provider = 'direct', content = 'Page') {
 return {content, source: request.url, provider, fetchedAt: new Date().toISOString(), untrusted: true, warnings: [],
  contentType: 'text/markdown', contentHash: createHash('sha256').update(content).digest('hex')};
}
function fixture(behavior, validator) {
 const config = api.createDefaultSearchConfig(); config.providers.jina.enabled = true;
 const calls = [], validated = []; let now = 1000;
 const router = new api.ReadRouter({config: {get: async () => config}, registeredProviderIds: ['direct', 'firecrawl', 'jina'], now: () => now,
  validateTarget: async url => {validated.push(url); return validator ? validator(url) : new URL(url);},
  executor: {executeRead: async (id, input, context) => {calls.push({id, input, context});
   return {...(behavior ? await behavior(id, input, context) : value(id)), credentialId: 'SECRET_REF'};}}});
 return {router, calls, validated, config, advance: ms => {now += ms;}};
}

test('obsolete read aliases and provider-specific fields are terminal before DNS, quota or fallback', async () => {
 const f = fixture();
 for (const patch of [{responseMode: 'content'}, {responseMode: 'frontmatter'}, {responseMode: 'readerlm-v2'},
  {withIframe: true}, {engine: 'browser'}, {markdown: {headingStyle: 'atx'}}, {maxTokens: 1000}, {preset: 'reader'}]) {
  const result = await f.router.read({...request, ...patch});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'web_read_invalid_request');
 }
 assert.deepEqual(f.calls, []);
 assert.deepEqual(f.validated, []);
});

test('Direct goes first; cache avoids dispatch but revalidates target and config revision', async () => {
 const f = fixture(); f.config.providers.direct.priority = 1000;
 const first = await f.router.read(request); assert.equal(first.ok, true); assert.equal(first.provider, 'direct');
 assert.equal('credentialId' in first, false);
 assert.deepEqual(await f.router.read(request), first); assert.equal(f.calls.length, 1);
 assert.equal(f.validated.length, 3);
 f.config.revision++; await f.router.read(request); assert.equal(f.calls.length, 2);
 await f.router.read({...request, noCache: true}); await f.router.read({...request, noCache: true}); assert.equal(f.calls.length, 4);
 f.advance(86400001); await f.router.read(request); assert.equal(f.calls.length, 5);
});

test('target failure and unsupported selectors fall back without losing requested parameters', async () => {
 const f = fixture((id, input) => {
  if (id === 'direct') throw new api.ReadTargetError('unsupported_request');
  if (id === 'firecrawl') throw new api.ReadTargetError('target_http_error', {httpStatus: 403});
  assert.deepEqual(input.targetSelector, ['main', 'article']); return value(id);
 });
 const result = await f.router.read({...request, targetSelector: ['main', 'article']});
 assert.equal(result.ok, true); assert.equal(result.provider, 'jina'); assert.equal(result.warnings.length, 1);
 assert.deepEqual(f.calls.map(item => item.id), ['direct', 'firecrawl', 'jina']);
});

test('unsafe target is terminal even with Direct disabled or on a cached result', async () => {
 let reject = false;
 const f = fixture(undefined, url => {
  if (reject) throw new api.ReadTargetError('unsafe_address', {terminal: true}); return new URL(url);
 });
 await f.router.read(request); reject = true;
 assert.equal((await f.router.read(request)).error.code, 'web_read_unsafe_target');
 assert.equal(f.calls.length, 1);
 f.config.providers.direct.enabled = false;
 assert.equal((await f.router.read({...request, noCache: true})).error.code, 'web_read_unsafe_target');
 assert.equal(f.calls.length, 1);
 const redirect = fixture(() => {throw new api.ReadTargetError('unsafe_address', {terminal: true});});
 assert.equal((await redirect.router.read(request)).error.code, 'web_read_unsafe_target');
 assert.equal(redirect.calls.length, 1);
});

test('Jina 40103 and all unavailable providers return safe failure cached for 30 seconds', async () => {
 const f = fixture(id => {throw new api.SearchProviderError('invalid_key', {httpStatus: 401, upstreamCode: id === 'jina' ? '40103' : null});});
 const result = await f.router.read(request);
 assert.equal(result.ok, false); assert.equal(result.error.retryable, false);
 assert.equal(result.error.providers.at(-1).upstreamCode, '40103');
 await f.router.read(request); assert.equal(f.calls.length, 3);
 f.advance(30001); await f.router.read(request); assert.equal(f.calls.length, 6);
});

test('accounting failures stop all fallback while malformed provider content can fall back', async () => {
 const f = fixture(() => {throw new api.RocDomainError({code: 'search_usage_invalid', message: 'broken accounting', category: 'validation'});});
 assert.equal((await f.router.read(request)).error.code, 'web_read_configuration_unavailable');
 assert.equal(f.calls.length, 1);
 const malformed = fixture(id => id === 'direct' ? {...value(id), contentHash: 'invalid'} : value(id));
 assert.equal((await malformed.router.read(request)).provider, 'firecrawl');
});

test('cancelled reads never fall back or return a recoverable failure', async () => {
 const controller = new AbortController();
 const f = fixture((_id, _input, context) => {assert.equal(context.signal, controller.signal); controller.abort(); throw controller.signal.reason;});
 await assert.rejects(f.router.read(request, {signal: controller.signal}), {name: 'AbortError'});
 assert.equal(f.calls.length, 1);
});

test('read cache clones, separates selectors and bounds its memory', () => {
 let now = 0; const cache = new api.ReadCache(() => now, 2000);
 const hash = api.readRequestHash(request), response = {ok: true, ...value()};
 assert.notEqual(hash, api.readRequestHash({...request, targetSelector: 'article'}));
 cache.set(hash, 1, response);
 cache.get(hash, 1, request).content = 'mutated'; assert.equal(cache.get(hash, 1, request).content, 'Page');
 assert.equal(cache.get(hash, 2, request), null); assert.equal(cache.get(hash, 1, {...request, cacheToleranceSeconds: 0}), null);
 now = 2000; assert.equal(cache.get(hash, 1, {...request, cacheToleranceSeconds: 1}), null);
 for (let i = 0; i < 100; i++) cache.set(String(i), 1, response);
 assert.equal(cache.get('0', 1, request), null); assert.equal(cache.get('99', 1, request).ok, true);
});
