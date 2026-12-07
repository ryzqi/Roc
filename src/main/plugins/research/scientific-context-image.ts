import {constants, lstatSync, realpathSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {ScientificContextImage} from '../../../shared/schemas/research-scientific-context';
import {inspectResearchFile, readResearchFile, researchContentHash, researchPath} from './research-files';
import type {ScientificContextImageReader} from './scientific-context-assembler';

type ImageFile = {storage: 'library' | 'project'; root: string; path: string;
  assetId: string | null; sha256: string | null; size: number | null};
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxImageBytes = 64 * 1024 * 1024;
const headerBytes = 33;

function pngDimensions(header: Buffer) {
  if (header.length < headerBytes || !header.subarray(0, 8).equals(signature) ||
    header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = header.readUInt32BE(16), height = header.readUInt32BE(20);
  return width && height ? {width, height} : null;
}
function allowed(size: NonNullable<ReturnType<typeof pngDimensions>>, limit: number): boolean {
  return size.width <= limit && size.height <= limit && size.width * size.height <= 32_000_000;
}
function checkReceipt(file: ImageFile, sha256: string, bytes: number): void {
  if ((file.sha256 !== null && sha256 !== file.sha256) || (file.size !== null && bytes !== file.size)) {
    throw new Error('research_scientific_context_image_changed');
  }
}

/** A hint only: never accept or reject a file on an unverified header. */
async function readHeader(file: ImageFile, signal: AbortSignal): Promise<Buffer> {
  const fd = await open(await researchPath(file.root, file.path),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await fd.stat()).isFile()) throw new Error('research_scientific_context_image_changed');
    const header = Buffer.allocUnsafe(headerBytes);
    let used = 0;
    while (used < header.length) {
      signal.throwIfAborted();
      const {bytesRead} = await fd.read(header, used, header.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    return header.subarray(0, used);
  } finally {await fd.close();}
}

export type ScientificVisualAsset = {image: ScientificContextImage; bytes: Buffer; assertCurrent: () => void};
type ImageSelector = (paper: Parameters<ScientificContextImageReader>[0], objectId: string) => Promise<ImageFile | null>;

/** The caller selects the owner's immutable output directory, never a caller-supplied path. */
export function scientificVisualAssetReader(select: ImageSelector):
  (...args: Parameters<ScientificContextImageReader>) => Promise<{asset: ScientificVisualAsset | null; reason: string | null}> {
  return async (paper, objectId, maxDimension, signal) => {
    signal.throwIfAborted();
    const figure = paper.ir.figures.find(f => f.id === objectId) ?? paper.ir.tables.find(t => t.id === objectId);
    if (!figure) throw new Error('research_scientific_context_image_object_invalid');
    const file = await select(paper, objectId);
    signal.throwIfAborted();
    if (!file) return {asset: null, reason: 'figure_asset_unavailable'};
    const stamp = () => {
      let path = file.root;
      for (const part of ['', ...file.path.split('/')]) {
        if (part) path = join(path, part);
        if (lstatSync(path).isSymbolicLink() || realpathSync(path) !== path) {
          throw new Error('research_scientific_context_image_changed');
        }
      }
      const st = lstatSync(path, {bigint: true});
      if (!st.isFile()) throw new Error('research_scientific_context_image_changed');
      return {dev: st.dev, ino: st.ino, size: st.size, mtime: st.mtimeNs, ctime: st.ctimeNs};
    };
    const before = stamp();
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (!isDeepStrictEqual(before, stamp())) throw new Error('research_scientific_context_image_changed');
    };
    if (before.size > maxImageBytes) throw new Error('research_file_size_invalid');
    // Small assets already fit the inspector's 1 MiB block. On larger assets a
    // 33-byte lookahead avoids materializing a crop that cannot be used.
    if (before.size > 1024 * 1024) {
      const hint = await readHeader(file, signal), size = pngDimensions(hint);
      if (!size || !allowed(size, maxDimension)) {
        const header = Buffer.alloc(headerBytes);
        const receipt = await inspectResearchFile(file.root, file.path, maxImageBytes, signal, header);
        checkReceipt(file, receipt.sha256, receipt.bytes);
        assertCurrent();
        if (!hint.equals(header.subarray(0, Math.min(receipt.bytes, headerBytes)))) {
          throw new Error('research_scientific_context_image_changed');
        }
        if (!size) throw new Error('research_scientific_context_image_invalid');
        return {asset: null, reason: 'image_dimension_budget_exceeded'};
      }
    }
    const bytes = await readResearchFile(file.root, file.path, maxImageBytes);
    signal.throwIfAborted();
    const sha256 = researchContentHash(bytes);
    checkReceipt(file, sha256, bytes.length);
    const size = pngDimensions(bytes);
    if (!size) throw new Error('research_scientific_context_image_invalid');
    const {width, height} = size;
    if (!allowed(size, maxDimension)) {
      return {asset: null, reason: 'image_dimension_budget_exceeded'};
    }
    const {loadImage} = await import('@napi-rs/canvas');
    signal.throwIfAborted();
    const decoded = await loadImage(bytes);
    signal.throwIfAborted();
    if (decoded.width !== width || decoded.height !== height) {
      throw new Error('research_scientific_context_image_invalid');
    }
    const verified = await inspectResearchFile(file.root, file.path, maxImageBytes, signal);
    if (verified.sha256 !== sha256 || verified.bytes !== bytes.length) {
      throw new Error('research_scientific_context_image_changed');
    }
    signal.throwIfAborted();
    assertCurrent();
    return {asset: {bytes, assertCurrent, image: {storage: file.storage, assetId: file.assetId, path: file.path,
      sha256, size: bytes.length, width, height, sourceLocator: figure.sourceLocator}}, reason: null};
  };
}


/** Resize only the inference input. The receipt continues to identify the original crop. */
export async function scientificInferenceImage(asset: ScientificVisualAsset, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const {width, height} = asset.image;
  const dimensions = 1600;
  if (Math.max(width, height) <= dimensions && asset.bytes.length <= 8 * 1024 ** 2) return asset.bytes;
  const {createCanvas, loadImage} = await import('@napi-rs/canvas');
  signal.throwIfAborted();
  const factor = Math.min(1, dimensions / Math.max(width, height));
  const image = await loadImage(asset.bytes);
  signal.throwIfAborted();
  const canvas = createCanvas(Math.max(1, Math.round(width * factor)), Math.max(1, Math.round(height * factor)));
  try {
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const bytes = await canvas.encode('png');
    signal.throwIfAborted();
    return bytes;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
