import {DesktopIcon} from '../shared/DesktopIcon';
import {SharedTitle} from '../shared/SharedTitle';
import { AnimatedCount } from '../shared/AnimatedCount';
import { useRef, useState } from 'react';
import {IconTransition} from '../shared/IconTransition';
import {MessageProgramming} from 'reicon-react/icons/MessageProgramming';
import {Check} from 'reicon-react/icons/Check';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {RowVertical} from 'reicon-react/icons/RowVertical';
import {FolderOpen} from 'reicon-react/icons/FolderOpen';
import {BranchUp} from 'reicon-react/icons/BranchUp';
import {SidebarLeft} from 'reicon-react/icons/SidebarLeft';
import {SidebarLeft2} from 'reicon-react/icons/SidebarLeft2';
import {Edit2} from 'reicon-react/icons/Edit2';
import {Search} from 'reicon-react/icons/Search';
import {Sliders} from 'reicon-react/icons/Sliders';
import {Telescope} from 'reicon-react/icons/Telescope';
import {X} from 'reicon-react/icons/X';
import type { LayoutPreset } from '../app/routes';
import {AnchoredPopover} from './AnchoredPopover';
import './chrome.css';

export type ProjectOption = { id: string; title: string };

export type WindowChromeProps = {
  projectName: string | null;
  projectId: string | null;
  projects: readonly ProjectOption[];
  onOpenProject: (projectId: string) => void;
  onBackToPortal: () => void;
  onOpenSearch: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  assistantOpen: boolean;
  onToggleAssistant: () => void;
  assistantRunning: boolean;
  onOpenGit: () => void;
  onOpenManagement: () => void;
  branchLabel?: string | null;
  gitChangeCount?: number | null;
  layoutPreset: LayoutPreset;
  onChangePreset: (preset: LayoutPreset) => void;
};

const presets = [
  { id: 'research', label: '探索布局', icon: Telescope },
  { id: 'writing', label: '专注布局', icon: Edit2 },
  { id: 'review', label: '运行布局', icon: RowVertical }
] as const;

