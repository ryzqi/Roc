import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import pin from '../../resources/research-runtime/python-tools.lock.json' with {type: 'json'};
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {ResearchPythonRuntimeStore} = await importTypeScriptModule('src/main/plugins/research/python-runtime-store.ts', {platform: 'node'});
const {prepareProjectPythonEnvironment} = await importTypeScriptModule('src/main/plugins/research/python-project-environment.ts', {platform: 'node'});
const {downloadVerified} = await importTypeScriptModule('scripts/research/download-asset.ts', {platform: 'node'});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const signal = () => new AbortController().signal;
const obsoleteSpecs = [
  'a2b5e845ceaa226d75420b073a36c9515cdcd7981fff6ad9108de0b119ca8405', // formerly uv 0.13.9
  'b30b03e27a822282084d90f45bdc45538b6aa4af878deae13f6c21df089f55eb', // formerly uv 0.13.10
  '564a6b831ea7c9f7f9ef8b9a9c78c714893e53339affe17dc233f66e3feb9112' // formerly uv 0.13.13
];

async function download(url, expectedHash, target, options) {
  if (!process.env.ROC_TEST_PYTHON_ARCHIVES) return downloadVerified(url, expectedHash, target, options);
  options.signal.throwIfAborted();
  const source = join(resolve(process.env.ROC_TEST_PYTHON_ARCHIVES), url.includes('/uv/') ? 'uv.tar.gz' : 'python.tar.gz');
  const bytes = await readFile(source);
  assert.equal(bytes.length, options.expectedSize); assert.equal(hash(bytes), expectedHash);
  await copyFile(source, target); return target;
}

test('only the current runtime and uv venv are reused; obsolete identities fail without rewriting project files', async () => {
  const root = await realpath(await mkdtemp('/private/tmp/roc-runtime-current-only-'));
  try {
    const managed = join(root, 'managed'), project = join(root, 'project');
    await mkdir(project);
    const source = Buffer.from('print(6 * 7)\n'); await writeFile(join(project, 'analysis.py'), source);
    const store = new ResearchPythonRuntimeStore(managed, undefined, download);
    const runtime = await store.prepare(pin.python.version, 'current', signal());
    const offline = new ResearchPythonRuntimeStore(managed, undefined, async () => {throw new Error('unexpected_download');});
    const input = {workspace: project, projectId: 'current', rootPath: managed, signal: signal(), onPhase: () => {}};
    const prepared = await prepareProjectPythonEnvironment(input, {store: offline});
    const retry = {...input, previousCodeHash: prepared.inspected.code.hash};
    const names = ['analysis.py', 'pyproject.toml', 'uv.lock', '.python-version', '.venv/pyvenv.cfg'];
    const files = await Promise.all(names.map(name => readFile(join(project, name))));
    const unchanged = async () => assert.deepEqual(await Promise.all(names.map(name => readFile(join(project, name)))), files);
    const receiptPath = join(runtime.root, `python-${pin.python.version}.json`);
    const receipt = await readFile(receiptPath), owner = await readFile(join(runtime.root, 'owner.json'));
    const pointer = join(managed, `python-${pin.python.version}-${runtime.specHash}.json`);
    const target = await readlink(pointer);
    assert.equal(execFileSync(join(project, '.venv/bin/python'), ['-I', '-S', '-B', '-c', 'print(6 * 7)'], {encoding: 'utf8'}).trim(), '42');
    assert.deepEqual(await offline.prepare(pin.python.version, 'reuse', signal()), runtime);
    assert.deepEqual(await offline.forExistingInterpreter(pin.python.version, runtime.executable, signal()), runtime);
    assert.deepEqual((await prepareProjectPythonEnvironment(retry, {store: offline})).runtime, runtime);
    await unchanged();

    // Historical spec hashes and damaged receipts never trigger a replacement
    // download or mutate existing environment controls, locks or source.
    for (const patch of [...obsoleteSpecs, '0'.repeat(64)].map(specHash => ({specHash})).concat([
      {schemaVersion: 999}, {build: 'unknown'}
    ])) {
      await writeFile(receiptPath, JSON.stringify({...JSON.parse(receipt), ...patch}));
      await assert.rejects(offline.forExistingInterpreter(pin.python.version, runtime.executable, signal()));
      await assert.rejects(prepareProjectPythonEnvironment(retry, {store: offline}));
      await assert.rejects(offline.prepare(pin.python.version, 'damaged', signal()));
      await unchanged();
    }
    await writeFile(receiptPath, receipt);

    const versionOnlyPointer = join(managed, `python-${pin.python.version}.json`);
    await rename(pointer, versionOnlyPointer);
    await assert.rejects(offline.forExistingInterpreter(pin.python.version, runtime.executable, signal()), {code: 'ENOENT'});
    await assert.rejects(prepareProjectPythonEnvironment(retry, {store: offline}), {code: 'ENOENT'});
    await unchanged();
    await rename(versionOnlyPointer, pointer);

    const config = join(project, '.venv/pyvenv.cfg');
    for (const version of ['0.13.9', '0.13.10', '0.13.13']) {
      const obsoleteConfig = files[4].toString('utf8').replace(`uv = ${pin.uv.version}`, `uv = ${version}`);
      await writeFile(config, obsoleteConfig);
      await assert.rejects(prepareProjectPythonEnvironment(retry, {store: offline}), /research_python_venv_manager_unsupported/u);
      assert.equal(await readFile(config, 'utf8'), obsoleteConfig);
      assert.deepEqual(await Promise.all(names.slice(0, 4).map(name => readFile(join(project, name)))), files.slice(0, 4));
    }
    await writeFile(config, files[4]);
    assert.deepEqual((await prepareProjectPythonEnvironment(retry, {store: offline})).runtime, runtime);
    assert.deepEqual(await readFile(receiptPath), receipt);
    assert.deepEqual(await readFile(join(runtime.root, 'owner.json')), owner);
    assert.equal(await readlink(pointer), target);
    await unchanged();
  } finally {await rm(root, {recursive: true, force: true});}
});
