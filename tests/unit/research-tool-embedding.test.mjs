import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdir, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {frozenV1SourcePlugin} from '../../evaluation/lib/tool-exposure/frozen-v1-source.mjs';
import Database from 'better-sqlite3';
import {loadResearchPluginApi, createResearchPluginFixture} from '../fixtures/research-plugin-fixture.mjs';

let api, bundle;
before(async () => {
  const directory = join(process.cwd(), '.runtime', 'tmp');
  await mkdir(directory, {recursive: true});
  bundle = join(directory, `research-tool-embedding-${randomUUID()}.mjs`);
  await build({stdin: {contents: `
    export * from './src/main/services/deep-agent/tools/discovery/research-embedding';
    export {createDenseRetriever} from './src/main/services/deep-agent/tools/discovery/dense';
    export {CapabilityRegistry} from './src/main/kernel/capability-registry';
    export {ResearchEmbeddingService} from './src/main/plugins/research/embedding-service';
    export {ResearchKnowledgeRepository} from './src/main/plugins/research/knowledge-repository';
    export {applyResearchDatabaseSchema} from './src/main/infrastructure/database-schemas';
    export {createResearchPluginManifest} from './src/main/plugins/research/research-plugin-contract';
    export {pluginCapabilityMappings} from './src/shared/ipc-generated';
  `, resolveDir: process.cwd(), loader: 'ts'}, outfile: bundle, bundle: true, packages: 'external',
    platform: 'node', format: 'esm', logLevel: 'silent', plugins: [frozenV1SourcePlugin(), {
      name: 'fixture-native-dialog',
      setup(builder) {
        builder.onResolve({filter: /^electron$/}, () => ({path: 'electron', namespace: 'fixture-native-dialog'}));
        builder.onLoad({filter: /.*/, namespace: 'fixture-native-dialog'}, () => ({
          contents: `export const dialog = {showSaveDialog() {throw new Error('fixture_native_dialog_not_available');}};
            export const app = {getAppPath() {return process.cwd();}};`, loader: 'js'
        }));
      }
    }]});
  api = await import(pathToFileURL(bundle).href);
});
after(async () => {if (bundle) await unlink(bundle);});

const configuration = {id: 'private-config-id', name: 'Private selected embedding',
  baseUrl: 'https://private-endpoint.invalid/v1', model: 'private-model', dimensions: 3, enabled: true};
const secret = 'fixture-embedding-api-key';
const identityName = 'research.tools.embedding.identity';
const embedName = 'research.tools.embedding.embed';

function registryFor(service) {
  const registry = new api.CapabilityRegistry();
  for (const descriptor of Object.values(api.researchToolEmbeddingCapabilities)) registry.declare('@roc/plugin-research', descriptor);
  api.registerResearchToolEmbeddingCapabilities({pluginId: '@roc/plugin-research', capabilities: registry}, service);
  return registry;
}
function fixture({enabled = true, configured = true, embed} = {}) {
  const db = new Database(':memory:');
  api.applyResearchDatabaseSchema(db);
  const knowledge = new api.ResearchKnowledgeRepository(db, () => assert.fail('Unexpected project lookup'),
    () => '2026-12-08T00:00:00.000Z');
  if (configured) knowledge.saveEmbeddingConfig({...configuration, enabled}, 'private-secret-reference');
  const requests = [];
  let secretsRead = 0;
  const service = new api.ResearchEmbeddingService(knowledge, {async embed(input) {
    requests.push(input);
    return embed ? embed(input) : input.texts.map(() => [1, 2, 3]);
  }}, {secrets: {async get() {secretsRead++; return secret;}}, logger: {warn() {}}});
  return {db, knowledge, service, requests, registry: registryFor(service), secretsRead: () => secretsRead,
    async close() {await service.shutdown(); db.close();}};
}
async function adapterFor(registry, signal) {
  const result = await api.createResearchToolEmbeddingAdapter(registry, signal);
  assert.equal(result.status, 'available');
  return result.adapter;
}
function assertNoSecrets(value) {
  for (const privateValue of [configuration.id, configuration.baseUrl, configuration.model, secret, 'private-secret-reference']) {
    assert.equal(JSON.stringify(value).includes(privateValue), false, privateValue);
  }
}

