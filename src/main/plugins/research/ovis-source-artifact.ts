import {createHash} from 'node:crypto';
import {lstat, mkdir, rename, rm, writeFile} from 'node:fs/promises';
import {extname, join, relative} from 'node:path';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {z} from 'zod';
import {researchDocumentLimits} from '../../../shared/schemas/research-production';
import {adaptOvisPage, type OvisAdaptedPage, type OvisSourceBinding} from './ovis-document-adapter';
import {runOvisDocumentPages, type OvisWorkerInput, type OvisWorkerResult} from './ovis-worker';
import {prepareResearchJob} from './research-job';
import {extractResearchPdfPageNativeText, renderResearchPdfPage, withResearchPdf} from './pdf-render';
import {decodeRasterDocument, imagePng} from './research-raster';
import {rasterDecodeBudget} from './research-raster-budget';
import {hasUnprovenResearchProcessExit} from './process-exit-state';
import {inspectResearchFile, readResearchFile} from './research-files';
import {createPdfNativeBudget} from './pdf-work-budget';
import {assertOvisPreparedOutputIdentity, maximumOvisSourceBytes, validateOvisPreparedSource,
  type OvisPreparedSource} from './ovis-stage-contract';

const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
type Asset = {path: string; sha256: string; bytes: number};
type PageArtifact = {page: number; image: Asset; evidence: Asset;
  crops: Array<Asset & {blockId: string; rasterBox: [number, number, number, number]; verification: 'unverified'}>};
export type OvisSourceArtifact = {
  contractVersion: 1; status: 'completed'; sourceHash: string; pageCount: number; selectedPages: number[];
  model: OvisWorkerInput['installation']['identity']; pages: PageArtifact[];
  sourceVerification: 'unverified'; process: OvisWorkerResult['process'];
};
export type OvisSourceArtifactInput = Pick<OvisWorkerInput, 'installation' | 'admission' | 'timeoutMs' | 'signal' | 'trace'> & {
  projectRoot: string; sourcePath: string; outputDir: string; sourceKind: 'pdf' | 'image';
  expectedSourceHash?: string;
  /** Actual one-based PDF or image pages, strictly ascending. Null selects all pages. */
  pages: readonly number[] | null;
};

function stageDeadline(input: OvisSourceArtifactInput): {signal: AbortSignal; close(): void} {
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0) throw new Error('research_ovis_request_invalid');
  const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), input.timeoutMs);
  timer.unref();
  return {signal: AbortSignal.any([input.signal, deadline.signal]), close: () => clearTimeout(timer)};
}

function artifactWriter(output: string, signal: AbortSignal, initialBytes = 0) {
  let totalBytes = initialBytes;
  const account = (bytes: number): void => {
    totalBytes += bytes;
    if (totalBytes > researchDocumentLimits.maxTotalAssetBytes) throw new Error('research_document_asset_limit');
  };
  const store = async (path: string, bytes: Uint8Array, limit = researchDocumentLimits.maxAssetBytes): Promise<Asset> => {
    signal.throwIfAborted();
    if (bytes.byteLength > limit) throw new Error('research_document_asset_too_large');
    account(bytes.byteLength);
    await writeFile(join(output, path), bytes, {flag: 'wx', mode: 0o600});
    return {path, sha256: hash(bytes), bytes: bytes.byteLength};
  };
  return {account, store, totalBytes: () => totalBytes};
}

async function cleanupOwnedOutput(prepared: Pick<OvisPreparedSource, 'job' | 'outputIdentity'>, error: unknown): Promise<never> {
  if (!hasUnprovenResearchProcessExit(error)) {
    try {
      await assertOvisPreparedOutputIdentity(prepared);
      await rm(prepared.job.output, {recursive: true, force: true});
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'research_ovis_artifact_cleanup_failed', {cause: error});
    }
  }
  throw error;
}

