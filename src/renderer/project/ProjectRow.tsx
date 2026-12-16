import {useId} from 'react';
import {DetailsMotion} from '../shared/DetailsMotion';
import {readDisclosureOpen} from '../shared/disclosure-state';
import {DesktopIcon} from '../shared/DesktopIcon';
import {SharedTitle} from '../shared/SharedTitle';
import {StatusBadge} from '../shared/StatusBadge';
import {Archive} from 'reicon-react/icons/Archive';
import {ArchiveUp} from 'reicon-react/icons/ArchiveUp';
import {Folder} from 'reicon-react/icons/Folder';
import {Edit} from 'reicon-react/icons/Edit';
import {Pin} from 'reicon-react/icons/Pin';
import {Trash2} from 'reicon-react/icons/Trash2';
import { formatBeijingDateTime, formatRelativeBeijing } from '../shared/format';
import type { ResearchProject } from '../../shared/types';
import { projectStageLabel, projectStatusLabel } from './project-store';

export type ProjectRowProps = {
  project: ResearchProject;
  variant?: 'cards' | 'list';
  pinned: boolean;
  archived: boolean;
  focused: boolean;
  showStatus: boolean;
  onFocus: () => void;
  onOpen: () => void;
  onTogglePin: () => void;
  onEdit: () => void;
  onToggleArchive: () => void;
  onDelete: () => void;
  actionsDisabled?: boolean;
};

const ROW_ACTION =
  'flex min-h-8 min-w-8 items-center justify-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)] disabled:pointer-events-none disabled:opacity-50';

export function ProjectRow({
  project,
  variant = 'list',
  pinned,
  archived,
  focused,
  showStatus,
  onFocus,
  onOpen,
  onTogglePin,
  onEdit,
  onToggleArchive,
  onDelete,
  actionsDisabled = false
}: ProjectRowProps): React.JSX.Element {
  const metadataId = useId();
  const updatedId = useId();
  const workspaceName =
    project.workspacePath === null
      ? null
      : project.workspacePath.split('/').filter(Boolean).pop() ?? project.workspacePath;
  return (
    <div
      data-testid={`portal-card-${project.id}`}
      data-project-origin={project.id}
      data-archived={archived}
      data-variant={variant}
      onFocusCapture={onFocus}
      className="project-row"
    >
      <button
        type="button"
        data-project-body="true"
        tabIndex={focused ? 0 : -1}
        onClick={onOpen}
        aria-label={`打开项目 ${project.title}`}
        aria-describedby={`${metadataId} ${updatedId}`}
        data-testid={`portal-card-open-${project.id}`}
        className="project-row-open"
      >
        <span className="project-row-content">
          <span className="project-row-heading flex min-w-0 items-center gap-2">
            {pinned ? (
              <DesktopIcon glyph={Pin} className="shrink-0 fill-current text-ink-primary" data-testid="portal-card-pinned" />
            ) : null}
            <span data-project-title className="project-row-title font-semibold text-ink-primary" title={project.title}>
              <SharedTitle>{project.title}</SharedTitle>
            </span>
          </span>
          <span id={metadataId} data-motion-group="" className="project-row-meta flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--font-meta-size)]">
            {pinned ? <span className="sr-only">本机置顶，</span> : null}
            <span className="text-ink-muted" data-testid="portal-card-stage">
              阶段：{projectStageLabel(project.currentStage)}
            </span>
            {showStatus ? (
              <StatusBadge tone="neutral" label={projectStatusLabel(project.status)} testId="portal-card-status" />
            ) : null}

            <span
              className={`inline-flex min-w-0 max-w-full items-center gap-1 ${workspaceName === null ? 'text-[var(--st-warn)]' : 'text-ink-muted'}`}
              title={project.workspacePath ?? '未绑定工作目录'}
            >
              <DesktopIcon glyph={Folder} className="shrink-0 text-ink-muted" />
              {workspaceName === null ? null : <span className="sr-only">工作目录：</span>}
              <span className="truncate" data-testid="portal-card-workspace">
                {workspaceName ?? '未绑定目录'}
              </span>
            </span>
          </span>
          {project.description.trim() ? <span data-motion-group="" className="project-row-goal text-ink-muted"><SharedTitle>{project.description}</SharedTitle></span> : null}
          <time id={updatedId} dateTime={project.updatedAt} title={`更新于 ${formatBeijingDateTime(project.updatedAt)}`}
            className="project-row-updated text-ink-muted tabular-nums text-[length:var(--font-meta-size)]">更新于 {formatRelativeBeijing(project.updatedAt)}</time>
        </span>
      </button>

      <div className="project-row-actions">
        <button
          type="button"
          onClick={onTogglePin}
          aria-pressed={pinned}
          aria-label={pinned ? `取消置顶 ${project.title}` : `本机置顶 ${project.title}`}
          title={pinned ? '取消置顶' : '本机置顶'}
          data-testid={`portal-card-pin-${project.id}`}
          className={pinned ? `${ROW_ACTION} bg-[var(--overlay-active)] text-ink-primary` : ROW_ACTION}
        >
          <DesktopIcon glyph={Pin} />
        </button>
        <DetailsMotion className="project-row-more" onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || !readDisclosureOpen(event.currentTarget)) return;
          event.preventDefault();
          event.stopPropagation();
          const summary = event.currentTarget.querySelector('summary');
          // Use the disclosure's own transition so an immediate Enter can reopen it.
          summary?.click();
          summary?.focus();
        }}>
          <summary data-testid={`portal-card-actions-${project.id}`} aria-label={`项目操作 ${project.title}`}><span>项目操作</span></summary>
          <div className="project-row-action-list">
        <button
          type="button"
          onClick={onEdit}
          disabled={actionsDisabled}
          aria-label={`编辑 ${project.title}`}
          title="编辑"
          data-testid={`portal-card-edit-${project.id}`}
          className={ROW_ACTION}
        >
          <DesktopIcon glyph={Edit} /><span>编辑</span>
        </button>
        <button
          type="button"
          onClick={onToggleArchive}
          disabled={actionsDisabled}
          aria-label={archived ? `恢复 ${project.title}` : `归档 ${project.title}`}
          title={archived ? '恢复' : '归档'}
          data-testid={`portal-card-archive-${project.id}`}
          className={ROW_ACTION}
        >
          {archived ? <DesktopIcon glyph={ArchiveUp} /> : <DesktopIcon glyph={Archive} />}<span>{archived ? '恢复' : '归档'}</span>
        </button>
        <button
          type="button"
          onClick={onDelete}
          disabled={actionsDisabled}
          aria-label={`删除 ${project.title}`}
          title="删除"
          data-testid={`portal-card-delete-${project.id}`}
          className={ROW_ACTION}
        >
          <DesktopIcon glyph={Trash2} /><span>删除</span>
        </button>
          </div>
        </DetailsMotion>
      </div>
    </div>
  );
}
