import {inflateSync} from 'node:zlib';
import {researchJobError} from './research-job';
import {assertRasterDocumentBudget, assertRasterSize, researchRasterLimits as limits,
  type RasterDimensions} from './research-raster-budget';

const invalid = (): never => researchJobError('research_image_header_invalid');
const limit = (): never => researchJobError('research_image_metadata_limit');
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function range(bytes: Buffer, offset: number, size: number): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset > bytes.length - size) invalid();
}
function dimensions(width: number, height: number, orientation = 1): RasterDimensions {
  assertRasterSize(width, height);
  return orientation >= 5 ? {width: height, height: width} : {width, height};
}
function sameSize(first: RasterDimensions, second: RasterDimensions): boolean {
  return first.width === second.width && first.height === second.height;
}
function expandedMetadataLength(kind: string, data: Buffer, remaining: number): number {
  if (!['zTXt', 'iCCP', 'iTXt'].includes(kind)) return 0;
  const nameEnd = data.indexOf(0);
  if (nameEnd < 1 || nameEnd > 79) return invalid();
  let start = nameEnd + 2;
  if (kind === 'iTXt') {
    range(data, nameEnd + 1, 2);
    const flag = data[nameEnd + 1];
    if (flag > 1 || data[nameEnd + 2] !== 0) return invalid();
    const languageEnd = data.indexOf(0, nameEnd + 3), translatedEnd = data.indexOf(0, languageEnd + 1);
    if (languageEnd === -1 || translatedEnd === -1) return invalid();
    if (flag === 0) return 0;
    start = translatedEnd + 1;
  } else if (data[nameEnd + 1] !== 0) return invalid();
  if (remaining < 1 || start >= data.length) return limit();
  try {return inflateSync(data.subarray(start), {maxOutputLength: remaining}).length;}
  catch {return limit();}
}

/** EXIF dimensions do not override the raster. Only a bounded IFD0 orientation is used. */
function exifOrientation(source: Buffer): number {
  const bytes = source.subarray(source.subarray(0, 6).equals(Buffer.from('Exif\0\0')) ? 6 : 0);
  range(bytes, 0, 8);
  const little = bytes.toString('ascii', 0, 2) === 'II';
  if (!little && bytes.toString('ascii', 0, 2) !== 'MM') invalid();
  const u16 = (offset: number) => {range(bytes, offset, 2); return little ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);};
  const u32 = (offset: number) => {range(bytes, offset, 4); return little ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);};
  if (u16(2) !== 42) invalid();
  const offset = u32(4), count = u16(offset);
  if (count > limits.maxDirectoryEntries) limit();
  range(bytes, offset + 2, count * 12 + 4);
  let orientation = 1, seen = false;
  for (let index = 0; index < count; index++) {
    const entry = offset + 2 + index * 12;
    if (u16(entry) !== 274) continue;
    if (seen || u16(entry + 2) !== 3 || u32(entry + 4) !== 1) invalid();
    seen = true; orientation = u16(entry + 8);
    if (orientation < 1 || orientation > 8) invalid();
  }
  return orientation;
}

