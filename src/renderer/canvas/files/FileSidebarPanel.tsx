import {DesktopIcon} from '../../shared/DesktopIcon';
import {ActionButton} from '../../shared/form-ui';
import '../tools-workspace.css';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {FilePlus} from 'reicon-react/icons/FilePlus';
import {Search} from 'reicon-react/icons/Search';
import {X} from 'reicon-react/icons/X';
import type { FileEntry, FileDeleteRequest } from '../../../shared/types';
import type { RocClient } from '../../shared/roc-client';
import { useAsyncAction } from '../../app/use-async-resource';
import { ConfirmDialog } from '../../shell/ConfirmDialog';
import { EmptyState } from '../../shell/EmptyState';
import { ErrorBar } from '../../shell/ErrorBar';
import { ModalShell } from '../../shell/ModalShell';
import { BEFORE_NAVIGATE, cancelNavigation, type NavigationRequest } from '../../app/navigation-guard';
import { joinRelative, parentRelative, checkRelativePath, pathRejectionMessage } from '../../workspace/paths';
import { useFileNameSearch } from '../../workspace/use-file-search';
import { deleteWorkspaceFile, listTree, writeTextFile } from '../../workspace/workspace-store';
import { workspaceDirectoryIndex } from '../../workspace/directory-index';
import { FilePreview, type PreviewEditor } from './FilePreview';
import { FileTreeView } from './FileTreeView';

/**
 * The sidebar's 文件 tab (P3/T3.2, T3.4).
 *
 * Three states in one panel, because they are three views of the same thing and
 * the user switches between them constantly:
 *
 *   1. **Tree** — the default; a lazily loaded real directory tree.
 *   2. **Name search** — `files.searchByName` while a query is typed. This is the
 *      sidebar's search entry point; the ⌘K palette is the one that searches file
 *      *contents* as well (T3.4 draws that line explicitly).
 *   3. **New file** — an inline form for the file name. Deletion uses a separate
 *      confirmation opened by context click or the file tree's keyboard actions.
 *
 * The new-file path is assembled from the open file's directory (or the workspace
 * root) and validated with the same `checkRelativePath` the data layer uses, so a
 * typed `../` is refused here with the same specific message the backend would
 * give — R10 wants the failure early, not different.
 *
 * ## Clicking a row opens the preview modal, not a canvas page
 *
 * The model (`FileTreeView` → `onPreviewFile` → `FilePreviewModal`): the tree is the file
 * *list*, and the file itself is a modal over whatever canvas view is open. It replaced the
 * canvas `files` view, which meant clicking a file navigated the
 * whole canvas away — so a researcher reading a paper lost it by looking at a `notes.md`.
 *
 * Selection still travels through the URL (`onOpenFile` → `?file=`), because that is what
 * the tree reads to reveal and highlight the row, and because a reload must land on the
 * same file. The modal is opened here, next to the click, instead of being
 * derived from the route: which overlay is on screen is view state, not navigation.
 *
 * A create form is hidden entirely for an archived project rather than disabled
 * after the fact: `files.writeText` must not be reachable when the project is
 * read-only.
 */

const NEW_FILE_WRITE_SOURCE = 'renderer:file-tree-new';

export type FileSidebarPanelProps = {
  client: RocClient;
  workspacePathKey: string | null;
  projectId: string | null;
  /** Archived projects are read-only. */
  writable: boolean;
  openFile: string | null;
  onOpenFile: (relativePath: string) => void;
  onFileDeleted?: (relativePath: string) => void;
  /** A file another surface asked to preview; see `LeftSidebar`'s `SidebarFilesTab`. */
  previewRequest?: { relativePath: string; nonce: number } | null;
  /** Called once the request has been adopted, so the shell can clear it. See the adopt effect. */
  onPreviewRequestConsumed?: () => void;
  /** The writing picker reuses creation and lazy browsing without opening a preview. */
  picker?: {
    initialCreateName?: string;
    createInputRef: RefObject<HTMLInputElement | null>;
    onBusyChange: (busy: boolean) => void;
  };
};

