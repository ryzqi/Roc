import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, readFile, realpath, rename, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import pin from '../../resources/research-runtime/python-tools.lock.json' with {type: 'json'};
import {createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';

let api;
before(async () => {api = await loadResearchTestApi();});
after(() => api?.dispose());
const signal = () => new AbortController().signal;
const hash = value => createHash('sha256').update(value).digest('hex');

async function fixture({receipt = true} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-python-cleanup-')));
  const workspace = join(root, 'workspace'), base = join(root, 'shared-python'), venv = join(workspace, '.venv');
  for (const path of [join(base, 'bin'), join(base, 'lib/python3.14/lib-dynload'),
    join(base, 'lib/python3.14/encodings'), join(venv, 'bin'), join(venv, 'lib/python3.14/site-packages')]) {
    await mkdir(path, {recursive: true});
  }
  const executable = join(base, 'bin/python3.14'), selectedExecutable = join(venv, 'bin/python');
  const binary = Buffer.alloc(32);
  binary.writeUInt32LE(0xfeedfacf, 0); binary.writeUInt32LE(0x0100000c, 4); binary.writeUInt32LE(2, 12);
  await writeFile(executable, binary);
  await writeFile(join(base, 'lib/python3.14/os.py'), '# fixture stdlib\n');
  await writeFile(join(base, 'lib/python3.14/encodings/__init__.py'), '# fixture encodings\n');
  await symlink(executable, selectedExecutable);
  await writeFile(join(venv, 'lib/python3.14/site-packages/fixture.py'), '# accepted code\n');
  await writeFile(join(venv, 'pyvenv.cfg'), `home = ${base}/bin\ninclude-system-site-packages = false\nimplementation = CPython\nuv = ${pin.uv.version}\nversion_info = ${pin.python.version}\n`);
  await writeFile(join(venv, '.gitignore'), '*');
  await writeFile(join(venv, '.lock'), '');
  await writeFile(join(venv, 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55');
  const source = '[project]\nname = "keep-source"\nversion = "0.1.0"\n';
  await writeFile(join(workspace, 'pyproject.toml'), source);
  await writeFile(join(workspace, 'uv.lock'), '# keep lock\n');
  await writeFile(join(workspace, '.python-version'), '3.14.10\n');
  const runtime = {version: '3.14.10', pythonKey: 'cpython-3.14.10-darwin-aarch64-none',
    uvHash: 'c'.repeat(64), receiptHash: 'd'.repeat(64), prefix: base, executable};
  const f = createResearchFixture(api, 'experiment', workspace);
  const save = async (projectId = f.project.id) => {
    const request = {projectId, requestId: randomUUID()};
    const code = await api.captureNativeCode([join(base, 'bin'), join(base, 'lib'), join(venv, 'bin'), join(venv, 'lib')], signal());
    return f.repository.pythonEnvironments.save({schemaVersion: 2, id: randomUUID(), request,
      requestHash: hash(JSON.stringify(request)), actor: {kind: 'system', id: 'roc-python-environment'},
      workspacePath: workspace, selectedExecutable, executable, prefix: venv, basePrefix: base,
      version: '3.14.10', platform: 'darwin', architecture: 'arm64', metadataHash: 'e'.repeat(64), codeHash: code.hash,
      managedRuntime: {version: runtime.version, pythonKey: runtime.pythonKey, uvHash: runtime.uvHash, receiptHash: runtime.receiptHash},
      lockFiles: ['pyproject.toml', '.python-version', 'uv.lock'].map(path => ({path, size: 30, sha256: 'f'.repeat(64)})),
      recordedAt: new Date().toISOString()});
  };
  if (receipt) await save();
  return {...f, root, workspace, base, venv, runtime, source, save,
    remove(projectId = f.project.id, options = {}) {
      return api.withProjectPythonEnvironmentsRemoved(f.repository, root, projectId,
        () => f.repository.deleteProject(projectId), signal(), {runtime: {forExistingInterpreter: async () => runtime}, ...options});
    },
    async dispose() {await f.close(); await rm(root, {recursive: true, force: true});}
  };
}

test('delete removes receipt-verified project venv and retains declarations, source and shared runtime', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.workspace, 'analysis.py'), 'print("keep")\n');
    assert.deepEqual(await f.remove(), {id: f.project.id, deleted: true});
    await assert.rejects(stat(f.venv), {code: 'ENOENT'});
    assert.equal(await readFile(join(f.workspace, 'pyproject.toml'), 'utf8'), f.source);
    assert.equal(await readFile(join(f.workspace, 'uv.lock'), 'utf8'), '# keep lock\n');
    assert.equal(await readFile(join(f.workspace, '.python-version'), 'utf8'), '3.14.10\n');
    assert.equal(await readFile(join(f.workspace, 'analysis.py'), 'utf8'), 'print("keep")\n');
    assert.equal((await stat(f.runtime.executable)).size, 32);
    assert.throws(() => f.repository.getProject(f.project.id), /research_project_not_found/u);
  } finally {await f.dispose();}
});

test('an unreceipted user venv is preserved when deleting the project', async () => {
  const f = await fixture({receipt: false});
  try {await f.remove(); assert.ok((await stat(f.venv)).isDirectory());}
  finally {await f.dispose();}
});

