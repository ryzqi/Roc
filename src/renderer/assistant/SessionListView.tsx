import {ListMotion} from '../shared/ListMotion';
import {DesktopIcon} from '../shared/DesktopIcon';
import {useScrollPause} from '../shared/hooks/use-scroll-pause';
import { useRef, useState } from 'react';
import {Messages} from 'reicon-react/icons/Messages';
import {Plus} from 'reicon-react/icons/Plus';
import {Search} from 'reicon-react/icons/Search';
import {Trash2} from 'reicon-react/icons/Trash2';
import type { RocClient } from '../shared/roc-client';
import { formatRelativeBeijing } from '../shared/format';
import { ConfirmDialog } from '../shell/ConfirmDialog';
import { EmptyState } from '../shell/EmptyState';
import { useChatThreads } from './use-chat-threads';
import './assistant-workspace.css';

/**
 * 会话 tab (T4.7): the assistant's chat threads.
 *
 * Ownership split that matters: the **shell** owns which thread is selected (the sidebar
 * chooses it, the assistant panel renders it), so this view only reports clicks. Deleting is
 * the one destructive action and goes through `ConfirmDialog` — it removes the thread's
 * history for good, which the dialog says out loud.
 *
 * Renaming is deliberately absent (backend order B3): the backend has no rename call, and a
 * local-only rename would silently revert.
 */
export type SessionListViewProps = {
  client: RocClient;
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  /** Clears the selection so the next prompt starts a fresh thread (T4.7). */
  onStartNewThread: () => void;
  /** Called after a delete so the shell can drop a selection that no longer exists. */
  onThreadDeleted: (threadId: string) => void;
};

export function SessionListView({
  client,
  activeThreadId,
  onSelectThread,
  onStartNewThread,
  onThreadDeleted
}: SessionListViewProps): React.JSX.Element {
  const motionRoot = useRef<HTMLDivElement>(null);
  const scrollPause = useScrollPause<HTMLUListElement>();
  const threads = useChatThreads(client);
  const [query, setQuery] = useState('');
  const shown = threads.threads.filter(thread => thread.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);

  return (
    <div ref={motionRoot} className="session-browser flex h-full min-h-0 flex-col" data-testid="session-list">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={onStartNewThread}
          data-testid="session-new"
          className="ui-press flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]"
        >
          <DesktopIcon glyph={Plus} />
          <span className="text-[length:var(--font-meta-size)]">新建会话</span>
        </button>
        {threads.status === 'ready' || threads.threads.length > 0 ? <span className="min-w-0 flex-1 truncate text-ink-muted text-[length:var(--font-micro-size)]">
          {threads.threads.length} 个会话
        </span> : null}
      </div>
      {threads.status === 'loading' && threads.threads.length === 0 ? (
        <p className="px-3 py-4 text-ink-muted" role="status" data-testid="session-list-loading">
          正在读取会话…
        </p>
      ) : threads.error !== null ? (
        <div className="px-3 py-4">
          <p role="alert" className="text-[var(--st-bad)] text-[length:var(--font-meta-size)]" data-testid="session-list-error">
            {threads.error}
          </p>
          <button
            type="button"
            onClick={threads.reload}
            className="ui-press mt-2 h-[var(--control-height-compact)] rounded-control border-[0.5px] border-line-default px-2 text-ink-primary hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]"
          >
            <span className="text-[length:var(--font-meta-size)]">重试</span>
          </button>
        </div>
      ) : <>
      <label className="session-search">
        <DesktopIcon glyph={Search}/>
        <input aria-label="搜索会话" placeholder="搜索会话" value={query} onChange={event => setQuery(event.target.value)}/>
        {query ? <button className="ui-press" type="button" onClick={() => setQuery('')}>清空</button> : null}
      </label>
      {threads.threads.length === 0 ? <EmptyState compact icon={Messages} title="暂无会话" testId="sidebar-empty-sessions"/> : null}
      {threads.threads.length > 0 && shown.length === 0 ? <p role="status" className="px-3 py-4 text-ink-muted">没有匹配的会话</p> : null}
      <ListMotion regionRef={motionRoot} scope={client} ids={shown.map(thread => thread.id)}>
      <ul ref={scrollPause} className="session-results min-h-0 flex-1 overflow-y-auto py-1">
        {shown.map((thread) => {
          const active = thread.id === activeThreadId;
          return (
            <li data-motion-row={thread.id} key={thread.id} className="session-row group flex items-center">
              <button
                type="button"
                onClick={() => onSelectThread(thread.id)}
                title={thread.title}
                data-testid={`session-row-${thread.id}`}
                aria-current={active ? 'true' : undefined}
                className={
                  ['ui-press', active
                    ? 'flex min-w-0 flex-1 flex-col items-start gap-1 rounded-control bg-accent-soft px-2 py-1 text-left active:bg-[var(--accent-soft-strong)]'
                    : 'flex min-w-0 flex-1 flex-col items-start gap-1 rounded-control px-2 py-1 text-left hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]'].join(' ')
                }
              >
                <span className="session-title text-[length:var(--font-ui-size)]">{thread.title}</span>
                <span className="text-ink-muted text-[length:var(--font-micro-size)]">
                  {formatRelativeBeijing(thread.updatedAt)}
                </span>
              </button>
              <button
                type="button"
                disabled={threads.removing === thread.id}
                onClick={() => setPendingDelete({ id: thread.id, title: thread.title })}
                aria-label={`删除会话 ${thread.title}`}
                data-testid={`session-delete-${thread.id}`}
                className="session-delete ui-press mr-1 flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:text-[var(--st-bad)] active:bg-[var(--overlay-active)] disabled:opacity-40"
              >
                <DesktopIcon glyph={Trash2} />
              </button>
            </li>
          );
        })}
      </ul>
      </ListMotion>
      </>}

      {threads.removeError === null ? null : (
        <p role="alert" className="px-3 pb-2 text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
          {threads.removeError}
        </p>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除会话？"
        message={`将删除「${pendingDelete?.title ?? ''}」的全部消息记录。`}
        detail="该操作不可恢复。"
        confirmLabel="删除会话"
        tone="destructive"
        testId="session-delete-confirm"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (target !== null) {
            void threads.remove(target.id).then((ok) => {
              if (ok) {
                onThreadDeleted(target.id);
              }
            });
          }
        }}
      />
    </div>
  );
}
