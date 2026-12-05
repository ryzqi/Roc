import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { importTypeScriptModule } from '../../../scripts/lib/bundle-ts.mjs';

const { SecretService } = await importTypeScriptModule('src/main/services/secret-service.ts', { platform: 'node' });
const { SearchCredentialVault } = await importTypeScriptModule(
  'src/main/services/search/credentials/credential-vault.ts', { platform: 'node' }
);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'roc-search-vault-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const state = { version: 1, rotate: false, gate: null, encryptGate: null, fail: null, calls: 0 };
  const backend = {
    async isEncryptionAvailable() { return true; },
    async encryptString(plaintext) {
      state.calls += 1;
      if (state.encryptGate) await state.encryptGate.promise;
      if (state.fail) throw state.fail;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([Buffer.from([state.version]), iv, cipher.getAuthTag(), ciphertext]);
    },
    async decryptString(ciphertext) {
      if (state.gate) await state.gate.promise;
      const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(1, 13));
      decipher.setAuthTag(ciphertext.subarray(13, 29));
      const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(29)), decipher.final()]).toString('utf8');
      return { plaintext, shouldReEncrypt: state.rotate };
    }
  };
  const service = new SecretService({ secretsDir: dir }, backend);
  return { dir, state, backend, service, vault: new SearchCredentialVault(service),
    path: id => join(dir, 'search', `${id}.bin`) };
}

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return { promise, resolve };
}

const id = provider => `search_${provider}_${randomUUID()}`;

test('two Tavily keys encrypt independently, survive restart, and delete independently', async t => {
  const { dir, backend, vault, path } = fixture(t);
  const a = id('tavily');
  const b = id('tavily');
  await vault.set(a, 'secret-key-alpha');
  await vault.set(b, 'secret-key-beta');
  for (const keyId of [a, b]) {
    assert.equal(statSync(path(keyId)).mode & 0o777, 0o600);
    assert.equal(readFileSync(path(keyId)).includes(Buffer.from('secret-key')), false);
  }
  assert.equal(statSync(join(dir, 'search')).mode & 0o777, 0o700);
  const restarted = new SearchCredentialVault(new SecretService({ secretsDir: dir }, backend));
  assert.equal(await restarted.get(a), 'secret-key-alpha');
  assert.equal(await restarted.get(b), 'secret-key-beta');
  await restarted.clear(a);
  assert.equal(restarted.has(a), false);
  assert.equal(restarted.has(b), true);
  assert.equal(await restarted.get(b), 'secret-key-beta');
  await assert.rejects(restarted.get(a), { code: 'search_credential_unavailable' });
});

test('damaged ciphertext affects only the corresponding key', async t => {
  const { vault, path } = fixture(t);
  const a = id('tavily');
  const b = id('firecrawl');
  await vault.set(a, 'alpha');
  await vault.set(b, 'beta');
  writeFileSync(path(a), randomBytes(64));
  await assert.rejects(vault.get(a), { code: 'search_credential_unavailable' });
  assert.equal(await vault.get(b), 'beta');
});

test('model credential names cannot collide with the search namespace', async t => {
  const { service, vault, dir } = fixture(t);
  const a = id('tavily');
  await service.setProviderSecret(a, 'model-secret');
  await vault.set(a, 'search-secret');
  assert.equal(await service.getProviderSecret(a), 'model-secret');
  assert.equal(await vault.get(a), 'search-secret');
  await vault.clear(a);
  assert.equal(await service.getProviderSecret(a), 'model-secret');
  assert.equal(statSync(join(dir, `${a}.bin`)).mode & 0o777, 0o600);
});