export function WindowChrome({
  projectName, projectId, projects, onOpenProject, onBackToPortal, onOpenSearch, sidebarCollapsed, onToggleSidebar,
  assistantOpen, onToggleAssistant, assistantRunning, onOpenGit, onOpenManagement, branchLabel = null, gitChangeCount = null, layoutPreset, onChangePreset
}: WindowChromeProps): React.JSX.Element {
  const inProject = projectId !== null;
  const [menu, setMenu] = useState<'projects' | 'layout' | null>(null);
  const projectSearch = useRef<HTMLInputElement>(null);
  const [projectQuery, setProjectQuery] = useState('');
  const searchableProjects = projects.length > 12;
  const normalizedQuery = searchableProjects ? projectQuery.trim().toLocaleLowerCase() : '';
  const visibleProjects = projects.filter(project => project.title.toLocaleLowerCase().includes(normalizedQuery));
  const changeMenu = (kind: 'projects' | 'layout', open: boolean): void => {
    // Closing keeps the filtered rows in place until the popover finishes.
    if (open && kind === 'projects' && menu !== 'projects') setProjectQuery('');
    setMenu(current => open ? kind : current === kind ? null : current);
  };
  const branch = branchLabel ?? 'Git';
  const gitLabel = gitChangeCount === null ? branch : `${branch}，${gitChangeCount.toLocaleString('zh-CN')} 项变更`;

  return (
    <header className="titlebar drag-region grid h-10 shrink-0 items-center bg-surface-rail pe-3 text-[length:var(--font-meta-size)]"
      data-testid="titlebar">
      <div className="flex min-w-0 items-center gap-1 ps-[76px]">
        <button type="button" onClick={onToggleSidebar} disabled={!inProject}
          aria-label={sidebarCollapsed ? '展开上下文抽屉' : '收起上下文抽屉'} aria-pressed={!sidebarCollapsed && inProject}
          aria-keyshortcuts="Meta+B" title={sidebarCollapsed ? '展开上下文抽屉（⌘B）' : '收起上下文抽屉（⌘B）'}
          data-testid="titlebar-toggle-sidebar" className={`no-drag chrome-control shrink-0 ${inProject ? '' : 'hidden'}`}>
          <IconTransition identity={sidebarCollapsed ? 'closed' : 'open'}>
            {sidebarCollapsed ? <DesktopIcon glyph={SidebarLeft}/> : <DesktopIcon glyph={SidebarLeft2}/>}
          </IconTransition>
        </button>
        {inProject ? <AnchoredPopover open={menu === 'projects'} onOpenChange={open => changeMenu('projects', open)}
          label="研究项目" testId="titlebar-project-picker" placement="bottom-start" className="titlebar-project-menu" openOnArrowDown
          initialFocusRef={searchableProjects ? projectSearch : undefined}
          onEscape={() => {
            if (projectQuery && document.activeElement === projectSearch.current) setProjectQuery('');
            else changeMenu('projects', false);
          }}
          renderTrigger={props => <button {...props} aria-label="切换项目" title={projectName ?? '切换项目'}
            className="no-drag chrome-control min-w-7" data-testid="titlebar-projects">
            <DesktopIcon glyph={FolderOpen} className="shrink-0" />
            <span className="min-w-0 truncate font-medium text-ink-primary" data-testid="titlebar-project-name"><SharedTitle>{projectName ?? '研究项目'}</SharedTitle></span>
            <DesktopIcon glyph={ChevronDown} className="ui-menu-arrow project-disclosure shrink-0" />
          </button>}>
            <button type="button" data-menu-highlight-item className="chrome-control w-full justify-start" onClick={() => {
              changeMenu('projects', false);
              onBackToPortal();
            }} data-testid="titlebar-project-portal">
              <DesktopIcon glyph={FolderOpen} />所有项目
            </button>
            <div className="mt-1 border-t-[0.5px] border-line-default pt-1">
              {searchableProjects ? (
                <label className="mb-1 flex min-h-8 items-center gap-2 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2">
                  <DesktopIcon glyph={Search} className="shrink-0 text-ink-muted" />
                  <input ref={projectSearch} type="search" aria-label="搜索项目" placeholder="搜索项目" value={projectQuery}
                    onChange={event => setProjectQuery(event.target.value)} data-testid="titlebar-project-search"
                    className="min-w-0 flex-1 bg-transparent py-1 text-ink-primary" />
                  {projectQuery.length > 0 ? <button type="button" aria-label="清空项目搜索" className="chrome-control shrink-0"
                    onClick={() => { setProjectQuery(''); projectSearch.current?.focus(); }}>
                    <DesktopIcon glyph={X} />
                  </button> : null}
                </label>
              ) : null}
              {visibleProjects.length === 0 ? <p role="status" className="px-2 py-3 text-ink-muted" data-testid="titlebar-project-empty">没有匹配的项目</p> : null}
              {visibleProjects.map(project => (
                <button key={project.id} type="button" data-menu-highlight-item title={project.title} className="chrome-control w-full justify-between"
                  data-testid={`titlebar-project-${project.id}`}
                  aria-current={project.id === projectId ? 'page' : undefined} onClick={() => {
                    changeMenu('projects', false);
                    if (project.id !== projectId) onOpenProject(project.id);
                  }}>
                  <span className="min-w-0 truncate">{project.title}</span>
                  <DesktopIcon glyph={Check} className="ui-choice-check shrink-0" />
                </button>
              ))}
            </div>
        </AnchoredPopover> : <span className="truncate text-ink-primary" data-testid="titlebar-portal-title">研究项目</span>}
      </div>

      <button type="button" onClick={onOpenSearch} aria-label="搜索文献、文件或命令" title="搜索（⌘K）" aria-keyshortcuts="Meta+K" data-testid="titlebar-search"
        className="titlebar-search no-drag chrome-control min-w-0 justify-between bg-[var(--overlay-hover)]">
        <span className="flex min-w-0 items-center gap-2">
          <DesktopIcon glyph={Search} className="shrink-0" />
          <span className="truncate">搜索文献、文件或命令…</span>
        </span>
        <kbd dir="ltr" aria-hidden="true" className="shrink-0 font-mono">⌘K</kbd>
      </button>

      {inProject ? (
        <div className="titlebar-actions flex min-w-0 items-center justify-end">
          <button type="button" onClick={onOpenGit} title={gitLabel} aria-label={`打开 Git 面板，${gitLabel}`}
            className="no-drag chrome-control min-w-8" data-testid="titlebar-git">
            <DesktopIcon glyph={BranchUp} className="shrink-0 text-ink-muted" />
            <span dir="ltr" className="hidden truncate font-mono min-[920px]:block" data-testid="titlebar-branch">{branch}</span>
            {gitChangeCount !== null && gitChangeCount > 0 ? <span dir="ltr" aria-hidden="true" className="titlebar-git-count min-w-0 truncate tabular-nums"><AnimatedCount value={gitChangeCount}/></span> : null}
          </button>
          <AnchoredPopover open={menu === 'layout'} onOpenChange={open => changeMenu('layout', open)}
            label="工作布局" role="menu" className="titlebar-layout-menu"
            renderTrigger={props => <button {...props} aria-label="工作布局" title="工作布局"
            className="no-drag chrome-control shrink-0" data-testid="titlebar-layout">
            <DesktopIcon glyph={RowVertical} />
            <span className="titlebar-action-label">布局</span>
            <DesktopIcon glyph={ChevronDown} className="ui-menu-arrow" />
          </button>}>
            {presets.map(({ id, label, icon: Icon }, index) => (
              <button key={id} type="button" onClick={() => {
                changeMenu('layout', false);
                onChangePreset(id);
              }} className="chrome-control w-full justify-start"
                role="menuitemradio" aria-label={label} aria-checked={layoutPreset === id} aria-keyshortcuts={`Meta+${index + 1}`}
                title={`${label}（⌘${index + 1}）`} data-testid={`layout-preset-${id}`}>
                <DesktopIcon glyph={Icon} />
                <span>{label}</span>
                <kbd dir="ltr" aria-hidden="true" className="ms-auto font-mono">⌘{index + 1}</kbd>
              </button>
            ))}
          </AnchoredPopover>
          <button type="button" onClick={onOpenManagement} aria-label="管理" title="管理"
            className="no-drag chrome-control shrink-0" data-testid="titlebar-management">
            <DesktopIcon glyph={Sliders} />
            <span className="titlebar-action-label">管理</span>
          </button>
          <button type="button" onClick={onToggleAssistant} aria-pressed={assistantOpen} aria-keyshortcuts="Meta+L"
            aria-label={`${assistantOpen ? '收起助手' : '打开助手'}${assistantRunning ? '，正在运行' : ''}`}
            title={assistantOpen ? '收起助手（⌘L）' : '打开助手（⌘L）'} data-testid="titlebar-toggle-assistant"
            className="no-drag chrome-control relative shrink-0">
            <DesktopIcon glyph={MessageProgramming} className="text-ink-muted" />
            <span className="titlebar-action-label">助手</span>
            {assistantRunning ? <span aria-hidden="true" className="absolute end-1 top-1 size-1.5 rounded-full bg-accent-primary motion-safe:animate-pulse" /> : null}
          </button>
        </div>
      ) : null}
    </header>
  );
}
