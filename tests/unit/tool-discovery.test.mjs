import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setImmediate as immediate } from 'node:timers/promises';
import { build } from 'esbuild';

let directory;
let api;
before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-tool-discovery-'));
  symlinkSync(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
  const outfile = join(directory, 'discovery.mjs');
  await build({ stdin: { contents: `
    export * from './src/main/services/deep-agent/tools/catalog';
    export * from './src/main/services/deep-agent/tools/discovery';
    export * from './src/main/services/deep-agent/tools/planning';
  `, resolveDir: process.cwd() }, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent' });
  api = await import(outfile);
});
after(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

// Synthetic contract fixtures, independent of evaluation/holdout tasks and real embedding providers.
function catalog(specs = [{}]) {
  const tools = specs.map((spec, index) => ({
    canonicalIdentity: `fixture:${spec.name ?? `tool_${index}`}`, modelVisibleName: spec.name ?? `tool_${index}`,
    provenance: { kind: 'builtin', source: 'roc' }, executionScopes: spec.scopes ?? ['main', 'subagent'],
    riskLevel: 'low', effectClass: spec.effect ?? 'none', approvalPolicy: { kind: 'none' },
    idempotencyStrategy: 'none', resourceScope: spec.scope ?? 'app'
  }));
  const runtime = specs.map((spec, index) => ({
    name: tools[index].modelVisibleName, description: spec.description ?? 'Lookup a record.',
    schema: spec.schema ?? { type: 'object', properties: { query: { type: 'string', description: 'Search terms.' } }, required: ['query'] },
    metadata: { modelMetadataSource: 'roc', toolCatalog: {
      domain: spec.domain ?? 'evidence', aliases: spec.aliases ?? [], taskTags: spec.tags ?? [],
      prerequisites: (spec.prerequisites ?? []).map(name => `fixture:${name}`),
      consumes: spec.consumes ?? [], produces: spec.produces ?? []
    } }
  }));
  return api.createToolCatalog({ tools }, runtime);
}
function constraints(input, overrides = {}) {
  return { allowedCanonicalIds: input.descriptors.map(tool => tool.id), executionScope: 'main', ...overrides };
}
function request(input, query, overrides = {}) { return { ...constraints(input), query, ...overrides }; }
function facts(input, observations) {
  return api.createTrustedRuntimeFacts(input, observations.map(([name, producedHandles = []]) => ({
    source: 'runtime', toolId: `fixture:${name}`, outcome: 'success', resultId: `result:${name}`, producedHandles
  })));
}
function chain() {
  return catalog([
    { name: 'search', description: 'Search scientific papers.', produces: ['searchId'] },
    { name: 'read', description: 'Read paper context.', prerequisites: ['search'], consumes: ['searchId'], produces: ['contextId'] },
    { name: 'validate', description: 'Validate scientific evidence.', prerequisites: ['read'], consumes: ['contextId'] },
    { name: 'write', description: 'Write evidence draft.', prerequisites: ['read'], consumes: ['contextId'], domain: 'writing', effect: 'workspace_mutation' }
  ]);
}
function assertDeepFrozen(value) {
  if (value && typeof value === 'object') {
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) assertDeepFrozen(child);
  }
}

test('exact canonical/model names outrank aliases and lexical matches without substring collisions', async () => {
  const input = catalog([
    { name: 'a', description: 'Use lookup', aliases: ['lookup'] },
    { name: 'lookup', description: 'Inspect items.' },
    { name: 'lookup_other', description: 'Lookup lookup lookup.' }
  ]);
  const search = api.createToolDiscovery();
  const result = await search.search(input, request(input, 'lookup'));
  assert.equal(result.matches[0].id, 'fixture:lookup');
  assert.equal(result.matches[0].exposureReason, 'exact_name');
  assert.equal(result.matches[1].exposureReason, 'alias');
  assert.equal(result.confidence, 'exact');
  assert.equal((await search.search(input, request(input, 'please use fixture:lookup'))).matches[0].id, 'fixture:lookup');
  assert.equal((await search.search(input, request(input, '请调用lookup读取'))).matches[0].exposureReason, 'exact_name');
  assert.equal((await search.search(input, request(input, 'lookup_other'))).matches.find(match => match.id === 'fixture:lookup')?.scores.exactName ?? 0, 0);
  assert.deepEqual(result.dense, { status: 'unavailable', reason: 'not_configured' });
  assert.ok(result.matches.every(match => match.scores.dense === null));
});

test('Chinese Han tokenization supports unspaced queries and mixed Latin text deterministically', async () => {
  assert.deepEqual(api.tokenizeToolQuery('ＡＢＣ 文献检索'), ['abc', '文', '献', '检', '索', '文献', '献检', '检索']);
  assert.deepEqual(api.tokenizeToolQuery('Wiki文献'), ['wiki', '文', '献', '文献']);
  const input = catalog([
    { name: 'lit', description: '搜索医学文献并返回候选论文', aliases: ['文献检索'] },
    { name: 'write', description: '编写实验报告和章节' }
  ]);
  const search = api.createToolDiscovery();
  const aliased = await search.search(input, request(input, '请进行文献检索'));
  assert.equal(aliased.matches[0].id, 'fixture:lit');
  assert.equal(aliased.matches[0].exposureReason, 'alias');
  const lexical = await search.search(input, request(input, '医学论文'));
  assert.equal(lexical.matches[0].id, 'fixture:lit');
  assert.ok(lexical.matches[0].scores.bm25 > 0);
});

test('explicit tool discovery bypasses unavailable embeddings without adding a deadline', async () => {
  const input = catalog([{name: 'read_calibration'}, {name: 'search_calibration'}]);
  const search = api.createToolDiscovery({dense: {version: 'must-not-run', dimensions: 2,
    async embed() {throw new Error('exact discovery must not embed');}}});
  const result = await search.search(input, request(input, 'Use read_calibration', {preferExact: true}));
  assert.deepEqual(result.matches.map(match => match.id), ['fixture:read_calibration']);
  assert.deepEqual(result.dense, {status: 'not_used', reason: 'exact_name'});
  const denied = await search.search(input, request(input, 'Use read_calibration',
    {preferExact: true, allowedCanonicalIds: ['fixture:search_calibration']}));
  assert.equal(denied.matches.some(match => match.id === 'fixture:read_calibration'), false);
});

test('lexical index follows actual candidates and changed definitions after reuse', async () => {
  const input = catalog([{name: 'first', description: 'Raman spectroscopy'}, {name: 'second', description: 'Marine biology'}]);
  const search = api.createToolDiscovery();
  assert.equal((await search.search(input, request(input, 'Raman spectroscopy'))).matches[0].id, 'fixture:first');
  assert.deepEqual((await search.search(input, request(input, 'Raman spectroscopy',
    {allowedCanonicalIds: ['fixture:second']}))).matches, []);
  const changed = catalog([{name: 'first', description: 'Marine biology'}, {name: 'second', description: 'Raman spectroscopy'}]);
  assert.equal((await search.search(changed, request(changed, 'Raman spectroscopy'))).matches[0].id, 'fixture:second');
  search.clearCache();
  assert.equal((await search.search(input, request(input, 'Raman spectroscopy'))).matches[0].id, 'fixture:first');
});

test('BM25 ranks topical text and breaks exact score ties by canonical identity', async () => {
  const input = catalog([
    { name: 'z', description: 'quantum particle spectroscopy', tags: ['analysis'] },
    { name: 'a', description: 'quantum particle spectroscopy', tags: ['analysis'] },
    { name: 'b', description: 'marine biology taxonomy' }
  ]);
  const search = api.createToolDiscovery();
  const result = await search.search(input, request(input, 'quantum spectroscopy'));
  assert.deepEqual(result.matches.map(match => match.id), ['fixture:a', 'fixture:z']);
  assert.equal(result.matches[0].scores.bm25, result.matches[1].scores.bm25);
  assert.equal(result.confidence, 'high');
  const reverse = { ...input, descriptors: [...input.descriptors].reverse() };
  assert.deepEqual(await search.search(reverse, request(reverse, 'quantum spectroscopy')), result);
});

test('allowlist, effect, domain, execution and resource scope filters apply before retrieval and embedding', async () => {
  const input = catalog([
    { name: 'ok', effect: 'network_read', domain: 'literature', scope: 'network' },
    { name: 'write', effect: 'workspace_mutation', domain: 'literature', scope: 'network' },
    { name: 'other', effect: 'network_read', domain: 'wiki', scope: 'network' },
    { name: 'child', effect: 'network_read', domain: 'literature', scope: 'network', scopes: ['subagent'] },
    { name: 'local', effect: 'network_read', domain: 'literature', scope: 'app' },
    { name: 'denied', effect: 'network_read', domain: 'literature', scope: 'network' }
  ]);
  const batches = [];
  const search = api.createToolDiscovery({ dense: { version: 'fixture-v1', dimensions: 2, async embed(batch) {
    batches.push(batch); return { version: 'fixture-v1', vectors: batch.texts.map(() => [1, 0]) };
  } } });
  const result = await search.search(input, request(input, 'denied lookup', {
    allowedCanonicalIds: input.cards.filter(card => card.name !== 'denied').map(card => card.id),
    effects: ['network_read'], domains: ['literature'], resourceScopes: ['network']
  }));
  assert.deepEqual(result.matches.map(match => match.id), ['fixture:ok']);
  assert.equal(batches.find(batch => batch.purpose === 'document').texts.length, 1);
  assert.ok(batches[0].texts[0].includes('fixture:ok'));
  const empty = await search.search(input, request(input, 'lookup', { allowedCanonicalIds: [] }));
  assert.deepEqual(empty.matches, []);
  assert.deepEqual(empty.dense, { status: 'not_used', reason: 'empty_candidates' });
  assert.equal(batches.length, 2);
});

test('topK and cache budgets are bounded and malformed inputs fail explicitly', async () => {
  const input = catalog(Array.from({ length: 60 }, (_, index) => ({ name: `item${index}`, description: 'shared lookup' })));
  const search = api.createToolDiscovery({ maxTopK: 3, maxCacheEntries: 0 });
  const result = await search.search(input, request(input, 'lookup', { topK: 999 }));
  assert.equal(result.matches.length, 3);
  assert.equal(result.topK, 3);
  for (const topK of [0, -1, 1.2, NaN, Infinity]) {
    await assert.rejects(search.search(input, request(input, 'lookup', { topK })), /top_k_invalid/);
  }
  for (const options of [{ maxTopK: 51 }, { maxCacheEntries: -1 }, { maxCacheEntries: 4097 }]) {
    assert.throws(() => api.createToolDiscovery(options), /options_invalid/);
  }
  await assert.rejects(search.search(input, request(input, 'x'.repeat(4097))), /query_invalid/);
  await assert.rejects(search.search(input, { query: 'lookup', executionScope: 'main' }), /constraints_invalid/);
  assert.deepEqual((await search.search(input, request(input, '  '))).matches, []);
});

test('dense scores come only from supplied numeric provider vectors, with explicit evidence and confidence', async () => {
  const input = catalog([{ name: 'one', description: 'astronomy' }, { name: 'two', description: 'botany' }]);
  const search = api.createToolDiscovery({ dense: { version: 'test-provider/v1', dimensions: 2, async embed({ texts, purpose }) {
    return { version: 'test-provider/v1', vectors: texts.map(text => purpose === 'query' || text.includes('fixture:two') ? [0, 2] : [3, 0]) };
  } } });
  const result = await search.search(input, request(input, 'unrelated-semantic-query'));
  assert.deepEqual(result.matches.map(match => match.id), ['fixture:two']);
  assert.equal(result.matches[0].scores.dense, 1);
  assert.equal(result.matches[0].exposureReason, 'dense');
  // An uncalibrated adapter alone does not assert high-confidence routing.
  assert.equal(result.confidence, 'low');
  assert.deepEqual(result.dense, { status: 'available', version: 'test-provider/v1' });
});

test('invalid dense dimensions, versions, vectors and provider failures explicitly fall back to lexical retrieval', async () => {
  const input = catalog([{ name: 'lookup' }]);
  for (const [version, dimensions] of [['', 2], [' v1 ', 2], ['v1', 0], ['v1', 1.5], ['v1', 65537]]) {
    const search = api.createToolDiscovery({ dense: { version, dimensions, embed() { throw new Error('must not run'); } } });
    assert.equal((await search.search(input, request(input, 'lookup'))).dense.reason, 'invalid_adapter');
  }
  for (const response of [
    { version: 'v2', vectors: [[1, 0]] }, { version: 'v1', vectors: [[1]] },
    { version: 'v1', vectors: [[NaN, 1]] }, { version: 'v1', vectors: [[Infinity, 1]] },
    { version: 'v1', vectors: [[0, 0]] }, { version: 'v1', vectors: [] },
    { version: 'v1', vectors: [Array(2)] }, { version: 'v1', vectors: [['1', 0]] }
  ]) {
    const search = api.createToolDiscovery({ dense: { version: 'v1', dimensions: 2, async embed() { return response; } } });
    const result = await search.search(input, request(input, 'lookup'));
    assert.equal(result.dense.reason, 'invalid_response');
    assert.equal(result.matches[0].id, 'fixture:lookup');
    assert.equal(result.matches[0].scores.dense, null);
  }
  const broken = api.createToolDiscovery({ dense: { version: 'v1', dimensions: 2, async embed() { throw new Error('offline'); } } });
  assert.equal((await broken.search(input, request(input, 'lookup'))).dense.reason, 'provider_error');
});

test('dense validates query batches as well as document batches and handles finite extreme values', async () => {
  const input = catalog();
  const adapter = { version: 'v1', dimensions: 2, async embed({ purpose, texts }) {
    return { version: purpose === 'query' ? 'wrong' : 'v1', vectors: texts.map(() => [1, 0]) };
  } };
  const result = await api.createToolDiscovery({ dense: adapter }).search(input, request(input, 'lookup'));
  assert.equal(result.dense.reason, 'invalid_response');
  adapter.embed = async ({ texts }) => ({ version: 'v1', vectors: texts.map(() => [Number.MAX_VALUE, Number.MAX_VALUE]) });
  const extreme = await api.createToolDiscovery({ dense: adapter }).search(input, request(input, 'lookup'));
  assert.equal(extreme.dense.status, 'available');
  assert.ok(Number.isFinite(extreme.matches[0].scores.dense));
});

test('dense cache keys include catalog and adapter version; bounded LRU and clearCache are observable', async () => {
  const input = catalog([{ name: 'lookup' }]);
  const calls = [];
  const adapter = { version: 'v1', dimensions: 2, async embed(batch) {
    calls.push(batch.purpose); return { version: this.version, vectors: batch.texts.map(() => [1, 0]) };
  } };
  const search = api.createToolDiscovery({ dense: adapter, maxCacheEntries: 2 });
  await search.search(input, request(input, 'lookup'));
  await search.search(input, request(input, 'lookup'));
  assert.equal(calls.length, 2);
  const changed = catalog([{ name: 'lookup', description: 'Changed description' }]);
  await search.search(changed, request(changed, 'lookup'));
  assert.equal(calls.length, 4);
  adapter.version = 'v2';
  await search.search(changed, request(changed, 'lookup'));
  assert.equal(calls.length, 6);
  search.clearCache();
  await search.search(changed, request(changed, 'lookup'));
  assert.equal(calls.length, 8);
  const tiny = api.createToolDiscovery({ dense: adapter, maxCacheEntries: 1 });
  await tiny.search(input, request(input, 'lookup'));
  await tiny.search(input, request(input, 'lookup'));
  assert.equal(calls.length, 12);
});

test('aborts before a request and while an uncooperative dense adapter is pending', async () => {
  const input = catalog();
  const stopped = new AbortController(); stopped.abort();
  let invoked = 0;
  const never = api.createToolDiscovery({ dense: { version: 'v1', dimensions: 2, async embed() { invoked++; return new Promise(() => {}); } } });
  await assert.rejects(never.search(input, request(input, 'lookup', { signal: stopped.signal })), { name: 'AbortError' });
  assert.equal(invoked, 0);
  const pending = new AbortController();
  const result = never.search(input, request(input, 'lookup', { signal: pending.signal }));
  pending.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(invoked, 1);
});

test('dense deadline spans document batches, retains lexical matches and allows later recovery', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const input = catalog(Array.from({length: 40}, (_, i) => ({name: `lookup_${i}`})));
  const batches = [];
  const adapter = {version: 'v1', dimensions: 2, embed(batch) {
    return new Promise(resolve => batches.push({...batch, resolve}));
  }};
  const search = api.createToolDiscovery({dense: adapter});
  const pending = search.search(input, request(input, 'lookup_39'));
  assert.equal(batches.length, 1);
  const succeed = batch => batch.resolve({version: 'v1', vectors: batch.texts.map(() => [1, 0])});
  t.mock.timers.tick(700);
  succeed(batches[0]);
  await immediate();
  assert.equal(batches.length, 2);
  assert.equal(batches[0].texts.length, 32);
  assert.equal(batches[1].texts.length, 8);
  t.mock.timers.tick(300);
  const result = await pending;
  assert.deepEqual(result.dense, {status: 'unavailable', reason: 'timeout'});
  assert.equal(result.matches[0].id, 'fixture:lookup_39');
  assert.equal(result.matches[0].exposureReason, 'exact_name');
  assert.ok(result.matches.every(match => match.scores.dense === null));
  assert.ok(batches.every(batch => batch.signal.aborted));

  // A provider that ignores cancellation must not populate the cache after the deadline.
  succeed(batches[1]);
  await immediate();
  const recovered = [];
  adapter.embed = async batch => {
    recovered.push(batch);
    return {version: 'v1', vectors: batch.texts.map(() => [1, 0])};
  };
  const next = await search.search(input, request(input, 'lookup_39'));
  assert.equal(next.dense.status, 'available');
  assert.deepEqual(recovered.map(batch => [batch.purpose, batch.texts.length]), [['document', 8], ['query', 1]]);
  t.mock.timers.tick(1_000);
  assert.ok(recovered.every(batch => !batch.signal.aborted), 'successful searches clear their deadline');
});

