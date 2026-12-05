import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Worker} from 'node:worker_threads';
import type {TextContent} from 'pdfjs-dist/types/src/display/api';
import {ReadTargetError} from '../errors/read-errors';
import type {DirectContent} from './direct-content';

type PdfWorkerInput = {bytes: Uint8Array; moduleUrl: string; assets: string; plainText: boolean};

/** Self-contained worker entry: only fixed code is evaluated, never document content or a remote URL. */
async function directPdfWorker(): Promise<void> {
  const {parentPort, workerData} = await import('node:worker_threads');
  const input = workerData as PdfWorkerInput;
  let loadingTask: import('pdfjs-dist/types/src/display/api').PDFDocumentLoadingTask | undefined;
  let reader: ReadableStreamDefaultReader<TextContent> | undefined;
  let aborted = false;
  let outcome: {ok: true; content: string; warnings: string[]} | {ok: false; code: string} | undefined;
  parentPort!.on('message', () => {
    aborted = true;
    void reader?.cancel().catch(() => {});
    void loadingTask?.destroy().catch(() => {});
  });
  try {
    const {getDocument} = await import(input.moduleUrl) as typeof import('pdfjs-dist/legacy/build/pdf.mjs');
    if (aborted) return;
    loadingTask = getDocument({data: input.bytes, disableFontFace: true, useSystemFonts: true,
      useWorkerFetch: false, stopAtErrors: true, enableXfa: false, maxImageSize: 0, verbosity: 0,
      cMapUrl: `${input.assets}/cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${input.assets}/standard_fonts/`, wasmUrl: `${input.assets}/wasm/`});
    const pdf = await loadingTask.promise;
    const chunks: string[] = [], warnings: string[] = [];
    const maxBytes = 2 * 1024 * 1024;
    let bytes = 0, truncated = false, items = 0;
    const append = (value: string): void => {
      if (truncated) return;
      const encoded = Buffer.from(value, 'utf8');
      if (bytes + encoded.byteLength > maxBytes) {
        chunks.push(new TextDecoder().decode(encoded.subarray(0, maxBytes - bytes), {stream: true}));
        truncated = true;
      } else {bytes += encoded.byteLength; chunks.push(value);}
    };
    if (pdf.numPages > 50) warnings.push('PDF 超过 50 页，仅提取前 50 页。');
    for (let number = 1; number <= Math.min(pdf.numPages, 50) && !truncated && !aborted; number++) {
      const page = await pdf.getPage(number);
      let finished = false, pageItems = 0;
      try {
        reader = page.streamTextContent().getReader();
        if (number > 1) append('\n\n');
        if (!input.plainText) append(`## 第 ${number} 页\n\n`);
        while (!truncated && !aborted) {
          const next = await reader.read();
          if (next.done) {finished = true; break;}
          for (const item of next.value.items) {
            if (++pageItems > 50_000 || ++items > 100_000) throw new Error('content_too_complex');
            if ('str' in item && typeof item.str === 'string') append(`${item.str}${item.hasEOL ? '\n' : ' '}`);
            if (truncated) break;
          }
        }
      } finally {
        if (!finished) await reader?.cancel().catch(() => {});
        reader?.releaseLock(); reader = undefined;
        page.cleanup();
      }
    }
    if (aborted) return;
    if (truncated) warnings.push('正文已在 2 MiB 输出上限处截断。');
    const content = chunks.join('').trim();
    // Page headings alone are not readable evidence; scanned PDFs require an explicit separate OCR flow.
    if (!content.replace(/^## 第 \d+ 页$/gmu, '').trim()) throw new Error('content_empty');
    outcome = {ok: true, content, warnings};
  } catch (error) {
    if (!aborted) {
      const code = error instanceof Error && error.name === 'PasswordException' ? 'pdf_password_required'
        : error instanceof Error && ['content_empty', 'content_too_complex'].includes(error.message) ? error.message : 'unsupported_content';
      outcome = {ok: false, code};
    }
  } finally {
    await loadingTask?.destroy().catch(() => {});
    if (outcome && !aborted) parentPort!.postMessage(outcome);
    parentPort!.close();
  }
}

/** A worker bounds parsing CPU/memory and allows cancellation even while PDF.js is busy. */
export async function pdfToDirectContent(bytes: Uint8Array, plainText: boolean, signal: AbortSignal): Promise<DirectContent> {
  signal.throwIfAborted();
  const pdfRequire = createRequire(import.meta.url);
  const assets = dirname(pdfRequire.resolve('pdfjs-dist/package.json'));
  const input: PdfWorkerInput = {bytes: new Uint8Array(bytes), plainText, assets,
    moduleUrl: pathToFileURL(join(assets, 'legacy/build/pdf.mjs')).href};
  const worker = new Worker(`(${directPdfWorker.toString()})()`, {eval: true, workerData: input,
    resourceLimits: {maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4}});
  let abort: (() => void) | undefined;
  try {
    return await new Promise<DirectContent>((resolve, reject) => {
      abort = () => {worker.postMessage('abort'); reject(signal.reason);};
      signal.addEventListener('abort', abort, {once: true});
      worker.once('error', () => reject(new ReadTargetError('unsupported_content')));
      worker.once('exit', () => reject(new ReadTargetError('unsupported_content')));
      worker.on('message', (message: unknown) => {
        if (typeof message !== 'object' || message === null) {reject(new ReadTargetError('unsupported_content')); return;}
        const value = message as {ok?: unknown; content?: unknown; warnings?: unknown; code?: unknown};
        if (value.ok === true && typeof value.content === 'string' && Buffer.byteLength(value.content) <= 2 * 1024 * 1024 &&
          Array.isArray(value.warnings) && value.warnings.length <= 2 && value.warnings.every(item => typeof item === 'string'))
          resolve({content: value.content, warnings: value.warnings});
        else reject(new ReadTargetError(typeof value.code === 'string' &&
          ['content_empty', 'content_too_complex', 'pdf_password_required'].includes(value.code) ? value.code : 'unsupported_content'));
      });
      if (signal.aborted) abort();
    });
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
