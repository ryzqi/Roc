import type {PDFPageProxy, TextContent} from 'pdfjs-dist/types/src/display/api';
import {createPdfNativeBudget, pdfNativeLimits} from './pdf-work-budget';

/** Stop consuming PDF.js chunks before a whole hostile page is accumulated in JS. */
export async function readBoundedPdfText(page: Pick<PDFPageProxy, 'streamTextContent'>, signal?: AbortSignal,
  documentBudget = createPdfNativeBudget()): Promise<TextContent> {
  signal?.throwIfAborted();
  const reader = page.streamTextContent().getReader();
  const content: TextContent = {items: [], styles: Object.create(null) as TextContent['styles'], lang: null};
  let bytes = 0, styles = 0, finished = false, cancellation: Promise<void> | undefined;
  const cancel = (): void => {cancellation ??= reader.cancel().catch(() => {});};
  signal?.addEventListener('abort', cancel, {once: true});
  try {
    while (true) {
      signal?.throwIfAborted();
      const next = await reader.read();
      signal?.throwIfAborted();
      if (next.done) {finished = true; return content;}
      const chunk: TextContent = next.value;
      if (content.items.length + chunk.items.length > pdfNativeLimits.itemsPerPage) throw new Error('research_pdf_native_item_limit');
      let chunkBytes = 0;
      for (const item of chunk.items) if ('str' in item) chunkBytes += Buffer.byteLength(item.str);
      for (const [name, style] of Object.entries(chunk.styles)) {
        chunkBytes += Buffer.byteLength(name) + Buffer.byteLength(style.fontFamily ?? '');
        if (!Object.hasOwn(content.styles, name)) styles++;
        if (styles > 10_000) throw new Error('research_pdf_native_style_limit');
        content.styles[name] = style;
      }
      bytes += chunkBytes;
      if (bytes > pdfNativeLimits.textBytesPerPage) throw new Error('research_pdf_native_text_limit');
      documentBudget.account(chunk.items.length, chunkBytes);
      for (const item of chunk.items) content.items.push(item);
      content.lang ??= chunk.lang;
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!finished) cancel();
    await cancellation;
    reader.releaseLock();
  }
}
