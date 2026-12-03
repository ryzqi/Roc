import {DesktopIcon} from '../shared/DesktopIcon';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {contentHandoffDirection, useContentHandoff} from '../shared/use-content-handoff';
import {useViewSelected} from '../shared/view-activity';
import type {AppViewId} from '../app/routes';
import {Microchip} from 'reicon-react/icons/Microchip';
import {Clock} from 'reicon-react/icons/Clock';
import {Cpu} from 'reicon-react/icons/Cpu';
import {Sparkles} from 'reicon-react/icons/Sparkles';
import type {IconComponent} from 'reicon-react/createIcon';
import type { ManagementScope } from './management-scope';
import { BackgroundTasksSection } from './sections/BackgroundTasksSection';
import { ResearchTasksSection } from './sections/ResearchTasksSection';
import { PythonEnvironmentSection } from './sections/PythonEnvironmentSection';
import { McpSection } from './sections/McpSection';
import { MemorySection } from './sections/MemorySection';
import { SkillsSection } from './sections/SkillsSection';
import type { ManagementTabId } from './use-management-stores';
import { useManagementStores } from './management-stores-provider';
import { requestManagementEditorChange } from './management-interactions';
import {TaskCenterOverview} from './TaskCenterOverview';
import type {TaskCenterRow} from './use-task-center';
import './management-layout.css';

export const MANAGEMENT_TABS: ReadonlyArray<{
  id: ManagementTabId;
  label: string;
  icon: IconComponent;
}> = [
  { id: 'memory', label: '记忆', icon: Microchip },
  { id: 'skills', label: '技能', icon: Sparkles },
  { id: 'mcp', label: 'MCP', icon: Cpu },
  { id: 'tasks', label: '任务', icon: Clock }
];

export const MANAGEMENT_LOADING_SUMMARIES: Record<ManagementTabId, string> = {
  memory: '正在加载…',
  skills: '正在加载…',
  mcp: '正在加载…',
  tasks: '正在加载…'
};

