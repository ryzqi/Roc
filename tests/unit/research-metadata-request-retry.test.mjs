import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {anonymousAcademicTransport} from '../fixtures/academic-transport.mjs';

const [{ResearchLibraryService}, {LiteratureSearchService}, {LiteratureProviderGovernor, researchProviderHosts}, hf, openreview, resources, scholarly] =
  await Promise.all([
    ...['library-service', 'literature-service', 'literature-provider-governor'].map(name => `src/main/plugins/research/${name}.ts`),
    ...['research-huggingface', 'research-openreview', 'research-resources', 'research-scholarly-relations'].map(name => `src/shared/schemas/${name}.ts`)
  ].map(path => importTypeScriptModule(path, {platform: 'node'})));
const next = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  for (let i = 0; i < 100 && !predicate(); i++) await next();
  assert.ok(predicate(), 'expected operation was not reached');
}
function clock(t) {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
}
function governor(threshold = 100) {
  const policy = {minIntervalMs: 0, maxRequests: 100, windowMs: 3_600_000, failureThreshold: threshold, cooldownMs: 60_000};
  return new LiteratureProviderGovernor(Object.fromEntries(Object.values(researchProviderHosts).map(host => [host, policy])),
    () => 0, async () => assert.fail('fixture governor should not pace zero-interval requests'));
}
async function library(t, fetcher) {
  const root = await mkdtemp(join(tmpdir(), 'roc-metadata-retry-'));
  const calls = {parse: 0, imports: 0};
  const bibliography = {citationKey: 'fixture', entryType: 'article', title: 'Controlled source', authors: ['Ada Lovelace'],
    doi: '10.1234/fixture', abstract: null, publishedYear: 2025, url: null, fields: {}, csl: null};
  const repository = {usedCitationKeys: () => new Set(), validateDestination() {},
    get: id => ({id, bibliography, metadata: {doi: bibliography.doi}}),
    import: entries => {calls.imports++; return entries;}};
  const tools = {readBibliography: async input => {
    calls.parse++;
    const [csl] = JSON.parse(await readFile(input.sourcePath, 'utf8'));
    assert.equal(csl.DOI, bibliography.doi);
    return [bibliography];
  }};
  const service = new ResearchLibraryService(repository, tools, root, fetcher);
  t.after(async () => {await service.shutdown(); await rm(root, {recursive: true, force: true});});
  return {service, calls};
}

test('DOI HTTP retries do not replay bibliography parsing or repository writes', async t => {
  let count = 0;
  const f = await library(t, async () => {
    count++;
    if (count === 1) return new Response(null, {status: 503});
    if (count === 2) throw new TypeError('fetch failed');
    if (count === 3) return new Response(null, {status: 429, headers: {'retry-after': '0'}});
    return Response.json({DOI: '10.1234/fixture', type: 'journal-article', title: 'Controlled source'});
  });
  clock(t);
  const pending = f.service.importDoi({doi: '10.1234/fixture', projectId: null}).catch(error => error);
  await until(() => count === 1);
  await next();
  for (const [delay, expected] of [[1500, 2], [3000, 3], [6000, 4]]) {
    t.mock.timers.tick(delay);
    await next();
    assert.equal(count, expected);
  }
  const result = await pending;
  assert.equal(result[0].metadata.doi, '10.1234/fixture');
  assert.equal(f.calls.parse, 1);
  assert.equal(f.calls.imports, 1);
});

test('DOI authentication, invalid input and invalid payloads stop before parsing or importing', async t => {
  let response, calls = 0;
  const f = await library(t, async () => {calls++; return response();});
  clock(t);
  for (const [reply, code] of [
    [() => new Response(null, {status: 401}), 'research_doi_http_401'],
    [() => new Response(null, {status: 403}), 'research_doi_http_403'],
    [() => new Response('{invalid'), 'research_doi_response_invalid'],
    [() => Response.json({DOI: '10.1234/different'}), 'research_doi_response_mismatch']
  ]) {
    response = reply;
    const before = calls;
    await assert.rejects(f.service.importDoi({doi: '10.1234/fixture', projectId: null}), {message: code});
    assert.equal(calls, before + 1);
  }
  await assert.rejects(f.service.prepareDoi('invalid DOI', null), /research_doi_invalid/u);
  assert.equal(calls, 4);
  assert.equal(f.calls.parse, 0);
  assert.equal(f.calls.imports, 0);
});

test('DOI timeout is per attempt and cancellation preserves the caller reason', async t => {
  const signals = [];
  const f = await library(t, async (_url, init) => {
    signals.push(init.signal);
    return signals.length === 1 ? new Promise(() => {}) : Response.json({DOI: '10.1234/fixture'});
  });
  clock(t);
  const parent = new AbortController();
  const pending = f.service.prepareDoi('10.1234/fixture', null, parent.signal).catch(error => error);
  await until(() => signals.length === 1);
  t.mock.timers.tick(30_000);
  await next();
  assert.equal(signals[0].aborted, true);
  t.mock.timers.tick(1500);
  await next();
  assert.equal(signals.length, 2);
  assert.equal((await pending).metadata.doi, '10.1234/fixture');
  const reason = new Error('cancel-doi');
  let started = false;
  const cancelledService = await library(t, async () => {started = true; return new Response(null, {status: 503});});
  const failed = cancelledService.service.prepareDoi('10.1234/fixture', null, parent.signal).catch(error => error);
  await until(() => started);
  parent.abort(reason);
  assert.equal(await failed, reason);
  assert.equal(cancelledService.calls.parse, 0);
});

