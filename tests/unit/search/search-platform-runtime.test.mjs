import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

async function fixture(t) {
  await mkdir('.runtime', {recursive: true});
  const root = await mkdtemp(join(process.cwd(), '.runtime/search-runtime-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const entry = join(root, 'fixture.mjs');
  await build({stdin: {contents: `
    export {CapabilityRegistry} from './src/main/kernel/capability-registry';
    export {createRuntimeToolsPlugin} from './src/main/plugins/runtime-tools';
    export {SearchPlatform} from './src/main/services/search';
    export {SecretService} from './src/main/services/secret-service';
  `, resolveDir: process.cwd()}, outfile: entry, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', loader: {'.c': 'text'}, logLevel: 'silent'});
  const modules = await import(pathToFileURL(entry).href);
  const paths = {configDir: join(root, 'config'), secretsDir: join(root, 'secrets')};
  await mkdir(paths.secretsDir);
  const secrets = new modules.SecretService(paths, {
    isEncryptionAvailable: async () => true, encryptString: async text => Buffer.from(text),
    decryptString: async bytes => ({plaintext: bytes.toString(), shouldReEncrypt: false})
  });
  return {...modules, paths, root, secrets};
}

test('runtime registry uses one SearchPlatform for fallback, cache, usage and hash-only telemetry', async t => {
  const {CapabilityRegistry, createRuntimeToolsPlugin, SearchPlatform, root, paths, secrets} = await fixture(t);
  const requests = []; const events = [];
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  const platform = new SearchPlatform(paths, secrets, {onEvent: event => events.push(event), fetchImpl: async (url, init) => {
    requests.push({url: String(url), init});
    if (String(url).includes('tavily')) return new Response('{}', {status: 503});
    return new Response(JSON.stringify({success: true, data: {web: [{title: 'Reference',
      url: 'https://example.com/reference?utm_source=fixture', description: 'Useful content'}]}}),
    {headers: {'content-type': 'application/json'}});
  }});
  t.mock.method(platform.executor, 'wait', async ms => {time += ms;});
  await platform.initialize();
  const capabilities = new CapabilityRegistry();
  const plugin = createRuntimeToolsPlugin({rootDir: root, searchPlatform: platform});
  for (const descriptor of plugin.manifest.capabilities) capabilities.declare(plugin.manifest.id, descriptor);
  await plugin.initialize({capabilities});
  const request = {query: 'private fixture query', runId: 'run-fixture', signal: new AbortController().signal};
  const response = await capabilities.invoke('web.search', request);
  assert.equal(response.ok, true);
  assert.equal(response.results[0].provider, 'firecrawl');
  assert.equal(response.results[0].untrusted, true);
  assert.deepEqual(requests.map(item => item.url), [...Array(4).fill('https://api.tavily.com/search'), 'https://api.firecrawl.dev/v2/search']);
  assert.equal((await capabilities.invoke('web.search', request)).cacheHit, true);
  assert.equal(requests.length, 5);
  const usage = await platform.usage();
  assert.equal(usage.providers.find(item => item.providerId === 'tavily').estimatedUsed, 4);
  assert.equal(usage.providers.find(item => item.providerId === 'firecrawl').estimatedUsed, 2);
  assert(events.some(event => event.type === 'search.provider.fallback'));
  assert(events.some(event => event.type === 'search.cache.hit'));
  assert.equal(events.filter(event => event.type === 'search.provider.failed' && event.providerId === 'tavily').length, 4);
  assert.equal(JSON.stringify(events).includes(request.query), false);
  const metrics = platform.metrics();
  assert.equal(metrics.requestCount, 2);
  assert.equal(metrics.cacheHitCount, 1);
  assert.equal(metrics.providers.find(item => item.providerId === 'firecrawl').successCount, 1);
  await platform.shutdown();
});

test('runtime registry returns provider unavailability without rejecting the tool invocation', async t => {
  const {CapabilityRegistry, createRuntimeToolsPlugin, SearchPlatform, root, paths, secrets} = await fixture(t);
  const platform = new SearchPlatform(paths, secrets, {providers: new Map()});
  await platform.initialize();
  try {
  const capabilities = new CapabilityRegistry();
  const plugin = createRuntimeToolsPlugin({rootDir: root, searchPlatform: platform});
  for (const descriptor of plugin.manifest.capabilities) capabilities.declare(plugin.manifest.id, descriptor);
  await plugin.initialize({capabilities});
  const response = await capabilities.invoke('web.search', {query: 'example'});
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'search_providers_unavailable');
  assert.equal(response.error.retryable, false);
  } finally { await platform.shutdown(); }
});

test('web.read runtime uses shared platform fallback and returns nonfatal unavailable results', async t => {
  const {CapabilityRegistry, createRuntimeToolsPlugin, SearchPlatform, root, paths, secrets} = await fixture(t);
  const requests = [];
  const platform = new SearchPlatform(paths, secrets, {validateTarget: async url => new URL(url),
    readProviders: new Map([['direct', {id: 'direct', supportsAnonymous: true, estimateUsage: () => 1,
      read: async () => {throw new Error('target unavailable');}}], ['firecrawl', {id: 'firecrawl', supportsAnonymous: true,
      estimateUsage: () => 1, read: async (request, _credential, signal) => {
        requests.push({request, signal});
        return {content: 'Page', source: request.url, provider: 'firecrawl', untrusted: true, warnings: [],
          contentHash: '0'.repeat(64), contentType: 'text/markdown', fetchedAt: new Date().toISOString()};
      }}]])});
  await platform.initialize();
  const capabilities = new CapabilityRegistry();
  const plugin = createRuntimeToolsPlugin({rootDir: root, searchPlatform: platform});
  for (const descriptor of plugin.manifest.capabilities) capabilities.declare(plugin.manifest.id, descriptor);
  await plugin.initialize({capabilities});
  const controller = new AbortController();
  const result = await capabilities.invoke('web.read', {url: 'https://example.com/', runId: 'run-read', signal: controller.signal});
  assert.equal(result.ok, false, 'invalid hash is rejected without rejecting the tool call');
  assert.equal(result.error.code, 'web_read_providers_unavailable');
  assert.equal(requests.length, 1); assert.equal(requests[0].signal, controller.signal);
  assert.equal(platform.quota.records().every(item => item.runId === 'run-read'), true);
  assert.equal(platform.quota.records().filter(item => item.providerId === 'firecrawl')[0].estimatedUsage, 1);
  await platform.shutdown();
});
