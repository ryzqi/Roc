import {ListMotion} from '../../shared/ListMotion';
import {DesktopIcon} from '../../shared/DesktopIcon';
import {useScrollPause} from '../../shared/hooks/use-scroll-pause';
import {SelectionIndicator} from '../../shared/SelectionIndicator';
import {StatusBadge} from '../../shared/StatusBadge';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LazyBoundary, retryableLazy } from '../../shell/LazyBoundary';
import { useContentPreferences } from '../../app/use-content-preferences';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {ChevronRight} from 'reicon-react/icons/ChevronRight';
import {FileText} from 'reicon-react/icons/FileText';
import {Folder} from 'reicon-react/icons/Folder';
import {FolderOpen} from 'reicon-react/icons/FolderOpen';
import {Refresh} from 'reicon-react/icons/Refresh';
import type { VirtuosoHandle } from 'react-virtuoso';
import type { FileEntry } from '../../../shared/types';
import type { RocClient } from '../../shared/roc-client';
import { ErrorBar } from '../../shell/ErrorBar';
import { EmptyState } from '../../shell/EmptyState';
import { pathRejectionMessage, type PathRejection } from '../../workspace/paths';
import {
  ancestorDirectoriesOf,
  clampRowIndex,
  findParentRowIndex,
  findTypeAheadRowIndex,
  useFileTree,
  type FileTreeRow
} from '../../workspace/use-file-tree';

/**
 * File tree for the sidebar's 文件 tab (P3/T3.2).
 *
 * `files.listTree` is one directory per call, so this is a lazy tree: expanding a
 * directory fetches it once. Expansion is persisted per project.
 *
 * **Windowing.** Beyond `VIRTUALISE_THRESHOLD` rows the list uses the existing
 * `react-virtuoso` dependency through a lazy module. It measures real row heights
 * (including directory errors) and keys rows by workspace-relative path. Smaller
 * trees stay a plain list.
 *
 * **Keyboard model** (AGENTS.md "every important action must be keyboard
 * accessible"). The tree is the single tab stop and keeps the current logical row
 * in `aria-activedescendant`, so virtualization can unmount offscreen rows without
 * dropping keyboard or screen-reader focus. ↑/↓ move, → expands or steps into a
 * directory, ← collapses or steps out to the parent, Home/End jump, typing jumps
 * to the next row whose name starts with the typed prefix, and Enter/Space activate.
 *
 * The density preference determines the row and virtualization estimate sizes.
 */

const OVERSCAN = 8;
const VIRTUALISE_THRESHOLD = 200;
/** Typing this long after the previous character starts a new search prefix. */
const TYPE_AHEAD_RESET_MS = 700;

const LazyFileTreeVirtualizedRows = retryableLazy(async () => {
  const module = await import('./FileTreeVirtualizedRows');
  return { default: module.FileTreeVirtualizedRows };
});

export type FileTreeViewProps = {
  client: RocClient;
  /** Cache key: changes when the bound workspace changes. */
  workspacePathKey: string | null;
  projectId: string | null;
  /** Workspace-relative path of the file currently open in the preview. */
  selectedPath: string | null;
  onOpenFile: (relativePath: string) => void;
  /** Omitted for read-only projects. A native menu selection or delete shortcut opens the caller's confirmation. */
  onRequestDelete?: (relativePath: string) => void;
  /**
   * A path the sidebar wants revealed (expanded + focused) — used after opening a
   * search result, so the tree continues where the search left off.
   */
  revealPath?: string | null;
  /**
   * A path that is not inside the workspace, refused before any request is made (R10).
   *
   * The tree is where selection lives now, so it is also where an impossible selection is
   * reported; the canvas `files` view used to own both.
   */
  rejectedPath?: { relativePath: string; reason: PathRejection } | null;
};

function RowIcon({ row, busy }: { row: FileTreeRow; busy: boolean }): React.JSX.Element {
  if (busy) {
    return <span className="inline-flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
      <StatusBadge tone="processing" label="正在读取目录" compact/>
    </span>;
  }
  const icon = row.entry.type === 'file' ? FileText : row.expanded ? FolderOpen : Folder;
  return <DesktopIcon glyph={icon} className="shrink-0 text-ink-muted" />;
}

