import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import pin from '../../resources/research-runtime/python-tools.lock.json' with {type: 'json'};
import legacyPin from '../../resources/research-runtime/python-tools.legacy-20261110.json' with {type: 'json'};
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {ResearchPythonRuntimeStore} = await importTypeScriptModule('src/main/plugins/research/python-runtime-store.ts', {platform: 'node'});
const {prepareProjectPythonEnvironment} = await importTypeScriptModule('src/main/plugins/research/python-project-environment.ts', {platform: 'node'});
const {runPythonInstallerProcess} = await importTypeScriptModule('src/main/plugins/research/python-installer-process.ts', {platform: 'node'});
const {discoverPythonEnvironmentControls} = await importTypeScriptModule('src/main/plugins/research/experiment-python-controls.ts', {platform: 'node'});
const {downloadVerified} = await importTypeScriptModule('scripts/research/download-asset.ts', {platform: 'node'});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const signal = () => new AbortController().signal;

function downloadFrom(path) {
  return async (url, expectedHash, target, options) => {
    if (!path) return downloadVerified(url, expectedHash, target, options);
    options.signal.throwIfAborted();
    const source = join(resolve(path), url.includes('/uv/') ? 'uv.tar.gz' : 'python.tar.gz');
    const bytes = await readFile(source);
    assert.equal(bytes.length, options.expectedSize); assert.equal(hash(bytes), expectedHash);
    await copyFile(source, target); return target;
  };
}