test('a stalled query embedding falls back to BM25 while caller cancellation still rejects', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const input = catalog([{name: 'inspect_sensor', description: 'Read detector calibration.'}]);
  let querySignal;
  const search = api.createToolDiscovery({dense: {version: 'v1', dimensions: 2, async embed(batch) {
    if (batch.purpose === 'document') return {version: 'v1', vectors: batch.texts.map(() => [1, 0])};
    querySignal = batch.signal;
    return new Promise(() => {});
  }}});
  const pending = search.search(input, request(input, 'detector calibration'));
  await immediate();
  t.mock.timers.tick(1_000);
  const result = await pending;
  assert.equal(querySignal.aborted, true);
  assert.deepEqual(result.dense, {status: 'unavailable', reason: 'timeout'});
  assert.equal(result.matches[0].exposureReason, 'bm25');
  assert.equal(result.matches[0].id, 'fixture:inspect_sensor');
  const controller = new AbortController();
  const cancelled = search.search(input, request(input, 'another query', {signal: controller.signal}));
  const rejected = assert.rejects(cancelled, {name: 'AbortError'});
  await immediate();
  controller.abort();
  await rejected;
  assert.equal(querySignal.aborted, true);
});

test('dependency closure is topological and a rank cap never truncates prerequisites', async () => {
  const input = chain();
  const plan = await api.planDynamicTools(input, api.createToolDiscovery(), request(input, 'validate', { topK: 1 }));
  assert.deepEqual(plan.selectedIds, ['fixture:search', 'fixture:read', 'fixture:validate']);
  assert.deepEqual(plan.exposures.map(item => item.exposureReason), ['prerequisite', 'prerequisite', 'exact_name']);
  assert.deepEqual(plan.unavailableDependencies, []);
  assert.equal(plan.needsToolSearch, false);
  assert.equal(plan.exposures.at(-1).scores.exactName, 1);
});