/** Decode only within the capture stage, then hand off bounded source bindings and asset hashes. */
export async function prepareOvisSource(input: OvisSourceArtifactInput): Promise<OvisPreparedSource> {
  input.signal.throwIfAborted();
  if (input.sourceKind !== 'pdf' && input.sourceKind !== 'image') throw new Error('research_ovis_source_kind_invalid');
  const deadline = stageDeadline(input), {signal} = deadline;
  let owned: Pick<OvisPreparedSource, 'job' | 'outputIdentity'> | undefined;
  try {
    const job = await prepareResearchJob({...input, signal, maxSourceBytes: maximumOvisSourceBytes,
      sourceExtensions: input.sourceKind === 'pdf' ? ['.pdf'] : ['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.bmp', '.webp']});
    // Exclusive creation protects an existing successful artifact, including a concurrent creator.
    await mkdir(job.output, {mode: 0o700});
    const info = await lstat(job.output), outputIdentity = {dev: info.dev, ino: info.ino};
    owned = {job, outputIdentity};
    await assertOvisPreparedOutputIdentity(owned);
    const {account, store, totalBytes} = artifactWriter(job.output, signal);
    signal.throwIfAborted();
    const requests: OvisWorkerInput['pages'][number][] = [];
    const rendered: Array<{image: Asset; native: Asset | null}> = [];
    await mkdir(join(job.output, 'native'), {mode: 0o700});
    const selection = (pageCount: number): number[] => {
      if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 10_000 || input.pages === null && pageCount > 500) {
        throw new Error('research_parse_page_range_invalid');
      }
      const selected = input.pages === null ? Array.from({length: pageCount}, (_, i) => i + 1) : [...input.pages];
      if (!selected.length || selected.length > 500 || selected.some((page, index) =>
        !Number.isSafeInteger(page) || page < 1 || page > pageCount || (index > 0 && page <= selected[index - 1]))) {
        throw new Error('research_parse_page_range_invalid');
      }
      return selected;
    };
    // Keep source bytes and PDF/image decoder state out of the inference/consumption lifetime.
    const pageCount = await (async () => {
      const source = await readResearchFile(job.root, relative(job.root, job.source), maximumOvisSourceBytes);
      signal.throwIfAborted();
      if (hash(source) !== job.sourceHash) throw new Error('research_source_changed_during_parse');
      return input.sourceKind === 'pdf' ? await withResearchPdf(source, async pdf => {
        const nativeBudget = createPdfNativeBudget();
        const accountPixels = rasterDecodeBudget();
        for (const number of selection(pdf.numPages)) {
          signal.throwIfAborted();
          const page = await pdf.getPage(number);
          try {
            const native = await extractResearchPdfPageNativeText(page, number, undefined, signal, nativeBudget);
            signal.throwIfAborted();
            const render = () => renderResearchPdfPage(page, number, pdf.numPages, join(job.output, 'pages'), 2, true,
              researchDocumentLimits.maxAssetBytes, {includeRgbaImage: false, text: native.text, hashPngArtifact: true, signal, accountPixels});
            const span = input.trace?.start('pdf_page_render', {inputCount: 1, unit: 'pages'}, number);
            const image = await render().then(result => {
              span?.finish(undefined, {outputCount: 1});
              return result;
            }, error => {
              span?.fail(error);
              throw error;
            });
            signal.throwIfAborted();
            if (!image.path || !image.pngSha256) throw new Error('research_pdf_ocr_raster_missing');
            account(image.pngBytes);
            const sha256 = image.pngSha256;
            const binding: OvisSourceBinding = {sourceHash: job.sourceHash, inputImageSha256: sha256,
              frame: image.coordinateFrame, model: input.installation.identity};
            requests.push({imagePath: image.path, binding});
            const nativeAsset = await store(`native/page-${number}.json`, Buffer.from(JSON.stringify(native)),
              researchDocumentLimits.maxArtifactBytes);
            rendered.push({image: {path: `pages/page-${number}.png`, sha256, bytes: image.pngBytes}, native: nativeAsset});
          } finally {page.cleanup();}
        }
        return pdf.numPages;
      }) : await (async () => {
        const document = await decodeRasterDocument(source, extname(job.source));
        await mkdir(join(job.output, 'pages'), {mode: 0o700});
        for (const number of selection(document.pageCount)) {
          signal.throwIfAborted();
          const raster = await document.page(number);
          const image = await store(`pages/page-${number}.png`, await imagePng(raster));
          requests.push({imagePath: join(job.output, image.path), binding: {sourceHash: job.sourceHash,
            inputImageSha256: image.sha256, model: input.installation.identity,
            frame: {kind: 'image', page: number, unit: 'raster-pixel', coordinateOrigin: 'TOPLEFT',
              width: raster.width, height: raster.height}}});
          rendered.push({image, native: null});
        }
        return document.pageCount;
      })();
    })();
    signal.throwIfAborted();
    await verifySource(job, signal);
    return await validateOvisPreparedSource({protocolVersion: 1, job, outputIdentity, pageCount, requests, rendered,
      totalBytes: totalBytes()}, {...input, model: input.installation.identity});
  } catch (error) {
    if (owned) return await cleanupOwnedOutput(owned, error);
    throw error;
  } finally {deadline.close();}
}

