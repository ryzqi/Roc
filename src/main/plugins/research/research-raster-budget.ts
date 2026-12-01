import {researchJobError} from './research-job';

/** Decode/work quotas are checked before entering native codecs or UTIF allocation loops. */
export const researchRasterLimits = {
  maxPagePixels: 25_000_000,
  maxDocumentPixels: 1_000_000_000,
  maxPages: 10_000,
  maxDecodeCalls: 500,
  maxDecodedBytes: 256 * 1024 ** 2,
  maxDocumentDecodedBytes: 4_000_000_000,
  maxSourceBytes: 512 * 1024 ** 2,
  maxMetadataBytes: 16 * 1024 ** 2,
  maxTagValues: 1_000_000,
  maxDirectoryEntries: 4096,
  maxDirectoryDepth: 4,
  maxChunks: 16_384
} as const;

export type RasterDimensions = {width: number; height: number};

export function assertRasterSize(width: number | undefined, height: number | undefined): asserts width is number {
  if (width === undefined || height === undefined || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width * height > researchRasterLimits.maxPagePixels) {
    researchJobError('research_image_too_large');
  }
}

export function assertRasterDocumentBudget(dimensions: readonly RasterDimensions[]): void {
  if (!dimensions.length || dimensions.length > researchRasterLimits.maxPages) researchJobError('research_image_page_limit');
  let pixels = 0;
  for (const {width, height} of dimensions) {
    assertRasterSize(width, height);
    pixels += width * height;
    if (pixels > researchRasterLimits.maxDocumentPixels) researchJobError('research_image_pixel_budget');
  }
}

export function rasterDecodeBudget(): (size: RasterDimensions) => void {
  let calls = 0, pixels = 0;
  return ({width, height}) => {
    assertRasterSize(width, height);
    calls++; pixels += width * height;
    if (calls > researchRasterLimits.maxDecodeCalls || pixels > researchRasterLimits.maxDocumentPixels) {
      researchJobError('research_image_pixel_budget');
    }
  };
}
