import {createCanvas, loadImage} from '@napi-rs/canvas';
import {researchJobError} from './research-job';
import {inspectRasterHeader, inspectTiffHeaders} from './research-raster-headers';
import {assertRasterSize, rasterDecodeBudget, type RasterDimensions} from './research-raster-budget';

export type Raster = {width: number; height: number; data: Uint8Array};

type RasterDocument = {pageCount: number; dimensions: readonly RasterDimensions[]; page(pageNumber: number): Promise<Raster>};

export async function decodeRasterDocument(source: Buffer, extension: string): Promise<RasterDocument> {
  extension = extension.toLowerCase();
  const accountDecode = rasterDecodeBudget();
  if (extension === '.tif' || extension === '.tiff') {
    const dimensions = inspectTiffHeaders(source);
    const {default: UTIF} = await import('utif');
    const buffer = toArrayBuffer(source);
    const pages = UTIF.decode(buffer);
    if (pages.length !== dimensions.length) researchJobError('research_image_decode_failed');
    pages.forEach((directory, index) => {
      const widthTag = directory.t256;
      const heightTag = directory.t257;
      const width = Array.isArray(widthTag) && typeof widthTag[0] === 'number' ? widthTag[0] : undefined;
      const height = Array.isArray(heightTag) && typeof heightTag[0] === 'number' ? heightTag[0] : undefined;
      assertRasterSize(width, height);
      if (width !== dimensions[index].width || height !== dimensions[index].height) researchJobError('research_image_decode_failed');
    });
    return {
      pageCount: pages.length,
      dimensions,
      page: async (pageNumber) => {
        const directory = pages[pageNumber - 1];
        const expectedDimensions = dimensions[pageNumber - 1];
        if (directory === undefined || expectedDimensions === undefined) researchJobError('research_image_page_invalid');
        accountDecode(expectedDimensions);
        try {
          UTIF.decodeImage(buffer, directory);
          const width = directory.width;
          const height = directory.height;
          assertRasterSize(width, height);
          if (width !== expectedDimensions.width || height !== expectedDimensions.height) {
            researchJobError('research_image_decode_failed');
          }
          const data = UTIF.toRGBA8(directory);
          if (data.byteLength !== width * height * 4) researchJobError('research_image_pixel_buffer_invalid');
          return { width, height, data };
        } finally {
          directory.data = new Uint8Array(0);
        }
      }
    };
  }
  const expected = inspectRasterHeader(source, extension);
  return {pageCount: 1, dimensions: [expected], page: async pageNumber => {
    if (pageNumber !== 1) researchJobError('research_image_page_invalid');
    accountDecode(expected);
    const image = await loadImage(source);
    assertRasterSize(image.width, image.height);
    if (image.width !== expected.width || image.height !== expected.height) researchJobError('research_image_decode_failed');
    const canvas = createCanvas(image.width, image.height);
    try {
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, image.width, image.height);
      const imageData = context.getImageData(0, 0, image.width, image.height).data;
      return {width: image.width, height: image.height,
        data: new Uint8Array(imageData.buffer, imageData.byteOffset, imageData.byteLength)};
    } finally {canvas.width = 0; canvas.height = 0;}
  }};
}

export async function imagePng(image: Raster): Promise<Buffer> {
  assertRasterSize(image.width, image.height);
  const canvas = createCanvas(image.width, image.height);
  try {
    const context = canvas.getContext('2d');
    const imageData = context.createImageData(image.width, image.height);
    if (image.data.byteLength === image.width * image.height * 4) {
      imageData.data.set(image.data);
    } else if (image.data.byteLength === image.width * image.height * 3) {
      for (let source = 0, target = 0; source < image.data.length; source += 3, target += 4) {
        imageData.data[target] = image.data[source];
        imageData.data[target + 1] = image.data[source + 1];
        imageData.data[target + 2] = image.data[source + 2];
        imageData.data[target + 3] = 255;
      }
    } else if (image.data.byteLength === image.width * image.height) {
      for (let source = 0, target = 0; source < image.data.length; source += 1, target += 4) {
        const value = image.data[source];
        imageData.data[target] = value;
        imageData.data[target + 1] = value;
        imageData.data[target + 2] = value;
        imageData.data[target + 3] = 255;
      }
    } else {
      researchJobError('research_image_pixel_buffer_invalid');
    }
    context.putImageData(imageData, 0, 0);
    return await canvas.encode('png');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  const buffer = bytes.buffer;
  if (buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength) return buffer;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

