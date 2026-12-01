import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, truncate, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {inspectResearchFile} = await importTypeScriptModule('src/main/plugins/research/research-files.ts',
  {platform: 'node', tempDir: '.runtime/tmp'});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(operation) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-file-inspection-')));
  const path = join(root, 'source.pdf');
  try {
    const file = await open(path, 'wx');
    await file.truncate(16 * 1024 * 1024);
    const prototype = Object.getPrototypeOf(file);
    await file.close();
    await operation({root, path, prototype});
  } finally {await rm(root, {recursive: true, force: true});}
}

test('source inspection preserves digest and byte count with a bounded reusable read buffer', async () => {
  await fixture(async ({root, path, prototype}) => {
    const expected = hash(await readFile(path)), read = prototype.read;
    const buffers = new Set();
    prototype.read = async function(buffer, ...args) {buffers.add(buffer); return await read.call(this, buffer, ...args);};
    try {
      assert.deepEqual(await inspectResearchFile(root, 'source.pdf', 16 * 1024 * 1024),
        {sha256: expected, bytes: 16 * 1024 * 1024});
      assert.equal(buffers.size, 1);
      assert.ok([...buffers].every(buffer => buffer.length <= 1024 * 1024));
    } finally {prototype.read = read;}
    await writeFile(path, '');
    assert.deepEqual(await inspectResearchFile(root, 'source.pdf', 0), {sha256: hash(''), bytes: 0});
  });
});

test('source inspection rejects oversized, non-file and symlink sources', async () => {
  await fixture(async ({root}) => {
    await assert.rejects(inspectResearchFile(root, 'source.pdf', 1), /research_file_size_invalid/);
    await assert.rejects(inspectResearchFile(root, 'source.pdf', Infinity), /research_file_size_invalid/);
    await mkdir(join(root, 'directory.pdf'));
    await assert.rejects(inspectResearchFile(root, 'directory.pdf', 1), /research_file_size_invalid/);
    await symlink(join(root, 'source.pdf'), join(root, 'link.pdf'));
    await assert.rejects(inspectResearchFile(root, 'link.pdf', 32 * 1024 * 1024), /research_path_symlink/);
    await assert.rejects(inspectResearchFile(root, '../source.pdf', 32 * 1024 * 1024), /research_relative_path_invalid/);
  });
});

for (const change of ['grow', 'truncate', 'replace', 'rewrite']) {
  test(`source inspection rejects ${change} during reads`, async () => {
    await fixture(async ({root, path, prototype}) => {
      const read = prototype.read;
      let changed = false;
      prototype.read = async function(...args) {
        const result = await read.apply(this, args);
        if (!changed) {
          changed = true;
          if (change === 'grow') await truncate(path, 17 * 1024 * 1024);
          if (change === 'truncate') await truncate(path, 1);
          if (change === 'replace') {await rename(path, `${path}.old`); await writeFile(path, 'replacement');}
          if (change === 'rewrite') {const other = await open(path, 'r+'); try {await other.write(Buffer.from('changed'), 0, 7, 0);} finally {await other.close();}}
        }
        return result;
      };
      try {await assert.rejects(inspectResearchFile(root, 'source.pdf', 32 * 1024 * 1024), /research_file_changed_during_read/);}
      finally {prototype.read = read;}
      assert.equal(changed, true);
    });
  });
}

test('pre-aborted and mid-read cancellation stop inspection and release the file handle', async () => {
  await fixture(async ({root, path, prototype}) => {
    await assert.rejects(inspectResearchFile(root, 'absent.pdf', 1, AbortSignal.abort()), {name: 'AbortError'});
    const controller = new AbortController(), read = prototype.read;
    let handle, reads = 0;
    prototype.read = async function(...args) {
      handle = this; reads++;
      const result = await read.apply(this, args);
      controller.abort();
      return result;
    };
    try {await assert.rejects(inspectResearchFile(root, 'source.pdf', 32 * 1024 * 1024, controller.signal), {name: 'AbortError'});}
    finally {prototype.read = read;}
    assert.equal(reads, 1);
    assert.equal(handle.fd, -1);
    assert.equal((await readFile(path)).length, 16 * 1024 * 1024);
  });
});
