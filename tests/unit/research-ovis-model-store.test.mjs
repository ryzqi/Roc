import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
let api;
before(async () => {api = await importTypeScriptModule('src/main/plugins/research/ovis-model-store.ts', {platform: 'node'});});
const hash = value => createHash('sha256').update(value).digest('hex');

async function fixture({weights = 'weights', bits = 4, groupSize = 64, visionPrecision = 'bfloat16',
  revision = 'a'.repeat(40), prompt = 'structured prompt fixture'} = {}) {
  const quantization = `${bits}bit`, modelDirectory = `model-${quantization}`;
  const model = {repository: `fixture/ovis-${bits}bit`, revision,
    quantization: {bits, group_size: groupSize, mode: 'affine'}, visionDtype: visionPrecision};
  const parent = await mkdtemp('/private/tmp/roc-ovis-store-test-'), root = join(parent, 'installed'), pythonBase = join(parent, 'python');
  await mkdir(root); await mkdir(pythonBase);
  for (const area of [modelDirectory, 'runtime', 'spec', 'tools']) await mkdir(join(root, area));
  const executable = join(pythonBase, 'python'), sharedLibrary = join(pythonBase, 'libpython.dylib'), inferenceScript = join(parent, 'infer.py');
  await writeFile(executable, 'python'); await writeFile(sharedLibrary, 'library'); await writeFile(inferenceScript, '# inference');
  await symlink(executable, join(root, 'runtime/python'));
  await writeFile(join(root, modelDirectory, 'weights'), weights);
  await mkdir(join(root, modelDirectory, 'prompts'));
  await writeFile(join(root, modelDirectory, 'prompts/document_structured.txt'), prompt);
  const spec = {schemaVersion: 1, model: {...structuredClone(model), files: [
    {path: 'weights', size: Buffer.byteLength(weights), sha256: hash(weights)},
    {path: 'prompts/document_structured.txt', size: Buffer.byteLength(prompt), sha256: hash(prompt)}]}};
  await writeFile(join(root, 'spec/prequantized.lock.json'), JSON.stringify(spec));
  const files = {};
  async function visit(directory) {
    for (const name of await readdir(directory)) {
      const path = join(directory, name), info = await lstat(path), mode = info.mode & 0o7777, key = relative(root, path);
      if (info.isSymbolicLink()) files[key] = {type: 'symlink', mode, target: await readlink(path)};
      else if (info.isDirectory()) {files[key] = {type: 'directory', mode}; await visit(path);}
      else files[key] = {type: 'file', mode, size: info.size, sha256: hash(await readFile(path))};
    }
  }
  await visit(root);
  const receipt = {schemaVersion: 2, status: 'installed', files,
    python: {basePrefix: pythonBase, executable, executableSha256: hash('python'), sharedLibrary, sharedLibrarySha256: hash('library'),
      pythonVersion: '3.14.10', implementation: 'cpython', machine: 'arm64', freeThreaded: false},
    dependencies: {mlx: '0.32.5', 'mlx-vlm': '0.8.1'}, model};
  const receiptBytes = Buffer.from(JSON.stringify(receipt)); await writeFile(join(root, 'receipt.json'), receiptBytes);
  const identity = {engine: 'ovisocr3-mlx', revision, quantization, groupSize, visionPrecision, device: 'metal',
    installationReceiptSha256: hash(receiptBytes), inferenceSha256: hash('# inference'),
    promptSha256: hash(prompt)};
  return {parent, root, receipt, spec, input: {root, pythonBase, inferenceScript, identity},
    cleanup: () => rm(parent, {recursive: true, force: true})};
}

test('integrity inspection verifies all recorded bytes and never implies quality qualification', async () => {
  const f = await fixture();
  try {
    const result = await api.inspectOvisInstallation(f.input, new AbortController().signal);
    assert.equal(result.entries, Object.keys(f.receipt.files).length);
    assert.equal(result.bytes, Object.values(f.receipt.files).reduce((n,e) => n + (e.size ?? 0), 0));
    assert.equal(result.qualityQualified, false); assert.deepEqual(result.installation, f.input);
  } finally {await f.cleanup();}
});

test('a different repository, revision, quantization and prompt verify without a compatibility branch', async () => {
  const f = await fixture({bits: 6, groupSize: 128, visionPrecision: 'float16', revision: 'd'.repeat(40), prompt: 'another prompt'});
  try {
    const result = await api.inspectOvisInstallation(f.input, new AbortController().signal);
    assert.deepEqual(result.installation.identity, f.input.identity);
    assert.deepEqual((await api.readOvisInstallationStatus(f.input, new AbortController().signal)).identity, f.input.identity);
    f.receipt.model.quantization.bits = 8;
    const bytes = JSON.stringify(f.receipt); await writeFile(join(f.root, 'receipt.json'), bytes);
    f.input.identity.installationReceiptSha256 = hash(bytes);
    await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal));
  } finally {await f.cleanup();}
});

