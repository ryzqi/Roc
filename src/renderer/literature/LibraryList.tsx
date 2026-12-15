import {DesktopIcon} from '../shared/DesktopIcon';
import {useCallback, useLayoutEffect, useMemo, useRef} from 'react';
import {AnimatePresence} from 'motion/react';
import {AlertCircle} from 'reicon-react/icons/AlertCircle';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {FilePlus} from 'reicon-react/icons/FilePlus';
import {Loader} from 'reicon-react/icons/Loader';
import {X} from 'reicon-react/icons/X';
import type {ResearchLibraryItem} from '../../shared/types';
import {EmptyState} from '../shell/EmptyState';
import {ErrorBar} from '../shell/ErrorBar';
import {ConfirmDialog} from '../shell/ConfirmDialog';
import {ContextMenu} from '../shell/ContextMenu';
import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';
import {formSecondaryButtonClass} from '../shared/form-ui';
import {libraryItemTitle} from './format';
import {useLiterature} from './literature-scope';
import {LibraryPaperRow, type LibraryRowActions} from './LibraryPaperRow';
import {useLibraryRemoval} from './use-library-removal';
import {LibraryPresence} from './LibraryPresence';
import {ListMotion} from '../shared/ListMotion';
import {useScrollPause} from '../shared/hooks/use-scroll-pause';
import {LibraryLoading} from './LibraryLoading';
import {AnimatedCount} from '../shared/AnimatedCount';
import {LibraryToolbar, STATUS_LABELS} from './LibraryToolbar';
import {BulkCitationActions} from './LibraryBulkCitationActions';
import {useLibraryKeyboardNav} from './use-library-keyboard-nav';
import {useLibraryBatchSelection} from './use-library-batch-selection';
import {useLibraryListResults} from './use-library-list-results';
import {useLibraryListActions, useLibraryListScope} from './use-library-list-actions';
import {useLibraryFilters} from './use-library-filters';
import './library-list.css';

export type LibraryListProps = {
  compact?: boolean;
  writable?: boolean;
  entryType?: string | null;
  onOpenItem?: (id: string, direction: -1 | 0 | 1) => void;
  onReadItem?: (id: string) => void;
  showActionError?: boolean;
  onRequestImport: () => void;
};

const LazyLibraryVirtualizedRows = retryableLazy(async () => {
  const module = await import('./LibraryVirtualizedRows');
  return {default: module.LibraryVirtualizedRows};
});

/** Runs inside the presentation boundary, after the real list has committed. */
function LibraryListCommit({items, onCommit}: {
  items: readonly ResearchLibraryItem[]; onCommit: (items: readonly ResearchLibraryItem[]) => void;
}): null {
  useLayoutEffect(() => {onCommit(items);}, [items, onCommit]);
  return null;
}

/**
 * The sidebar and canvas share the same store and backend search. Status filters
 * explicitly describe the loaded window; they never hide matches on later pages.
 */
