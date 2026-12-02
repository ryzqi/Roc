import {DesktopIcon} from '../shared/DesktopIcon';
import type {ResearchDocument, ResearchParseTier} from '../../shared/types';
import {Download} from 'reicon-react/icons/Download';
import {ReceiptSearch} from 'reicon-react/icons/ReceiptSearch';
import {Sparkles} from 'reicon-react/icons/Sparkles';
import {Stop} from 'reicon-react/icons/Stop';
import {TextTool} from 'reicon-react/icons/TextTool';

import {requestReadingChange} from './reading-interactions';

import {ToolPopover} from '../shared/ToolPopover';
import {SelectMenu} from '../shared/SelectMenu';
import {SegmentedControl} from '../shared/SegmentedControl';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';

import {ActionButton} from '../shared/form-ui';
import {ActionStatus} from '../shared/action-status';

import type {PaperReaderView} from './paper-reader-view';
const TIER_OPTIONS: ReadonlyArray<{ value: ResearchParseTier | 'settings'; label: string; title: string }> = [
  { value: 'settings', label: '跟随设置', title: '使用设置页选定的论文解析档位' },
  { value: 'compact', label: '轻量', title: 'PP-OCRv6 Tiny + 文档布局和表格识别，约 19 MB' },
  { value: 'complete', label: '完整', title: 'OvisOCR3 8-bit，复杂文档、公式与表格识别' }
];
const STATUS_LABELS: Readonly<Record<ResearchDocument['status'], string>> = {
  imported: '已导入，尚未解析',
  parsing: '解析中',
  ready: '解析完成',
  failed: '解析失败',
  cancelled: '解析已取消'
};
import {PaperReaderInspectorToggle} from './PaperReaderInspector';