test('identity and source metadata must agree with the pinned receipt', async () => {
  for (const change of [{revision: 'b'.repeat(40)}, {quantization: '6bit'}, {groupSize: 128},
    {visionPrecision: 'float16'}, {promptSha256: 'f'.repeat(64)}]) {
    const f = await fixture();
    try {
      Object.assign(f.input.identity, change);
      await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal), /research_ovis_installation_/u);
      await assert.rejects(api.readOvisInstallationStatus(f.input, new AbortController().signal), /research_ovis_installation_/u);
    } finally {await f.cleanup();}
  }
  for (const change of ['repository', 'group', 'vision', 'file-hash', 'file-size', 'missing-prompt']) {
    const f = await fixture();
    try {
      if (change === 'repository') f.spec.model.repository = 'another/ovis';
      if (change === 'group') f.spec.model.quantization.group_size = 128;
      if (change === 'vision') f.spec.model.visionDtype = 'float16';
      if (change === 'file-hash') f.spec.model.files[0].sha256 = 'f'.repeat(64);
      if (change === 'file-size') f.spec.model.files[0].size++;
      if (change === 'missing-prompt') f.spec.model.files.pop();
      const specBytes = JSON.stringify(f.spec);
      await writeFile(join(f.root, 'spec/prequantized.lock.json'), specBytes);
      Object.assign(f.receipt.files['spec/prequantized.lock.json'], {size: Buffer.byteLength(specBytes), sha256: hash(specBytes)});
      const bytes = JSON.stringify(f.receipt); await writeFile(join(f.root, 'receipt.json'), bytes);
      f.input.identity.installationReceiptSha256 = hash(bytes);
      await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal), /research_ovis_installation_model_invalid/u, change);
    } finally {await f.cleanup();}
  }
});

test('unrecorded Finder metadata does not invalidate an otherwise intact installation', async () => {
  const f = await fixture();
  try {
    for (const directory of ['', 'runtime', 'model-4bit', 'spec', 'tools']) {
      await writeFile(join(f.root, directory, '.DS_Store'), 'Finder metadata');
    }
    const result = await api.inspectOvisInstallation(f.input, new AbortController().signal);
    assert.equal(result.entries, Object.keys(f.receipt.files).length);
    assert.equal(result.bytes, Object.values(f.receipt.files).reduce((n, e) => n + (e.size ?? 0), 0));
    assert.equal(await readFile(join(f.root, 'runtime/.DS_Store'), 'utf8'), 'Finder metadata');
  } finally {await f.cleanup();}
});

test('Finder metadata exceptions do not allow unrecorded directories or symlinks', async () => {
  for (const type of ['directory', 'symlink']) {
    const f = await fixture();
    try {
      const path = join(f.root, 'runtime/.DS_Store');
      if (type === 'directory') await mkdir(path);
      else await symlink(f.input.inferenceScript, path);
      await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal),
        /research_ovis_installation_inventory_changed/u);
    } finally {await f.cleanup();}
  }
});

test('Finder metadata already pinned by a receipt remains integrity checked', async () => {
  const f = await fixture();
  try {
    const path = join(f.root, 'runtime/.DS_Store');
    await writeFile(path, 'pinned Finder metadata');
    const info = await lstat(path);
    f.receipt.files['runtime/.DS_Store'] = {type: 'file', mode: info.mode & 0o7777,
      size: info.size, sha256: hash(await readFile(path))};
    const bytes = Buffer.from(JSON.stringify(f.receipt));
    await writeFile(join(f.root, 'receipt.json'), bytes);
    f.input.identity.installationReceiptSha256 = hash(bytes);
    await api.inspectOvisInstallation(f.input, new AbortController().signal);
    await writeFile(path, 'changed Finder metadata');
    await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal), /research_ovis_/u);
  } finally {await f.cleanup();}
});

test('integrity inspection rejects changed bytes, missing or extra entries, changed links and permission changes', async () => {
  for (const mode of ['weights', 'extra', 'missing', 'link', 'hardlink', 'mode', 'receipt', 'python', 'library', 'inference']) {
    const f = await fixture();
    try {
      if (mode === 'weights') await writeFile(join(f.root, 'model-4bit/weights'), 'changed');
      if (mode === 'extra') await writeFile(join(f.root, 'runtime/extra.py'), 'pass');
      if (mode === 'missing') await rm(join(f.root, 'model-4bit/weights'));
      if (mode === 'link') {await rm(join(f.root, 'runtime/python')); await symlink(f.input.inferenceScript, join(f.root, 'runtime/python'));}
      if (mode === 'hardlink') await link(join(f.root, 'model-4bit/weights'), join(f.parent, 'outside'));
      if (mode === 'mode') await chmod(join(f.root, 'model-4bit/weights'), f.receipt.files['model-4bit/weights'].mode ^ 0o100);
      if (mode === 'receipt') await writeFile(join(f.root, 'receipt.json'), '{}');
      if (mode === 'python') await writeFile(f.receipt.python.executable, 'changed');
      if (mode === 'library') await writeFile(f.receipt.python.sharedLibrary, 'changed');
      if (mode === 'inference') await writeFile(f.input.inferenceScript, 'changed');
      await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal), /research_ovis_/u, mode);
    } finally {await f.cleanup();}
  }
});