async function verifySource(job: OvisPreparedSource['job'], signal: AbortSignal): Promise<void> {
  const current = await inspectResearchFile(job.root, relative(job.root, job.source), maximumOvisSourceBytes, signal);
  if (current.sha256 !== job.sourceHash) throw new Error('research_source_changed_during_parse');
}

async function readCapturedAsset(output: string, asset: Asset, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const bytes = await readResearchFile(output, asset.path, asset.bytes);
  signal.throwIfAborted();
  if (bytes.length !== asset.bytes || hash(bytes) !== asset.sha256) throw new Error('research_ovis_input_changed');
  return bytes;
}

async function verifyCapturedAsset(output: string, asset: Asset, signal: AbortSignal): Promise<void> {
  const current = await inspectResearchFile(output, asset.path, asset.bytes, signal);
  if (current.bytes !== asset.bytes || current.sha256 !== asset.sha256) throw new Error('research_ovis_input_changed');
}

function validateRasterHeader(bytes: Buffer, frame: OvisSourceBinding['frame']): void {
  // Validate dimensions without entering a native decoder, including pages with no visual blocks.
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== frame.width || bytes.readUInt32BE(20) !== frame.height) {
    throw new Error('research_ovis_input_changed');
  }
}

const nativeEvidenceSchema = z.object({text: z.string(), items: z.array(z.object({
  page: z.number().int().positive(), text: z.string(),
  pdfQuad: z.array(z.tuple([z.number(), z.number()])).length(4).nullable()
}).passthrough()).max(researchDocumentLimits.maxBlocks)}).strict();

async function readCapturedNative(output: string, asset: Asset, page: number, signal: AbortSignal) {
  const native = nativeEvidenceSchema.parse(JSON.parse((await readCapturedAsset(output, asset, signal)).toString('utf8')));
  if (native.items.some(item => item.page !== page)) throw new Error('research_ovis_input_changed');
  return native;
}