test('missing, disallowed and scope-filtered prerequisites omit the entire failed root closure', () => {
  const input = chain();
  const plan = api.planToolDependencies(input, { ...constraints(input, { allowedCanonicalIds: ['fixture:read', 'fixture:validate'] }), selectedIds: ['fixture:validate'] });
  assert.deepEqual(plan.selectedIds, []);
  assert.deepEqual(plan.unavailableDependencies, [{ toolId: 'fixture:read', dependencyId: 'fixture:search', reason: 'not_allowed' }]);
  const absent = catalog([{ name: 'consumer', prerequisites: ['missing'] }, { name: 'other' }]);
  const partial = api.planToolDependencies(absent, { ...constraints(absent), selectedIds: ['fixture:consumer', 'fixture:other'] });
  assert.deepEqual(partial.selectedIds, ['fixture:other']);
  assert.equal(partial.unavailableDependencies[0].reason, 'unknown_tool');
  const scoped = catalog([{ name: 'a', scopes: ['subagent'] }, { name: 'b', prerequisites: ['a'] }]);
  assert.equal(api.planToolDependencies(scoped, { ...constraints(scoped), selectedIds: ['fixture:b'] }).unavailableDependencies[0].reason, 'filtered');
});

test('cycles are detected even when supplied runtime facts would otherwise skip a dependency', () => {
  const input = catalog([{ name: 'a', prerequisites: ['b'] }, { name: 'b', prerequisites: ['a'] }]);
  const plan = api.planToolDependencies(input, { ...constraints(input), selectedIds: ['fixture:a'], facts: facts(input, [['a'], ['b']]) });
  assert.deepEqual(plan.selectedIds, []);
  assert.equal(plan.unavailableDependencies[0].reason, 'cycle');
  assert.deepEqual(plan.unavailableDependencies[0].path, ['fixture:a', 'fixture:b', 'fixture:a']);
});

