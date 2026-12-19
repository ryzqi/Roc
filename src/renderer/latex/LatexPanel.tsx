import {DesktopIcon} from '../shared/DesktopIcon';
import {usePreventCanvasEviction} from '../app/canvas-retention-scope';
import {ActionButton} from '../shared/form-ui';
import {SelectMenu} from '../shared/SelectMenu';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {Code2} from 'reicon-react/icons/Code2';
import {FileText} from 'reicon-react/icons/FileText';
import {SidebarLeft} from 'reicon-react/icons/SidebarLeft';
import {Save} from 'reicon-react/icons/Save';
import type { FilePreviewResult } from '../../shared/types';
import { useAsyncAction, useAsyncResource } from '../app/use-async-resource';
import { useWorkspaceScope } from '../app/workspace-scope';
import { BEFORE_NAVIGATE, cancelNavigation, type NavigationRequest } from '../app/navigation-guard';
import { ModalShell } from '../shell/ModalShell';
import { EmptyState } from '../shell/EmptyState';
import { ErrorBar } from '../shell/ErrorBar';
import { formatBeijingDateTime, formatBytes } from '../shared/format';
import {useViewActive, useViewSelected} from '../shared/view-activity';
import {ReadingViewBoundary} from '../literature/ReadingViewBoundary';
import { fileName } from '../workspace/paths';
import {previewFile, writeTextFile} from '../workspace/workspace-store';
import {workspaceDirectoryIndex} from '../workspace/directory-index';
import { SourceEditor } from './SourceEditor';
import type { SourceReplacement, SourceSelection } from './SourceEditor';
import {
  InlineCommandBar,
  type InlineCommandAction,
  type InlineSelectionContext
} from '../canvas/InlineCommandBar';
import {useInlinePolish} from './use-inline-polish';
import { WorkspaceCompilePanel } from './WorkspaceCompilePanel';
import { InlineHint, primaryButtonClass } from './panel-shell';
import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';
import './authoring.css';

const ScientificMarkdown = retryableLazy(() => import('../literature/ScientificMarkdown'));
const ReadingFormula = retryableLazy(() => import('../literature/ReadingFormula'));
const FilePreview = retryableLazy(async () => ({ default: (await import('../canvas/files/FilePreview')).FilePreview }));
const FileSidebarPanel = retryableLazy(async () => ({ default: (await import('../canvas/files/FileSidebarPanel')).FileSidebarPanel }));

/**
 * 文稿 (P7/T7.5) — the workspace LaTeX/BibTeX editor behind the route's `latex` view.
 *
 * This replaces the legacy `LatexEditorView`, which "compiled" with a `setTimeout` over a local
 * file list. What it does now is the honest version of that surface:
 *
 *  - **Files come from the workspace** (`files.listTree` + `files.preview`), scoped to the
 *    extensions an author edits; nothing is synthesised.
 *  - **Saving uses `files.writeText`** and keeps a recovery point for the original bytes.
 *  - **A truncated preview can never be saved.** `filePreviewResult.truncated` means the content
 *    is a prefix; saving it would overwrite the file with a fragment. The editor is read-only in
 *    that case with the reason.
 *  - **Compilation snapshots the saved workspace**, through the existing bounded compiler.
 *    PDF previews reuse the files.preview protocol and retain the editor beside the result.
 */

const EDITABLE_EXTENSIONS = ['.tex', '.bib', '.cls', '.sty', '.bbl', '.txt', '.md', '.json', '.yaml', '.yml', '.csv'];
type OpenedManuscript = {path: string; sizeBytes: number | null; updatedAt: null};

