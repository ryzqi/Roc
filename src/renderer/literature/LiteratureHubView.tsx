import {DesktopIcon} from '../shared/DesktopIcon';
import {SelectMenu} from '../shared/SelectMenu';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { LazyBoundary, retryableLazy } from '../shell/LazyBoundary';
import {AlertCircle} from 'reicon-react/icons/AlertCircle';
import {ArrowLeft} from 'reicon-react/icons/ArrowLeft';
import {NoteText} from 'reicon-react/icons/NoteText';
import {Radar} from 'reicon-react/icons/Radar';
import {Bell} from 'reicon-react/icons/Bell';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {Database} from 'reicon-react/icons/Database';
import {Layers} from 'reicon-react/icons/Layers';
import {Loader} from 'reicon-react/icons/Loader';
import {SidebarLeft} from 'reicon-react/icons/SidebarLeft';
import {SidebarRight} from 'reicon-react/icons/SidebarRight';
import {Plus} from 'reicon-react/icons/Plus';
import {Search} from 'reicon-react/icons/Search';
import {Share} from 'reicon-react/icons/Share';
import { ViewActivity, useViewActive } from '../shared/view-activity';
import { useWorkspaceScope } from '../app/workspace-scope';
import { EmptyState } from '../shell/EmptyState';
import { ErrorBar } from '../shell/ErrorBar';
import { ImportDialog } from './ImportDialog';
import { LibraryList } from './LibraryList';
import { PaperReader } from './PaperReader';
import { RagStudio, type RagStudioProps } from './RagStudio';
import type {OpenLiteratureKnowledge} from './ResourceStatus';
import { workspaceForSubView, type ImportTabRequest, type LiteratureSubView, type LiteratureWorkspace } from './hub-route';
import type { ViewProps } from '../app/view-registry';
import { useLiterature } from './literature-scope';
import { useLiteratureImportActions } from './use-literature-import-actions';
import { libraryItemTitle } from './format';
import {LiteratureProcessingPanel} from './LiteratureProcessingPanel';
import {LibraryInspector} from './LibraryInspector';
import {InspectorPane} from '../shell/InspectorPane';
import {useSharedNavigation, type NavigationElements} from '../shared/use-shared-navigation';
import './library-hub.css';

/**
 * One retained literature host with local tabs grouped under discovery, library and knowledge.
 * Reading surfaces share the shell library selection. Project monitors load their module and
 * authoritative receipts on first visit; unsaved or uncertain commands lock tab navigation.
 */

type SubViewId = LiteratureSubView;
const DiscoverySearch = retryableLazy(() => import('./DiscoverySearch'));
const ReadingNotesPanel = retryableLazy(() => import('./ReadingNotesPanel'));
const AcademicRadarPanel = retryableLazy(() => import('./AcademicRadarPanel'));
const MonitorsPanel = retryableLazy(() => import('./MonitorsPanel'));
const WikiWorkspace = retryableLazy(async () => ({default: (await import('./WikiWorkspace')).WikiWorkspace}));
const KnowledgeGraphView = retryableLazy(async () => ({default: (await import('./KnowledgeGraphView')).KnowledgeGraphView}));

const SUB_VIEWS: Array<{ id: SubViewId; label: string; icon: typeof BookOpen }> = [
  { id: 'search', label: '学术搜索', icon: Search },
  { id: 'reader', label: '文献库', icon: BookOpen },
  { id: 'notes', label: '笔记', icon: NoteText },
  { id: 'radar', label: '推荐与趋势', icon: Radar },
  { id: 'rag', label: '问答', icon: Database },
  { id: 'wiki', label: '知识页', icon: Layers },
  { id: 'monitors', label: '已保存追踪', icon: Bell }
];

const SUB_TAB_BASE =
  'literature-tab relative isolate transition-colors ui-motion-fast';

