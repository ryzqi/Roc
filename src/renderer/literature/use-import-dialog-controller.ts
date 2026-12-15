import {useEffect, useMemo, useRef, useState} from 'react';
import {usePreventCanvasEviction} from '../app/canvas-retention-scope';
import {BEFORE_NAVIGATE, type NavigationRequest} from '../app/navigation-guard';
import {runIpcAction} from '../app/loaded-state';
import type {ImportTabRequest} from './hub-route';
import type {ImportDialogProps} from './import-dialog-types';
import type {LiteratureImportOutcome} from './use-literature-store';
import type {ZoteroDraftGuard} from './ZoteroImportPanel';
import {useZoteroImportJob} from './use-zotero-import-job';
import {useZoteroAttachmentJobs} from './use-zotero-attachment-jobs';
import {arxivQueryFromInput, deriveCitationKey, isCitationKeyValid, isDocumentPathSupported, normalizeDoi, parseAuthorsInput, parseYearInput} from './format';

import {useImportDialogDrafts} from './import-dialog-state';
import {contentHandoffDirection, useContentHandoff} from '../shared/use-content-handoff';

export type LocalOperation = 'import' | 'pick' | 'search';
const importTabOrder: readonly ImportTabRequest[] = ['document', 'doi', 'search', 'zotero', 'bibliography', 'manual'];

function outcomeMessage(outcome: LiteratureImportOutcome, tab: ImportTabRequest): { tone: 'ok' | 'bad'; text: string } {
  if (!outcome.ok) {
    return { tone: 'bad', text: outcome.message };
  }
  if (outcome.duplicateCount > 0 && outcome.createdCount === 0) {
    return { tone: 'ok', text: `已存在，未新增（重复 ${outcome.duplicateCount} 条）` };
  }
  return {
    tone: 'ok',
    text: `${tab === 'document' ? `已添加 ${outcome.createdCount} 份文档` : `已收录 ${outcome.createdCount} 条论文信息`}${outcome.duplicateCount > 0 ? `，跳过重复 ${outcome.duplicateCount} 条` : ''}。处理状态见文献库。`
  };
}

