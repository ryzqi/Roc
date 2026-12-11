import {normalizeReadPagination, type ReadResult} from 'deepagents';

const MAX_PDF_PAGES = 1000;
const MAX_RETAINED_UNITS = 1_000_000;
const MAX_RETAINED_LINES = 20_000;
const MAX_RETAINED_PDFS = 2;
type NativePdfProjection = {lines: readonly string[]; textUnits: number};

/** Per-workspace-backend memo. Call only after the caller has read and hashed the authorized file bytes.
 * Do not store published OCR text here: its access and revision are checked on every read.
 */
export class NativePdfReadCache {
  private readonly ready = new Map<string, NativePdfProjection>();
  private readonly inFlight = new Map<string, Promise<NativePdfProjection | null>>();

  constructor(private readonly extract = extractWorkspacePdfText) {}

  async read(hash: string, bytes: Uint8Array, offset: number, limit: number): Promise<ReadResult> {
    const cached = this.ready.get(hash);
    if (cached !== undefined) {
      this.ready.delete(hash);
      this.ready.set(hash, cached);
      return readPdfTextWindow(cached.lines, offset, limit);
    }
    let pending = this.inFlight.get(hash);
    if (pending === undefined) {
      const extract = async () => {
        const text = await this.extract(bytes);
        return text === null ? null : {lines: text.split('\n'), textUnits: text.length};
      };
      // Do not retain an unbounded number of in-flight keys/inputs when unrelated PDFs are read.
      if (this.inFlight.size >= MAX_RETAINED_PDFS) pending = extract();
      else {
        pending = extract().then(projection => {
          if (projection !== null && projection.textUnits <= MAX_RETAINED_UNITS &&
              projection.lines.length <= MAX_RETAINED_LINES) {
            this.ready.set(hash, projection);
            if (this.ready.size > MAX_RETAINED_PDFS) this.ready.delete(this.ready.keys().next().value!);
          }
          return projection;
        }).finally(() => this.inFlight.delete(hash));
        this.inFlight.set(hash, pending);
      }
    }
    const projection = await pending;
    return projection === null
      ? {error: 'pdf_text_unavailable: This PDF has no extractable text layer. Use document parsing with OCR.'}
      : readPdfTextWindow(projection.lines, offset, limit);
  }
}

export function readPdfTextWindow(text: string | readonly string[], offset: number, limit: number): ReadResult {
  const lines = typeof text === 'string' ? text.split('\n') : text;
  const pagination = normalizeReadPagination(offset, limit);
  if (pagination.offset >= lines.length) {
    return {error: `Line offset ${pagination.offset} exceeds file length (${lines.length} lines)`};
  }
  if (pagination.limit === 0) return {content: '', mimeType: 'text/plain'};
  const end = Math.min(pagination.offset + pagination.limit, lines.length);
  return {
    content: lines.slice(pagination.offset, end).join('\n'),
    mimeType: 'text/plain',
    totalLines: lines.length,
    startLine: pagination.offset + 1,
    endLine: end,
    nextOffset: end < lines.length ? end : undefined
  };
}

/** Read the PDF's text layer; binary downloads continue to use the filesystem backend. */
async function extractWorkspacePdfText(bytes: Uint8Array): Promise<string | null> {
  const [{extractResearchPdfPageNativeText, withResearchPdf}, {createPdfNativeBudget}] = await Promise.all([
    import('../../plugins/research/pdf-render'), import('../../plugins/research/pdf-work-budget')
  ]);
  return withResearchPdf(bytes, async pdf => {
    if (pdf.numPages > MAX_PDF_PAGES) throw new Error('pdf_text_page_limit_exceeded');
    const budget = createPdfNativeBudget();
    const pages: string[] = [];
    let hasText = false;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      try {
        const {text} = await extractResearchPdfPageNativeText(page, pageNumber, undefined, undefined, budget);
        hasText ||= text.length > 0;
        pages.push(`[Page ${pageNumber}]\n${text || 'No extractable text on this page; OCR is required.'}`);
      } finally {
        page.cleanup();
      }
    }
    return hasText ? pages.join('\n\n') : null;
  });
}