export function ManagementTabStrip({
  activeTab,
  onTabChange,
  summaries,
  idPrefix,
  testIdPrefix
}: {
  activeTab: ManagementTabId;
  onTabChange: (tab: ManagementTabId) => void;
  summaries: Record<ManagementTabId, string>;
  /** Distinguishes the drawer's and the view's DOM ids when both are mounted. */
  idPrefix: string;
  /**
   * Distinguishes their test ids too.
   *
   * The drawer floats over the canvas, so the same tab can be mounted twice (drawer + view). With
   * one shared test id a `count() === 1` gate assertion would fail, and a click would pick whichever
   * node came first — the P9 gate hit exactly that.
   */
  testIdPrefix: string;
}): React.JSX.Element {
  const selectionId = useId();
  const selectTab = (tab: ManagementTabId, tablist?: HTMLDivElement): void => {
    if (tab === activeTab) return;
    requestManagementEditorChange(() => {
      onTabChange(tab);
      tablist?.querySelector<HTMLButtonElement>(`[id="${idPrefix}-tab-${tab}"]`)?.focus({preventScroll: true});
    });
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const index = MANAGEMENT_TABS.findIndex((tab) => tab.id === activeTab);
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const target = event.key === 'Home' ? MANAGEMENT_TABS[0] : MANAGEMENT_TABS[MANAGEMENT_TABS.length - 1];
      if (target !== undefined) {
        selectTab(target.id, event.currentTarget);
      }
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }
    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    const next = MANAGEMENT_TABS[(index + delta + MANAGEMENT_TABS.length) % MANAGEMENT_TABS.length];
    if (next !== undefined) {
      selectTab(next.id, event.currentTarget);
    }
  };

  return (
    <div
      role="tablist"
      aria-label="管理分组"
      onKeyDown={onKeyDown}
      data-testid="mgmt-tabs"
      className="management-tabs"
    >
      {MANAGEMENT_TABS.map((tab) => {
        const selected = tab.id === activeTab;
        const Icon = tab.icon;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            title={summaries[tab.id]}
            onClick={() => selectTab(tab.id)}
            data-testid={`${testIdPrefix}-tab-${tab.id}`}
          >
            {selected ? <SelectionIndicator layoutId={selectionId} testId="mgmt-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
            <DesktopIcon glyph={Icon} />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ManagementSectionBody({
  tab,
  scope,
  idPrefix,
  testIdPrefix,
  canvasView
}: {
  tab: ManagementTabId;
  scope: ManagementScope;
  idPrefix: string;
  testIdPrefix: string;
  canvasView?: AppViewId | undefined;
}): ReactNode {
  let section: ReactNode;
  switch (tab) {
    case 'memory':
      section = <MemorySectionContent scope={scope} />;
      break;
    case 'skills':
      section = <SkillsSectionContent />;
      break;
    case 'mcp':
      section = <McpSectionContent scope={scope} />;
      break;
    case 'tasks':
      section = <TasksSectionContent scope={scope} canvasView={canvasView} />;
      break;
  }

  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-panel-${tab}`}
      aria-labelledby={`${idPrefix}-tab-${tab}`}
      tabIndex={-1}
      className="management-body ui-scroll-region flex-1 py-1 ps-1 pe-4"
      data-testid={`${testIdPrefix}-panel-${tab}`}
    >
      {section}
    </div>
  );
}

function MemorySectionContent({ scope }: { scope: ManagementScope }): ReactNode {
  const store = useManagementStores((stores) => stores.memory);
  return store === null ? <ManagementSectionLoading /> : <MemorySection scope={scope} store={store} />;
}

function SkillsSectionContent(): ReactNode {
  const store = useManagementStores((stores) => stores.skills);
  return store === null ? <ManagementSectionLoading /> : <SkillsSection store={store} />;
}

function McpSectionContent({ scope }: { scope: ManagementScope }): ReactNode {
  const store = useManagementStores((stores) => stores.mcp);
  return store === null ? <ManagementSectionLoading /> : <McpSection scope={scope} store={store} />;
}

type TaskCategory = 'overview' | 'background' | 'research' | 'python';

export function TasksSectionContent({ scope, canvasView, testIdPrefix = 'mgmt' }: {
  scope: ManagementScope;
  canvasView?: AppViewId | undefined;
  testIdPrefix?: 'mgmt' | 'canvas';
}): ReactNode {
  const store = useManagementStores((stores) => stores.tasks);
  const id = useId();
  const [category, setCategory] = useState<TaskCategory>(() => scope.researchTaskId ? 'research' : 'overview');
  const available: { id: TaskCategory; label: string }[] = scope.projectId === null
    ? [{id: 'overview', label: '总览'}, { id: 'background', label: '后台配置' }]
    : [{id: 'overview', label: '总览'}, { id: 'background', label: '后台配置' }, { id: 'research', label: '科研任务' }, { id: 'python', label: 'Python 环境' }];
  const active = scope.projectId === null && (category === 'research' || category === 'python') ? 'overview' : category;
  const selected = useViewSelected();
  const contentRef = useRef<HTMLDivElement>(null);
  const handoff = useContentHandoff({active: selected, scopeKey: scope.projectId ?? 'global', regionRef: contentRef});
  const current = useRef({active, store});
  current.current = {active, store};
  useEffect(() => {
    setCategory(scope.researchTaskId !== null ? 'research' : 'overview');
  }, [scope.researchTaskId, scope.taskCenterRequestId]);
  const selectCategory = (next: TaskCategory, tablist?: HTMLDivElement): void => {
    if (store?.isBusy()) return;
    if (next === active) { handoff.cancel(); return; }
    requestManagementEditorChange(() => handoff.run(() => {
      setCategory(next);
      tablist?.querySelector<HTMLButtonElement>(`[data-category="${next}"]`)?.focus({preventScroll: true});
    }, {direction: contentHandoffDirection(available.findIndex(entry => entry.id === active), available.findIndex(entry => entry.id === next)),
      canCommit: () => current.current.active === active && !current.current.store?.isBusy()}));
  };
  const openTask = (row: TaskCenterRow): void => {
    if (store?.isBusy()) return;
    requestManagementEditorChange(() => {
      if (row.source === 'research') {
        scope.onSelectResearchTask(row.id);
        setCategory('research');
      } else if (row.source === 'background') {
        store?.select(row.id);
        setCategory('background');
      } else if (row.libraryItemId !== null) scope.onOpenLiteratureTask(row.libraryItemId);
    });
  };
  return (
    <div className="management-tasks">
      <div className="management-task-categories" role="tablist" aria-label="任务分类" onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const focused = event.target instanceof HTMLButtonElement ? event.target.dataset.category : active;
        const index = available.findIndex(entry => entry.id === focused);
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
          : (index + (event.key === 'ArrowLeft' ? -1 : 1) + available.length) % available.length;
        const next = available[nextIndex];
        if (next) selectCategory(next.id, event.currentTarget);
      }}>
        {available.map(entry => <button key={entry.id} type="button" role="tab" id={`${id}-${entry.id}-tab`}
          aria-selected={active === entry.id} aria-controls={`${id}-${entry.id}-panel`} tabIndex={active === entry.id ? 0 : -1}
          data-category={entry.id} data-testid={`${testIdPrefix}-task-category-${entry.id}`} disabled={store?.busy}
          className="relative isolate" onClick={() => selectCategory(entry.id)}>{active === entry.id ? <SelectionIndicator layoutId={`${id}-category`} testId="mgmt-category-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}{entry.label}</button>)}
      </div>
      {/* Keep editors mounted so hidden drafts, pending operations and their navigation guards survive category changes. */}
      <div ref={contentRef} className="flex min-w-0 flex-col gap-6" aria-busy={handoff.preparing || undefined}>
      <div role="tabpanel" id={`${id}-overview-panel`} aria-labelledby={`${id}-overview-tab`} hidden={active !== 'overview'}>
        <TaskCenterOverview center={scope.taskCenter} onOpen={openTask} disabled={store === null || store.busy} testIdPrefix={testIdPrefix} />
      </div>
      <div role="tabpanel" id={`${id}-background-panel`} aria-labelledby={`${id}-background-tab`} hidden={active !== 'background'}>
        {store === null ? <ManagementSectionLoading /> : <BackgroundTasksSection store={store} />}
      </div>
      {scope.projectId === null ? null : <div key={scope.projectId}>
        <div role="tabpanel" id={`${id}-research-panel`} aria-labelledby={`${id}-research-tab`} hidden={active !== 'research'}>
          <ResearchTasksSection client={scope.client} projectId={scope.projectId} canvasView={canvasView}
            selectedTaskId={scope.researchTaskId} onSelectTask={scope.onSelectResearchTask} onOpenArtifact={scope.onOpenArtifact} />
        </div>
        <div role="tabpanel" id={`${id}-python-panel`} aria-labelledby={`${id}-python-tab`} hidden={active !== 'python'}>
          <PythonEnvironmentSection client={scope.client} projectId={scope.projectId} />
        </div>
      </div>}
      </div>
    </div>
  );
}

function ManagementSectionLoading(): React.JSX.Element {
  return (
    <p role="status" className="p-3 text-ink-muted">
      正在加载管理数据…
    </p>
  );
}