test('retraction reads retry transient HTTP errors but failed flags stay unknown', async t => {
  let count = 0;
  const f = await library(t, async () => ++count < 4
    ? new Response(null, {status: count === 1 ? 425 : 503}) : Response.json({is_retracted: true, title: 'Controlled source'}));
  clock(t);
  const pending = f.service.checkRetractions({ids: ['item']});
  await next();
  for (const delay of [1500, 3000, 6000]) {t.mock.timers.tick(delay); await next();}
  assert.equal((await pending).results[0].status, 'retracted');
  assert.equal(count, 4);
  assert.equal(f.calls.parse, 0);
  assert.equal(f.calls.imports, 0);
  for (const [response, detail] of [
    [() => new Response(null, {status: 404}), 'openalex_not_found'],
    [() => new Response(null, {status: 403}), 'openalex_http_403'],
    [() => new Response('{invalid'), 'openalex_payload_invalid'],
    [() => new Response('x'.repeat(1024 * 1024 + 1)), 'openalex_payload_invalid']
  ]) {
    let calls = 0;
    const failing = await library(t, async () => {calls++; return response();});
    const {results} = await failing.service.checkRetractions({ids: ['item']});
    assert.equal(results[0].status, 'unknown');
    assert.equal(results[0].detail, detail);
    assert.equal(calls, 1);
  }
});

test('retraction exhaustion preserves its HTTP detail and shutdown cancels scheduled retries', async t => {
  let count = 0;
  const f = await library(t, async () => {count++; return new Response(null, {status: 503});});
  clock(t);
  const exhausted = f.service.checkRetractions({ids: ['item']});
  await next();
  for (const delay of [1500, 3000, 6000]) {t.mock.timers.tick(delay); await next();}
  assert.equal((await exhausted).results[0].detail, 'openalex_http_503');
  assert.equal(count, 4);
  const cancelled = f.service.checkRetractions({ids: ['item']}).catch(error => error);
  await next();
  await f.service.shutdown();
  assert.equal((await cancelled).name, 'AbortError');
  t.mock.timers.tick(60_000);
  await next();
  assert.equal(count, 5);
});

test('literature audits every real retry and only caches the validated successful response', async t => {
  clock(t);
  let count = 0;
  const audits = [];
  const service = new LiteratureSearchService(async () => {
    if (++count === 1) return new Response(null, {status: 408});
    if (count === 2) throw new TypeError('fetch failed');
    if (count === 3) return new Response(null, {status: 503});
    return Response.json({result: {hits: {'@total': '0'}}});
  }, governor(), anonymousAcademicTransport);
  t.after(() => service.shutdown());
  const input = {query: 'fixture', sources: ['dblp']};
  const pending = service.searchDetailed(input, undefined, (phase, source, receipt) => audits.push({phase, source, receipt: {...receipt}}));
  await next();
  for (const delay of [1500, 3000, 6000]) {t.mock.timers.tick(delay); await next();}
  const result = await pending;
  assert.equal(result.status, 'complete');
  assert.equal(count, 4);
  const receipts = result.sources[0].requests;
  assert.deepEqual(receipts.map(r => r.attempt), [1, 2, 3, 4]);
  assert.deepEqual(receipts.map(r => r.status), [408, null, 503, 200]);
  assert.ok(receipts.every(r => r.endedAt !== null));
  assert.deepEqual(audits.map(a => a.phase), Array.from({length: 4}, () => ['started', 'finished']).flat());
  const cached = await service.searchDetailed(input);
  assert.equal(cached.sources[0].requests.length, 0);
  assert.equal(cached.sources[0].pages[0].cache.state, 'hit');
  assert.equal(count, 4);
});

test('literature readProviderJson retries to four with independent deadlines and reports timeout receipts', async t => {
  clock(t);
  let count = 0;
  const signals = [];
  const service = new LiteratureSearchService(async (_url, init) => {
    count++; signals.push(init.signal);
    if (count === 1) return new Response(new ReadableStream({}));
    if (count < 4) return new Response(null, {status: 503});
    return Response.json({value: 'final'});
  }, governor(), anonymousAcademicTransport);
  t.after(() => service.shutdown());
  const request = {source: 'datacite', url: 'https://api.datacite.org/dois/10.1234/fixture', projectId: 'fixture', timeoutMs: 100};
  const pending = service.readProviderJson(request, payload => payload.value);
  await next();
  t.mock.timers.tick(100);
  await next();
  for (const delay of [1500, 3000, 6000]) {t.mock.timers.tick(delay); await next();}
  const result = await pending;
  assert.equal(result.value, 'final');
  assert.equal(result.requests.length, 4);
  assert.equal(result.requests[0].errorCode, 'literature_provider_timeout');
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
});