test('only opaque runtime facts with observed handles satisfy dependencies, and stale/forged facts fail', () => {
  const input = chain();
  const start = { ...constraints(input), selectedIds: ['fixture:read'] };
  const successWithoutHandle = facts(input, [['search']]);
  assert.deepEqual(api.planToolDependencies(input, { ...start, facts: successWithoutHandle }).selectedIds, ['fixture:search', 'fixture:read']);
  const actual = facts(input, [['search', ['searchId']]]);
  const satisfied = api.planToolDependencies(input, { ...start, facts: actual });
  assert.deepEqual(satisfied.selectedIds, ['fixture:read']);
  assert.deepEqual(satisfied.satisfiedDependencies, [{ toolId: 'fixture:read', dependencyId: 'fixture:search' }]);
  for (const forged of [{ catalogVersion: input.catalogVersion }, { ...actual }, JSON.parse(JSON.stringify(actual))]) {
    assert.throws(() => api.planToolDependencies(input, { ...start, facts: forged }), /facts_untrusted_or_stale/);
  }
  const changed = catalog([{ name: 'search' }]);
  assert.throws(() => api.planToolDependencies(changed, { ...constraints(changed), selectedIds: [], facts: actual }), /facts_untrusted_or_stale/);
  assert.throws(() => facts(input, [['search', ['fabricatedHandle']]]), /observation_invalid/);
});

