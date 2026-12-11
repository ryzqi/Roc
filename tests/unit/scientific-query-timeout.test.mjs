import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi, scientificSearchFixture} from './fixtures/scientific-search-fixture.mjs';

let api, ScientificQueryOrchestrator, ResearchRerankerService;
before(async () => {
  const modules = await Promise.all([loadScientificSearchApi(), ...[
    'scientific-query-orchestrator', 'reranker-service'
  ].map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`,
    {platform: 'node', tempDir: '.runtime/tmp'}))]);
  [api, {ScientificQueryOrchestrator}, {ResearchRerankerService}] = modules;
});
after(() => api?.dispose());

const budgetMs = 250;
const testOptions = {timeout: 5000};
const request = f => ({...f.request('Original method'), rerank: 'none'});
const queryService = f => new ScientificQueryOrchestrator(f.router, f.embeddings, budgetMs);
const vectors = texts => texts.map(() => [1, 0, 0]);
const providerTimeout = async () => {throw new Error('embedding_provider_timeout');};

async function fixture(t, options) {
  const f = await scientificSearchFixture(api, options);
  t.after(() => f.close());
  return f;
}

// Providers only wait on injected signals; no network or wall-clock sleeps are involved.
function waitForAbort(signal) {
  return new Promise((_, reject) => {
    const fail = () => reject(signal.reason);
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, {once: true});
  });
}

async function reranker(fetchImpl) {
  const values = new Map(), keys = new Map();
  const service = new ResearchRerankerService({
    config: {get: key => values.get(key) ?? null, set: (key, value) => values.set(key, value)},
    secrets: {get: async key => keys.get(key) ?? null, set: async (key, value) => keys.set(key, value),
      clear: key => keys.delete(key)},
    logger: {warn() {}}
  }, fetchImpl);
  await service.saveConfig(rerankerConfig());
  return service;
}
const rerankerConfig = () => ({endpoint: 'https://fixture.invalid/rerank', model: 'fixture',
  apiKey: 'fixture-key', enabled: true, timeoutMs: 60_000});

async function assertReconstructable(f, result, stopReason) {
  assert.equal(result.stopReason, stopReason);
  assert.equal(result.degradation.includes('time_budget'), stopReason === 'time_budget');
  assert.ok(result.hits.some(hit => hit.content.includes('Original method')));
  assert.ok(result.rounds.length > 0);
  assert.match(result.searchSnapshotId, /^[a-f0-9]{64}$/u);
  assert.match(result.retrievalReceiptId, /^scientific-query:[a-f0-9]{64}$/u);
  const refs = [];
  for (const round of result.rounds) {
    await f.router.assertCurrent(round);
    await f.router.readContext({search: round, candidateIds: round.hits.map(hit => hit.id),
      budget: {maxTokens: 8000}});
    refs.push(...await f.router.sourceRefs(round));
    assert.deepEqual(round.snapshot.generations.map(g => g.generationId), [f.generation.id]);
  }
  assert.ok(result.sourceRefs.length > 0);
  for (const hit of result.hits) {
    assert.equal(hit.generationId, f.generation.id);
    assert.equal(hit.documentId, f.document.id);
    assert.deepEqual(hit, result.rounds.flatMap(round => round.hits).find(candidate => candidate.id === hit.id));
    if (hit.sourceLocator) assert.ok(result.sourceRefs.some(ref => ref.objectId === hit.objectId));
  }
  for (const ref of result.sourceRefs) {
    assert.deepEqual(ref, refs.find(candidate => candidate.generationId === ref.generationId &&
      candidate.objectId === ref.objectId && JSON.stringify(candidate.locator) === JSON.stringify(ref.locator)));
    for (const [key, value] of Object.entries(f.ir.identity)) assert.equal(ref[key], value);
    assert.equal(ref.paperIrHash, f.data.paperIR.sha256);
  }
}

test('provider timeout before the overall deadline preserves lexical hits and valid receipts', testOptions, async t => {
  const f = await fixture(t);
  f.provider(providerTimeout);
  const result = await queryService(f).search(request(f));
  await assertReconstructable(f, result, 'complete');
  const text = result.rounds[0].channels.find(channel => channel.channel === 'text');
  assert.equal(text.status, 'degraded');
  assert.deepEqual(text.degradation, ['timeout']);
  assert.ok(result.degradation.includes('timeout'));
  assert.ok(result.hits.some(hit => hit.signals.some(signal => ['fts', 'lexical'].includes(signal.method))));
  assert.ok(result.hits.every(hit => hit.signals.every(signal => signal.method !== 'dense')));
  assert.ok(f.calls() > 0);
});

test('first-round dense overall deadline returns the actual lexical hits with time_budget', testOptions, async t => {
  const f = await fixture(t);
  f.provider(providerTimeout);
  const expected = await f.router.search(request(f));
  f.provider(async (_texts, signal) => waitForAbort(signal));
  const result = await queryService(f).search(request(f));
  await assertReconstructable(f, result, 'time_budget');
  assert.equal(result.rounds.length, 1);
  assert.deepEqual(result.hits, expected.hits);
  assert.deepEqual(result.rounds[0].candidates, expected.candidates);
  assert.equal(result.rounds[0].channels.find(channel => channel.channel === 'text').status, 'degraded');
});

test('first-round reranker overall deadline retains the original RRF candidates and order', testOptions, async t => {
  let calls = 0;
  const service = await reranker(async (_url, init) => {calls++; return waitForAbort(init.signal);});
  const f = await fixture(t, {embedded: false, reranker: service});
  const expected = await f.router.search(request(f));
  const result = await queryService(f).search({...request(f), rerank: 'semantic'});
  await assertReconstructable(f, result, 'time_budget');
  assert.equal(calls, 1);
  assert.equal(result.rounds.length, 1);
  assert.equal(result.rounds[0].ranking.method, 'rrf');
  assert.deepEqual(result.rounds[0].candidates, expected.candidates);
  assert.deepEqual(result.hits, expected.hits);
});

test('actual legacy embedding deadline retains the completed scientific round', testOptions, async t => {
  // No compatible dense scientific generation: the first real vector request now belongs to legacy.
  const f = await legacyOnlyFixture(t);
  const expected = await f.router.search(request(f));
  let calls = 0;
  f.provider(async (_texts, signal) => {calls++; return waitForAbort(signal);});
  const result = await queryService(f).search(request(f));
  await assertReconstructable(f, result, 'time_budget');
  assert.equal(calls, 1, 'only the generic branch needs a vector here');
  assert.equal(result.rounds.length, 1);
  assert.deepEqual(result.rounds[0].candidates, expected.candidates);
  assert.deepEqual(result.hits, expected.hits);
});

for (const stage of ['dense', 'reranker']) {
  test(`caller cancellation during ${stage} rejects instead of returning degraded hits`, testOptions, async t => {
    const controller = new AbortController(), reason = new Error(`fixture-cancel-${stage}`);
    let calls = 0;
    const cancel = signal => {calls++; controller.abort(reason); return waitForAbort(signal);};
    const service = stage === 'reranker' ? await reranker(async (_url, init) => cancel(init.signal)) : null;
    const f = await fixture(t, {embedded: stage === 'dense', reranker: service});
    if (stage === 'dense') f.provider(async (_texts, signal) => cancel(signal));
    await assert.rejects(queryService(f).search({...request(f), rerank: stage === 'reranker' ? 'semantic' : 'none'},
      controller.signal), error => {assert.equal(error, reason); return true;});
    assert.equal(calls, 1);
  });
}

for (const [stage, change] of [['dense', 'source'], ['reranker', 'source'], ['legacy', 'source'],
  ['dense', 'embedding'], ['legacy', 'embedding'], ['reranker', 'reranker']]) {
  test(`${change} change during ${stage} provider wait is not hidden by the deadline`, testOptions, async t => {
    let f, service, waits = 0, calls = 0;
    const changed = async signal => {
      waits++;
      if (change === 'source') await writeFile(f.source, Buffer.concat([f.bytes, Buffer.from('\n% source changed')]));
      if (change === 'embedding') {
        const identity = f.embeddings.selectedIdentity(null);
        f.repository.knowledge.saveEmbeddingConfig({id: identity.configId, name: 'fixture', enabled: true,
          baseUrl: 'https://fixture.invalid', model: 'changed-model', dimensions: identity.dimensions}, 'fixture-secret');
      }
      if (change === 'reranker') await service.saveConfig({...rerankerConfig(), model: 'changed-model'});
      return waitForAbort(signal);
    };
    service = stage === 'reranker' ? await reranker(async (_url, init) => changed(init.signal)) : null;
    f = stage === 'legacy' ? await legacyOnlyFixture(t) :
      await fixture(t, {embedded: stage !== 'reranker', reranker: service});
    if (stage !== 'reranker') f.provider(async (_texts, signal) => {calls++; return await changed(signal);});
    const reason = change === 'source' ? /source_changed|source_size|source_hash/u :
      new RegExp(`research_${change}_config_changed`, 'u');
    await assert.rejects(queryService(f).search({...request(f), rerank: stage === 'reranker' ? 'semantic' : 'none'}),
      error => {assert.match(`${error.code ?? ''} ${error.message}`, reason); return true;});
    assert.equal(waits, 1);
    if (stage === 'legacy') assert.equal(calls, 1);
  });
}

test('deadline with no useful hits yields a retryable query-budget domain error', testOptions, async t => {
  const f = await fixture(t), input = {...request(f), query: 'zzzxqvnotfound'};
  f.provider(providerTimeout);
  assert.deepEqual((await f.router.search(input)).hits, []);
  f.provider(async (_texts, signal) => waitForAbort(signal));
  await assert.rejects(queryService(f).search(input), error => {
    assert.equal(error.name, 'RocDomainError');
    assert.equal(error.code, 'research_scientific_query_time_budget');
    assert.equal(error.retryable, true);
    assert.notEqual(error.category, 'internal');
    assert.ok(error.message.length > 0);
    return true;
  });
});

test('the default overall deadline allows 120 seconds and remains active after 20 seconds', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let settled = false;
  const service = new ScientificQueryOrchestrator({plan: (_request, signal) => waitForAbort(signal)}, {});
  const pending = service.search({query: 'fixture', projectId: 'fixture', documentIds: [],
    embeddingConfigId: null, limit: 20, candidateLimit: 100});
  const result = assert.rejects(pending, error => {
    assert.equal(error.code, 'research_scientific_query_time_budget');
    assert.equal(error.retryable, true);
    return true;
  }).then(() => {settled = true;});
  t.mock.timers.tick(20_000);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(99_999);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await result;
});

async function legacyOnlyFixture(t, service = null) {
  const f = await fixture(t, {embedded: false, reranker: service});
  f.repository.knowledge.saveEmbeddingConfig({id: 'fixture-embedding', name: 'fixture', enabled: true,
    baseUrl: 'https://fixture.invalid', model: 'fixture-model', dimensions: 3}, 'fixture-secret');
  f.repository.knowledge.upsertKnowledgeDocument({id: 'legacy-note', projectId: f.project.id,
    sourceType: 'note', sourceId: 'legacy-note', title: 'Legacy recovery', content: 'Uncommonlegacy recovery evidence',
    chunks: [{content: 'Uncommonlegacy recovery evidence', locator: 'note:1'}], embeddingConfigId: null});
  return f;
}

test('a legacy-only embedding deadline falls back to real keyword hits and a current receipt', testOptions, async t => {
  const f = await legacyOnlyFixture(t), input = {...request(f), query: 'Uncommonlegacy'};
  f.provider(async (_texts, signal) => waitForAbort(signal));
  const result = await queryService(f).search(input);
  assert.equal(result.stopReason, 'time_budget');
  assert.ok(result.degradation.includes('time_budget'));
  assert.equal(result.hits.length, 0);
  assert.equal(result.legacy.hits.length, 1);
  assert.equal(result.legacy.hits[0].documentId, 'legacy-note');
  assert.equal(result.legacy.ranking.degradation, 'timeout');
  assert.equal(result.legacy.vectorCount, 0);
  assert.equal(f.calls(), 1);
  f.repository.knowledge.assertSearchCurrent(result.legacy);
});

test('a legacy-only reranker deadline retains actual keyword candidates', testOptions, async t => {
  let calls = 0;
  const service = await reranker(async (_url, init) => {calls++; return waitForAbort(init.signal);});
  const f = await legacyOnlyFixture(t);
  const embeddings = new api.ResearchEmbeddingService(f.repository.knowledge,
    {embed: async ({texts}) => vectors(texts)}, {secrets: {get: async () => 'fixture-key'}, logger: {warn() {}}}, service);
  t.after(() => embeddings.shutdown());
  const result = await new ScientificQueryOrchestrator(f.router, embeddings, budgetMs)
    .search({...request(f), query: 'Uncommonlegacy', rerank: 'semantic'});
  assert.equal(result.stopReason, 'time_budget');
  assert.equal(result.hits.length, 0);
  assert.equal(result.legacy.hits[0].documentId, 'legacy-note');
  assert.equal(result.legacy.ranking.reranker.status, 'timeout');
  assert.equal(calls, 1);
  f.repository.knowledge.assertSearchCurrent(result.legacy);
});

for (const change of ['reranker', 'indexed-source']) {
  test(`a ${change} change during legacy reranking remains an error at the overall deadline`, testOptions, async t => {
    let service, f;
    service = await reranker(async (_url, init) => {
      if (change === 'reranker') await service.saveConfig({...rerankerConfig(), model: 'changed-model'});
      else f.db.prepare('UPDATE research_knowledge_documents SET title=? WHERE id=?').run('changed', 'legacy-note');
      return waitForAbort(init.signal);
    });
    f = await legacyOnlyFixture(t);
    const embeddings = new api.ResearchEmbeddingService(f.repository.knowledge,
      {embed: async ({texts}) => vectors(texts)}, {secrets: {get: async () => 'fixture-key'}, logger: {warn() {}}}, service);
    t.after(() => embeddings.shutdown());
    await assert.rejects(new ScientificQueryOrchestrator(f.router, embeddings, budgetMs)
      .search({...request(f), query: 'Uncommonlegacy', rerank: 'semantic'}),
    change === 'reranker' ? /research_reranker_config_changed/u : /research_knowledge_.*changed/u);
  });
}
