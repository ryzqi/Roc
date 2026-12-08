import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  createPackagingEnvironment,
  verifyWorkspaceBetterSqlite3
} from '../../scripts/lib/native-packaging.mjs';

const execute = promisify(execFile);

async function runtimeRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'roc-native-packaging-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    for (const socket of sockets) socket.destroy();
    server.close(resolve);
  }));
  return server.address().port;
}

test('packaging fetch reaches Electron downloads through an environment proxy', async t => {
  const root = await runtimeRoot(t);
  const payload = 'electron-download-through-proxy';
  let proxyRequests = 0;
  const proxy = createServer((_request, response) => {
    proxyRequests += 1;
    response.end(payload);
  });
  proxy.on('connect', (_request, socket) => {
    proxyRequests += 1;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => {
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(payload)}\r\nConnection: close\r\n\r\n${payload}`);
    });
    socket.on('error', () => socket.destroy());
  });
  const proxyUrl = `http://127.0.0.1:${await listen(t, proxy)}`;
  const env = createPackagingEnvironment({
    ROC_PACKAGING_RUNTIME_DIR: root,
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    NO_PROXY: ''
  });
  const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', `
    const response = await fetch('http://electron-download.invalid/electron.zip', {
      signal: AbortSignal.timeout(3000)
    });
    process.stdout.write(await response.text());
  `], { env, timeout: 5000 });
  assert.equal(stdout, payload);
  assert.ok(proxyRequests > 0, 'The download must pass through the configured proxy.');
  assert.equal(env.ELECTRON_GET_USE_PROXY, '1');
  assert.equal(env.electron_config_cache, join(root, 'electron-cache'));
  assert.equal((await stat(env.electron_config_cache)).isDirectory(), true);
});

test('packaging preserves explicit proxy and Electron installer cache settings', async t => {
  const root = await runtimeRoot(t);
  const cache = join(root, 'custom-electron-cache');
  const env = createPackagingEnvironment({
    ROC_PACKAGING_RUNTIME_DIR: root,
    NODE_USE_ENV_PROXY: '0',
    ELECTRON_GET_USE_PROXY: '',
    electron_config_cache: cache
  });
  assert.equal(env.NODE_USE_ENV_PROXY, '0');
  assert.equal(env.ELECTRON_GET_USE_PROXY, '');
  assert.equal(env.electron_config_cache, cache);
});

test('standalone SQLite verification passes the installer environment and still rejects failures', () => {
  let called = false;
  assert.throws(() => verifyWorkspaceBetterSqlite3({
    run(command, args, options) {
      called = true;
      assert.equal(command, 'pnpm');
      assert.deepEqual(args.slice(0, 2), ['exec', 'electron']);
      assert.equal(options.cwd, process.cwd());
      assert.equal(options.env.NODE_USE_ENV_PROXY, process.env.NODE_USE_ENV_PROXY ?? '1');
      assert.equal(options.env.ELECTRON_GET_USE_PROXY, process.env.ELECTRON_GET_USE_PROXY ?? '1');
      assert.equal(options.env.electron_config_cache, process.env.electron_config_cache ?? options.env.ELECTRON_CACHE);
      return 1;
    }
  }), /Electron verify failed for workspace-better-sqlite3.*exit code 1/u);
  assert.equal(called, true);
});
