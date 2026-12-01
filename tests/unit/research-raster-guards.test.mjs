import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import UTIF from 'utif';
import {crc32, deflateSync} from 'node:zlib';
import {build} from 'esbuild';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let raster, headers, budgets, guarded, calls;
before(async () => {
  raster = await importTypeScriptModule('src/main/plugins/research/research-raster.ts', {platform: 'node',
    external: ['@napi-rs/canvas', 'utif'], tempDir: '.runtime/tmp'});
  headers = await importTypeScriptModule('src/main/plugins/research/research-raster-headers.ts', {platform: 'node'});
  budgets = await importTypeScriptModule('src/main/plugins/research/research-raster-budget.ts', {platform: 'node'});
  calls = {native: 0, tiff: 0}; globalThis.__rasterGuardCalls = calls;
  const result = await build({entryPoints: ['src/main/plugins/research/research-raster.ts'], bundle: true,
    write: false, platform: 'node', format: 'esm', plugins: [{name: 'decoder-call-guard', setup(builder) {
      builder.onResolve({filter: /^(@napi-rs\/canvas|utif)$/}, args => ({path: args.path, namespace: 'guard'}));
      builder.onLoad({filter: /.*/, namespace: 'guard'}, args => ({loader: 'js', contents: args.path === 'utif' ?
        'globalThis.__rasterGuardCalls.tiff++; export default {decode(){throw new Error("unexpected_tiff_decode")}};' :
        'export function loadImage(){globalThis.__rasterGuardCalls.native++; throw new Error("unexpected_native_decode")}; export function createCanvas(){throw new Error("unexpected_canvas")};'}));
    }}]});
  guarded = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
});

function png(width, height) {
  const bytes = Buffer.alloc(45); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  bytes[24] = 8; bytes[25] = 6; bytes.write('IEND', 37); return bytes;
}
function bmp(width, height, core = false) {
  const bytes = Buffer.alloc(core ? 30 : 58); bytes.write('BM'); bytes.writeUInt32LE(bytes.length, 2);
  bytes.writeUInt32LE(core ? 26 : 54, 10); bytes.writeUInt32LE(core ? 12 : 40, 14);
  if (core) {bytes.writeUInt16LE(width, 18); bytes.writeUInt16LE(height, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt16LE(24, 24);}
  else {bytes.writeInt32LE(width, 18); bytes.writeInt32LE(height, 22); bytes.writeUInt16LE(1, 26); bytes.writeUInt16LE(24, 28);}
  bytes.set([30, 60, 90], core ? 26 : 54); return bytes;
}
function jpeg(width, height, progressive = false) {
  const bytes = Buffer.from([255, 216, 255, progressive ? 194 : 192, 0, 11, 8, 0, 0, 0, 0, 1, 1, 17, 0, 255, 217]);
  bytes.writeUInt16BE(height, 7); bytes.writeUInt16BE(width, 9); return bytes;
}
function webp(width, height) {
  const bytes = Buffer.alloc(30); bytes.write('RIFF'); bytes.writeUInt32LE(22, 4); bytes.write('WEBPVP8X', 8);
  bytes.writeUInt32LE(10, 16); bytes.writeUIntLE(width - 1, 24, 3); bytes.writeUIntLE(height - 1, 27, 3); return bytes;
}
function exifJpeg(bytes, orientation) {
  const data = Buffer.alloc(32); data.write('Exif'); data.write('II', 6); data.writeUInt16LE(42, 8); data.writeUInt32LE(8, 10);
  data.writeUInt16LE(1, 14); data.writeUInt16LE(0x112, 16); data.writeUInt16LE(3, 18); data.writeUInt32LE(1, 20); data.writeUInt16LE(orientation, 24);
  const marker = Buffer.from([255, 225, 0, 0]); marker.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([bytes.subarray(0, 2), marker, data, bytes.subarray(2)]);
}
function pngChunk(kind, data) {
  const bytes = Buffer.alloc(data.length + 12); bytes.writeUInt32BE(data.length); bytes.write(kind, 4); data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4); return bytes;
}
function webpChunk(kind, data) {
  const bytes = Buffer.alloc(data.length + 8 + (data.length & 1)); bytes.write(kind); bytes.writeUInt32LE(data.length, 4); data.copy(bytes, 8); return bytes;
}
function riff(...chunks) {
  const bytes = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), ...chunks]); bytes.writeUInt32LE(bytes.length - 8, 4); return bytes;
}
function ifdFixture(entries, next = 0, little = true, payload = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(8 + 2 + entries.length * 12 + 4 + payload.length);
  const u16 = (value, offset) => little ? bytes.writeUInt16LE(value, offset) : bytes.writeUInt16BE(value, offset);
  const u32 = (value, offset) => little ? bytes.writeUInt32LE(value, offset) : bytes.writeUInt32BE(value, offset);
  bytes.write(little ? 'II' : 'MM'); u16(42, 2); u32(8, 4); u16(entries.length, 8);
  entries.forEach(([tag, type, count, value], index) => {const offset = 10 + index * 12;
    u16(tag, offset); u16(type, offset + 2); u32(count, offset + 4);
    if (type === 3 && count === 1) u16(value, offset + 8); else u32(value, offset + 8);});
  u32(next, bytes.length - payload.length - 4); payload.copy(bytes, bytes.length - payload.length); return bytes;
}
function grayTiff(options = {}, little = true) {
  const raw = Buffer.from([11, 27, 50, 63, 93, 127]);
  const payload = options.payload ?? (options.compression === 8 ? deflateSync(raw) : raw);
  const tags = {256: [4, 2], 257: [4, 3], 258: [3, 8], 259: [3, options.compression ?? 1], 262: [3, 1],
    273: [4, 0], 277: [3, 1], 278: [4, 3], 279: [4, payload.length], ...options.tags};
  tags[273][1] = 8 + 2 + Object.keys(tags).length * 12 + 4;
  return ifdFixture(Object.entries(tags).map(([tag, [type, value]]) => [Number(tag), type, 1, value]), 0, little, payload);
}

