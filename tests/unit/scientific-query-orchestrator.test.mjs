import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi, scientificSearchFixture} from './fixtures/scientific-search-fixture.mjs';
let api, query;
before(async () => {
  [api, query] = await Promise.all([loadScientificSearchApi(), importTypeScriptModule(
    'src/main/plugins/research/scientific-query-orchestrator.ts', {platform: 'node', tempDir: '.runtime/tmp'})]);
});
after(() => api?.dispose());

test('unified retrieval keeps exact reconstructable rounds and stable raw source identities', async () => {
  const f = await scientificSearchFixture(api, {embedded: false});
  try {
    const service = new query.ScientificQueryOrchestrator(f.router, f.embeddings);
    const assertCurrent = f.router.assertCurrent.bind(f.router);
    let separateVerifications = 0;
    f.router.assertCurrent = async (...args) => {separateVerifications++; return await assertCurrent(...args);};
    const result = await service.search(f.request('Compare Table 3 and Equation (7)'));
    assert.equal(separateVerifications, 0, 'sourceRefs already revalidates each round');
    assert.ok(result.rounds.length >= 1 && result.rounds.length <= 3);
    assert.ok(result.sourceRefs.length);
    assert.ok(result.hits.some(hit => hit.object.kind === 'equation'));
    assert.ok(result.rounds.reduce((count, round) => count + round.candidates.length, 0) <= result.rounds[0].plan.maxCandidates);
    for (const round of result.rounds) {
      await f.router.assertCurrent(round);
      await f.router.readContext({search: round, candidateIds: [], budget: {maxTokens: 8000}});
    }
    assert.ok(result.sourceRefs.every(ref => ref.sourceHash === f.ir.identity.sourceHash));
    await f.publish();
    await assert.rejects(f.router.readContext({search: result.rounds[0], candidateIds: [], budget: {maxTokens: 8000}}), /changed/);
  } finally {await f.close();}
});

test('explicit and unresolved paper scopes never leak into broad legacy fallback', async () => {
  const f = await scientificSearchFixture(api, {embedded: false});
  let calls = 0;
  const service = new query.ScientificQueryOrchestrator(f.router, {search: async () => {calls++; throw new Error('scope leaked');}});
  try {
    const selected = await service.search({...f.request('Table 3'), documentIds: [f.document.id]});
    assert.ok(selected.hits.length);
    const missing = await service.search(f.request('DOI:10.9999/absent'));
    assert.equal(missing.hits.length, 0); assert.equal(calls, 0);
    const aborted = new AbortController(); aborted.abort(new Error('cancelled'));
    await assert.rejects(service.search(f.request('Table 3'), aborted.signal), /cancelled/);
  } finally {await f.close();}
});

test('deadline yields completed receipts, never accepts changed sources during fallback', async () => {
  const f = await scientificSearchFixture(api, {embedded: false});
  try {
    const legacy = {search: async (_request, signal) => new Promise((_, reject) => {
      const fail = () => reject(signal.reason);
      if (signal.aborted) fail(); else signal.addEventListener('abort', fail, {once: true});
    })};
    const result = await new query.ScientificQueryOrchestrator(f.router, legacy, 250).search(f.request('Original method'));
    assert.equal(result.stopReason, 'time_budget'); assert.ok(result.rounds.length);
    const changing = {search: async () => {await f.publish(); return f.embeddings.search({projectId:f.project.id, query:'method',limit:20,embeddingConfigId:null});}};
    await assert.rejects(new query.ScientificQueryOrchestrator(f.router, changing).search(f.request('Original method')), /changed/);
  } finally {await f.close();}
});