function pngDimensions(bytes: Buffer): RasterDimensions {
  range(bytes, 0, 33);
  if (!bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') invalid();
  const size = dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  const depth = bytes[24], color = bytes[25];
  if (!([0, 2, 3, 4, 6].includes(color)) || !([1, 2, 4, 8, 16].includes(depth)) ||
      color === 3 && depth === 16 || color !== 0 && color !== 3 && depth < 8 || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) invalid();
  let offset = 8, chunks = 0, metadata = 0, sawExif = false, sawData = false;
  while (offset < bytes.length) {
    if (++chunks > limits.maxChunks) limit();
    range(bytes, offset, 12);
    const length = bytes.readUInt32BE(offset), kind = bytes.toString('ascii', offset + 4, offset + 8);
    range(bytes, offset + 8, length + 4);
    if (offset !== 8 && kind === 'IHDR') invalid();
    if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') researchJobError('research_image_animation_unsupported');
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (kind !== 'IDAT') {
      metadata += length; if (metadata > limits.maxMetadataBytes) limit();
      metadata += expandedMetadataLength(kind, data, limits.maxMetadataBytes - metadata);
    }
    if (kind === 'eXIf') {if (sawExif) invalid(); sawExif = true; exifOrientation(data);}
    if (kind === 'IDAT') sawData = true;
    offset += length + 12;
    if (kind === 'IEND') {
      if (length !== 0 || offset !== bytes.length || !sawData) invalid();
      // The pinned canvas codec applies EXIF rotation to JPEG, but not to PNG/WebP.
      return size;
    }
  }
  return invalid();
}

function jpegDimensions(bytes: Buffer, allowTablesOnly = false, applyOrientation = true): RasterDimensions | null {
  range(bytes, 0, 2);
  if (bytes[0] !== 255 || bytes[1] !== 216) invalid();
  let offset = 2, segments = 0, metadata = 0, orientation = 1, sawExif = false, scan = false;
  let size: RasterDimensions | null = null;
  while (offset < bytes.length) {
    if (scan) {
      const next = bytes.indexOf(255, offset);
      if (next === -1) return invalid();
      offset = next;
    }
    if (bytes[offset++] !== 255) invalid();
    while (bytes[offset] === 255) offset++;
    range(bytes, offset, 1);
    const marker = bytes[offset++];
    if (scan && (marker === 0 || marker >= 208 && marker <= 215)) continue;
    scan = false;
    if (++segments > limits.maxChunks) limit();
    if (marker === 217) {
      if (size === null && !allowTablesOnly) invalid();
      return size === null ? null : dimensions(size.width, size.height, applyOrientation ? orientation : 1);
    }
    if (marker === 1 || marker >= 208 && marker <= 215) continue;
    if (marker === 0 || marker === 216) invalid();
    // DNL can replace the inspected height inside entropy data in UTIF's JPEG decoder.
    if (marker === 220) researchJobError('research_image_jpeg_variant_unsupported');
    range(bytes, offset, 2);
    const length = bytes.readUInt16BE(offset);
    if (length < 2) invalid();
    range(bytes, offset, length);
    metadata += length + 2; if (metadata > limits.maxMetadataBytes) limit();
    if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) {
      if (size !== null || length < 8 || ![192, 193, 194].includes(marker)) invalid();
      size = dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
      const components = bytes[offset + 7];
      if (bytes[offset + 2] !== 8 || ![1, 3, 4].includes(components) || length !== 8 + 3 * components) invalid();
      const ids = new Set<number>(), sampling: Array<{h: number; v: number}> = [];
      for (let index = 0; index < components; index++) {
        const component = offset + 8 + index * 3, id = bytes[component], h = bytes[component + 1] >>> 4, v = bytes[component + 1] & 15;
        if (ids.has(id) || h < 1 || h > 4 || v < 1 || v > 4 || bytes[component + 2] > 3) invalid();
        ids.add(id); sampling.push({h, v});
      }
      const maxH = Math.max(...sampling.map(item => item.h)), maxV = Math.max(...sampling.map(item => item.v));
      const scratch = sampling.reduce((total, item) => total + 128 * Math.ceil(size!.height / 8 / maxV) * item.v *
        (Math.ceil(size!.width / 8 / maxH) * item.h + 1), 0);
      if (sampling.reduce((total, item) => total + item.h * item.v, 0) > 10 || scratch > limits.maxDecodedBytes) limit();
    }
    if (marker === 225 && bytes.subarray(offset + 2, offset + 8).equals(Buffer.from('Exif\0\0'))) {
      if (sawExif) invalid(); sawExif = true;
      orientation = exifOrientation(bytes.subarray(offset + 2, offset + length));
    }
    if (marker === 218) {if (size === null || allowTablesOnly) invalid(); scan = true;}
    offset += length;
  }
  return invalid();
}