export function LibraryList({compact = false, writable: writableOverride, entryType = null, onOpenItem, onReadItem, showActionError = true, onRequestImport}: LibraryListProps): React.JSX.Element {
  const literature = useLiterature();
  const {scope, writable, mountedRef, isCurrent} = useLibraryListScope(literature, writableOverride);
  const removal = useLibraryRemoval(literature);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLButtonElement>(null);
  const {sort, setSort, statusGroup, setStatusGroup, filtersOpen, setFiltersOpen} = useLibraryFilters(scope);
  const clearStatus = (): void => {
    setStatusGroup('all');
    filterRef.current?.focus({preventScroll: true});
  };
  const clearSearch = (): void => {
    literature.setQuery('');
    searchRef.current?.focus({preventScroll: true});
  };
  const selectionKey = JSON.stringify([literature.query, literature.includeArchived, entryType, statusGroup]);
  const focusKey = JSON.stringify([selectionKey, sort]);
  const {items, statusCounts, requestedIds} = useLibraryListResults(literature, entryType, sort, statusGroup, removal.hiddenIds);
  const {selecting, checkedIds, checkedItems, toggleSelection, setChecked, selectAll, clearSelection} =
    useLibraryBatchSelection(scope, selectionKey, literature.items, items);
  const selectResults = (enabled: boolean): void => selectAll(enabled ? items.map(item => item.id) : []);
  const checkedItemsKey = checkedItems.map(item => item.id).join(':');
  const selectedDocuments = useMemo(() => literature.documentsStatus === 'ready'
    ? literature.documents.filter(document => document.libraryItemId === literature.selectedId) : undefined,
  [literature.documents, literature.documentsStatus, literature.selectedId]);

  const {canAsk, canRemove, copy, currentCopy, copyItem, menu, setMenu, menuActions, menuFocusRef, currentMenu, menuError,
    currentDelete, setDeleteTarget, deletion, confirmDelete, deleteNotice, currentIngestion, dropActive, dropHandlers, openMenu} =
    useLibraryListActions({literature, scope, isCurrent, onReadItem, items, removal, closeFilters: setFiltersOpen});
  const navigation = useLibraryKeyboardNav({literature, scope, focusKey, items, entryType, sort, statusGroup, removal, mountedRef});
  const {virtualize, tabStopId, setVirtualizerRef, setVisibleRange, onNavigationInterrupted, onItemsCommit, listBodyRef, undoRemoval, activeIndex, focusRow, selectedIndex} = navigation;
  const scrollPause = useScrollPause<HTMLDivElement>();
  const setListBody = useCallback((node: HTMLDivElement | null) => {
    listBodyRef.current = node;
    const cleanup = scrollPause(node);
    return () => {if (listBodyRef.current === node) listBodyRef.current = null; cleanup?.();};
  }, [listBodyRef, scrollPause]);
  // The actions wrap in the sidebar. Reserve scroll room without resizing the
  // virtual viewport or shifting rows when the first checkbox is selected.
  const observeActions = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      const body = listBodyRef.current;
      if (!body || !entry) return;
      const height = entry.borderBoxSize[0]?.blockSize ?? 0;
      body.style.setProperty('--library-actions-height', `${height}px`);
      if (height && body.contains(document.activeElement)) {
        document.activeElement?.closest('.library-row')?.scrollIntoView({block: 'nearest'});
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [listBodyRef]);
  const currentRef = useRef({literature, items, onOpenItem, onReadItem, removal, copyItem, setChecked, openMenu});
  currentRef.current = {literature, items, onOpenItem, onReadItem, removal, copyItem, setChecked, openMenu};
  // Idle rows receive one stable action object. Live scopes and data are read at
  // the moment of an action rather than captured by a previous render.
  const rowActions = useMemo<LibraryRowActions>(() => ({
    ...navigation.actions,
    open(id) {
      const current = currentRef.current;
      const previous = current.items.findIndex(item => item.id === current.literature.selectedId);
      const next = current.items.findIndex(item => item.id === id);
      const direction = previous < 0 || next < 0 || next === previous ? 0 : next > previous ? 1 : -1;
      if (current.onOpenItem) current.onOpenItem(id, direction); else current.literature.select(id);
    },
    read(id) {currentRef.current.onReadItem?.(id);},
    ask(item) {void currentRef.current.literature.askAssistantAboutItem?.(item);},
    copy(item) {currentRef.current.copyItem(item);},
    check(id, checked) {currentRef.current.setChecked(id, checked);},
    remove(papers) {currentRef.current.removal.remove(papers);},
    menu(item, target, point) {currentRef.current.openMenu(item, target, point);}
  }), [navigation.actions]);
  const unfilteredEmpty = literature.status === 'ready' && literature.items.length === 0 &&
    literature.query.trim().length === 0 && entryType === null && statusGroup === 'all' && !literature.includeArchived && !selecting;
  const noSearchMatches = literature.query.trim().length > 0 && literature.items.length === 0;
  const feedbackError = menuError ?? currentIngestion?.error ?? removal.error ?? (currentCopy ? copy.error : null) ?? (showActionError ? literature.action.error : null);
  const renderRow = (_index: number, item: ResearchLibraryItem): React.JSX.Element => <LibraryPaperRow item={item}
    selected={item.id === literature.selectedId} selecting={selecting} checked={checkedIds.has(item.id)}
    tabIndex={item.id === tabStopId ? 0 : -1} hasReader={onReadItem !== undefined} canAsk={canAsk && !literature.assistant?.pending}
    requested={requestedIds.has(item.id)} statusSource={literature.documentStatusSource}
    fallbackDocuments={item.id === literature.selectedId ? selectedDocuments : undefined} actions={rowActions}/>;

  return <div className="library-list" data-compact={compact} data-selecting={selecting} data-testid="literature-list"
    onScrollCapture={() => {if (menu !== null) setMenu(null);}}
    onKeyDown={event => {
      if (!selecting || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 || filtersOpen || currentMenu || currentDelete ||
        !(event.target instanceof Node) || !event.currentTarget.contains(event.target) || event.target === searchRef.current) return;
      event.preventDefault();
      toggleSelection();
      if (!listBodyRef.current?.contains(event.target)) filterRef.current?.focus({preventScroll: true});
    }}
    {...dropHandlers}>
    <LibraryToolbar empty={unfilteredEmpty} searchRef={searchRef} filterRef={filterRef}
      focusFirstResult={() => focusRow(0, () => document.activeElement === searchRef.current)}
      statusGroup={statusGroup} statusCounts={statusCounts} setStatusGroup={setStatusGroup} sort={sort} setSort={setSort}
      filtersOpen={filtersOpen} setFiltersOpen={setFiltersOpen} literature={literature} selecting={selecting}
      onToggleSelection={() => {toggleSelection(); setFiltersOpen(false);}}
      resultCount={items.length} selectedCount={checkedItems.length} onSelectAll={selectResults}
      writable={writable} onRequestImport={onRequestImport}/>
    <div ref={setListBody} className="library-list-body" data-testid="literature-list-body" role="group"
      aria-label="文献列表导航" tabIndex={-1} onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a' && items.length > 0) {
          event.preventDefault();
          selectResults(true);
          return;
        }
        if (event.target !== event.currentTarget && !(event.target instanceof HTMLInputElement && event.target.type === 'checkbox')) return;
        const next = event.key === 'ArrowDown' ? Math.min(items.length - 1, activeIndex + 1)
          : event.key === 'ArrowUp' ? Math.max(0, activeIndex - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null;
        if (next !== null) {event.preventDefault(); focusRow(next);}
      }}>
      <ListMotion regionRef={listBodyRef} scope={scope} ids={items.map(item => item.id)} selector="[data-library-row]" attribute="data-library-row">
      {literature.status === 'error' && items.length === 0 ? <EmptyState compact tone="error"
        title={literature.error ?? '读取文献库失败'} action={{label: '重新读取文献库', onClick: literature.reload}}/>
        : literature.status === 'loading' && literature.items.length === 0
          ? <LibraryLoading/>
          : unfilteredEmpty ? <div className="library-empty" data-testid="literature-empty">
            <div className="library-drop-zone" data-testid="literature-drop-zone">
              <DesktopIcon glyph={FilePlus}/><p>{writable ? '拖入 PDF 或粘贴 DOI' : '当前文献库为空'}</p>
            </div>
          </div>
            : items.length === 0 && literature.status === 'ready' ? <EmptyState compact icon={BookOpen}
              title={noSearchMatches ? '没有匹配的文献'
                : statusGroup !== 'all' ? `已加载的文献中没有「${STATUS_LABELS[statusGroup]}」的条目`
                : entryType !== null && literature.hasMore ? '已加载文献中没有当前分类'
                  : literature.query.trim().length > 0 ? '没有匹配的文献' : entryType !== null ? '当前分类没有文献' : '尚无文献'}
              action={!noSearchMatches && statusGroup !== 'all' ? {label: '清除状态筛选', onClick: clearStatus}
                : literature.query.trim().length > 0 ? {label: '清除搜索', onClick: clearSearch} : undefined}
              testId="literature-empty"/>
              : virtualize ? <LazyBoundary fallback={<p role="status" className="p-3 text-ink-muted">正在准备文献列表…</p>}>
                <LazyLibraryVirtualizedRows ref={setVirtualizerRef} items={items} initialIndex={Math.max(0, selectedIndex)}
                  navigationScope={JSON.stringify([literature.projectId, literature.selectedId, literature.query, literature.includeArchived, sort, entryType, statusGroup])}
                  onRangeChanged={setVisibleRange} onNavigationInterrupted={onNavigationInterrupted} renderRow={renderRow}/>
              </LazyBoundary> : <ul aria-label="文献列表" className="library-plain-list">
                {items.map((item, index) => <li key={item.id}>{renderRow(index, item)}</li>)}
              </ul>}
      <LibraryListCommit items={items} onCommit={onItemsCommit}/>
      </ListMotion>
    </div>
    {literature.status === 'ready' ? <div className="library-list-footer">
      <span data-testid="literature-count">已加载 <AnimatedCount value={literature.items.length}/> / <AnimatedCount value={literature.total ?? literature.items.length}/> 条</span>
      {entryType !== null ? <span>当前分类 {statusCounts.all.toLocaleString('zh-CN')} 条</span> : null}
      {statusGroup !== 'all' ? <button type="button" className="library-clear-status" data-testid="literature-clear-status"
        title="清除状态筛选" aria-label={`清除「${STATUS_LABELS[statusGroup]}」筛选`} onClick={clearStatus}>
        {STATUS_LABELS[statusGroup]} {items.length.toLocaleString('zh-CN')} 篇 <DesktopIcon glyph={X}/>
      </button> : null}
      {literature.includeArchived ? <span>含已归档</span> : null}
      {literature.hasMore ? <button type="button" className={formSecondaryButtonClass} data-testid="literature-load-more"
        disabled={literature.loadingMore || literature.refreshing} aria-busy={literature.loadingMore} onClick={literature.loadMore}>
        {literature.loadingMore ? '正在加载…' : literature.loadMoreError === null ? '加载更多' : '重试加载'}
      </button> : null}
    </div> : null}
    <div ref={observeActions} className="library-floating-actions">
      <AnimatePresence initial={false}>
      {selecting && checkedItems.length > 0 ? <LibraryPresence key="bulk"><BulkCitationActions key={checkedItemsKey} items={checkedItems}
        literature={literature} isCurrent={isCurrent} canRemove={canRemove} pendingRemoval={removal.pending}
        onRemove={() => removal.remove(checkedItems)} onClear={() => {
          clearSelection();
          listBodyRef.current?.focus({preventScroll: true});
        }}/></LibraryPresence> : null}
      {removal.undoCount > 0 ? <LibraryPresence key="undo"><div className="library-undo-toast" data-testid="literature-undo-toast" role="status">
        <span>已移除 {removal.undoCount.toLocaleString('zh-CN')} 篇</span>
        {writable ? <button type="button" onClick={event => undoRemoval(event.currentTarget)} disabled={removal.pending} data-testid="literature-undo">
          {removal.pending ? '正在恢复…' : '撤销'}
        </button> : null}
        <button type="button" onClick={removal.dismiss} aria-label="关闭撤销提示" className="library-icon-button"><DesktopIcon glyph={X}/></button>
      </div></LibraryPresence> : null}
      </AnimatePresence>
      {feedbackError === null || feedbackError === undefined ? null : <LibraryPresence key={feedbackError} event="error"><p role="alert" className="library-feedback-error">
        <DesktopIcon glyph={AlertCircle} className="ui-icon-first-line"/><span className="min-w-0">{feedbackError}</span>
      </p></LibraryPresence>}
      {literature.loadMoreError ? <p role="alert" className="library-feedback-error">{literature.loadMoreError}</p> : null}
      {literature.error && (literature.status === 'ready' || items.length > 0)
        ? <div data-testid="literature-refresh-error"><ErrorBar error={{level: 'page', message: literature.error, retry: literature.reload}}/></div> : null}
      {literature.documentStatusesError
        ? <div data-testid="literature-status-error"><ErrorBar error={{level: 'page', message: literature.documentStatusesError,
          retry: literature.reloadDocumentStatuses}}/></div> : null}
      {currentCopy && copy.copied ? <p className="library-ingestion-status" role="status">已复制引用键</p> : null}
      {deleteNotice?.scope === scope ? <p className="library-ingestion-status" role="status">{deleteNotice.message}</p> : null}
      {currentIngestion?.pending ? <p className="library-ingestion-status" role="status"><DesktopIcon glyph={Loader}/>正在导入 PDF / DOI…</p> : null}
    </div>
    {dropActive ? <div className="library-drop-overlay" data-testid="literature-drop-overlay" aria-hidden="true">
      <DesktopIcon glyph={FilePlus}/><span>松开以导入 PDF</span>
    </div> : null}
    <ContextMenu open={currentMenu !== null} onOpenChange={open => {if (!open) setMenu(null);}}
      label="文献操作" returnFocusRef={menuFocusRef}
      actions={menuActions} testId="literature-row-menu"/>
    <ConfirmDialog open={currentDelete !== null} title={currentDelete?.cleanupPending ? '文献文件仍待清理' : '永久删除文献'}
      message={currentDelete?.cleanupPending ? '文献已从文献库移除。剩余文件将自动重试清理，也可以立即重试。'
        : `永久删除“${currentDelete ? libraryItemTitle(currentDelete.item) : ''}”${currentDelete?.item.projectIds.length ? `及其在 ${currentDelete.item.projectIds.length} 个项目中的关联` : ''}？`}
      detail={currentDelete?.cleanupPending ? undefined : '此操作会清理 Roc 管理的全文、解析结果、索引、衍生 Wiki 内容及关联阅读笔记和批注，无法撤销。'}
      confirmLabel={currentDelete?.cleanupPending ? '重试清理' : '永久删除'} cancelLabel={currentDelete?.cleanupPending ? '关闭' : '取消'}
      tone={currentDelete?.cleanupPending ? 'default' : 'destructive'} pending={deletion.pending} error={deletion.error}
      onConfirm={confirmDelete} onCancel={() => setDeleteTarget(null)} testId="literature-delete-confirm"/>
  </div>;
}
