import type {PDFPageProxy} from 'pdfjs-dist';
import type {ResearchDocumentPreview} from '../../shared/schemas/research-document-preview';
import type {TranslationSegment} from './PdfReadingTools';
import {useEffect, useMemo, useRef, useState} from 'react';

import type {ResearchDocument, ResearchDocumentParse} from '../../shared/types';

import type {ResearchSourceLocator} from '../../shared/schemas/research-source-locator';
import type {RocClient} from '../shared/roc-client';
import {projectParsedRegionToPdf} from '../../shared/research-document-coordinates';

import {type AnnotationDraft, type AnnotationTransitionGuard} from './PaperAnnotations';
import {type PdfTextSelection} from './PdfTextLayer';

import type {ReadingHighlight} from '../../shared/schemas/research-reading';
import type {ResearchDocumentAnnotationTarget} from '../../shared/schemas/research-document-annotations';

import {type InlineCommandAction, type InlineSelectionContext} from '../canvas/InlineCommandBar';

import {usePdfDocument} from './use-pdf-document';
import {usePdfViewport} from './use-pdf-viewport';
import {usePdfPageRenderer} from './use-pdf-page-renderer';
type Location = ResearchDocumentParse['content']['blocks'][number]['locations'][number];
export type PaperPdfViewProps = {
  client: RocClient; projectId: string; document: ResearchDocument; parsed: ResearchDocumentParse | null;
  selection: {blockId: string; locationIndex: number} | null;
  /** Validated scientific cell/object geometry in the captured parse coordinate system. */
  focusLocation?: ResearchSourceLocator['locations'][number] | null;
  onSelectBlock: (selection: {blockId: string; locationIndex: number}) => void
  canAnnotate: boolean;
  enableInlineCommands?: boolean;
  onNote?: (text: string) => void; onTranslate?: (segments: TranslationSegment[], label: string) => void;
};
type ProjectedLocation = {
  blockId: string; locationIndex: number; label: string; locator: string;
  region: [number, number, number, number] | null; wholePage: boolean
};
type PageLocation = Pick<ProjectedLocation, 'blockId' | 'locationIndex' | 'label' | 'locator'> & {location: Location};
/** Own one PDF worker and one visible page. All geometry comes from a sealed parse and actual PDF viewport. */
export function usePaperPdfView({client, projectId, document, parsed, selection, focusLocation = null, onSelectBlock, canAnnotate, enableInlineCommands = false, onNote, onTranslate}: PaperPdfViewProps) {
  const {key, current, preview, error, setError, viewActive, reload} = usePdfDocument({client, projectId, document, parsed});
  const [textSelection,setTextSelection]=useState<PdfTextSelection|null>(null);
  const [inlineCommandsOpen,setInlineCommandsOpen]=useState(false);
  const [highlights,setHighlights]=useState<ReadingHighlight[]>([]),[query,setQuery]=useState('');
  const [candidateRequest, setCandidateRequest] = useState<{key: string; locations: ProjectedLocation[]; pageOnly: boolean; fromPoint: boolean} | null>(null);
  const [annotationsOpen, setAnnotationsOpen] = useState<{key: string; open: boolean} | null>(null);
  const [annotationDraft, setAnnotationDraft] = useState<{key: string; draft: AnnotationDraft} | null>(null);
  const [annotationLocation, setAnnotationLocation] = useState<{key: string; target: ResearchDocumentAnnotationTarget} | null>(null);
  const [regionMode, setRegionMode] = useState<string | null>(null);
  const [regionError, setRegionError] = useState<{key: string; message: string} | null>(null);
  const annotationButtonRef = useRef<HTMLButtonElement>(null);
  const annotationGuard = useRef<AnnotationTransitionGuard | null>(null);
  const dragOverlayRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{paintKey: string; pointerId: number; x: number; y: number} | null>(null);
  const skipClick = useRef(false);
  const parsedLocations = useMemo(() => {
    const blocks = new Map<string, ResearchDocumentParse['content']['blocks'][number]>();
    const pages = new Map<number, PageLocation[]>();
    for (const block of parsed?.content.blocks ?? []) {
      if (!blocks.has(block.id)) blocks.set(block.id, block);
      block.locations.forEach((location, locationIndex) => {
        const page = pages.get(location.page) ?? [];
        page.push({blockId: block.id, locationIndex, label: block.label, locator: block.locator, location});
        pages.set(location.page, page);
      });
    }
    return {blocks, pages};
  }, [parsed?.content]);
  const frames = useMemo(() => {
    const result = new Map<number, NonNullable<ResearchDocumentPreview['coordinates']>['pages'][number]['frame']>();
    for (const page of current?.preview?.coordinates?.pages ?? []) if (!result.has(page.page)) result.set(page.page, page.frame);
    return result;
  }, [current?.preview?.coordinates]);
  const block = selection === null ? null : parsedLocations.blocks.get(selection.blockId) ?? null;
  const location: Location | null = selection === null || block === null ? null : block.locations[selection.locationIndex] ?? null;
  const viewport = usePdfViewport({viewActive, documentKey: key,
    selectionKey: JSON.stringify([selection?.blockId, selection?.locationIndex, focusLocation]),
    initialPage: focusLocation?.page ?? location?.page ?? 1});
  const {pageKey, pageNumber, zoom, rasterKey, scrollRef, areaRef, fitPage,
    pageDraft, pageError, setPageDraft, setPageError, setPageSelection, setZoomSelection, setFitPage} = viewport;
  const overlayKey = JSON.stringify([rasterKey, selection, focusLocation, current?.preview?.coordinates?.snapshotHash]);
  const candidateKey = JSON.stringify([key, pageNumber]);
  const frame = frames.get(pageNumber) ?? undefined;

  useEffect(()=>{setTextSelection(null);setInlineCommandsOpen(false);},[key,pageNumber]);

  const inlineSelection: InlineSelectionContext | null = enableInlineCommands && textSelection !== null && textSelection.text.trim().length > 0
    ? {filePath: document.filename, documentId: document.id, selectionText: textSelection.text, lineRange: null, source: 'pdf', page: pageNumber}
    : null;
  const runInlineCommand = (action: InlineCommandAction, context: InlineSelectionContext): void => {
    window.dispatchEvent(new CustomEvent('roc:inline-selection-command', {detail: {action, context}}));
    setInlineCommandsOpen(false);
  };
  const {canvasRef, raster} = usePdfPageRenderer(current, key, viewport, setError);
  const projection = useMemo(() => {
    const locations: ProjectedLocation[] = [];
    if (raster === null) return {locations, focus: null, error: null};
    try {
      if (frame !== undefined && frame.kind !== 'pdf') throw new Error('所选解析页没有 PDF 坐标基准。');
      for (const entry of parsedLocations.pages.get(pageNumber) ?? []) {
        const {location, ...identity} = entry;
        let region: ProjectedLocation['region'] = null, wholePage = false;
        if (frame !== undefined && location.bbox !== null && location.coordinateOrigin !== null) {
          const [x1, y1, x2, y2] = location.bbox;
          wholePage = x1 === 0 && y1 === 0 && x2 === frame.width && y2 === frame.height;
          const [left, top, right, bottom] = projectParsedRegionToPdf({frame, bbox: location.bbox, coordinateOrigin: location.coordinateOrigin});
          const points = [[left,top], [left,bottom], [right,top], [right,bottom]].map(([x,y]) => raster.viewport.convertToViewportPoint(x,y));
          region = [Math.min(...points.map(point => point[0])) / raster.ratio, Math.min(...points.map(point => point[1])) / raster.ratio,
            Math.max(...points.map(point => point[0])) / raster.ratio, Math.max(...points.map(point => point[1])) / raster.ratio];
        }
        locations.push({...identity, region, wholePage});
      }
      let focus: {region: ProjectedLocation['region']; wholePage: boolean} | null = null;
      if (focusLocation !== null && focusLocation.page === pageNumber) {
        let region: ProjectedLocation['region'] = null;
        if (focusLocation.bbox !== null && focusLocation.coordinateOrigin !== null && frame !== undefined) {
          const [left, top, right, bottom] = projectParsedRegionToPdf({
            frame, bbox: focusLocation.bbox, coordinateOrigin: focusLocation.coordinateOrigin});
          region = viewportRegion([left, top, right, bottom], raster.viewport, raster.ratio);
        }
        focus = {region, wholePage: false};
      }
      return {locations, focus, error: null};
    } catch (error) {
      return {locations: [], focus: null, error: error instanceof Error ? error.message : String(error)};
    }
  }, [raster, parsedLocations, pageNumber, frame, focusLocation]);
  const selected = selection === null ? null : projection.locations.find(location =>
    location.blockId === selection.blockId && location.locationIndex === selection.locationIndex) ?? null;
  const currentPaint = raster === null || projection.error !== null ? null : {
    ...raster, locations: projection.locations, region: (projection.focus ?? selected)?.region ?? null,
    pageOnly: (projection.focus ?? selected) !== null && (projection.focus ?? selected)?.region === null,
    wholePage: (projection.focus ?? selected)?.wholePage ?? false
  };
  const failure = (error?.key === key ? error.message : null) ?? projection.error;
  const candidates = failure === null && candidateRequest?.key === candidateKey ? candidateRequest : null;
  const changeAnnotation = (proceed: () => void): void => {
    if (annotationGuard.current) annotationGuard.current.request(proceed); else proceed();
  };
  const navigate = (page: number): void => {
    if (page === pageNumber) return;
    changeAnnotation(() => setPageSelection({key: pageKey, page}));
  };
  const showAnnotations = preview !== null && parsed!==null && annotationsOpen?.key === key && annotationsOpen.open;
  const draft = annotationDraft?.key === candidateKey ? annotationDraft.draft : null;
  const selecting = canAnnotate && parsed!==null && regionMode === overlayKey;
  const beginDraft = (location: ResearchDocumentAnnotationTarget['location']): void => changeAnnotation(() => {
    setRegionMode(null);
    setRegionError(null);
    setAnnotationsOpen({key, open: true});
    setAnnotationDraft({key: candidateKey, draft: {id: crypto.randomUUID(), page: pageNumber, location}});
    setAnnotationLocation(null);
  });
  const selectedAnnotation = annotationLocation?.key === key && annotationLocation.target.page === pageNumber ? annotationLocation.target : null;
  const shownLocation = draft?.location ?? selectedAnnotation?.location;
  const annotationRegion = currentPaint !== null && shownLocation?.kind === 'pdf-region' ?
    viewportRegion(shownLocation.bbox, currentPaint.viewport, currentPaint.ratio) : null;
  const resetDrag = (): void => {drag.current = null; if (dragOverlayRef.current !== null) dragOverlayRef.current.style.display = 'none';};
  return {
    document,
    annotationButtonRef, annotationGuard, annotationRegion, areaRef, beginDraft, canAnnotate,
    candidateKey, candidates, canvasRef, changeAnnotation, client, current,
    currentPaint, draft, drag, dragOverlayRef, enableInlineCommands, failure,
    fitPage, frame, highlights, inlineCommandsOpen, inlineSelection, key,
    navigate, onNote, onSelectBlock, onTranslate, overlayKey, pageDraft,
    pageError, pageNumber, parsed, preview, projectId, query,
    rasterKey, regionError, reload, resetDrag, runInlineCommand, scrollRef,
    selected, selecting, setAnnotationDraft, setAnnotationLocation, setAnnotationsOpen, setCandidateRequest,
    setFitPage, setHighlights, setInlineCommandsOpen, setPageDraft, setPageError, setQuery,
    setRegionError, setRegionMode, setTextSelection, setZoomSelection, showAnnotations, skipClick,
    textSelection, zoom,
  };
}

function viewportRegion(bbox: [number, number, number, number], viewport: ReturnType<PDFPageProxy['getViewport']>,
  ratio: number): [number, number, number, number] {
  const [left, bottom, right, top] = bbox;
  const points = [[left,bottom], [left,top], [right,bottom], [right,top]].map(([x,y]) => viewport.convertToViewportPoint(x,y));
  return [Math.min(...points.map(point => point[0])) / ratio, Math.min(...points.map(point => point[1])) / ratio,
    Math.max(...points.map(point => point[0])) / ratio, Math.max(...points.map(point => point[1])) / ratio];
}

export type PaperPdfViewController = ReturnType<typeof usePaperPdfView>;
