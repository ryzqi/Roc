import {DesktopIcon} from '../shared/DesktopIcon';
import {useCallback, useEffect, useRef, useState, type HTMLAttributes} from 'react';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {Sparkles} from 'reicon-react/icons/Sparkles';
import {Trash2} from 'reicon-react/icons/Trash2';
import {LinkBroken} from 'reicon-react/icons/LinkBroken';
import type {ResearchLibraryItem} from '../../shared/types';
import {usePreventCanvasEviction} from '../app/canvas-retention-scope';
import {useCopyFeedback} from '../shared/hooks/use-copy-feedback';
import {runIpcAction} from '../app/loaded-state';
import {useAsyncAction} from '../app/use-async-resource';
import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';
import type {ContextMenuAction} from '../shell/ContextMenu';
import type {ListScope} from './use-library-keyboard-nav';
import type {LiteratureStore} from './use-literature-store';
import type {useLibraryRemoval} from './use-library-removal';

type RowMenu = {scope: ListScope; item: ResearchLibraryItem};
type IngestionState = {scope: ListScope; pending: boolean; error: string | null};
type DeleteTarget = {scope: ListScope; item: ResearchLibraryItem; cleanupPending: boolean};

export function useLibraryListScope(literature: LiteratureStore, override?: boolean) {
  const writable = (override ?? true) && (literature.writable ?? true);
  const scopeRef = useRef<ListScope>({client: literature.client, projectId: literature.projectId, writable});
  if (scopeRef.current.client !== literature.client || scopeRef.current.projectId !== literature.projectId || scopeRef.current.writable !== writable) {
    scopeRef.current = {client: literature.client, projectId: literature.projectId, writable};
  }
  const scope = scopeRef.current;
  const mountedRef = useRef(false);
  useEffect(() => {mountedRef.current = true; return () => {mountedRef.current = false;};}, []);
  const isCurrent = useCallback(() => mountedRef.current && scopeRef.current === scope, [scope]);
  return {scope, writable, mountedRef, isCurrent};
}