export function LatexPanel(): React.JSX.Element {
  /**
   * Whether this panel may write.
   *
   * One rule now that the stage workspace is gone: the project's own archived flag. The
   * `writeAllowed` override this used to take existed for the *stage-group* half of the rule —
   * the stage workspace passed `scope.writable && stageGroupWriteAllowed(...)` because the
   * backend refuses artifact writes for a non-current stage but happily starts an experiment
   * run, so a panel gating on the archived flag alone would have offered live buttons behind a
   * 「只读：非当前阶段组」 badge. With the stage surface removed the override has no source, so the
   * prop went with it and the route-rendered predicate is the only one.
   */
  const scope = useWorkspaceScope();
  const active = useViewActive();
  const selected = useViewSelected();
  const readingPreviewRef = useRef<HTMLElement>(null);
  const canWrite = scope.writable;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [openedFiles, setOpenedFiles] = useState<{workspacePath: string | null; entries: OpenedManuscript[]}>({workspacePath: scope.workspacePath, entries: []});
  const initializedWorkspace = useRef<string | null>(null);
  const lastOpenRequest = useRef<string | null>(null);
  const [browser, setBrowser] = useState<'browse' | 'create' | null>(null);
  const [creatingFile, setCreatingFile] = useState(false);
  const creatingFileRef = useRef(false);
  const createInput = useRef<HTMLInputElement>(null);
  const [browserNote, setBrowserNote] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<string | null>(null);
  const [pendingLeave, setPendingLeave] = useState<{ proceed: () => void; kind?: 'unload' } | null>(null);
  const continueEditing = useRef<HTMLButtonElement>(null);
  const stay = (): void => {cancelNavigation(); setPendingLeave(null);};
  const savingRef = useRef(false);
  const compilingRef = useRef(false);
  const [compiling, setCompiling] = useState(false);
  const [pdfPreview, setPdfPreview] = useState<string | null>(null);
  const [focusLine, setFocusLine] = useState<{ line: number; nonce: number } | null>(null);
  const dirtyRef = useRef(false);
  const [fileQuery, setFileQuery] = useState('');
  const [filesOpen, setFilesOpen] = useState(true);
  const filePicker = useRef<HTMLButtonElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [selectedFormula, setSelectedFormula] = useState('');
  const [sourceSelection, setSourceSelection] = useState<SourceSelection | null>(null);
  const [replacement, setReplacement] = useState<SourceReplacement | null>(null);
  const replacementNonce = useRef(0);
  const liveDraft = useDeferredValue(draft ?? '');
  const [note, setNote] = useState<string | null>(null);

  const directoryIndex = useMemo(() => workspaceDirectoryIndex(scope.client, scope.workspacePath), [scope.client, scope.workspacePath]);
  const fileRead = useAsyncResource<{
    entries: { path: string; sizeBytes: number; updatedAt: string }[];
    partial: boolean;
  }>(
    !active || scope.workspacePath === null ? null : `latex-files:${scope.workspacePath}`,
    async () => {
      if (directoryIndex === null) throw new Error('工作目录尚未绑定。');
      const root = await directoryIndex.read('');
      if (!root.ok) {
        return root;
      }
      const collected: { path: string; sizeBytes: number; updatedAt: string }[] = [];
      let partial = root.data.truncated;
      for (const entry of root.data.entries) {
        if (entry.type === 'file' && isEditable(entry.name)) {
          collected.push({ path: entry.relativePath, sizeBytes: entry.size, updatedAt: entry.updatedAt });
        }
      }
      // One extra level covers the usual `chapters/` / `sections/` / `refs/` layout without
      // duplicating the sidebar's lazy tree.
      for (const entry of root.data.entries) {
        if (entry.type !== 'directory') {
          continue;
        }
        const nested = await directoryIndex.read(entry.relativePath);
        if (!nested.ok) {
          partial = true;
          continue;
        }
        partial ||= nested.data.truncated;
        for (const child of nested.data.entries) {
          if (child.type === 'directory') partial = true;
          if (child.type === 'file' && isEditable(child.name)) {
            collected.push({ path: child.relativePath, sizeBytes: child.size, updatedAt: child.updatedAt });
          }
        }
      }
      return { ok: true, data: {entries: collected, partial} };
    },
    { label: '扫描文稿文件' }
  );

  const refreshFiles = useCallback(() => directoryIndex?.invalidate(), [directoryIndex]);
  const files = {...fileRead, reload: refreshFiles};

  const preview = useAsyncResource<FilePreviewResult>(
    selectedPath === null || scope.workspacePath === null ? null : JSON.stringify(['latex-preview', scope.workspacePath, selectedPath]),
    () => previewFile(scope.client, selectedPath ?? ''),
    { label: '读取文稿文件' }
  );

  const save = useAsyncAction(
    (input: { path: string; content: string }) =>
      writeTextFile(scope.client, { relativePath: input.path, content: input.content, source: 'renderer/latex' }),
    { label: '保存文稿文件' }
  );
  const [recovery, setRecovery] = useState<string | null>(null);

  const previewData = preview.data;
  const isText = previewData !== null && previewData.kind === 'text';
  const isTruncated = isText && previewData.truncated;
  const canEdit = canWrite && preview.status === 'ready' && isText && !isTruncated;
  const scannedEntries = files.data?.entries ?? [];
  // Keep opened manuscripts for this workspace, including the main .tex while a
  // bibliography is selected. The scan is a shortcut, not the working-file set.
  const openedEntries = openedFiles.workspacePath === scope.workspacePath ? openedFiles.entries : [];
  const entries = [...scannedEntries, ...openedEntries.filter(opened => !scannedEntries.some(file => file.path === opened.path))];
  const visibleEntries = entries.filter(file => file.path.toLocaleLowerCase().includes(fileQuery.toLocaleLowerCase()));
  const markdownPreview = selectedPath?.toLowerCase().endsWith('.md') ?? false;
  const mathPreview = selectedPath?.toLowerCase().endsWith('.tex') ?? false;
  const polish = useInlinePolish({scope,canEdit:canEdit && !save.pending && !compiling,filePath:selectedPath,
    draft:draft ?? previewData?.content ?? '',baseline,selection:sourceSelection,note:setNote});
  const invalidatePolish = polish.invalidate;
  const rememberFile = useCallback((path: string, sizeBytes?: number) => {
    if (!isEditable(path)) return;
    setOpenedFiles(current => {
      const known = current.workspacePath === scope.workspacePath ? current.entries : [];
      const existing = known.find(file => file.path === path);
      if (existing !== undefined && (sizeBytes === undefined || existing.sizeBytes === sizeBytes)) return current;
      const entry: OpenedManuscript = {path, sizeBytes: sizeBytes ?? null, updatedAt: null};
      return {workspacePath: scope.workspacePath, entries: existing === undefined ? [...known, entry] : known.map(file => file.path === path ? entry : file)};
    });
  }, [scope.workspacePath]);

  /** Latch the loaded text into `draft` once per path, so typing does not fight the reload. */
  const loadedPathRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedPath === null || previewData === null || !isText) {
      return;
    }
    if (loadedPathRef.current === selectedPath) {
      return;
    }
    loadedPathRef.current = selectedPath;
    rememberFile(selectedPath, previewData.sizeBytes);
    setDraft(previewData.content);
    setBaseline(previewData.content);
    // 不清 note/recovery：保存后会立刻 `preview.reload()`，而重读会让本效应再跑一次 —— 那会把
    // 「已保存 N 字节」与 recovery point 在不到一次 IPC 往返内抹掉（评审 P2）。清空只发生在换文件时。
  }, [isText, previewData, selectedPath, rememberFile]);

  const selectFile = useCallback((path: string | null) => {
    if (path !== null) rememberFile(path);
    loadedPathRef.current = null;
    setDraft(null);
    setBaseline(null);
    save.reset();
    setNote(null);
    setRecovery(null);
    setSelectedPath(path);
    setSelectedFormula('');
    setFocusLine(null);
    setSourceSelection(null);
    invalidatePolish();
    setReplacement(null);
  }, [save.reset,invalidatePolish,rememberFile]);

  const inlineSelection = sourceSelection === null || selectedPath === null ? null : {
    filePath: selectedPath,
    selectionText: sourceSelection.text,
    lineRange: sourceSelection.lineRange,
    source: 'workspace-file' as const
  } satisfies InlineSelectionContext;

  const applyInlineReplacement = useCallback((selection: InlineSelectionContext, nextText: string): boolean => {
    if (!canEdit || selectedPath === null || sourceSelection === null || selection.filePath !== selectedPath) return false;
    const current = (draft ?? previewData?.content ?? '').slice(sourceSelection.from, sourceSelection.to);
    if (current !== selection.selectionText) {
      setNote('选区已变化，请重新选择后再应用。');
      return false;
    }
    replacementNonce.current += 1;
    setReplacement({ from: sourceSelection.from, to: sourceSelection.to, text: nextText,
      expectedDocument:draft ?? previewData?.content ?? '',nonce: replacementNonce.current });
    setSourceSelection(null);
    return true;
  }, [canEdit, draft, previewData?.content, selectedPath, sourceSelection]);

  const handleInlineAction = (action: InlineCommandAction, selection: InlineSelectionContext): void => {
    if (action === 'polish') {void polish.start();return;}
    window.dispatchEvent(new CustomEvent('roc:inline-selection-command', { detail: { action, context: selection } }));
    setNote('已将选区放入助手草稿，发送后开始处理。');
  };

  const dirty = draft !== null && baseline !== null && draft !== baseline;
  dirtyRef.current = dirty;
  usePreventCanvasEviction(dirty || savingRef.current || compilingRef.current || pendingLeave !== null || browser !== null);

  const requestLeave = useCallback((proceed: () => void): void => {
    if (savingRef.current || creatingFileRef.current) return;
    if (compilingRef.current) { setNote('编译进行中，请等待完成或先取消编译。'); return; }
    if (dirtyRef.current) setPendingLeave((current) => current ?? { proceed });
    else proceed();
  }, []);
  const onSelect = (path: string | null): void => {
    if (path !== selectedPath) requestLeave(() => selectFile(path));
  };

  // A successful sidebar deletion is authoritative, unlike an incomplete scan.
  // Retained editors still consume deletions while hidden, but do not scan there.
  useEffect(() => directoryIndex?.subscribe((_directories, deletedPath) => {
    if (deletedPath !== null) {
      const removed = (path: string): boolean => path === deletedPath || path.startsWith(`${deletedPath}/`);
      setOpenedFiles(current => {
        if (current.workspacePath !== scope.workspacePath) return current;
        const remaining = current.entries.filter(file => !removed(file.path));
        return remaining.length === current.entries.length ? current : {...current, entries: remaining};
      });
      if (selectedPath !== null && removed(selectedPath)) {
        setPdfPreview(null);
        setPreviewOpen(false);
        if (dirtyRef.current) {
          setNote('文件已删除，未保存的修改仍保留。保存可重新创建文件。');
          requestLeave(() => selectFile(null));
        } else selectFile(null);
      }
    }
    if (active) fileRead.reload();
  }), [active, directoryIndex, fileRead.reload, scope.workspacePath, selectedPath, requestLeave, selectFile]);

  useEffect(() => {
    if (!selected || scope.workspacePath === null || save.pending || compiling || creatingFile) return;
    const request = JSON.stringify([scope.workspacePath, scope.openFile]);
    if (lastOpenRequest.current === request) return;
    lastOpenRequest.current = request;
    const path = scope.openFile;
    if (path == null || !isEditable(path)) return;
    initializedWorkspace.current = scope.workspacePath;
    if (path !== selectedPath) requestLeave(() => selectFile(path));
  }, [selected, scope.openFile, scope.workspacePath, selectedPath, requestLeave, selectFile, save.pending, compiling, creatingFile]);

  useEffect(() => {
    if (!selected || scope.workspacePath === null || selectedPath !== null ||
        initializedWorkspace.current === scope.workspacePath || (scope.openFile != null && isEditable(scope.openFile))) return;
    const initial = scannedEntries.find(file => file.path === 'main.tex')?.path ?? scannedEntries[0]?.path;
    if (initial !== undefined) {
      initializedWorkspace.current = scope.workspacePath;
      selectFile(initial);
    }
  }, [selected, scannedEntries, scope.openFile, scope.workspacePath, selectFile, selectedPath]);

  const openBrowser = (mode: 'browse' | 'create'): void => {
    if (mode === 'create' && !canWrite) return;
    requestLeave(() => { setBrowserNote(null); setBrowser(mode); });
  };

  const saveDraft = async (): Promise<boolean> => {
    if (!canEdit || selectedPath === null || draft === null || savingRef.current) return false;
    savingRef.current = true;
    const content = draft;
    try {
      const saved = await save.run({ path: selectedPath, content });
      if (!saved.ok) return false;
      setBaseline(content);
      rememberFile(selectedPath, saved.data.bytesWritten);
      dirtyRef.current = false;
      setNote(`已保存 ${saved.data.bytesWritten} 字节。`);
      setRecovery('写入前已保留备份。');
      directoryIndex?.invalidate(selectedPath);
      return true;
    } finally {
      savingRef.current = false;
    }
  };

  useEffect(() => {
    const guard = (event: Event): void => {
      const request = event as CustomEvent<NavigationRequest>;
      const next = request.detail.next;
      const changesFile = next.openFile != null && isEditable(next.openFile) &&
        next.openFile !== scope.openFile && next.openFile !== selectedPath;
      if (next.projectId === scope.projectId && next.view === 'writing' && !changesFile) return;
      if (!dirtyRef.current && !savingRef.current && !compilingRef.current && !creatingFileRef.current) return;
      if (savingRef.current || compilingRef.current || creatingFileRef.current) {
        event.preventDefault();
        if (compilingRef.current) setNote('编译进行中，请等待完成或先取消编译。');
        return;
      }
      request.detail.confirm(proceed => requestLeave(proceed), () => setPendingLeave(null));
    };
    const beforeUnload = (event: BeforeUnloadEvent): void => {
      if (!dirtyRef.current && !savingRef.current && !compilingRef.current && !creatingFileRef.current) return;
      event.preventDefault();
      event.returnValue = '';
      if (event.isTrusted && !savingRef.current && !compilingRef.current && !creatingFileRef.current) {
        setPendingLeave(current => current ?? {kind: 'unload', proceed: () => setNote('修改已处理，请重试原操作。')});
      }
    };
    window.addEventListener(BEFORE_NAVIGATE, guard);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener(BEFORE_NAVIGATE, guard);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [scope.projectId, scope.openFile, selectedPath, requestLeave]);

  useEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent): void => {
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's' && !event.isComposing) {
        event.preventDefault();
        if (dirtyRef.current) void saveDraft();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  if (scope.workspacePath === null) {
    return (
      <div className="flex h-full flex-col justify-center" data-testid="production-latex">
        <EmptyState
          icon={Code2}
          title="未绑定工作目录"
          action={{ label: '重试绑定', onClick: scope.rebindWorkspace }}
          testId="production-latex-no-workspace"
        />
      </div>
    );
  }


  const fileState = files.status === 'error' ? (
    <ErrorBar error={{level: 'page', message: files.error ?? '扫描文件失败'}} />
  ) : files.status === 'loading' && files.data === null ? (
    <EmptyState compact tone="loading" title="正在读取文稿列表…" />
  ) : files.data?.partial ? (
    <div className="authoring-scan-note"><p role="status">部分文稿未列出</p><p>列表仅扫描根目录及下一层。更深层文件可通过「浏览文件」打开。</p></div>
  ) : null;

  return (
    <>
    <ModalShell open={browser !== null && selected} title={browser === 'create' ? '新建文稿' : '浏览工作目录'}
      testId="writing-file-browser" onClose={() => setBrowser(null)} beforeClose={() => !creatingFileRef.current}
      closeDisabled={creatingFile} closeOnBackdrop={false} bodyPadding="none"
      initialFocusRef={browser === 'create' ? createInput : undefined}
      returnFocusSelector="[data-testid=writing-browse-files]" widthClassName="h-[min(72vh,600px)] w-[560px]">
      <div className="authoring-browser">
        <p className="authoring-browser-note">打开 .tex、.bib、Markdown 等文本文件继续编辑。{canWrite ? '新文稿可命名为 main.tex 或 notes.md。' : '项目已归档，仅可阅读。'}</p>
        {browserNote === null ? null : <p className="authoring-browser-note" role="status">{browserNote}</p>}
        <div className="min-h-0 flex-1">
          <LazyBoundary fallback={<p role="status">正在读取工作目录…</p>}>
            <FileSidebarPanel client={scope.client} workspacePathKey={scope.workspacePath} projectId={scope.projectId}
              writable={canWrite} openFile={selectedPath}
              picker={{initialCreateName: browser === 'create' ? 'main.tex' : undefined, createInputRef: createInput,
                onBusyChange: busy => { creatingFileRef.current = busy; setCreatingFile(busy); }}}
              onOpenFile={path => {
                if (!isEditable(path)) { setBrowserNote('请选择可编辑的文本文件。其他文件可在项目文件中预览。'); return; }
                setBrowser(null);
                initializedWorkspace.current = scope.workspacePath;
                onSelect(path);
              }} />
          </LazyBoundary>
        </div>
      </div>
    </ModalShell>
    <ModalShell
      open={pendingLeave !== null}
      title="保存文稿修改？"
      testId="latex-unsaved"
      closeOnBackdrop={false}
      beforeClose={() => !savingRef.current}
      initialFocusRef={continueEditing}
      onClose={stay}
      widthClassName="w-[520px]"
      footer={<>
        <button ref={continueEditing} type="button" disabled={save.pending} onClick={stay} className="rounded-control border-[0.5px] border-line-default px-3 py-1">继续编辑</button>
        <button type="button" disabled={save.pending} onClick={() => {
          const action = pendingLeave;
          setPendingLeave(null);
          dirtyRef.current = false;
          setDraft(baseline);
          action?.proceed();
        }} className="rounded-control border-[0.5px] border-line-default px-3 py-1">放弃修改</button>
        {canEdit ? <button type="button" disabled={save.pending || !canEdit} onClick={() => {
          const action = pendingLeave;
          void saveDraft().then((saved) => {
            if (!saved) return;
            setPendingLeave(null);
            action?.proceed();
          });
        }} className={primaryButtonClass}>{save.pending ? '正在保存…' : pendingLeave?.kind === 'unload' ? '保存' : '保存并继续'}</button> : null}
      </>}
    >
      <p className="text-ink-primary">{selectedPath} 有未保存的修改。放弃后无法恢复这些修改。{pendingLeave?.kind === 'unload' ? '处理后请重试关闭或刷新窗口。' : ''}</p>
      {save.error === null ? null : <p role="alert" className="text-[var(--st-bad)]">{save.error}</p>}
    </ModalShell>
    <div className="authoring-panel" data-testid="production-latex" data-files-open={filesOpen}>
      <header className="authoring-toolbar">
        <button type="button" className="authoring-toggle-files" aria-label={filesOpen?'收起文稿列表':'展开文稿列表'} aria-pressed={filesOpen} onClick={()=>setFilesOpen(value=>!value)}><DesktopIcon glyph={SidebarLeft}/></button>
        <h1>文稿</h1><span className="text-ink-muted">{files.status === 'ready' ? `已列出 ${entries.length} 个文件` : null}</span>
        <button type="button" className="authoring-refresh" onClick={files.reload} disabled={files.status==='loading'}>重新扫描</button>
        <button type="button" data-testid="writing-browse-files" disabled={save.pending || compiling} onClick={() => openBrowser('browse')}>浏览文件</button>
        {canWrite && entries.length > 0 ? <button type="button" data-testid="writing-new-file" disabled={save.pending || compiling} onClick={() => openBrowser('create')}>新建文稿</button> : null}
      </header>
      <WorkspaceCompilePanel client={scope.client} projectId={scope.projectId} writable={canWrite}
        files={entries} beforeCompile={() => dirtyRef.current ? saveDraft() : Promise.resolve(true)}
        onBusyChange={busy => { compilingRef.current = busy; setCompiling(busy); if (busy) setPdfPreview(null); }} onPreview={path => { setPdfPreview(path); setPreviewOpen(false); }}
        onDiagnostic={(path, line) => requestLeave(() => {
          if (path !== selectedPath) selectFile(path);
          setFocusLine({ line: line ?? 1, nonce: Date.now() });
        })}>
      <div className="authoring-layout">

      <div className="authoring-file-picker">
        <SelectMenu
          label="选择文稿文件"
          placeholder="选择文稿文件"
          value={selectedPath ?? ''}
          options={[
            ...entries.map(file => ({value: file.path, label: file.path})),
            ...(selectedPath === null ? [] : [{value: '', label: '关闭文稿'}])
          ]}
          disabled={compiling || save.pending || entries.length === 0}
          triggerRef={filePicker}
          onChange={path => {
            filePicker.current?.focus({preventScroll: true});
            onSelect(path || null);
          }}
          className="min-w-0"
        />
      </div>
      <nav
        aria-label="文稿文件"
        className="authoring-files"
        data-testid="production-latex-files"
      >
        <input aria-label="筛选文稿" placeholder="筛选文件名" value={fileQuery} onChange={event=>setFileQuery(event.target.value)} className="authoring-file-search"/>
        {fileState}
        {entries.length > 0 && visibleEntries.length === 0 ? <p className="p-3 text-ink-muted">没有匹配的文稿</p> : null}
        {entries.length === 0 ? null : (
          <ul className="flex flex-col gap-1">
            {visibleEntries.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  data-testid={`production-latex-file-${file.path}`}
                  data-selected={file.path === selectedPath ? 'true' : 'false'}
                  aria-current={file.path === selectedPath ? 'true' : undefined}
                  onClick={() => onSelect(file.path)}
                  disabled={compiling || save.pending}
                  className={[
                    'flex w-full min-w-0 flex-col items-start rounded-control px-2 py-1 text-left',
                    'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring',
                    file.path === selectedPath
                      ? 'bg-[var(--overlay-active)] text-ink-primary'
                      : 'text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary'
                  ].join(' ')}
                >
                  <span className="w-full truncate font-mono text-[length:var(--font-meta-size)]" title={[file.path, file.sizeBytes === null ? null : formatBytes(file.sizeBytes), file.updatedAt === null ? null : formatBeijingDateTime(file.updatedAt)].filter(Boolean).join('\n')}>
                    {fileName(file.path)}
                  </span>
                  {file.path.includes('/')?<span className="authoring-file-parent">{file.path.slice(0,file.path.lastIndexOf('/'))}</span>:null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="authoring-file-state">{fileState}</div>
        {selectedPath === null ? (
          <EmptyState
            icon={FileText}
            title={entries.length > 0 ? '选择一个文稿文件' : files.data?.partial ? '打开文稿开始编辑' : '还没有打开的文稿'}
            description={entries.length > 0 ? '从列表选择，或浏览工作目录中的其他文件。' : canWrite ? '新建一份文稿，或浏览工作目录打开已有文件。' : '项目已归档，可浏览工作目录并阅读已有文稿。'}
            action={entries.length === 0 && canWrite ? {label: '新建文稿', onClick: () => openBrowser('create')} : {label: '浏览文件', onClick: () => openBrowser('browse')}}
            testId={entries.length > 0 ? 'production-latex-no-file' : 'production-latex-empty'}
          />
        ) : (
          <section className="flex min-h-0 flex-1 flex-col" data-testid="production-latex-editor">
            <header className="authoring-editor-toolbar">
              <h2 className="min-w-0 flex-1 truncate text-[length:var(--font-h2-size)] font-semibold" title={selectedPath}>{fileName(selectedPath)}</h2>
              {isText ? <span role="status" data-testid="latex-dirty-indicator" className="text-ink-muted text-[length:var(--font-meta-size)]">{dirty ? '未保存' : canWrite && !isTruncated ? '已保存' : '只读'}</span> : null}
              {isText&&(markdownPreview||mathPreview)?<button type="button" aria-pressed={previewOpen} onClick={()=>setPreviewOpen(value=>!value)} data-testid="latex-toggle-preview">{markdownPreview?'实时预览':'公式预览'}</button>:null}
              <button type="button" disabled={save.pending || compiling} data-testid="production-latex-reload"
                onClick={() => requestLeave(() => {
                  loadedPathRef.current = null;
                  setDraft(baseline);
                  dirtyRef.current = false;
                  preview.reload();
                })}
                className="rounded-control px-2 py-1 text-ink-muted hover:bg-[var(--overlay-hover)] disabled:opacity-50">
                重新读取
              </button>
              {canEdit ? <ActionButton variant="unstyled" loading={save.pending} type="button" data-testid="production-latex-save" disabled={!canEdit || save.pending || compiling || !dirty}
                onClick={() => void saveDraft()} className="authoring-secondary" title="保存 (⌘S)">
                {save.pending ? null :
                  <DesktopIcon glyph={Save} className="mr-1 inline" />}{save.pending ? '保存中…' : '保存'}
              </ActionButton> : null}
            </header>
            {preview.status === 'loading' ? <InlineHint text="正在读取文件…" /> : null}
            {preview.status === 'error' ? (
              <ErrorBar error={{ level: 'page', message: preview.error ?? '读取文件失败', retry: preview.reload }} />
            ) : null}
            {previewData !== null && previewData.kind !== 'text' ? (
              <InlineHint
                text="此文件无法编辑，请在文件视图中预览。"
                testId="production-latex-not-text"
              />
            ) : null}
            {isTruncated ? (
              <p className="text-[var(--st-warn)] text-[length:var(--font-meta-size)]" data-testid="production-latex-truncated" role="note">
                文件过大，编辑器只读。
              </p>
            ) : null}
            {isText ? (
              <>
                <div className="authoring-editor-layout" data-preview-open={pdfPreview !== null || previewOpen&&(markdownPreview||mathPreview)}>
                  <div className="authoring-source"><SourceEditor key={selectedPath} value={draft ?? previewData.content} readOnly={!canEdit || save.pending || compiling} focusLine={focusLine}
                    replacement={replacement} onSelectionChange={selection => {
                      if (selection?.from !== sourceSelection?.from || selection?.to !== sourceSelection?.to || selection?.text !== sourceSelection?.text) invalidatePolish();
                      setSourceSelection(selection);
                      if (selection?.truncated) setNote('选区超过 10,000 字符，请缩小选区。');
                      setSelectedFormula(selection?.text ?? '');
                    }} onChange={(value) => { invalidatePolish();setDraft(value); setNote(null); setRecovery(null); }} /></div>
                  {pdfPreview !== null ? <section className="authoring-live-preview" aria-label="编译 PDF 预览">
                    <LazyBoundary fallback={<p role="status">正在打开 PDF…</p>}><FilePreview client={scope.client} projectId={scope.projectId}
                      workspacePath={scope.workspacePath} relativePath={pdfPreview} writable={canWrite} onClose={() => setPdfPreview(null)} /></LazyBoundary>
                  </section> : previewOpen&&(markdownPreview||mathPreview)?<ReadingViewBoundary selected={selected}
                    identity={JSON.stringify([scope.projectId,scope.workspacePath,selectedPath])}
                    containerRef={readingPreviewRef} scrollSelectors={['.authoring-preview-content']}>
                    <section ref={readingPreviewRef} className="authoring-live-preview" aria-label={markdownPreview?'Markdown 实时预览':'所选公式预览'}>
                    <header>{markdownPreview?'实时预览':'所选公式预览'}</header>
                    <div className="authoring-preview-content">{selected?<LazyBoundary fallback={<p role="status">正在加载预览…</p>}>
                      {markdownPreview?<ScientificMarkdown text={liveDraft}/>:selectedFormula.trim()?<ReadingFormula text={selectedFormula.trim().replace(/^\\[[(]|\\[)\]]$/g,'')}/>:<p className="text-ink-muted">选中源码中的公式以预览</p>}
                    </LazyBoundary>:null}</div>
                  </section></ReadingViewBoundary>:null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
                  <span className="text-ink-muted text-[length:var(--font-meta-size)]">
                    {formatBytes(entries.find(file => file.path === selectedPath)?.sizeBytes ?? previewData.sizeBytes)}
                  </span>
                  {canWrite ? null : (
                    <span className="text-[var(--st-warn)] text-[length:var(--font-meta-size)]" data-testid="production-latex-readonly">
                      项目已归档：文件只读。
                    </span>
                  )}
                </div>
                {note === null ? null : (
                  <p role="status" className="shrink-0 px-3 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="production-latex-save-note">
                    {note}
                  </p>
                )}
                {recovery === null ? null : (
                  <p className="shrink-0 px-3 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="production-latex-recovery">
                    {recovery}
                  </p>
                )}
                {save.error === null ? null : <InlineHint text={save.error} testId="production-latex-save-error" />}
              </>
            ) : null}
          </section>
        )}

      </div>
      </div>
      </WorkspaceCompilePanel>
    </div>
    <InlineCommandBar
      selection={active ? inlineSelection : null}
      anchor={sourceSelection?.anchor ?? null}
      onAction={handleInlineAction}
      busy={polish.busy}
      polishDisabled={!canEdit || save.pending || compiling || sourceSelection?.truncated === true}
      onDismiss={() => { invalidatePolish();setSourceSelection(null); }}
      onApplyReplacement={sourceSelection?.truncated ? undefined : applyInlineReplacement}
      proposal={polish.proposal === null ? null : {original:polish.proposal.source.original,
        replacement:polish.proposal.replacement,requestId:polish.proposal.source.requestId}}
      onAcceptProposal={() => {void polish.accept((source,text) => applyInlineReplacement({filePath:source.filePath,
        selectionText:source.original,lineRange:null,source:'workspace-file'},text));}}
      onRejectProposal={() => {invalidatePolish();setNote('已放弃润色建议，草稿未修改。');}}
    />
    </>
  );
}

function isEditable(name: string): boolean {
  const lower = name.toLowerCase();
  return EDITABLE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}
