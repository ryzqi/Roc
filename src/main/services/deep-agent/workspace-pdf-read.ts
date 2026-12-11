import {normalizeReadPagination, type ReadResult} from 'deepagents';

const MAX_PDF_PAGES = 1000;

export function readPdfTextWindow(text: string, offset: number, limit: number): ReadResult {
  const lines = text.split('\n');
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
export async function readWorkspacePdfText(bytes: Uint8Array, offset: number, limit: number): Promise<ReadResult> {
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
    if (!hasText) return {error: 'pdf_text_unavailable: This PDF has no extractable text layer. Use document parsing with OCR.'};
    return readPdfTextWindow(pages.join('\n\n'), offset, limit);
  });
}