test('required handle bindings find producers, report ambiguity/missing and never assume all optional consumes are required', () => {
  const input = catalog([
    { name: 'producer', produces: ['handle'] },
    { name: 'consumer', consumes: ['handle', 'optionalDoi'] }
  ]);
  const start = { ...constraints(input), selectedIds: ['fixture:consumer'] };
  assert.deepEqual(api.planToolDependencies(input, start).selectedIds, ['fixture:consumer']);
  const bound = api.planToolDependencies(input, { ...start, requiredHandles: { 'fixture:consumer': ['handle'] } });
  assert.deepEqual(bound.selectedIds, ['fixture:producer', 'fixture:consumer']);
  assert.deepEqual(api.planToolDependencies(input, { ...start, requiredHandles: { 'fixture:consumer': ['handle'] },
    facts: facts(input, [['producer', ['handle']]]) }).selectedIds, ['fixture:consumer']);
  const missing = api.planToolDependencies(input, { ...start, requiredHandles: { 'fixture:consumer': ['optionalDoi'] } });
  assert.equal(missing.unavailableDependencies[0].reason, 'missing_handle');
  assert.throws(() => api.planToolDependencies(input, { ...start, requiredHandles: { 'fixture:consumer': ['invented'] } }), /required_handles_invalid/);
  const ambiguous = catalog([{ name: 'a', produces: ['h'] }, { name: 'b', produces: ['h'] }, { name: 'c', consumes: ['h'] }]);
  assert.equal(api.planToolDependencies(ambiguous, { ...constraints(ambiguous), selectedIds: ['fixture:c'],
    requiredHandles: { 'fixture:c': ['h'] } }).unavailableDependencies[0].reason, 'ambiguous_handle_provider');
});

