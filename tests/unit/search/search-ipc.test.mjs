import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const options = {platform: 'node'};
const {SearchPlatform} = await importTypeScriptModule('src/main/services/search/index.ts', options);
const {SecretService} = await importTypeScriptModule('src/main/services/secret-service.ts', options);
const {registerSearchIpc} = await importTypeScriptModule('src/main/ipc/search-ipc.ts', options);
const {executeIpcRequest} = await importTypeScriptModule('src/main/ipc/ipc-common.ts', options);

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'roc-search-ipc-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const paths = {configDir: join(root, 'config'), secretsDir: join(root, 'secrets')};
  await mkdir(paths.secretsDir);
  const secret = new SecretService(paths, {
    isEncryptionAvailable: async () => true,
    encryptString: async text => Buffer.from(text),
    decryptString: async bytes => ({plaintext: bytes.toString(), shouldReEncrypt: false})
  });
  const platform = new SearchPlatform(paths, secret, options);
  await platform.initialize();
  const handlers = new Map(); const opened = [];
  registerSearchIpc((channel, handler) => handlers.set(channel, handler), platform, async url => opened.push(url));
  const invoke = (suffix, ...args) => {
    const channel = `roc:search:${suffix}`;
    assert(handlers.has(channel));
    return executeIpcRequest(channel, {}, args, handlers.get(channel));
  };
  return {invoke, platform, opened};
}

test('search IPC round trip exposes public metadata and independent account usage', async t => {
  const {invoke} = await fixture(t);
  const added = await invoke('credentials:add', {providerId: 'tavily', label: 'Primary', plaintext: 'fixture-secret-1234'});
  assert.equal(added.ok, true);
  const snapshot = await invoke('settings:get');
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.data.config.providers.tavily.credentials.length, 1);
  assert(!JSON.stringify(snapshot).includes('secretRef'));
  assert(!JSON.stringify(snapshot).includes('fixture-secret'));
  const status = await invoke('status:get');
  assert.equal(status.ok, true);
  assert.equal(status.data.providers.find(row => row.providerId === 'tavily').credentials[0].status, 'untested');
  const usage = await invoke('usage:get');
  assert.equal(usage.ok, true);
  assert.equal(usage.data.providers.find(row => row.providerId === 'tavily').providerConfirmedRemaining, null);
  const saved = await invoke('settings:save', {revision: snapshot.data.config.revision,
    providers: {tavily: {priority: 42}}});
  assert.equal(saved.ok, true);
  assert.equal(saved.data.config.providers.tavily.credentials.length, 1);
});

test('untrusted secret references and arbitrary external links never reach handlers', async t => {
  const {invoke, opened} = await fixture(t);
  const secret = 'secret-that-must-not-be-logged';
  const response = await invoke('credentials:add', {providerId: 'tavily', label: 'Primary', plaintext: secret,
    [secret]: true});
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'search_ipc_contract_invalid');
  assert(!JSON.stringify(response).includes(secret));
  assert.equal((await invoke('settings:save', {revision: 0, providers: {tavily: {credentials: []}}})).ok, false);
  assert.equal((await invoke('key-page:open', {providerId: 'tavily', kind: 'key', url: 'https://attacker.example'})).ok, false);
  assert.deepEqual(opened, []);
  assert.equal((await invoke('key-page:open', {providerId: 'tavily', kind: 'key'})).ok, true);
  assert.deepEqual(opened, ['https://app.tavily.com/home']);
});

