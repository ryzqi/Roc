/** Limits apply before normalization/grouping and to the work that remains pairwise. */
export const pdfNativeLimits = {itemsPerPage: 100_000, textBytesPerPage: 8 * 1024 ** 2,
  itemsPerDocument: 500_000, textBytesPerDocument: 64 * 1024 ** 2,
  comparisonsPerPage: 4_000_000, comparedTextUnitsPerPage: 64 * 1024 ** 2} as const;

export function assertPdfNativeInput(items: readonly {text: string}[]): void {
  if (items.length > pdfNativeLimits.itemsPerPage) throw new Error('research_pdf_native_item_limit');
  let bytes = 0;
  for (const item of items) {
    bytes += Buffer.byteLength(item.text);
    if (bytes > pdfNativeLimits.textBytesPerPage) throw new Error('research_pdf_native_text_limit');
  }
}

export function createPdfFusionBudget() {
  let comparisons = 0, textUnits = 0;
  return {compare: () => {
    if (++comparisons > pdfNativeLimits.comparisonsPerPage) throw new Error('research_pdf_fusion_work_limit');
  }, text: (units: number) => {
    textUnits += units;
    if (textUnits > pdfNativeLimits.comparedTextUnitsPerPage) throw new Error('research_pdf_fusion_work_limit');
  }};
}

export function createPdfNativeBudget() {
  let items = 0, bytes = 0;
  return {account: (count: number, textBytes: number) => {
    items += count; bytes += textBytes;
    if (items > pdfNativeLimits.itemsPerDocument || bytes > pdfNativeLimits.textBytesPerDocument) {
      throw new Error('research_pdf_native_document_limit');
    }
  }};
}