export function FileSidebarPanel({
  client,
  workspacePathKey,
  projectId,
  writable,
  openFile,
  onOpenFile,
  onFileDeleted,
  previewRequest = null,
  onPreviewRequestConsumed,
  picker
}: FileSidebarPanelProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(writable && picker?.initialCreateName !== undefined);
  const [draftName, setDraftName] = useState(picker?.initialCreateName ?? '');
  const [createError, setCreateError] = useState<string | null>(null);
  const createAction = useAsyncAction(
    async (relativePath: string) => {
      // The write contract replaces text. Check a fresh, complete directory listing
      // before creation; a cached or truncated list cannot establish absence.
      const listing = await listTree(client, parentRelative(relativePath));
      if (!listing.ok) return listing;
      if (listing.data.workspacePath !== workspacePathKey || !mountedRef.current ||
          workspaceRef.current !== workspacePathKey || !writableRef.current) {
        return {ok: false as const, error: {message: '工作目录或写入权限已变化，请重新打开新建文件。'}};
      }
      // macOS workspaces commonly use case-insensitive, normalization-insensitive names.
      const normalizedPath = relativePath.normalize('NFC').toLocaleLowerCase();
      if (listing.data.entries.some(entry => entry.relativePath.normalize('NFC').toLocaleLowerCase() === normalizedPath)) {
        return {ok: false as const, error: {message: '同名文件或目录已存在，请使用其他名称。'}};
      }
      if (listing.data.truncated) {
        return {ok: false as const, error: {message: '目录内容未完整列出，无法安全确认文件名是否可用。'}};
      }
      return writeTextFile(client, { relativePath, content: '', source: NEW_FILE_WRITE_SOURCE });
    },
    { label: '创建文件' }
  );
  const creatingRef = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<{ entry: FileEntry; workspace: string } | null>(null);
  const deletingRef = useRef(false);
  const deleteAction = useAsyncAction(
    (request: FileDeleteRequest) => deleteWorkspaceFile(client, request),
    { label: '删除' }
  );
  const mountedRef = useRef(true);
  const workspaceRef = useRef(workspacePathKey);
  workspaceRef.current = workspacePathKey;
  const writableRef = useRef(writable);
  writableRef.current = writable;
  /** Set when a search result is opened, so the tree can reveal it (T3.4). */
  const [revealPath, setRevealPath] = useState<string | null>(null);
  /** The file whose preview modal is open, over whatever canvas view is on screen. */
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [confirmPreviewClose, setConfirmPreviewClose] = useState(false);
  const [previewDirty, setPreviewDirty] = useState(false);
  const [previewSaving, setPreviewSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const editorRef = useRef<PreviewEditor>(null);
  const previewTransitionRef = useRef<(() => void) | null>(null);
  const previewDirtyRef = useRef(false);
  const previewSavingRef = useRef(false);
  const reportPreviewDirty = useCallback((dirty: boolean) => {
    previewDirtyRef.current = dirty;
    setPreviewDirty(dirty);
  }, []);
  const reportPreviewSaving = useCallback((saving: boolean) => {
    previewSavingRef.current = saving;
    setPreviewSaving(saving);
  }, []);

  // A lazy picker can mount after its modal has already focused the close button.
  // Focus the creation field when it actually exists, including a warm reopen.
  const createInputRef = picker?.createInputRef;
  useEffect(() => {
    if (!creating || !writable || createInputRef?.current == null) return;
    createInputRef.current.focus({preventScroll: true});
    createInputRef.current.select();
  }, [creating, writable, createInputRef]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const closePreview = (): void => {
    setPreviewPath(null);
    setConfirmPreviewClose(false);
    previewDirtyRef.current = false;
    previewTransitionRef.current = null;
  };
  const requestPreviewTransition = (proceed: () => void): void => {
    if (previewDirtyRef.current || previewSavingRef.current) {
      setSaveError(null);
      previewTransitionRef.current = proceed;
      setConfirmPreviewClose(true);
      return;
    }
    proceed();
  };
  const canClosePreview = (): boolean => {
    if (previewSavingRef.current) return false;
    if (previewDirtyRef.current) {
      requestPreviewTransition(closePreview);
      return false;
    }
    return true;
  };
  const requestClosePreview = (): void => {
    if (canClosePreview()) closePreview();
  };

  const search = useFileNameSearch(client, workspacePathKey, query);
  const searching = query.trim().length > 0;

  const openFileForPreview = (relativePath: string): void => {
    if (picker !== undefined) {
      if (!creatingRef.current) onOpenFile(relativePath);
      return;
    }
    if (relativePath === previewPath) return;
    requestPreviewTransition(() => {
      setPreviewPath(relativePath);
      onOpenFile(relativePath);
    });
  };

  useEffect(() => {
    const beforeNavigate = (event: Event): void => {
      const request = event as CustomEvent<NavigationRequest>;
      if (request.detail.next.projectId === projectId ||
          (!previewDirtyRef.current && !previewSavingRef.current)) return;
      if (previewSavingRef.current) {
        event.preventDefault();
        return;
      }
      request.detail.confirm(resume => {
        requestPreviewTransition(() => {
          closePreview();
          resume();
        });
      }, () => {
        previewTransitionRef.current = null;
        setConfirmPreviewClose(false);
      });
    };
    window.addEventListener(BEFORE_NAVIGATE, beforeNavigate);
    return () => window.removeEventListener(BEFORE_NAVIGATE, beforeNavigate);
  }, [projectId]);

  // A successful save can make a deferred transition safe without discarding.
  useEffect(() => {
    if (!confirmPreviewClose || previewDirty || previewSaving) return;
    const proceed = previewTransitionRef.current;
    previewTransitionRef.current = null;
    setConfirmPreviewClose(false);
    proceed?.();
  }, [confirmPreviewClose, previewDirty, previewSaving]);

  /**
   * Adopt a preview request from another surface.
   *
   * The nonce is compared against the last one seen, so asking for the *same* file twice still
   * opens it and a re-render never re-opens a preview the user just closed. The selection
   * travels with it, so the tree highlights the row and `?file=` stays the single source of
   * which file is current.
   *
   * ## Why the request must be *acknowledged*, not merely remembered
   *
   * "Which nonce did I last see" cannot live in this component alone, because this component is
   * deliberately remounted when the bound workspace changes (`LeftSidebar` keys it on
   * `binding.path`, which is what makes gate 6's project switch hand the tree fresh state). A ref
   * dies with the instance, so after a switch it read `0` while the shell still held
   * `{ nonce: 1 }` — and the request was **re-delivered**: it re-opened the previous project's
   * file, whose read fails in the new workspace, leaving a full-screen "无法预览 PDF" overlay that
   * covered the canvas and blocked every click (the P3 gate could not reach the terminal).
   *
   * The fix is the missing half of a convention this shell already uses: `assistantSeed` is paired
   * with `onComposerSeedConsumed`, and the request stops existing as soon as it is adopted. A
   * pending request therefore cannot outlive the workspace it was made in, which is also why the
   * callback is not in the dependency list — `previewRequest` is the trigger, as before.
   */
  const lastPreviewRequestRef = useRef(0);
  useEffect(() => {
    if (previewRequest === null || previewRequest.nonce === lastPreviewRequestRef.current) {
      return;
    }
    lastPreviewRequestRef.current = previewRequest.nonce;
    const relativePath = previewRequest.relativePath;
    if (relativePath !== previewPath) {
      requestPreviewTransition(() => {
        setQuery('');
        setRevealPath(relativePath);
        setPreviewPath(relativePath);
      });
    }
    onPreviewRequestConsumed?.();
  }, [previewRequest]);

  const openFromSearch = (relativePath: string): void => {
    // Clear the query first so the tree is what the reveal lands in.
    setQuery('');
    setRevealPath(relativePath);
    openFileForPreview(relativePath);
  };

  /**
   * The open file, validated locally before anything is requested (R10).
   *
   * This check used to live in the canvas `files` view. That view is gone — files are revealed
   * in this tree — so the tree/panel pair owns selection and the refusal that
   * goes with it.
   */
  const openPathCheck = openFile === null ? null : checkRelativePath(openFile);
  const rejectedPath =
    openFile !== null && openPathCheck !== null && !openPathCheck.ok
      ? { relativePath: openFile, reason: openPathCheck.reason }
      : null;

  const targetDirectory = openFile === null ? '' : parentRelative(openFile);

  const requestDelete = (entry: FileEntry): void => {
    if (!writable || workspacePathKey === null || deletingRef.current) return;
    deleteAction.reset();
    setDeleteTarget({ entry, workspace: workspacePathKey });
  };

  const confirmDelete = async (): Promise<void> => {
    if (!writable || deleteTarget === null || deletingRef.current || deleteTarget.workspace !== workspacePathKey) return;
    deletingRef.current = true;
    const { entry: { relativePath, type }, workspace } = deleteTarget;
    const result = await deleteAction.run(type === 'directory'
      ? { relativePath, trashDirectoryInWorkspace: workspace }
      : { relativePath });
    deletingRef.current = false;
    if (!mountedRef.current || workspaceRef.current !== workspace || !result.ok) return;
    setDeleteTarget(null);
    const removed = (path: string | null) => path === relativePath || path?.startsWith(`${relativePath}/`);
    if (removed(previewPath)) closePreview();
    if (removed(revealPath)) setRevealPath(null);
    workspaceDirectoryIndex(client, workspace)?.invalidate(relativePath, {deleted: true});
    onFileDeleted?.(relativePath);
  };

  const submitNewFile = async (): Promise<void> => {
    if (creatingRef.current || !writable || workspacePathKey === null) return;
    const name = draftName.trim();
    if (name.length === 0) {
      return;
    }
    if (name.includes('/')) {
      setCreateError('只填文件名即可，不需要包含目录分隔符。');
      return;
    }
    const relativePath = joinRelative(targetDirectory, name);
    const check = checkRelativePath(relativePath);
    if (!check.ok) {
      setCreateError(pathRejectionMessage(check.reason));
      return;
    }
    creatingRef.current = true;
    picker?.onBusyChange(true);
    setCreateError(null);
    const workspace = workspacePathKey;
    const result = await createAction.run(relativePath);
    creatingRef.current = false;
    picker?.onBusyChange(false);
    if (!mountedRef.current || workspaceRef.current !== workspace) return;
    if (!result.ok) {
      setCreateError(result.error);
      return;
    }
    setCreating(false);
    setDraftName('');
    workspaceDirectoryIndex(client, workspace)?.invalidate(relativePath);
    openFileForPreview(relativePath);
  };

  const createForm = writable && creating ? (
    <form
      className="flex shrink-0 flex-col gap-2 px-3 pb-3"
      data-testid="file-create-form"
      aria-busy={createAction.pending}
      onSubmit={(event) => {
        event.preventDefault();
        void submitNewFile();
      }}
    >
      <div className="flex items-center gap-1">
        <input
          ref={picker?.createInputRef}
          value={draftName}
          disabled={createAction.pending}
          onChange={(event) => setDraftName(event.target.value)}
          autoFocus
          placeholder="新文件名，例如 notes.md"
          aria-label="新文件名"
          data-testid="file-create-name"
          className="h-[var(--control-height-compact)] min-w-0 flex-1 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 text-ink-primary placeholder:text-ink-muted"
        />
        <ActionButton variant="unstyled" loading={createAction.pending}
          type="submit"
          disabled={createAction.pending || draftName.trim().length === 0}
          data-testid="file-create-submit"
          className="inline-flex h-[var(--control-height-compact)] shrink-0 items-center gap-1 rounded-control bg-[var(--fill-strong)] px-2 text-[var(--fill-strong-text)] hover:bg-[var(--fill-strong-hover)] active:opacity-90 disabled:opacity-50"
        >

          {createAction.pending ? '创建中…' : '创建'}
        </ActionButton>
        <button
          type="button"
          disabled={createAction.pending}
          onClick={() => {
            setCreating(false);
            setDraftName('');
            setCreateError(null);
          }}
          aria-label="取消新建文件"
          data-testid="file-create-cancel"
          className="flex h-[var(--control-height-compact)] w-[var(--control-height-compact)] shrink-0 items-center justify-center rounded-control text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)]"
        >
          <DesktopIcon glyph={X} />
        </button>
      </div>
      <p className="text-ink-muted text-[length:var(--font-micro-size)]">
        创建于 {targetDirectory.length === 0 ? '工作目录根' : `${targetDirectory}/`}
      </p>
      {createError === null ? null : (
        <p role="alert" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]" data-testid="file-create-error">
          {createError}
        </p>
      )}
    </form>
  ) : null;

  return (
    <div className="tools-file-sidebar flex h-full min-h-0 flex-col" data-testid="file-sidebar-panel">
      <div className="flex shrink-0 items-center gap-1 px-2 py-2">
        <div className="flex h-[var(--control-height-compact)] min-w-0 flex-1 items-center gap-2 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2">
          <DesktopIcon glyph={Search} className="shrink-0 text-ink-muted" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索文件名"
            aria-label="按文件名搜索"
            data-testid="file-search-input"
            className="h-full min-w-0 flex-1 bg-transparent text-ink-primary placeholder:text-ink-muted"
          />
          {searching ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              data-testid="file-search-clear"
              className="grid size-6 shrink-0 place-items-center rounded-control text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)]"
            >
              <DesktopIcon glyph={X} />
            </button>
          ) : null}
        </div>
        {writable && workspacePathKey !== null && !creating ? (
          <button
            type="button"
            onClick={() => setCreating(true)}
            aria-label="新建文件"
            title="新建文件"
            data-testid="file-create-open"
            className="flex h-[var(--control-height-compact)] w-[var(--control-height-compact)] shrink-0 items-center justify-center rounded-control text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)]"
          >
            <DesktopIcon glyph={FilePlus} />
          </button>
        ) : null}
      </div>

      {createForm}

      <div className="flex min-h-0 flex-1 flex-col">
        {!searching ? (
          <FileTreeView
            client={client}
            workspacePathKey={workspacePathKey}
            projectId={projectId}
            selectedPath={openFile}
            onOpenFile={openFileForPreview}
            onRequestDelete={writable && picker === undefined ? requestDelete : undefined}
            revealPath={revealPath}
            rejectedPath={rejectedPath}
          />
        ) : search.status === 'idle' || search.status === 'loading' ? (
          <EmptyState compact tone="loading" title="正在搜索文件名…" testId="file-search-loading" />
        ) : search.status === 'error' ? (
          <div className="p-2" data-testid="file-search-error">
            <ErrorBar error={{ level: 'page', message: search.error ?? '搜索文件失败', retry: search.reload }} />
          </div>
        ) : search.data === null || search.data.matches.length === 0 ? (
          <EmptyState compact title="没有匹配的文件名" testId="file-search-empty"
            action={{ label: '清除搜索', onClick: () => setQuery('') }} />
        ) : (
          <ul className="ui-scroll-region flex-1 py-1" aria-label="文件搜索结果" data-testid="file-search-results">
            {search.data.matches.map((match) => (
              <li key={match.relativePath}>
                <button
                  type="button"
                  onClick={() => openFromSearch(match.relativePath)}
                  title={match.relativePath}
                  aria-current={match.relativePath === openFile ? 'true' : undefined}
                  data-testid={`file-search-result-${match.relativePath}`}
                  className={
                    match.relativePath === openFile
                      ? 'flex w-full flex-col items-start bg-accent-soft px-2 py-1 text-left'
                      : 'flex w-full flex-col items-start px-2 py-1 text-left hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]'
                  }
                >
                  <span className="w-full truncate text-[length:var(--font-meta-size)]">{match.name}</span>
                  <span className="w-full truncate text-ink-muted text-[length:var(--font-micro-size)]">
                    {match.relativePath}
                  </span>
                </button>
              </li>
            ))}
            {search.data.truncated ? (
              <li className="px-2 py-1 text-ink-muted text-[length:var(--font-micro-size)]">
                结果已截断，请使用更具体的关键词。
              </li>
            ) : null}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={writable && deleteTarget !== null && deleteTarget.workspace === workspacePathKey}
        title={deleteTarget?.entry.type === 'directory' ? '删除目录' : '删除文件'}
        message={`确定删除「${deleteTarget?.entry.relativePath ?? ''}」？`}
        detail={deleteTarget?.entry.type === 'directory'
          ? '该目录及其中的所有文件和子目录都将移到系统废纸篓。'
          : '文件将从工作目录中删除，删除前会保存恢复副本。'}
        confirmLabel={deleteAction.pending ? '删除中…' : '删除'}
        tone="destructive"
        pending={deleteAction.pending}
        error={deleteAction.error}
        onConfirm={confirmDelete}
        onCancel={() => { if (!deletingRef.current) setDeleteTarget(null); }}
        testId="file-delete-confirm"
      />

      <ModalShell
        open={previewPath !== null}
        title={`预览 ${previewPath ?? '文件'}`}
        onClose={closePreview}
        beforeClose={canClosePreview}
        closeOnBackdrop={false}
        hideHeader
        bodyPadding="none"
        widthClassName="h-[min(86vh,760px)] w-[1100px]"
        testId="file-preview-modal"
      >
        {previewPath === null ? null : (
          <FilePreview
            key={JSON.stringify([workspacePathKey, previewPath])}
            client={client}
            projectId={projectId}
            relativePath={previewPath}
            workspacePath={workspacePathKey}
            writable={writable}
            editorRef={editorRef}
            onDirtyChange={reportPreviewDirty}
            onSavingChange={reportPreviewSaving}
            onClose={requestClosePreview}
          />
        )}
      </ModalShell>
      <ConfirmDialog
        open={confirmPreviewClose}
        title="离开文件预览"
        message={previewSaving
          ? `正在保存「${previewPath ?? '文件'}」，保存完成后再继续。`
          : `「${previewPath ?? '文件'}」有未保存的修改。放弃后无法恢复这些修改。`}
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        saving={previewSaving}
        error={saveError}
        onSave={writable && previewDirty ? () => {
          if (previewSavingRef.current || !writableRef.current) return;
          const transition = previewTransitionRef.current;
          setSaveError(null);
          void editorRef.current?.save().then(error => {
            if (mountedRef.current && transition === previewTransitionRef.current) setSaveError(error);
          });
        } : undefined}
        confirmDisabled={previewSaving}
        tone="destructive"
        onConfirm={() => {
          if (previewSavingRef.current) return;
          const proceed = previewTransitionRef.current;
          previewTransitionRef.current = null;
          setConfirmPreviewClose(false);
          proceed?.();
        }}
        onCancel={() => {
          cancelNavigation();
          previewTransitionRef.current = null;
          setConfirmPreviewClose(false);
          if (previewPath !== null) onOpenFile(previewPath);
        }}
        testId="file-preview-unsaved"
      />
    </div>
  );
}
