import {useCallback, useEffect, useMemo, useRef, useState, type RefObject} from 'react';
import type {ResearchLibraryItem} from '../../shared/types';
import type {LibraryVirtualizedRowsHandle} from './LibraryVirtualizedRows';
import type {LibraryRowActions} from './LibraryPaperRow';
import type {LibrarySortOrder} from './LibraryToolbar';
import type {LibraryStatusGroup} from './library-availability';
import type {LiteratureStore} from './use-literature-store';
import type {useLibraryRemoval} from './use-library-removal';

export type ListScope = {client: LiteratureStore['client']; projectId: string | null; writable: boolean};
type UndoFocus = {
  scope: ListScope;
  key: string;
  trigger: HTMLButtonElement;
  restoredIds: readonly string[] | null;
  started: boolean;
};
const VIRTUALIZE_THRESHOLD = 60;

export function useLibraryKeyboardNav({literature, scope, focusKey, items, entryType, sort, statusGroup, removal, mountedRef}: {
  literature: LiteratureStore;
  scope: ListScope;
  focusKey: string;
  items: readonly ResearchLibraryItem[];
  entryType: string | null;
  sort: LibrarySortOrder;
  statusGroup: LibraryStatusGroup;
  removal: ReturnType<typeof useLibraryRemoval>;
  mountedRef: RefObject<boolean>;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(literature.selectedId);
  const [visibleRange, setVisibleRange] = useState({startIndex: 0, endIndex: 0});
  const [virtualizerReady, setVirtualizerReady] = useState(false);
  const [committedItems, onItemsCommit] = useState(items);
  const listBodyRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const virtualizerRef = useRef<LibraryVirtualizedRowsHandle | null>(null);
  const pendingFocusId = useRef<string | null>(null);
  const undoFocusRef = useRef<UndoFocus | null>(null);
  const [undoFocusVersion, setUndoFocusVersion] = useState(0);
  const lastScrolledSelection = useRef<string | null>(null);
  useEffect(() => {setFocusedId(literature.selectedId);}, [scope, literature.selectedId]);
  const virtualize = items.length > VIRTUALIZE_THRESHOLD;
  const selectedIndex = useMemo(() => items.findIndex(item => item.id === literature.selectedId), [items, literature.selectedId]);
  const activeIndex = useMemo(() => {
    const index = items.findIndex(item => item.id === focusedId);
    return index < 0 ? (items.length === 0 ? -1 : Math.max(0, selectedIndex)) : index;
  }, [items, focusedId, selectedIndex]);
  const tabStopId = virtualize && (activeIndex < visibleRange.startIndex || activeIndex > visibleRange.endIndex)
    ? items[visibleRange.startIndex]?.id : items[activeIndex]?.id;
  const setVirtualizerRef = useCallback((handle: LibraryVirtualizedRowsHandle | null): void => {
    virtualizerRef.current = handle; setVirtualizerReady(handle !== null);
  }, []);
  const onNavigationInterrupted = useCallback((): void => {
    const ownedFocus = pendingFocusId.current !== null;
    pendingFocusId.current = null;
    if (undoFocusRef.current?.started) undoFocusRef.current = null;
    if (ownedFocus && document.activeElement === document.body) listBodyRef.current?.focus({preventScroll: true});
  }, []);
  useEffect(() => {
    // Membership changes commit after the old frame has been captured. Wait for
    // the rows and Virtuoso's new data before issuing any scroll/focus request.
    if (committedItems !== items) return;
    if (selectedIndex < 0) {lastScrolledSelection.current = null; return;}
    const key = JSON.stringify([literature.projectId, literature.selectedId, literature.query, sort, entryType, statusGroup, virtualize, virtualizerReady]);
    if (lastScrolledSelection.current === key) return;
    lastScrolledSelection.current = key;
    if (virtualize) virtualizerRef.current?.scrollIntoView({index: selectedIndex, behavior: 'auto'});
    else rowRefs.current.get(literature.selectedId!)?.scrollIntoView({block: 'nearest'});
  }, [committedItems, items, selectedIndex, literature.projectId, literature.selectedId, literature.query, sort, entryType, statusGroup, virtualize, virtualizerReady]);

  const currentRef = useRef({literature, scope, focusKey, items, virtualize, removal});
  currentRef.current = {literature, scope, focusKey, items, virtualize, removal};
  const focusRow = useCallback((index: number, ownsFocus?: () => boolean): void => {
    const current = currentRef.current;
    const item = current.items[index];
    if (item === undefined) return;
    setFocusedId(item.id); pendingFocusId.current = item.id;
    const focusMountedRow = (): void => {
      if (pendingFocusId.current !== item.id || currentRef.current.scope !== current.scope) return;
      if (ownsFocus !== undefined && !ownsFocus()) {pendingFocusId.current = null; return;}
      const row = rowRefs.current.get(item.id);
      if (row === undefined) return;
      pendingFocusId.current = null;
      if (current.virtualize) {
        // Virtuoso measures offsetHeight as an integer. A fractional viewport can
        // still clip its end-aligned row, and native nearest scrolling rounds it
        // away. Correct the physical boundary once while navigation owns focus.
        const scroller = row.closest<HTMLElement>('.library-virtual-list');
        if (scroller !== null) {
          // ROC-005: Measure the fractional viewport edge at focus handoff; ResizeObserver has no viewport position.
          const viewport = scroller.getBoundingClientRect();
          // ROC-005: Measure the mounted row in the same frame to correct clipping before moving keyboard focus.
          const bounds = row.getBoundingClientRect();
          if (bounds.top < viewport.top) scroller.scrollTop += Math.floor(bounds.top - viewport.top);
          else if (bounds.bottom > viewport.bottom) scroller.scrollTop += Math.ceil(bounds.bottom - viewport.bottom);
        }
      }
      row.focus({preventScroll: true});
      if (!current.virtualize) row.scrollIntoView({block: 'nearest'});
    };
    if (current.virtualize) virtualizerRef.current?.scrollIntoView({index, behavior: 'auto',
      done: () => {requestAnimationFrame(focusMountedRow);}});
    else focusMountedRow();
  }, []);
  const ownsUndoFocus = useCallback((request: UndoFocus): boolean => {
    const current = currentRef.current;
    return mountedRef.current && undoFocusRef.current === request && current.scope === request.scope &&
      current.focusKey === request.key &&
      (document.activeElement === request.trigger || document.activeElement === document.body);
  }, [mountedRef]);
  useEffect(() => {
    const releaseFocus = (event: Event): void => {
      const request = undoFocusRef.current;
      if (request === null || event.target === request.trigger ||
        (event.type === 'focusin' && event.target === document.body)) return;
      undoFocusRef.current = null;
      if (request.started) pendingFocusId.current = null;
    };
    // A disabled/disappearing Undo button can leave focus on body. A subsequent
    // user click, scroll or focus change cancels that ownership before RPCs finish.
    document.addEventListener('focusin', releaseFocus);
    document.addEventListener('pointerdown', releaseFocus, true);
    document.addEventListener('wheel', releaseFocus, {capture: true, passive: true});
    return () => {
      undoFocusRef.current = null;
      document.removeEventListener('focusin', releaseFocus);
      document.removeEventListener('pointerdown', releaseFocus, true);
      document.removeEventListener('wheel', releaseFocus, true);
    };
  }, []);
  const undoRemoval = useCallback((trigger: HTMLButtonElement): void => {
    const current = currentRef.current;
    const request: UndoFocus | null = document.activeElement === trigger
      ? {scope: current.scope, key: current.focusKey, trigger, restoredIds: null, started: false} : null;
    undoFocusRef.current = request;
    void current.removal.undo().then(restoredIds => {
      if (request === null || !ownsUndoFocus(request)) return;
      request.restoredIds = restoredIds;
      setUndoFocusVersion(version => version + 1);
    });
  }, [ownsUndoFocus]);
  useEffect(() => {
    const request = undoFocusRef.current;
    if (request === null) return;
    if (!ownsUndoFocus(request) || request.restoredIds?.length === 0) {
      undoFocusRef.current = null;
      if (request.started) pendingFocusId.current = null;
      return;
    }
    if (request.started || request.restoredIds === null || committedItems !== items) return;
    const restored = new Set(request.restoredIds);
    const index = items.findIndex(item => restored.has(item.id));
    if (index < 0 || (virtualize && !virtualizerReady)) return;
    request.started = true;
    focusRow(index, () => ownsUndoFocus(request));
  }, [committedItems, items, scope, focusKey, undoFocusVersion, virtualize, virtualizerReady, focusRow, ownsUndoFocus]);
  const actions = useMemo<Pick<LibraryRowActions, 'register' | 'focus' | 'navigate'>>(() => ({
    register(id, element) {
      if (element !== null) {rowRefs.current.set(id, element); return;}
      const row = rowRefs.current.get(id);
      if (row?.parentElement?.contains(document.activeElement) && pendingFocusId.current === null) {
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) listBodyRef.current?.focus({preventScroll: true});
        });
      }
      rowRefs.current.delete(id);
    },
    focus: setFocusedId,
    navigate(id, key) {
      const list = currentRef.current.items;
      const index = list.findIndex(item => item.id === id);
      const next = key === 'ArrowDown' ? Math.min(list.length - 1, index + 1)
        : key === 'ArrowUp' ? Math.max(0, index - 1) : key === 'Home' ? 0 : key === 'End' ? list.length - 1 : null;
      if (next === null) return false;
      focusRow(next); return true;
    }
  }), [focusRow]);
  return {actions, virtualize, virtualizerReady, tabStopId, setVirtualizerRef, setVisibleRange, onNavigationInterrupted, onItemsCommit, listBodyRef, undoRemoval, activeIndex, focusRow, selectedIndex};
}
