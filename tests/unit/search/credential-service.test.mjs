import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {SearchCredentialService} = await importTypeScriptModule('src/main/services/search/credentials/credential-service.ts', {platform: 'node'});
const {SearchConfigService} = await importTypeScriptModule('src/main/services/search/config/search-config-service.ts', {platform: 'node'});
const {SecretService} = await importTypeScriptModule('src/main/services/secret-service.ts', {platform: 'node'});
const {SearchCredentialVault} = await importTypeScriptModule('src/main/services/search/credentials/credential-vault.ts', {platform: 'node'});
const {searchCredentialSavedSchema, searchSettingsSnapshotSchema} = await importTypeScriptModule('src/shared/search.ts', {platform: 'node'});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'roc-search-credentials-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const paths = {configDir: join(root, 'config'), secretsDir: join(root, 'secrets')};
  await mkdir(paths.secretsDir);
  const encryptionKey = randomBytes(32);
  const counts = {encrypt: 0, decrypt: 0};
  const backend = {
    async isEncryptionAvailable() {return true;},
    async encryptString(plaintext) {
      counts.encrypt++;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      const bytes = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
    },
    async decryptString(bytes) {
      counts.decrypt++;
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return {plaintext: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'), shouldReEncrypt: false};
    }
  };
  const create = () => {
    const config = new SearchConfigService(paths);
    const vault = new SearchCredentialVault(new SecretService(paths, backend));
    return {config, vault, service: new SearchCredentialService(config, vault)};
  };
  const instance = create();
  await instance.service.initialize();
  return {...instance, create, paths, counts,
    secretPath: (provider, id) => join(paths.secretsDir, 'search', `search_${provider}_${id}.bin`)};
}

test('concurrent multi-key additions persist all keys with distinct encrypted files and public results', async t => {
  const {service, config, paths} = await fixture(t);
  const plaintexts = Array.from({length: 10}, (_, index) => `private-tavily-key-${index}-abcdef`);
  const saved = await Promise.all(plaintexts.map((plaintext, index) => service.add({providerId: 'tavily', label: `Key ${index}`, plaintext})));
  assert.equal(new Set(saved.map(result => result.credential.id)).size, 10);
  for (const result of saved) searchCredentialSavedSchema.parse(result);
  const document = await config.get();
  assert.equal(document.providers.tavily.credentials.length, 10);
  assert.equal(document.revision, 10);
  assert.equal((await readdir(join(paths.secretsDir, 'search'))).length, 10);
  const snapshot = await service.snapshot();
  searchSettingsSnapshotSchema.parse(snapshot);
  assert.equal(snapshot.config.providers.tavily.credentials.every(key => key.enabled), true);
  for (const value of [saved, snapshot]) {
    const json = JSON.stringify(value);
    assert.equal(json.includes('secretRef'), false);
    for (const plaintext of plaintexts) assert.equal(json.includes(plaintext), false);
  }
  const persisted = await readFile(join(paths.configDir, 'search-config.json'), 'utf8');
  for (const plaintext of plaintexts) assert.equal(persisted.includes(plaintext), false);
});

test('deleting one credential preserves others and survives config and vault restart', async t => {
  const {service, config, create, vault} = await fixture(t);
  const first = await service.add({providerId: 'tavily', label: 'Primary', plaintext: 'secret-primary-1234'});
  const second = await service.add({providerId: 'tavily', label: 'Backup', plaintext: 'secret-backup-5678'});
  const refs = (await config.get()).providers.tavily.credentials.map(key => key.secretRef);
  await service.remove({providerId: 'tavily', credentialId: first.credential.id});
  assert.equal(vault.has(refs[0]), false);
  assert.equal(vault.has(refs[1]), true);
  const restarted = create();
  await restarted.service.initialize();
  assert.equal(await restarted.service.read('tavily', second.credential.id), 'secret-backup-5678');
  assert.deepEqual((await restarted.service.snapshot()).config.providers.tavily.credentials.map(key => key.id), [second.credential.id]);
  await assert.rejects(restarted.service.read('tavily', first.credential.id), {code: 'search_credential_missing'});
  await assert.rejects(restarted.service.remove({providerId: 'firecrawl', credentialId: second.credential.id}), {code: 'search_credential_missing'});
  assert.equal(await restarted.service.read('tavily', second.credential.id), 'secret-backup-5678');
});

