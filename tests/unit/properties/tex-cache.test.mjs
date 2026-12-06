import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {asyncProperty, fc} from '../../property-support.mjs';

const {ensureTexBundleZip, verifyTexBundleZip} = await importTypeScriptModule('scripts/research/tex-bundle-cache.ts', {
  platform: 'node', external: ['yauzl'], tempDir: resolve('.runtime/tmp')
});

async function sourceArchive(root, content) {
  const contents = join(root, 'contents');
  await mkdir(contents, {recursive: true});
  await writeFile(join(contents, 'tectonic-format-latex.tex'), '\\input article.cls\n');
  await writeFile(join(contents, 'article.cls'), content);
  await writeFile(join(contents, 'extra.sty'), 'optional package\n');
  const source = join(root, 'source.tar');
  execFileSync('/usr/bin/tar', ['-cf', source, '-C', contents, 'tectonic-format-latex.tex', 'article.cls', 'extra.sty'],
    {env: {...process.env, COPYFILE_DISABLE: '1'}});
  return source;
}

asyncProperty(['ab872e4', 'd226a02'], 'TeX cache repairs generated CRC corruption and binds selected bytes to the source archive',
  [fc.uint8Array({minLength: 1, maxLength: 2048}), fc.boolean(), fc.constantFrom('local', 'central', 'both')],
  async (content, extra, headers) => {
    const root = await mkdtemp(join(tmpdir(), 'roc-property-tex-cache-'));
    try {
      const source = await sourceArchive(root, content), destination = join(root, 'bundle.zip');
      const selected = ['article.cls', 'tectonic-format-latex.tex', ...(extra ? ['extra.sty'] : [])];
      await ensureTexBundleZip(source, destination, selected);
      const original = await readFile(destination);
      await ensureTexBundleZip(source, destination, selected);
      assert.deepEqual(await readFile(destination), original);
      const damaged = Buffer.from(original);
      const central = damaged.readUInt32LE(damaged.length - 22 + 16);
      const local = damaged.readUInt32LE(central + 42);
      assert.equal(damaged.readUInt32LE(central), 0x02014b50);
      assert.equal(damaged.readUInt32LE(local), 0x04034b50);
      if (headers !== 'central') damaged[local + 14] ^= 1;
      if (headers !== 'local') damaged[central + 16] ^= 1;
      await writeFile(destination, damaged);
      await assert.rejects(verifyTexBundleZip(destination, selected, source), /research_tex_bundle_cache_invalid/);
      await ensureTexBundleZip(source, destination, selected);
      assert.deepEqual(await readFile(destination), original);
      const replacement = await sourceArchive(root, Buffer.concat([Buffer.from(content), Buffer.from('changed')]));
      await assert.rejects(verifyTexBundleZip(destination, selected, replacement), /research_tex_bundle_cache_invalid/);
      await ensureTexBundleZip(replacement, destination, selected);
      await verifyTexBundleZip(destination, selected, replacement);
      const changed = await readFile(destination);
      assert.notDeepEqual(changed, original);
      await rm(replacement);
      await assert.rejects(ensureTexBundleZip(replacement, destination, selected), {code: 'ENOENT'});
      assert.deepEqual(await readFile(destination), changed);
    } finally {await rm(root, {recursive: true, force: true});}
  });
