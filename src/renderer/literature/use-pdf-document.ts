import {useCallback, useEffect, useReducer, useState, useSyncExternalStore} from 'react';

import {getDocument, PDFWorker, type PDFDocumentLoadingTask, type PDFDocumentProxy} from 'pdfjs-dist';
import PdfWorkerPort from 'pdfjs-dist/build/pdf.worker.min.mjs?worker';
import type {ResearchDocument, ResearchDocumentParse} from '../../shared/types';
import type {ResearchDocumentPreview} from '../../shared/schemas/research-document-preview';

import type {RocClient} from '../shared/roc-client';

import {documentContentHash} from './document-content-hash';

import {openPdfSource, releasePdfSource} from './pdf-source';
import {useViewActive, useViewSelected} from '../shared/view-activity';
import {rendererPdfShouldReclaim, subscribeRendererPdfPolicy} from '../shared/renderer-resource-budget';

export type OpenDocument = {key: string; preview: ResearchDocumentPreview | null; pdf: PDFDocumentProxy};
type PdfDocumentState = {
  opened: OpenDocument | null;
  previewMetadata: {key: string; value: ResearchDocumentPreview} | null;
  error: {key: string; message: string} | null;
};

export function usePdfDocument({client, projectId, document, parsed}: {
  client: RocClient; projectId: string; document: ResearchDocument; parsed: ResearchDocumentParse | null;
}) {
  const viewActive = useViewActive();
  const viewSelected = useViewSelected();
  const reclaim = useSyncExternalStore(subscribeRendererPdfPolicy, rendererPdfShouldReclaim);
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([projectId, document.id, parsed?.run.id, document.sourceHash, revision]);
  const [{opened, previewMetadata, error}, update] = useReducer(
    (state: PdfDocumentState, patch: Partial<PdfDocumentState>) => ({...state, ...patch}),
    {opened: null, previewMetadata: null, error: null}
  );
  const setError = useCallback((error: PdfDocumentState['error']) => update({error}), []);
  // Keep a selected, already open PDF warm briefly; do not begin loading while hidden.
  const active = viewSelected && !reclaim && (viewActive || opened?.key === key);
  // Sealed annotation metadata is small and must outlive the disposable PDF proxy.
  useEffect(() => {
    update({opened: null});
    if (!active) return;
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    let worker: PDFWorker | null = null;
    let port: Worker | null = null;
    let sourceRelease: (() => void) | null = null;
    let transportFailure: unknown;
    const controller = new AbortController();
    const release = (): void => {
      const loading = task, ownedWorker = worker, ownedPort = port;
      sourceRelease?.(); sourceRelease = null;
      task = null; worker = null; port = null;
      const terminate = (): void => {ownedWorker?.destroy(); ownedPort?.terminate();};
      if (loading === null) terminate();
      else void loading.destroy().finally(terminate).catch(error => console.error('research_pdf_cleanup_failed', error));
    };
    setError(null);
    void (async () => {
      let preview:ResearchDocumentPreview|null=null;
      if(parsed){
      const parseHash = await documentContentHash(parsed.content);
      if (cancelled) return;
      const result = await client.api.research.previewDocument({
        projectId, documentId: document.id, parseId: parsed.run.id, sourceHash: document.sourceHash, parseHash
      });
      if (result.ok) {
        preview = result.data;
        sourceRelease = () => releasePdfSource(result.data.sourceUrl);
      }
      if (cancelled) {release(); return;}
      if (!result.ok) throw new Error(result.error.message);
      }
      if (document.mediaType !== 'application/pdf') throw new Error('所选原文件不是 PDF。');
      // The protocol validates project membership and the immutable source hash even before parsing.
      const sourceUrl=preview?.sourceUrl??`roc-preview://research/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(document.id)}/source/${document.sourceHash}`;
      const {dispose, ...source} = await openPdfSource(sourceUrl, document.size, controller.signal, error => {
        transportFailure = error;
        if (!cancelled) setError({key, message: error instanceof Error ? error.message : String(error)});
        release();
      });
      sourceRelease = dispose;
      if (cancelled) {dispose(); return;}
      port = new PdfWorkerPort();
      worker = PDFWorker.create({port});
      task = getDocument({...source, worker, stopAtErrors: true, useSystemFonts: true});
      const pdf = await task.promise;
      if (cancelled) return;
      if (preview && preview.pageCount > 0 && preview.pageCount !== pdf.numPages) throw new Error('原文件页数与解析记录不一致。');
      if (preview !== null) update({previewMetadata: {key, value: preview}});
      update({opened: {key, preview, pdf}});
    })().catch((error: unknown) => {
      error = transportFailure ?? error;
      if (!cancelled) setError({key, message: error instanceof Error ? error.message : String(error)});
      release();
    });
    return () => {
      cancelled = true;
      controller.abort();
      release();
      update({opened: null});
      };
  }, [active, client, projectId, document.id, document.sourceHash, document.size, parsed?.run.id, parsed?.content, key, setError]);

  const current = active && opened?.key === key ? opened : null;
  const preview = previewMetadata?.key === key ? previewMetadata.value : null;
  return {key, current, preview, error, setError, viewActive, reload: () => setRevision(revision => revision + 1)};
}