test('oversized and malformed raster headers reject before native or TIFF decoders', async () => {
  const inputs = [[png(5001, 5000), '.png'], [jpeg(65535, 65535), '.jpg'], [webp(5001, 5000), '.webp'],
    [bmp(5001, -5000), '.bmp'], [png(1, 1).subarray(0, 20), '.png'], [jpeg(1, 1).subarray(0, 8), '.jpeg'],
    [Buffer.from('<svg width="10" height="10"/>'), '.png'], [png(1, 1), '.jpg']];
  for (const [bytes, extension] of inputs) await assert.rejects(guarded.decodeRasterDocument(bytes, extension), /research_image_/);
  assert.deepEqual(calls, {native: 0, tiff: 0});
});

test('bounded JPEG marker walking and EXIF rotation preserve real decoder geometry', async () => {
  assert.deepEqual(headers.inspectRasterHeader(jpeg(31, 19, true), '.jpeg'), {width: 31, height: 19});
  const canvas = createCanvas(2, 3); let source;
  try {source = await canvas.encode('jpeg');} finally {canvas.width = 0; canvas.height = 0;}
  for (const orientation of [1, 6, 8]) {
    const bytes = exifJpeg(source, orientation), expected = await loadImage(bytes);
    const document = await raster.decodeRasterDocument(bytes, '.jpg'), page = await document.page(1);
    assert.deepEqual(document.dimensions, [{width: expected.width, height: expected.height}]);
    assert.equal(page.width, expected.width); assert.equal(page.height, expected.height);
  }
});

test('supported PNG/JPEG/WebP/BMP formats retain decoded pixels with header preflight', async () => {
  const canvas = createCanvas(2, 3), context = canvas.getContext('2d');
  context.fillStyle = '#123456'; context.fillRect(0, 0, 2, 3);
  try {
    for (const format of ['png', 'jpeg', 'webp']) {
      const bytes = await canvas.encode(format), source = await loadImage(bytes);
      const document = await raster.decodeRasterDocument(bytes, `.${format}`), page = await document.page(1);
      assert.equal(page.width, source.width); assert.equal(page.height, source.height);
      const target = createCanvas(source.width, source.height);
      try {const ctx = target.getContext('2d'); ctx.drawImage(source, 0, 0);
        assert.deepEqual(page.data, new Uint8Array(ctx.getImageData(0, 0, source.width, source.height).data));
      } finally {target.width = 0; target.height = 0;}
    }
  } finally {canvas.width = 0; canvas.height = 0;}
  for (const source of [bmp(1, 1), bmp(1, -1), bmp(1, 1, true)]) {
    const document = await raster.decodeRasterDocument(source, '.bmp'), page = await document.page(1);
    assert.deepEqual([page.width, page.height], [1, 1]);
  }
});