for (const providerId of ['openalex', 'semantic_scholar', 'ncbi']) {
  test(`${providerId} replacement starts disabled and activation requires releasing the existing key`, async t => {
    const {service} = await fixture(t);
    const old = await service.add({providerId, label: 'Old', plaintext: 'secret-old-1234'});
    const replacement = await service.add({providerId, label: 'Replacement', plaintext: 'secret-new-5678'});
    assert.equal(old.credential.enabled, true);
    assert.equal(replacement.credential.enabled, false);
    await assert.rejects(service.enable({providerId, credentialId: replacement.credential.id, enabled: true}), {code: 'search_active_key_limit'});
    await assert.rejects(service.read(providerId, replacement.credential.id), {code: 'search_credential_disabled'});
    assert.equal(await service.readForTest(providerId, replacement.credential.id), 'secret-new-5678');
    assert.equal((await service.snapshot()).config.providers[providerId].credentials[1].enabled, false);
    await service.enable({providerId, credentialId: old.credential.id, enabled: false});
    const enabled = await service.enable({providerId, credentialId: replacement.credential.id, enabled: true});
    assert.equal(enabled.credential.enabled, true);
    assert.equal(await service.read(providerId, replacement.credential.id), 'secret-new-5678');
    await assert.rejects(service.read(providerId, old.credential.id), {code: 'search_credential_disabled'});
  });
}

test('rename and enable mutate metadata only and validation cannot echo secret input', async t => {
  const {service, secretPath} = await fixture(t);
  const added = await service.add({providerId: 'firecrawl', label: 'Before', plaintext: 'private-key-1234'});
  const credentialId = added.credential.id;
  const ciphertext = await readFile(secretPath('firecrawl', credentialId));
  const renamed = await service.rename({providerId: 'firecrawl', credentialId, label: '  After  '});
  assert.equal(renamed.credential.label, 'After');
  await service.enable({providerId: 'firecrawl', credentialId, enabled: false});
  await assert.rejects(service.read('firecrawl', credentialId), {code: 'search_credential_disabled'});
  await service.enable({providerId: 'firecrawl', credentialId, enabled: true});
  assert.deepEqual(await readFile(secretPath('firecrawl', credentialId)), ciphertext);
  assert.equal(await service.read('firecrawl', credentialId), 'private-key-1234');
  await assert.rejects(service.add({providerId: 'firecrawl', label: '', plaintext: 'sensitive-invalid-request'}), error => {
    assert.equal(error.code, 'search_credential_request_invalid');
    assert.equal(String(error.stack).includes('sensitive-invalid-request'), false);
    return true;
  });
  await assert.rejects(service.rename({providerId: 'firecrawl', credentialId, label: 'After', secretRef: 'injected'}), {code: 'search_credential_request_invalid'});
  await assert.rejects(service.add({providerId: 'crossref', label: 'Unsupported', plaintext: 'private'}), {code: 'search_credential_not_supported'});
});

test('corrupt ciphertext isolates failure to one credential while configuration remains usable', async t => {
  const {service, secretPath, create} = await fixture(t);
  const broken = await service.add({providerId: 'tavily', label: 'Damaged', plaintext: 'broken-secret-1234'});
  const valid = await service.add({providerId: 'tavily', label: 'Intact', plaintext: 'intact-secret-5678'});
  await writeFile(secretPath('tavily', broken.credential.id), randomBytes(64));
  const restarted = create();
  await restarted.service.initialize();
  await assert.rejects(restarted.service.read('tavily', broken.credential.id), {code: 'search_credential_unavailable'});
  assert.equal(await restarted.service.read('tavily', valid.credential.id), 'intact-secret-5678');
  assert.equal((await restarted.service.snapshot()).config.providers.tavily.credentials.length, 2);
  await restarted.service.remove({providerId: 'tavily', credentialId: broken.credential.id});
  assert.equal(await restarted.service.read('tavily', valid.credential.id), 'intact-secret-5678');
});

test('save does not validate credentials against providers, decrypt keys, or make network requests', async t => {
  const {service, counts} = await fixture(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => {throw new Error('Unexpected network request during credential save.');});
  const saved = await service.add({providerId: 'tavily', label: 'Unverified', plaintext: 'short'});
  assert.equal(saved.credential.masked, '••••');
  await service.snapshot();
  await service.rename({providerId: 'tavily', credentialId: saved.credential.id, label: 'Still unverified'});
  assert.equal(counts.encrypt, 1);
  assert.equal(counts.decrypt, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('startup removes orphan ciphertext only after successful strict configuration validation', async t => {
  const {service, config, vault, paths, create} = await fixture(t);
  const added = await service.add({providerId: 'tavily', label: 'Retained', plaintext: 'private-active-key'});
  const orphan = `search_tavily_${randomUUID()}`;
  await vault.set(orphan, 'private-orphan-key');
  const path = join(paths.configDir, 'search-config.json');
  const before = await readFile(path);
  await writeFile(path, '{invalid');
  await assert.rejects(create().service.initialize(), {code: 'search_config_invalid'});
  assert.equal(vault.has(orphan), true);
  await writeFile(path, before);
  await create().service.initialize();
  assert.equal(vault.has(orphan), false);
  assert.equal((await config.get()).providers.tavily.credentials[0].id, added.credential.id);
  assert.equal(await service.read('tavily', added.credential.id), 'private-active-key');
});