export function PaperReaderDocumentControls(view: PaperReaderView): React.JSX.Element {
  const {
    actionBusy, activeDocument, activeDocumentId, addNote, askAssistant, blockFilter,
    blocks, changeReadingMode, comparePdf, content, copy, documents,
    downloadPending, largeText, literature, modelsState, openInFilesView, parseOpen,
    parseTier, pendingReparseCount, reader, reparsePending, scope, selectReaderDocument,
    selectedPdfBlock, selectedPdfLocation, selectedText, setBlockFilter, setLargeText, setParseOpen,
    setParseTier, setPdfSelection, setReadingMode, showOriginal, showParsed, startModelDownload,
    startReparseAll, translate,
  } = view;
  return (<div className="reading-document-controls" data-testid="reader-controls">
          {documents.length > 1 ? (
          <div role="tablist" aria-label="文档" className="reading-document-tabs flex shrink-0 flex-wrap items-center gap-1 border-b-[0.5px] border-line-default px-2 py-1.5">
            {documents.map((document) => (
              <button
                key={document.id}
                type="button"
                role="tab"
                aria-selected={document.id === activeDocumentId}
                tabIndex={document.id === activeDocumentId || (activeDocumentId === null && document.id === documents[0].id) ? 0 : -1}
                onClick={() => selectReaderDocument(document.id)}
                onKeyDown={event => {
                  const index = documents.findIndex(entry => entry.id === document.id);
                  const next = event.key === 'ArrowRight' ? (index + 1) % documents.length :
                    event.key === 'ArrowLeft' ? (index + documents.length - 1) % documents.length :
                    event.key === 'Home' ? 0 : event.key === 'End' ? documents.length - 1 : null;
                  if (next === null) return;
                  event.preventDefault();
                  selectReaderDocument(documents[next].id);
                  const tabs = event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  tabs[next].focus();
                }}
                data-testid={`reader-document-tab-${document.id}`}
                className={
                  document.id === activeDocumentId
                    ? 'h-[var(--control-height-compact)] max-w-[16rem] truncate rounded-control border-[0.5px] border-line-default bg-accent-soft px-2 text-ink-primary text-[length:var(--font-meta-size)]'
                    : 'h-[var(--control-height-compact)] max-w-[16rem] truncate rounded-control border-[0.5px] border-transparent px-2 text-ink-muted text-[length:var(--font-meta-size)] hover:bg-[var(--overlay-hover)] hover:text-ink-primary'
                }
              >
                {document.filename}
              </button>
            ))}
          </div>          ) : null}

          <div className="reading-toolbar reading-navigation">
            <PaperReaderInspectorToggle {...view}/>
          {activeDocument?.mediaType === 'application/pdf' ? (
            <>
              <div role="group" aria-label="阅读视图" className="reading-view-switch">
                <button type="button" className="ui-press relative isolate" data-testid="reader-original-pdf" aria-pressed={showOriginal && !showParsed}
                  onClick={() => changeReadingMode('original')}>{showOriginal && !showParsed ? <SelectionIndicator layoutId="reader-view-selection" testId="reader-view-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}原文</button>
                <button type="button" className="ui-press relative isolate" data-testid="reader-parsed-text" aria-pressed={!showOriginal}
                  disabled={reader.parsed === null} onClick={() => changeReadingMode('parsed')}>{!showOriginal ? <SelectionIndicator layoutId="reader-view-selection" testId="reader-view-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}解析</button>
                <button type="button" className="ui-press relative isolate" data-testid="reader-compare-pdf" aria-pressed={comparePdf && showParsed}
                  disabled={reader.parsed === null} onClick={() => changeReadingMode(comparePdf ? 'parsed' : 'compare')}>{comparePdf && showParsed ? <SelectionIndicator layoutId="reader-view-selection" testId="reader-view-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}对照</button>
              </div>
              {comparePdf && selectedPdfBlock !== null && content !== null && content.blocks.find(block => block.id === selectedPdfBlock)!.locations.length > 1 ? (
                <ToolPopover label="其他原文位置" testId="reader-block-locations">
                  {content.blocks.find(block => block.id === selectedPdfBlock)!.locations.map((location, index) => <button
                    key={index} type="button" className="ui-press block w-full rounded-control p-2 text-start hover:bg-[var(--overlay-hover)]"
                    aria-pressed={selectedPdfLocation === index} onClick={() => requestReadingChange(literature.projectId ?? '', () =>
                      setPdfSelection({parseId: reader.parsed!.run.id, blockId: selectedPdfBlock, locationIndex: index}))}>
                    第 {location.page} 页，位置 {index + 1}
                  </button>)}
                </ToolPopover>
              ) : null}
            </>
          ) : null}
          {activeDocument !== null && activeDocument.status !== 'ready' ? <span role="status" className="reading-parse-status" data-testid="reader-parse-status">{STATUS_LABELS[activeDocument.status]}</span> : null}
          <ToolPopover label="处理" triggerTestId="reader-parse-disclosure" testId="reader-parse-popover" open={parseOpen} onOpenChange={setParseOpen}>
          {activeDocument === null ? null : (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b-[0.5px] border-line-default px-3 py-2 text-[length:var(--font-meta-size)]">
              <span className="text-ink-muted" data-testid="reader-document-status" data-status={activeDocument.status}>
                {STATUS_LABELS[activeDocument.status]}
              </span>
              {activeDocument.status === 'parsing' ? (
                <>
                  <ActionStatus state="pending" className="text-ink-muted text-[length:var(--font-micro-size)]">
                    正在解析文档…
                  </ActionStatus>
                  {scope.writable ? <button
                    type="button"
                    disabled={literature.action.pending || activeDocument.activeParseId === null}
                    onClick={() => {
                      const parseId = activeDocument.activeParseId;
                      if (parseId === null) {
                        return;
                      }
                      void literature.cancelParse({ documentId: activeDocument.id, parseId });
                    }}
                    data-testid="reader-cancel-parse"
                    className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-[var(--st-warn)] text-[length:var(--font-meta-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
                  >
                    <DesktopIcon glyph={Stop} />
                    取消解析
                  </button> : null}
                </>
              ) : (
                <>
                  {scope.writable ? <SegmentedControl ariaLabel="解析档位" value={parseTier} onChange={setParseTier}
                    testId="reader-parse-tier" disabled={literature.parseInFlight !== null || literature.projectId === null}
                    options={TIER_OPTIONS} size="compact"/> : null}
                  {scope.writable ? <ActionButton variant="unstyled" loading={literature.parseInFlight === activeDocument.id} loadingLabel="启动解析…"
                    type="button"
                    disabled={literature.parseInFlight !== null || literature.projectId === null}
                    onClick={() => void literature.startParse(activeDocument.id, parseTier === 'settings' ? null : parseTier)}
                    data-testid="reader-start-parse"
                    className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-meta-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
                  >
                  <DesktopIcon glyph={Download} />
                  {activeDocument.status === 'ready' ? '重新解析' : '解析'}
                  </ActionButton> : null}
                </>
              )}
              {activeDocument.error === null ? null : (
                <span className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]" data-testid="reader-document-error">
                  {activeDocument.error}
                </span>
              )}
              <button
                type="button"
                onClick={() => openInFilesView(activeDocument.filename)}
                data-testid="reader-open-workspace-file"
                title="在工作区找同名文件"
                className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-muted text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] hover:text-ink-primary"
              >
                <DesktopIcon glyph={ReceiptSearch} />
                在工作区找同名文件
              </button>
            </div>
          )}

          {/*
            Parse-model state (T5.3 / R11). Shown next to the document it gates,
            because `document.parse` can only fail here when the models are missing —
            and a disabled button with no reason would read as a broken reader.
            `downloading` is the backend's own flag, so a download started elsewhere
            is reflected here too.
          */}
          <div
            className="flex shrink-0 flex-wrap items-center gap-2 border-b-[0.5px] border-line-default px-3 py-1.5 text-[length:var(--font-micro-size)]"
            data-testid="reader-models"
          >
            <span
              className={modelsState.tone === 'bad' ? 'text-[var(--st-bad)]' : 'text-ink-muted'}
              data-testid="reader-models-state"
              data-ready={modelsState.ready ? 'true' : 'false'}
              data-downloading={modelsState.downloading ? 'true' : 'false'}
            >
              解析模型：{modelsState.label}
            </span>
            {modelsState.canDownload && !modelsState.ready ? (
              <ActionButton variant="unstyled" loading={modelsState.downloading || downloadPending} loadingLabel="下载中…"
                type="button"
                disabled={modelsState.downloading || downloadPending}
                onClick={startModelDownload}
                data-testid="reader-models-download"
                title="首次使用需下载解析模型，文件较大。"
                className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
              >
                <DesktopIcon glyph={Download} />下载解析模型
              </ActionButton>
            ) : null}
            {modelsState.modelCount === 0 ? null : (
              <span className="font-mono text-ink-muted" data-testid="reader-models-count">
                {modelsState.modelCount} 个模型
              </span>
            )}
            {/*
              批量重解析（提案 §8.5）：换了解析模型或档位后，旧的解析结果不再代表「用当前
              模型解析出来的内容」。这是显式操作、不是自动触发——解析要跑分钟级，不能替用户
              决定什么时候占机器。只处理本文献下还没有当前结果的文档，已解析的仍需在单篇上
              显式「重新解析」，避免一次点击把整个库的块全部换代、连带证据引用失效。
            */}
            {!scope.writable || (pendingReparseCount === 0 && reparsePending === null) ? null : (
              <ActionButton variant="unstyled" loading={reparsePending !== null} loadingLabel={`正在重解析 ${(reparsePending?.ok ?? 0) + (reparsePending?.failed ?? 0)}…`}
                type="button"
                disabled={!modelsState.ready || reparsePending !== null}
                onClick={() => void startReparseAll()}
                data-testid="reader-reparse-pending"
                title="按当前档位重新解析所有还没有解析结果的文档。"
                className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
              >
                {`重解析待处理文档（${pendingReparseCount}）`}
              </ActionButton>
            )}
          </div>

          </ToolPopover>
            <ToolPopover label="工具" triggerTestId="reader-reading-tools" testId="reader-tools-popover"><div className="reading-toolbar">
            <SelectMenu label="结构化阅读分类" value={blockFilter} onChange={filter => {
              requestReadingChange(literature.projectId ?? '', () => {setBlockFilter(filter); setReadingMode('parsed');});
            }} options={[{value: 'all', label: '全部内容'}, {value: 'heading', label: '章节'}, {value: 'figure', label: '图'}, {value: 'table', label: '表格'}, {value: 'formula', label: '公式'}, {value: 'algorithm', label: '算法'}]}/>
            <ToolPopover label="跳转章节" testId="reader-outline-popover">
              {blocks.filter(block => block.kind === 'heading').map(block => <button key={block.id} type="button"
                className="ui-press block w-full rounded-control p-2 text-start hover:bg-[var(--overlay-hover)]"
                onClick={() => requestReadingChange(literature.projectId ?? '', () => {
                  setBlockFilter('all'); setReadingMode('parsed');
                  requestAnimationFrame(() => document.getElementById(`reader-block-${block.id}`)?.scrollIntoView({block: 'start'}));
                })}>{block.text}</button>)}
            </ToolPopover>
            <button type="button" disabled={!blocks.length} onClick={()=>translate(blocks.filter(block=>block.text.trim()).map(block=>({label:`${block.label}，${block.locator}`,text:block.text})),'解析全文翻译')}>翻译解析全文</button>
            <button type="button" disabled={!blocks.length} onClick={()=>void copy.copy(blocks.map(block=>block.kind==='heading'?`## ${block.text}`:block.kind==='formula'?`$$\n${block.text}\n$$`:block.text).join('\n\n'))}><CopyFeedbackIcon copied={copy.copied}/>复制 Markdown</button>
          <ActionButton variant="unstyled" loading={literature.assistant.pending} loadingLabel="问助手"
            type="button"
            disabled={actionBusy || literature.assistant.pending}
            onClick={askAssistant}
            data-testid="reader-ask-assistant"
            title="就这条文献向助手提问"
            className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
          >
            <DesktopIcon glyph={Sparkles} />
            问助手
          </ActionButton>
          <button
            type="button"
            onClick={() => setLargeText((current) => !current)}
            aria-pressed={largeText}
            title={largeText ? '切回标准字号' : '切换到大号字号'}
            data-testid="reader-text-size"
            className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)]"
          >
            <DesktopIcon glyph={TextTool} />
            {largeText ? '标准' : '大号'}
          </button>

            </div></ToolPopover>
            {selectedText?<>{scope.writable ? <button type="button" onClick={()=>addNote(`> ${selectedText.replace(/\n/g,'\n> ')}`)}>选区存为笔记</button> : null}
              <button type="button" onClick={()=>translate([{label:'解析文本选区',text:selectedText}],'选区翻译')}>翻译选区</button></>:null}
          </div>
          </div>);
}