test('forward related neighbors follow trusted search/read results; writing requires explicit task intent', () => {
  const input = chain();
  assert.deepEqual(api.getRelatedToolIds(input, constraints(input)), []);
  assert.deepEqual(api.getRelatedToolIds(input, { ...constraints(input), facts: facts(input, [['search', ['searchId']]]) }), ['fixture:read']);
  const read = facts(input, [['search', ['searchId']], ['read', ['contextId']]]);
  assert.deepEqual(api.getRelatedToolIds(input, { ...constraints(input), facts: read }), ['fixture:validate']);
  assert.deepEqual(api.getRelatedToolIds(input, { ...constraints(input), facts: read, explicitTaskToolIds: ['fixture:write'] }),
    ['fixture:validate', 'fixture:write']);
  assert.deepEqual(api.getRelatedToolIds(input, { ...constraints(input, { allowedCanonicalIds: ['fixture:write'] }), facts: read,
    explicitTaskToolIds: ['fixture:write'] }), []);
});

test('dynamic planning keeps low-confidence discovery explicit and combines related facts without executing anything', async () => {
  const input = chain();
  const search = api.createToolDiscovery();
  const low = await api.planDynamicTools(input, search, request(input, 'zzzzzz'));
  assert.deepEqual(low.selectedIds, []);
  assert.equal(low.needsToolSearch, true);
  assert.equal(low.confidence, 'none');
  const next = await api.planDynamicTools(input, search, request(input, 'zzzzzz', { facts: facts(input, [['search', ['searchId']]]) }));
  assert.deepEqual(next.selectedIds, ['fixture:read']);
  assert.equal(next.exposures[0].exposureReason, 'related_result');
  const write = await api.planDynamicTools(input, search, request(input, 'zzzzzz', { explicitTaskToolIds: ['fixture:write'] }));
  assert.deepEqual(write.selectedIds, ['fixture:search', 'fixture:read', 'fixture:write']);
  assert.equal(write.exposures.at(-1).exposureReason, 'explicit_task');
});

