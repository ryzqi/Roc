import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import electronPath from 'electron';
import { _electron } from './fixtures/electron.mjs';
import { createSmokeStorageFixture } from '../smoke/lib/storage-fixture.mjs';

test('failed smoke launch restores original encrypted bytes and rejects a foreign profile', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-smoke-storage-failure-'));
  const ciphertext = Buffer.from([0, 127, 255, 10]);
  const secrets = join(directory, 'secrets');
  const fixture = createSmokeStorageFixture({ROC_SMOKE_EPHEMERAL_STORAGE: '1'});
  try {
    await mkdir(secrets);
    await writeFile(join(secrets, 'credential.bin'), ciphertext);
    const launch = {async launch() {
      assert.deepEqual(await readdir(secrets), []);
      throw new Error('fixture_launch_failed');
    }};
    await assert.rejects(fixture.launch(launch, {env: {ROC_SMOKE: '1', ROC_DATA_ROOT: directory}}, directory),
      /fixture_launch_failed/u);
    assert.deepEqual(await readFile(join(secrets, 'credential.bin')), ciphertext);
    assert.deepEqual(await readdir(directory), ['secrets']);
    await assert.rejects(fixture.launch(launch, {env: {ROC_SMOKE: '0', ROC_DATA_ROOT: directory}}, directory),
      /requires_isolated_smoke_profile/u);
    assert.deepEqual(await readFile(join(secrets, 'credential.bin')), ciphertext);
  } finally {await rm(directory, {recursive: true, force: true});}
});

test('explicit smoke storage encrypts, rejects tampering and survives an application restart without a disk key', async () => {
  const system = createSmokeStorageFixture({});
  assert.equal(system.mode, 'system-keychain');
  await system.install({evaluate: () => assert.fail('default storage must remain untouched')}, 'unused');
  const directory = await mkdtemp(join(tmpdir(), 'roc-smoke-storage-'));
  const main = join(directory, 'main.cjs');
  await writeFile(main, `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(directory, 'chromium'))});
globalThis.startupSecretPresent=require('node:fs').existsSync(${JSON.stringify(join(directory, 'secrets', 'credential.bin'))});
app.whenReady().then(()=>new BrowserWindow({show:false}).loadURL('data:text/html,storage-fixture'));`);
  const fixture = createSmokeStorageFixture({ROC_SMOKE_EPHEMERAL_STORAGE: '1'});
  const launch = () => fixture.launch(_electron, {executablePath: electronPath, args: [main],
    env: {...process.env, ROC_SMOKE: '1', ROC_DATA_ROOT: directory}}, directory);
  let app;
  try {
    app = await launch();
    await assert.rejects(fixture.install(app, `${directory}-other`), /requires_isolated_smoke_profile/u);
    await fixture.install(app, directory);
    const stored = await app.evaluate(async ({safeStorage}, root) => {
      const {mkdirSync, writeFileSync} = process.getBuiltinModule('node:fs');
      const plaintext = 'temporary-smoke-credential';
      const encrypted = await safeStorage.encryptStringAsync(plaintext);
      mkdirSync(`${root}/secrets`, {recursive: true});
      writeFileSync(`${root}/secrets/credential.bin`, encrypted, {mode: 0o600});
      const tampered = Buffer.from(encrypted);
      tampered[tampered.length - 1] ^= 1;
      let tamperRejected = false;
      try {await safeStorage.decryptStringAsync(tampered);} catch {tamperRejected = true;}
      return {containsPlaintext: encrypted.includes(plaintext), tamperRejected,
        decrypted: await safeStorage.decryptStringAsync(encrypted)};
    }, directory);
    assert.deepEqual(stored, {containsPlaintext: false, tamperRejected: true,
      decrypted: {result: 'temporary-smoke-credential', shouldReEncrypt: false}});
    await app.close();
    app = await launch();
    await fixture.install(app, directory);
    assert.equal(await app.evaluate(() => globalThis.startupSecretPresent), false,
      'startup must not read fixture credentials through the system Keychain before installation');
    const recovered = await app.evaluate(async ({safeStorage}, root) => {
      const {readFileSync, readdirSync} = process.getBuiltinModule('node:fs');
      return {decrypted: await safeStorage.decryptStringAsync(readFileSync(`${root}/secrets/credential.bin`)),
        files: readdirSync(root).sort()};
    }, directory);
    assert.equal(recovered.decrypted.result, 'temporary-smoke-credential');
    assert.deepEqual(recovered.files, ['chromium', 'main.cjs', 'secrets']);
    await createSmokeStorageFixture({ROC_SMOKE_EPHEMERAL_STORAGE: '1'}).install(app, directory);
    await assert.rejects(app.evaluate(async ({safeStorage}, root) =>
      safeStorage.decryptStringAsync(process.getBuiltinModule('node:fs').readFileSync(`${root}/secrets/credential.bin`)), directory));
  } finally {
    try {await app?.close();} finally {await rm(directory, {recursive: true, force: true});}
  }
});
