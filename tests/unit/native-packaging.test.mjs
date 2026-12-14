import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  createPackagingEnvironment,
  findLanggraphSdkPackageRoots,
  hasBundledPnpmRelativeImports,
  rewriteBundledPnpmRelativeImports,
  sanitizeLanggraphSdkForPackaging,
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

test('locked LangGraph SDK 1.17.1 imports are repaired without rewriting data or comments', () => {
  const retry = '../node_modules/.pnpm/p-retry@7.1.1/node_modules/p-retry/index.js';
  const queue = '../node_modules/.pnpm/p-queue@9.1.0/node_modules/p-queue/dist/index.cjs';
  const literal = `from "${retry}"`;
  const source = `// ${literal}\nconst text = ${JSON.stringify(literal)};\n` +
    `import retry from '${retry}';\nconst queue = require('${queue}');\n`;
  const rewritten = rewriteBundledPnpmRelativeImports(source);
  assert.equal(rewritten, `// ${literal}\nconst text = ${JSON.stringify(literal)};\n` +
    'import retry from "p-retry";\nconst queue = require("p-queue");\n');
  assert.equal(hasBundledPnpmRelativeImports(source), true);
  assert.equal(hasBundledPnpmRelativeImports(rewritten), false);
  assert.equal(rewriteBundledPnpmRelativeImports(rewritten), rewritten);
  assert.throws(() => rewriteBundledPnpmRelativeImports(
    `export * from '${retry.replace('/index.js', '/internal.js')}';`
  ), /Unsupported SDK bundled import/u);
});

test('SDK packaging resolves one active dependency instance and tolerates an absent install', async t => {
  const root = await runtimeRoot(t);
  assert.deepEqual(findLanggraphSdkPackageRoots(root), []);
  const roots = findLanggraphSdkPackageRoots();
  assert.equal(roots.length, 1);
  assert.equal((await stat(join(roots[0], 'package.json'))).isFile(), true);
});

test('SDK import rewrites only affect the packaged bytes', async t => {
  const root = await runtimeRoot(t);
  const graph = join(root, 'node_modules/@langchain/langgraph');
  const sdk = join(root, 'node_modules/@langchain/langgraph-sdk');
  await mkdir(graph, { recursive: true });
  await writeFile(join(graph, 'index.js'), '');
  await mkdir(join(sdk, 'dist'), { recursive: true });
  await writeFile(join(sdk, 'package.json'), '{}');
  const entry = join(sdk, 'dist/client.cjs');
  const source = 'require("../node_modules/.pnpm/p-retry@7.1.1/node_modules/p-retry/index.cjs");';
  await writeFile(entry, source);
  const framework = { createTransformer: () => () => 'other transform' };

  sanitizeLanggraphSdkForPackaging({ projectRoot: root, framework });
  assert.equal(await readFile(entry, 'utf8'), source);
  const transform = framework.createTransformer();
  assert.equal(transform(entry), 'require("p-retry");');
  assert.equal(transform(join(graph, 'index.js')), 'other transform');
  assert.equal(await readFile(entry, 'utf8'), source);
});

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