function webpDimensions(bytes: Buffer): RasterDimensions {
  range(bytes, 0, 12);
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP' ||
      bytes.readUInt32LE(4) !== bytes.length - 8) invalid();
  let offset = 12, chunks = 0, metadata = 0, sawExif = false;
  let canvas: RasterDimensions | null = null, frame: RasterDimensions | null = null;
  while (offset < bytes.length) {
    if (++chunks > limits.maxChunks) limit();
    range(bytes, offset, 8);
    const kind = bytes.toString('ascii', offset, offset + 4), length = bytes.readUInt32LE(offset + 4), start = offset + 8;
    range(bytes, start, length + (length & 1));
    if (kind === 'ANIM' || kind === 'ANMF') researchJobError('research_image_animation_unsupported');
    if (kind === 'VP8X') {
      if (canvas || offset !== 12 || length !== 10) invalid();
      if (bytes[start] & 2) researchJobError('research_image_animation_unsupported');
      canvas = dimensions(1 + bytes.readUIntLE(start + 4, 3), 1 + bytes.readUIntLE(start + 7, 3));
    } else if (kind === 'VP8 ') {
      if (frame || length < 10 || bytes[start] & 1 || !bytes.subarray(start + 3, start + 6).equals(Buffer.from([157, 1, 42]))) invalid();
      frame = dimensions(bytes.readUInt16LE(start + 6) & 16383, bytes.readUInt16LE(start + 8) & 16383);
    } else if (kind === 'VP8L') {
      if (frame || length < 5 || bytes[start] !== 47) invalid();
      const bits = bytes.readUInt32LE(start + 1);
      if (bits >>> 29) invalid();
      frame = dimensions(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
    } else {
      metadata += length; if (metadata > limits.maxMetadataBytes) limit();
      if (kind === 'EXIF') {if (sawExif) invalid(); sawExif = true; exifOrientation(bytes.subarray(start, start + length));}
    }
    offset = start + length + (length & 1);
  }
  if (frame === null) return invalid();
  if (canvas !== null && !sameSize(canvas, frame)) invalid();
  return frame;
}

function bmpDimensions(bytes: Buffer): RasterDimensions {
  range(bytes, 0, 26);
  if (bytes.toString('ascii', 0, 2) !== 'BM') invalid();
  const header = bytes.readUInt32LE(14), pixelOffset = bytes.readUInt32LE(10);
  range(bytes, 14, header);
  if (pixelOffset < 14 + header || pixelOffset > bytes.length) invalid();
  if (pixelOffset > limits.maxMetadataBytes) limit();
  if (header === 12) {
    if (bytes.readUInt16LE(22) !== 1 || ![1, 4, 8, 24].includes(bytes.readUInt16LE(24))) invalid();
    return dimensions(bytes.readUInt16LE(18), bytes.readUInt16LE(20));
  }
  if (![40, 52, 56, 108, 124].includes(header)) invalid();
  const compression = bytes.readUInt32LE(30), bits = bytes.readUInt16LE(28), colors = bytes.readUInt32LE(46);
  if (bytes.readUInt16LE(26) !== 1 || ![1, 4, 8, 16, 24, 32].includes(bits) || colors > 256 ||
      bits <= 8 && colors > 2 ** bits) invalid();
  // Embedded JPEG/PNG introduces an independent decoded size; this path accepts bitmap/RLE/bitfields only.
  if (![0, 1, 2, 3, 6].includes(compression)) researchJobError('research_image_compression_unsupported');
  if (compression === 1 && bits !== 8 || compression === 2 && bits !== 4 ||
      [3, 6].includes(compression) && bits !== 16 && bits !== 32) invalid();
  if (header === 124) {
    const profileOffset = bytes.readUInt32LE(126), profileSize = bytes.readUInt32LE(130);
    if (profileSize > limits.maxMetadataBytes) limit();
    if (profileSize) range(bytes, 14 + profileOffset, profileSize);
  }
  return dimensions(bytes.readInt32LE(18), Math.abs(bytes.readInt32LE(22)));
}

/** Header inspection neither imports nor calls a native image codec. */
export function inspectRasterHeader(bytes: Buffer, extension: string): RasterDimensions {
  if (bytes.length > limits.maxSourceBytes) researchJobError('research_image_too_large');
  switch (extension.toLowerCase()) {
    case '.png': return pngDimensions(bytes);
    case '.jpg': case '.jpeg': return jpegDimensions(bytes)!;
    case '.webp': return webpDimensions(bytes);
    case '.bmp': return bmpDimensions(bytes);
    default: return researchJobError('research_image_format_unsupported');
  }
}

type Tag = {type: number; count: number; offset: number};
type TiffPage = RasterDimensions & {tags: Map<number, Tag>};
const typeBytes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