test('explicit IPC key test charges one request and can test a disabled replacement without enabling it', async t => {
  const requests = [];
  const {invoke, platform} = await fixture(t, {fetchImpl: async (url, init) => {
    requests.push({url: String(url), init});
    return new Response(JSON.stringify({results: [{title: 'Connection test', url: 'https://example.com/', content: 'Fixture'}],
      usage: {credits: 1}}), {headers: {'content-type': 'application/json'}});
  }});
  const added = await invoke('credentials:add', {providerId: 'tavily', label: 'Replacement', plaintext: 'fixture-connection-key'});
  const credentialId = added.data.credential.id;
  await invoke('credentials:enable', {providerId: 'tavily', credentialId, enabled: false});
  assert.equal(requests.length, 0);
  const result = await invoke('credentials:test', {providerId: 'tavily', credentialId});
  assert.equal(result.ok, true);
  assert.equal(result.data.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.tavily.com/search');
  assert.equal((await invoke('settings:get')).data.config.providers.tavily.credentials[0].enabled, false);
  assert.equal((await invoke('usage:get')).data.providers.find(row => row.providerId === 'tavily').estimatedUsed, 1);
  assert.equal(JSON.stringify(result).includes('fixture-connection-key'), false);
  assert.equal(platform.quota.records('tavily')[0].requestType, 'credential_test');
});

test('account recovery IPC requires explicit confirmation and never resets local usage', async t => {
  let requests = 0;
  const {invoke, platform} = await fixture(t, {fetchImpl: async () => {
    requests++;
    return requests === 1 ? new Response('{}', {status: 432}) :
      new Response(JSON.stringify({results: [], usage: {credits: 1}}), {headers: {'content-type': 'application/json'}});
  }});
  const added = await invoke('credentials:add', {providerId: 'tavily', label: 'Primary', plaintext: 'fixture-key'});
  const credentialId = added.data.credential.id;
  assert.equal((await invoke('credentials:test', {providerId: 'tavily', credentialId})).data.code, 'account_quota_exhausted');
  assert.equal((await invoke('providers:recover', {providerId: 'tavily', credentialId})).ok, false);
  assert.equal((await invoke('credentials:test', {providerId: 'tavily', credentialId})).data.ok, false);
  assert.equal(requests, 1);
  const recovered = await invoke('providers:recover', {providerId: 'tavily', credentialId, confirmedProviderReset: true});
  assert.equal(recovered.data.ok, true);
  assert.equal(requests, 2);
  assert.equal((await platform.usage()).providers.find(row => row.providerId === 'tavily').estimatedUsed, 2);
  const metrics = await invoke('metrics:get');
  assert.equal(metrics.ok, true);
  assert.equal(metrics.data.providers.find(row => row.providerId === 'tavily').requestCount, 2);
  assert.equal(JSON.stringify(metrics).includes('fixture-key'), false);
});


test('key priority mutation validates input and changes scheduler order without replacing secrets', async t => {
  const {invoke, platform} = await fixture(t);
  const first = (await invoke('credentials:add', {providerId: 'tavily', label: 'First', plaintext: 'first-fixture-key'})).data.credential;
  const second = (await invoke('credentials:add', {providerId: 'tavily', label: 'Second', plaintext: 'second-fixture-key'})).data.credential;
  const request = {providerId: 'tavily', credentialId: second.id, priority: 0};
  for (const priority of [-1, 1001, 1.5, '0']) {
    assert.equal((await invoke('credentials:prioritize', {...request, priority})).ok, false);
  }
  assert.equal((await invoke('credentials:prioritize', {...request, secretRef: 'foreign'})).ok, false);
  assert.equal((await invoke('credentials:prioritize', {...request, providerId: 'firecrawl'})).ok, false);
  assert.equal((await invoke('credentials:prioritize', {...request, credentialId: first.id, priority: 5})).ok, true);
  assert.equal((await invoke('credentials:prioritize', request)).ok, true);
  const before = (await invoke('settings:get')).data.config;
  assert.equal((await invoke('settings:save', {revision: before.revision, providers: {tavily: {rotation: 'priority'}}})).ok, true);
  const config = await platform.config.get();
  assert.equal(platform.scheduler.select('tavily', config.providers.tavily).credential.id, second.id);
  assert.equal(config.providers.tavily.credentials.length, 2);
  const snapshot = JSON.stringify((await invoke('settings:get')).data);
  assert(!snapshot.includes('fixture-key'));
  assert(!snapshot.includes('secretRef'));
});