export function FileTreeView({
  client,
  workspacePathKey,
  projectId,
  selectedPath,
  onOpenFile,
  onRequestDelete,
  revealPath = null,
  rejectedPath = null
}: FileTreeViewProps): React.JSX.Element {
  const { preferences } = useContentPreferences();
  const rowHeight = preferences.density === 'comfortable' ? 32 : 28;
  const tree = useFileTree(client, { workspacePathKey, projectId });
  const treeRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const [scrollParent, setScrollParent] = useState<HTMLDivElement | null>(null);
  const [virtualizerReady, setVirtualizerReady] = useState(false);
  const [virtualizerMeasured, setVirtualizerMeasured] = useState(false);
  const [treeFocused, setTreeFocused] = useState(false);
  /** Logical active item; the tree root remains the DOM focus target. */
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [pendingFocusPath, setPendingFocusPath] = useState<string | null>(null);
  const typeAhead = useRef({ prefix: '', at: 0 });
  const scrollPause = useScrollPause<HTMLDivElement>();
  const selectionId = useId();
  const treeId = useId();

  const virtualise = tree.rows.length > VIRTUALISE_THRESHOLD;
  const activePath = useMemo(() => {
    if (focusedPath !== null && tree.rows.some((row) => row.entry.relativePath === focusedPath)) {
      return focusedPath;
    }
    return tree.rows[0]?.entry.relativePath ?? null;
  }, [focusedPath, tree.rows]);
  const activeIndex = tree.rows.findIndex((row) => row.entry.relativePath === activePath);
  const activeRow = activeIndex < 0 ? undefined : tree.rows[activeIndex];
  const activeDescendantId = activeRow === undefined
    ? undefined
    : `${treeId}-active-${encodeURIComponent(activeRow.entry.relativePath)}`;

  const registerRowRef = useCallback((relativePath: string, element: HTMLButtonElement | null): void => {
    if (element === null) {
      rowRefs.current.delete(relativePath);
      return;
    }
    rowRefs.current.set(relativePath, element);
  }, []);

  const setScrollParentRef = useCallback((element: HTMLDivElement | null): void => {
    treeRef.current = element;
    setScrollParent((current) => current === element ? current : element);
  }, []);

  const setVirtuosoRef = useCallback((handle: VirtuosoHandle | null): void => {
    if (virtuosoRef.current === handle) {
      return;
    }
    virtuosoRef.current = handle;
    setVirtualizerReady(handle !== null);
  }, []);

  // The imperative ref precedes the first measured range. Scrolling before that
  // range exists loses keyboard requests made while the lazy module is loading.
  const onVirtualizerReady = useCallback((): void => setVirtualizerMeasured(true), []);
  useEffect(() => {
    if (!virtualise) {
      setVirtualizerMeasured(false);
    }
  }, [virtualise]);

  const focusTree = useCallback((): void => {
    treeRef.current?.focus({ preventScroll: true });
  }, []);

  const onTreeFocusCapture = useCallback((): void => setTreeFocused(true), []);
  const onTreeBlurCapture = useCallback((event: React.FocusEvent<HTMLDivElement>): void => {
    const nextTarget = event.relatedTarget;
    if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
      setTreeFocused(false);
    }
  }, []);
  const onRowFocused = useCallback((relativePath: string): void => {
    setFocusedPath(relativePath);
    focusTree();
  }, [focusTree]);

  useEffect(() => {
    if (pendingFocusPath === null) {
      return;
    }
    const index = tree.rows.findIndex((row) => row.entry.relativePath === pendingFocusPath);
    if (index < 0) {
      // A reveal may still be loading; a collapse or reload may have removed it.
      if (tree.loading.size === 0) {
        setPendingFocusPath(null);
      }
      return;
    }
    if (virtualise) {
      const virtuoso = virtuosoRef.current;
      if (!virtualizerReady || !virtualizerMeasured || scrollParent === null || virtuoso === null) {
        return;
      }
      virtuoso.scrollToIndex({ index, align: 'center', behavior: 'auto' });
    } else {
      rowRefs.current.get(pendingFocusPath)?.scrollIntoView({ block: 'nearest' });
    }
    focusTree();
    setPendingFocusPath(null);
  }, [focusTree, pendingFocusPath, scrollParent, tree.loading, tree.rows, virtualise, virtualizerMeasured, virtualizerReady]);

  const moveFocusTo = useCallback((index: number): void => {
    const row = tree.rows[index];
    if (row === undefined) {
      return;
    }
    setFocusedPath(row.entry.relativePath);
    setPendingFocusPath(row.entry.relativePath);
  }, [tree.rows]);

  /**
   * Reveal request from the sidebar's search results (T3.4): expand every ancestor,
   * then focus the row so the keyboard continues where the click left off.
   *
   * Add-only expansion: the ancestors of a search hit are usually *already*
   * expanded, and toggling them would collapse them (and persist the emptier set).
   * Loading is not triggered here — `useFileTree` fetches every expanded directory
   * that has no cached listing, which is the same path that restores a reopened
   * project's expansion. This effect is guarded by the last handled value because
   * `tree` changes identity on every listing; without the guard it would steal
   * focus on unrelated renders.
   */
  const handledReveal = useRef<string | null>(null);
  useEffect(() => {
    if (revealPath === null || handledReveal.current === revealPath) {
      return;
    }
    handledReveal.current = revealPath;
    tree.expandDirectories(ancestorDirectoriesOf(revealPath));
    setFocusedPath(revealPath);
    setPendingFocusPath(revealPath);
  }, [revealPath, tree]);

  const activateRow = useCallback((row: FileTreeRow): void => {
    const relativePath = row.entry.relativePath;
    setFocusedPath(relativePath);
    setPendingFocusPath(null);
    focusTree();
    if (row.entry.type === 'directory') {
      tree.toggleDirectory(relativePath);
      return;
    }
    onOpenFile(relativePath);
  }, [focusTree, onOpenFile, tree.toggleDirectory]);

  const menuGeneration = useRef(0);
  const canDelete = onRequestDelete !== undefined;
  const [menuError, setMenuError] = useState<string | null>(null);
  useLayoutEffect(() => {
    setMenuError(null);
    return () => { menuGeneration.current += 1; };
  }, [client, projectId, workspacePathKey, canDelete]);

  const showFileMenu = useCallback(async (path: string, point?: { x: number; y: number }): Promise<void> => {
    if (!onRequestDelete) return;
    const generation = ++menuGeneration.current;
    setMenuError(null);
    try {
      const result = await client.api.window.showContextMenu({ items: [{ id: 'delete', label: '删除文件…' }], ...point });
      if (generation !== menuGeneration.current) return;
      if (!result.ok) setMenuError(result.error.message);
      else if (result.data === 'delete') onRequestDelete(path);
    } catch (error) {
      if (generation === menuGeneration.current) setMenuError(error instanceof Error ? error.message : '无法打开文件菜单。');
    }
  }, [client, onRequestDelete]);

  const onTreeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (tree.rows.length === 0) {
        return;
      }
      const index = Math.max(activeIndex, 0);
      const row = tree.rows[index];
      if (row === undefined) {
        return;
      }

      if (onRequestDelete && row.entry.type === 'file') {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const anchor = rowRefs.current.get(row.entry.relativePath) ?? treeRef.current;
          // ROC-005: Keyboard context menus need the row's current viewport position; resize entries do not include scroll offsets.
          const bounds = anchor?.getBoundingClientRect();
          void showFileMenu(row.entry.relativePath, bounds ? { x: Math.round(bounds.left), y: Math.round(bounds.bottom) } : undefined);
          return;
        }
        if (event.key === 'Delete' || (event.metaKey && event.key === 'Backspace')) {
          event.preventDefault();
          onRequestDelete(row.entry.relativePath);
          return;
        }
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveFocusTo(clampRowIndex(tree.rows.length, index + 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveFocusTo(clampRowIndex(tree.rows.length, index - 1));
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        moveFocusTo(0);
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        moveFocusTo(tree.rows.length - 1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (row.entry.type !== 'directory') {
          return;
        }
        if (!row.expanded) {
          // Expand in place; loading is handled by the tree hook.
          tree.toggleDirectory(row.entry.relativePath);
          return;
        }
        moveFocusTo(clampRowIndex(tree.rows.length, index + 1));
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (row.entry.type === 'directory' && row.expanded) {
          tree.toggleDirectory(row.entry.relativePath);
          return;
        }
        const parent = findParentRowIndex(tree.rows, index);
        if (parent !== null) {
          moveFocusTo(parent);
        }
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activateRow(row);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key.length !== 1) {
        return;
      }

      const now = Date.now();
      const state = typeAhead.current;
      const prefix = now - state.at > TYPE_AHEAD_RESET_MS ? event.key : state.prefix + event.key;
      typeAhead.current = { prefix, at: now };
      event.preventDefault();
      const matched =
        findTypeAheadRowIndex(tree.rows, index + 1, prefix) ??
        (prefix.length > 1 ? findTypeAheadRowIndex(tree.rows, index + 1, event.key) : null);
      if (matched !== null) {
        moveFocusTo(matched);
      }
    },
    [activateRow, activeIndex, moveFocusTo, onRequestDelete, showFileMenu, tree]
  );

  const renderRow = useCallback((_index: number, row: FileTreeRow): React.JSX.Element => (
    <TreeRow
      selectionId={selectionId}
      key={row.entry.relativePath}
      row={row}
      busy={tree.loading.has(row.entry.relativePath)}
      selected={row.entry.relativePath === selectedPath}
      active={row.entry.relativePath === activePath}
      treeFocused={treeFocused}
      position={row.positionInSet}
      setSize={row.setSize}
      error={tree.errors.get(row.entry.relativePath)}
      registerRef={registerRowRef}
      onActivate={() => activateRow(row)}
      onFocused={() => onRowFocused(row.entry.relativePath)}
      onContextMenu={onRequestDelete && row.entry.type === 'file' ? (event) => {
        event.preventDefault();
        onRowFocused(row.entry.relativePath);
        void showFileMenu(row.entry.relativePath, { x: event.clientX, y: event.clientY });
      } : undefined}
    />
  ), [activePath, activateRow, onRequestDelete, onRowFocused, registerRowRef, selectedPath, selectionId, showFileMenu, tree.errors, tree.loading, tree.rows.length, treeFocused]);

  if (workspacePathKey === null) {
    return <EmptyState compact title="未选择工作区" testId="file-tree-no-workspace" />;
  }

  /**
   * A path that cannot be inside the workspace, refused before any request is made (R10).
   *
   * This used to be the canvas `files` view's job — it was the `?file=` host, and a rejected path
   * rendered `data-state="rejected"` there. The view is gone — files are revealed in the tree —
   * so the same `checkRelativePath` + `pathRejectionMessage` pair moved to the surface that
   * now owns selection. The backend refuses it too; failing locally is about the message, not about
   * being the only boundary.
   */
  if (rejectedPath !== null) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 p-3" data-testid="file-tree-rejected">
        <ErrorBar
          error={{
            level: 'blocked',
            message: pathRejectionMessage(rejectedPath.reason),
            code: 'renderer_path_rejected',
            actionLabel: `被拒绝的路径：${rejectedPath.relativePath}`
          }}
        />
        <p className="text-ink-muted text-[length:var(--font-meta-size)]">文件路径必须位于工作目录之内。</p>
      </div>
    );
  }

  if (tree.rootError !== null) {
    return (
      <div className="p-2">
        <ErrorBar
          error={{ level: 'page', message: tree.rootError, retry: tree.reload, actionLabel: '读取工作目录失败' }}
        />
      </div>
    );
  }

  if (tree.loadingRoot && tree.rows.length === 0) {
    return (
      <p className="flex items-center gap-2 px-3 py-4 text-ink-muted" role="status" data-testid="file-tree-loading">
        <StatusBadge tone="processing" label="正在读取文件树…"/>
      </p>
    );
  }

  if (tree.rows.length === 0) {
    return <EmptyState compact icon={Folder} title="目录为空" testId="file-tree-empty" />;
  }

  return (
    <div ref={scrollPause} className="flex h-full min-h-0 flex-col" data-testid="file-tree">
      <div className="flex shrink-0 items-center gap-1 px-2 py-1">
        <span className="min-w-0 flex-1 truncate tabular-nums text-ink-muted text-[length:var(--font-micro-size)]">
          {tree.rows.length.toLocaleString('zh-CN')} 项
          {tree.truncatedRoot ? '，已截断' : ''}
        </span>
        <button
          type="button"
          onClick={tree.collapseAll}
          className="ui-press min-h-[var(--control-height-compact)] rounded-control px-2 text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"
          data-testid="file-tree-collapse-all"
        >
          <span className="text-[length:var(--font-micro-size)]">折叠</span>
        </button>
        <button
          type="button"
          onClick={tree.reload}
          aria-label="刷新文件树"
          data-testid="file-tree-refresh"
          className="ui-press grid size-[var(--control-height-compact)] shrink-0 place-items-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"
        >
          <DesktopIcon glyph={Refresh} />
        </button>
      </div>

      {menuError !== null && <ErrorBar error={{ level: 'page', message: menuError }} onDismiss={() => setMenuError(null)} />}
      <div
        ref={setScrollParentRef}
        onKeyDown={onTreeKeyDown}
        onFocusCapture={onTreeFocusCapture}
        onBlurCapture={onTreeBlurCapture}
        role="tree"
        tabIndex={0}
        aria-label="文件树"
        aria-activedescendant={activeDescendantId}
        data-testid="file-tree-scroll"
        className="min-h-0 flex-1 overflow-y-auto py-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring"
      >
        {activeRow === undefined ? null : (
          <div
            id={activeDescendantId}
            role="treeitem"
            aria-level={activeRow.depth + 1}
            aria-expanded={activeRow.entry.type === 'directory' ? activeRow.expanded : undefined}
            aria-selected={activeRow.entry.relativePath === selectedPath}
            aria-posinset={activeRow.positionInSet}
            aria-setsize={activeRow.setSize}
            className="sr-only"
          >
            {activeRow.entry.name}
          </div>
        )}
        <ListMotion regionRef={treeRef} scope={workspacePathKey} ids={tree.rows.map(row => row.entry.relativePath)}>
        {virtualise ? (
          scrollParent === null ? (
            <p className="flex items-center gap-2 px-3 py-2 text-ink-muted" role="status" data-testid="file-tree-virtualizer-loading">
              <StatusBadge tone="processing" label="正在准备大型文件树…"/>
            </p>
          ) : (
            <LazyBoundary fallback={
              <p className="flex items-center gap-2 px-3 py-2 text-ink-muted" role="status" data-testid="file-tree-virtualizer-loading">
                <StatusBadge tone="processing" label="正在准备大型文件树…"/>
              </p>
            }>
              <LazyFileTreeVirtualizedRows
                ref={setVirtuosoRef}
                rows={tree.rows}
                scrollParent={scrollParent}
                rowHeight={rowHeight}
                overscan={OVERSCAN}
                onReady={onVirtualizerReady}
                renderRow={renderRow}
              />
            </LazyBoundary>
          )
        ) : (
          <div role="group">{tree.rows.map((row, index) => renderRow(index, row))}</div>
        )}
        </ListMotion>
      </div>
    </div>
  );
}