test('tool_search exposes exact filtered domains and truthful parameter cards without full schemas or grants', async () => {
  const input = catalog([
    { name: 'lookup', domain: 'literature', schema: { type: 'object', properties: {
      query: { type: 'string', description: 'Query text.' }, source: { type: 'string', enum: ['a', 'b'] },
      detail: { $ref: '#/$defs/detail' }
    }, required: ['query'] } },
    { name: 'private', domain: 'wiki' }
  ]);
  const allowed = constraints(input, { allowedCanonicalIds: ['fixture:lookup'] });
  const definition = api.createToolSearchDefinition(input, allowed);
  assert.equal(definition.name, 'tool_search');
  assert.deepEqual(definition.schema.properties.domain.enum, ['literature']);
  assert.equal(Object.hasOwn(definition, 'invoke'), false);
  const result = await api.searchToolCards(input, api.createToolDiscovery(), allowed, { query: 'lookup', domain: 'literature' });
  assert.equal(result.cards.length, 1);
  assert.equal(Object.hasOwn(result.cards[0], 'inputSchema'), false);
  assert.equal(result.cards[0].outputContractStatus, 'unknown');
  assert.deepEqual(result.cards[0].parameterSummary.parameters.find(parameter => parameter.name === 'query'),
    { name: 'query', required: true, type: 'string', description: 'Query text.' });
  assert.equal(result.cards[0].parameterSummary.parameters.find(parameter => parameter.name === 'detail').type, 'unknown');
  assert.equal(result.cards[0].parameterSummary.complete, false);
  for (const domain of ['Literature', 'literature ', 'wiki']) {
    await assert.rejects(api.searchToolCards(input, api.createToolDiscovery(), allowed, { query: 'lookup', domain }), /domain_unknown/);
  }
  await assert.rejects(api.searchToolCards(input, api.createToolDiscovery(), allowed, { query: 'lookup', allowedCanonicalIds: ['fixture:private'] }), /input_invalid/);
  const composed = catalog([{ schema: { anyOf: [{ type: 'object' }, { type: 'null' }] } }]);
  assert.equal(api.summarizeToolParameters(composed.descriptors[0]).complete, false);
});

test('discovery/planning/card outputs are frozen and all caller-owned inputs remain unchanged', async () => {
  const input = chain();
  const start = request(input, 'validate', { topK: 1 });
  const beforeInput = JSON.stringify(input);
  const beforeRequest = structuredClone(start);
  const search = api.createToolDiscovery();
  const result = await search.search(input, start);
  const plan = await api.planDynamicTools(input, search, start);
  const cards = await api.searchToolCards(input, search, constraints(input), { query: 'validate' });
  assertDeepFrozen(result); assertDeepFrozen(plan); assertDeepFrozen(cards);
  assert.equal(JSON.stringify(input), beforeInput);
  assert.deepEqual(start, beforeRequest);
  assert.equal(Object.isFrozen(start), false);
  start.allowedCanonicalIds.push('fixture:forged');
  assert.ok(!plan.selectedIds.includes('fixture:forged'));
});
