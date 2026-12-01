import {useEffect, useRef, useState} from 'react';

import {type PDFPageProxy, type RenderTask} from 'pdfjs-dist';

import type {OpenDocument, usePdfDocument} from './use-pdf-document';

import type {usePdfViewport} from './use-pdf-viewport';

const maximumCanvasPixels = 4_000_000;

export function usePdfPageRenderer(current: OpenDocument | null, key: string,
  {width, fitHeight, fitPage, zoom, pixelRatio, pageNumber, rasterKey}: ReturnType<typeof usePdfViewport>,
  setError: ReturnType<typeof usePdfDocument>['setError']
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rasterRelease = useRef<Promise<void>>(Promise.resolve());
  const [painted, setPainted] = useState<{
    key: string; viewport: ReturnType<PDFPageProxy['getViewport']>; ratio: number
  } | null>(null);
  useEffect(() => {
    setPainted(null);
    if (current === null || width <= 0) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    let page: PDFPageProxy | null = null;
    const canvas = canvasRef.current!;
    const previousRelease = rasterRelease.current;
    const settled = (async () => {
      await previousRelease;
      if (cancelled) return;
      page = await current.pdf.getPage(pageNumber);
      if (cancelled) return;
      const base = page.getViewport({scale: 1});
      const cssScale = (fitPage ? Math.min(width/base.width,Math.max(100,fitHeight-16)/base.height) : width/base.width) * zoom;
      const scale = Math.min(cssScale * pixelRatio, Math.sqrt(maximumCanvasPixels / (base.width * base.height)));
      const viewport = page.getViewport({scale});
      const ratio = scale / cssScale;
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = `${viewport.width / ratio}px`;
      canvas.style.height = `${viewport.height / ratio}px`;
      task = page.render({canvas, viewport});
      await task.promise;
      if (!cancelled) setPainted({key: rasterKey, viewport, ratio});
    })().catch((error: unknown) => {
      if (!cancelled) setError({key, message: error instanceof Error ? error.message : String(error)});
    });
    return () => {
      cancelled = true;
      task?.cancel();
      const release = (): void => {page?.cleanup(); canvas.width = 0; canvas.height = 0;};
      rasterRelease.current = settled.then(release, release);
    };
  }, [current, width, fitHeight, fitPage, zoom, pixelRatio, pageNumber, rasterKey, key, setError]);

  const raster = current !== null && painted?.key === rasterKey ? painted : null;
  return {canvasRef, raster};
}