test('shared workspace aliases retain the venv until the final receipted project is deleted', async () => {
  const f = await fixture();
  try {
    const alias = join(f.root, 'alias'); await symlink(f.workspace, alias);
    const other = f.repository.createProject({title: 'Shared workspace', description: '', workspacePath: alias});
    await f.save(other.id);
    await f.remove(); assert.ok((await stat(f.venv)).isDirectory());
    await f.remove(other.id); await assert.rejects(stat(f.venv), {code: 'ENOENT'});
  } finally {await f.dispose();}
});

test('a historical workspace receipt of another project retains a shared venv after that project moves', async () => {
  const f = await fixture();
  try {
    const otherWorkspace = join(f.root, 'other-workspace'); await mkdir(otherWorkspace);
    const alias = join(f.root, 'alias'); await symlink(f.workspace, alias);
    const other = f.repository.createProject({title: 'Moved project', description: '', workspacePath: alias});
    await f.save(other.id); f.repository.updateProject({id: other.id, workspacePath: otherWorkspace});
    await f.remove(); assert.ok((await stat(f.venv)).isDirectory());
    await f.remove(other.id); await assert.rejects(stat(f.venv), {code: 'ENOENT'});
  } finally {await f.dispose();}
});

test('changed code, uv markers or unowned root files block deletion without losing the project receipt', async () => {
  for (const path of ['lib/python3.14/site-packages/fixture.py', 'notes.txt', '.gitignore', '.lock', 'CACHEDIR.TAG']) {
    const f = await fixture();
    try {
      await writeFile(join(f.venv, path), 'unaccepted user content\n');
      await assert.rejects(f.remove(), /research_python_cleanup_(environment_changed|unowned_files)/u);
      assert.equal(f.repository.getProject(f.project.id).id, f.project.id);
      assert.equal(f.repository.pythonEnvironments.list({projectId: f.project.id}).length, 1);
      assert.equal(await readFile(join(f.venv, path), 'utf8'), 'unaccepted user content\n');
    } finally {await f.dispose();}
  }
});

test('replacement by a venv symlink never removes its target or the project record', async () => {
  const f = await fixture();
  try {
    const target = join(f.root, 'external-environment');
    await rename(f.venv, target); await symlink(target, f.venv);
    await assert.rejects(f.remove(), /research_python_cleanup_environment_changed/u);
    assert.ok((await stat(target)).isDirectory());
    assert.equal(f.repository.getProject(f.project.id).id, f.project.id);
  } finally {await f.dispose();}
});

test('valid configuration syntax with a changed patch or interpreter home blocks deletion', async () => {
  for (const field of ['version_info', 'home']) {
    const f = await fixture();
    try {
      const config = join(f.venv, 'pyvenv.cfg');
      const bytes = await readFile(config, 'utf8');
      await writeFile(config, field === 'version_info' ? bytes.replace('version_info = 3.14.10', 'version_info = 3.14.9')
        : bytes.replace(`home = ${f.base}/bin`, `home = ${f.venv}/bin`));
      await assert.rejects(f.remove(), /research_python_(cleanup_environment_changed|venv_home_mismatch)/u);
      assert.ok((await stat(f.venv)).isDirectory());
      assert.equal(f.repository.getProject(f.project.id).id, f.project.id);
    } finally {await f.dispose();}
  }
});

test('a project joining a workspace during validation prevents venv removal', async () => {
  const f = await fixture();
  try {
    const alias = join(f.root, 'alias'); await symlink(f.workspace, alias);
    await f.remove(f.project.id, {runtime: {forExistingInterpreter: async () => {
      f.repository.createProject({title: 'New workspace user', description: '', workspacePath: alias});
      return f.runtime;
    }}});
    assert.ok((await stat(f.venv)).isDirectory());
  } finally {await f.dispose();}
});

test('workspace identity changed while verifying runtime blocks deletion', async () => {
  const f = await fixture();
  try {
    const moved = join(f.root, 'original-workspace');
    await assert.rejects(f.remove(f.project.id, {runtime: {forExistingInterpreter: async () => {
      await rename(f.workspace, moved); await symlink(moved, f.workspace); return f.runtime;
    }}}), /research_python_cleanup_environment_changed/u);
    assert.equal(await readFile(join(moved, '.venv/lib/python3.14/site-packages/fixture.py'), 'utf8'), '# accepted code\n');
    assert.equal(f.repository.getProject(f.project.id).id, f.project.id);
  } finally {await f.dispose();}
});

test('any unresolved installer process retains the project even when a later operation failed for another reason', async () => {
  const f = await fixture();
  try {
    const timestamp = new Date().toISOString();
    for (const errorCode of ['research_process_kill_failed', 'research_python_preparation_cancelled']) {
      f.repository.pythonEnvironments.saveOperation({schemaVersion: 1, id: randomUUID(),
        request: {projectId: f.project.id, requestId: randomUUID()}, actor: {kind: 'system', id: 'roc-python-environment'},
        workspacePath: f.workspace, ownerRunId: null, phase: 'failed', errorCode, environmentRef: null,
        startedAt: timestamp, updatedAt: timestamp});
    }
    await assert.rejects(f.remove(), /research_python_cleanup_process_unresolved/u);
    assert.ok((await stat(f.venv)).isDirectory());
    assert.equal(f.repository.getProject(f.project.id).id, f.project.id);
  } finally {await f.dispose();}
});