test('TIFF cycles, giant tag vectors, deep metadata and tiny images with huge scratch reject before UTIF', async () => {
  const dimensions = [[256, 4, 1, 1], [257, 4, 1, 1]];
  for (const bytes of [ifdFixture(dimensions, 8), ifdFixture([...dimensions, [258, 3, 0x7fffffff, 8]]),
    ifdFixture([...dimensions, [330, 4, 1, 8]]), ifdFixture([...dimensions, [37500, 7, 8, 8]]),
    ifdFixture([...dimensions, [277, 3, 1, 65535]]),
    ifdFixture([...dimensions, [322, 4, 1, 100000], [323, 4, 1, 100000]])]) {
    await assert.rejects(guarded.decodeRasterDocument(bytes, '.tiff'), /research_image_/);
  }
  assert.deepEqual(calls, {native: 0, tiff: 0});
});

test('TIFF LZW and CCITT reject before UTIF even when declared pixels are tiny', async () => {
  // These bytes reproduced an unterminated LZW loop and oversized G4 run expansion.
  // Keep them behind the decoder spy: this regression must never execute either codec.
  const faxBits = '001' + '000000011111'.repeat(4) + '00110101' + '0000110111';
  const padded = faxBits.padEnd(Math.ceil(faxBits.length / 8) * 8, '0');
  const fax = Buffer.from(Array.from({length: padded.length / 8}, (_, index) => parseInt(padded.slice(index * 8, index * 8 + 8), 2)));
  for (const [compression, payload] of [[5, Buffer.from([0, 0, 0])], [4, fax], [3, fax]]) {
    const entries = [[256, 4, 1, 1], [257, 4, 1, 1], [258, 3, 1, 1], [259, 3, 1, compression],
      [262, 3, 1, 1], [273, 4, 1, 0], [277, 3, 1, 1], [278, 4, 1, 1], [279, 4, 1, payload.length]];
    entries[5][3] = 8 + 2 + entries.length * 12 + 4;
    await assert.rejects(guarded.decodeRasterDocument(ifdFixture(entries, 0, true, payload), '.tif'),
      /research_image_compression_unsupported/, `compression ${compression}`);
  }
  assert.deepEqual(calls, {native: 0, tiff: 0});
});

test('TIFF PackBits and Thunder reject truncated or excess runs before UTIF', async () => {
  for (const payload of [Buffer.from([5, 11]), Buffer.from([251]), Buffer.from([129, 42]), Buffer.from([254, 42])]) {
    await assert.rejects(guarded.decodeRasterDocument(grayTiff({compression: 32773, payload}), '.tif'), /research_image_decompression_limit/);
  }
  for (const payload of [Buffer.from([63]), Buffer.from([193]), Buffer.from([193, 63, 0])]) {
    await assert.rejects(guarded.decodeRasterDocument(grayTiff({compression: 32809, payload, tags: {258: [3, 4]}}), '.tif'),
      /research_image_decompression_limit/);
  }
  assert.deepEqual(calls, {native: 0, tiff: 0});
});

test('bounded TIFF PackBits and Thunder preserve literal, repeated and delta samples', async () => {
  for (const [payload, values] of [[Buffer.from([5, 11, 27, 50, 63, 93, 127]), [11, 27, 50, 63, 93, 127]],
    [Buffer.from([251, 42]), Array(6).fill(42)], [Buffer.from([128, 251, 42]), Array(6).fill(42)]]) {
    const document = await raster.decodeRasterDocument(grayTiff({compression: 32773, payload}), '.tif');
    assert.deepEqual([...(await document.page(1)).data], values.flatMap(value => [value, value, value, 255]));
  }
  for (const [payload, values] of [[Buffer.from([193, 5]), Array(6).fill(238)],
    [Buffer.from([200, 85, 137, 0]), [8, 9, 10, 11, 12, 13].map(value => (15 - value) * 17)]]) {
    const document = await raster.decodeRasterDocument(grayTiff({compression: 32809, payload, tags: {258: [3, 4], 262: [3, 0]}}), '.tif');
    assert.deepEqual([...(await document.page(1)).data], values.flatMap(value => [value, value, value, 255]));
  }
});

