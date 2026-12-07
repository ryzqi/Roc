import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {crc32, deflateSync} from 'node:zlib';
import {build} from 'esbuild';

const MiB = 1024 ** 2;
const hash = b => createHash('sha256').update(b).digest('hex');
function chunk(name, data) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length); bytes.write(name, 4, 4, 'ascii'); data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
// A valid grayscale PNG with a large ancillary text chunk; no compression bomb.
function png(width, padding = 4 * MiB) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(1, 4); header[8] = 8;
  const text = Buffer.alloc(padding, 65); text.write('note\0', 0, 'latin1');
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('tEXt', text),
    chunk('IDAT', deflateSync(Buffer.alloc(1 + width))), chunk('IEND', Buffer.alloc(0))]);
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-scientific-image-')));
  const key = 'scientific-image:' + randomUUID();
  const state = {reads: [], decodes: 0, shortHeader: false, onDecode: null};
  globalThis[key] = state;
  t.after(async () => {delete globalThis[key]; await rm(root, {recursive: true, force: true});});
  // Retain the real filesystem, verification and hashing. Interpose only to observe
  // the actual read buffers; native decoding has no bearing on this I/O bound.
  const {outputFiles} = await build({entryPoints: ['src/main/plugins/research/scientific-context-image.ts'],
    bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    plugins: [{name: 'bounded-image-read', setup(builder) {
      builder.onResolve({filter: /^node:fs\/promises$/}, args => args.namespace === 'probe' ?
        {path: args.path, external: true} : {path: 'fs', namespace: 'probe'});
      builder.onResolve({filter: /^@napi-rs\/canvas$/}, () => ({path: 'canvas', namespace: 'probe'}));
      builder.onLoad({filter: /^fs$/, namespace: 'probe'}, () => ({contents: `
        export * from 'node:fs/promises'; import {open as actual} from 'node:fs/promises';
        export async function open(...args) {
          const file = await actual(...args), state = globalThis[${JSON.stringify(key)}];
          const read = file.read.bind(file);
          file.read = async (buffer, offset, length, position) => {
            const result = await read(buffer, offset, state.shortHeader && buffer.length === 33 ? Math.min(length, 5) : length, position);
            state.reads.push({capacity: buffer.length, bytes: result.bytesRead, postDecode: state.decodes > 0}); return result;
          };
          return file;
        }`}));
      builder.onLoad({filter: /^canvas$/, namespace: 'probe'}, () => ({contents: `
        export async function loadImage(bytes) {
          const state = globalThis[${JSON.stringify(key)}]; state.decodes++; await state.onDecode?.();
          return {width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20)};
        }
        export function createCanvas() {throw new Error('unexpected canvas');}`}));
    }}]});
  const {scientificVisualAssetReader} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
  const file = {root, path: 'crop.png', storage: 'library', assetId: 'crop', size: null, sha256: null};
  const read = scientificVisualAssetReader(async () => file);
  const paper = {ir: {figures: [{id: 'figure-1', sourceLocator: 'page-1'}], tables: []}};
  return {state, file, read: () => read(paper, 'figure-1', 1600, new AbortController().signal),
    save: bytes => writeFile(join(root, file.path), bytes)};
}
const bytesRead = rows => rows.reduce((n, r) => n + r.bytes, 0);

test('oversized and malformed crops are fully hash-checked in bounded reads, without decoding', async t => {
  const {state, file, read, save} = await fixture(t);
  const bytes = png(1601); await save(bytes); file.size = bytes.length; file.sha256 = hash(bytes);
  state.shortHeader = true;
  assert.deepEqual(await read(), {asset: null, reason: 'image_dimension_budget_exceeded'});
  assert.equal(bytesRead(state.reads), bytes.length + 33);
  assert.ok(state.reads.every(r => r.capacity <= MiB)); assert.equal(state.decodes, 0);
  bytes[bytes.length - 1] ^= 1; await save(bytes);
  await assert.rejects(read(), /research_scientific_context_image_changed/);
  bytes[0] = 0; file.sha256 = hash(bytes); await save(bytes);
  await assert.rejects(read(), /research_scientific_context_image_invalid/);
  assert.ok(state.reads.every(r => r.capacity <= MiB)); assert.equal(state.decodes, 0);
});

test('accepted crop preserves its exact bytes and receipt; post-decode recheck uses at most 1 MiB', async t => {
  const {state, file, read, save} = await fixture(t);
  const bytes = png(1600); await save(bytes); file.sha256 = hash(bytes); file.size = bytes.length;
  const {asset, reason} = await read(); assert.equal(reason, null);
  assert.ok(asset.bytes.equals(bytes)); assert.equal(asset.image.sha256, file.sha256); assert.equal(asset.image.size, bytes.length);
  assert.equal(asset.image.width, 1600); assert.equal(asset.image.height, 1); asset.assertCurrent();
  const after = state.reads.filter(r => r.postDecode); assert.equal(bytesRead(after), bytes.length);
  assert.ok(after.every(r => r.capacity <= MiB)); assert.equal(bytesRead(state.reads), bytes.length * 2 + 33);
  state.onDecode = async () => {const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1; await save(changed);};
  await assert.rejects(read(), /research_scientific_context_image_changed/);
});
