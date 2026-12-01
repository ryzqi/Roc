import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { ZipFile } from 'yazl';
import { defaultPythonVersion, repositoryPythonEnvironment, runRepositoryPythonSync, spawnRepositoryPythonSync } from '../../scripts/lib/python-toolchain.mjs';
import { EVAL_ROOT, hash, sha256 } from '../lib/common.mjs';
import { loadPython, preparePython } from '../lib/local-python.mjs';
import { testArtifacts } from './test-artifacts.mjs';

const root = testArtifacts('uv-python', join(EVAL_ROOT, 'environments'));

test('repository Python pins the managed interpreter and contains caches despite ambient overrides', () => {
  const env = repositoryPythonEnvironment({ ...process.env, UV_PYTHON: '3.9', UV_CACHE_DIR: '/outside',
    UV_PYTHON_INSTALL_DIR: '/outside', UV_PROJECT: '/outside', PYTHONPATH: '/outside', VIRTUAL_ENV: '/outside' });
  const result = JSON.parse(runRepositoryPythonSync(['-c', 'import json,sys; print(json.dumps([sys.version.split()[0],sys.base_prefix]))'],
    { encoding: 'utf8', env }));
  assert.equal(result[0], defaultPythonVersion);
  assert.ok(result[1].startsWith(env.UV_PYTHON_INSTALL_DIR + '/'));
  assert.equal(env.UV_PYTHON, undefined);
  assert.equal(env.UV_PROJECT, undefined);
  assert.equal(env.PYTHONPATH, undefined);
  assert.equal(env.VIRTUAL_ENV, undefined);
  for (const command of ['python3.11', '/usr/bin/python3', 'sh']) {
    assert.throws(() => runRepositoryPythonSync([command, '--version']), /alternate commands are not supported/u);
    assert.throws(() => spawnRepositoryPythonSync([command, '--version']), /alternate commands are not supported/u);
  }
  const failed = spawnRepositoryPythonSync(['-c', 'import sys; print("expected failure", file=sys.stderr); sys.exit(7)'], { encoding: 'utf8' });
  assert.equal(failed.status, 7);
  assert.match(failed.stderr, /expected failure/u);
});

async function fixtureWheel(directory) {
  const wheel = join(directory, 'roc_fixture-1.0.0-py3-none-any.whl'), zip = new ZipFile();
  for (const [path, content] of Object.entries({
    'roc_fixture.py': 'VALUE = 42\n',
    'roc_fixture-1.0.0.dist-info/METADATA': 'Metadata-Version: 2.3\nName: roc-fixture\nVersion: 1.0.0\n',
    'roc_fixture-1.0.0.dist-info/WHEEL': 'Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n',
    'roc_fixture-1.0.0.dist-info/RECORD': ''
  })) zip.addBuffer(Buffer.from(content), path);
  const written = pipeline(zip.outputStream, createWriteStream(wheel)); zip.end(); await written;
  return wheel;
}

test('repository script execution honors PEP 723 packages and refuses a different Python requirement', async () => {
  const wheel = await fixtureWheel(root), script = join(root, 'inline-dependencies.py');
  writeFileSync(script, `# /// script\n# requires-python = "==${defaultPythonVersion}"\n# dependencies = [${JSON.stringify(`roc-fixture @ ${pathToFileURL(wheel).href}`)}]\n# ///\nimport json,roc_fixture,sys\nprint(json.dumps([sys.version.split()[0],roc_fixture.VALUE]))\n`);
  const result = JSON.parse(runRepositoryPythonSync([script], {encoding: 'utf8'}));
  assert.deepEqual(result, [defaultPythonVersion, 42]);
  writeFileSync(script, '# /// script\n# requires-python = "==3.11.*"\n# dependencies = []\n# ///\nraise AssertionError("must not run")\n');
  const rejected = spawnRepositoryPythonSync([script], {encoding: 'utf8'});
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /incompatible|not compatible|does not satisfy/u);
});

test('evaluation installs a hashed local wheel with uv and freezes the runnable environment', async () => {
  const wheel = await fixtureWheel(root);
  const requirements = join(root, 'requirements.txt');
  writeFileSync(requirements, `roc-fixture @ ${pathToFileURL(wheel).href} --hash=sha256:${sha256(readFileSync(wheel))}\n`);
  const lockPath = await preparePython('wheel', requirements, { outputRoot: root });
  const environment = loadPython(lockPath);
  const report = JSON.parse(execFileSync(environment.python, ['-I', '-B', '-c',
    'import importlib.util,json,roc_fixture,sys;print(json.dumps([sys.version.split()[0],roc_fixture.VALUE,importlib.util.find_spec("pip") is None]))'],
  { encoding: 'utf8' }));
  assert.deepEqual(report, [defaultPythonVersion, 42, true]);
  assert.match(readFileSync(join(environment.root, 'pyvenv.cfg'), 'utf8'), /^uv = /mu);
  assert.equal(environment.lock.requirementsSha256, sha256(readFileSync(requirements)));
  const { identity, ...content } = environment.lock;
  const legacy = { ...content, runtime: { ...content.runtime, version: '3.11.18 (historical fixture)' } };
  writeFileSync(lockPath, JSON.stringify({ ...legacy, identity: hash(legacy) }));
  const historicalBytes = readFileSync(lockPath);
  assert.throws(() => loadPython(lockPath), /python_version_mismatch/u);
  assert.deepEqual(readFileSync(lockPath), historicalBytes);
  writeFileSync(lockPath, JSON.stringify({ ...content, identity }));
  writeFileSync(join(environment.root, 'unexpected.py'), 'VALUE = 0\n');
  assert.throws(() => loadPython(lockPath), /python_environment_changed/u);
});

test('failed preparation removes its owned environment and preserves existing files', async () => {
  const requirements = join(root, 'bad-requirements.txt');
  const wheel = await fixtureWheel(root);
  writeFileSync(requirements, `roc-fixture @ ${pathToFileURL(wheel).href} --hash=sha256:${'0'.repeat(64)}\n`);
  const existing = join(root, 'invalid-hash');
  mkdirSync(existing); writeFileSync(join(existing, 'keep.txt'), 'existing environment\n');
  const before = readdirSync(root).sort();
  await assert.rejects(preparePython('invalid-hash', requirements, { outputRoot: root }), /python_requirements_install_failed/u);
  assert.deepEqual(readdirSync(root).sort(), before);
  assert.equal(readFileSync(join(existing, 'keep.txt'), 'utf8'), 'existing environment\n');
});
