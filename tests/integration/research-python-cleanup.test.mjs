import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from 'esbuild';
import pin from '../../resources/research-runtime/python-tools.lock.json' with {type: 'json'};
import {createResearchFixture, loadResearchTestApi} from '../unit/fixtures/research-test-kit.mjs';

const compiled = await build({stdin: {contents: `
  export {prepareProjectPythonEnvironment} from './src/main/plugins/research/python-project-environment.ts';
  export {ResearchPythonRuntimeStore} from './src/main/plugins/research/python-runtime-store.ts';
  export {runPythonInstallerProcess} from './src/main/plugins/research/python-installer-process.ts';
`, resolveDir: process.cwd()}, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent'});
const {prepareProjectPythonEnvironment, ResearchPythonRuntimeStore, runPythonInstallerProcess} = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const active = new Set(['queued', 'validating', 'downloading_runtime', 'creating_venv', 'resolving', 'syncing', 'verifying']);

test('real uv preparation and service deletion remove only the accepted venv and leave no private jobs', {timeout: 120_000}, async () => {
  const root = await realpath(await mkdtemp('/private/tmp/roc-python-cleanup-integration-'));
  let api, fixture, service;
  try {
    const workspace = join(root, 'workspace'), dataRoot = join(root, 'managed');
    await mkdir(workspace);
    await writeFile(join(workspace, 'analysis.py'), 'print("keep source")\n');
    const download = process.env.ROC_TEST_PYTHON_ARCHIVES ? async (url, hash, target, options) => {
      options.signal.throwIfAborted();
      const source = join(process.env.ROC_TEST_PYTHON_ARCHIVES, url.includes('/uv/') ? 'uv.tar.gz' : 'python.tar.gz');
      const bytes = await readFile(source);
      assert.equal(bytes.length, options.expectedSize);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
      await copyFile(source, target); return target;
    } : undefined;
    const calls = [];
    const run = async request => {
      assert.equal(request.network, 'none', 'an empty project uses no package network access');
      calls.push(request.args[0]);
      return runPythonInstallerProcess(request);
    };
    const store = new ResearchPythonRuntimeStore(dataRoot, run, download);
    api = await loadResearchTestApi();
    fixture = createResearchFixture(api, 'experiment', workspace);
    let prepared;
    service = new api.ResearchPythonEnvironmentService(fixture.repository, dataRoot, {
      prepare: async input => {prepared = await prepareProjectPythonEnvironment(input, {store, run}); return prepared;}
    });
    await service.prepareAutomatic(fixture.project.id);
    const deadline = Date.now() + 110_000;
    let status;
    do {
      if (Date.now() >= deadline) throw new Error('real Python preparation did not settle');
      await new Promise(resolve => setTimeout(resolve, 25));
      status = service.status({projectId: fixture.project.id});
    } while (active.has(status.operation.phase));
    assert.equal(status.operation.phase, 'ready', status.operation.errorCode);
    assert.equal(status.environment.snapshot.version, pin.python.version);
    assert.equal(prepared.inspected.report.distributions.length, 0);
    assert.ok(calls.includes('venv')); assert.ok(calls.includes('sync'));
    const venvEntries = await readdir(join(workspace, '.venv'));
    const sourceFiles = ['analysis.py', 'pyproject.toml', 'uv.lock', '.python-version'];
    const sources = await Promise.all(sourceFiles.map(path => readFile(join(workspace, path))));
    assert.deepEqual(await readdir(prepared.runtime.jobs), []);
    assert.deepEqual(await service.withProjectDeleted(fixture.project.id, () => fixture.repository.deleteProject(fixture.project.id)),
      {id: fixture.project.id, deleted: true});
    await assert.rejects(stat(join(workspace, '.venv')), {code: 'ENOENT'});
    assert.deepEqual(await Promise.all(sourceFiles.map(path => readFile(join(workspace, path)))), sources);
    assert.ok((await stat(prepared.runtime.executable)).isFile());
    assert.ok((await stat(prepared.runtime.cache)).isDirectory());
    assert.deepEqual(await readdir(prepared.runtime.jobs), []);
    assert.throws(() => fixture.repository.getProject(fixture.project.id), /research_project_not_found/u);
    await mkdir('.artifacts/research-toolchain-p2', {recursive: true});
    await writeFile('.artifacts/research-toolchain-p2/project-cleanup.json', JSON.stringify({
      python: pin.python.version, uv: pin.uv.version, venvEntries, calls,
      venvRemoved: true, preserved: sourceFiles, sharedRuntimeRetained: true, sharedCacheRetained: true, privateJobs: []
    }, null, 2));
  } finally {
    await service?.shutdown(); await fixture?.close(); api?.dispose();
    await rm(root, {recursive: true, force: true});
  }
});