/** Count RLE output without allocating pixels or performing the codec's writes. */
function inspectTiffRuns(bytes: Buffer, compression: number, capacity: number): void {
  const maximum = compression === 32809 ? capacity * 2 : capacity;
  const reject = (): never => researchJobError('research_image_decompression_limit');
  let offset = 0, output = 0;
  while (offset < bytes.length) {
    const code = bytes[offset++];
    if (compression === 32773) {
      if (code < 128) {const count = code + 1; offset += count; output += count;}
      else if (code > 128) {offset++; output += 257 - code;}
    } else {
      const mode = code >>> 6, value = code & 63;
      if (mode === 0) output += value;
      else if (mode === 3) output++;
      else if (mode === 2) output += Number((value >>> 3) !== 4) + Number((value & 7) !== 4);
      else output += Number((value >>> 4) !== 2) + Number(((value >>> 2) & 3) !== 2) + Number((value & 3) !== 2);
    }
    if (offset > bytes.length || output > maximum) reject();
  }
  if (output !== maximum) reject();
}

/** Bound every IFD/vector UTIF will visit before allowing its metadata decoder to run. */
export function inspectTiffHeaders(bytes: Buffer): RasterDimensions[] {
  if (bytes.length > limits.maxSourceBytes) researchJobError('research_image_too_large');
  // Preserve the existing malformed-dimension error for truncated TIFF sources.
  if (bytes.length < 8) researchJobError('research_image_too_large');
  const little = bytes.toString('ascii', 0, 2) === 'II';
  if (!little && bytes.toString('ascii', 0, 2) !== 'MM') invalid();
  const u16 = (offset: number) => {range(bytes, offset, 2); return little ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);};
  const u32 = (offset: number) => {range(bytes, offset, 4); return little ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);};
  if (u16(2) !== 42) researchJobError('research_image_tiff_variant_unsupported');
  let entries = 0, values = 0, metadataBytes = 0;
  const seen = new Set<number>(), pages: TiffPage[] = [];
  const scalar = (tag: Tag | undefined, fallback?: number): number => {
    if (!tag) {if (fallback !== undefined) return fallback; return invalid();}
    if (tag.count !== 1 || tag.type !== 3 && tag.type !== 4) return invalid();
    return tag.type === 3 ? u16(tag.offset) : u32(tag.offset);
  };
  const vector = (tag: Tag | undefined): number[] => {
    if (!tag || tag.type !== 3 && tag.type !== 4) return invalid();
    return Array.from({length: tag.count}, (_, index) => tag.type === 3 ? u16(tag.offset + index * 2) : u32(tag.offset + index * 4));
  };
  const directory = (offset: number, depth: number, image: boolean): number => {
    if (offset < 8 || seen.has(offset)) invalid();
    if (depth > limits.maxDirectoryDepth || seen.size >= limits.maxPages * 2) limit();
    seen.add(offset);
    const count = u16(offset);
    if (count > limits.maxDirectoryEntries || (entries += count) > limits.maxTagValues) limit();
    if (offset + 2 + count * 12 + 4 > bytes.length) researchJobError('research_image_too_large');
    const tags = new Map<number, Tag>();
    for (let index = 0; index < count; index++) {
      const entry = offset + 2 + index * 12, id = u16(entry), type = u16(entry + 2), count = u32(entry + 4);
      const size = typeBytes[type];
      if (!size || !count || tags.has(id)) invalid();
      values += count; metadataBytes += count * size;
      if (values > limits.maxTagValues || metadataBytes > limits.maxMetadataBytes) limit();
      const at = count * size <= 4 ? entry + 8 : u32(entry + 8);
      range(bytes, at, count * size); tags.set(id, {type, count, offset: at});
      // UTIF recursively interprets vendor blobs and arbitrary SubIFDs. These are outside document images.
      if ([330, 37500, 50740].includes(id)) researchJobError('research_image_tiff_metadata_unsupported');
    }
    if (tags.has(34665)) directory(scalar(tags.get(34665)), depth + 1, false);
    if (image) {
      const width = scalar(tags.get(256)), height = scalar(tags.get(257));
      assertRasterSize(width, height); pages.push({width, height, tags});
      if (pages.length > limits.maxPages) researchJobError('research_image_page_limit');
    }
    return u32(offset + 2 + count * 12);
  };
  let next = u32(4);
  while (next !== 0) next = directory(next, 0, true);
  assertRasterDocumentBudget(pages);
  let documentDecodedBytes = 0, documentEncodedBytes = 0;
  for (const {width, height, tags} of pages) {
    const samples = scalar(tags.get(277), tags.has(258) ? tags.get(258)!.count : 1);
    const bits = tags.has(258) ? vector(tags.get(258)) : [1];
    if (samples < 1 || samples > 8 || bits.length !== samples || bits.some(bit => ![1, 2, 4, 8, 16, 32].includes(bit) || bit !== bits[0])) limit();
    const bpp = bits[0] * samples, rowBytes = Math.ceil(width * bpp / 8);
    if (rowBytes * height > limits.maxDecodedBytes || scalar(tags.get(284), 1) !== 1) limit();
    const compression = scalar(tags.get(259), 1), photo = scalar(tags.get(262), 2);
    // UTIF's LZW termination and CCITT run expansion are not bounded by declared
    // dimensions or compressed length. Reject them before importing that decoder.
    if (![1, 7, 8, 32773, 32809].includes(compression) || ![0, 1, 2, 3, 5, 6].includes(photo)) {
      researchJobError('research_image_compression_unsupported');
    }
    const tiled = tags.has(322) || tags.has(323);
    const stripRows = scalar(tags.get(278), height);
    const tileWidth = tiled ? scalar(tags.get(322)) : width, tileHeight = tiled ? scalar(tags.get(323)) : Math.min(stripRows, height);
    if (tileWidth < 1 || tileHeight < 1 || !Number.isSafeInteger(tileWidth * tileHeight) ||
        Math.ceil(tileWidth * bpp / 8) * tileHeight > limits.maxDecodedBytes) limit();
    if (tiled ? tags.has(273) || tags.has(279) : tags.has(324) || tags.has(325)) invalid();
    const count = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
    if (count > limits.maxTagValues) limit();
    // UTIF clamps strip allocation, but endian/predictor loops use the original RowsPerStrip for every tile/strip.
    if ((bits[0] === 16 && !little || scalar(tags.get(317), 1) === 2) && rowBytes * stripRows * count > limits.maxDecodedBytes) limit();
    const offsets = vector(tags.get(tiled ? 324 : 273)), lengths = vector(tags.get(tiled ? 325 : 279));
    if (offsets.length !== count || lengths.length !== count) invalid();
    let decodedBytes = 0;
    for (let index = 0; index < count; index++) {
      const offset = offsets[index], length = lengths[index]; range(bytes, offset, length);
      const rows = tiled ? tileHeight : Math.min(tileHeight, height - index * tileHeight);
      const capacity = Math.ceil(tileWidth * bpp / 8) * rows;
      decodedBytes += capacity;
      documentDecodedBytes += capacity; documentEncodedBytes += length;
      if (!length || decodedBytes > limits.maxDecodedBytes) limit();
      if (documentDecodedBytes > limits.maxDocumentDecodedBytes || documentEncodedBytes > limits.maxSourceBytes) limit();
      if (compression === 1 && length < capacity) invalid();
      if (compression === 32773 || compression === 32809) inspectTiffRuns(bytes.subarray(offset, offset + length), compression, capacity);
      if (compression === 8) {
        // UTIF's pako.inflate allocates the entire result; prove its output fits before that call.
        try {if (inflateSync(bytes.subarray(offset, offset + length), {maxOutputLength: capacity}).length !== capacity) invalid();}
        catch {researchJobError('research_image_decompression_limit');}
      }
      if (compression === 7) {
        const table = tags.get(347), raw = bytes.subarray(offset, offset + length);
        if (table && table.type !== 1 && table.type !== 7) invalid();
        const tables = table ? bytes.subarray(table.offset, table.offset + table.count * typeBytes[table.type]) : null;
        if (tables && jpegDimensions(tables, true) !== null) invalid();
        const combined = tables ? Buffer.concat([tables.subarray(0, tables.length - 2), raw.subarray(raw[0] === 255 && raw[1] === 216 ? 2 : 0)]) : raw;
        const jpeg = jpegDimensions(combined, false, false);
        if (!jpeg || jpeg.width !== tileWidth || jpeg.height !== rows) invalid();
      }
    }
  }
  return pages.map(({width, height}) => ({width, height}));
}
