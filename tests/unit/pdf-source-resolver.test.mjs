import {anonymousAcademicTransport} from '../fixtures/academic-transport.mjs';
import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let resolvePdfSources;
before(async () => {
  ({resolvePdfSources} = await importTypeScriptModule('src/main/plugins/research/pdf-source-resolver.ts',
    {platform: 'node', tempDir: '.runtime/tmp'}));
});

const doi = '10.5555/fixture';
const signal = () => new AbortController().signal;
const openAlexWork = overrides => ({id: 'https://openalex.org/W123', doi: `https://doi.org/${doi}`, ...overrides});
const fetchProviders = payloads => async url => Response.json(payloads[url.hostname] ?? {});

for (const [provider, payload] of [
  ['api.openalex.org', openAlexWork({best_oa_location: {
    pdf_url: 'https://repository.example/download/123', is_oa: true, version: 'publishedVersion', license: 'cc-by'
  }})],
  ['api.semanticscholar.org', {paperId: 'a'.repeat(40), externalIds: {DOI: doi},
    openAccessPdf: {url: 'https://repository.example/download/123', license: 'CCBY'}}],
  ['www.ebi.ac.uk', {resultList: {result: [{doi, isOpenAccess: 'Y', fullTextUrlList: {
    fullTextUrl: [{documentStyle: 'pdf', url: 'https://repository.example/download/123'}]
  }}]}}]
]) {
  test(`${provider} accepts an identity-matched, explicitly declared PDF without a PDF-shaped URL`, async () => {
    const candidates = await resolvePdfSources({doi}, signal(), {academicProviders: anonymousAcademicTransport, fetch: fetchProviders({[provider]: payload})});
    assert.deepEqual(candidates.map(candidate => candidate.url), ['https://repository.example/download/123']);
    assert.equal(candidates[0].doi, doi);
  });
}

test('all explicit OA locations are retained; landing pages, unsafe URLs and identity mismatches are rejected', async () => {
  const rejected = ['http://repo.example/download', 'https://127.0.0.1/download', 'https://[::1]/download',
    'https://localhost/download', 'https://repo.internal/download', 'https://repo.example:444/download',
    'https://repo.example/download#fragment', 'https://user@repo.example/download'];
  const work = openAlexWork({
    best_oa_location: {pdf_url: 'https://repo.example/best', is_oa: false},
    primary_location: {pdf_url: 'https://repo.example/primary', is_oa: true},
    locations: [
      {pdf_url: 'https://repo.example/primary', is_oa: true},
      {pdf_url: 'https://repo.example/accepted', is_oa: true, license: 'cc-by', version: 'acceptedVersion'},
      {pdf_url: 'https://repo.example/closed', is_oa: false},
      {pdf_url: 'https://repo.example/unknown'},
      {landing_page_url: 'https://repo.example/landing.pdf', is_oa: true},
      ...rejected.map(pdf_url => ({pdf_url, is_oa: true}))
    ]
  });
  const sources = await resolvePdfSources({doi}, signal(), {academicProviders: anonymousAcademicTransport, fetch: fetchProviders({'api.openalex.org': work})});
  assert.deepEqual(sources.map(source => source.url), ['https://repo.example/primary', 'https://repo.example/accepted']);
  assert.equal(sources[1].license, 'cc-by');
  const mismatch = await resolvePdfSources({doi}, signal(), {academicProviders: anonymousAcademicTransport, fetch: fetchProviders({
    'api.openalex.org': {...work, doi: '10.5555/different'}
  })});
  assert.deepEqual(mismatch, []);
});

test('version preference is deterministic and preserves an explicitly pinned arXiv revision', async () => {
  const payload = openAlexWork({best_oa_location: {pdf_url: 'https://repo.example/published', version: 'publishedVersion'},
    locations: [{pdf_url: 'https://repo.example/accepted', is_oa: true, version: 'acceptedVersion'}]});
  for (const preference of ['balanced', 'preprint', 'published']) {
    let evidence;
    const sources = await resolvePdfSources({doi, arxivId: '2501.01234v2'}, signal(), {academicProviders: anonymousAcademicTransport,
      fetch: fetchProviders({'api.openalex.org': payload}), versionPreference: preference, onResolution: value => {evidence = value;}
    });
    assert.equal(sources[0].provider, preference === 'published' ? 'openalex' : 'arxiv');
    assert.equal(sources.find(source => source.provider === 'arxiv').url, 'https://arxiv.org/pdf/2501.01234v2');
    assert.equal(evidence.preference, preference);
    assert.deepEqual(evidence.candidates.map(entry => entry.rank), [1, 2, 3]);
    assert.equal(evidence.candidates[0].reason, preference === 'published' ? 'published-version' :
      preference === 'preprint' ? 'arxiv-explicit-version' : 'provider-order');
  }
});