export function LiteratureHubView({ view }: ViewProps): React.JSX.Element {
  const store = useLiterature();
  const hubActive = useViewActive();
  const scope = useWorkspaceScope();
  const workspace: LiteratureWorkspace = view === 'discover' || view === 'knowledge' ? view : 'library';
  const [selectedViews, setSelectedViews] = useState<Record<LiteratureWorkspace, SubViewId>>({
    discover: 'search', library: 'reader', knowledge: 'rag'
  });
  const subView = selectedViews[workspace];
  const selectedTab = subView === 'graph' ? 'wiki' : subView;
  const subViews = SUB_VIEWS.filter(entry => workspaceForSubView(entry.id) === workspace);
  const [visited, setVisited] = useState<ReadonlySet<SubViewId>>(() => new Set([subView]));
  useEffect(() => {
    setVisited(current => current.has(subView) ? current : new Set([...current, subView]));
  }, [subView]);
  const [returnToSearch, setReturnToSearch] = useState(false);
  const [readerFocusRequestId, setReaderFocusRequestId] = useState(0);
  const [indexRequest, setIndexRequest] = useState<RagStudioProps['indexRequest']>();
  const [navigationOverride, setNavigationOverride] = useState<boolean | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [inspectorOverlay, setInspectorOverlay] = useState(true);
  const [readerMode, setReaderMode] = useState<'browse' | 'read'>('browse');
  const [inspectorOpen, setInspectorOpen] = useState(store.selectedId !== null);
  const [inspectorSection, setInspectorSection] = useState<'paper' | 'processing'>('paper');
  const [monitorLock, setMonitorLock] = useState(false);
  const monitorLockRef = useRef(false);
  const onMonitorLock = useCallback((locked: boolean) => {monitorLockRef.current = locked; setMonitorLock(locked);}, []);
  const selectionId = useId();
  const hubRef = useRef<HTMLDivElement>(null);
  const libraryCanvasRef = useRef<HTMLDivElement>(null);
  const inspectorTriggerRef = useRef<HTMLButtonElement>(null);
  const paperPickerRef = useRef<HTMLButtonElement>(null);
  const inspectorOpenerRef = useRef<HTMLElement | null>(null);
  const sharedNavigation = useSharedNavigation({scopeKey: JSON.stringify([store.projectId, workspace, subView]), active: hubActive});
  const rowElements = (id: string | null): NavigationElements => {
    const row = id === null ? null : hubRef.current?.querySelector<HTMLElement>(`[data-library-row="${CSS.escape(id)}"]`);
    return {anchor: row, body: row?.querySelector<HTMLElement>('.paper-meta-card__metadata'),
      title: row?.querySelector<HTMLElement>('[data-paper-title]'),
      details: row ? [...row.querySelectorAll<HTMLElement>('.library-row-status, .library-row-actions button > *')] : []};
  };
  const inspectorElements = (): NavigationElements => {
    const panel = document.querySelector<HTMLElement>('[data-testid="literature-inspector"]:not([aria-hidden="true"])');
    return {title: panel?.querySelector<HTMLElement>('[data-paper-title]'),
      frame: panel?.querySelector<HTMLElement>('.inspector-pane-frame'), body: panel?.querySelector<HTMLElement>('.inspector-pane-content')};
  };
  const readerElements = (): NavigationElements => ({
    title: hubRef.current?.querySelector<HTMLElement>('[data-testid="reader-title"]'),
    body: hubRef.current?.querySelector<HTMLElement>('.reading-paper-header')
  });
  const closeInspector = (): void => {
    const focusInside = document.querySelector('[data-testid="literature-inspector"]')?.contains(document.activeElement);
    sharedNavigation.run(() => setInspectorOpen(false), {from: inspectorElements,
      to: () => rowElements(store.selectedId), focus: () => {
        if (focusInside && inspectorOpenerRef.current?.isConnected) inspectorOpenerRef.current.focus({preventScroll: true});
      }});
  };
  const toggleInspector = (section: 'paper' | 'processing', opener: HTMLElement): void => {
    inspectorOpenerRef.current = opener;
    if (inspectorOpen && inspectorSection === section) {closeInspector(); return;}
    sharedNavigation.run(() => {setInspectorSection(section); setInspectorOpen(true);}, {
      from: () => inspectorOpen ? inspectorElements() : {anchor: opener}, to: inspectorElements
    });
  };
  const browsing = subView === 'reader' && readerMode === 'browse';
  const navigationOpen = subView === 'reader' && !scope.contextDrawerOpen &&
    (browsing || (navigationOverride ?? (!narrow && store.selected === null)));
  const selectSubView = (id: SubViewId, onSelected?: () => void): void => {
    if (monitorLockRef.current && id !== 'monitors') return;
    const destination = workspaceForSubView(id);
    const proceed = (): void => {
      setVisited(current => current.has(id) ? current : new Set([...current, id]));
      setSelectedViews(current => ({ ...current, [destination]: id }));
      onSelected?.();
    };
    if (destination !== workspace) scope.openView(destination, proceed);
    else proceed();
  };
  const openPipelineKnowledge: OpenLiteratureKnowledge = (target, literature) => {
    if (target === 'wiki') selectSubView('wiki');
    else selectSubView('rag', () => setIndexRequest(previous => ({id: (previous?.id ?? 0) + 1, literature})));
  };
  useEffect(() => {
    const element = hubRef.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        setNarrow(entry.contentRect.width < 1024);
        setInspectorOverlay(entry.contentRect.width < 900 || window.innerWidth < 1280);
      }
    });
    observer.observe(element);
    const resize = (): void => setInspectorOverlay(element.clientWidth < 900 || window.innerWidth < 1280);
    window.addEventListener('resize', resize);
    return () => {observer.disconnect(); window.removeEventListener('resize', resize);};
  }, []);
  useEffect(() => {
    if (scope.contextDrawerOpen) setReaderMode('read');
  }, [scope.contextDrawerOpen]);
  useEffect(() => {
    setInspectorOpen(false);
    setInspectorSection('paper');
    setReaderMode('browse');
    setNavigationOverride(null);
  }, [store.projectId]);
  useEffect(() => {
    hubRef.current?.querySelector(`#literature-tab-${selectedTab}`)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [selectedTab]);
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<ImportTabRequest>('document');
  const [focus, setFocus] = useState<{ parseId: string | null; locator: string | null; text?: string | null }>({
    parseId: null,
    locator: null
  });
  const selectPaper = (id: string | null): void => {
    store.select(id, commitSelection => {
      sharedNavigation.run(() => {
        commitSelection();
        setReaderMode('read');
        setInspectorOpen(false);
        setNavigationOverride(false);
        setFocus({parseId: null, locator: null});
        setReturnToSearch(false);
      }, {from: () => inspectorOpen && store.selectedId === id ? inspectorElements() : rowElements(id),
        to: readerElements, focus: () => paperPickerRef.current?.focus({preventScroll: true})});
    });
  };
  const inspectPaper = (id: string): void => {
    store.select(id, commitSelection => {
      const row = rowElements(id);
      inspectorOpenerRef.current = row.anchor?.querySelector<HTMLElement>('.library-row-open') ?? inspectorTriggerRef.current;
      sharedNavigation.run(() => {
        commitSelection();
        setInspectorSection('paper');
        setInspectorOpen(true);
      }, {from: () => ({...row, ...(inspectorOpen ? {frame: inspectorElements().frame, body: inspectorElements().body} : {})}),
        to: inspectorElements, focus: () => {
          if (inspectorOpen) return;
          const title = inspectorElements().title;
          if (title) {title.tabIndex = -1; title.focus({preventScroll: true});}
        }});
    });
  };
  const returnToList = (): void => sharedNavigation.run(() => {setReaderMode('browse'); setInspectorOpen(false);}, {
    from: readerElements, to: () => rowElements(store.selectedId), focus: () => {
      const row = rowElements(store.selectedId).anchor;
      (row?.querySelector<HTMLElement>('.library-row-open') ?? inspectorTriggerRef.current)?.focus({preventScroll: true});
    }
  });
  /** Set when the user arrives at the graph from a wiki concept page. */
  const [graphFocus, setGraphFocus] = useState<{claimId: string; nonce: number} | null>(null);

  const consumedOpenRequest = useRef(0);
  useEffect(() => {
    const request = scope.literatureRequest;
    if (!hubActive || !request || request.projectId !== store.projectId || consumedOpenRequest.current === request.nonce) return;
    const {target} = request;
    const destination = target.kind === 'concept' ? 'knowledge' : 'library';
    if (workspace !== destination) return;
    consumedOpenRequest.current = request.nonce;
    const next = target.kind === 'concept' ? 'graph' : 'reader';
    if (target.kind === 'concept') {
      setSelectedViews(current => ({...current, [destination]: next}));
      setVisited(current => current.has(next) ? current : new Set([...current, next]));
      setGraphFocus({claimId: target.claimId, nonce: request.nonce});
    } else {
      sharedNavigation.run(() => {
        setSelectedViews(current => ({...current, [destination]: next}));
        setVisited(current => current.has(next) ? current : new Set([...current, next]));
        setReaderMode('read');
        setInspectorOpen(false);
        setFocus({parseId: target.parseId ?? null, locator: target.locator ?? null, text: target.text});
        setReaderFocusRequestId(request.nonce);
        setNavigationOverride(false);
        setReturnToSearch(target.returnToSearch ?? false);
      }, {from: () => inspectorOpen ? inspectorElements() : rowElements(store.selectedId), to: readerElements});
    }
    scope.consumeLiteratureRequest(request.nonce);
  }, [hubActive, workspace, store.projectId, scope.literatureRequest, scope.consumeLiteratureRequest]);

  const actions = useLiteratureImportActions({ store });

  /**
   * The sidebar's 导入 button lives in the same store, so a request from there has
   * to open *this* dialog (the only one). Acknowledge it in the shared store so it
   * survives a lazy mount, but never replays after this hub has been remounted.
   */
  useEffect(() => {
    if (hubActive && store.importRequestId !== 0) {
      store.consumeImportRequest(store.importRequestId);
      setImportTab(store.importRequestTab);
      setImportOpen(true);
    }
  }, [hubActive, store.importRequestId, store.importRequestTab, store.consumeImportRequest]);

  const claims = store.claims;
  const evidence = store.evidence;
  const derivedReady = claims !== null && evidence !== null && store.derivedStatus !== 'error';

  const openImport = (tab: ImportTabRequest): void => {
    setImportTab(tab);
    setImportOpen(true);
  };

  const derivedPanel =
    store.derivedStatus === 'error' ? (
      <ErrorBar error={{ level: 'page', message: store.derivedError ?? '读取主张与证据失败', retry: store.reloadDerived }} />
    ) : (
      <EmptyState tone="loading" icon={Loader} title="正在读取主张与证据…" testId="literature-derived-loading" />
    );

  return (
    <div ref={hubRef} className="literature-hub-container flex h-full min-h-0 min-w-0 flex-col" data-testid="literature-hub" data-sub-view={subView} data-workspace={workspace} data-reader-mode={readerMode}>
      <div className="literature-toolbar">
        <div
          role="tablist"
          aria-label={workspace === 'discover' ? '发现工作区' : workspace === 'knowledge' ? '知识工作区' : '文献工作区'}
          onKeyDown={(event) => {
            const index = subViews.findIndex(entry => entry.id === selectedTab);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? subViews.length - 1
              : event.key === 'ArrowRight' ? (index + 1) % subViews.length
              : event.key === 'ArrowLeft' ? (index + subViews.length - 1) % subViews.length : null;
            if (next === null || monitorLockRef.current) return;
            event.preventDefault();
            const id = subViews[next]!.id;
            selectSubView(id);
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-testid="literature-subview-${id}"]`)?.focus();
          }}
          className="literature-tabs no-scrollbar"
        >
          {subViews.map((entry) => {
            const selected = entry.id === selectedTab;
            const Icon = entry.icon;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`literature-tab-${entry.id}`}
                aria-controls="literature-active-panel"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                disabled={monitorLock && entry.id !== 'monitors'}
                onClick={() => selectSubView(entry.id)}
                data-testid={`literature-subview-${entry.id}`}
                className={
                  selected
                    ? `${SUB_TAB_BASE} font-semibold text-ink-primary`
                    : `${SUB_TAB_BASE} text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)] disabled:opacity-50`
                }
              >
                {selected ? <SelectionIndicator layoutId={selectionId} testId="literature-tab-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                <DesktopIcon glyph={Icon} />
                <span>{entry.label}</span>
              </button>
            );
          })}
        </div>

        <div className="literature-actions">
          {subView === 'wiki' ? <button type="button" data-testid="literature-open-graph"
            aria-label="关系图" title="关系图" className="library-hub-action" onClick={() => selectSubView('graph')}>
            <DesktopIcon glyph={Share}/><span>关系图</span>
          </button> : null}
          {subView === 'graph' ? <button type="button" data-testid="literature-return-wiki"
            aria-label="返回知识页" title="返回知识页" className="library-hub-action" onClick={() => selectSubView('wiki')}>
            <DesktopIcon glyph={ArrowLeft}/><span>返回知识页</span>
          </button> : null}
          {workspace !== 'library' ? null : <>
            {!browsing && subView === 'reader' ? <button type="button" data-testid="literature-back-to-list" aria-label="返回文献库" title="返回文献库"
              onClick={returnToList}
              className="library-hub-action"><DesktopIcon glyph={ArrowLeft}/><span>文献库</span></button> : null}
            <button type="button" ref={inspectorTriggerRef} data-inspector-trigger
              data-testid="literature-toggle-inspector" className="library-hub-action"
              aria-label="文献详情" title="文献详情" aria-expanded={inspectorOpen && inspectorSection === 'paper'}
              onClick={event => toggleInspector('paper', event.currentTarget)}>
              <DesktopIcon glyph={SidebarRight}/><span>详情</span>
            </button>
            <button type="button" data-inspector-trigger data-testid="literature-processing-toggle"
              disabled={store.projectId === null} className="library-hub-action"
              aria-label="后台处理" title="后台处理" aria-expanded={inspectorOpen && inspectorSection === 'processing'}
              onClick={event => toggleInspector('processing', event.currentTarget)}>
              <DesktopIcon glyph={Layers}/><span>后台处理</span>
            </button>
          </>}
          <button type="button" data-testid="literature-review-inspect" disabled={scope.projectId === null}
            className="library-hub-action" aria-label="综述核查" title="综述核查"
            onClick={() => {
              if (scope.projectId === null) throw new Error('research_review_project_required');
              scope.openReviewInspector({mode: 'manage', projectId: scope.projectId, versionId: null});
            }}><DesktopIcon glyph={BookOpen}/><span>综述核查</span></button>
          {subView === 'reader' && returnToSearch ? (
            <button type="button" data-testid="literature-return-search" onClick={() => selectSubView('rag', () => setReturnToSearch(false))}
              aria-label="返回检索结果" title="返回检索结果" className="library-hub-action">
              <DesktopIcon glyph={Search}/><span>返回检索结果</span>
            </button>
          ) : null}
          {workspace === 'library' && !navigationOpen && !scope.contextDrawerOpen ? <button
            type="button"
            disabled={!scope.writable}
            onClick={() => openImport('document')}
            aria-label="添加文献" title="添加文献" data-testid="literature-hub-import"
            className="library-import-button"
          >
            <DesktopIcon glyph={Plus} />
            <span>添加文献</span>
          </button> : null}
        </div>
      </div>

      {subView === 'reader' && !browsing ? <div className="literature-paper-picker flex shrink-0 items-center gap-2 px-4 py-1">
        {scope.contextDrawerOpen ? null : <button type="button" onClick={() => setNavigationOverride(!navigationOpen)}
          aria-label={navigationOpen ? '收起文献列表' : '展开文献列表'} aria-expanded={navigationOpen}
          aria-controls="literature-navigation" data-testid="literature-toggle-navigation"
          className="flex h-7 shrink-0 items-center justify-center gap-1 rounded-control px-2 text-ink-muted text-[length:var(--font-meta-size)] hover:bg-[var(--overlay-hover)] focus-visible:outline-2 focus-visible:outline-focus-ring">
          <DesktopIcon glyph={SidebarLeft} />
          文献列表
        </button>}
            <SelectMenu triggerRef={paperPickerRef} label="选择当前文献" value={store.selectedId ?? ''}
              disabled={store.items.length === 0 && store.selected === null} onChange={value => selectPaper(value || null)}
              className="h-8 min-w-0 flex-1 [&>span]:truncate" options={[
                {value: '', label: '选择一篇文献'},
                ...(store.selected !== null && !store.items.some(item => item.id === store.selected?.id)
                  ? [{value: store.selected.id, label: libraryItemTitle(store.selected)}] : []),
                ...store.items.map(item => ({value: item.id, label: libraryItemTitle(item)}))
              ]}/>

      </div> : null}

      <div ref={libraryCanvasRef} id="literature-active-panel" role="tabpanel"
        aria-labelledby={`literature-tab-${selectedTab}`} tabIndex={0}
        className="library-hub-canvas flex min-h-0 flex-1"
        onKeyDown={event => {
          if (browsing && !inspectorOverlay && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
            event.preventDefault(); closeInspector();
          }
        }}>
        <aside id="literature-navigation" style={{ display: navigationOpen ? 'flex' : 'none',
          width: browsing ? undefined : narrow ? '100%' : 240, flex: browsing ? 1 : undefined }}
          data-testid="literature-library-browse" data-mode={readerMode}
          className="literature-library-column min-h-0 min-w-0 shrink-0" aria-label="文献列表">
          <LibraryList writable={scope.writable} onRequestImport={() => openImport('document')} onOpenItem={browsing ? inspectPaper : selectPaper}
            onReadItem={selectPaper} showActionError={false}/>
        </aside>

        <div
          style={browsing || (navigationOpen && narrow) ? {display: 'none'} : undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={`literature-panel-${subView}`}>
          {(visited.has('reader') || subView === 'reader') ? (
            <ViewActivity active={subView === 'reader' && !browsing}><div style={{ display: subView === 'reader' ? 'contents' : 'none' }}>
            <div className="flex min-h-0 flex-1 flex-col">
            {store.selectedStatus === 'error' ? <ErrorBar error={{level: 'page', message: store.selectedError ?? '读取文献失败', retry: store.reloadSelected}} /> : null}
            <PaperReader
              literature={store}
              onClearFocus={() => setFocus({parseId: null, locator: null})}
              openInFilesView={scope.openFileInCanvas}
              onOpenKnowledge={openPipelineKnowledge}
              focusParseId={focus.parseId}
              focusLocator={focus.locator}
              focusText={focus.text}
              focusRequestId={readerFocusRequestId}
            />
            </div>
            </div></ViewActivity>
          ) : null}

          {(visited.has('rag') || subView === 'rag') ? (
            <ViewActivity active={subView === 'rag'}><div style={{ display: subView === 'rag' ? 'contents' : 'none' }}>
            <div className="flex min-h-0 flex-1 flex-col">
            <RagStudio
              literature={store}
              indexRequest={indexRequest}
              openInFilesView={scope.openFileInCanvas}
              onOpenInReader={(target) => scope.openLiterature({kind: 'reader', ...target, returnToSearch: true})}
            />
            </div>
            </div></ViewActivity>
          ) : null}

          {(visited.has('wiki') || subView === 'wiki') ? (
            <ViewActivity active={subView === 'wiki'}><div style={{ display: subView === 'wiki' ? 'contents' : 'none' }}>
            <div className="flex min-h-0 flex-1 flex-col">
            {derivedReady ? (
              <LazyBoundary active={hubActive && subView === 'wiki'} fallback={<p role="status" className="p-3">加载知识页…</p>}><WikiWorkspace
                client={store.client}
                projectId={store.projectId}
                writable={scope.writable}
                snapshot={store.wikiSnapshot ?? undefined}
                onRefresh={store.reloadDerived}
                claims={claims}
                evidence={evidence}
                libraryItems={store.items}
                onOpenClaim={(claimId) => scope.openLiterature({kind: 'concept', claimId})}
                onOpenPaper={(libraryItemId) => scope.openLiterature({kind: 'reader', libraryItemId})}
                onAskAssistant={(prompt) => void store.askAssistant(prompt)}
              /></LazyBoundary>
            ) : (
              derivedPanel
            )}
            </div>
            </div></ViewActivity>
          ) : null}

          {(visited.has('graph') || subView === 'graph') ? (
            <ViewActivity active={subView === 'graph'}><div style={{ display: subView === 'graph' ? 'contents' : 'none' }}>
            <div className="flex min-h-0 flex-1 flex-col">
            {derivedReady ? (
              <LazyBoundary active={hubActive && subView === 'graph'} fallback={<p role="status" className="p-3">加载关系图…</p>}><KnowledgeGraphView
                client={store.client}
                projectId={store.projectId}
                claims={claims}
                evidence={evidence}
                libraryItems={store.items}
                focusClaimId={graphFocus?.claimId ?? null}
                focusRequestId={graphFocus?.nonce ?? 0}
                onAskAssistantAboutNode={(node) =>
                  void store.askAssistant(`请围绕实体 “${node.label}” 扩展相关原理、算法演进与代表论文。`)
                }
              /></LazyBoundary>
            ) : (
              derivedPanel
            )}
            </div>
            </div></ViewActivity>
          ) : null}
          {(visited.has('notes') || subView === 'notes') ? <ViewActivity active={subView === 'notes'}><div style={{display:subView==='notes'?'contents':'none'}}>
            <LazyBoundary fallback={<p role="status" className="p-3">加载笔记…</p>}>
              {scope.projectId===null?<p className="p-3 text-ink-muted">选择项目后使用阅读笔记</p>:<ReadingNotesPanel key={scope.projectId}
                client={scope.client} projectId={scope.projectId} items={store.items} writable={scope.writable}/>}
            </LazyBoundary></div></ViewActivity>:null}
          {(visited.has('search') || subView === 'search') ? <ViewActivity active={subView === 'search'}>
            <div className="min-h-0 flex-1" hidden={subView !== 'search'}>
              <LazyBoundary fallback={<p role="status" className="p-3">加载学术搜索…</p>}>
                <DiscoverySearch store={store} actions={actions} writable={scope.writable} onOpenLibrary={id => id ? scope.openLiterature({kind: 'reader', libraryItemId: id}) : scope.openView('library')} />
              </LazyBoundary>
            </div>
          </ViewActivity> : null}
          {(visited.has('radar') || subView === 'radar') ? <ViewActivity active={subView === 'radar'}><div style={{display:subView==='radar'?'contents':'none'}}>
            <LazyBoundary fallback={<p role="status" className="p-3">加载学术雷达…</p>}>
              {scope.projectId===null?<p className="p-3 text-ink-muted">选择项目后使用学术雷达</p>:<AcademicRadarPanel key={scope.projectId}
                client={scope.client} projectId={scope.projectId} writable={scope.writable} active={hubActive && subView==='radar'} onImported={store.reload}/>}
            </LazyBoundary></div></ViewActivity>:null}
          {(visited.has('monitors') || subView === 'monitors') ? (
            <ViewActivity active={subView === 'monitors'}><div style={{display: subView === 'monitors' ? 'contents' : 'none'}}>
              <LazyBoundary fallback={<p role="status" className="p-3 text-ink-muted">加载监控界面中</p>}>
                {scope.projectId === null ? <p className="p-3 text-ink-muted">选择项目后查看文献监控</p> :
                  <MonitorsPanel key={scope.projectId} client={scope.client} projectId={scope.projectId}
                    items={store.items} writable={scope.writable} active={hubActive && subView === 'monitors'} onLockChange={onMonitorLock}/>}
              </LazyBoundary>
            </div></ViewActivity>
          ) : null}
        </div>
        {workspace !== 'library' ? null : <InspectorPane
          open={inspectorOpen} overlay={!browsing || inspectorOverlay} anchorRef={libraryCanvasRef} sharedNavigation
          returnFocusRef={inspectorOpenerRef} title={inspectorSection === 'paper' ? '文献详情' : '后台处理'}
          testId="literature-inspector" onClose={closeInspector}>
          {inspectorSection === 'paper' ? <LibraryInspector key={store.projectId}
            literature={store}
            onRead={selectPaper} onOpenKnowledge={openPipelineKnowledge}/>
            : store.projectId === null ? null : <LiteratureProcessingPanel client={store.client} projectId={store.projectId}
              presentation="inspector" writable={scope.writable} pickFile={actions.pickFile} addPdfToItem={store.addPdfToItem}
              onOpenPdf={scope.openFileInCanvas} onDocumentsChanged={store.reloadDocuments}
              onOpenKnowledge={openPipelineKnowledge}
              onOpenItem={libraryItemId => {setInspectorSection('paper'); inspectPaper(libraryItemId);}}/>}
        </InspectorPane>}
      </div>

      {store.action.error === null ? null : (
        <p
          role="alert"
          data-testid="literature-action-error"
          className="literature-action-feedback flex items-center gap-2 border-[0.5px] border-line-default rounded-control bg-surface-overlay px-3 py-2 text-[var(--st-bad)] text-[length:var(--font-meta-size)]"
        >
          <DesktopIcon glyph={AlertCircle} />
          <span className="min-w-0 flex-1 truncate">{store.action.error}</span>
          <button
            type="button"
            onClick={store.clearActionError}
            className="rounded-control border-[0.5px] border-line-default px-2 text-ink-muted hover:text-ink-primary"
          >
            知道了
          </button>
        </p>
      )}

      <ImportDialog
        key={store.projectId ?? 'library'}
        writable={scope.writable}
        client={store.client}
        projectId={store.projectId}
        onZoteroImported={store.reload}
        open={importOpen && hubActive}
        initialTab={importTab}
        onClose={() => setImportOpen(false)}
        selectedItem={store.selected === null ? null : { id: store.selected.id, title: store.selected.metadata.title }}
        canAttachToSelection={store.selected !== null}
        importDoi={store.importDoi}
        importBibliographyFile={store.importBibliographyFile}
        importRecord={store.importRecord}
        pickFile={actions.pickFile}
        pickFiles={actions.pickFiles}
        searchLiterature={actions.searchLiterature}
        libraryIds={store.items.map(item => item.id)}
        onOpenItem={libraryItemId => scope.openLiterature({kind: 'reader', libraryItemId}, () => setImportOpen(false))}
        addCandidate={actions.addCandidate}
        addDocumentToNewItem={store.addPdfToNewItem}
        addDocumentToItem={store.addPdfToItem}
      />
    </div>
  );
}
