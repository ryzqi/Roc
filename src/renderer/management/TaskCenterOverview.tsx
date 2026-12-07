import {useRef} from 'react';
import {ListMotion} from '../shared/ListMotion';
import {DesktopIcon} from '../shared/DesktopIcon';
import {AnimatedCount} from '../shared/AnimatedCount';
import {ArrowUpRight} from 'reicon-react/icons/ArrowUpRight';
import {Refresh} from 'reicon-react/icons/Refresh';
import {ActionButton} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import {formatBeijingDateTime} from '../shared/format';
import {TASK_CENTER_GROUPS, TASK_CENTER_SOURCE_LABELS, type TaskCenter, type TaskCenterRow} from './use-task-center';

export function TaskCenterOverview({center, onOpen, disabled = false, testIdPrefix = 'mgmt'}: {
  center: TaskCenter; onOpen: (row: TaskCenterRow) => void; disabled?: boolean; testIdPrefix?: 'mgmt' | 'canvas';
}): React.JSX.Element {
  const listRoot = useRef<HTMLElement>(null);
  const ordered = TASK_CENTER_GROUPS.flatMap(group => center.rows.filter(row => row.group === group.id));
  return <section ref={listRoot} className="task-center" data-testid={`${testIdPrefix}-task-center`} aria-label="任务总览">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="task-center-heading">任务总览</h3>
      <ActionButton variant="compact" className="inline-flex items-center gap-1"
        loading={center.loading} loadingLabel="正在刷新任务…"
        data-testid={`${testIdPrefix}-task-center-refresh`} onClick={center.reload}>
        <DesktopIcon glyph={Refresh}/>刷新
      </ActionButton>
    </header>
    <div className="task-center-sources" aria-label="任务来源">
      {center.sources.map(source => <div key={source.id} className="flex flex-wrap items-center gap-2"
        aria-busy={source.status === 'loading'} data-testid={`${testIdPrefix}-task-source-${source.id}`}>
        <span>{source.label}</span>
        <FeedbackMotion>{source.status === 'error' ? <>
          <ActionStatus state="error" className="text-[var(--st-bad)]">{source.error}</ActionStatus>
          <ActionButton variant="compact" onClick={source.reload}>重试</ActionButton>
        </> : source.status === 'idle' ? <span>绑定工作区后显示</span> : <>
          {source.status === 'loading' ? <ActionStatus state="pending" className="text-ink-muted">
            {source.loaded === 0 ? '正在读取…' : '正在更新…'}
          </ActionStatus> : null}
          {source.status !== 'loading' || source.loaded > 0 ?
            <span className="tabular-nums">{source.hasMore ? '近期 ' : ''}<AnimatedCount value={source.loaded}/> 项{source.hasMore && source.total !== null ? <> / 共 <AnimatedCount value={source.total}/> 项</> : null}</span> : null}
        </>}</FeedbackMotion>
      </div>)}
    </div>
    <ListMotion regionRef={listRoot} scope={testIdPrefix} ids={ordered.map(row => row.key)} layout={ordered.map(row => row.group).join(',')}>
    {center.rows.length === 0 ? (
      <p role="status" className="task-center-empty">
        {center.loading ? '正在读取任务…' : center.partial ? '已加载范围内暂无任务' : '暂无任务'}
      </p>
    ) : null}
    {TASK_CENTER_GROUPS.map(group => {
      const rows = center.rows.filter(row => row.group === group.id);
      if (rows.length === 0) return null;
      return <section key={group.id} className="task-center-group" aria-label={group.label} data-testid={`${testIdPrefix}-task-group-${group.id}`}>
        <h4 className="flex items-center gap-2 text-ink-primary"><span>{group.label}</span><span className="text-ink-muted tabular-nums">{center.partial ? '已加载 ' : ''}<AnimatedCount value={rows.length}/> 项</span></h4>
        <ul className="task-center-list">{rows.map(row => <li key={row.key} data-motion-row={row.key}>
            <button type="button" className="task-center-row" data-testid={`${testIdPrefix}-task-open-${row.key}`} disabled={disabled} onClick={() => onOpen(row)}>
              <span className="task-center-row-title"><span className="min-w-0 break-words text-ink-primary">{row.title}</span><DesktopIcon glyph={ArrowUpRight} className="ui-icon-first-line management-row-action text-ink-muted"/></span>
              <span className="task-center-row-meta"><span>{TASK_CENTER_SOURCE_LABELS[row.source]}</span><span>{row.status}</span><time dateTime={row.updatedAt} className="tabular-nums">{formatBeijingDateTime(row.updatedAt)}</time></span>
            </button>
          </li>)}</ul>
      </section>;
    })}
    </ListMotion>
  </section>;
}