/**
 * One row. Extracted so the tree component above stays about tree behaviour
 * (windowing, focus, keys) rather than row chrome, and so the ref callback and the
 * directory `aria-expanded` wiring have a single home.
 */
function TreeRow({
  selectionId,
  row,
  busy,
  selected,
  active,
  treeFocused,
  position,
  setSize,
  error,
  registerRef,
  onActivate,
  onFocused,
  onContextMenu
}: {
  selectionId: string;
  row: FileTreeRow;
  busy: boolean;
  selected: boolean;
  active: boolean;
  treeFocused: boolean;
  position: number;
  setSize: number;
  error: string | undefined;
  registerRef: (relativePath: string, element: HTMLButtonElement | null) => void;
  onActivate: () => void;
  onFocused: () => void;
  onContextMenu?: React.MouseEventHandler<HTMLButtonElement>;
}): React.JSX.Element {
  const directory = row.entry.type === 'directory';
  const activeOutline = active && treeFocused
    ? 'outline-2 outline-offset-[-2px] outline-focus-ring'
    : '';
  return (
    <div>
      <button
        type="button"
        ref={(element) => registerRef(row.entry.relativePath, element)}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-expanded={directory ? row.expanded : undefined}
        aria-selected={selected}
        aria-posinset={position}
        aria-setsize={setSize}
        aria-hidden={active ? true : undefined}
        tabIndex={-1}
        data-active={active ? 'true' : undefined}
        data-motion-row={row.entry.relativePath}
        data-testid={`file-tree-row-${row.entry.relativePath}`}
        onClick={onActivate}
        onFocus={onFocused}
        onContextMenu={onContextMenu}
        className={
          ['ui-press', selected
            ? `relative isolate flex h-[var(--file-row-height)] w-full items-center gap-1 pr-2 text-left ${activeOutline}`
            : `relative isolate flex h-[var(--file-row-height)] w-full items-center gap-1 pr-2 text-left hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] ${activeOutline}`].join(' ')
        }
        style={{ paddingLeft: 8 + row.depth * 12 }}
        title={row.entry.relativePath}
      >
        {selected ? <SelectionIndicator layoutId={selectionId} testId="file-tree-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
        {directory ? (
          row.expanded ? (
            <DesktopIcon glyph={ChevronDown} className="shrink-0 text-ink-muted" />
          ) : (
            <DesktopIcon glyph={ChevronRight} className="shrink-0 text-ink-muted" />
          )
        ) : (
          <span className="w-6 shrink-0" aria-hidden="true" />
        )}
        <RowIcon row={row} busy={busy} />
        <span className="min-w-0 flex-1 truncate text-[length:var(--font-meta-size)]">{row.entry.name}</span>
      </button>
      {error === undefined ? null : (
        <p
          role="alert"
          className="px-3 py-1 text-[var(--st-bad)] text-[length:var(--font-micro-size)]"
          style={{ paddingLeft: 20 + row.depth * 12 }}
        >
          {error}
        </p>
      )}
    </div>
  );
}

export type { FileEntry };
