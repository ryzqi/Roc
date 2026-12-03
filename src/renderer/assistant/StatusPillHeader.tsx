import type {RefObject} from 'react';
import {DesktopIcon} from '../shared/DesktopIcon';
import {AnimatedCount} from '../shared/AnimatedCount';
import {StatusBadge} from '../shared/StatusBadge';
import {MessageProgramming} from 'reicon-react/icons/MessageProgramming';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {Minimize} from 'reicon-react/icons/Minimize';
import {Plus} from 'reicon-react/icons/Plus';
import type { ChatRunState } from './run-state';

export type StatusPillHeaderProps = {
  projectName: string | null;
  conversationTitle: string | null;
  stageLabel?: string | null;
  runStatus: ChatRunState['status'];
  statusLabel: string | null;
  messageCount: number;
  timelineOpen: boolean;
  timelineTriggerRef?: RefObject<HTMLButtonElement | null>;
  onToggleTimeline: () => void;
  onNewThread?: () => void;
  onResetWidth?: () => void;
};

export function StatusPillHeader({projectName, conversationTitle, stageLabel, runStatus, statusLabel, messageCount, timelineOpen, timelineTriggerRef, onToggleTimeline, onNewThread, onResetWidth}: StatusPillHeaderProps): React.JSX.Element {
  const running = runStatus === 'running' || runStatus === 'recovering';
  const failed = runStatus === 'failed';
  const summary = statusLabel ?? '执行记录';
  const context = [projectName, stageLabel].filter(Boolean).join('，');
  return <header className="assistant-status-header relative flex h-10 shrink-0 items-center gap-2 px-4" data-testid="assistant-status-header">
    <DesktopIcon glyph={MessageProgramming} className="shrink-0 text-ink-muted" />
    <h2 className="assistant-context min-w-0 flex-1 truncate text-[length:var(--font-h2-size)] font-semibold text-ink-primary" data-testid="assistant-context" title={conversationTitle ?? (context || '研究助手')}>{conversationTitle ?? '研究助手'}</h2>
    {onNewThread === undefined ? null : <button type="button" onClick={onNewThread} aria-label="新建会话" title="新建会话" data-testid="assistant-new-thread" className="flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"><DesktopIcon glyph={Plus} /></button>}
    {onResetWidth === undefined ? null : <button type="button" onClick={onResetWidth} aria-label="重置助手宽度" title="重置助手宽度" data-testid="assistant-reset-width" className="assistant-reset-width flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"><DesktopIcon glyph={Minimize} /></button>}
    <button ref={timelineTriggerRef} type="button" onClick={onToggleTimeline} aria-label={`${summary}，${messageCount} 条消息`} aria-expanded={timelineOpen} aria-controls="assistant-execution-timeline" data-testid="assistant-status-pill" className={`assistant-status-pill flex min-w-0 max-w-[48%] items-center gap-1 rounded-control px-2 py-1 text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] ${failed ? 'text-[var(--st-bad)]' : 'text-ink-muted'}`} title={`${summary}，${messageCount} 条消息`}>
      {running ? <span className="inline-flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
        <StatusBadge tone="processing" label={summary} compact/>
      </span> : null}
      {statusLabel === null ? <span className="min-w-0 truncate">{summary}</span> : <span className="min-w-0 truncate" data-testid="assistant-run-status" data-status={runStatus}>{summary}</span>}
      <span className="shrink-0 tabular-nums" aria-hidden="true" data-testid="assistant-message-count"><AnimatedCount value={messageCount}/> 条</span>
      <DesktopIcon glyph={ChevronDown} className={`assistant-timeline-chevron shrink-0 ${timelineOpen ? 'rotate-180' : ''}`} />
    </button>
  </header>;
}
