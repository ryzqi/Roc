import {DesktopIcon} from '../../shared/DesktopIcon';
import {StatusBadge} from '../../shared/StatusBadge';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {BranchUp} from 'reicon-react/icons/BranchUp';
import {History} from 'reicon-react/icons/History';
import {Refresh} from 'reicon-react/icons/Refresh';
import {Upload} from 'reicon-react/icons/Upload';
import {X} from 'reicon-react/icons/X';
import { BACKEND_ERROR_CODES } from '../../app/loaded-state';
import type { RocClient } from '../../shared/roc-client';
import { ErrorBar } from '../../shell/ErrorBar';
import { EmptyState } from '../../shell/EmptyState';
import { ConfirmDialog } from '../../shell/ConfirmDialog';
import { useRtkStatus } from '../../workspace/use-rtk-status';
import { useGitWorkspace } from '../../workspace/use-git-workspace';
import {
  buildGitCommitButtonState,
  buildGitSelectionModel,
  groupGitChanges,
  pruneGitSelection,
  selectableGitChanges,
  selectAllGitChanges
} from '../../workspace/git-store';
import { GitBranchSwitcher } from './GitBranchSwitcher';
import { GitChangeLists } from './GitChangeLists';
import { GitFileDiff } from './GitFileDiff';
import {useGitCommitDraftGuard, type GitCommitDrafts} from './git-commit-draft';
import {ActionButton} from '../../shared/form-ui';
import {ActionStatus} from '../../shared/action-status';
import '../tools-workspace.css';

/**
 * Git panel (P3/T3.5) — the whole Git surface, in the top-bar drawer.
 *
 * Having one implementation is deliberate: the alternative was two panels that
 * drift, and the only real difference is how the change list and the diff are
 * arranged.
 *
 * Write actions are gated by `writable` (the P2 `isProjectWritable` predicate):
 * an archived project shows the lists and diffs but cannot stage, commit, push,
 * discard or switch branches — the refusal is visible up front rather than
 * arriving as a backend error after the user has typed a commit message.
 *
 * Confirmations are split by blast radius: `discard` (one file, irreversible)
 * uses the in-app `ConfirmDialog` so the keyboard trap stays inside the panel,
 * while branch create/checkout use the native `shell.confirm` in the main
 * process (see `GitBranchSwitcher`).
 *
 * Commit history has **no backend interface** (B5). What `git.status` gives us is
 * the current branch, and a commit made during this session is remembered; the
 * history section says so explicitly instead of implying the list is complete.
 */

export type GitPanelProps = {
  client: RocClient;
  /** Bound workspace path (absolute), or null when the project has none. */
  workspacePath: string | null;
  /** Archived projects are read-only. */
  writable: boolean;
  /** The shell retains messages after the drawer closes; standalone consumers use a local map. */
  commitDrafts?: GitCommitDrafts;
  /** Registers the operation reader so the shell can guard navigation in the same event. */
  onBusyChange?: (read: (() => boolean) | null) => void;
  /**
   * One layout: the stacked one the top-bar drawer uses.
   *
   * There used to be a `'canvas'` variant for the wide two-pane change view. That view is
   * gone — Git opens as a drawer and nothing else — and two surfaces over one repository
   * meant two `useGitWorkspace` instances whose selections disagreed after an action
   * (which is why the shell had to remember not to mount the drawer while the view was on
   * screen). The stacked layout lists first and diffs below, and the drawer is resizable
   * by widening the window.
   */
  layout: 'drawer';
};

export function GitPanel({commitDrafts, ...props}: GitPanelProps): React.JSX.Element {
  const [localDrafts] = useState<GitCommitDrafts>(() => new Map());
  useGitCommitDraftGuard(localDrafts);
  return <GitPanelContent key={props.workspacePath} {...props} commitDrafts={commitDrafts ?? localDrafts} />;
}