test('empty and multi-chunk files verify every byte including a final partial chunk', async () => {
  for (const weights of [Buffer.alloc(0), Buffer.alloc(2 * 1024 ** 2 + 1, 0xc5)]) {
    const f = await fixture({weights});
    try {
      const signal = new AbortController().signal;
      const result = await api.inspectOvisInstallation(f.input, signal);
      assert.equal(result.bytes, Object.values(f.receipt.files).reduce((n, e) => n + (e.size ?? 0), 0));
      if (weights.length) {
        weights[weights.length - 1] ^= 0xff;
        await writeFile(join(f.root, 'model-4bit/weights'), weights);
        await assert.rejects(api.inspectOvisInstallation(f.input, signal), /research_ovis_installation_changed/u);
      }
    } finally {await f.cleanup();}
  }
});

for (const action of ['file replacement', 'cancellation']) {
  test(`${action} during a payload read rejects the inspection, closes the descriptor and releases its lease`, async t => {
    const weights = Buffer.alloc(2 * 1024 ** 2, 0xc5);
    const f = await fixture({weights});
    try {
      const path = join(f.root, 'model-4bit/weights'), handle = await open(path, 'r');
      const prototype = Object.getPrototypeOf(handle), read = prototype.read, target = await handle.stat();
      await handle.close();
      const controller = new AbortController(), reason = new Error('cancelled during payload read');
      const replacement = join(f.parent, 'replacement');
      await writeFile(replacement, weights);
      let activeHandle;
      t.mock.method(prototype, 'read', async function (...args) {
        const result = await read.apply(this, args);
        const info = await this.stat();
        if (!activeHandle && target.ino === info.ino && target.dev === info.dev) {
          activeHandle = this;
          if (action === 'file replacement') await rename(replacement, path);
          else controller.abort(reason);
        }
        return result;
      });
      const store = new api.OvisModelStore(f.input);
      await assert.rejects(store.acquire(controller.signal), action === 'file replacement'
        ? /research_ovis_installation_changed/u : error => error === reason);
      assert.equal(activeHandle?.fd, -1);
      assert.equal(store.busy, false);
    } finally {await f.cleanup();}
  });
}

test('status reads only the pinned receipt and directories; loading still rejects changed model bytes', async () => {
  const f = await fixture();
  try {
    const signal = new AbortController().signal;
    const status = await api.readOvisInstallationStatus(f.input, signal);
    assert.deepEqual(status.identity, f.input.identity);
    assert.equal(status.bytes, Object.values(f.receipt.files).reduce((n, e) => n + (e.size ?? 0), 0));
    // Model contents are deliberately outside the lightweight status contract.
    await writeFile(join(f.root, 'model-4bit/weights'), 'changed');
    assert.deepEqual(await api.readOvisInstallationStatus(f.input, signal), status);
    await assert.rejects(api.inspectOvisInstallation(f.input, signal), /research_ovis_/u);
    await writeFile(join(f.root, 'receipt.json'), '{}');
    await assert.rejects(api.readOvisInstallationStatus(f.input, signal), /research_ovis_/u);
  } finally {await f.cleanup();}
});

test('acquisition reserves before inspection, releases once and unwinds failures/cancellation', async () => {
  const f = await fixture();
  try {
    const store = new api.OvisModelStore(f.input), signal = new AbortController().signal;
    const pending = store.acquire(signal); assert.equal(store.busy, true);
    const a = await pending, b = await store.acquire(signal);
    a.release(); a.release(); assert.equal(store.busy, true);
    b.release(); assert.equal(store.busy, false);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(store.acquire(controller.signal)); assert.equal(store.busy, false);
    await writeFile(join(f.root, 'runtime/extra.py'), 'pass');
    await assert.rejects(store.acquire(signal)); assert.equal(store.busy, false);
  } finally {await f.cleanup();}
});

test('malformed inventories and external runtime roots fail even with a caller-pinned receipt', async () => {
  for (const mode of ['traversal', 'external', 'revision']) {
    const f = await fixture();
    try {
      if (mode === 'traversal') f.receipt.files['../outside'] = {type: 'file', mode: 420, size: 0, sha256: hash('')};
      if (mode === 'external') f.receipt.python.executable = f.input.inferenceScript;
      if (mode === 'revision') {
        const path = join(f.root, 'spec/prequantized.lock.json'), bytes = Buffer.from(JSON.stringify({model: {revision: 'bad'}}));
        await writeFile(path, bytes); f.receipt.files['spec/prequantized.lock.json'] = {...f.receipt.files['spec/prequantized.lock.json'], size: bytes.length, sha256: hash(bytes)};
      }
      const bytes = Buffer.from(JSON.stringify(f.receipt)); await writeFile(join(f.root, 'receipt.json'), bytes);
      f.input.identity.installationReceiptSha256 = hash(bytes);
      await assert.rejects(api.inspectOvisInstallation(f.input, new AbortController().signal), /research_ovis_/u);
    } finally {await f.cleanup();}
  }
});
