import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';

const bundle = await build({
  entryPoints: ['src/main/services/skill-service.ts'], bundle: true, platform: 'node', format: 'esm',
  write: false, logLevel: 'silent',
  plugins: [{name: 'skill-preview-observation', setup(builder) {
    builder.onResolve({filter: /^node:fs$/}, args => args.importer.endsWith('/skill-service.ts')
      ? {path: args.path, namespace: 'preview-fs'} : undefined);
    builder.onLoad({filter: /.*/, namespace: 'preview-fs'}, () => ({loader: 'js', contents: `
      export * from 'node:fs';
      import * as fs from 'node:fs';
      export function readFileSync(...args) {
        const result = fs.readFileSync(...args);
        globalThis.skillPreviewIo.bytes += result.byteLength;
        return result;
      }
      export function openSync(...args) {
        const fd = fs.openSync(...args); globalThis.skillPreviewIo.open.add(fd); return fd;
      }
      export function readSync(fd, buffer, offset, length, position) {
        const io = globalThis.skillPreviewIo;
        if (io.failRead) throw new Error('preview_read_failed');
        const bytes = fs.readSync(fd, buffer, offset, Math.min(length, io.chunkBytes), position);
        io.bytes += bytes; return bytes;
      }
      export function closeSync(fd) {
        try { return fs.closeSync(fd); } finally { globalThis.skillPreviewIo.open.delete(fd); }
      }
    `}));
    builder.onResolve({filter: /^deepagents$/}, () => ({path: 'loader', namespace: 'preview-loader'}));
    builder.onLoad({filter: /.*/, namespace: 'preview-loader'}, () => ({loader: 'js', contents:
      'export const listSkills = () => []; export const parseSkillMetadata = () => null;'}));
  }}]
});
const {SkillService} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'roc-skill-preview-'));
  const skillRoot = join(root, 'sample');
  mkdirSync(skillRoot);
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(skillRoot, name), bytes);
  const io = {bytes: 0, open: new Set(), chunkBytes: Infinity, failRead: false};
  globalThis.skillPreviewIo = io;
  t.after(() => {delete globalThis.skillPreviewIo; rmSync(root, {recursive: true, force: true});});
  return {io, read: (relativePath, maxBytes) => new SkillService({skillsDir: root})
    .readFile({id: 'sample', relativePath, maxBytes})};
}

test('large skill text preview reads only the requested prefix', t => {
  const size = 8 * 1024 * 1024;
  const f = fixture(t, {'large.txt': Buffer.alloc(size, 'x')});
  assert.deepEqual(f.read('large.txt'), {
    id: 'sample', relativePath: 'large.txt', kind: 'text', content: 'x'.repeat(64 * 1024),
    truncated: true, sizeBytes: size
  });
  assert.equal(f.io.bytes, 64 * 1024);
  assert.equal(f.io.open.size, 0);
});

test('small text limits retain the full binary sniff and original file size', t => {
  const bytes = Buffer.alloc(8192, 'x');
  bytes[4095] = 0;
  const f = fixture(t, {'binary.dat': bytes});
  assert.deepEqual(f.read('binary.dat', 1), {
    id: 'sample', relativePath: 'binary.dat', kind: 'binary', content: '', truncated: false, sizeBytes: bytes.length
  });
  assert.equal(f.io.bytes, 4096);
  assert.equal(f.io.open.size, 0);
});

test('prefix read completes short reads and preserves UTF-8 byte truncation', t => {
  const f = fixture(t, {'unicode.txt': Buffer.from('中文 preview')});
  f.io.chunkBytes = 2;
  const result = f.read('unicode.txt', 4);
  assert.equal(result.content, Buffer.from('中文 preview').subarray(0, 4).toString('utf8'));
  assert.equal(result.truncated, true);
  assert.equal(result.sizeBytes, Buffer.byteLength('中文 preview'));
  assert.equal(f.io.open.size, 0);
});

test('preview read failure closes its file descriptor', t => {
  const f = fixture(t, {'small.txt': 'preview'});
  f.io.failRead = true;
  assert.throws(() => f.read('small.txt'), /preview_read_failed/);
  assert.equal(f.io.open.size, 0);
});

test('empty files, full images and invalid limits keep existing preview behavior', t => {
  const image = Buffer.from([137, 80, 78, 71, 0, 1]);
  const f = fixture(t, {'empty.txt': '', 'image.png': image});
  assert.deepEqual(f.read('empty.txt'), {
    id: 'sample', relativePath: 'empty.txt', kind: 'text', content: '', truncated: false, sizeBytes: 0
  });
  assert.deepEqual(f.read('image.png', 1), {
    id: 'sample', relativePath: 'image.png', kind: 'image', mediaType: 'image/png',
    content: `data:image/png;base64,${image.toString('base64')}`, truncated: false, sizeBytes: image.length
  });
  for (const limit of [0, -1, 1.5, Infinity]) {
    assert.throws(() => f.read('empty.txt', limit), {code: 'skill_file_invalid_limit'});
  }
});