function GitPanelContent({client, workspacePath, writable, layout, commitDrafts, onBusyChange}:
  Omit<GitPanelProps, 'commitDrafts'> & {commitDrafts: GitCommitDrafts}): React.JSX.Element {
  const git = useGitWorkspace(client, workspacePath);
  const rtk = useRtkStatus(client, workspacePath !== null);
  const [commitMessage, setCommitMessage] = useState(() =>
    workspacePath === null ? '' : commitDrafts.get(workspacePath) ?? '');
  const messageRef = useRef(commitMessage);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [diffFocused, setDiffFocused] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);

  useLayoutEffect(() => {
    onBusyChange?.(git.isBusy);
    return () => onBusyChange?.(null);
  }, [git.isBusy, onBusyChange]);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent): void => {
      if (!git.isBusy()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [git.isBusy]);

  const changes = git.snapshot?.changes ?? [];
  const groups = useMemo(() => groupGitChanges(changes), [changes]);
  const selectable = useMemo(() => selectableGitChanges(changes), [changes]);
  const selectionModel = useMemo(() => buildGitSelectionModel(selectable, selectedPaths), [selectable, selectedPaths]);

  // A refresh can remove the path that was selected for a batch; keeping it would
  // make the next batch act on a nonexistent file.
  useEffect(() => {
    setSelectedPaths((current) => {
      const next = pruneGitSelection(changes, current);
      return next.length === current.length ? current : next;
    });
  }, [changes]);

  const busy = git.pending !== null;
  const commitState = buildGitCommitButtonState({
    actionBusy: busy,
    changedFiles: git.snapshot?.changedFiles ?? 0,
    commitMessage,
    writable
  });
  const currentBranch = git.branches?.currentBranch ?? git.snapshot?.branch ?? '';
  const selectedChange = changes.find((change) => change.relativePath === git.selectedPath) ?? null;

  const runCommit = async (): Promise<void> => {
    if (!commitState.enabled || git.isBusy()) {
      return;
    }
    const ok = await git.commit(messageRef.current);
    if (ok) {
      if (workspacePath !== null) commitDrafts.delete(workspacePath);
      messageRef.current = '';
      setCommitMessage('');
      setSelectedPaths([]);
    }
  };

  const header = (
    <div className="tools-git-header flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        disabled={busy || workspacePath === null}
        onClick={() => setBranchOpen((open) => !open)}
        data-testid="git-current-branch"
        aria-expanded={branchOpen}
        title={writable ? '切换或创建分支' : '查看分支'}
        className="flex h-[var(--control-height-compact)] min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)] disabled:opacity-40"
      >
        <DesktopIcon glyph={BranchUp} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate font-mono text-left text-[length:var(--font-meta-size)]">
          {currentBranch.length === 0 ? '无分支信息' : currentBranch}
        </span>
      </button>
      {git.pending === 'push' ? (
        <button
          type="button"
          onClick={() => {if (!git.cancellingPush) void git.cancelPush();}}
          aria-label="取消 Git 推送"
          aria-disabled={git.cancellingPush}
          aria-busy={git.cancellingPush || undefined}
          data-testid="git-cancel-push"
          title={git.cancellingPush ? '正在请求取消当前推送' : '停止当前推送'}
          className="flex min-h-[var(--control-height-compact)] items-center gap-1 rounded-control px-2 text-ink-muted hover:text-ink-primary hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] focus-visible:outline focus-visible:outline-2 aria-disabled:cursor-default aria-disabled:opacity-50"
        >
          {git.cancellingPush ? <StatusBadge tone="processing" label="请求取消中…"/> : <><DesktopIcon glyph={X} />
            <span className="text-[length:var(--font-micro-size)]">取消</span></>}
        </button>
      ) : writable ? (
        <button
          type="button"
          disabled={busy || !writable || workspacePath === null}
          onClick={() => void git.push()}
          data-testid="git-push"
          title={writable ? '推送当前分支' : '项目已归档，无法推送'}
          className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control px-2 text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)] disabled:opacity-40"
        >
          <DesktopIcon glyph={Upload} />
          <span className="text-[length:var(--font-micro-size)]">推送</span>
        </button>
      ) : null}
      <ActionButton
        variant="unstyled"
        disabled={busy || workspacePath === null}
        loading={git.pending === 'refresh'}
        loadingLabel=""
        onClick={() => void git.refresh()}
        aria-label="刷新 Git 状态"
        data-testid="git-refresh"
        className="flex h-[var(--control-height-compact)] w-[var(--control-height-compact)] items-center justify-center rounded-control text-ink-muted hover:text-ink-primary active:bg-[var(--overlay-active)] disabled:opacity-40"
      >
        <DesktopIcon glyph={Refresh} />
      </ActionButton>
    </div>
  );

  const commitBox = writable || commitMessage.length > 0 ? (
    <div className="tools-git-commit flex shrink-0 flex-col gap-1.5">
      <textarea
        value={commitMessage}
        onChange={(event) => {
          if (git.isBusy() || !writable || workspacePath === null) return;
          const message = event.target.value;
          messageRef.current = message;
          if (message.length === 0) commitDrafts.delete(workspacePath);
          else commitDrafts.set(workspacePath, message);
          setCommitMessage(message);
        }}
        disabled={busy}
        readOnly={!writable}
        placeholder="提交信息（必填）"
        aria-label="提交信息"
        rows={1}
        data-testid="git-commit-message"
        className="w-full resize-none rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 py-1.5 text-ink-primary placeholder:text-ink-muted disabled:opacity-60"
      />
      {writable ? <div className="flex items-center gap-2">
        <ActionButton
          variant="unstyled"
          disabled={!commitState.enabled}
          loading={git.pending === 'commit'}
          loadingLabel={<span>提交中…</span>}
          onClick={() => void runCommit()}
          data-testid="git-commit"
          className="inline-flex min-h-[var(--control-height)] items-center gap-2 rounded-control bg-[var(--fill-strong)] px-3 text-[var(--fill-strong-text)] enabled:hover:bg-[var(--fill-strong-hover)] enabled:active:opacity-90 disabled:opacity-40"
        >
          <span>提交（<bdi className="tabular-nums">{(git.snapshot?.changedFiles ?? 0).toLocaleString()}</bdi> 个文件）</span>
        </ActionButton>
        <span className="min-w-0 flex-1 truncate text-ink-muted text-[length:var(--font-micro-size)]">
          {commitState.enabled || git.pending === 'commit' ? '' : commitState.reason}
        </span>
      </div> : null}
    </div>
  ) : null;

  const historySection = (
    <section className="mt-3 border-t-[0.5px] border-line-subtle pt-2" data-testid="git-history">
      <h3 className="flex items-center gap-1.5 px-1 py-0.5 text-ink-muted text-[length:var(--font-micro-size)]">
        <DesktopIcon glyph={History} />
        提交历史
      </h3>
      {git.lastCommit === null ? null : (
        <ActionStatus state="success" className="w-full px-1 py-1 text-ink-muted text-[length:var(--font-micro-size)]" testId="git-last-commit">
          本次会话提交 <span className="font-mono">{git.lastCommit.commitSha.slice(0, 8)}</span>，{' '}
          {git.lastCommit.commitMessage}
        </ActionStatus>
      )}
    </section>
  );

  const footer = (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-t-[0.5px] border-line-subtle px-1 pt-1.5 text-[length:var(--font-micro-size)]"
      data-testid="git-footer"
    >
      {rtk.status === 'idle' ? null : (
        <span
          data-testid="git-rtk-status"
          data-tone={rtk.summary?.tone ?? 'muted'}
          title={rtk.summary?.detail ?? rtk.error ?? ''}
          className={
            rtk.summary?.tone === 'warn'
              ? 'text-[var(--st-warn)]'
              : rtk.summary?.tone === 'ok'
                ? 'text-[var(--st-ok)]'
                : 'text-ink-muted'
          }
        >
          {rtk.status === 'loading' ? 'RTK 状态读取中…' : rtk.status === 'error' ? 'RTK 状态不可用' : rtk.summary?.label}
        </span>
      )}
      {git.diffStatError === null ? null : <span className="text-[var(--st-warn)]">diff --stat：{git.diffStatError}</span>}
      {git.lastPush === null ? null : (
        <ActionStatus state="success" className="text-ink-muted" testId="git-last-push">
          最近推送：{git.lastPush.remoteName}/{git.lastPush.branch}
        </ActionStatus>
      )}
    </div>
  );

  if (workspacePath === null || git.unavailable) {
    /**
     * Two different reasons for the same empty surface. "Not a repository" and "the
     * directory is gone" both need the user to change the working directory, but the
     * second one is not something you fix with `git init` — telling a user their
     * directory has no `.git` when the directory does not exist sends them the wrong
     * way.
     */
    const missingWorkspace = git.errorCode === BACKEND_ERROR_CODES.workspacePathMissing;
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 p-2" data-testid="git-panel" data-state="unavailable">
        <EmptyState
          icon={BranchUp}
          title={
            workspacePath === null
              ? '未绑定工作目录'
              : missingWorkspace
                ? '工作目录不存在'
                : '当前目录不是 Git 仓库'
          }
          testId="git-unavailable"
        />
        {footer}
      </div>
    );
  }

  if (git.phase === 'error') {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 p-2" data-testid="git-panel" data-state="error">
        <ErrorBar
          error={{ level: 'page', message: git.error ?? '读取 Git 状态失败', retry: () => void git.refresh() }}
        />
        {footer}
      </div>
    );
  }

  if (git.phase === 'loading' && git.snapshot === null) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 p-2" data-testid="git-panel" data-state="loading">
        <ActionStatus state="pending" className="text-ink-muted">
          正在读取 Git 状态…
        </ActionStatus>
        {footer}
      </div>
    );
  }

  const diffColumn =
    selectedChange === null ? (
      <EmptyState
        title="选择一个变更文件"
        testId="git-diff-none"
      />
    ) : (
      <GitFileDiff
        client={client}
        workspacePath={workspacePath}
        relativePath={selectedChange.relativePath}
        stateLabel={
          selectedChange.index === '?'
            ? '未跟踪'
            : selectedChange.index !== ' '
              ? '已暂存'
              : '工作区修改'
        }
      />
    );

  const listColumn = (
    <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2" data-testid="git-change-scroll">
      {writable ? null : (
        <p role="note" className="mb-1 px-1 text-[var(--st-warn)] text-[length:var(--font-micro-size)]" data-testid="git-readonly-note">
          项目已归档，只读
        </p>
      )}
      {git.diffStat !== null && git.diffStat.trim().length > 0 ? (
        <details className="tools-disclosure"><summary>变更统计</summary><pre
          data-testid="git-diff-stat"
          className="mb-1 overflow-x-auto rounded-control bg-code-surface px-2 py-1 font-mono text-[length:var(--font-micro-size)] text-[var(--code-text)]"
        >
          {git.diffStat.trimEnd()}
        </pre></details>
      ) : null}
      <GitChangeLists
        groups={groups}
        selectedPath={git.selectedPath}
        selectedPaths={new Set(selectedPaths)}
        busy={busy}
        writable={writable}
        selectablePaths={selectAllGitChanges(selectable)}
        allSelectableSelected={selectionModel.allSelectableSelected}
        onSelect={git.selectFile}
        onToggleSelected={(relativePath, checked) =>
          setSelectedPaths((current) =>
            checked
              ? current.includes(relativePath)
                ? current
                : [...current, relativePath]
              : current.filter((path) => path !== relativePath)
          )
        }
        onSelectAll={() => setSelectedPaths(selectAllGitChanges(selectable))}
        onClearSelection={() => setSelectedPaths([])}
        onStage={(paths) => void git.stage(paths)}
        onUnstage={(path) => void git.unstage(path)}
        onDiscard={(path) => setDiscardTarget(path)}
      />
      {git.lastCommit === null ? null : historySection}
    </div>
  );

  return (
    <div
      className="tools-git-panel flex h-full min-h-0 flex-col gap-2 p-2"
      data-testid="git-panel"
      data-layout={layout}
      data-state="ready"
    >
      {header}
      {git.pending === 'push' ? <ActionStatus state="pending" icon={git.cancellingPush ? null : undefined}
        className="shrink-0 px-1 text-ink-muted text-[length:var(--font-micro-size)]" testId="git-push-status">
        {git.cancellingPush ? '正在请求取消推送…' : '正在推送…'}
      </ActionStatus> : null}
      {commitBox}
      {git.actionError === null || discardTarget !== null ? null : (
        <ErrorBar error={{level: 'page', message: git.actionError}} onDismiss={git.clearActionError} />
      )}
      {branchOpen ? (
        <GitBranchSwitcher
          client={client}
          workspacePath={workspacePath}
          branchInfo={git.branches}
          currentBranch={currentBranch}
          busy={busy}
          writable={writable}
          onCheckoutBranch={git.checkoutBranch}
          onCreateBranch={git.createBranch}
          onClose={() => setBranchOpen(false)}
        />
      ) : null}

      <div className="tools-git-workspace" data-diff-focused={diffFocused}>
        <div className="tools-git-list">{listColumn}</div>
        <section className="tools-git-diff" aria-label="文件差异">
          <div className="tools-git-diff-toolbar"><h2>文件差异</h2><button type="button" onClick={()=>setDiffFocused(value=>!value)} aria-pressed={diffFocused} disabled={selectedChange===null} data-testid="git-diff-focus">{diffFocused?'返回变更列表':'展开差异'}</button></div>
          {diffColumn}
        </section>
      </div>

      {footer}

      <ConfirmDialog
        open={writable && discardTarget !== null}
        title="丢弃改动？"
        message={`将丢弃 ${discardTarget ?? ''} 中未提交的改动。`}
        detail="已暂存的内容也会一并丢弃，无法撤销。"
        confirmLabel="丢弃改动"
        pending={git.pending === 'discard'}
        confirmDisabled={busy || !writable}
        error={git.actionError}
        tone="destructive"
        testId="git-discard-confirm"
        onCancel={() => { git.clearActionError(); setDiscardTarget(null); }}
        onConfirm={async () => {
          if (writable && discardTarget !== null && await git.discard(discardTarget)) setDiscardTarget(null);
        }}
      />
    </div>
  );
}