export function useImportDialogController(props: ImportDialogProps) {
  const { open, onClose, writable = true } = props;
  const writableRef = useRef(writable);
  writableRef.current = writable;
  const zoteroJob = useZoteroImportJob(props.client, props.projectId, props.onZoteroImported);
  const attachmentJobs = useZoteroAttachmentJobs(props.client, props.projectId, props.onZoteroImported);
  const [tab, setTab] = useState<ImportTabRequest>(props.initialTab ?? 'document');
  const contentRef = useRef<HTMLDivElement>(null);
  const handoff = useContentHandoff({active: open, scopeKey: props.projectId ?? 'global', regionRef: contentRef});
  const [operation, setOperation] = useState<LocalOperation | null>(null);
  const pending = operation !== null;
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string; receiptId?: string; registered?: boolean } | null>(null);
  const [savedDrafts, setSavedDrafts] = useState<Partial<Record<ImportTabRequest, string>>>({});
  const [discardOpen, setDiscardOpen] = useState(false);
  const [zoteroDirty, setZoteroDirty] = useState(false);
  const zoteroDraft = useRef(false);
  const pendingNavigation = useRef<(() => void) | null>(null);
  const busy = useRef<{ revision: number } | null>(null);
  const mounted = useRef(true);
  const zoteroDraftGuard = useMemo<ZoteroDraftGuard>(() => ({
    changed: value => {
      zoteroDraft.current = value;
      if (mounted.current) setZoteroDirty(value);
    },
    request: proceed => {
      if (!zoteroDraft.current) {proceed(); return;}
      pendingNavigation.current = proceed;
      setDiscardOpen(true);
    }
  }), []);
  const selectTab = (next: ImportTabRequest, focus = false): void => {
    if (busy.current !== null) return;
    if (next === tab) { handoff.cancel(); return; }
    const proceed = (): void => {
      handoff.run(() => {
        setTab(next);
        setMessage(null);
      }, {direction: contentHandoffDirection(importTabOrder.indexOf(tab), importTabOrder.indexOf(next)),
        canCommit: () => busy.current === null});
      if (focus) contentRef.current?.closest('[role="dialog"]')
        ?.querySelector<HTMLButtonElement>(`[data-testid="literature-import-tab-${next}"]`)?.focus();
    };
    if (tab === 'zotero') zoteroDraftGuard.request(proceed);
    else proceed();
  };

  // Document tab
  const {
    documentPaths, setDocumentPaths, documentTarget, setDocumentTarget, documentMetadataMode, setDocumentMetadataMode, documentTitle, setDocumentTitle, documentKeyOverride, setDocumentKeyOverride,
    activeBatchId, setActiveBatchId, doiInput, setDoiInput, bibliographyFormat, setBibliographyFormat, bibliographyPath, setBibliographyPath, manualTitle, setManualTitle,
    manualAuthors, setManualAuthors, manualYear, setManualYear, manualDoi, setManualDoi, manualUrl, setManualUrl, manualAbstract, setManualAbstract,
    manualKey, setManualKey, searchQuery, setSearchQuery, searchHits, setSearchHits, searchResult, setSearchResult, searchError, setSearchError,
    resetDrafts
  } = useImportDialogDrafts();
  const documentPath = documentPaths[0] ?? null;
  const multipleDocuments = documentPaths.length > 1;
  const batchIntent = useRef<{key: string; id: string} | null>(null);

  // DOI tab

  // Bibliography tab

  // Manual tab

  // Search tab

  const titleRef = useRef<HTMLInputElement>(null);
  const initialTab = props.initialTab ?? 'document';
  const selectedItemId = props.selectedItem?.id ?? null;
  const sessionKey = JSON.stringify([open, initialTab, selectedItemId, props.projectId]);
  const session = useRef({ key: sessionKey, revision: 0 });
  if (session.current.key !== sessionKey) {
    session.current = { key: sessionKey, revision: session.current.revision + 1 };
    busy.current = null;
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; busy.current = null; };
  }, []);

  // Reset on a new import or selection, not a refreshed object for the same item.
  useEffect(() => {
    setOperation(null);
    setDiscardOpen(false);
    pendingNavigation.current = null;
    if (!open) {
      return;
    }
    setSavedDrafts({});
    setMessage(null);
    resetDrafts(selectedItemId === null ? 'new-item' : 'library-item');
    setTab(initialTab);
  }, [initialTab, open, selectedItemId, props.projectId, resetDrafts]);

  const manualAuthorsParsed = useMemo(() => parseAuthorsInput(manualAuthors), [manualAuthors]);
  const manualYearParsed = useMemo(() => parseYearInput(manualYear), [manualYear]);
  const manualDerivedKey = useMemo(
    () => deriveCitationKey({ title: manualTitle, authors: manualAuthorsParsed, year: manualYearParsed }),
    [manualTitle, manualAuthorsParsed, manualYearParsed]
  );
  const effectiveManualKey = manualKey.trim().length > 0 ? manualKey.trim() : (manualDerivedKey ?? '');
  const documentDerivedKey = useMemo(
    () => deriveCitationKey({ title: documentTitle, authors: [], year: null }),
    [documentTitle]
  );
  const documentKey = documentKeyOverride ?? documentDerivedKey ?? '';

  const normalizedDoi = useMemo(() => normalizeDoi(doiInput), [doiInput]);
  const arxivId = useMemo(() => arxivQueryFromInput(searchQuery), [searchQuery]);

  // A submitted tab becomes the baseline only after a successful import. Drafts
  // in other tabs still need a deliberate discard when the dialog closes.
  const manualFields = [manualTitle, manualAuthors, manualYear, manualDoi, manualUrl, manualAbstract, manualKey];
  const draftSignatures: Partial<Record<ImportTabRequest, string>> = {
    document: documentPath !== null || documentTitle.length > 0 || documentKeyOverride !== null || documentMetadataMode === 'provided'
      ? JSON.stringify([documentPaths, documentTarget, documentMetadataMode, documentTitle, documentKeyOverride]) : '',
    doi: doiInput,
    bibliography: bibliographyPath === null ? '' : JSON.stringify([bibliographyPath, bibliographyFormat]),
    manual: manualFields.some(value => value.length > 0) ? JSON.stringify(manualFields) : ''
  };
  const dirty = zoteroDirty || Object.entries(draftSignatures)
    .some(([key, value]) => value !== (savedDrafts[key as ImportTabRequest] ?? ''));
  usePreventCanvasEviction(open && (dirty || pending || zoteroDraft.current));

  useEffect(() => {
    if (!open) return;
    const navigate = (event: Event): void => {
      if (!dirty && !zoteroDraft.current && busy.current === null) return;
      if (busy.current !== null) {
        event.preventDefault();
        setMessage({ tone: 'bad', text: '当前操作尚未完成，请稍后切换项目。' });
        return;
      }
      const request = (event as CustomEvent<NavigationRequest>).detail;
      request.confirm(proceed => {
        pendingNavigation.current = () => {onClose(); proceed();};
        setDiscardOpen(true);
      }, () => {pendingNavigation.current = null; setDiscardOpen(false);});
    };
    const unload = (event: BeforeUnloadEvent): void => {
      if (!dirty && !zoteroDraft.current && busy.current === null) return;
      event.preventDefault(); event.returnValue = '';
    };
    window.addEventListener(BEFORE_NAVIGATE, navigate);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener(BEFORE_NAVIGATE, navigate);
      window.removeEventListener('beforeunload', unload);
    };
  }, [dirty, open, onClose, pending]);

  async function perform<T>(kind: LocalOperation, action: () => Promise<T>, apply: (result: T) => void): Promise<void> {
    if (!open || busy.current !== null) return;
    const request = { revision: session.current.revision };
    busy.current = request;
    setOperation(kind);
    setMessage(null);
    const result = await runIpcAction(async () => ({ ok: true as const, data: await action() }));
    if (!mounted.current || busy.current !== request || session.current.revision !== request.revision) return;
    busy.current = null;
    setOperation(null);
    if (!result.ok) {
      if (kind === 'search') setSearchError(result.error);
      else setMessage({ tone: 'bad', text: result.error });
      return;
    }
    apply(result.data);
  }

  const run = async (action: () => Promise<LiteratureImportOutcome>): Promise<void> => {
    if (!writableRef.current) return;
    const submittedTab = tab;
    // Automatic and attached imports do not consume a retained manual override.
    const signature = tab === 'document' && (documentTarget === 'library-item' || documentMetadataMode === 'automatic')
      ? JSON.stringify([documentPaths, documentTarget, documentMetadataMode, '', null])
      : draftSignatures[tab];
    await perform('import', action, outcome => {
      setMessage({...outcomeMessage(outcome, submittedTab), receiptId: crypto.randomUUID()});
      if (outcome.ok && signature !== undefined) setSavedDrafts(current => ({ ...current, [submittedTab]: signature }));
    });
  };

  const pick = async (assign: (path: string) => void): Promise<void> => {
    if (!writableRef.current) return;
    await perform('pick', props.pickFile, path => {
      if (path !== null && writableRef.current) assign(path);
    });
  };

  const submitBatch = (): void => {
    const libraryItemId = documentTarget === 'library-item' ? selectedItemId : null;
    const key = JSON.stringify([props.projectId, libraryItemId, documentPaths]);
    if (batchIntent.current?.key !== key) batchIntent.current = {key, id: crypto.randomUUID()};
    const requestId = batchIntent.current.id;
    void perform('import', async () => {
      const result = await props.client.api.research.startDocumentImportBatch({
        projectId: props.projectId, requestId, libraryItemId, sourcePaths: documentPaths
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    }, result => {
      batchIntent.current = null;
      setDocumentPaths([]);
      setDocumentMetadataMode('automatic');
      setDocumentTitle('');
      setDocumentKeyOverride(null);
      setActiveBatchId(result.id);
      setMessage({tone: 'ok', receiptId: result.id, registered: true, text: `已登记 ${result.entries.length} 份文档，可关闭此窗口。请在文件保存后再移动原件。`});
    });
  };

  const documentReady = multipleDocuments ?
    documentPaths.length <= 500 && (documentTarget === 'new-item' || props.canAttachToSelection && selectedItemId !== null) :
    documentPath !== null &&
    isDocumentPathSupported(documentPath) &&
    (documentTarget === 'library-item'
      ? props.selectedItem !== null && props.canAttachToSelection
      : documentMetadataMode === 'automatic' || documentTitle.trim().length > 0 && isCitationKeyValid(documentKey.trim()));

  const manualReady = manualTitle.trim().length > 0 && isCitationKeyValid(effectiveManualKey);

  return {
    open, onClose, writable, tab, busy, dirty, zoteroDraft, contentRef,
    pendingNavigation, setDiscardOpen, pending, selectTab, zoteroJob, attachmentJobs, zoteroDraftGuard,
    operation, message, discardOpen, zoteroDirty, documentTarget, setDocumentTarget, props,
    documentPaths, documentPath, multipleDocuments, documentMetadataMode, setDocumentMetadataMode, documentTitle, setDocumentTitle,
    documentKey, setDocumentKeyOverride, titleRef, documentReady, run, perform, setDocumentPaths,
    submitBatch, activeBatchId, writableRef, documentKeyOverride, documentDerivedKey, doiInput, setDoiInput, normalizedDoi, bibliographyFormat, setBibliographyFormat,
    bibliographyPath, setBibliographyPath, pick, manualTitle, setManualTitle, manualAuthors, setManualAuthors,
    manualYear, setManualYear, manualDoi, setManualDoi, manualUrl, setManualUrl, manualAbstract,
    setManualAbstract, manualKey, setManualKey, effectiveManualKey, manualDerivedKey, manualAuthorsParsed, manualYearParsed,
    manualReady, searchQuery, setSearchQuery, searchHits, setSearchHits, searchResult, setSearchResult,
    searchError, setSearchError, arxivId,
  };
}

export type ImportDialogController = ReturnType<typeof useImportDialogController>;
