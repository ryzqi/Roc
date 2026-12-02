import {DesktopIcon} from '../shared/DesktopIcon';
import {ChevronLeft} from 'reicon-react/icons/ChevronLeft';
import {ChevronRight} from 'reicon-react/icons/ChevronRight';
import {Scanner} from 'reicon-react/icons/Scanner';
import {SearchZoomIn} from 'reicon-react/icons/SearchZoomIn';
import {SearchZoomOut} from 'reicon-react/icons/SearchZoomOut';

import {ErrorBar} from '../shell/ErrorBar';

import PaperAnnotations from './PaperAnnotations';

import PdfReadingTools from './PdfReadingTools';

import {InlineCommandBar} from '../canvas/InlineCommandBar';

import {usePaperPdfView, type PaperPdfViewProps} from './use-paper-pdf-view';
import {PdfPageSurface} from './PdfPageSurface';

export default function PaperPdfView(props: PaperPdfViewProps): React.JSX.Element {
  const {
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
  } = usePaperPdfView(props);
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-[-2px]" data-testid="reader-pdf" tabIndex={0} aria-label="原 PDF 阅读"
      onKeyDown={event => {
        if (event.key === 'Escape' && selecting) {event.preventDefault(); resetDrag(); setRegionMode(null); annotationButtonRef.current?.focus(); return;}
        if (current === null || ['INPUT', 'TEXTAREA', 'SELECT'].includes((event.target as HTMLElement).tagName)) return;
        const page = event.key === 'PageDown' ? Math.min(current.pdf.numPages, pageNumber + 1) :
          event.key === 'PageUp' ? Math.max(1, pageNumber - 1) :
          event.key === 'Home' ? 1 : event.key === 'End' ? current.pdf.numPages : null;
        if (page !== null) {event.preventDefault(); navigate(page);}
      }}>
      <div className="reading-pdf-navigation flex shrink-0 flex-wrap items-center gap-1 border-b-[0.5px] border-line-default px-2 py-1.5 text-[length:var(--font-meta-size)]">
        <span className="mr-auto text-ink-muted">原 PDF</span>
        <button type="button" aria-label="上一页" disabled={current === null || pageNumber <= 1} onClick={() => navigate(pageNumber - 1)}
          className="rounded-control p-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40"><DesktopIcon glyph={ChevronLeft}/></button>
        <form className="flex items-center gap-1" onSubmit={event => {
          event.preventDefault();
          const requested = Number(pageDraft);
          if (current === null || !Number.isInteger(requested) || requested < 1 || requested > current.pdf.numPages) {
            setPageError('页码超出原文件范围。'); return;
          }
          setPageError(null); navigate(requested);
        }}>
          <input type="number" min={1} max={current?.pdf.numPages} value={pageDraft} onChange={event => setPageDraft(event.target.value)}
            aria-label="PDF 页码" disabled={current === null} className="w-12 rounded-control border-[0.5px] border-line-default bg-surface-raised px-1 text-center"/>
          <span className="text-ink-muted">/ {current?.pdf.numPages ?? '…'}</span>
          <button type="submit" disabled={current === null} className="rounded-control px-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40">前往</button>
        </form>
        <button type="button" aria-label="下一页" disabled={current === null || pageNumber >= current.pdf.numPages} onClick={() => navigate(pageNumber + 1)}
          className="rounded-control p-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40"><DesktopIcon glyph={ChevronRight}/></button>
        <button type="button" aria-label="缩小 PDF" disabled={current === null || zoom <= 0.5} onClick={() => setZoomSelection({key, value: Math.max(0.5, zoom - 0.25)})}
          className="rounded-control p-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40"><DesktopIcon glyph={SearchZoomOut}/></button>
        <button type="button" aria-label="PDF 适宽" disabled={current === null} onClick={() => {setFitPage(false);setZoomSelection({key, value: 1});}}
          className="rounded-control px-1 text-ink-muted hover:bg-[var(--overlay-hover)] disabled:opacity-40">{zoom === 1 ? (fitPage?'适页':'适宽') : `${Math.round(zoom*100)}%`}</button>
        <button type="button" disabled={current===null} aria-pressed={fitPage} onClick={()=>{setFitPage(true);setZoomSelection({key,value:1});}} className="rounded-control px-1 hover:bg-[var(--overlay-hover)]">适页</button>
        <button type="button" aria-label="放大 PDF" disabled={current === null || zoom >= 3} onClick={() => setZoomSelection({key, value: Math.min(3, zoom + 0.25)})}
          className="rounded-control p-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40"><DesktopIcon glyph={SearchZoomIn}/></button>
        <button type="button" disabled={currentPaint === null || failure !== null}
          aria-expanded={candidates !== null} data-testid="reader-pdf-page-blocks"
          onClick={() => setCandidateRequest(candidates === null ? {key: candidateKey, locations: currentPaint!.locations,
            pageOnly: currentPaint!.locations.some(location => location.region === null), fromPoint: false} : null)}
          className="rounded-control px-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40">本页解析块</button>
        <button ref={annotationButtonRef} type="button" aria-expanded={showAnnotations} disabled={current?.preview == null || parsed===null || failure !== null}
          data-testid="reader-annotations-toggle" onClick={() => changeAnnotation(() => setAnnotationsOpen({key, open: !showAnnotations}))}
          className="rounded-control px-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40">批注</button>
        {canAnnotate ? <button type="button" aria-label="框选 PDF 批注区域" aria-pressed={selecting}
          disabled={currentPaint === null || frame?.kind !== 'pdf' || failure !== null}
          onClick={() => {resetDrag(); setRegionError(null); setRegionMode(selecting ? null : overlayKey);}}
          className="rounded-control p-1 hover:bg-[var(--overlay-hover)] disabled:opacity-40"><DesktopIcon glyph={Scanner}/></button> : null}
      {current && onNote && onTranslate?<PdfReadingTools key={key} client={client} projectId={projectId} documentId={document.id} sourceHash={document.sourceHash}
        pdf={current.pdf} page={pageNumber} navigate={navigate} selection={textSelection} writable={canAnnotate} highlights={highlights}
        onHighlights={setHighlights} onQuery={setQuery} onNote={onNote} onTranslate={onTranslate}/>:null}
      </div>
      <div ref={scrollRef} data-testid="reader-pdf-scroll" className="min-h-0 flex-1 overflow-auto px-2 py-2 [scrollbar-gutter:stable]">
        {failure === null ? null : <ErrorBar error={{level: 'blocked', message: failure, retry: reload}}/>}
        {pageError === null ? null : <p role="alert" className="text-[var(--st-warn)]">{pageError}</p>}
        {regionError?.key === candidateKey ? <p role="alert" className="text-[var(--st-warn)]">{regionError.message}</p> : null}
        {selecting ? <p role="status" className="mb-2 text-ink-muted">拖动框选批注区域，Escape 取消。</p> : null}
        {!showAnnotations || preview === null || parsed===null ? null : <PaperAnnotations key={key} client={client} projectId={projectId}
          document={document} parsed={parsed} preview={preview} canAnnotate={canAnnotate} draft={draft}
          transitionGuardRef={annotationGuard}
          onCreatePage={() => beginDraft({kind: 'page'})}
          onCloseDraft={() => {setAnnotationDraft(null); annotationButtonRef.current?.focus({preventScroll: true});}}
          onSelect={target => {
            setAnnotationLocation({key, target});
            setAnnotationDraft(null); resetDrag(); setRegionMode(null);
            navigate(target.page);
            canvasRef.current?.scrollIntoView({block: 'nearest'});
          }}/>}
        {currentPaint?.pageOnly ? <p role="note" className="mb-2 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="reader-pdf-page-only">该页未记录区域坐标，仅定位到页。</p> : null}
        {currentPaint?.wholePage ? <p role="note" className="mb-2 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="reader-pdf-whole-page">解析器记录的是整页范围，未细分块区域。</p> : null}
        {candidates === null ? null : <div className="mb-2 text-[length:var(--font-meta-size)]" data-testid="reader-pdf-block-candidates">
          {candidates.pageOnly ? <p role="note" className="text-ink-muted">仅有页定位，请选择本页解析块。</p> :
            candidates.fromPoint && candidates.locations.length > 1 ? <p role="note" className="text-ink-muted">多个区域覆盖该位置，请选择解析块。</p> : null}
          {candidates.locations.length === 0 ? <p role="note" className="text-ink-muted">此处没有已记录的解析区域。</p> :
            <ul>{candidates.locations.map(location => <li key={`${location.blockId}:${location.locationIndex}`}>
              <button type="button" data-testid="reader-pdf-block-candidate"
                disabled={currentPaint === null}
                aria-label={`定位到${location.label} ${location.locator} 位置${location.locationIndex + 1}`}
                className="my-0.5 w-full rounded-control px-1 py-0.5 text-left hover:bg-[var(--overlay-hover)] disabled:opacity-40"
                onClick={() => {setCandidateRequest(null); onSelectBlock({blockId: location.blockId, locationIndex: location.locationIndex});}}>
                <span className="block break-words">{location.label}，{location.locator}，位置 {location.locationIndex + 1}</span>
              </button>
            </li>)}</ul>}
        </div>}
        <PdfPageSurface {...{annotationRegion, areaRef, beginDraft, candidateKey, canvasRef, current, currentPaint, drag, dragOverlayRef, enableInlineCommands, failure, frame, highlights, onSelectBlock, overlayKey, pageNumber, query, rasterKey, resetDrag, selected, selecting, setCandidateRequest, setInlineCommandsOpen, setRegionError, setTextSelection, skipClick}}/>
      </div>
      <InlineCommandBar selection={inlineCommandsOpen ? inlineSelection : null} anchor={inlineCommandsOpen ? textSelection?.anchor ?? null : null}
        onAction={runInlineCommand} onDismiss={() => setInlineCommandsOpen(false)}/>
    </section>
  );
}
