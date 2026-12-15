import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BackgroundTask, BackgroundTaskPreview, ScheduledTaskRun, SchedulerStatus } from '../../shared/types';
import type { AsyncStatus } from '../app/use-async-resource';
import { errorMessage } from '../app/loaded-state';
import type { RocClient } from '../shared/roc-client';
import { getTaskActionAvailability } from '../tasks/task-model';
import {
  createBackgroundTask,
  dispatchTaskAction,
  getSchedulerStatus,
  listBackgroundTasks,
  listScheduledRuns,
  previewBackgroundTask,
  updateBackgroundTask,
  type TaskListAction
} from '../tasks/task-store';
import {
  draftFromTask,
  emptyTaskDraft,
  toPreviewRequest,
  toUpdatePatch,
  validateTaskDraft,
  type TaskDraft,
  type TaskDraftIssue
} from './background-task-model';

/**
 * Background-task management data (P9/T9.4).
 *
 * ## Why this is not `useTasksStore`
 *
 * P6's board reads `task.active.list` (an `ActiveTaskItem` summary) and one task's detail; the
 * management surface needs **every** background task — including failed, cancelled and archived
 * ones, which is where the actions (resume/cancel/delete) actually live — so it reads
 * `task.background.list`. Both surfaces share the wrappers, the action dispatcher and the
 * `tasks.onUpdated` push channel, which is the part that must not be copied (P4/P5/P7 each lost a
 * panel to a one-shot snapshot read).
 *
 * ## The create flow is preview-first
 *
 * `tasks.createBackgroundTaskPreview` returns the facts the user is being asked to accept —
 * `scheduled`, `cronExpression`, `nextRunAt`, `riskLevel`, `requiresConfirmation` — and the same
 * request object is then sent to `createBackgroundTask`. Nothing in between is recomputed here,
 * so what was previewed is what gets created.
 */

type ActionArgs = [action: Exclude<TaskListAction, 'cancel'>, taskId: string] |
  [action: 'cancel', taskId: string, stillConfirmed: (task: BackgroundTask) => boolean];

export type BackgroundTasksStore = {
  status: AsyncStatus;
  error: string | null;
  tasks: BackgroundTask[];
  scheduler: SchedulerStatus | null;
  reload: () => void;
  selectedId: string | null;
  select: (taskId: string | null) => void;
  selected: BackgroundTask | null;
  runs: ScheduledTaskRun[];
  runsStatus: AsyncStatus;
  runsError: string | null;
  reloadRuns: () => void;
  mode: 'create' | 'edit' | null;
  draft: TaskDraft | null;
  dirty: boolean;
  busy: boolean;
  isBusy: () => boolean;
  issues: TaskDraftIssue[];
  startCreate: () => void;
  startEdit: (task: BackgroundTask) => void;
  cancelEdit: () => void;
  setDraft: (next: TaskDraft) => void;
  preview: BackgroundTaskPreview | null;
  previewPending: boolean;
  previewError: string | null;
  runPreview: () => Promise<boolean>;
  create: { pending: boolean; error: string | null; run: () => Promise<boolean> };
  update: { pending: boolean; error: string | null; run: () => Promise<boolean> };
  action: { pending: boolean; error: string | null; run: (...args: ActionArgs) => Promise<boolean> };
};

