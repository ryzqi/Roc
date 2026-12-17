import {useVisiblePolling} from '../shared/view-activity';
import {useCallback, useEffect, useReducer, useRef} from 'react';

import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';

import type {WikiAssistantRequest, WikiPage, WikiSection} from '../../shared/schemas/research-wiki-pages';

import {useLiteratureEditor} from './literature-editor-guard';

export function useWikiPageEditor({client, projectId, pageId, writable, onEditing, onChanged, onAskAssistant}: {
  client: RocClient; projectId: string; pageId: string; writable: boolean;
  onEditing: (value: boolean) => void; onChanged: () => void; onAskAssistant?: (prompt: string) => void;
}) {
  const page = useAsyncResource(`wiki-page:${projectId}:${pageId}`, () => client.api.research.readWiki({projectId, pageId}), {label: '读取 Wiki 草稿'});
  type EditorState = {edit: {section: WikiSection; page: WikiPage} | null; sectionOffset: number; historyOpen: boolean; historyPending: boolean};
  const [{edit, sectionOffset, historyOpen, historyPending}, update] = useReducer(
    (state: EditorState, reduce: (state: EditorState) => Partial<EditorState>) => ({...state, ...reduce(state)}),
    {edit: null, sectionOffset: 0, historyOpen: false, historyPending: false}
  );
  const setEdit = (edit: EditorState['edit']): void => update(() => ({edit}));
  const setSectionOffset = (change: (offset: number) => number): void =>
    update(state => ({sectionOffset: change(state.sectionOffset)}));
  const setHistoryOpen = (change: (open: boolean) => boolean): void =>
    update(state => ({historyOpen: change(state.historyOpen)}));
  const compiling = useRef(false), historyBusy = useRef(false), mounted = useRef(true);
  const compile = useAsyncAction((expectedRevision: number) => client.api.research.compileWiki({projectId, pageId, expectedRevision}), {label: '重新编译 Wiki'});
  const retryPaper = useAsyncAction(() => client.api.research.retryWikiPaper({projectId, pageId}), {label: '生成论文卡片'});
  const synthesize = useAsyncAction((data: WikiPage, sectionId: string) => client.api.research.resynthesizeWiki({
    projectId, pageId, expectedRevision: data.page.revision, expectedBasisDigest: data.basisDigest, sectionIds: [sectionId]
  }), {label: '更新助手章节'});
  const prepareAssistant = useAsyncAction((request: WikiAssistantRequest) =>
    client.api.research.prepareWikiAssistant(request), {label: '核对助手操作上下文'});
  const editor = useLiteratureEditor({label: 'Wiki 修订操作', dirty: () => false,
    busy: () => compiling.current || historyBusy.current, discard: () => {}});
  const pending = compile.pending || retryPaper.pending || synthesize.pending || prepareAssistant.pending || historyPending, locked = edit !== null || pending;
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  useEffect(() => {onEditing(locked); return () => onEditing(false);}, [locked, onEditing]);
  const onHistoryPending = useCallback((value: boolean): void => {
    historyBusy.current = value; update(() => ({historyPending: value}));
    onEditing(edit !== null || compiling.current || value); editor.notify();
  }, [edit, editor, onEditing]);
  const mutate = async (work: () => Promise<{ok: boolean}>): Promise<void> => {
    if (!writable || edit !== null || editor.busy()) return;
    compiling.current = true; onEditing(true); editor.notify();
    try {
      const result = await work();
      if (!mounted.current || !result.ok) return;
      page.reload(); onChanged();
    } finally {
      compiling.current = false;
      if (mounted.current) {onEditing(edit !== null || historyBusy.current); editor.notify();}
    }
  };
  const handoff = async (request: WikiAssistantRequest): Promise<void> => {
    if (!onAskAssistant || edit !== null || editor.busy() || page.status !== 'ready' ||
      (!writable && request.action !== 'read_evidence')) return;
    compiling.current = true; onEditing(true); editor.notify();
    try {
      const result = await prepareAssistant.run(request);
      if (mounted.current && result.ok) onAskAssistant(result.data.prompt);
    } finally {
      compiling.current = false;
      if (mounted.current) {onEditing(edit !== null || historyBusy.current); editor.notify();}
    }
  };
  useVisiblePolling(page.reload, 3000, !locked);
  return {
    page, edit, setEdit, sectionOffset, setSectionOffset, historyOpen, setHistoryOpen, compile,
    retryPaper, synthesize, prepareAssistant, handoff, editor, pending, locked, onHistoryPending, mutate
  };
}
