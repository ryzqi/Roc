import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

test('public capture bundle preserves academic error identity, four accounted HTTP receipts and account cooldown', async t => {
  await mkdir('.runtime', {recursive: true});
  const root = await mkdtemp(join(process.cwd(), '.runtime/capture-runtime-'));
  let platform, search;
  try {
    const runtime = await importTypeScriptModule('scripts/lib/literature-capture-runtime.ts', {
      platform: 'node', tempDir: root
    });
    const paths = {configDir: join(root, 'config'), secretsDir: join(root, 'secrets')};
    await mkdir(paths.secretsDir);
    const secrets = new runtime.SecretService(paths, {
      async isEncryptionAvailable() {return false;},
      async encryptString() {throw new Error('public_capture_credentials_disabled');},
      async decryptString() {throw new Error('public_capture_credentials_disabled');}
    });
    const requests = [], events = [], waits = [];
    let timestamp = Date.now();
    t.mock.method(Date, 'now', () => timestamp);
    const fetchImpl = async (url, init) => {
      requests.push({url, init});
      assert.equal(new URL(url).origin, 'https://api.openalex.org');
      assert.equal(new Headers(init.headers).has('authorization'), false);
      return new Response('limited', {status: 429, headers: {'retry-after': '120'}});
    };
    platform = new runtime.SearchPlatform(paths, secrets, {fetchImpl, onEvent: event => {events.push(event);}});
    t.mock.method(platform.executor, 'wait', async milliseconds => {waits.push(milliseconds); timestamp += milliseconds;});
    await platform.initialize();
    search = new runtime.LiteratureSearchService(fetchImpl, undefined, platform.academicProviders);
    const result = await search.searchDetailed({query: 'capture error identity', sources: ['openalex'], limit: 1});
    assert.equal(result.status, 'failed');
    assert.equal(result.sources[0].errorCode, 'literature_provider_rate_limited');
    assert.equal(result.sources[0].retryAfterMs, 120_000);
    assert.deepEqual(result.sources[0].requests.map(receipt => [receipt.status, receipt.errorCode]),
      Array.from({length: 4}, () => [429, 'literature_provider_http_429']));
    assert.equal(requests.length, 4);
    assert.deepEqual(waits, [120_000, 120_000, 120_000]);
    const state = (await platform.status()).providers.find(provider => provider.providerId === 'openalex');
    assert.equal(state.health, 'cooldown');
    assert.equal(platform.quota.records().length, 4);
    assert.equal(platform.quota.records().every(record => record.completedAt !== null && record.success === false), true);
    assert.equal(events.filter(event => event.type === 'search.provider.failed' && event.code === 'account_rate_limited').length, 4);

    const failures = [];
    await runtime.resolvePdfSources({openAlexId: 'W1'}, new AbortController().signal, {
      fetch: fetchImpl, academicProviders: platform.academicProviders,
      onProviderError: (provider, error) => failures.push({provider, code: error.code})
    });
    assert.deepEqual(failures, [{provider: 'openalex', code: 'search_provider_cooldown'}]);
    assert.equal(requests.length, 4, 'PDF metadata shares the same account cooldown');
    assert.equal(platform.quota.records().length, 4, 'blocked requests do not consume another budget reservation');
  } finally {
    await search?.shutdown();
    await platform?.shutdown();
    await rm(root, {recursive: true, force: true});
  }
});
