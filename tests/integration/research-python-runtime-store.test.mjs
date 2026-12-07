import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { before, after, test } from 'node:test';
import { mkdtemp, realpath, readFile, readdir, rm, writeFile, copyFile, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import pin from '../../resources/research-runtime/python-tools.lock.json' with { type: 'json' };

const compiled = await build({ entryPoints: ['src/main/plugins/research/python-runtime-store.ts'], bundle: true,
  platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
const { ResearchPythonRuntimeStore } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const exec = promisify(execFile);
// Deliberately bypass only this protection in test-owned temporary runtimes to
// prove that byte-level tampering is still rejected by the original receipt.
const allowFixtureWrites = (...paths) => exec('/bin/chmod', ['-h', '-a', 'everyone deny write,append', ...paths]);
let root, store, runtime;
before(async () => {
  root = await realpath(await mkdtemp('/private/tmp/roc-python-store-'));
  let download;
  if (process.env.ROC_TEST_PYTHON_ARCHIVES) {
    const { createHash } = await import('node:crypto');
    download = async (url, hash, target, { expectedSize, signal }) => {
      signal.throwIfAborted();
      const source = join(process.env.ROC_TEST_PYTHON_ARCHIVES, url.includes('/uv/') ? 'uv.tar.gz' : 'python.tar.gz');
      const bytes = await readFile(source);
      assert.equal(bytes.length, expectedSize);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
      await copyFile(source, target);
      return target;
    };
  }
  store = new ResearchPythonRuntimeStore(join(root, 'managed'), undefined, download);
});
after(async () => { if (root) await rm(root, { recursive: true, force: true }); });

test('pinned uv installs exact private Python and reuses a fully verified receipt without downloads', async () => {
  runtime = await store.prepare(pin.python.version, 'runtime-store-test', new AbortController().signal);
  assert.equal(runtime.version, pin.python.version);
  assert.equal(runtime.pythonKey, pin.python.key);
  assert.equal(await realpath(runtime.executable), runtime.executable);
  assert.deepEqual(await readdir(runtime.jobs), []);
  const offline = new ResearchPythonRuntimeStore(join(root, 'managed'), undefined, async () => { throw new Error('unexpected_download'); });
  assert.deepEqual(await offline.prepare(pin.python.version, 'runtime-store-test', new AbortController().signal), runtime);
});

test('changed installed library refuses reuse; restoring exact bytes restores the same identity', async () => {
  const path = join(runtime.prefix, `lib/python${pin.python.version.split('.').slice(0, 2).join('.')}/os.py`), original = await readFile(path);
  await allowFixtureWrites(path);
  try {
    await writeFile(path, Buffer.concat([original, Buffer.from('\n# drift\n')]));
    await assert.rejects(store.prepare(pin.python.version, 'runtime-store-test', new AbortController().signal), /integrity_failed/);
  } finally { await writeFile(path, original); }
  assert.deepEqual(await store.prepare(pin.python.version, 'runtime-store-test', new AbortController().signal), runtime);
});

test('changed or added bytecode refuses reuse without replacing the runtime or accepting new bytes', async () => {
  const receiptPath = join(runtime.root, `python-${runtime.version}.json`), receiptBytes = await readFile(receiptPath);
  const receipt = JSON.parse(receiptBytes), cache = receipt.entries.find(entry => entry.type === 'file' && entry.path.endsWith('.pyc'));
  assert.ok(cache, 'pinned runtime includes receipted bytecode');
  const originalPath = join(runtime.prefix, cache.path), original = await readFile(originalPath);
  const addedPath = join(runtime.prefix, cache.path.replace(/[^/]+$/, 'unexpected.cpython-314.pyc'));
  const offline = new ResearchPythonRuntimeStore(join(root, 'managed'),
    async () => assert.fail('published runtime must not launch an installer'),
    async () => assert.fail('published runtime must not download replacements'));
  for (const path of [originalPath, addedPath]) {
    await allowFixtureWrites(path === originalPath ? path : dirname(path));
    const altered = Buffer.concat([original, Buffer.from('bytecode drift')]);
    try {
      await writeFile(path, altered, {flag: path === addedPath ? 'wx' : 'w'});
      await assert.rejects(offline.prepare(pin.python.version, 'runtime-store-test', new AbortController().signal),
        /^Error: research_python_runtime_integrity_failed$/);
      assert.deepEqual(await readFile(path), altered);
      assert.deepEqual(await readFile(receiptPath), receiptBytes);
      // A failed integrity check must not bless or protect the changed entry.
      await writeFile(path, altered);
    } finally {
      if (path === originalPath) await writeFile(path, original);
      else await rm(path);
    }
    assert.deepEqual(await offline.prepare(pin.python.version, 'runtime-store-test', new AbortController().signal), runtime);
  }
});

test('a verified older runtime gains protection without changing its receipt or interpreter identity', async () => {
  const receiptPath = join(runtime.root, `python-${runtime.version}.json`), bytes = await readFile(receiptPath);
  const paths = JSON.parse(bytes).entries.filter(entry => entry.type !== 'symlink').map(entry => join(runtime.prefix, entry.path));
  for (let offset = 0; offset < paths.length; offset += 64) await allowFixtureWrites(...paths.slice(offset, offset + 64));
  assert.deepEqual(await store.forExistingInterpreter(pin.python.version, runtime.executable, new AbortController().signal), runtime);
  assert.deepEqual(await readFile(receiptPath), bytes);
  await assert.rejects(writeFile(join(runtime.prefix, 'accidental-cache.pyc'), 'cache'), { code: 'EACCES' });
});

test('unsupported versions, pre-cancelled jobs and linked runtime roots never prepare', async () => {
  await assert.rejects(store.prepare('3.14.9', 'runtime-store-test', new AbortController().signal), /version_unavailable/);
  const controller = new AbortController(); controller.abort(new Error('cancelled-test'));
  await assert.rejects(store.prepare(pin.python.version, 'runtime-store-test', controller.signal), /cancelled-test/);
  await symlink(runtime.root, join(root, 'alias'));
  await assert.rejects(new ResearchPythonRuntimeStore(join(root, 'alias')).prepare(pin.python.version, 'runtime-store-test', new AbortController().signal), /directory_invalid/);
});

test('ordinary Python imports cannot rewrite the receipted bytecode or create new caches', async () => {
  const receiptPath = join(runtime.root, `python-${runtime.version}.json`), receiptBytes = await readFile(receiptPath);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { stdout } = await promisify(execFile)(runtime.executable, ['-I', '-c',
      'import sys,json,re,functools,ssl,sqlite3;print(json.dumps([sys.dont_write_bytecode,sys.prefix]))']);
    assert.deepEqual(JSON.parse(stdout), [false, runtime.prefix]);
    assert.deepEqual(await store.prepare(pin.python.version, 'plain-python', new AbortController().signal), runtime);
    assert.deepEqual(await store.forExistingInterpreter(pin.python.version, runtime.executable, new AbortController().signal), runtime);
    assert.deepEqual(await readFile(receiptPath), receiptBytes);
  }
});
