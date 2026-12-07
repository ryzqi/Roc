import {after, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

const directory = await mkdtemp(join(tmpdir(), 'roc-academic-transport-'));
after(() => rm(directory, {recursive: true, force: true}));
await symlink(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
const outfile = join(directory, 'fixture.mjs');
await build({stdin: {contents: `
  export * from './src/main/services/search/providers/academic/academic-provider-transport';
  export * from './src/main/services/search/providers/provider-executor';
  export * from './src/main/services/search/credentials/key-health-store';
  export * from './src/main/services/search/credentials/key-scheduler';
  export * from './src/main/services/search/quota/quota-manager';
  export * from './src/main/services/search/config/search-config-defaults';
  export * from './src/main/plugins/research/literature-service';
  export * from './src/main/plugins/research/literature-search-ledger';
  export * from './src/main/plugins/research/literature-pubmed';
  export * from './src/main/plugins/research/literature-provider-governor';
  export * from './src/main/plugins/research/pdf-source-resolver';
  export * from './src/main/services/literature-context';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node',
target: 'node22', logLevel: 'silent'});
const api = await import(outfile);
const keyFor = id => `00000000-0000-4000-8000-${String(['openalex', 'semantic_scholar', 'ncbi'].indexOf(id) + 1).padStart(12, '0')}`;
const timestamp = '2026-12-05T00:00:00.000Z';
const secret = id => `SECRET_${id}_MUST_NOT_ESCAPE`;

function pubmed(ids, title = 'A <i>medical</i> study') {
  return `<PubmedArticleSet>${ids.map(id => `<PubmedArticle><MedlineCitation><PMID>${id}</PMID><Article>
    <ArticleTitle>${title}</ArticleTitle><Journal><JournalIssue><PubDate><Year>2025</Year></PubDate></JournalIssue></Journal>
    <AuthorList><Author><LastName>Smith</LastName><ForeName>Alice</ForeName></Author><Author><CollectiveName>Study Group</CollectiveName></Author></AuthorList>
    <Abstract><AbstractText Label="BACKGROUND">First &amp; second.</AbstractText><AbstractText Label="RESULTS">Found evidence.</AbstractText></Abstract>
    </Article></MedlineCitation><PubmedData><ArticleIdList><ArticleId IdType="doi">10.1234/${id}</ArticleId>
    <ArticleId IdType="pmc">PMC${id}</ArticleId></ArticleIdList></PubmedData></PubmedArticle>`).join('')}</PubmedArticleSet>`;
}
function response(url) {
  const parsed = new URL(url);
  if (parsed.host === 'api.openalex.org') return Response.json({meta: {count: 1}, results: [{id: 'https://openalex.org/W1', title: 'OpenAlex paper'}]});
  if (parsed.host === 'api.crossref.org') return Response.json({message: {'total-results': 1, items: [{DOI: '10.1234/crossref', title: ['Crossref paper']}]}});
  if (parsed.host === 'api.semanticscholar.org') return Response.json({total: 1, data: [{paperId: 'S1', title: 'S2 paper'}]});
  if (parsed.host === 'www.ebi.ac.uk') return Response.json({hitCount: 1, resultList: {result: [{source: 'MED', id: '99', title: 'Europe PMC paper'}]}});
  if (parsed.host === 'export.arxiv.org') return new Response('<feed><totalResults>0</totalResults></feed>');
  if (parsed.pathname.endsWith('esearch.fcgi')) return Response.json({esearchresult: {count: '1', retstart: '0', retmax: '1', idlist: ['123']}});
  if (parsed.pathname.endsWith('efetch.fcgi')) return new Response(pubmed(['123']));
  throw new Error('unexpected_fixture_url');
}

async function fixture(t, behavior = response) {
  const root = await mkdtemp(join(directory, 'state-'));
  let time = Date.parse(timestamp);
  const now = () => time;
  const config = api.createDefaultSearchConfig();
  for (const id of ['openalex', 'semantic_scholar', 'ncbi']) config.providers[id].credentials = [{id: keyFor(id),
    label: id, secretRef: `search_${id}_${keyFor(id)}`, enabled: true, priority: 0, masked: '••••', createdAt: timestamp}];
  config.providers.crossref.contactEmail = 'research@example.org';
  const health = new api.KeyHealthStore(now);
  await health.initialize(config);
  const quota = new api.QuotaManager(root, now);
  await quota.initialize();
  const events = [], calls = [], reads = [];
  const fetchImpl = async (url, init) => { calls.push({url, init}); return behavior(url, init, calls.length); };
  const executor = new api.ProviderExecutor({config: {get: async () => structuredClone(config)},
    credentials: {read: async id => {reads.push(id); return secret(id);}, readForTest: async id => secret(id)},
    health, scheduler: new api.ProviderKeyScheduler(health), quota, registry: new Map(), now,
    wait: async ms => {time += ms;}, random: () => 0, onEvent: event => events.push(event)});
  const transport = new api.AcademicProviderTransport(executor, {get: async () => structuredClone(config)}, fetchImpl);
  const policies = Object.fromEntries([...Object.values(api.researchProviderHosts), 'arxiv.org'].map(host => [host,
    {minIntervalMs: 0, maxRequests: 1000, windowMs: 3600000, failureThreshold: 3, cooldownMs: 60000}]));
  const governor = new api.LiteratureProviderGovernor(policies, now, async ms => {time += ms;});
  const service = new api.LiteratureSearchService(fetchImpl, governor, transport);
  t.after(() => service.shutdown());
  return {root, config, health, quota, executor, transport, service, calls, reads, events, advance: ms => {time += ms;},
    used: id => quota.snapshot(id, config.providers[id].quotaGroup, config.providers[id].budget).estimatedUsed};
}

test('academic keys are injected only at their official HTTP boundary and never in receipts or accounting', async t => {
  const f = await fixture(t);
  const result = await api.withLiteratureContext({owner: 'thread:test', projectId: null, runId: 'run_academic'}, () =>
    f.service.searchDetailed({query: 'medicine', sources: ['openalex', 'crossref', 'semantic_scholar', 'pubmed', 'europe_pmc', 'arxiv'], limit: 1}));
  assert.equal(result.status, 'complete', JSON.stringify(result.sources));
  for (const {url, init} of f.calls) {
    const parsed = new URL(url), headers = new Headers(init.headers);
    assert.equal(init.redirect, 'error');
    if (parsed.host === 'api.openalex.org') assert.equal(headers.get('authorization'), `Bearer ${secret('openalex')}`);
    else assert.equal(headers.get('authorization'), null);
    if (parsed.host === 'api.semanticscholar.org') assert.equal(headers.get('x-api-key'), secret('semantic_scholar'));
    else assert.equal(headers.get('x-api-key'), null);
    if (parsed.host === 'eutils.ncbi.nlm.nih.gov') assert.equal(parsed.searchParams.get('api_key'), secret('ncbi'));
    else assert.equal(parsed.searchParams.has('api_key'), false);
    if (parsed.host === 'api.crossref.org') assert.equal(parsed.searchParams.get('mailto'), 'research@example.org');
  }
  assert.equal(f.used('ncbi'), 2);
  assert.equal(f.used('openalex'), 0.001);
  assert.ok(f.quota.records().every(record => record.runId === 'run_academic'));
  assert.doesNotMatch(JSON.stringify([result, f.events, f.quota.records()]), /SECRET_|api_key|Bearer/u);
  assert.doesNotMatch(await readFile(join(f.root, 'search-usage.json'), 'utf8'), /SECRET_|medicine/u);
  const med = result.records.find(item => item.record.source === 'pubmed').record;
  assert.equal(med.title, 'A medical study');
  assert.equal(med.url, 'https://pubmed.ncbi.nlm.nih.gov/123/');
  assert.deepEqual(med.authors, ['Alice Smith', 'Study Group']);
  assert.equal(med.abstract, 'BACKGROUND: First & second.\n\nRESULTS: Found evidence.');
  assert.equal(med.openAccessUrl, null);
});

test('platform-owned 429 and 503 use four accounted attempts without a legacy retry multiplier', async t => {
  for (const status of [429, 503]) {
    const f = await fixture(t, url => new URL(url).host === 'api.openalex.org'
      ? new Response('upstream failure', {status, headers: {'retry-after': '2'}}) : response(url));
    const result = await f.service.searchDetailed({query: 'error', sources: ['openalex', 'crossref'], limit: 1});
    assert.equal(result.status, 'partial');
    assert.equal(f.calls.filter(call => new URL(call.url).host === 'api.openalex.org').length, 4);
    assert.equal(result.sources.find(source => source.source === 'openalex').requests.length, 4);
    assert.equal(f.quota.records().filter(record => record.providerId === 'openalex').length, 4);
    assert.equal(f.used('openalex'), 0.004);
    assert.equal(f.events.filter(event => event.providerId === 'openalex' && event.dispatched).length, 4);
    assert.equal(result.records.length, 1);
  }
});

test('NCBI reports an invalid key without leaking its echoed error body or sending it to EBI', async t => {
  const f = await fixture(t, url => new URL(url).host === 'eutils.ncbi.nlm.nih.gov'
    ? Response.json({error: 'API key invalid', api_key: secret('ncbi')}, {status: 400}) : response(url));
  const result = await f.service.searchDetailed({query: 'invalid key', sources: ['pubmed', 'europe_pmc'], limit: 1});
  assert.equal(result.status, 'partial');
  const health = f.health.providerSnapshot('ncbi', f.config.providers.ncbi);
  assert.equal(health.credentials[0].status, 'invalid');
  assert.doesNotMatch(JSON.stringify([result, health, f.events]), /SECRET_/u);
  assert.equal(new URL(f.calls.find(call => call.url.includes('ebi.ac.uk')).url).searchParams.has('api_key'), false);
});

test('local budget stops academic dispatch, and explicit upstream recovery retains charged usage', async t => {
  let quotaEmpty = true;
  const f = await fixture(t, url => quotaEmpty ? new Response('', {status: 429, headers: {'x-ratelimit-remaining': '0'}}) : response(url));
  f.config.providers.openalex.budget.localHardLimit = 0.0005;
  const first = await f.service.searchDetailed({query: 'budget', sources: ['openalex'], limit: 1});
  assert.equal(first.sources[0].errorCode, 'search_local_budget_exhausted');
  assert.equal(f.calls.length, 0);
  f.config.providers.openalex.budget.localHardLimit = 0.8;
  await f.service.searchDetailed({query: 'empty account', sources: ['openalex'], limit: 1});
  assert.equal(f.health.providerSnapshot('openalex', f.config.providers.openalex).health, 'quota_exhausted');
  assert.equal(f.used('openalex'), 0.001);
  quotaEmpty = false;
  const recovered = await f.executor.recoverAccount('openalex', keyFor('openalex'));
  assert.equal(recovered.ok, true);
  assert.equal(f.used('openalex'), 0.002);
  assert.equal(f.health.providerSnapshot('openalex', f.config.providers.openalex).health, 'healthy');
});

test('metadata acquisition uses the same credential, budget and secret-free cache', async t => {
  const f = await fixture(t, () => Response.json({id: 'W1', title: 'Metadata'}));
  const request = {source: 'openalex', url: 'https://api.openalex.org/works/W1', projectId: 'project_1', timeoutMs: 1000};
  const validate = value => {assert.equal(value.id, 'W1'); return value;};
  const first = await f.service.readProviderJson(request, validate);
  const cached = await f.service.readProviderJson(request, validate);
  assert.equal(first.status, 'ok');
  assert.equal(cached.cache, 'hit');
  assert.equal(f.calls.length, 1);
  assert.equal(f.quota.records()[0].requestType, 'paper_acquisition');
  assert.doesNotMatch(JSON.stringify([first, cached]), /SECRET_/u);
});

test('academic tests use minimal domain endpoints and stay outside general web registries', async t => {
  const f = await fixture(t);
  for (const id of api.academicProviderIds) {
    const result = await f.executor.test(id, ['openalex', 'semantic_scholar', 'ncbi'].includes(id) ? keyFor(id) : null);
    assert.equal(result.ok, true, JSON.stringify({id, result}));
  }
  assert.equal(f.calls.length, 6);
  assert.ok(f.quota.records().every(record => record.requestType === 'credential_test'));
  assert.equal(f.calls.some(call => call.url.includes('efetch')), false);
});

test('mismatched origins and supplied credentials fail before dispatch or secret access', async t => {
  const f = await fixture(t);
  for (const url of ['https://www.ebi.ac.uk/europepmc/webservices/rest/search?db=pubmed',
    'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&api_key=untrusted']) {
    await assert.rejects(() => f.transport.execute({providerId: 'ncbi', url, accept: 'application/json', requestType: 'academic'},
      response => response.text()), {kind: 'invalid_request'});
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.reads.length, 0);
  assert.equal(f.used('ncbi'), 0);
});

test('academic endpoint extensions reject malformed DOI paths and extra resource segments', async t => {
  const f = await fixture(t);
  for (const [providerId, path] of [
    ['openalex', '/works/http://doi.org/10.1234%2Fpaper'],
    ['openalex', '/works/https://example.org/10.1234%2Fpaper'],
    ['openalex', '/works/https://doi.org/10.1234%2Fpaper/references'],
    ['openalex', '/works/W1/references'],
    ['semantic_scholar', '/graph/v1/paper/DOI:10.1234%2Fpaper/references/extra'],
    ['semantic_scholar', '/graph/v1/paper/DOI:10.1234%2Fpaper/unknown']
  ]) {
    const origin = providerId === 'openalex' ? 'https://api.openalex.org' : 'https://api.semanticscholar.org';
    await assert.rejects(() => f.transport.execute({providerId, url: `${origin}${path}`,
      accept: 'application/json', requestType: 'academic'}, response => response.text()), {kind: 'invalid_request'});
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.reads.length, 0);
  assert.equal(f.quota.records().length, 0);
});

test('ledger callback failures survive shared dispatch without becoming provider failures', async t => {
  for (const failedPhase of ['started', 'finished']) {
    const f = await fixture(t);
    const failure = new api.LiteratureRequestAuditError(new Error('fixture ledger unavailable'));
    await assert.rejects(() => f.service.searchDetailed({query: 'audit failure', sources: ['openalex'], limit: 1},
      undefined, phase => { if (phase === failedPhase) throw failure; }), error => error === failure);
    assert.equal(f.calls.length, failedPhase === 'started' ? 0 : 1);
    const state = f.health.providerSnapshot('openalex', f.config.providers.openalex);
    assert.equal(state.health, 'healthy');
    assert.equal(state.credentials[0].lastFailureCode, null);
  }
});

test('upstream success echoes cannot enter a metadata cache or evidence output', async t => {
  const f = await fixture(t, () => Response.json({results: [{id: 'W1', title: secret('openalex')}]}));
  const result = await f.service.searchDetailed({query: 'echo', sources: ['openalex'], limit: 1});
  assert.equal(result.status, 'failed');
  assert.doesNotMatch(JSON.stringify(result), /SECRET_/u);
});

test('caller cancellation stops a pending academic operation without poisoning health', async t => {
  const f = await fixture(t, (_url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true})));
  const controller = new AbortController();
  const pending = f.service.searchDetailed({query: 'cancel', sources: ['openalex'], limit: 1}, controller.signal);
  while (f.calls.length === 0) await new Promise(resolve => setTimeout(resolve, 2));
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(pending, {name: 'AbortError'});
  const state = f.health.providerSnapshot('openalex', f.config.providers.openalex);
  assert.equal(state.health, 'healthy');
  assert.equal(state.credentials[0].lastFailureCode, null);
});

test('PubMed validates page identifiers and preserves EFetch input rank', () => {
  assert.deepEqual(api.parsePubmedSearch({esearchresult: {count: '12000', retstart: '9999', retmax: '1', idlist: ['2']}}, 9999, 1), {count: 12000, ids: ['2']});
  assert.throws(() => api.parsePubmedSearch({esearchresult: {count: '2', retstart: '0', retmax: '2', idlist: ['2', '2']}}, 0, 2));
  assert.throws(() => api.parsePubmedSearch({esearchresult: {count: '1', retstart: '0', retmax: '0', idlist: ['2']}}, 0, 1));
  const result = api.parsePubmedArticles(pubmed(['2', '1']), ['1', '2'], timestamp);
  assert.deepEqual(result.map(record => record.externalId), ['1', '2']);
  assert.deepEqual(result.map(record => record.id), ['pubmed:MED:1', 'pubmed:MED:2']);
  assert.throws(() => api.parsePubmedArticles(pubmed(['2']), ['1'], timestamp), /literature_provider_response_invalid/u);
  assert.throws(() => api.parsePubmedArticles('<broken', ['1'], timestamp));
});

test('PubMed caches complete ESearch/EFetch pages without spending quota again', async t => {
  const f = await fixture(t, url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('efetch.fcgi')) return new Response(pubmed(parsed.searchParams.get('id').split(',')));
    const offset = Number(parsed.searchParams.get('retstart'));
    return Response.json({esearchresult: {count: '2', retstart: String(offset), retmax: '1', idlist: [String(offset + 1)]}});
  });
  const request = {query: 'multiple pages', sources: ['pubmed'], limit: 1, maxPages: 2};
  const first = await f.service.searchDetailed(request);
  assert.equal(first.status, 'complete');
  assert.equal(first.records.length, 2);
  assert.equal(first.sources[0].requests.length, 4);
  assert.deepEqual(first.sources[0].pages.map(page => page.rankOffset), [0, 1]);
  assert.equal(f.used('ncbi'), 4);
  const cached = await f.service.searchDetailed(request);
  assert.equal(cached.status, 'complete');
  assert.equal(cached.sources[0].requests.length, 0);
  assert.ok(cached.sources[0].pages.every(page => page.cache.state === 'hit'));
  assert.equal(f.calls.length, 4);
  assert.equal(f.used('ncbi'), 4);
});

test('failed PubMed EFetch preserves prior pages and does not cache an incomplete page', async t => {
  let fail = true;
  const f = await fixture(t, url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('efetch.fcgi')) {
      if (fail && parsed.searchParams.get('id') === '2') return new Response('', {status: 503});
      return new Response(pubmed(parsed.searchParams.get('id').split(',')));
    }
    const offset = Number(parsed.searchParams.get('retstart'));
    return Response.json({esearchresult: {count: '2', retstart: String(offset), retmax: '1', idlist: [String(offset + 1)]}});
  });
  const request = {query: 'recover second page', sources: ['pubmed'], limit: 1, maxPages: 2};
  const first = await f.service.searchDetailed(request);
  assert.equal(first.status, 'partial');
  assert.equal(first.records.length, 1);
  assert.equal(first.sources[0].requests.length, 7);
  fail = false;
  f.advance(60_000);
  // A failed host gets one recovery page, and a cache hit must not reset its health.
  const cachedProbe = await f.service.searchDetailed(request);
  assert.equal(cachedProbe.sources[0].requests.length, 0);
  const freshProbe = await f.service.searchDetailed({...request, query: 'fresh recovery probe', maxPages: 1});
  // Only ESearch is new; the validated first-page EFetch response is still cached.
  assert.equal(freshProbe.sources[0].requests.length, 1);
  const recovered = await f.service.searchDetailed(request);
  assert.equal(recovered.status, 'complete');
  assert.equal(recovered.records.length, 2);
  assert.equal(recovered.sources[0].requests.length, 2);
  assert.equal(recovered.sources[0].pages[0].cache.state, 'hit');
  assert.equal(recovered.sources[0].pages[1].cache.state, 'miss');
  assert.equal(f.used('ncbi'), 10);
});

test('canceling an academic response body releases the stream without a health penalty', async t => {
  let cancelled = false;
  const f = await fixture(t, () => new Response(new ReadableStream({
    start(controller) {controller.enqueue(new TextEncoder().encode('{"results":'));},
    cancel() {cancelled = true;}
  })));
  const controller = new AbortController();
  const pending = f.service.searchDetailed({query: 'cancel body', sources: ['openalex'], limit: 1}, controller.signal);
  while (f.calls.length === 0) await new Promise(resolve => setTimeout(resolve, 2));
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(pending, {name: 'AbortError'});
  assert.equal(cancelled, true);
  assert.equal(f.health.providerSnapshot('openalex', f.config.providers.openalex).health, 'healthy');
});

test('PDF metadata discovery uses shared credentials and budgets while preserving candidate identities', async t => {
  const doi = '10.5555/fixture';
  const f = await fixture(t);
  const calls = [], evidence = [], errors = [];
  const candidates = await api.resolvePdfSources({doi}, new AbortController().signal, {
    academicProviders: f.transport, onResolution: value => evidence.push(value), onProviderError: (...args) => errors.push(args),
    fetch: async (url, init) => {
      calls.push({url, init});
      if (url.hostname === 'api.openalex.org') return Response.json({id: 'https://openalex.org/W123', doi: `https://doi.org/${doi}`,
        best_oa_location: {pdf_url: 'https://repository.example/download/123', is_oa: true, license: 'cc-by', version: 'publishedVersion'}});
      if (url.hostname === 'api.semanticscholar.org') return Response.json({paperId: 'a'.repeat(40), externalIds: {DOI: '10.5555/different'},
        openAccessPdf: {url: 'https://repository.example/wrong.pdf'}});
      return Response.json({resultList: {result: []}});
    }
  });
  assert.deepEqual(candidates.map(item => item.url), ['https://repository.example/download/123']);
  assert.equal(candidates[0].provider, 'openalex');
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), `Bearer ${secret('openalex')}`);
  assert.equal(new Headers(calls[1].init.headers).get('x-api-key'), secret('semantic_scholar'));
  assert.equal(new Headers(calls[2].init.headers).get('x-api-key'), null);
  assert.equal(f.used('openalex'), 0.001);
  assert.equal(f.quota.records().length, 3);
  assert.ok(f.quota.records().every(item => item.requestType === 'paper_acquisition'));
  assert.doesNotMatch(JSON.stringify([candidates, evidence, errors, f.quota.records()]), /SECRET_/u);
});