/** Revalidate the capture, then consume independently validated raw evidence in the finish stage. */
export async function finishOvisSource(input: OvisSourceArtifactInput, value: OvisPreparedSource,
  run: (request: OvisWorkerInput) => Promise<OvisWorkerResult> = runOvisDocumentPages
): Promise<OvisSourceArtifact> {
  // Validation is outside cleanup: an untrusted handoff cannot claim ownership of an arbitrary directory.
  const prepared = await validateOvisPreparedSource(value, {...input, model: input.installation.identity});
  const deadline = stageDeadline(input), {signal} = deadline;
  const {job, requests, rendered, pageCount} = prepared;
  const {account, store} = artifactWriter(job.output, signal, prepared.totalBytes);
  let claimed = false;
  try {
    // Exclusive creation makes this invocation the sole owner of finish cleanup. Keep the
    // empty claim directory in completed artifacts so an already validated concurrent call
    // cannot acquire it after publication and erase the result on its own failure.
    await mkdir(join(job.output, '.finish'), {mode: 0o700});
    claimed = true;
    await assertOvisPreparedOutputIdentity(prepared);
    signal.throwIfAborted();
    await verifySource(job, signal);
    for (const [index, request] of requests.entries()) {
      validateRasterHeader(await readCapturedAsset(job.output, rendered[index].image, signal), request.binding.frame);
      const native = rendered[index].native;
      // Native JSON is decoded only when its page is consumed; the preflight hash stays bounded.
      if (native) await verifyCapturedAsset(job.output, native, signal);
    }
    await mkdir(join(job.output, 'evidence'), {mode: 0o700});
    await mkdir(join(job.output, 'regions'), {mode: 0o700});
    const artifacts: PageArtifact[] = [];
    let blockCount = 0, assetCount = requests.length;
    const consume = async (returned: OvisAdaptedPage, index: number): Promise<void> => {
      signal.throwIfAborted();
      const request = requests[index];
      if (!request || index !== artifacts.length) throw new Error('research_ovis_worker_report_invalid');
      // Reconstruct derived blocks from raw evidence; a modified candidate object is never persisted as authority.
      const page: OvisAdaptedPage = adaptOvisPage(Buffer.from(returned.raw, 'utf8'), {
        protocolVersion: returned.protocolVersion, sourceHash: returned.sourceHash, inputImageSha256: returned.inputImageSha256,
        page: returned.frame.page, width: returned.frame.width, height: returned.frame.height,
        model: returned.model, rawSha256: returned.rawSha256, generation: returned.generation
      }, request.binding);
      blockCount += page.blocks.length;
      if (blockCount > researchDocumentLimits.maxBlocks) throw new Error('research_document_block_limit');
      const imageBytes = await readCapturedAsset(job.output, rendered[index].image, signal);
      validateRasterHeader(imageBytes, request.binding.frame);
      const crops: PageArtifact['crops'] = [];
      const visualBlocks = page.blocks.filter(block => block.kind === 'figure' || block.kind === 'table');
      if (visualBlocks.length) {
        const raster = await loadImage(imageBytes);
        if (raster.width !== page.frame.width || raster.height !== page.frame.height) throw new Error('research_ovis_input_changed');
        for (const block of visualBlocks) {
          signal.throwIfAborted();
          if (++assetCount > researchDocumentLimits.maxAssets) throw new Error('research_document_asset_limit');
          const [x1, y1, x2, y2] = block.candidateRegion.bbox;
          const rasterBox: [number, number, number, number] = [Math.floor(x1), Math.floor(y1), Math.ceil(x2), Math.ceil(y2)];
          const [left, top, right, bottom] = rasterBox;
          const canvas = createCanvas(right - left, bottom - top);
          try {
            canvas.getContext('2d').drawImage(raster, left, top, right - left, bottom - top, 0, 0, right - left, bottom - top);
            const asset = await store(`regions/${block.id}.png`, await canvas.encode('png'));
            crops.push({...asset, blockId: block.id, rasterBox, verification: 'unverified'});
          } finally {canvas.width = 0; canvas.height = 0;}
        }
      }
      const nativeAsset = rendered[index].native;
      const native = nativeAsset ? await readCapturedNative(job.output, nativeAsset, request.binding.frame.page, signal) : {text: '', items: []};
      const evidence = await store(`evidence/page-${page.frame.page}.json`, Buffer.from(JSON.stringify({
        ...page, native
      }) + '\n'), researchDocumentLimits.maxArtifactBytes);
      if (nativeAsset) {
        await rm(join(job.output, nativeAsset.path));
        account(-nativeAsset.bytes);
      }
      artifacts.push({page: page.frame.page, image: rendered[index].image, evidence, crops});
    };
    const result = await run({...input, pages: requests, signal, onPage: consume});
    signal.throwIfAborted();
    // Injected/replay Workers may still return pages; production uses the bounded consumer above.
    if (result.pages.length) {
      if (artifacts.length || result.pages.length !== requests.length) throw new Error('research_ovis_worker_report_invalid');
      for (const [index, page] of result.pages.entries()) await consume(page, index);
    }
    if (artifacts.length !== requests.length) throw new Error('research_ovis_worker_report_invalid');
    await rm(join(job.output, 'native'), {recursive: true});
    signal.throwIfAborted();
    await verifySource(job, signal);
    const artifact: OvisSourceArtifact = {contractVersion: 1, status: 'completed', sourceHash: job.sourceHash, pageCount,
      selectedPages: artifacts.map(page => page.page), model: input.installation.identity, pages: artifacts,
      sourceVerification: 'unverified', process: result.process};
    await store('manifest.json.part', Buffer.from(JSON.stringify(artifact) + '\n'), researchDocumentLimits.maxArtifactBytes);
    signal.throwIfAborted();
    // This is the sole completion marker. Consumers must require it before treating the directory as an artifact.
    await rename(join(job.output, 'manifest.json.part'), join(job.output, 'manifest.json'));
    return artifact;
  } catch (error) {
    if (!claimed) throw error;
    return await cleanupOwnedOutput(prepared, error);
  } finally {deadline.close();}
}

/** Compatibility entry point with one deadline across capture, inference and finishing. */
export async function createOvisSourceArtifact(input: OvisSourceArtifactInput,
  run: (request: OvisWorkerInput) => Promise<OvisWorkerResult> = runOvisDocumentPages
): Promise<OvisSourceArtifact> {
  const deadline = stageDeadline(input);
  try {
    const request = {...input, signal: deadline.signal};
    const prepared = await prepareOvisSource(request);
    return await finishOvisSource(request, prepared, run);
  } finally {deadline.close();}
}