test('TIFF declared total pixels and decompressed strip bytes are bounded before pixel decode', async () => {
  const records = Array.from({length: 41}, () => ({t256: [5000], t257: [5000]}));
  await assert.rejects(guarded.decodeRasterDocument(Buffer.from(UTIF.encode(records)), '.tif'), /research_image_/);
  const compressed = deflateSync(Buffer.alloc(64, 1));
  const entry = {t256: [1], t257: [1], t258: [8, 8, 8, 8], t259: [8], t262: [2], t273: [0], t277: [4], t278: [1], t279: [compressed.length]};
  entry.t273 = [UTIF.encode([entry]).byteLength];
  const bytes = Buffer.concat([Buffer.from(UTIF.encode([entry])), compressed]);
  await assert.rejects(raster.decodeRasterDocument(bytes, '.tif'), /research_image_/);
});

test('compressed PNG metadata and late JPEG dimension changes reject before native decode', async () => {
  const compressed = deflateSync(Buffer.alloc(budgets.researchRasterLimits.maxMetadataBytes + 1));
  const text = pngChunk('zTXt', Buffer.concat([Buffer.from('name\0\0'), compressed]));
  const bytes = Buffer.concat([png(1, 1).subarray(0, 33), text, pngChunk('IEND', Buffer.alloc(0))]);
  await assert.rejects(guarded.decodeRasterDocument(bytes, '.png'), /research_image_metadata_limit/);
  const tooManyComponents = jpeg(1, 1); tooManyComponents[11] = 255;
  await assert.rejects(guarded.decodeRasterDocument(tooManyComponents, '.jpeg'), /research_image_/);
  const lateHeight = Buffer.concat([jpeg(1, 1).subarray(0, 15), Buffer.from([255, 218, 0, 8, 1, 1, 0, 0, 63, 0,
    1, 255, 0, 2, 255, 220, 0, 4, 255, 255, 255, 217])]);
  await assert.rejects(guarded.decodeRasterDocument(lateHeight, '.jpg'), /research_image_/);
  assert.deepEqual(calls, {native: 0, tiff: 0});
});

test('WebP lossless and extended EXIF preserve native dimensions and animation is rejected', async () => {
  const canvas = createCanvas(2, 3); canvas.getContext('2d').fillRect(0, 0, 2, 3);
  try {
    const encoded = await canvas.encode('webp', 100);
    let frame;
    for (let offset = 12; offset < encoded.length;) {
      const length = encoded.readUInt32LE(offset + 4), end = offset + 8 + length + (length & 1);
      if (encoded.toString('ascii', offset, offset + 4) === 'VP8L') frame = encoded.subarray(offset, end);
      offset = end;
    }
    assert.ok(frame, 'real WebP lossless encoder produced a VP8L frame');
    const lossless = riff(frame);
    const extended = Buffer.alloc(10); extended[0] = 8; extended.writeUIntLE(1, 4, 3); extended.writeUIntLE(2, 7, 3);
    const exif = exifJpeg(Buffer.from([255, 216]), 6).subarray(6);
    for (const bytes of [encoded, lossless, riff(webpChunk('VP8X', extended), frame, webpChunk('EXIF', exif))]) {
      const expected = await loadImage(bytes), document = await raster.decodeRasterDocument(bytes, '.webp'), page = await document.page(1);
      assert.deepEqual(document.dimensions, [{width: expected.width, height: expected.height}]);
      assert.deepEqual([page.width, page.height], [expected.width, expected.height]);
    }
    extended[0] = 2;
    await assert.rejects(guarded.decodeRasterDocument(riff(webpChunk('VP8X', extended)), '.webp'), /research_image_animation_unsupported/);
  } finally {canvas.width = 0; canvas.height = 0;}
});

test('PNG EXIF orientation and small compressed text match the native decoder', async () => {
  const canvas = createCanvas(2, 3); let source;
  try {source = await canvas.encode('png');} finally {canvas.width = 0; canvas.height = 0;}
  const exif = exifJpeg(Buffer.from([255, 216]), 6).subarray(12);
  const bytes = Buffer.concat([source.subarray(0, 33), pngChunk('eXIf', exif),
    pngChunk('zTXt', Buffer.concat([Buffer.from('caption\0\0'), deflateSync(Buffer.from('bounded text'))])), source.subarray(33)]);
  const expected = await loadImage(bytes), document = await raster.decodeRasterDocument(bytes, '.png'), page = await document.page(1);
  assert.deepEqual([page.width, page.height], [expected.width, expected.height]);
});