for (const action of ['replace', 'clear']) {
  for (const gateName of ['gate', 'encryptGate']) {
    test(`system key rotation cannot undo ${action} while ${gateName} is pending`, async t => {
      const { vault, state, dir, path } = fixture(t);
      const a = id('tavily');
      await vault.set(a, 'old-secret');
      state.rotate = true;
      state.version = 2;
      const gate = deferred();
      state[gateName] = gate;
      const reading = vault.get(a);
      await new Promise(resolve => setImmediate(resolve));
      state[gateName] = null;
      try {
        if (action === 'replace') await vault.set(a, 'new-secret');
        else await vault.clear(a);
      } finally { gate.resolve(); }
      assert.equal(await reading, 'old-secret');
      if (action === 'replace') assert.equal(await vault.get(a), 'new-secret');
      else assert.equal(existsSync(path(a)), false);
      assert.equal(readdirSync(join(dir, 'search')).some(name => /\.(writing|rotating)$/.test(name)), false);
    });
  }
}

test('rotation writes new ciphertext with private permissions', async t => {
  const { vault, state, path } = fixture(t);
  const a = id('tavily');
  await vault.set(a, 'old-secret');
  const previous = readFileSync(path(a));
  state.rotate = true;
  state.version = 2;
  assert.equal(await vault.get(a), 'old-secret');
  assert.equal(readFileSync(path(a))[0], 2);
  assert.notDeepEqual(readFileSync(path(a)), previous);
  assert.equal(statSync(path(a)).mode & 0o777, 0o600);
});

test('backend failure is sanitized and preserves previous ciphertext', async t => {
  const { vault, state, path } = fixture(t);
  const a = id('tavily');
  await vault.set(a, 'old-secret');
  const previous = readFileSync(path(a));
  state.fail = new Error('backend leaked secret-key-alpha');
  await assert.rejects(vault.set(a, 'secret-key-alpha'), error => {
    assert.equal(error.code, 'search_secret_write_failed');
    assert.equal(String(error.stack).includes('secret-key-alpha'), false);
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.deepEqual(readFileSync(path(a)), previous);
  state.rotate = true;
  assert.equal(await vault.get(a), 'old-secret');
  assert.deepEqual(readFileSync(path(a)), previous);
});

test('clear wins over a pending encryption write without resurrecting the key', async t => {
  const { vault, state } = fixture(t);
  const a = id('tavily');
  const gate = deferred();
  state.encryptGate = gate;
  const writing = vault.set(a, 'new-secret');
  const rejected = assert.rejects(writing, { code: 'search_secret_write_superseded' });
  await new Promise(resolve => setImmediate(resolve));
  await vault.clear(a);
  gate.resolve();
  await rejected;
  assert.equal(vault.has(a), false);
});

test('orphan cleanup preserves active keys, model keys, and unrelated files', async t => {
  const { vault, service, dir, path } = fixture(t);
  const a = id('tavily');
  const b = id('firecrawl');
  await vault.set(a, 'active');
  await vault.set(b, 'orphan');
  await service.setProviderSecret(b, 'model');
  writeFileSync(join(dir, 'search', 'other-service.bin'), 'unrelated');
  await assert.rejects(vault.cleanupOrphans([a, '../invalid']), { code: 'search_credential_id_invalid' });
  assert.equal(existsSync(path(b)), true, 'all active references must validate before any deletion');
  await vault.cleanupOrphans([a]);
  assert.equal(await vault.get(a), 'active');
  assert.equal(vault.has(b), false);
  assert.equal(await service.getProviderSecret(b), 'model');
  assert.equal(readFileSync(join(dir, 'search', 'other-service.bin'), 'utf8'), 'unrelated');
});

test('invalid identifiers never escape the search directory', async t => {
  const { vault } = fixture(t);
  for (const value of ['../model', '/tmp/key', 'tavily', 'search_tavily_invalid', 'search_tavily_../../model']) {
    await assert.rejects(vault.set(value, 'secret'), { code: 'search_credential_id_invalid' });
    await assert.rejects(vault.get(value), { code: 'search_credential_id_invalid' });
    await assert.rejects(vault.clear(value), { code: 'search_credential_id_invalid' });
    assert.equal(vault.has(value), false);
  }
});
