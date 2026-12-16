import {ListMotion} from '../shared/ListMotion';
import {AnimatedCount} from '../shared/AnimatedCount';
import {DesktopIcon} from '../shared/DesktopIcon';
import {useScrollPause} from '../shared/hooks/use-scroll-pause';
import { useEffect, useRef, useState } from 'react';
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
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle ? threads.threads.filter(thread => thread.title.toLocaleLowerCase().includes(needle)) : threads.threads;
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);
  const focusAfterDelete = useRef(false);
  useEffect(() => {
    if (pendingDelete === null && focusAfterDelete.current) {
      focusAfterDelete.current = false;
      searchRef.current?.focus({preventScroll: true});
    }
  }, [pendingDelete]);
  const clearQuery = (): void => {
    setQuery('');
    searchRef.current?.focus({preventScroll: true});
  };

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
        {threads.hasSnapshot ? <span role="status" className="min-w-0 flex-1 truncate tabular-nums text-ink-muted text-[length:var(--font-meta-size)]">
          {needle ? '匹配 ' : ''}<AnimatedCount value={shown.length}/> 个会话
        </span> : null}
      </div>
      {threads.status === 'loading' && !threads.hasSnapshot ? (
        <p className="px-3 py-4 text-ink-muted" role="status" data-testid="session-list-loading">
          正在读取会话…
        </p>
      ) : threads.error !== null ? (
        <div className="px-3 py-4">
          <p role="alert" className="wrap-anywhere text-status-danger-ink text-[length:var(--font-meta-size)]" data-testid="session-list-error">
            {threads.hasSnapshot ? '刷新会话失败，保留上次结果。' : null}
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
      ) : null}
      {threads.hasSnapshot ? <>
      <div className="session-search">
        <DesktopIcon glyph={Search}/>
        <input ref={searchRef} aria-label="搜索会话" placeholder="搜索会话标题" enterKeyHint="search" value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Escape' || !query || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            event.stopPropagation();
            clearQuery();
          }}/>
        {query ? <button className="ui-press" type="button" onClick={clearQuery}>清空</button> : null}
      </div>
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
      </> : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除会话？"
        message={`将永久删除「${pendingDelete?.title ?? ''}」及其消息、草稿和运行记录。`}
        detail="与此会话关联的后台任务也会删除，无法恢复。"
        confirmLabel="删除会话"
        pending={threads.removing !== null}
        error={threads.removeError}
        tone="destructive"
        testId="session-delete-confirm"
        onCancel={() => {
          threads.clearRemoveError();
          setPendingDelete(null);
        }}
        onConfirm={async () => {
          if (!pendingDelete || !(await threads.remove(pendingDelete.id))) return;
          focusAfterDelete.current = true;
          setPendingDelete(null);
          onThreadDeleted(pendingDelete.id);
        }}
      />
    </div>
  );
}