test('literature finalizes ignored fetch timeouts and late responses cannot change receipts or host health', async t => {
  clock(t);
  let count = 0, release;
  const shared = governor();
  const service = new LiteratureSearchService(async () => ++count === 1
    ? new Promise(resolve => {release = resolve;}) : Response.json({value: 'current'}), shared, anonymousAcademicTransport);
  t.after(() => service.shutdown());
  const request = {source: 'datacite', url: 'https://api.datacite.org/fixture', projectId: 'fixture', timeoutMs: 100};
  const pending = service.readProviderJson(request, payload => payload.value);
  await next();
  t.mock.timers.tick(100);
  await next();
  t.mock.timers.tick(1500);
  await next();
  const result = await pending;
  assert.equal(result.value, 'current');
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests[0].errorCode, 'literature_provider_timeout');
  assert.ok(result.requests.every(receipt => receipt.endedAt !== null));
  const receipts = structuredClone(result.requests), health = shared.observe('api.datacite.org');
  let cancelled = 0;
  release(new Response(new ReadableStream({cancel() {cancelled++;}}), {status: 503}));
  await next();
  assert.equal(cancelled, 1);
  assert.deepEqual(result.requests, receipts);
  assert.deepEqual(shared.observe('api.datacite.org'), health);
  assert.equal((await service.readProviderJson(request, payload => payload.value)).cache, 'hit');
  assert.equal(count, 2);
});

test('literature preserves governor cooldown and academic transport ownership', async t => {
  clock(t);
  for (const [source, host, headers, threshold, expected] of [
    ['datacite', 'api.datacite.org', {}, 3, 3],
    ['datacite', 'api.datacite.org', {'retry-after': '60'}, 100, 1],
    ['crossref', 'api.crossref.org', {}, 100, 1]
  ]) {
    let calls = 0;
    const service = new LiteratureSearchService(async () => {calls++; return new Response(null, {status: 503, headers});},
      governor(threshold), anonymousAcademicTransport);
    const pending = service.readProviderJson({source, url: `https://${host}/fixture`, projectId: 'fixture', timeoutMs: 100}, value => value);
    await next();
    if (expected === 3) {for (const delay of [1500, 3000]) {t.mock.timers.tick(delay); await next();}}
    const result = await pending;
    assert.equal(result.status, 'error');
    assert.equal(result.errorCode, 'literature_provider_http_503');
    assert.equal(result.requests.length, expected);
    assert.equal(calls, expected);
    await service.shutdown();
  }
});

test('literature cancellation stops retries and invalid JSON never enters its cache', async t => {
  clock(t);
  let count = 0, malformed = false;
  const service = new LiteratureSearchService(async () => {count++; return malformed ? new Response('{invalid') : new Response(null, {status: 503});},
    governor(), anonymousAcademicTransport);
  t.after(() => service.shutdown());
  const request = {source: 'datacite', url: 'https://api.datacite.org/fixture', projectId: 'fixture', timeoutMs: 100};
  const parent = new AbortController(), reason = new Error('stop-literature');
  const failed = service.readProviderJson(request, value => value, parent.signal).catch(error => error);
  await next();
  parent.abort(reason);
  assert.equal(await failed, reason);
  t.mock.timers.tick(60_000);
  await next();
  assert.equal(count, 1);
  malformed = true;
  for (let i = 0; i < 2; i++) {
    const result = await service.readProviderJson(request, value => value);
    assert.equal(result.status, 'error');
    assert.equal(result.errorCode, 'literature_provider_response_invalid');
    assert.equal(result.requests.length, 1);
  }
  assert.equal(count, 3);
});

test('all direct literature receipt schemas accept four attempts and reject a fifth', () => {
  const receipt = {attempt: 1, method: 'GET', url: 'https://fixture.invalid/', startedAt: 'start', endedAt: 'end',
    status: 503, retryAfterMs: null, responseHash: null, errorCode: 'literature_provider_http_503'};
  const schemas = [hf.hfSummarySchema.shape.requests, openreview.openReviewSummarySchema.shape.requests,
    resources.resourceSummarySchema.shape.requests, scholarly.scholarlySnapshotSummarySchema.shape.sources.element.shape.requests,
    ...[hf.hfObservationSchema, openreview.openReviewObservationSchema, resources.resourceObservationSchema]
      .flatMap(schema => schema.options.map(option => option.shape.requests))];
  for (const schema of schemas) {
    const four = Array.from({length: 4}, (_, index) => ({...receipt, attempt: index + 1}));
    assert.equal(schema.safeParse(four).success, true);
    assert.equal(schema.safeParse([...four, {...receipt, attempt: 5}]).success, false);
  }
});