test('frozen V1 embedding capabilities have strict inputs and are absent from current production and renderer IPC', () => {
  const manifest = api.createResearchPluginManifest();
  for (const descriptor of Object.values(api.researchToolEmbeddingCapabilities)) {
    assert.equal(manifest.capabilities.filter(value => value.name === descriptor.name).length, 0);
    assert.equal(manifest.capabilities.find(value => value.name === descriptor.name), undefined);
    assert.equal(api.pluginCapabilityMappings.some(value => value.capabilityName === descriptor.name), false);
    assert.equal(descriptor.inputSchema.safeParse(undefined).success, false);
  }
  assert.equal(api.researchToolEmbeddingCapabilities.identity.inputSchema.safeParse({providerId: 'other'}).success, false);
  const valid = {expectedVersion: `roc-tool-discovery-embedding-v1:${'a'.repeat(64)}`, texts: ['query'], purpose: 'query'};
  const schema = api.researchToolEmbeddingCapabilities.embed.inputSchema;
  assert.deepEqual(schema.parse(valid), valid);
  for (const invalid of [{...valid, expectedVersion: 'old'}, {...valid, purpose: 'other'}, {...valid, apiKey: secret},
    {...valid, providerId: 'other'}, {...valid, texts: []}, {...valid, texts: ['']},
    {...valid, texts: Array(33).fill('query')}]) assert.equal(schema.safeParse(invalid).success, false);
});

test('no configured/enabled provider is explicit unavailable and never selected, saved or called', async () => {
  for (const options of [{configured: false}, {enabled: false}]) {
    const f = fixture(options);
    try {
      const before = f.knowledge.listEmbeddingConfigRows();
      const expected = {status: 'unavailable', reason: 'not_configured'};
      assert.deepEqual(await f.registry.invoke(identityName, {}), expected);
      assert.deepEqual(await api.createResearchToolEmbeddingAdapter(f.registry), expected);
      assert.deepEqual(await f.registry.invoke(embedName, {expectedVersion: `roc-tool-discovery-embedding-v1:${'a'.repeat(64)}`,
        texts: ['text'], purpose: 'document'}), expected);
      assert.deepEqual(f.knowledge.listEmbeddingConfigRows(), before);
      assert.equal(f.requests.length, 0);
      assert.equal(f.secretsRead(), 0);
    } finally {await f.close();}
  }
});

test('actual service vectors and cache are reused; query/document namespaces and credential boundary are preserved', async () => {
  const f = fixture();
  try {
    const identity = await f.registry.invoke(identityName, {});
    assert.deepEqual(Object.keys(identity).sort(), ['dimensions', 'status', 'version']);
    assert.equal(f.secretsRead(), 0);
    const adapter = await adapterFor(f.registry);
    assert.ok(Object.isFrozen(adapter));
    assert.equal(adapter.version, identity.version);
    assert.equal(adapter.dimensions, 3);
    const first = await adapter.embed({texts: ['same source', 'same source'], purpose: 'document'});
    assert.equal(first.version, identity.version);
    assert.deepEqual(first.vectors[0], first.vectors[1]);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].apiKey, secret);
    assert.equal(f.requests[0].config.model, configuration.model);
    assert.ok(Math.abs(Math.hypot(...first.vectors[0]) - 1) < 1e-6);
    assert.deepEqual(await adapter.embed({texts: ['same source', 'same source'], purpose: 'document'}), first);
    assert.equal(f.requests.length, 1);
    await adapter.embed({texts: ['same source'], purpose: 'query'});
    assert.equal(f.requests.length, 2);
    const cache = f.db.prepare('SELECT input_version FROM research_embedding_cache').all().map(row => JSON.parse(row.input_version));
    assert.deepEqual(new Set(cache.map(row => row.inputVersion)), new Set([
      'roc-tool-discovery-embedding-v1:document', 'roc-tool-discovery-embedding-v1:query'
    ]));
    assert.ok(cache.every(row => row.configId === configuration.id && row.revision === 1));
    assert.equal(f.db.prepare('SELECT count(*) FROM research_knowledge_documents').pluck().get(), 0);
    assertNoSecrets(identity); assertNoSecrets(first);
  } finally {await f.close();}
});

