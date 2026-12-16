import {DesktopIcon} from '../shared/DesktopIcon';
import {SharedTitle} from '../shared/SharedTitle';
import {StatusBadge} from '../shared/StatusBadge';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './project-workspace.css';
import {Grid2} from 'reicon-react/icons/Grid2';
import {List} from 'reicon-react/icons/List';
import {Plus} from 'reicon-react/icons/Plus';
import {Search} from 'reicon-react/icons/Search';
import type { ResearchProject } from '../../shared/types';
import { readProjectView, writeProjectView, readRecentProjectIds, type ProjectView } from '../app/ui-state';
import { projectStageLabel } from './project-store';
import { ErrorBar } from '../shell/ErrorBar';
import { EmptyState } from '../shell/EmptyState';
import { ConfirmDialog } from '../shell/ConfirmDialog';
import { formPrimaryButtonClass } from '../shared/form-ui';
import {PageHeader} from '../shared/page-ui';
import { ProjectRow } from './ProjectRow';
import { ProjectFormDialog, type ProjectFormValues } from './ProjectFormDialog';
import { isProjectArchived, matchesQuery, visibleProjects, type ProjectStatusFilter } from './project-store';
import { useProjects } from './use-projects';
import type { RocClient } from '../shared/roc-client';
import {ListMotion} from '../shared/ListMotion';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {AnimatedCount} from '../shared/AnimatedCount';

/**
 * Project portal (P2/T2.2–T2.6).
 *
 * Real SQLite-backed projects via `research.projects.*`. Three product rules are
 * enforced here rather than left to the reader:
 *
 *   - **no `localStorage` project data** — the old `codex_projects_list` /
 *     `codex_project_data_*` semantics are gone entirely; only the local pin list
 *     remains, and it is labelled "本机置顶" because the backend has no star field
 *     (B1). Pinning reorders, never filters.
 *   - **"进行中" means not archived**, not `status === 'active'` — a paused or
 *     completed project is still work in progress for the person looking at it.
 *   - **creating requires a workspace directory** chosen through the native panel;
 *     one directory belongs to one project, and a conflict is the backend's error
 *     shown verbatim.
 *
 * Card counts (`paperCount` / `fileCount` / `wordCount`) from the old frontend are
 * not rendered: they were fabricated. They can come back only via a real lazy
 * call at the point of display.
 */

export type ProjectPortalViewProps = {
  client: RocClient;
  /** One-shot request from the route (`page=research-new` / ⌘N). */
  createFormRequested: boolean;
  onRequestConsumed: (requested: boolean) => void;
  onOpenProject: (projectId: string) => void;
};

const STATUS_FILTERS: Array<{ id: ProjectStatusFilter; label: string }> = [
  { id: 'active', label: '进行中' },
  { id: 'archived', label: '已归档' },
  { id: 'all', label: '全部' }
];

