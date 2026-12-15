import {DesktopIcon} from '../shared/DesktopIcon';
import {startTransition, useId, type RefObject} from 'react';
import {FilePlus} from 'reicon-react/icons/FilePlus';
import {ListCheck} from 'reicon-react/icons/ListCheck';
import {Refresh} from 'reicon-react/icons/Refresh';
import {Search} from 'reicon-react/icons/Search';
import {Tuning} from 'reicon-react/icons/Tuning';
import {SegmentedControl} from '../shared/SegmentedControl';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {useImeGuard} from '../shared/hooks/use-ime-guard';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import type {LibraryStatusGroup} from './library-availability';
import type {LiteratureStore} from './use-literature-store';

export type LibrarySortOrder = 'updated' | 'year' | 'title';
type Props = {
  empty: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  filterRef: RefObject<HTMLButtonElement | null>;
  focusFirstResult: () => void;
  statusGroup: LibraryStatusGroup;
  statusCounts: Record<LibraryStatusGroup, number>;
  setStatusGroup: (value: LibraryStatusGroup) => void;
  sort: LibrarySortOrder;
  setSort: (value: LibrarySortOrder) => void;
  filtersOpen: boolean;
  setFiltersOpen: (value: boolean) => void;
  literature: LiteratureStore;
  selecting: boolean;
  onToggleSelection: () => void;
  resultCount: number;
  selectedCount: number;
  onSelectAll: (enabled: boolean) => void;
  writable: boolean;
  onRequestImport: () => void;
};

export const STATUS_LABELS: Record<LibraryStatusGroup, string> = {all: '全部', processing: '处理中', ready: '就绪', attention: '需处理'};
const STATUS_GROUPS: readonly LibraryStatusGroup[] = ['all', 'processing', 'ready', 'attention'];

