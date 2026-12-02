import {usePreventCanvasEviction} from '../app/canvas-retention-scope';
import {useVisiblePolling} from '../shared/view-activity';
import {useCallback, useEffect, useMemo, useReducer, useRef, useState} from 'react';

import {useLazyPreload} from '../shell/LazyBoundary';

import type {ResearchParseTier} from '../../shared/types';
import {useWorkspaceScope} from '../app/workspace-scope';
import {useAsyncResource} from '../app/use-async-resource';
import {useCopyFeedback} from '../shared/hooks/use-copy-feedback';

import {countParsedBlocks, parseDocumentBlocks} from './parse-blocks';

import {getModelsStatus} from '../shared/research-models-store';

import {useReaderDocument} from './use-reader-document';
import {useReadingScrollAnchor} from './use-reading-scroll-anchor';
import type {ReadingTranslationGuard} from './ReadingTranslationPanel';
import {requestReadingChange} from './reading-interactions';

import type {ReaderInspectorTab} from './ReaderInspector';

import type {PaperReaderProps} from './paper-reader-types';
import {usePaperAcquisition} from './use-paper-acquisition';
export function usePaperReaderController({
  literature,
  onClearFocus,
  focusParseId = null,
  focusLocator = null,
  focusText = null,
  focusRequestId = 0
}: PaperReaderProps) {
  const selected = literature.selected;
  const documents = literature.documents;
  const scope = useWorkspaceScope();
  const preloadInspector = useLazyPreload();
  const copy = useCopyFeedback();
  const readerRoot = useRef<HTMLDivElement>(null);
  const preserveSourceAnchor = useReadingScrollAnchor(readerRoot);
  const reader = useReaderDocument(literature, focusParseId);
  const activeDocument = reader.document;
  const acquisition = usePaperAcquisition(selected?.id ?? null, activeDocument, literature.reloadDocuments);
  const activeDocumentId = activeDocument?.id ?? null;
  const content = reader.parsed?.content ?? null;
  const contentError = reader.error;
  const loadingContent = reader.loading;
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [keyDraft, setKeyDraft] = useState<string | null>(null);
  const [downloadPending, setDownloadPending] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  /** Reader text size (the 字号 toggle). State, not persisted: see the header. */
  const [largeText, setLargeText] = useState(false);
  const [readingMode, setReadingMode] = useState<'parsed' | 'original' | 'compare'>('parsed');
  const comparePdf = readingMode === 'compare';
  const [{open: notesOpen, visited: notesVisited, tab: inspectorTab}, updateInspector] = useReducer(
    (state: {open: boolean; visited: boolean; tab: ReaderInspectorTab}, patch: Partial<typeof state>) => ({...state, ...patch}),
    {open: false, visited: false, tab: 'notes'}
  );
  const setNotesOpen = (open: boolean): void => updateInspector({open});
  const setNotesVisited = (visited: boolean): void => updateInspector({visited});
  const setInspectorTab = (tab: ReaderInspectorTab): void => updateInspector({tab});
  const revealNotes = (): void => updateInspector({tab: 'notes', open: true, visited: true});
  useEffect(() => {
    if (focusRequestId > 0 || focusParseId !== null || focusLocator !== null) {
      setNotesOpen(false);
      setReadingMode(current => current === 'original' ? 'parsed' : current);
    }
  }, [focusRequestId, focusParseId, focusLocator, focusText, selected?.id]);
  const [noteSeed,setNoteSeed]=useState<{id:string;text:string}|null>(null);
  const [translation,setTranslation]=useState<{id:string;segments:{label:string;text:string}[];label:string}|null>(null);
  const translationGuardRef=useRef<ReadingTranslationGuard|null>(null);
  const [blockFilter,setBlockFilter]=useState('all'),[selectedText,setSelectedText]=useState('');
  const addNote=(text:string):void=>{if(!scope.writable)return;setNoteSeed({id:crypto.randomUUID(),text});revealNotes();};
  const changeTranslation=(proceed:()=>void):void=>{
    if(translationGuardRef.current)translationGuardRef.current.request(proceed);
    else proceed();
  };
  const translate=(segments:{label:string;text:string}[],label:string):void=>
    changeTranslation(()=>preserveSourceAnchor(()=>setTranslation({id:crypto.randomUUID(),segments,label})));
  const [pdfSelection, setPdfSelection] = useState<{parseId: string; blockId: string; locationIndex: number} | null>(null);
  useEffect(() => {
    if (focusRequestId === 0) return;
    setPdfSelection(null);
    setBlockFilter('all');
  }, [focusRequestId]);
  const [openAsset, setOpenAsset] = useState<string | null>(null);
  const [networkTab, setNetworkTab] = useState<'discovery' | 'relations'>('discovery');
  const [resourceTab, setResourceTab] = useState<'resources' | 'huggingface' | 'openreview'>('resources');
  const [evidenceTab, setEvidenceTab] = useState<'citations' | 'evidence' | 'deep'>('citations');
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [parseOpen, setParseOpen] = useState(false);
  useEffect(()=>{changeTranslation(()=>setTranslation(null));setSelectedText('');setNoteSeed(null);},[selected?.id]);
  const [resourcesLocked, setResourcesLocked] = useState(false);
  const resourcesLockRef = useRef(false);
  const onResourcesLock = useCallback((value: boolean) => {resourcesLockRef.current = value; setResourcesLocked(value);}, []);
  const [huggingFaceLocked, setHuggingFaceLocked] = useState(false);
  const huggingFaceLockRef = useRef(false);
  const onHuggingFaceLock = useCallback((value: boolean) => {huggingFaceLockRef.current = value; setHuggingFaceLocked(value);}, []);
  const [openReviewLocked, setOpenReviewLocked] = useState(false);
  const openReviewLockRef = useRef(false);
  const onOpenReviewLock = useCallback((value: boolean) => {openReviewLockRef.current = value; setOpenReviewLocked(value);}, []);
  /**
   * 解析档位（`document.parse` 的 `tier`）。
   *
   * 默认由主进程读取设置，用户可为本次任务显式指定其他档位。
   */
  const [parseTier, setParseTier] = useState<ResearchParseTier | 'settings'>('settings');
  /** 批量重解析的进行中状态：null = 没在跑；否则是这一批结束后的成/败计数。 */
  const [reparsePending, setReparsePending] = useState<{ ok: number; failed: number } | null>(null);
  const jumpHandledFor = useRef<string | null>(null);
  usePreventCanvasEviction(keyDraft !== null || actionBusy || downloadPending || reparsePending !== null || resourcesLocked || huggingFaceLocked || openReviewLocked);

  /**
   * 还没有解析结果的文档数，决定「重解析待处理文档」是否出现。
   *
   * 只看本文献下的文档：批量入口放在阅读器里，作用域就必须和用户眼前看到的一致，
   * 否则一个「重解析（3）」会去动用户没在看的文献。`imported`/`failed` 才算待处理，
   * `parsing` 的正在跑，不该被再排一次队。
   */
  const pendingReparseCount = documents.filter(
    (document) => document.status === 'imported' || document.status === 'failed'
  ).length;
  const startReparseAll = useCallback(async () => {
    const documentIds = documents
      .filter((document) => document.status === 'imported' || document.status === 'failed')
      .map((document) => document.id);
    if (documentIds.length === 0) return;
    setReparsePending({ ok: 0, failed: 0 });
    const outcome = await literature.startParseMany({ documentIds, tier: parseTier === 'settings' ? null : parseTier });
    setReparsePending(outcome);
    // 结果留在按钮上而不是弹窗：批量是这次点击的直接交代，用户不需要再关一个框。
    if (outcome !== null) window.setTimeout(() => setReparsePending(null), 6_000);
    else setReparsePending(null);
  }, [documents, literature, parseTier]);

  /**
   * Parse-model state (`research.models.status`).
   *
   * Read here rather than in the store because only this panel gates an action on
   * it, and it is two `stat` calls in main (no hashing), so a reader mount is a
   * cheap place to ask.
   */
  const models = useAsyncResource('research-models', () => getModelsStatus(literature.client), {
    label: '读取解析模型状态'
  });
  const modelsDownloading = downloadPending || models.data?.downloading === true;
  const reloadModels = models.reload;

  /**
   * Polls while a download is running.
   *
   * `models.download` resolves only when every model is installed (hundreds of MB),
   * so awaiting it in the click handler would freeze the button with no progress;
   * the backend's `downloading` flag is the progress channel and this is what reads
   * it. The interval exists only while something is downloading.
   */
  useVisiblePolling(reloadModels, 2_500, modelsDownloading);

  const counts = useMemo(() => (content === null ? null : countParsedBlocks(content)), [content]);
  const selectReaderDocument = (documentId: string): void => {
    if (documentId === activeDocumentId) return;
    requestReadingChange(literature.projectId ?? '', () => {
      onClearFocus();
      reader.selectDocument(documentId);
    });
  };

  /**
   * Jump to the locator from a retrieval hit.
   *
   * Runs once per accepted request and document target, preserving ordinary scrolling.
   */
  const matchedBlockId = useMemo(() => {
    if (content === null || focusLocator === null) {
      return null;
    }
    const blocks = parseDocumentBlocks(content);
    // Search only the resolved parse. A retrieval child may carry a substring and a
    // character-span locator; never fall back to an arbitrary block on that page.
    const exact = focusText ? blocks.filter(block => block.text === focusText) : [];
    const matches = focusText
      ? exact.length > 0 ? exact : blocks.filter(block => block.text.includes(focusText))
      : blocks.filter(block => block.locator === focusLocator);
    return matches.length === 1 ? matches[0].id : null;
  }, [content, focusLocator, focusText]);
  const selectedPdfBlock = pdfSelection !== null && pdfSelection.parseId === reader.parsed?.run.id ? pdfSelection.blockId : matchedBlockId;
  const selectedPdfLocation = pdfSelection !== null && pdfSelection.parseId === reader.parsed?.run.id ? pdfSelection.locationIndex : 0;

  useEffect(() => {
    if (matchedBlockId === null || activeDocumentId === null) {
      return;
    }
    const key = `${focusRequestId}:${activeDocumentId}:${reader.parsed?.run.id}:${focusLocator ?? ''}:${matchedBlockId}`;
    if (jumpHandledFor.current === key) {
      return;
    }
    const target = document.querySelector(`[data-block-id="${CSS.escape(matchedBlockId)}"]`);
    if (target === null) return;
    jumpHandledFor.current = key;
    target.scrollIntoView({ block: 'center' });
  }, [activeDocumentId, blockFilter, focusRequestId, focusLocator, matchedBlockId, reader.parsed?.run.id]);

  const inspectorLocked = resourcesLocked || huggingFaceLocked || openReviewLocked;
  return {
    acquisition, actionBusy, actionNote, activeDocument, activeDocumentId, addNote, blockFilter,
    changeTranslation, comparePdf, content, contentError, copy, counts,
    documents, downloadError, downloadPending, evidenceTab, focusLocator, huggingFaceLockRef,
    huggingFaceLocked, inspectorLocked, inspectorTab, keyDraft, largeText, literature,
    loadingContent, matchedBlockId, metadataOpen, models, networkTab, noteSeed,
    notesOpen, notesVisited, onHuggingFaceLock, onOpenReviewLock, onResourcesLock, openAsset,
    openReviewLockRef, openReviewLocked, parseOpen, parseTier, pendingReparseCount, preloadInspector,
    preserveSourceAnchor, reader, readerRoot, readingMode, reloadModels, reparsePending,
    resourceTab, resourcesLockRef, resourcesLocked, revealNotes, scope, selectReaderDocument,
    selected, selectedPdfBlock, selectedPdfLocation, selectedText, setActionBusy, setActionNote,
    setBlockFilter, setDownloadError, setDownloadPending, setEvidenceTab, setInspectorTab, setKeyDraft,
    setLargeText, setMetadataOpen, setNetworkTab, setNoteSeed, setNotesOpen, setNotesVisited,
    setOpenAsset, setParseOpen, setParseTier, setPdfSelection, setReadingMode, setResourceTab,
    setSelectedText, setTranslation, startReparseAll, translate, translation, translationGuardRef,
  };
}

export type PaperReaderController = ReturnType<typeof usePaperReaderController>;
