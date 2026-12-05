import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {access, mkdtemp, readFile, readdir, realpath, rm, stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {_electron} from '@playwright/test';
import {discoverFulltextElectron, isolatedElectronExecutable, signIsolatedElectron} from './verify-agent-literature-fulltext.mjs';
import {closeBenchmarkElectron, launchBenchmarkElectron, withBenchmarkTimeout} from './performance/electron-lifecycle.mjs';

// Native main-process acceptance. No provider requests, renderer, real Roc data
// root, plaintext fixture files or retained reports are involved.
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert.equal(process.platform, 'darwin', 'This verification requires native macOS Electron safeStorage.');
assert.equal(process.argv.length, 2, 'Usage: node scripts/verify-search-credentials.mjs');
const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-search-credentials-')));
const dataRoot = join(root, 'data');
const profile = join(root, 'electron-profile');
const entry = join(root, 'main.cjs');
const secrets = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
let application;
let verifiedElectronVersion;

try {
  await build({
    stdin: {resolveDir: repositoryRoot, loader: 'ts', sourcefile: 'search-credentials-native.ts', contents: `
      import {app} from 'electron';
      import {mkdirSync} from 'node:fs';
      import {join} from 'node:path';
      import {createElectronSafeStorageBackend} from './src/main/electron-runtime-adapters';
      import {RocPaths} from './src/main/services/paths';
      import {SecretService} from './src/main/services/secret-service';
      import {SearchConfigService} from './src/main/services/search/config/search-config-service';
      import {SearchCredentialVault} from './src/main/services/search/credentials/credential-vault';
      import {SearchCredentialService} from './src/main/services/search/credentials/credential-service';
      const profile = ${JSON.stringify(profile)};
      mkdirSync(profile, {recursive: true});
      app.setPath('userData', profile);
      app.setPath('sessionData', profile);
      app.setAppLogsPath(join(profile, 'logs'));
      app.on('window-all-closed', () => {});
      globalThis.__searchCredentialReady = app.whenReady().then(async () => {
        app.dock?.hide();
        const backend = createElectronSafeStorageBackend();
        if (!await backend.isEncryptionAvailable()) throw new Error('native_safe_storage_unavailable');
        const paths = new RocPaths(${JSON.stringify(dataRoot)});
        paths.ensureTree();
        const credentials = new SearchCredentialService(new SearchConfigService(paths),
          new SearchCredentialVault(new SecretService(paths, backend)));
        await credentials.initialize();
        globalThis.__searchCredentials = credentials;
        return {pid: process.pid, electron: process.versions.electron, userData: app.getPath('userData')};
      });
      // Evaluation below observes readiness failures without printing exception inputs.
      globalThis.__searchCredentialReady.catch(() => {});
    `},
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'],
    outfile: entry, logLevel: 'silent'
  });

  const env = {...process.env, ROC_DATA_ROOT: dataRoot};
  for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ROC_SMOKE', 'ROC_SMOKE_API_KEY']) delete env[name];
  const discoveryEnv = {...process.env};
  if (process.env.ROC_SEARCH_ELECTRON_PATH) discoveryEnv.ROC_FULLTEXT_ELECTRON_PATH = process.env.ROC_SEARCH_ELECTRON_PATH;
  let runtime = await discoverFulltextElectron(discoveryEnv);
  assert(runtime.available, 'Native Electron executable is unavailable.');
  let executablePath;
  const prepareExecutable = async () => {
    executablePath = await isolatedElectronExecutable(runtime, root, entry, true);
    if (runtime.packagedAppPath) await signIsolatedElectron(executablePath, root);
  };
  const launch = async () => {
    const launched = await launchBenchmarkElectron(_electron,
      {executablePath, args: [entry, `--user-data-dir=${profile}`], env},
      async app => {
        const ready = await app.evaluate(async () => await globalThis.__searchCredentialReady);
        assert(ready.electron, 'Verification must execute in the native Electron main process.');
        assert.equal(ready.userData, profile, 'Electron must use the isolated profile.');
        return ready;
      });
    application = launched.app;
    return launched.value;
  };
  const evaluate = (callback, argument) => withBenchmarkTimeout('credential-operation',
    () => application.evaluate(callback, argument), 20_000);
  const close = async () => {
    await closeBenchmarkElectron(application);
    application = undefined;
  };
  await prepareExecutable();
  let before;
  try { before = await launch(); }
  catch (error) {
    // Installed Electron can be unavailable on the host. Copy only the packaged
    // runtime into a disposable signed bundle; never execute Roc's app.asar.
    if (runtime.packagedAppPath || process.env.ROC_SEARCH_ELECTRON_PATH || process.env.ELECTRON_EXECUTABLE_PATH) throw error;
    const packagedExecutable = join(repositoryRoot, 'release', 'mac-arm64', 'Roc.app', 'Contents', 'MacOS', 'Roc');
    await access(packagedExecutable, constants.X_OK);
    runtime = await discoverFulltextElectron({...discoveryEnv, ROC_FULLTEXT_ELECTRON_PATH: packagedExecutable});
    await prepareExecutable();
    before = await launch();
  }
  const added = await evaluate(async (_electron, values) => {
    const service = globalThis.__searchCredentials;
    const first = await service.add({providerId: 'tavily', label: 'Native key A', plaintext: values[0]});
    const second = await service.add({providerId: 'tavily', label: 'Native key B', plaintext: values[1]});
    return {first, second, snapshot: await service.snapshot()};
  }, secrets);
  assert.equal(added.first.saved, true);
  assert.equal(added.second.saved, true);
  const ids = [added.first.credential.id, added.second.credential.id];
  assert.notEqual(ids[0], ids[1], 'The two credentials must have independent identities.');
  assert.equal(added.snapshot.config.providers.tavily.credentials.length, 2);
  const directory = join(dataRoot, 'secrets', 'search');
  const files = ids.map(id => `search_tavily_${id}.bin`);
  assert.deepEqual((await readdir(directory)).sort(), [...files].sort());
  const configText = await readFile(join(dataRoot, 'config', 'search-config.json'), 'utf8');
  for (const secret of secrets) {
    assert(!configText.includes(secret), 'Configuration must not contain plaintext.');
    assert(!JSON.stringify(added).includes(secret), 'Public credential metadata must not contain plaintext.');
  }
  for (const file of files) {
    const path = join(directory, file), bytes = await readFile(path);
    assert.equal((await stat(path)).mode & 0o777, 0o600, 'Each ciphertext file must have mode 0600.');
    assert(bytes.length > 0, 'Ciphertext must not be empty.');
    for (const secret of secrets) assert(!bytes.includes(Buffer.from(secret)), 'Ciphertext must not contain plaintext.');
  }
  await close();
  const after = await launch();
  assert.notEqual(after.pid, before.pid, 'Restart must use a fresh Electron main process.');
  const restored = await evaluate(async (_electron, {ids, values}) => {
    const service = globalThis.__searchCredentials;
    return {matches: await Promise.all(ids.map(async (id, index) => await service.read('tavily', id) === values[index])),
      count: (await service.snapshot()).config.providers.tavily.credentials.length};
  }, {ids, values: secrets});
  assert.deepEqual(restored, {matches: [true, true], count: 2}, 'Both credentials must decrypt after restart.');
  const remainingCiphertext = await readFile(join(directory, files[1]));
  const removed = await evaluate(async (_electron, {ids, remaining}) => {
    const service = globalThis.__searchCredentials;
    await service.remove({providerId: 'tavily', credentialId: ids[0]});
    let deletedUnavailable = false;
    try { await service.read('tavily', ids[0]); } catch (error) { deletedUnavailable = error.code === 'search_credential_missing'; }
    return {deletedUnavailable, remainingMatches: await service.read('tavily', ids[1]) === remaining,
      ids: (await service.snapshot()).config.providers.tavily.credentials.map(item => item.id)};
  }, {ids, remaining: secrets[1]});
  assert.deepEqual(removed, {deletedUnavailable: true, remainingMatches: true, ids: [ids[1]]});
  assert.deepEqual(await readdir(directory), [files[1]]);
  assert((await readFile(join(directory, files[1]))).equals(remainingCiphertext), 'Deleting one key must preserve the other ciphertext.');
  await close();
  verifiedElectronVersion = after.electron;
} finally {
  try { if (application) await closeBenchmarkElectron(application); }
  finally { await rm(root, {recursive: true, force: true}); }
}
console.log(`Verified passing: native macOS Electron ${verifiedElectronVersion} safeStorage; two independent keys; 0600 ciphertext; no plaintext in config or ciphertext; fresh-process decryption; isolated deletion; temporary data cleaned.`);
