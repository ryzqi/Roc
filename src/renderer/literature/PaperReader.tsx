import {AnimatePresence} from 'motion/react';
import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';
import {ReceiptSearch} from 'reicon-react/icons/ReceiptSearch';

import {EmptyState} from '../shell/EmptyState';

import {requestReadingChange} from './reading-interactions';

import {ReaderTranslationRegion} from './ReaderTranslationRegion';

import type {PaperReaderProps} from './paper-reader-types';

import {usePaperReaderController} from './use-paper-reader-controller';
import {paperReaderView} from './paper-reader-view';
import {PaperReaderToolbar} from './PaperReaderToolbar';
import {PaperReaderDocumentControls} from './PaperReaderDocumentControls';
import {PaperReaderInspector, PaperReaderInspectorToggle} from './PaperReaderInspector';
import {PaperStructuredView} from './PaperStructuredView';
import './reading.css';

const ReadingTranslationPanel = retryableLazy(() => import('./ReadingTranslationPanel'));
const PaperPdfView = retryableLazy(() => import('./PaperPdfView'));

export type {PaperReaderProps} from './paper-reader-types';

export function PaperReader(props: PaperReaderProps): React.JSX.Element {
  const state = usePaperReaderController(props);
  const selected = state.selected;
  if (selected === null) {
    return (
      <EmptyState
        icon={ReceiptSearch}
        title="尚未选择文献"
        testId="reader-no-selection"
      />
    );
  }

  const view = paperReaderView(state, props, selected);
  const {
    activeDocument, addNote, changeTranslation, documents, literature, notesOpen,
    preserveSourceAnchor, reader, readerRoot, readingMode, scope, selectedPdfBlock,
    selectedPdfLocation, setBlockFilter, setPdfSelection, setTranslation, showOriginal, showParsed,
    translate, translation, translationGuardRef,
  } = view;
  const {projectPdfPath} = view.acquisition;
  return (
    <div ref={readerRoot} className="reading-paper flex h-full min-h-0 min-w-0 flex-col" data-testid="paper-reader" data-library-item={selected.id} data-notes-open={notesOpen} data-reading-mode={readingMode}>
          <PaperReaderToolbar {...view}/>

      {!reader.updateAvailable ? null : <div role="status" data-testid="reader-source-update"
        className="flex shrink-0 flex-wrap items-center gap-2 border-b-[0.5px] border-line-default px-3 py-2 text-ink-muted">
        <span>文档已有更新，当前保留原阅读版本。</span>
        <button type="button" onClick={reader.acceptUpdate}
          className="rounded-control border-[0.5px] border-line-default px-2 py-1 text-ink-primary hover:bg-[var(--overlay-hover)]">
          读取更新版本
        </button>
      </div>}

      {documents.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="reading-toolbar reading-navigation"><PaperReaderInspectorToggle {...view}/></div>
          <div className="reading-translation-region" hidden/>
          <div className="reading-workspace"><div className="reading-primary">
          <EmptyState
            icon={ReceiptSearch}
            title={projectPdfPath === null ? '这条文献还没有文档' : 'PDF 已保存到项目'}
            action={projectPdfPath === null ? undefined : {label: '打开 PDF', onClick: () => scope.openFileInCanvas(projectPdfPath)}}
            testId={projectPdfPath === null ? 'reader-no-document' : 'reader-project-pdf'}
          />
          </div><PaperReaderInspector {...view}/></div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <PaperReaderDocumentControls {...view}/>
          <div className="reading-workspace" data-translating={translation !== null}>
          <div className="reading-primary">
          {!reader.loading && showOriginal && activeDocument !== null && literature.projectId !== null ? (
            <div className={`reading-original ${showParsed ? 'reading-original-compare' : ''}`}>
              <LazyBoundary fallback={<p role="status" className="p-2 text-ink-muted">加载原文阅读器…</p>}>
                <PaperPdfView client={literature.client} projectId={literature.projectId} document={activeDocument} parsed={reader.parsed}
                  onNote={addNote} onTranslate={translate}
                  enableInlineCommands
                  canAnnotate={scope.writable && scope.projectId === literature.projectId}
                  selection={selectedPdfBlock === null ? null : {blockId: selectedPdfBlock, locationIndex: selectedPdfLocation}}
                  onSelectBlock={selection => {
                    if (!reader.parsed) return;
                    const next = {parseId: reader.parsed.run.id, ...selection};
                    requestReadingChange(literature.projectId ?? '', () => {
                      setPdfSelection(next);
                      setBlockFilter('all');
                      requestAnimationFrame(() => {
                        const target = document.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(selection.blockId)}"]`);
                        target?.focus({preventScroll: true});
                        target?.scrollIntoView({block: 'center'});
                      });
                    });
                  }}/>
              </LazyBoundary>
            </div>
          ) : null}
          <PaperStructuredView {...view}/>

          </div>
          <AnimatePresence>
          {translation && literature.projectId?<ReaderTranslationRegion key={translation.id}
            onClose={()=>changeTranslation(()=>preserveSourceAnchor(()=>setTranslation(null)))}>
            <LazyBoundary fallback={<p role="status">加载翻译…</p>}><ReadingTranslationPanel client={literature.client} projectId={literature.projectId}
            segments={translation.segments} label={translation.label} writable={scope.writable}
            transitionGuardRef={translationGuardRef} onNote={addNote} onClose={()=>preserveSourceAnchor(()=>setTranslation(null))}/></LazyBoundary>
          </ReaderTranslationRegion>:null}
          </AnimatePresence>
          <PaperReaderInspector {...view}/>
          </div>

        </div>
      )}
    </div>
  );
}