export function LibraryToolbar({empty, searchRef, filterRef, focusFirstResult, statusGroup, statusCounts, setStatusGroup, sort, setSort,
  filtersOpen, setFiltersOpen, literature, selecting, onToggleSelection, resultCount, selectedCount, onSelectAll,
  writable, onRequestImport}: Props): React.JSX.Element {
  const ime = useImeGuard();
  const selectionLabel = `全选已加载结果中的 ${resultCount.toLocaleString('zh-CN')} 篇文献`;
  const selectionProps = {
    checked: resultCount > 0 && selectedCount === resultCount,
    disabled: resultCount === 0,
    ref: (node: HTMLInputElement | null) => {
      if (node) node.indeterminate = selectedCount > 0 && selectedCount < resultCount;
    }
  };
  return <div className="library-list-toolbar" data-testid="literature-list-toolbar" data-empty={empty}>
      {empty ? null : <>
        {selecting ? <label className="library-select-all" title={selectionLabel}>
          <input type="checkbox" data-testid="literature-select-all" aria-label={selectionLabel} {...selectionProps}
            onChange={event => onSelectAll(event.target.checked)}/>
        </label> : null}
        <div className="library-state-track">
          <LibraryStatusSegments value={statusGroup} counts={statusCounts} onChange={next => startTransition(() => setStatusGroup(next))}/>
        </div>
        <div className="library-search-row">
          <label className="library-search">
            <DesktopIcon glyph={Search}/>
            <input ref={searchRef} type="search" value={literature.query} aria-label="搜索文献" placeholder={selecting ? '搜索' : '搜索文献'}
              data-testid="literature-search" enterKeyHint="search"
              onChange={event => literature.setQuery(event.target.value)}
              onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
              onKeyDown={event => {
                if (event.defaultPrevented || ime.shouldIgnoreKeyDown(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                if (event.key === 'Escape' && literature.query) {
                  event.preventDefault();
                  literature.setQuery('');
                } else if (event.key === 'ArrowDown' && literature.status === 'ready' && resultCount > 0) {
                  event.preventDefault();
                  focusFirstResult();
                }
              }}/>
          </label>
          <AnchoredPopover open={filtersOpen} onOpenChange={setFiltersOpen} label="文献筛选"
            testId="literature-filter-popover" renderTrigger={props => <button {...props} type="button"
              ref={node => {props.ref(node); filterRef.current = node;}}
              className="library-icon-button" aria-label="文献筛选" title="文献筛选"
              aria-pressed={literature.includeArchived || statusGroup !== 'all'} data-testid="literature-filter-toggle">
              <DesktopIcon glyph={Tuning}/>
            </button>}>
            <div className="library-filter-options">
              <div className="library-state-filter">
                <span className="library-filter-label">已加载文献状态</span>
                <LibraryStatusSegments value={statusGroup} counts={statusCounts} onChange={next => startTransition(() => setStatusGroup(next))} inFilter/>
              </div>
              <div className="library-filter-field"><span>已加载结果排序</span>
                <SegmentedControl ariaLabel="已加载结果排序" value={sort} onChange={next => startTransition(() => setSort(next))}
                  testId="literature-sort" size="compact" options={[
                    {value: 'updated', label: '最近更新'}, {value: 'year', label: '发表年份'}, {value: 'title', label: '文献题名'}
                  ]}/>
              </div>
              <label className="library-filter-option">
                <input type="checkbox" checked={literature.includeArchived}
                  onChange={event => literature.setIncludeArchived(event.target.checked)} data-testid="literature-archived-toggle"/>
                显示已归档
              </label>
              <button type="button" className="library-filter-command" aria-pressed={selecting}
                data-testid="literature-multiselect" onClick={() => {
                  onToggleSelection();
                }}><DesktopIcon glyph={ListCheck}/>{selecting ? '结束多选' : '多选文献'}</button>
              {selecting ? <label className="library-filter-option">
                <input type="checkbox" {...selectionProps}
                  onChange={event => onSelectAll(event.target.checked)}/>
                选择已加载结果
              </label> : null}
              <button type="button" onClick={() => {literature.reload(); literature.reloadDocumentStatuses?.();}} className="library-filter-command"
                aria-label="重新读取文献库" data-testid="literature-refresh"
                disabled={literature.status === 'loading' || literature.refreshing} aria-busy={literature.status === 'loading' || literature.refreshing}>
                <DesktopIcon glyph={Refresh}/>重新读取文献库
              </button>
            </div>
          </AnchoredPopover>
        </div>
      </>}
      {selecting ? <button type="button" className="library-selection-done" title="结束多选" aria-label="结束多选"
        data-testid="literature-selection-done" onClick={() => {
          onToggleSelection();
          filterRef.current?.focus({preventScroll: true});
        }}>完成</button> : writable ? <button type="button" onClick={onRequestImport} className="library-import-button"
        aria-label="导入文献" title="导入文献" data-testid="literature-import-open">
        <DesktopIcon glyph={FilePlus}/><span>导入</span>
      </button> : null}
    </div>;
}

function LibraryStatusSegments({value, counts, onChange, inFilter = false}: {
  value: LibraryStatusGroup;
  counts: Record<LibraryStatusGroup, number>;
  onChange: (value: LibraryStatusGroup) => void;
  inFilter?: boolean;
}): React.JSX.Element {
  const indicatorId = useId();
  const groups = STATUS_GROUPS.filter(group => group === 'all' || group === value || counts[group] > 0);
  return <div className="library-status-segments" role="radiogroup" aria-label="已加载文献状态">
    {groups.map(group => <button key={group} type="button" role="radio" aria-checked={value === group}
      tabIndex={value === group ? 0 : -1}
      data-testid={`literature-status-${inFilter ? 'filter-' : ''}${group}`} title={`${STATUS_LABELS[group]} ${counts[group].toLocaleString('zh-CN')} 篇`}
      onClick={() => onChange(group)} onKeyDown={event => {
        const index = groups.indexOf(group);
        const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index + 1) % groups.length
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index + groups.length - 1) % groups.length : null;
        if (next === null) return;
        event.preventDefault(); onChange(groups[next]!);
        const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
        buttons?.[next]?.focus();
      }}>{value === group ? <SelectionIndicator layoutId={`library-status-${indicatorId}`}
        className="library-status-indicator" testId={`literature-status-indicator-${inFilter ? 'filter' : 'toolbar'}`}/> : null}
        <span className="library-status-label">{STATUS_LABELS[group]}</span></button>)}
  </div>;
}