test('configuration changes before invocation refuse the old adapter without a provider call', async () => {
  const f = fixture();
  try {
    const old = await adapterFor(f.registry);
    f.knowledge.saveEmbeddingConfig({...configuration, model: 'replacement-model'}, 'private-secret-reference');
    const response = await f.registry.invoke(embedName, {expectedVersion: old.version, texts: ['text'], purpose: 'query'});
    assert.deepEqual(response, {status: 'unavailable', reason: 'configuration_changed'});
    await assert.rejects(old.embed({texts: ['text'], purpose: 'query'}), {message: 'research_tool_embedding_configuration_changed'});
    assert.equal(f.requests.length, 0);
    const current = await adapterFor(f.registry);
    assert.notEqual(current.version, old.version);
    await current.embed({texts: ['text'], purpose: 'query'});
    assert.equal(f.requests.length, 1);
  } finally {await f.close();}
});

test('configuration changes during a real provider request cannot return or cache stale vectors', async () => {
  let f;
  f = fixture({embed: async input => {
    f.knowledge.saveEmbeddingConfig({...configuration, model: 'replacement-model'}, 'private-secret-reference');
    return input.texts.map(() => [1, 2, 3]);
  }});
  try {
    const adapter = await adapterFor(f.registry);
    await assert.rejects(adapter.embed({texts: ['text'], purpose: 'document'}),
      {message: 'research_tool_embedding_configuration_changed'});
    assert.equal(f.db.prepare('SELECT count(*) FROM research_embedding_cache').pluck().get(), 0);
    assert.equal(f.requests.length, 1);
  } finally {await f.close();}
});

test('all cache identity fields change the opaque version; selected configuration changes and wrong receipts are fenced', async () => {
  const base = {configId: 'fixture', revision: 1, model: 'model', dimensions: 3};
  let selected = base, changeAfter = false, wrongReceipt = false;
  const registry = registryFor({selectedIdentity: () => selected, async embedTexts(texts) {
    if (changeAfter) selected = {...base, configId: 'other'};
    return {configId: wrongReceipt ? 'wrong' : base.configId, revision: base.revision, vectors: texts.map(() => [1, 2, 3])};
  }});
  const original = await registry.invoke(identityName, {});
  for (const change of [{configId: 'other'}, {revision: 2}, {model: 'other'}, {dimensions: 4}]) {
    selected = {...base, ...change};
    assert.notEqual((await registry.invoke(identityName, {})).version, original.version);
  }
  selected = base;
  const adapter = await adapterFor(registry);
  for (const mode of ['selection', 'receipt']) {
    selected = base; changeAfter = mode === 'selection'; wrongReceipt = mode === 'receipt';
    await assert.rejects(adapter.embed({texts: ['text'], purpose: 'query'}),
      {message: 'research_tool_embedding_configuration_changed'});
  }
});

test('AbortSignal reaches the actual provider and pre-aborted calls perform no work', async () => {
  let started;
  const ready = new Promise(resolve => {started = resolve;});
  const f = fixture({embed: async input => {
    started(input.signal);
    await new Promise((_resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(input.signal.reason), {once: true});
    });
  }});
  try {
    const adapter = await adapterFor(f.registry);
    const cancelled = AbortSignal.abort(new Error(secret));
    await assert.rejects(api.createResearchToolEmbeddingAdapter(f.registry, cancelled), {name: 'AbortError'});
    await assert.rejects(adapter.embed({texts: ['text'], purpose: 'query', signal: cancelled}), {name: 'AbortError'});
    assert.equal(f.requests.length, 0);
    const controller = new AbortController();
    const operation = adapter.embed({texts: ['text'], purpose: 'query', signal: controller.signal});
    const rejected = assert.rejects(operation, error => {
      assert.equal(error.name, 'AbortError'); assertNoSecrets(error.message); return true;
    });
    const providerSignal = await ready;
    controller.abort(new Error(secret));
    await rejected;
    assert.equal(providerSignal.aborted, true);
    assert.equal(f.requests.length, 1);
  } finally {await f.close();}
});

