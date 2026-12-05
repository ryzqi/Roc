import {StatusBadge} from '../shared/StatusBadge';

import PdfTextLayer from './PdfTextLayer';

import type {PaperPdfViewController} from './use-paper-pdf-view';

type Props = Pick<PaperPdfViewController, 'annotationRegion' | 'areaRef' | 'beginDraft' | 'candidateKey' | 'canvasRef' | 'current' | 'currentPaint' | 'drag' | 'dragOverlayRef' | 'enableInlineCommands' | 'failure' | 'frame' | 'highlights' | 'onSelectBlock' | 'overlayKey' | 'pageNumber' | 'query' | 'rasterKey' | 'resetDrag' | 'selected' | 'selecting' | 'setCandidateRequest' | 'setInlineCommandsOpen' | 'setRegionError' | 'setTextSelection' | 'skipClick'>;
export function PdfPageSurface({
    annotationRegion, areaRef, beginDraft, candidateKey, canvasRef, current,
    currentPaint, drag, dragOverlayRef, enableInlineCommands, failure, frame,
    highlights, onSelectBlock, overlayKey, pageNumber, query, rasterKey,
    resetDrag, selected, selecting, setCandidateRequest, setInlineCommandsOpen, setRegionError,
    setTextSelection, skipClick,
}: Props): React.JSX.Element {
  return (<div ref={areaRef} className="relative w-full">
          {failure !== null || currentPaint !== null ? null : <div role="status"><StatusBadge tone="neutral" label="读取原文…"/></div>}
          <div className="relative w-fit" style={{visibility: failure === null && currentPaint !== null ? 'visible' : 'hidden'}} data-testid="reader-pdf-page"
              onClick={event => {
                if (skipClick.current) {skipClick.current = false; return;}
                if (selecting || !window.getSelection()?.isCollapsed) return;
                if (currentPaint === null || failure !== null) return;
                // ROC-005: Convert this click's viewport position to PDF page coordinates after any scrolling.
                const rect = event.currentTarget.getBoundingClientRect();
                const x = event.clientX - rect.left, y = event.clientY - rect.top;
                const matches = currentPaint.locations.filter(location => location.region !== null &&
                  x >= location.region[0] && x <= location.region[2] && y >= location.region[1] && y <= location.region[3]);
                const pageOnly = currentPaint.locations.some(location => location.region === null);
                if (matches.length === 1 && !pageOnly) {
                  setCandidateRequest(null); onSelectBlock({blockId: matches[0].blockId, locationIndex: matches[0].locationIndex});
                }
                else setCandidateRequest({key: candidateKey, locations: pageOnly ? currentPaint.locations : matches, pageOnly, fromPoint: true});
              }}>
            <canvas key={rasterKey} ref={canvasRef} data-testid="reader-pdf-canvas" aria-label={`原 PDF 第 ${pageNumber} 页`}
              className={selecting ? 'cursor-crosshair touch-none' : ''}
              onPointerDown={event => {
                if (!selecting || currentPaint === null || event.button !== 0) return;
                event.preventDefault();
                // ROC-005: Capture the canvas origin for this pointer gesture; a size observer cannot supply its viewport position.
                const rect = event.currentTarget.getBoundingClientRect();
                drag.current = {paintKey: overlayKey, pointerId: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top};
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={event => {
                const start = drag.current, overlay = dragOverlayRef.current;
                if (!selecting || start?.paintKey !== overlayKey || start.pointerId !== event.pointerId || overlay === null) return;
                // ROC-005: Pointer capture can continue outside the canvas or after scrolling; clamp against its current viewport bounds.
                const rect = event.currentTarget.getBoundingClientRect();
                const x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
                const y = Math.min(rect.height, Math.max(0, event.clientY - rect.top));
                Object.assign(overlay.style, {display: 'block', left: `${Math.min(start.x,x)}px`, top: `${Math.min(start.y,y)}px`,
                  width: `${Math.abs(x-start.x)}px`, height: `${Math.abs(y-start.y)}px`});
              }}
              onPointerCancel={resetDrag}
              onPointerUp={event => {
                const start = drag.current;
                if (!selecting || currentPaint === null || frame?.kind !== 'pdf' || start?.paintKey !== overlayKey || start.pointerId !== event.pointerId) return;
                // ROC-005: Commit the PDF annotation using the pointer-up canvas position and rendered size in the same frame.
                const rect = event.currentTarget.getBoundingClientRect(), viewport = currentPaint.viewport;
                const x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
                const y = Math.min(rect.height, Math.max(0, event.clientY - rect.top));
                const points = [[start.x,start.y], [start.x,y], [x,start.y], [x,y]].map(([px,py]) =>
                  viewport.convertToPdfPoint(px / rect.width * viewport.width, py / rect.height * viewport.height));
                const [left, bottom, right, top] = frame.viewport.viewBox;
                const bbox: [number, number, number, number] = [
                  Math.max(left, Math.min(...points.map(point => point[0]))), Math.max(bottom, Math.min(...points.map(point => point[1]))),
                  Math.min(right, Math.max(...points.map(point => point[0]))), Math.min(top, Math.max(...points.map(point => point[1])))
                ];
                resetDrag(); skipClick.current = true;
                event.currentTarget.releasePointerCapture(event.pointerId);
                if (bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) {setRegionError({key: candidateKey, message: '请拖出非空区域。'}); return;}
                beginDraft({kind: 'pdf-region', unit: 'pdf-user-space', bbox});
              }}
/>
            {currentPaint && current?<PdfTextLayer pdf={current.pdf} page={pageNumber} viewport={currentPaint.viewport} ratio={currentPaint.ratio}
              disabled={selecting} query={query} highlights={highlights} onSelection={setTextSelection}
              onCommandSelection={enableInlineCommands ? () => setInlineCommandsOpen(true) : undefined}/>:null}
            {currentPaint?.region ? <div data-testid="reader-pdf-region" data-source-block-id={selected?.blockId}
              data-source-location-index={selected?.locationIndex} role="note" aria-label="解析区域" className="pointer-events-none absolute border-2 border-accent-primary bg-[var(--accent-soft)] transition-none"
              style={{left: currentPaint.region[0], top: currentPaint.region[1], width: currentPaint.region[2]-currentPaint.region[0],
                height: currentPaint.region[3]-currentPaint.region[1]}}/> : null}
            {annotationRegion === null ? null : <div data-testid="reader-pdf-annotation-region" role="note" aria-label="用户批注区域"
              className="pointer-events-none absolute border-2 border-dashed border-accent-primary transition-none"
              style={{left: annotationRegion[0], top: annotationRegion[1], width: annotationRegion[2]-annotationRegion[0],
                height: annotationRegion[3]-annotationRegion[1]}}/>}
            {selecting ? <div ref={dragOverlayRef} data-testid="reader-pdf-selection-drag" className="pointer-events-none absolute border-2 border-dashed border-accent-primary transition-none"
              style={{display: 'none'}}/> : null}
          </div>
        </div>);
}
