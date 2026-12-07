import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const [{ZoteroAdapter}, {GrobidAdapter, parseGrobidTei}, {ResearchRerankerService}] = await Promise.all([
  'zotero-adapter', 'grobid-adapter', 'reranker-service'
].map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node'})));
const next = () => new Promise(resolve => setImmediate(resolve));
const pdf = Buffer.from('%PDF-1.7\nOriginal fixture bytes');
const xml = '<TEI><text><body/></text></TEI>';
const zoteroHeaders = {'Zotero-API-Version': '3', 'Zotero-Server-ID': 'fixture-instance',
  'Zotero-Schema-Version': '40', 'Total-Results': '0'};
function clock(t) {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
}
async function reranker(fetcher) {
  const values = new Map(), secrets = new Map();
  const context = {config: {get: key => values.get(key) ?? null, set: (key, value) => values.set(key, value)},
    secrets: {get: async key => secrets.get(key) ?? null, set: async (key, value) => secrets.set(key, value), clear: key => secrets.delete(key)},
    logger: {warn() {}}};
  const service = new ResearchRerankerService(context, fetcher);
  await service.saveConfig({endpoint: 'http://127.0.0.1:8080/rerank', model: 'fixture', enabled: true, timeoutMs: 100, apiKey: 'fixture-key'});
  return {service, values};
}
async function adapter(kind, fetcher) {
  if (kind === 'zotero') {
    const service = new ZoteroAdapter(fetcher);
    return {service, run: signal => service.groups({serverId: 'fixture-instance', offset: 0, limit: 10}, signal),
      success: () => Response.json([], {headers: zoteroHeaders}), good: result => assert.deepEqual(result.records, [])};
  }
  if (kind === 'grobid') {
    const service = new GrobidAdapter('http://localhost', fetcher);
    return {service, run: signal => service.parse(pdf, signal), success: () => new Response(xml), good: result => assert.equal(result, xml)};
  }
  const {service, values} = await reranker(fetcher);
  return {service, values, run: signal => service.rank('query', ['document'], signal),
    success: () => Response.json({results: [{index: 0, relevance_score: 0.8}]}),
    good: result => {assert.deepEqual(result.scores, [0.8]); assert.equal(result.receipt.status, 'succeeded');}};
}

for (const kind of ['zotero', 'grobid', 'reranker']) {
  test(`${kind} retries transport failures using four attempts and replays the same read-only request`, async t => {
    clock(t);
    const requests = [];
    const f = await adapter(kind, async (url, init) => {
      requests.push({url: String(url), ...init});
      const count = requests.length;
      if (count === 1) return new Response(null, {status: 408});
      if (count === 2) throw new TypeError('fetch failed');
      if (count === 3) return new Response(null, {status: 425});
      return f.success();
    });
    const pending = f.run(new AbortController().signal).catch(error => error);
    await next();
    for (const [delay, count] of [[1500, 2], [3000, 3], [6000, 4]]) {
      t.mock.timers.tick(delay - 1);
      await next();
      assert.equal(requests.length, count - 1);
      t.mock.timers.tick(1);
      await next();
      assert.equal(requests.length, count);
    }
    f.good(await pending);
    assert.equal(new Set(requests.map(r => r.signal)).size, 4);
    assert.equal(new Set(requests.map(r => r.url)).size, 1);
    if (kind === 'zotero') assert.ok(requests.every(r => r.method === 'GET' && r.redirect === 'manual'));
    if (kind === 'reranker') assert.equal(new Set(requests.map(r => r.body)).size, 1);
    if (kind === 'grobid') {
      assert.equal(new Set(requests.map(r => r.body)).size, 4);
      for (const request of requests) {
        assert.equal(request.method, 'POST');
        assert.equal(await request.body.get('input').text(), pdf.toString());
        for (const field of ['consolidateHeader', 'consolidateCitations', 'consolidateFunders']) assert.equal(request.body.get(field), '0');
        assert.equal(request.body.getAll('teiCoordinates').length, 7);
      }
    }
  });

  test(`${kind} stops after four HTTP failures and cancels backoff immediately`, async t => {
    clock(t);
    let calls = 0;
    const f = await adapter(kind, async () => {calls++; return new Response(null, {status: 503});});
    const exhausted = f.run(new AbortController().signal).catch(error => error);
    await next();
    for (const delay of [1500, 3000, 6000]) {t.mock.timers.tick(delay); await next();}
    const result = await exhausted;
    assert.equal(calls, 4);
    if (kind === 'reranker') assert.equal(result.receipt.status, 'failed');
    else assert.match(result.message, kind === 'zotero' ? /zotero_http_503/u : /research_grobid_http_failed/u);
    const parent = new AbortController(), reason = new Error('cancel-adapter-backoff');
    const cancelled = f.run(parent.signal).catch(error => error);
    await next();
    parent.abort(reason);
    const error = await cancelled;
    if (kind === 'zotero') {assert.equal(error.message, 'zotero_cancelled'); assert.equal(error.cause, reason);}
    else assert.equal(error, reason);
    t.mock.timers.tick(60_000);
    await next();
    assert.equal(calls, 5);
  });

  test(`${kind} does not replay authentication or malformed response failures`, async t => {
    clock(t);
    const responses = [() => new Response(null, {status: 401}), () => new Response(null, {status: 403}),
      () => new Response('{invalid', {headers: zoteroHeaders})];
    if (kind === 'reranker') responses.push(() => Response.json({results: [{index: 2, relevance_score: 0.8}]}));
    for (const response of responses) {
      let calls = 0;
      const f = await adapter(kind, async () => {calls++; return response();});
      const result = await f.run(new AbortController().signal).catch(error => error);
      if (kind === 'grobid' && typeof result === 'string') assert.throws(() => parseGrobidTei(result), /research_grobid_output_invalid/u);
      else if (kind === 'reranker') assert.equal(result.receipt.status, 'failed');
      else assert.ok(result instanceof Error);
      assert.equal(calls, 1);
    }
  });
}

test('Zotero gives every stalled request a new deadline and shutdown stops further attempts', async t => {
  clock(t);
  let calls = 0;
  const signals = [];
  const service = new ZoteroAdapter(async (_url, init) => {
    signals.push(init.signal);
    return ++calls === 1 ? new Promise(() => {}) : Response.json([], {headers: zoteroHeaders});
  });
  const pending = service.groups({serverId: 'fixture-instance', offset: 0, limit: 10});
  await next();
  t.mock.timers.tick(10_000);
  await next();
  assert.equal(signals[0].aborted, true);
  t.mock.timers.tick(1500);
  await next();
  assert.equal((await pending).records.length, 0);
  assert.equal(signals[1].aborted, false);
  const failing = new ZoteroAdapter(async () => {calls++; return new Response(null, {status: 503});});
  const cancelled = failing.probe().catch(error => error);
  await next();
  await failing.shutdown();
  assert.equal((await cancelled).message, 'zotero_cancelled');
  t.mock.timers.tick(60_000);
  await next();
  assert.equal(calls, 3);
});

test('reranker deadlines retry before a timeout receipt and config changes stop another HTTP attempt', async t => {
  clock(t);
  const signals = [];
  const f = await reranker(async (_url, init) => {signals.push(init.signal); return new Promise(() => {});});
  const timed = f.service.rank('query', ['document'], new AbortController().signal);
  await next();
  for (const delay of [1500, 3000, 6000]) {
    t.mock.timers.tick(100);
    await next();
    assert.equal(signals.at(-1).aborted, true);
    t.mock.timers.tick(delay);
    await next();
    assert.equal(signals.at(-1).aborted, false);
  }
  t.mock.timers.tick(100);
  await next();
  assert.equal((await timed).receipt.status, 'timeout');
  assert.equal(signals.length, 4);
  let calls = 0;
  const changed = await reranker(async () => {calls++; return new Response(null, {status: 503});});
  const pending = changed.service.rank('query', ['document'], new AbortController().signal).catch(error => error);
  await next();
  changed.values.set('research.reranker', {...changed.values.get('research.reranker'), model: 'changed'});
  t.mock.timers.tick(1500);
  await next();
  assert.equal((await pending).message, 'research_reranker_config_changed');
  assert.equal(calls, 1);
});