test('provider rate limits retain bounded Retry-After while another provider can still supply a PDF', async () => {
  const failures = [];
  const sources = await resolvePdfSources({doi}, signal(), {academicProviders: anonymousAcademicTransport,
    fetch: async url => url.hostname === 'api.openalex.org' ? new Response('', {status: 429, headers: {'retry-after': '120'}}) :
      url.hostname === 'api.semanticscholar.org' ? Response.json({externalIds: {DOI: doi}, openAccessPdf: {url: 'https://repo.example/download'}}) : Response.json({}),
    onProviderError: (provider, error) => failures.push({provider, retryAfterMs: error.retryAfterMs})
  });
  assert.deepEqual(failures, [{provider: 'openalex', retryAfterMs: 120000}]);
  assert.equal(sources[0].provider, 'semantic_scholar');
});

const immediate = () => new Promise(resolve => setImmediate(resolve));
async function flush() {for (let step = 0; step < 10; step++) await immediate();}
const openPmc = () => Response.json({resultList: {result: [{pmcid: 'PMC1234', isOpenAccess: 'Y'}]}});

test('standalone PDF discovery retries transient HTTP, network and timeout failures with one four-attempt budget', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  for (const failure of [408, 425, 429, 503, 'network', 'timeout']) {
    let calls = 0, cancelled = 0;
    const result = resolvePdfSources({pmcid: 'PMC1234'}, signal(), {academicProviders: anonymousAcademicTransport,
      fetch: async () => {
        if (++calls === 4) return openPmc();
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure === 'timeout') throw new DOMException('request timed out', 'TimeoutError');
        return new Response(new ReadableStream({cancel() {cancelled++;}}), {status: failure});
      }});
    await flush(); assert.equal(calls, 1);
    for (const [index, delayMs] of [1500, 3000, 6000].entries()) {
      t.mock.timers.tick(delayMs - 1); await flush(); assert.equal(calls, index + 1);
      t.mock.timers.tick(1); await flush(); assert.equal(calls, index + 2);
    }
    assert.equal((await result)[0].url, 'https://pmc.ncbi.nlm.nih.gov/articles/PMC1234/pdf/');
    assert.equal(cancelled, typeof failure === 'number' ? 3 : 0);
  }
});

test('PDF discovery Retry-After and cancellation preserve provider fallback and caller ownership', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-07T00:00:00Z')});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0;
  const result = resolvePdfSources({pmcid: 'PMC1234'}, signal(), {academicProviders: anonymousAcademicTransport, fetch: async () =>
    ++calls === 1 ? new Response('', {status: 429, headers: {'retry-after': new Date(Date.now() + 5000).toUTCString()}}) : openPmc()});
  await flush();
  t.mock.timers.tick(3500); await flush();
  t.mock.timers.tick(1499); await flush(); assert.equal(calls, 1);
  t.mock.timers.tick(1); assert.equal((await result).length, 1); assert.equal(calls, 2);

  let stoppedCalls = 0;
  const controller = new AbortController(), reason = new Error('caller stopped');
  const stopped = resolvePdfSources({pmcid: 'PMC1234'}, controller.signal, {academicProviders: anonymousAcademicTransport,
    fetch: async () => {stoppedCalls++; return new Response('', {status: 503, headers: {'retry-after': '120'}});}});
  const rejected = assert.rejects(stopped, error => error === reason);
  await flush(); controller.abort(reason); await rejected;
  t.mock.timers.tick(120000); await flush(); assert.equal(stoppedCalls, 1);
});

test('stalled PDF metadata bodies time out per attempt and terminal payloads never retry', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  let calls = 0, cancelled = 0;
  const result = resolvePdfSources({pmcid: 'PMC1234'}, signal(), {academicProviders: anonymousAcademicTransport, timeoutMs: 100,
    fetch: async () => ++calls === 1 ? new Response(new ReadableStream({cancel() {cancelled++;}})) : openPmc()});
  await flush(); t.mock.timers.tick(100); await flush();
  assert.equal(cancelled, 1); assert.equal(calls, 1);
  t.mock.timers.tick(1500); assert.equal((await result).length, 1); assert.equal(calls, 2);
  for (const makeResponse of [() => new Response('{invalid'), () => new Response('', {status: 403}),
    () => new Response('x'.repeat(20))]) {
    let invalidCalls = 0;
    const sources = await resolvePdfSources({pmcid: 'PMC1234'}, signal(), {academicProviders: anonymousAcademicTransport, maxResponseBytes: 10,
      fetch: async () => {invalidCalls++; return makeResponse();}});
    assert.deepEqual(sources, []); assert.equal(invalidCalls, 1);
  }
});

test('Unpaywall reads retry before sanitizing their final failure and never expose contact email', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0.5);
  const failures = [];
  let calls = 0;
  const result = resolvePdfSources({doi}, signal(), {academicProviders: anonymousAcademicTransport, onlyDoiFallback: true,
    retryRequests: true, unpaywallEmail: 'private-contact@example.org',
    onProviderError: (provider, error) => failures.push({provider, error}),
    fetch: async () => {calls++; return new Response('', {status: 503, headers: {'retry-after': '0'}});}});
  await flush();
  for (const delayMs of [1500, 3000, 6000]) {t.mock.timers.tick(delayMs); await flush();}
  assert.deepEqual(await result, []); assert.equal(calls, 4); assert.equal(failures.length, 1);
  assert.equal(failures[0].error.message, 'research_unpaywall_unavailable');
  assert.doesNotMatch(JSON.stringify(failures), /private-contact|https:/);
});
