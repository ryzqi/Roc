import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const { protectPythonRuntime } = await importTypeScriptModule('src/main/plugins/research/python-runtime-protection.ts', { platform: 'node' });
const exec = promisify(execFile), signal = () => new AbortController().signal;
const acl = async paths => (await exec('/bin/ls', ['-ldeq', ...paths], { env: { LC_ALL: 'C' } })).stdout;

test('runtime ACL blocks writes and new caches, preserves modes/unrelated ACLs, and still permits deletion', async () => {
  const root = await realpath(await mkdtemp('/private/tmp/roc-python-protection-'));
  try {
    const file = join(root, 'existing cache\n.pyc');
    await writeFile(file, 'original');
    await exec('/bin/chmod', ['+a', 'everyone allow readextattr', file]);
    const paths = [root, file], modes = await Promise.all(paths.map(async path => (await lstat(path)).mode));
    assert.equal(await protectPythonRuntime(root, paths, signal()), true);
    assert.deepEqual(await Promise.all(paths.map(async path => (await lstat(path)).mode)), modes);
    assert.match(await acl([file]), /group:everyone allow readextattr/u);
    await assert.rejects(writeFile(file, 'changed'), { code: 'EACCES' });
    await assert.rejects(appendFile(file, 'changed'), { code: 'EACCES' });
    await assert.rejects(writeFile(join(root, 'cache.pyc.tmp'), 'new'), { code: 'EACCES' });
    await assert.rejects(mkdir(join(root, '__pycache__')), { code: 'EACCES' });
    assert.equal(await readFile(file, 'utf8'), 'original');
    const before = await Promise.all(paths.map(path => lstat(path, { bigint: true })));
    const protectedAcl = await acl(paths);
    assert.equal(await protectPythonRuntime(root, paths, signal()), false);
    const after = await Promise.all(paths.map(path => lstat(path, { bigint: true })));
    assert.deepEqual(after.map(info => info.ctimeNs), before.map(info => info.ctimeNs));
    assert.equal(await acl(paths), protectedAcl);
  } finally { await rm(root, { recursive: true, force: true }); }
  await assert.rejects(lstat(root), { code: 'ENOENT' });
});

test('explicit runtime entries never follow file or directory symlinks or mutate outside paths', async () => {
  const root = await realpath(await mkdtemp('/private/tmp/roc-python-protection-links-'));
  try {
    const prefix = join(root, 'runtime'), outside = join(root, 'outside'), file = join(outside, 'file');
    await mkdir(prefix); await mkdir(outside); await writeFile(file, 'external');
    const own = join(prefix, 'own'); await writeFile(own, 'owned');
    const links = [join(prefix, 'file-link'), join(prefix, 'directory-link')];
    await symlink(file, links[0]); await symlink(outside, links[1]);
    const before = await acl([outside, file]);
    assert.equal(await protectPythonRuntime(prefix, [prefix, own], signal()), true);
    for (const path of [...links, join(links[1], 'file'), file]) {
      await assert.rejects(protectPythonRuntime(prefix, [path], signal()), /research_python_runtime_protection_failed/u);
    }
    assert.equal(await acl([outside, file]), before);
    await appendFile(file, ' unchanged protection'); await writeFile(join(outside, 'new'), 'allowed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cancellation and partial protection never report success; retry finishes and cleanup remains possible', async () => {
  const root = await realpath(await mkdtemp('/private/tmp/roc-python-protection-retry-'));
  try {
    const paths = [root];
    for (let index = 0; index < 65; index += 1) {
      const path = join(root, `file-${index}`); await writeFile(path, 'original'); paths.push(path);
    }
    const controller = new AbortController(), reason = new Error('cancelled-protection');
    controller.abort(reason);
    const before = await acl(paths);
    await assert.rejects(protectPythonRuntime(root, paths, controller.signal), error => error === reason);
    assert.equal(await acl(paths), before);
    await assert.rejects(protectPythonRuntime(root, [...paths.slice(0, 64), join(root, 'missing')], signal()),
      /research_python_runtime_protection_failed/u);
    await assert.rejects(writeFile(paths[1], 'changed'), { code: 'EACCES' });
    await writeFile(paths[65], 'still writable');
    assert.equal(await protectPythonRuntime(root, paths, signal()), true);
    await assert.rejects(writeFile(paths[65], 'changed'), { code: 'EACCES' });
    assert.equal(await protectPythonRuntime(root, paths, signal()), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