test('provider and registry failures are sanitized and return unavailable without invented vectors', async () => {
  const f = fixture({embed: async () => {throw new Error(`${configuration.baseUrl} ${secret}`);}});
  try {
    const identity = await f.registry.invoke(identityName, {});
    const input = {expectedVersion: identity.version, texts: ['text'], purpose: 'query'};
    const failure = await f.registry.invoke(embedName, input);
    assert.deepEqual(failure, {status: 'unavailable', reason: 'provider_error'});
    assertNoSecrets(failure);
    const adapter = await adapterFor(f.registry);
    await assert.rejects(adapter.embed({texts: input.texts, purpose: 'query'}), error => {
      assert.equal(error.message, 'research_tool_embedding_provider_error');
      assert.equal(error.cause, undefined); return true;
    });
    assert.equal(f.db.prepare('SELECT count(*) FROM research_embedding_cache').pluck().get(), 0);
  } finally {await f.close();}
  assert.deepEqual(await api.createResearchToolEmbeddingAdapter(new api.CapabilityRegistry()),
    {status: 'unavailable', reason: 'not_configured'});
  for (const response of [{status: 'available', version: 'invalid', dimensions: 3}, {secret}, undefined]) {
    assert.deepEqual(await api.createResearchToolEmbeddingAdapter({invoke: async () => response}),
      {status: 'unavailable', reason: 'invalid_response'});
  }
  assert.deepEqual(await api.createResearchToolEmbeddingAdapter({invoke: async () => {throw new Error(secret);}}),
    {status: 'unavailable', reason: 'provider_error'});
});

test('invalid counts, dimensions, nonfinite/zero vectors and version drift cannot reach the dense cache', async () => {
  const f = fixture();
  try {
    const identity = await f.registry.invoke(identityName, {});
    const valid = {...identity, vectors: [[1, 2, 3]]};
    for (const result of [{...valid, vectors: []}, {...valid, vectors: [[1, 2]]}, {...valid, vectors: [[0, 0, 0]]},
      {...valid, vectors: [[NaN, 1, 2]]}, {...valid, vectors: [[Infinity, 1, 2]]}, {...valid, dimensions: 4},
      {...valid, version: `roc-tool-discovery-embedding-v1:${'0'.repeat(64)}`}, {...valid, credential: secret}]) {
      const adapter = await adapterFor({invoke: async name => name === identityName ? identity : result});
      await assert.rejects(adapter.embed({texts: ['text'], purpose: 'query'}), {message: 'research_tool_embedding_invalid_response'});
    }
    const rawAdapter = await adapterFor({invoke: async name => {
      if (name === identityName) return identity;
      throw new Error(secret);
    }});
    await assert.rejects(rawAdapter.embed({texts: ['text'], purpose: 'query'}), {message: 'research_tool_embedding_provider_error'});
  } finally {await f.close();}
});

test('dense retrieval uses service-produced vectors and reports missing provider truthfully', async () => {
  const f = fixture({embed: async input => input.texts.map(text => text.includes('alpha') ? [1, 0, 0] : [0, 1, 0])});
  const tool = name => ({id: name, name, modelVisibleName: name, aliases: [], domain: 'fixture',
    taskTags: [], description: name, descriptorVersion: 'v1'});
  try {
    const adapter = await adapterFor(f.registry);
    const retriever = api.createDenseRetriever(adapter, 10);
    const result = await retriever.score('catalog-v1', [tool('alpha'), tool('beta')], 'alpha');
    assert.deepEqual(result.status, {status: 'available', version: adapter.version});
    assert.equal(result.scores.get('alpha'), 1);
    assert.equal(result.scores.get('beta'), 0);
    const calls = f.requests.length;
    await retriever.score('catalog-v1', [tool('alpha'), tool('beta')], 'alpha');
    assert.equal(f.requests.length, calls);
    const unavailable = await api.createDenseRetriever(undefined, 10).score('catalog-v1', [tool('alpha')], 'alpha');
    assert.deepEqual(unavailable.status, {status: 'unavailable', reason: 'not_configured'});
    assert.equal(unavailable.scores.size, 0);
  } finally {await f.close();}
});