export function useBackgroundTasks(client: RocClient, workspacePath: string | null): BackgroundTasksStore {
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [status, setStatus] = useState<AsyncStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ScheduledTaskRun[]>([]);
  const [runsStatus, setRunsStatus] = useState<AsyncStatus>('idle');
  const [runsError, setRunsError] = useState<string | null>(null);
  const [runsNonce, setRunsNonce] = useState(0);

  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const editingId = useRef<string | null>(null);
  const [draft, setDraftState] = useState<TaskDraft | null>(null);
  const [preview, setPreview] = useState<BackgroundTaskPreview | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const operationLock = useRef(false);
  const baseline = useRef<TaskDraft | null>(null);
  const previewInput = useRef<ReturnType<typeof toPreviewRequest> | null>(null);
  const busy = pending || previewPending || actionPending;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(baseline.current);

  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const reload = useCallback(() => {
    setNonce((current) => current + 1);
  }, []);
  const reloadRuns = useCallback(() => {
    setRunsNonce((current) => current + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    void (async () => {
      try {
        const [list, schedulerStatus] = await Promise.all([listBackgroundTasks(client), getSchedulerStatus(client)]);
        if (cancelled) {
          return;
        }
        if (!list.ok) {
          setStatus('error');
          setError(list.error.message);
          return;
        }
        setTasks(list.data);
        // The scheduler read is allowed to fail on its own: the list is still useful without it.
        setScheduler(schedulerStatus.ok ? schedulerStatus.data : null);
        setStatus('ready');
        setError(null);
      } catch (caught) {
        if (!cancelled) {
          setStatus('error');
          setError(errorMessage(caught));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, nonce]);

  /** Push refresh: a run started elsewhere (or by the scheduler) must appear without a reload. */
  useEffect(
    () =>
      client.api.tasks.onUpdated(() => {
        if (!mountedRef.current) {
          return;
        }
        setNonce((current) => current + 1);
        setRunsNonce((current) => current + 1);
      }),
    [client]
  );

  useEffect(() => {
    if (selectedId === null) {
      setRuns([]);
      setRunsStatus('idle');
      setRunsError(null);
      return;
    }
    let cancelled = false;
    setRunsStatus('loading');
    void (async () => {
      try {
        const result = await listScheduledRuns(client, { taskId: selectedId, limit: 20 });
        if (cancelled) {
          return;
        }
        if (!result.ok) {
          setRunsStatus('error');
          setRunsError(result.error.message);
          return;
        }
        setRuns(result.data);
        setRunsStatus('ready');
        setRunsError(null);
      } catch (caught) {
        if (!cancelled) {
          setRunsStatus('error');
          setRunsError(errorMessage(caught));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, selectedId, runsNonce]);

  const selected = useMemo(
    () => tasks.find((task) => task.id === selectedId) ?? null,
    [tasks, selectedId]
  );

  const issues = useMemo(() => (draft === null ? [] : validateTaskDraft(draft, workspacePath)), [draft, workspacePath]);

  const setDraft = useCallback((next: TaskDraft) => {
    if (operationLock.current) return;
    setDraftState(next);
    previewInput.current = null;
    setPreview(null);
    setPreviewError(null);
    setMutationError(null);
  }, []);

  const startCreate = useCallback(() => {
    if (operationLock.current) return;
    editingId.current = null;
    setMode('create');
    setSelectedId(null);
    const next = emptyTaskDraft();
    baseline.current = next;
    setDraftState(next);
    previewInput.current = null;
    setPreview(null);
    setPreviewError(null);
    setMutationError(null);
  }, []);

  const startEdit = useCallback((task: BackgroundTask) => {
    if (operationLock.current) return;
    editingId.current = task.id;
    setMode('edit');
    setSelectedId(task.id);
    const next = draftFromTask(task);
    baseline.current = next;
    setDraftState(next);
    previewInput.current = null;
    setPreview(null);
    setPreviewError(null);
    setMutationError(null);
  }, []);

  const cancelEdit = useCallback(() => {
    if (operationLock.current) return;
    editingId.current = null;
    setMode(null);
    baseline.current = null;
    previewInput.current = null;
    setDraftState(null);
    setPreview(null);
    setPreviewError(null);
    setMutationError(null);
  }, []);

  const runPreview = useCallback(async (): Promise<boolean> => {
    if (operationLock.current || draft === null || workspacePath === null || issues.length > 0) {
      return false;
    }
    operationLock.current = true;
    const input = toPreviewRequest(draft, workspacePath);
    previewInput.current = null;
    setPreview(null);
    setPreviewPending(true);
    setPreviewError(null);
    try {
      const result = await previewBackgroundTask(client, input);
      if (!mountedRef.current) return false;
      if (!result.ok) {
        setPreviewError(result.error.message);
        return false;
      }
      setPreview(result.data);
      previewInput.current = input;
      return true;
    } catch (caught) {
      if (mountedRef.current) setPreviewError(errorMessage(caught));
      return false;
    } finally {
      operationLock.current = false;
      if (mountedRef.current) setPreviewPending(false);
    }
  }, [client, draft, issues.length, workspacePath]);

  const create = useCallback(async (): Promise<boolean> => {
    const input = previewInput.current;
    if (operationLock.current || input === null || draft === null || workspacePath === null || issues.length > 0) {
      return false;
    }
    operationLock.current = true;
    setPending(true);
    setMutationError(null);
    try {
      const result = await createBackgroundTask(client, input);
      if (!mountedRef.current) return false;
      if (!result.ok) {
        setMutationError(result.error.message);
        return false;
      }
      setMode(null);
      baseline.current = null;
      previewInput.current = null;
      setDraftState(null);
      setPreview(null);
      setSelectedId(result.data.id);
      reload();
      return true;
    } catch (caught) {
      if (mountedRef.current) setMutationError(errorMessage(caught));
      return false;
    } finally {
      operationLock.current = false;
      if (mountedRef.current) setPending(false);
    }
  }, [client, draft, issues.length, reload, workspacePath]);

  const update = useCallback(async (): Promise<boolean> => {
    const taskId = editingId.current;
    if (operationLock.current || draft === null || workspacePath === null || taskId === null || issues.length > 0) {
      return false;
    }
    if (draft.reason.trim().length === 0) {
      setMutationError('修改后台任务必须填写原因。');
      return false;
    }
    operationLock.current = true;
    setPending(true);
    setMutationError(null);
    try {
      const result = await updateBackgroundTask(client, {
        taskId,
        patch: toUpdatePatch(draft, workspacePath),
        reason: draft.reason.trim()
      });
      if (!mountedRef.current) return false;
      if (!result.ok) {
        setMutationError(result.error.message);
        return false;
      }
      setMode(null);
      editingId.current = null;
      baseline.current = null;
      previewInput.current = null;
      setDraftState(null);
      reload();
      return true;
    } catch (caught) {
      if (mountedRef.current) setMutationError(errorMessage(caught));
      return false;
    } finally {
      operationLock.current = false;
      if (mountedRef.current) setPending(false);
    }
  }, [client, draft, issues.length, reload, workspacePath]);

  const select = useCallback((taskId: string | null) => {
    if (operationLock.current) return;
    setSelectedId(taskId);
  }, []);

  const runAction = useCallback(
    async (...[action, taskId, stillConfirmed]: ActionArgs): Promise<boolean> => {
      if (!mountedRef.current || operationLock.current) return false;
      operationLock.current = true;
      setActionPending(true);
      setActionError(null);
      try {
        if (action === 'cancel') {
          // A scheduler or another window may have changed the task since the dialog opened.
          const list = await listBackgroundTasks(client);
          if (!mountedRef.current) return false;
          if (!list.ok) {setActionError(list.error.message); return false;}
          const task = list.data.find(item => item.id === taskId);
          if (!task || !getTaskActionAvailability(task.status).cancel || !stillConfirmed(task)) {
            setActionError('任务或选择已变化，未终止任务。请重新核对。');
            reload();
            return false;
          }
        }
        const result = await dispatchTaskAction(client, action, taskId);
        if (!mountedRef.current) return false;
        if (!result.ok) {
          setActionError(result.error.message);
          return false;
        }
        if (action === 'delete' && selectedId === taskId) {
          setSelectedId(null);
        }
        reload();
        reloadRuns();
        return true;
      } catch (caught) {
        if (mountedRef.current) setActionError(errorMessage(caught));
        return false;
      } finally {
        operationLock.current = false;
        if (mountedRef.current) setActionPending(false);
      }
    },
    [client, reload, reloadRuns, selectedId]
  );

  return useMemo(
    () => ({
      status,
      error,
      tasks,
      scheduler,
      reload,
      selectedId,
      select,
      selected,
      runs,
      runsStatus,
      runsError,
      reloadRuns,
      mode,
      draft,
      dirty,
      busy,
      isBusy: () => operationLock.current,
      issues,
      startCreate,
      startEdit,
      cancelEdit,
      setDraft,
      preview,
      previewPending,
      previewError,
      runPreview,
      create: { pending, error: mutationError, run: create },
      update: { pending, error: mutationError, run: update },
      action: { pending: actionPending, error: actionError, run: runAction }
    }),
    [
      status,
      error,
      tasks,
      scheduler,
      reload,
      selectedId,
      select,
      selected,
      runs,
      runsStatus,
      runsError,
      reloadRuns,
      mode,
      draft,
      dirty,
      busy,
      issues,
      startCreate,
      startEdit,
      cancelEdit,
      setDraft,
      preview,
      previewPending,
      previewError,
      runPreview,
      pending,
      mutationError,
      create,
      update,
      actionPending,
      actionError,
      runAction
    ]
  );
}