test('per-document decode budget rejects repeated work before starting another decoder', () => {
  const account = budgets.rasterDecodeBudget();
  for (let index = 0; index < 40; index++) account({width: 5000, height: 5000});
  assert.throws(() => account({width: 1, height: 1}), /research_image_pixel_budget/);
  const calls = budgets.rasterDecodeBudget();
  for (let index = 0; index < 500; index++) calls({width: 1, height: 1});
  assert.throws(() => calls({width: 1, height: 1}), /research_image_pixel_budget/);
});

test('little/big endian TIFF and bounded Deflate preserve grayscale samples', async () => {
  for (const little of [true, false]) for (const compression of [1, 8]) {
    const document = await raster.decodeRasterDocument(grayTiff({compression}, little), '.tiff'), page = await document.page(1);
    assert.deepEqual(document.dimensions, [{width: 2, height: 3}]);
    assert.deepEqual([...page.data], [11, 27, 50, 63, 93, 127].flatMap(value => [value, value, value, 255]));
  }
});

test('valid TIFF strip defaults remain supported while predictor workload is bounded', async () => {
  const document = await raster.decodeRasterDocument(grayTiff({tags: {278: [4, 0xffffffff]}}), '.tif');
  assert.equal((await document.page(1)).data.length, 24);
  await assert.rejects(guarded.decodeRasterDocument(grayTiff({tags: {278: [4, 0xffffffff], 317: [3, 2]}}), '.tif'), /research_image_metadata_limit/);
  await assert.rejects(guarded.decodeRasterDocument(grayTiff({tags: {258: [3, 32], 277: [3, 65535]}}), '.tif'), /research_image_metadata_limit/);
  await assert.rejects(guarded.decodeRasterDocument(grayTiff({tags: {322: [4, 100000], 323: [4, 100000]}}), '.tif'), /research_image_metadata_limit/);
});

test('TIFF nested EXIF must be acyclic and JPEG strip dimensions must match declared pixels', async () => {
  await assert.rejects(guarded.decodeRasterDocument(grayTiff({tags: {34665: [4, 8]}}), '.tif'), /research_image_header_invalid/);
  const canvas = createCanvas(2, 3); let payload;
  try {payload = await canvas.encode('jpeg');} finally {canvas.width = 0; canvas.height = 0;}
  const entry = {t256: [2], t257: [3], t258: [8, 8, 8], t259: [7], t262: [6], t273: [0], t277: [3], t278: [3], t279: [payload.length]};
  entry.t273 = [UTIF.encode([entry]).byteLength];
  const bytes = Buffer.concat([Buffer.from(UTIF.encode([entry])), payload]);
  const document = await raster.decodeRasterDocument(bytes, '.tif'), page = await document.page(1);
  assert.deepEqual([page.width, page.height, page.data.length], [2, 3, 24]);
  entry.t256 = [1];
  await assert.rejects(guarded.decodeRasterDocument(Buffer.concat([Buffer.from(UTIF.encode([entry])), payload]), '.tif'), /research_image_header_invalid/);
});

test('TIFF rejects mixed strip and tile layouts before UTIF can choose an unchecked offset vector', async () => {
  const bytes = grayTiff({tags: {322: [4, 2], 323: [4, 3], 324: [4, 0], 325: [4, 6]}});
  const count = bytes.readUInt16LE(8), payloadOffset = 8 + 2 + count * 12 + 4;
  for (let index = 0; index < count; index++) {
    const offset = 10 + index * 12;
    if (bytes.readUInt16LE(offset) === 324) bytes.writeUInt32LE(payloadOffset, offset + 8);
  }
  await assert.rejects(guarded.decodeRasterDocument(bytes, '.tif'), /research_image_header_invalid/);
  assert.deepEqual(calls, {native: 0, tiff: 0});
});

test('bounded tiled TIFF retains its pixels', async () => {
  const entries = [[256, 4, 1, 2], [257, 4, 1, 3], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
    [277, 3, 1, 1], [322, 4, 1, 2], [323, 4, 1, 3], [324, 4, 1, 0], [325, 4, 1, 6]];
  entries[8][3] = 8 + 2 + entries.length * 12 + 4;
  const document = await raster.decodeRasterDocument(ifdFixture(entries, 0, true, Buffer.from([11, 27, 50, 63, 93, 127])), '.tif');
  assert.deepEqual([...(await document.page(1)).data], [11, 27, 50, 63, 93, 127].flatMap(value => [value, value, value, 255]));
});