test('production plugin never registers retired tool embedding handlers, even with configured scientific embeddings or after shutdown', async () => {
  const pluginApi = await loadResearchPluginApi();
  const f = await createResearchPluginFixture(pluginApi);
  try {
    await f.initialize();
    await assert.rejects(f.registry.invoke(identityName, {}), /capability_not_found/u);
    f.repository.knowledge.saveEmbeddingConfig(configuration, 'private-secret-reference');
    await assert.rejects(f.registry.invoke(identityName, {}), /capability_not_found/u);
    const request = {expectedVersion: `roc-tool-discovery-embedding-v1:${'a'.repeat(64)}`, texts: ['text'], purpose: 'query'};
    await assert.rejects(f.registry.invoke(embedName, request), /capability_not_found/u);
    assert.equal(f.requests.length, 0);
    await f.plugin.shutdown();
    await assert.rejects(f.registry.invoke(embedName, request), /capability_not_found/u);
    assert.equal(f.requests.length, 0);
  } finally {await f.close(); await pluginApi.dispose();}
});

test('overlapping versioned embedding requests share the provider without coupling caller cancellation', async () => {
  let entered, release;
  const started = new Promise(resolve => {entered = resolve;});
  const gate = new Promise(resolve => {release = resolve;});
  const f = fixture({embed: async ({texts, signal}) => {entered(); await gate; signal.throwIfAborted(); return texts.map(() => [1, 2, 3]);}});
  const cancelled = new AbortController();
  try {
    const first = f.service.embedTexts(['same'], 'audit-v1', cancelled.signal);
    const others = Array.from({length: 5}, () => f.service.embedTexts(['same'], 'audit-v1'));
    await started;
    cancelled.abort();
    await assert.rejects(first, {code: 'research_embedding_cancelled'});
    assert.ok(f.requests.every(request => !request.signal.aborted));
    release();
    const result = await Promise.all(others);
    assert.equal(f.requests.length, 1);
    assert.ok(result.every(x => JSON.stringify(x) === JSON.stringify(result[0])));
    assert.deepEqual(await f.service.embedTexts(['same'], 'audit-v1'), result[0]);
    assert.equal(f.requests.length, 1);
  } finally {release(); await f.close();}
});

test('last embedding subscriber aborts its request and a new caller can retry', async () => {
  let entered, observedAbort, attempts = 0;
  const started = new Promise(resolve => {entered = resolve;});
  const aborted = new Promise(resolve => {observedAbort = resolve;});
  const f = fixture({embed: async ({signal}) => {
    if (++attempts !== 1) return [[1, 2, 3]];
    entered();
    return await new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      observedAbort(); reject(signal.reason);
    }, {once:true}));
  }});
  try {
    const controller = new AbortController();
    const first = f.service.embedTexts(['abortable'], 'audit-v1', controller.signal);
    await started;
    controller.abort();
    await assert.rejects(first, {code: 'research_embedding_cancelled'});
    await aborted;
    assert.equal((await f.service.embedTexts(['abortable'], 'audit-v1')).vectors.length, 1);
    assert.equal(attempts, 2);
  } finally {await f.close();}
});

test('embedding versions and source-sensitive publication guards do not share a flight', async () => {
  const f = fixture();
  try {
    let ownGuardCalls = 0;
    await Promise.all([
      f.service.embedTexts(['same'], 'version-1'),
      f.service.embedTexts(['same'], 'version-2'),
      f.service.embedTexts(['same'], 'version-1', undefined, () => {ownGuardCalls++; return false;})
    ]);
    assert.equal(f.requests.length, 3);
    assert.equal(ownGuardCalls, 1);
  } finally {await f.close();}
});

test('a failed shared embedding does not publish vectors and the next caller retries', async () => {
  let count = 0;
  const f = fixture({embed: async ({texts}) => {
    if (++count === 1) throw new Error('provider fixture temporarily unavailable');
    return texts.map(() => [1, 2, 3]);
  }});
  try {
    const results = await Promise.allSettled([
      f.service.embedTexts(['uncached'], 'audit-failure-v1'),
      f.service.embedTexts(['uncached'], 'audit-failure-v1')
    ]);
    assert.ok(results.every(x => x.status === 'rejected' && /temporarily unavailable/.test(x.reason.message)));
    assert.equal(count, 1);
    assert.equal((await f.service.embedTexts(['uncached'], 'audit-failure-v1')).vectors.length, 1);
    assert.equal(count, 2);
  } finally {await f.close();}
});