export function useLibraryListActions({literature, scope, isCurrent, onReadItem, items, removal, closeFilters: setFiltersOpen}: {
  literature: LiteratureStore;
  scope: ListScope;
  isCurrent: () => boolean;
  onReadItem: ((id: string) => void) | undefined;
  items: readonly ResearchLibraryItem[];
  removal: ReturnType<typeof useLibraryRemoval>;
  closeFilters: (open: boolean) => void;
}) {
  const {writable} = scope;
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteNotice, setDeleteNotice] = useState<{scope: ListScope; message: string} | null>(null);
  const deletionBusy = useRef(false);
  const deletionOpenFrame = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (deletionOpenFrame.current !== undefined) cancelAnimationFrame(deletionOpenFrame.current);
    deletionOpenFrame.current = undefined;
  }, [scope]);
  const currentDelete = deleteTarget?.scope === scope ? deleteTarget : null;
  const deletion = useAsyncAction((target: DeleteTarget) => target.scope.client.api.research.deleteLibraryItem({
    id: target.item.id, expectedRevision: target.item.revision
  }), {label: '永久删除文献'});
  const confirmDelete = async (): Promise<void> => {
    if (currentDelete === null || !isCurrent() || !writable || deletionBusy.current) return;
    deletionBusy.current = true;
    try {
      const result = await deletion.run(currentDelete);
      if (!result.ok || !isCurrent()) return;
      literature.forgetDeletedItems([currentDelete.item.id]);
      if (result.data.cleanupPending) setDeleteTarget({...currentDelete, cleanupPending: true});
      else {
        setDeleteTarget(null);
        setDeleteNotice({scope, message: result.data.preservedFiles === 0 ? '文献已永久删除。'
          : `文献已删除，保留了 ${result.data.preservedFiles} 个已被修改或无法确认归 Roc 所有的文件。`});
      }
    } finally {deletionBusy.current = false;}
  };
  const copy = useCopyFeedback();
  const [copyReceipt, setCopyReceipt] = useState<{scope: ListScope; id: string; key: string} | null>(null);
  const copyItem = (item: ResearchLibraryItem): void => {
    if (!isCurrent()) return;
    setCopyReceipt({scope, id: item.id, key: item.bibliography.citationKey});
    void copy.copy(item.bibliography.citationKey);
  };
  const currentCopy = copyReceipt?.scope === scope && literature.items.some(item =>
    item.id === copyReceipt.id && item.bibliography.citationKey === copyReceipt.key);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const ingestionBusy = useRef<ListScope | null>(null);
  const [ingestion, setIngestion] = useState<IngestionState | null>(null);
  useEffect(() => {
    setFiltersOpen(false); setMenu(null); setDropActive(false);
  }, [scope, setFiltersOpen]);
  useEffect(() => {
    if (menu !== null && !items.some(item => item.id === menu.item.id)) setMenu(null);
  }, [items, menu]);

  const canAsk = writable && literature.projectId !== null && typeof literature.askAssistantAboutItem === 'function';
  const canRemove = writable && literature.projectId !== null && typeof literature.linkItem === 'function';
  const currentMenu = menu?.scope === scope ? menu : null;
  const actionsFor = (item: ResearchLibraryItem): ContextMenuAction[] => [
    {id: 'read', label: '阅读文献', icon: <DesktopIcon glyph={BookOpen}/>, shortcut: 'Enter',
      disabled: onReadItem === undefined, onSelect: () => {if (isCurrent()) onReadItem?.(item.id);}},
    {id: 'copy', label: '复制引用键', icon: <CopyFeedbackIcon
      key={JSON.stringify([item.id, item.bibliography.citationKey])}
      copied={Boolean(currentCopy && copy.copied && copyReceipt?.id === item.id
        && copyReceipt.key === item.bibliography.citationKey)}/>, shortcut: 'C',
      onSelect: () => copyItem(item)},
    {id: 'ask', label: '问 AI', icon: <DesktopIcon glyph={Sparkles}/>, shortcut: 'A', disabled: !canAsk || literature.assistant?.pending,
      onSelect: () => {if (isCurrent()) void literature.askAssistantAboutItem(item);}},
    ...(canRemove ? [{id: 'remove', label: '从当前项目移除', icon: <DesktopIcon glyph={LinkBroken}/>, danger: true,
      disabled: removal.pending || !item.projectIds.includes(literature.projectId!),
      onSelect: () => {if (isCurrent()) removal.remove([item]);}}] : []),
    ...(writable ? [{id: 'delete', label: '永久删除文献', icon: <DesktopIcon glyph={Trash2}/>, danger: true,
      disabled: deletion.pending || removal.pending,
      onSelect: () => {
        if (!isCurrent() || deletionBusy.current || deletionOpenFrame.current !== undefined) return;
        deletion.reset(); setDeleteNotice(null);
        // The closing menu returns focus in a microtask. Open the modal after
        // that handoff so cancel owns focus and its opener is the stable row.
        deletionOpenFrame.current = requestAnimationFrame(() => {
          deletionOpenFrame.current = undefined;
          if (isCurrent() && currentRow(item)) setDeleteTarget({scope, item, cleanupPending: false});
        });
      }}] : [])
  ];
  const latest = useRef({items, actionsFor});
  latest.current = {items, actionsFor};
  const currentRow = (item: ResearchLibraryItem) => latest.current.items.find(row => row.id === item.id && row.revision === item.revision);
  const menuActions = currentMenu ? actionsFor(currentMenu.item) : [];
  const menuRequest = useRef(0);
  const [menuError, setMenuError] = useState<{scope: ListScope; message: string} | null>(null);
  const ingestFiles = async (files: File[]): Promise<void> => {
    if (!isCurrent() || !writable || literature.projectId === null || ingestionBusy.current === scope) return;
    const pdfs = files.filter(file => /\.pdf$/iu.test(file.name));
    if (pdfs.length === 0) {setIngestion({scope, pending: false, error: '请拖入 PDF 文件。'}); return;}
    ingestionBusy.current = scope; setIngestion({scope, pending: true, error: null});
    try {
      let error: string | null = null;
      for (const file of pdfs) {
        if (!isCurrent()) return;
        const result = await literature.addDroppedPdf(file);
        if (!isCurrent()) return;
        if (!result.ok) error = result.message;
      }
      if (isCurrent()) setIngestion({scope, pending: false, error});
    } catch (caught) {
      if (isCurrent()) setIngestion({scope, pending: false, error: caught instanceof Error ? caught.message : '导入 PDF 失败。'});
    } finally {if (ingestionBusy.current === scope) ingestionBusy.current = null;}
  };
  const currentIngestion = ingestion?.scope === scope ? ingestion : null;
  usePreventCanvasEviction(deletion.pending || removal.pending || currentIngestion?.pending === true);

  const openMenu = (item: ResearchLibraryItem, target: HTMLElement, point?: {x: number; y: number}): void => {
    const request = ++menuRequest.current;
    setMenuError(null);
    setFiltersOpen(false);
    if (!point) {
      menuFocusRef.current = target;
      setMenu({scope, item});
      return;
    }
    setMenu(null);
    target.focus({preventScroll: true});
    const menuItems = actionsFor(item).map(({id, label, disabled}) => ({id, label, enabled: !disabled}));
    void runIpcAction(() => scope.client.api.window.showContextMenu({items: menuItems, ...point})).then(result => {
      if (!isCurrent() || request !== menuRequest.current) return;
      const row = currentRow(item);
      if (!row) return;
      if (!result.ok) {
        setMenuError({scope, message: result.error});
        return;
      }
      const action = latest.current.actionsFor(row).find(candidate => candidate.id === result.data);
      if (action && !action.disabled) action.onSelect();
    });
  };

  const dropHandlers: HTMLAttributes<HTMLDivElement> = {
    onDragEnter: event => {
      if (!event.dataTransfer.types.includes('Files') || !writable || literature.projectId === null) return;
      event.preventDefault(); setDropActive(true);
    },
    onDragOver: event => {
      if (!event.dataTransfer.types.includes('Files') || !writable || literature.projectId === null) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      // External file drags can report no relatedTarget while crossing a child.
      // Only the list boundary ends the drop affordance.
      if (event.relatedTarget === null) {
        // ROC-005: Compare this drag event's viewport coordinates with the live drop boundary, including intervening scrolling.
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX >= bounds.left && event.clientX < bounds.right &&
          event.clientY >= bounds.top && event.clientY < bounds.bottom) return;
      }
      setDropActive(false);
    },
    onDrop: event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); setDropActive(false);
      void ingestFiles(Array.from(event.dataTransfer.files));
    },
    onPaste: event => {
      if (!writable || literature.projectId === null || ingestionBusy.current === scope ||
        (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]'))) return;
      const match = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+)$/iu.exec(event.clipboardData.getData('text/plain').trim());
      if (match === null) return;
      event.preventDefault(); ingestionBusy.current = scope; setIngestion({scope, pending: true, error: null});
      void literature.importDoi(match[1]!).then(result => {
        if (isCurrent()) setIngestion({scope, pending: false, error: result.ok ? null : result.message});
      }).catch((caught: unknown) => {
        if (isCurrent()) setIngestion({scope, pending: false, error: caught instanceof Error ? caught.message : 'DOI 导入失败。'});
      }).finally(() => {if (ingestionBusy.current === scope) ingestionBusy.current = null;});
    },
  };
  return {canAsk, canRemove, copy, currentCopy, copyItem, menu, setMenu, menuActions, menuFocusRef, currentMenu, menuError: menuError?.scope === scope ? menuError.message : null,
    currentDelete, setDeleteTarget, deletion, confirmDelete, deleteNotice, currentIngestion, dropActive, dropHandlers, openMenu};
}