export function ProjectPortalView({
  client,
  createFormRequested,
  onRequestConsumed,
  onOpenProject
}: ProjectPortalViewProps): React.JSX.Element {
  const projects = useProjects(client);
  const [projectView, setProjectView] = useState<ProjectView>(readProjectView);
  const [recentIds, setRecentIds] = useState(readRecentProjectIds);
  // Activity reconnects effects when returning, preserving local filter/scroll.
  useLayoutEffect(() => {setRecentIds(readRecentProjectIds());}, []);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ProjectStatusFilter>('active');
  const [createOpen, setCreateOpen] = useState(createFormRequested);
  const [editing, setEditing] = useState<ResearchProject | null>(null);
  const [archiving, setArchiving] = useState<ResearchProject | null>(null);
  const [deleting, setDeleting] = useState<ResearchProject | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedIndex = useRef(0);
  const [visibleLimit, setVisibleLimit] = useState(40);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchStatusId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  // Adopt later requests (a second ⌘N after the user closed the form).
  if (createFormRequested && !createOpen) {
    setCreateOpen(true);
  }

  const all = projects.list.data ?? [];
  const recent = recentIds.flatMap(id => {
    const project = all.find(item => item.id === id && !isProjectArchived(item));
    return project === undefined ? [] : [project];
  }).slice(0, 3);
  const shown = useMemo(
    () => visibleProjects(all, { query, filter, pinnedIds: projects.pinnedIds }),
    [all, query, filter, projects.pinnedIds]
  );
  const hasQuery = query.trim().length > 0;
  const singleProject = all.length === 1;
  // One project needs one entry point. Keep the saved view preference for larger collections.
  const displayView = singleProject ? 'list' : projectView;
  const showRecent = recent.length > 0 && !hasQuery && filter !== 'archived';
  const sectionTitle = singleProject && showRecent ? '最近使用'
    : filter === 'archived' ? '已归档项目' : filter === 'active' ? '进行中的项目' : '全部项目';
  const otherMatches = hasQuery && shown.length === 0 && filter !== 'all'
    ? all.filter(project => matchesQuery(project, query)).length : 0;
  const otherFilter = filter === 'active' ? 'archived' : 'active';
  const otherFilterLabel = otherFilter === 'archived' ? '已归档项目' : '进行中的项目';

  /**
   * Clamped during render, not only inside the key handler.
   *
   * The visible set can shrink underneath the cursor (archiving or deleting under
   * 进行中, or a refresh after an edit). Without this clamp no card would match the
   * focused ID. Preserve that project through reordering, then use the nearest
   * index if it disappears so the primary action remains keyboard reachable.
   */
  const identityIndex = shown.findIndex(project => project.id === focusedId);
  const safeFocusedIndex = identityIndex >= 0 ? identityIndex : shown.length === 0 ? 0 : Math.min(focusedIndex.current, shown.length - 1);
  focusedIndex.current = safeFocusedIndex;
  const rendered = shown.slice(0, Math.max(visibleLimit, safeFocusedIndex + 1));
  const commitFocus = (): void => {
    if (pendingFocus.current === null) return;
    const target = listRef.current?.querySelector<HTMLButtonElement>(`[data-project-id="${CSS.escape(pendingFocus.current)}"] [data-project-body]`);
    if (target === null || target === undefined) return;
    pendingFocus.current = null;
    target.focus();
  };
  useEffect(commitFocus, [visibleLimit, safeFocusedIndex, shown]);

  const resetListFocus = (): void => {
    focusedIndex.current = 0;
    setFocusedId(null);
    setVisibleLimit(40);
  };

  const clearSearch = (): void => {
    setQuery('');
    resetListFocus();
    searchRef.current?.focus();
  };

  const showOtherProjects = (): void => {
    setFilter(otherFilter);
    resetListFocus();
    searchRef.current?.focus();
  };

  const closeCreate = (): void => {
    projects.create.reset();
    setCreateOpen(false);
    if (createFormRequested) {
      onRequestConsumed(false);
    }
  };

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (shown.length === 0) {
      return;
    }
    // Keep arrow navigation on the project rows; row action buttons retain normal key behavior.
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest('[data-project-body]') === null) {
      return;
    }
    const columns = displayView === 'cards' && listRef.current !== null
      ? getComputedStyle(listRef.current).gridTemplateColumns.split(' ').length : 1;
    const delta = event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns
      : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? shown.length - 1 :
      Math.min(Math.max(safeFocusedIndex + delta, 0), shown.length - 1);
    const nextProject = shown[next];
    if (nextProject === undefined) return;
    if (next >= rendered.length) setVisibleLimit(Math.min(shown.length, Math.max(next + 1, visibleLimit + 40)));
    pendingFocus.current = nextProject.id;
    setFocusedId(nextProject.id);
    const nextButton = listRef.current?.querySelector<HTMLButtonElement>(`[data-project-index="${next}"] [data-project-body]`);
    if (nextButton !== null && nextButton !== undefined) {
      pendingFocus.current = null;
      nextButton.focus();
    }
  };

  const busy = projects.create.pending || projects.update.pending || projects.remove.pending;
  const writeError = editing === null && archiving === null ? projects.update.error : null;

  const submitCreate = async (values: ProjectFormValues): Promise<void> => {
    const created = await projects.create.run({
      title: values.title,
      description: values.description,
      workspacePath: values.workspacePath,
      language: values.language
    });
    if (!created.ok) {
      return;
    }
    closeCreate();
    onOpenProject(created.data.id);
  };

  const submitEdit = async (values: ProjectFormValues): Promise<void> => {
    if (editing === null) {
      return;
    }
    const workspacePath = values.workspacePath.trim();
    const updated = await projects.update.run({
      id: editing.id,
      title: values.title,
      description: values.description,
      // `researchProjectUpdateRequestSchema` types `workspacePath` as
      // `string().trim().min(1).optional()`: sending the empty string that an
      // unbound project's form seeds would fail validation, so the key is omitted
      // when there is nothing to bind. Omitting it also preserves the stored value,
      // which is what "unbound stays unbound" means here.
      ...(workspacePath.length > 0 ? { workspacePath } : {}),
      // `language` is intentionally absent: the product fixes it at creation even
      // though the backend would accept a change (see `isLanguageLocked`).
    });
    if (!updated.ok) {
      return;
    }
    setEditing(null);
  };

  return (
    <div className="project-portal h-full" data-testid="portal">
      <div className="project-portal-header" data-testid="portal-header">
        <div className="project-portal-heading">
          <PageHeader title="研究项目" action={<button type="button" data-testid="portal-new-project" aria-label="新建研究项目" onClick={() => setCreateOpen(true)}
              className={formPrimaryButtonClass}>
              <DesktopIcon glyph={Plus} />新建项目
            </button>}/>
          {all.length > 0 ? (
            <div className="project-portal-filters">
              <div className="project-search">
                <DesktopIcon glyph={Search} className="shrink-0 text-ink-muted" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    resetListFocus();
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || event.nativeEvent.isComposing || query.length === 0) return;
                    event.preventDefault();
                    event.stopPropagation();
                    clearSearch();
                  }}
                  placeholder="搜索名称、研究目标或目录"
                  aria-label="搜索项目"
                  aria-describedby={searchStatusId}
                  data-testid="portal-search"
                  className="min-h-6 min-w-0 flex-1 bg-transparent text-ink-primary placeholder:text-ink-muted"
                />
                {query.length === 0 ? null : (
                  <button
                    type="button"
                    onClick={clearSearch}
                    aria-label="清空项目搜索"
                    className="min-h-6 shrink-0 rounded-control px-2 text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"
                  >
                    清空
                  </button>
                )}
              </div>
              <div role="group" aria-label="项目状态筛选" className="project-filter-segments">
                {STATUS_FILTERS.map((entry) => {
                  const selected = entry.id === filter;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setFilter(entry.id);
                        resetListFocus();
                      }}
                      data-testid={`portal-filter-${entry.id}`}
                    >
                      {selected ? <SelectionIndicator layoutId="project-filter" testId="portal-filter-indicator"
                        className="inset-0 -z-10 rounded-[inherit] bg-surface-raised"/> : null}
                      <span className="text-[length:var(--font-meta-size)]">{entry.label}</span>
                    </button>
                  );
                })}
              </div>
              {singleProject ? null : <div role="group" aria-label="项目显示方式" className="flex items-center gap-1">
                {([['cards', '卡片视图', Grid2], ['list', '紧凑列表', List]] as const).map(([id, label, Icon]) => (
                  <button key={id} type="button" aria-label={label} title={label} aria-pressed={projectView === id}
                    data-testid={`portal-view-${id}`} onClick={() => { setProjectView(id); writeProjectView(id); }}
                    className="relative isolate flex h-7 w-7 items-center justify-center rounded-control text-ink-muted hover:text-ink-primary aria-pressed:text-ink-primary">
                    {projectView === id ? <SelectionIndicator layoutId="project-view" testId="portal-view-indicator"
                      className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                    <DesktopIcon glyph={Icon} />
                  </button>
                ))}
              </div>}
            </div>
          ) : null}
          <span id={searchStatusId} role="status" aria-atomic="true" className="sr-only">
            {projects.list.data === null ? '' : `${sectionTitle}：${shown.length.toLocaleString('zh-CN')} 个${hasQuery ? '匹配项目' : '项目'}`}
          </span>
        </div>
      </div>
      <div ref={scrollRef} className="project-portal-scroll ui-scroll-region" data-testid="portal-content">
        <ListMotion onCommit={commitFocus} regionRef={scrollRef} scope={client} ids={rendered.map(project => project.id)} layout={displayView}>
        <div className="project-portal-content">
          {!showRecent || singleProject ? null : (
            <section aria-labelledby="portal-recent-heading" data-testid="portal-recent">
              <h2 id="portal-recent-heading" className="mb-3 text-[length:var(--font-h2-size)] font-semibold">最近使用</h2>
              <div className="project-recent-list">
                {recent.map(project => (
                  <button key={project.id} type="button" data-project-origin={project.id} onClick={() => onOpenProject(project.id)}
                    aria-label={`打开最近项目 ${project.title}`}
                    className="project-recent-row">
                    <span data-project-title className="min-w-0 flex-1 truncate font-medium"><SharedTitle>{project.title}</SharedTitle></span>
                    <span className="shrink-0 text-ink-muted text-[length:var(--font-meta-size)]">{projectStageLabel(project.currentStage)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <section aria-labelledby={all.length > 0 ? 'portal-all-heading' : undefined}
            data-testid={singleProject && showRecent ? 'portal-recent' : undefined} className="flex flex-col gap-3">
          {all.length > 0 ?
          <h2 id="portal-all-heading" className="flex items-baseline gap-2 text-[length:var(--font-h2-size)] font-semibold">{sectionTitle} <span className="font-normal text-ink-muted tabular-nums text-[length:var(--font-meta-size)]"><AnimatedCount value={shown.length}/> 个</span></h2> : null}

          {projects.list.status === 'error' ? (
            <ErrorBar
              error={{
                level: 'page',
                message: projects.list.error ?? '读取科研项目失败',
                retry: projects.list.reload
              }}
              onDismiss={undefined}
            />
          ) : null}

          {writeError === null ? null : (
            <p role="alert" className="select-text py-2 text-[var(--st-bad)]" data-testid="portal-write-error">
              {writeError}
            </p>
          )}

          {projects.list.status === 'error' && projects.list.data === null ? null :
          projects.list.status === 'loading' && projects.list.data === null ? (
            <div className="flex items-center gap-2 px-1 py-6 text-ink-muted" role="status">
              <StatusBadge tone="processing" label="正在读取科研项目…"/>
            </div>
          ) : all.length === 0 ? (
            <EmptyState
              title="还没有研究项目"
              description="从「新建项目」开始，选择用于保存研究资料的工作目录。"
              testId="portal-empty"
            />
          ) : shown.length === 0 ? (
            <EmptyState
              title={hasQuery ? '没有匹配的项目' : filter === 'archived' ? '还没有归档项目' : '项目均已归档'}
              description={otherMatches > 0
                ? `${otherFilterLabel}中有 ${otherMatches.toLocaleString('zh-CN')} 个项目匹配当前搜索。`
                : hasQuery ? '可按项目名称、研究目标或工作目录搜索，试试其他关键词。'
                : filter === 'archived' ? '归档后的项目会保留在这里，可随时恢复。' : '归档项目仍可查看，恢复后可继续研究。'}
              action={hasQuery && otherMatches === 0
                ? { label: '清空搜索', onClick: clearSearch }
                : { label: `查看${otherFilterLabel}`, onClick: showOtherProjects }}
              testId="portal-no-match"
            />
          ) : (
            <>
            <div
              ref={listRef}
              role="list"
              aria-label="研究项目"
              onKeyDown={onListKeyDown}
              data-testid="portal-grid"
              data-project-view={displayView}
              className={displayView === 'cards' ? 'project-grid' : 'project-list'}
              style={{overflowAnchor: 'none'}}
            >
              {rendered.map((project, index) => (
                <div role="listitem" key={project.id} data-project-index={index} data-project-id={project.id} data-motion-row={project.id}>
                  <ProjectRow
                    project={project}
                    variant={displayView}
                    pinned={projects.pinnedIds.includes(project.id)}
                    archived={isProjectArchived(project)}
                    focused={index === safeFocusedIndex}
                    showStatus
                    actionsDisabled={busy}
                    onFocus={() => setFocusedId(project.id)}
                    onOpen={() => onOpenProject(project.id)}
                    onTogglePin={() => projects.togglePin(project.id)}
                    onEdit={() => {
                      projects.update.reset();
                      setEditing(project);
                    }}
                    onToggleArchive={() => {
                      projects.update.reset();
                      setArchiving(project);
                    }}
                    onDelete={() => {
                      projects.remove.reset();
                      setDeleting(project);
                    }}
                  />
                </div>
              ))}
            </div>
            {rendered.length >= shown.length ? null : <button type="button" className="self-start rounded-control px-3 py-2 text-ink-muted hover:bg-[var(--overlay-hover)]"
              data-testid="portal-load-more" onClick={() => {
                const next = shown[rendered.length];
                if (next === undefined) return;
                pendingFocus.current = next.id;
                setFocusedId(next.id);
                setVisibleLimit(current => current + 40);
              }}>显示更多项目（剩余 {shown.length - rendered.length} 个）</button>}
            </>
          )}
          </section>
        </div>
        </ListMotion>
      </div>

      <ProjectFormDialog
        open={createOpen}
        mode="create"
        pending={projects.create.pending}
        submitError={projects.create.error}
        onCancel={closeCreate}
        onSubmit={(values) => void submitCreate(values)}
        onPickWorkspace={projects.pickWorkspace}
      />

      <ProjectFormDialog
        open={editing !== null}
        mode="edit"
        project={editing}
        pending={projects.update.pending}
        submitError={projects.update.error}
        onCancel={() => { projects.update.reset(); setEditing(null); }}
        onSubmit={(values) => void submitEdit(values)}
        onPickWorkspace={projects.pickWorkspace}
      />

      <ConfirmDialog
        open={archiving !== null}
        title={archiving !== null && isProjectArchived(archiving) ? '恢复项目？' : '归档项目？'}
        message={
          archiving === null
            ? ''
            : isProjectArchived(archiving)
              ? `「${archiving.title}」将恢复为可写状态。`
              : `「${archiving.title}」归档后进入只读：无法启动阶段运行、无法修改产物、无法写入文件。`
        }
        detail={archiving !== null && isProjectArchived(archiving) ? '恢复后可继续推进阶段。' : '恢复项目即可重新写入。'}
        confirmLabel={archiving !== null && isProjectArchived(archiving) ? '恢复项目' : '归档项目'}
        pending={projects.update.pending}
        error={projects.update.error}
        tone="default"
        testId="portal-archive-confirm"
        onCancel={() => { projects.update.reset(); setArchiving(null); }}
        onConfirm={async () => {
          if (archiving === null) return;
          const result = await projects.update.run({
            id: archiving.id,
            status: isProjectArchived(archiving) ? 'active' : 'archived'
          });
          if (result.ok) setArchiving(null);
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        title="删除项目记录？"
        message={deleting === null ? '' : `将删除 Roc 中的项目记录「${deleting.title}」。`}
        detail="项目记录无法恢复。磁盘上的工作目录会保留。"
        confirmLabel="删除记录"
        pending={projects.remove.pending}
        error={projects.remove.error}
        tone="destructive"
        testId="portal-delete-confirm"
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting === null) return;
          const result = await projects.remove.run(deleting.id);
          if (result.ok) setDeleting(null);
        }}
      />

      {busy ? (
        <span className="sr-only" role="status">
          正在保存
        </span>
      ) : null}
    </div>
  );
}