test('upgraded installer publishes separately and preserves an existing runtime, venv and historical receipt', async () => {
  const root = await realpath(await mkdtemp('/private/tmp/roc-runtime-upgrade-'));
  try {
    // Exercise the previous shipped uv/CPython bytes. The receipt body and
    // version-only publication name are identical to the previous contract.
    const legacyModule = join(root, 'legacy-runtime.mjs');
    await build({stdin: {contents: `
      export {ResearchPythonRuntimeStore} from './src/main/plugins/research/python-runtime-store.ts';
      export {runPythonInstallerProcess} from './src/main/plugins/research/python-installer-process.ts';
      export {prepareProjectPythonEnvironment} from './src/main/plugins/research/python-project-environment.ts';
    `, resolveDir: process.cwd()}, platform: 'node', format: 'esm', bundle: true, outfile: legacyModule, logLevel: 'silent',
    plugins: [{name: 'previous-runtime-pin', setup(builder) {
      builder.onLoad({filter: /resources\/research-runtime\/python-tools\.lock\.json$/},
        () => ({contents: JSON.stringify(legacyPin), loader: 'json'}));
    }}]});
    const legacy = await import(pathToFileURL(legacyModule).href);
    const managed = join(root, 'managed');
    const legacyStore = new legacy.ResearchPythonRuntimeStore(managed, undefined,
      downloadFrom(process.env.ROC_TEST_LEGACY_PYTHON_ARCHIVES));
    const old = await legacyStore.prepare(legacyPin.python.version, 'old', signal());
    const receiptName = `python-${legacyPin.python.version}.json`;
    const oldPointer = join(managed, receiptName);
    await rename(join(managed, `python-${legacyPin.python.version}-${hash(JSON.stringify(legacyPin))}.json`), oldPointer);
    const oldTarget = await readlink(oldPointer), oldReceiptPath = join(old.root, receiptName);
    const oldReceipt = await readFile(oldReceiptPath), oldOwner = await readFile(join(old.root, 'owner.json'));
    const oldBinary = hash(await readFile(old.executable));
    const project = join(root, 'existing-project'), venv = join(project, '.venv');
    await mkdir(project);
    const source = Buffer.from('print(6 * 7)\n'); await writeFile(join(project, 'analysis.py'), source);
    const input = {workspace: project, projectId: 'existing', rootPath: managed, signal: signal(), onPhase: () => {}};
    // Prepare before renaming the new publication to the former version-only
    // name so fixture construction uses exactly the production preparation.
    await rename(oldPointer, join(managed, `python-${legacyPin.python.version}-${hash(JSON.stringify(legacyPin))}.json`));
    const prepared = await legacy.prepareProjectPythonEnvironment(input, {store: legacyStore});
    await rename(join(managed, `python-${legacyPin.python.version}-${hash(JSON.stringify(legacyPin))}.json`), oldPointer);
    const projectFiles = await Promise.all(['pyproject.toml', 'uv.lock', '.python-version'].map(name => readFile(join(project, name))));
    const config = await readFile(join(venv, 'pyvenv.cfg'));
    const controls = await discoverPythonEnvironmentControls(join(venv, 'bin/python'), signal());

    const store = new ResearchPythonRuntimeStore(managed, undefined, downloadFrom(process.env.ROC_TEST_PYTHON_ARCHIVES));
    const current = await store.prepare(pin.python.version, 'upgraded', signal());
    assert.notEqual(current.root, old.root);
    assert.notEqual(current.uvHash, old.uvHash);
    assert.notEqual(hash(await readFile(current.executable)), oldBinary);
    assert.equal(await readlink(oldPointer), oldTarget);
    assert.deepEqual(await readFile(oldReceiptPath), oldReceipt);
    assert.deepEqual(await readFile(join(old.root, 'owner.json')), oldOwner);
    assert.equal(hash(await readFile(old.executable)), oldBinary);
    assert.deepEqual(await readFile(join(venv, 'pyvenv.cfg')), config);
    assert.deepEqual(await discoverPythonEnvironmentControls(join(venv, 'bin/python'), signal()), controls);
    assert.equal(execFileSync(join(venv, 'bin/python'), ['-I', '-S', '-B', '-c', 'print(6 * 7)'], {encoding: 'utf8'}).trim(), '42');
    assert.deepEqual(await store.prepare(pin.python.version, 'reuse', signal()), current);
    const reused = await prepareProjectPythonEnvironment({...input, previousCodeHash: prepared.inspected.code.hash}, {store});
    assert.deepEqual(reused.runtime, old);
    assert.equal(reused.inspected.metadataHash, prepared.inspected.metadataHash);
    assert.equal(reused.inspected.code.hash, prepared.inspected.code.hash);
    assert.deepEqual(await readFile(join(venv, 'pyvenv.cfg')), config);
    assert.deepEqual(await readFile(oldReceiptPath), oldReceipt);
    assert.deepEqual(await readFile(join(old.root, 'owner.json')), oldOwner);
    assert.deepEqual(await readFile(join(project, 'analysis.py')), source);
    assert.deepEqual(await Promise.all(['pyproject.toml', 'uv.lock', '.python-version'].map(name => readFile(join(project, name)))), projectFiles);

    // The old pin permits reuse, never a fresh interpreter or project venv.
    // Unknown pins must also fail before dispatching any installer process.
    const refusedProject = join(root, 'refused-project'); await mkdir(refusedProject);
    const request = {command: old.uv, cwd: refusedProject, managedPythonRoot: old.managedPythonRoot,
      pythonExecutable: old.executable, runtimeSpecHash: old.specHash, network: 'none',
      readablePaths: [old.managedPythonRoot], writablePaths: [refusedProject], environment: {}, signal: signal()};
    const venvArgs = ['venv', join(refusedProject, '.venv'), '--no-project', '--no-config', '--no-python-downloads', '--python', old.pythonKey];
    await assert.rejects(runPythonInstallerProcess({...request, args: venvArgs}), /legacy_install_unsupported/);
    await assert.rejects(runPythonInstallerProcess({...request, args: venvArgs, runtimeSpecHash: '0'.repeat(64)}), /runtime_spec_unsupported/);
    await assert.rejects(lstat(join(refusedProject, '.venv')), {code: 'ENOENT'});
    const downloadSource = join(old.jobs, 'refused-downloads.json'); await writeFile(downloadSource, '{}');
    await assert.rejects(runPythonInstallerProcess({...request,
      args: ['python', 'install', old.pythonKey, '--no-bin', '--no-config', '--offline', '--install-dir', old.managedPythonRoot,
        '--python-downloads-json-url', pathToFileURL(downloadSource).href]}), /legacy_install_unsupported/);
    await rm(downloadSource);
    assert.deepEqual(await readFile(oldReceiptPath), oldReceipt);
    assert.equal(hash(await readFile(old.executable)), oldBinary);

    // Historical receipt corruption and unknown specifications cannot be
    // admitted just because an existing venv still resolves to that prefix.
    for (const patch of [{schemaVersion: 999}, {specHash: '0'.repeat(64)}, {build: 'unknown'}]) {
      await writeFile(oldReceiptPath, JSON.stringify({...JSON.parse(oldReceipt), ...patch}));
      await assert.rejects(prepareProjectPythonEnvironment({...input, previousCodeHash: prepared.inspected.code.hash}, {store}));
      assert.deepEqual(await readFile(join(venv, 'pyvenv.cfg')), config);
      assert.deepEqual(await readFile(join(project, 'analysis.py')), source);
    }
    await writeFile(oldReceiptPath, oldReceipt);

    // Corrupted/unknown current receipts must fail closed, never trigger a
    // replacement installation that hides the damaged published contract.
    const currentReceiptPath = join(current.root, `python-${pin.python.version}.json`), currentReceipt = await readFile(currentReceiptPath);
    for (const patch of [{schemaVersion: 999}, {specHash: '0'.repeat(64)}]) {
      await writeFile(currentReceiptPath, JSON.stringify({...JSON.parse(currentReceipt), ...patch}));
      await assert.rejects(store.prepare(pin.python.version, 'damaged', signal()));
      assert.deepEqual(await readFile(oldReceiptPath), oldReceipt);
    }
    await writeFile(currentReceiptPath, currentReceipt);
    assert.equal((await lstat(oldPointer)).isSymbolicLink(), true);
    assert.deepEqual(await store.prepare(pin.python.version, 'restored', signal()), current);
  } finally { await rm(root, {recursive: true, force: true}); }
});
