import {DesktopIcon} from '../shared/DesktopIcon';
import type {ParsedBlockKind} from './parse-blocks';
import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';
import {AlertCircle} from 'reicon-react/icons/AlertCircle';
import {Loader} from 'reicon-react/icons/Loader';
import {Scanner} from 'reicon-react/icons/Scanner';
import {Timer} from 'reicon-react/icons/Timer';

import {EmptyState} from '../shell/EmptyState';
import {ErrorBar} from '../shell/ErrorBar';

import {requestReadingChange} from './reading-interactions';

import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';

import type {PaperReaderView} from './paper-reader-view';
const BLOCK_STYLES: Readonly<Record<ParsedBlockKind, string>> = {
  heading: 'text-ink-primary font-medium',
  paragraph: 'text-ink-primary',
  table: 'font-mono text-ink-muted',
  formula: 'font-mono text-ink-primary',
  figure: 'text-ink-muted'
};
const ReadingFormula = retryableLazy(() => import('./ReadingFormula'));
const PaperBlockAsset = retryableLazy(() => import('./PaperBlockAsset'));

export function PaperStructuredView(view: PaperReaderView): React.JSX.Element {
  const {
    activeDocument, activeDocumentId, addNote, blockFilter, blocks, content,
    contentError, copy, focusLocator, largeText, literature, loadingContent,
    matchedBlockId, openAsset, reader, scope, selectedPdfBlock, setOpenAsset,
    setPdfSelection, setReadingMode, setSelectedText, showParsed, translate,
  } = view;
  return (<div hidden={!showParsed} className="reading-content min-h-0 min-w-0 flex-1 overflow-y-auto" data-testid="reader-content-area" onPointerUp={event=>{const selection=window.getSelection();if(selection && event.currentTarget.contains(selection.anchorNode) && event.currentTarget.contains(selection.focusNode))setSelectedText(selection.toString());}}>

            {focusLocator !== null && matchedBlockId === null && content !== null ? (
              <p role="note" className="mb-2 text-[var(--st-warn)] text-[length:var(--font-micro-size)]" data-testid="reader-jump-missed">
                locator「{focusLocator}」没有唯一的精确位置，未跳转。
              </p>
            ) : null}
            {loadingContent ? (
              <EmptyState tone="loading" icon={Loader} title="正在读取解析内容…" testId="reader-content-loading" />
            ) : contentError !== null ? (
              <ErrorBar
                error={{ level: 'blocked', message: contentError, retry: reader.retry, actionLabel: '核对文档版本与项目关联后重试。' }}
              />
            ) : content === null ? (
              activeDocument !== null && activeDocument.status !== 'ready' ? (
                <EmptyState
                  icon={Timer}
                  title="这条文档还没有解析结果"
                  testId="reader-content-missing"
                />
              ) : null
            ) : blocks.length === 0 ? (
              <EmptyState icon={AlertCircle} title="解析结果里没有内容块" testId="reader-content-empty-blocks" />
            ) : (
              <article
                className={
                  largeText
                    ? 'reading-article text-[length:var(--font-read-large-size)] leading-[1.8]'
                    : 'reading-article text-[length:var(--font-read-size)] leading-[1.8]'
                }
                data-testid="reader-blocks"
                data-text-size={largeText ? 'large' : 'standard'}
              >
                {blocks.map((block, index) => {
                  if(blockFilter!=='all' && (blockFilter==='algorithm'?!/algorithm|伪代码|算法/i.test(`${block.label} ${block.text}`):block.kind!==blockFilter))return null;
                  const assetKey = JSON.stringify([literature.projectId, activeDocumentId, reader.parsed?.run.id, block.id]);
                  const comparingAsset = openAsset === assetKey;
                  const hasAssetSurface = content.blocks[index].imageAssetId !== null ||
                    block.kind === 'table' || block.kind === 'formula';
                  return (
                  <section
                    key={block.id}
                    id={`reader-block-${block.id}`}
                    data-testid={`reader-block-${block.kind}`}
                    data-block-id={block.id}
                    data-locator={block.locator}
                    data-focused={block.id === selectedPdfBlock ? 'true' : undefined}
                    tabIndex={-1}
                    className={`reading-section-block ${BLOCK_STYLES[block.kind]} ${
                      block.id === selectedPdfBlock ? 'rounded-control bg-[var(--accent-soft)] px-2 py-1' : ''
                    } focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-[-2px]`}
                  >
                    <div className={comparingAsset ? 'grid grid-cols-2 items-start gap-2' : undefined}>
                    {block.kind === 'heading' ? (
                      <h3 className="text-ink-primary">{block.text}</h3>
                    ) : block.kind === 'formula' ? (
                      <LazyBoundary fallback={<pre>{block.text}</pre>}><ReadingFormula text={block.text}/></LazyBoundary>
                    ) : (
                      <p className="min-w-0 whitespace-pre-wrap break-words">
                        {block.kind === 'figure' ? <span className="text-ink-muted">[图] </span> : null}
                        {block.isBlank ? <span className="text-ink-muted">（空块）</span> : block.text}
                      </p>
                    )}
                    {!comparingAsset || activeDocument === null || reader.parsed === null || literature.projectId === null ? null :
                      <LazyBoundary fallback={<p role="status" className="text-ink-muted">加载解析图像…</p>}>
                        <PaperBlockAsset client={literature.client} projectId={literature.projectId} document={activeDocument}
                          parsed={reader.parsed} block={content.blocks[index]}/>
                      </LazyBoundary>}
                    </div>
                    {block.isBlank ? <p role="note" className="mt-1 text-[length:var(--font-meta-size)] text-ink-muted"
                      data-testid="reader-quality-empty">此块没有解析文本，请核对原文。</p> : null}
                    <p className="mt-0.5 font-mono text-ink-muted text-[length:var(--font-micro-size)]">
                      <span>{block.label}</span>{' '}<span>{block.locator}</span>{' '}<span>第 {block.page ?? '?'} 页</span>
                    </p>
                    {!hasAssetSurface ? null : content.blocks[index].imageAssetId === null ?
                      <p role="note" className="mt-1 text-[length:var(--font-meta-size)] text-ink-muted" data-testid="reader-block-asset-absent">
                        此块未保存解析图像。
                      </p> :
                      <button type="button" data-testid="reader-block-asset-toggle" aria-expanded={comparingAsset}
                        onClick={() => setOpenAsset(comparingAsset ? null : assetKey)}
                        className="mt-1 rounded-control px-1 py-0.5 text-[length:var(--font-meta-size)] text-ink-muted hover:bg-[var(--overlay-hover)]">
                        {comparingAsset ? '收起解析图像' : '核对解析图像'}
                      </button>}
                    <div className="reading-toolbar reading-block-actions">
                      {scope.writable ? <button type="button" disabled={block.isBlank} onClick={()=>addNote(`## ${block.label}\n\n${block.text}\n\n${block.locator}`)}>摘录到笔记</button> : null}
                      <button type="button" disabled={block.isBlank} onClick={()=>translate([{label:block.label,text:block.text}],'内容块翻译')}>翻译</button>
                      <button type="button" disabled={block.isBlank} onClick={()=>void copy.copy(block.text)}><CopyFeedbackIcon copied={copy.copied}/>复制{block.kind==='formula'?' LaTeX':''}</button>
                    </div>
                    {activeDocument?.mediaType === 'application/pdf' ? (
                      <button type="button" disabled={content.blocks[index].locations.length === 0}
                        aria-label={`查看${block.label}原文位置`} aria-pressed={selectedPdfBlock === block.id}
                        data-testid="reader-block-source" className="mt-1 flex items-center gap-1 rounded-control px-1 py-0.5 text-ink-muted text-[length:var(--font-meta-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
                        onClick={() => requestReadingChange(literature.projectId ?? '', () => {
                          setReadingMode('compare');
                          setPdfSelection({parseId: reader.parsed!.run.id, blockId: block.id, locationIndex: 0});
                        })}>
                        <DesktopIcon glyph={Scanner}/>{selectedPdfBlock === block.id ? '所选位置' : '原文位置'}
                      </button>
                    ) : null}
                  </section>
                );})}
              </article>
            )}
          </div>);
}