test('rule-only knowledge queries skip model planning while retaining retrieval and reranking', async () => {
  const f = await scientificSearchFixture(api, {embedded: false});
  let modelCalls = 0;
  const rerankQueries = [];
  const generator = async () => {
    modelCalls++;
    return {output: {intents: [], documentIds: [], datasets: [], metrics: [], sectionRoles: []},
      providerId: 'fixture-provider', modelId: 'fixture-model'};
  };
  const reranker = {rank: async (query, documents) => {
    rerankQueries.push(query);
    assert.ok(documents.length > 0);
    return {scores: documents.map((_, index) => 1 / (index + 1)),
      receipt: {status: 'succeeded', model: 'fixture-reranker', configHash: null, elapsedMs: 1}};
  }};
  const router = new api.ScientificRetrievalRouter(f.repository, f.embeddings,
    {library: f.root, index: null}, f.scholarly, generator, reranker);
  const request = {...f.request('Original method and results'), planning: 'rules', rerank: 'semantic'};
  try {
    const plan = await router.plan(request);
    assert.equal(plan.observation.calls, 0);
    assert.ok(plan.subQuestions.length > 0, 'complex questions retain deterministic retrieval planning');
    const direct = await router.search(request);
    assert.ok(direct.hits.length > 0);
    assert.equal(direct.plan.observation.calls, 0);
    assert.equal(direct.ranking.reranker.status, 'succeeded');
    const result = await new query.ScientificQueryOrchestrator(router, f.embeddings).search(request);
    assert.equal(modelCalls, 0);
    assert.ok(result.hits.length > 0);
    assert.ok(result.sourceRefs.length > 0);
    assert.ok(result.rounds.every(round => round.plan.observation.calls === 0));
    assert.ok(result.rounds.every(round => round.ranking.reranker.status === 'succeeded'));
    assert.ok(rerankQueries.includes(request.query));
    await router.assertCurrent(direct);
    for (const round of result.rounds) await router.assertCurrent(round);

    const {planning, ...automatic} = request;
    for (const input of [automatic, {...automatic, planning: 'auto'}]) {
      const automaticPlan = await router.plan(input);
      assert.equal(automaticPlan.observation.calls, 1);
      assert.equal(automaticPlan.observation.supplement, 'succeeded');
    }
    assert.equal(modelCalls, 2, 'other callers retain optional model planning');
  } finally {await f.close();}
});

test('unified retrieval reuses the original query vector only for the same version and the same request', async () => {
  const f = await scientificSearchFixture(api);
  try {
    const service = new query.ScientificQueryOrchestrator(f.router, f.embeddings);
    const term = 'Original method';
    const received = [];
    f.provider(async texts => {received.push(...texts); return texts.map(() => [1, 0, 0]);});
    const first = await service.search({...f.request(term), planning: 'rules'});
    assert.ok(first.legacy, 'fixture must execute the generic branch');
    assert.ok(first.rounds.some(round => round.hits.some(hit => hit.signals.some(signal => signal.method === 'dense'))));
    assert.equal(received.filter(text => text === term).length, 1);
    const next = await service.search({...f.request(term), planning:'rules'});
    assert.equal(received.filter(text => text === term).length, 2, 'memo cannot cross unified query boundaries');
    assert.deepEqual(next.hits.map(hit => hit.id), first.hits.map(hit => hit.id));
    assert.equal(next.legacy.ranking.embedding.queryVectorHash, first.legacy.ranking.embedding.queryVectorHash);
  } finally {await f.close();}
});

test('query vector memo rejects a differently versioned model and does not freeze a transient degradation', async () => {
  const f = await scientificSearchFixture(api);
  try {
    const text = 'Original method', signals = new AbortController(), memo = new Map();
    let providerCalls = 0;
    f.provider(async texts => {
      if (++providerCalls === 1) throw new TypeError('fetch failed (fixture)');
      return texts.map(() => [1, 0, 0]);
    });
    const identity = f.embeddings.selectedIdentity(null);
    const first = await f.embeddings.queryVector(text, identity, signals.signal, memo);
    assert.equal(first.blob, null);
    assert.equal(memo.size, 0);
    const next = await f.embeddings.queryVector(text, identity, signals.signal, memo);
    assert.ok(next.blob);
    assert.equal(providerCalls, 2);
    f.repository.knowledge.saveEmbeddingConfig({id:identity.configId,name:'fixture',enabled:true,
      baseUrl:'https://fixture.invalid',model:'fixture-v2',dimensions:3},'fixture-secret');
    const changed = f.embeddings.selectedIdentity(null);
    assert.notEqual(changed.revision, identity.revision);
    await assert.rejects(f.embeddings.queryVector(text, identity, signals.signal, memo), /config_changed/);
    assert.ok((await f.embeddings.queryVector(text, changed, signals.signal, memo)).blob);
    assert.equal(providerCalls, 3);
  } finally {await f.close();}
});
