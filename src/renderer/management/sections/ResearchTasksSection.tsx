import {DetailsMotion} from '../../shared/DetailsMotion';
import {ListMotion} from '../../shared/ListMotion';
import {ChoiceField} from '../../shared/ChoiceField';
import { useEffect, useId, useRef, useState } from 'react';
import type { ResearchTaskExecutionDiagnostics } from '../../../shared/schemas/research-task-diagnostics';
import type { ResearchTask, ResearchTaskEvent } from '../../../shared/schemas/research-tasks';
import { useAsyncResource } from '../../app/use-async-resource';
import type {AppViewId} from '../../app/routes';
import { STAGE_LABELS } from '../../project/project-store';
import { TaskSummary, TaskUsage } from '../../research/tasks/TaskSummary';
import {researchTaskPresentation} from '../../research/tasks/task-presentation';
import { TaskControls } from '../../research/tasks/TaskControls';
import {TaskExecutionObservations} from '../../research/tasks/TaskExecutionObservations';
import {TaskDiagnosticsExportButton} from '../../research/tasks/TaskDiagnosticsExportButton';
import {TaskFactsPanel} from '../../research/tasks/TaskFactsPanel';
import {TaskGraph} from '../../research/tasks/TaskGraph';
import { useTaskDiagnostics } from '../../research/tasks/use-task-diagnostics';
import {ActionButton, FormSection, formSelectClass} from '../../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../../shared/action-status';
import { formatBeijingDateTime } from '../../shared/format';
import type { RocClient } from '../../shared/roc-client';
import type {OpenResearchArtifact} from '../../artifacts/artifact-interactions';
import {ManagementEditorBoundary, useManagementEditor} from '../management-editor-guard';
import {requestManagementEditorChange} from '../management-interactions';

const executionLabels = {
  chat: '主助手', stage: '科研阶段', experiment: '实验', figure: '图稿', export: '导出', review_search: '综述查询'
};
const executionStatusLabels: Record<ResearchTaskExecutionDiagnostics['status'], string> = {
  queued: '排队中', preparing: '准备中', ready: '就绪', running: '运行中', recovering: '恢复中',
  waiting_user: '等待用户', dispatch_pending: '等待调度', waiting_next_turn: '等待下一轮',
  completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '运行中断',
  pending_confirmation: '等待确认', paused: '已暂停', draft: '草稿', archived: '已归档',
  complete: '检索完成', partial: '检索覆盖不完整', cancelling: '正在取消'
};
const eventLabels: Record<ResearchTaskEvent['eventType'], string> = {
  task_created: '创建任务', task_status: '任务状态', execution_linked: '关联执行', call_linked: '关联调用',
  call_reserved: '调用预留', call_settled: '调用结算', call_unknown: '调用消费未知',
  plan_approved: '计划已批准', source_invalidated: '来源已失效', claim_reviewed: '论断已审核',
  quality_gate: '质量检查', effect_committed: '操作已确认', node_claimed: '节点已领取', lease_expired: '租约已过期',
  node_output: '节点结果已保存', node_accepted: '节点结果审核'
};
const number = new Intl.NumberFormat('zh-CN');

function ExecutionTree({ executions, client, onOpenArtifact }: { executions: ResearchTaskExecutionDiagnostics[]; client: RocClient; onOpenArtifact: OpenResearchArtifact | undefined }): React.JSX.Element {
  const children = new Map<string | null, ResearchTaskExecutionDiagnostics[]>();
  for (const execution of executions) {
    const association = execution.association;
    const parent = association.parentKind === null ? null : `${association.parentKind}:${association.parentExecutionId}`;
    const siblings = children.get(parent) ?? [];
    siblings.push(execution);
    children.set(parent, siblings);
  }
  const render = (parent: string | null): React.JSX.Element => (
    <ol className={parent === null ? 'grid gap-2' : 'grid gap-2 pl-4 pt-2'}>
      {(children.get(parent) ?? []).map(execution => {
        const association = execution.association;
        const key = `${association.kind}:${association.executionId}`;
        return (
          <li key={key} className="grid gap-1" data-testid="mgmt-task-execution">
            <div className="flex flex-wrap justify-between gap-2 text-ink-primary">
              <span>{execution.stage === null ? executionLabels[association.kind] : STAGE_LABELS[execution.stage]}</span>
              <span>{executionStatusLabels[execution.status]}</span>
            </div>
            <p className="break-all font-mono text-ink-muted text-[length:var(--font-meta-size)]">{association.executionId}</p>
            {execution.modelId === null ? null : <p className="text-ink-muted">{execution.providerId} / {execution.modelId}</p>}
            <p className="tabular-nums text-ink-muted text-[length:var(--font-meta-size)]">
              开始 {execution.startedAt === null ? '未开始' : formatBeijingDateTime(execution.startedAt)}
              {' / 结束 '}{execution.endedAt === null ? '未结束' : formatBeijingDateTime(execution.endedAt)}
              {execution.startedAt === null || execution.endedAt === null ? '' :
                ` / 耗时 ${number.format(new Date(execution.endedAt).getTime() - new Date(execution.startedAt).getTime())} ms`}
            </p>
            {execution.error === null ? null : <p className="break-words text-[var(--st-bad)]">{execution.error}</p>}
            {execution.artifacts.length === 0 ? null : (
              <ul className="grid gap-1 text-ink-muted" aria-label="工件">
                {execution.artifacts.map(artifact => <li key={artifact.id} className="grid gap-1 break-all font-mono">
                  {artifact.state === 'present' && onOpenArtifact !== undefined ? <button type="button"
                    className="text-left underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus-ring"
                    data-testid={`mgmt-task-artifact-${artifact.id}`} onClick={() => onOpenArtifact({projectId: association.projectId,
                      artifactId: artifact.id, expectedVersion: artifact.version}, () => undefined)}>工件 {artifact.id}</button> : <span>工件 {artifact.id}</span>}
                  <span className="text-ink-muted">{artifact.state === 'missing' ? '工件已缺失' : `当前版本 ${artifact.version}`} / 执行时版本未知</span>
                </li>)}
              </ul>
            )}
            <TaskExecutionObservations client={client} execution={execution} />
            {children.has(key) ? render(key) : null}
          </li>
        );
      })}
    </ol>
  );
  return <div data-testid="mgmt-task-tree">{render(null)}</div>;
}

function TaskDetail({ client, projectId, taskId, onOpenArtifact }: {
  client: RocClient; projectId: string; taskId: string; onOpenArtifact: OpenResearchArtifact | undefined;
}): React.JSX.Element {
  const resource = useTaskDiagnostics(client, { projectId, taskId });
  const [afterSequence, setAfterSequence] = useState(0);
  const [previousEvents, setPreviousEvents] = useState<ResearchTaskEvent[]>([]);
  const events = useAsyncResource(
    JSON.stringify(['task-events', projectId, taskId, afterSequence]),
    () => client.api.research.getTaskEvents({ projectId, taskId, afterSequence, limit: 50 }),
    { label: '读取任务事件' }
  );
  const consumedEvents = useRef<object | null>(null);
  const reloadEvents = events.reload;
  useEffect(() => client.api.research.onTaskUpdated(event => {
    if (event.projectId === projectId && event.taskId === taskId) reloadEvents();
  }), [client, projectId, taskId, reloadEvents]);

  const refresh = (): void => {
    consumedEvents.current = events.data;
    setPreviousEvents([]);
    setAfterSequence(0);
    resource.reload();
    events.reload();
  };
  const refreshing = resource.status === 'loading' || events.status === 'loading';
  return (
    <div className="grid gap-3" data-testid="mgmt-task-detail" aria-busy={refreshing}>
      <ActionButton variant="compact" className="justify-self-start" loading={refreshing} loadingLabel="正在刷新任务详情…"
        data-testid="mgmt-task-refresh" onClick={refresh}>刷新任务详情</ActionButton>
      {resource.status === 'loading' ? <ActionStatus state="pending" testId="mgmt-task-feedback" className="text-ink-muted">
        {resource.data === null ? '正在读取任务详情…' : '正在刷新任务详情…'}
      </ActionStatus> : null}
      <FeedbackMotion>{resource.status === 'error' ? <ActionStatus state="error" testId="mgmt-task-feedback" className="text-[var(--st-bad)]">
        {resource.error}
      </ActionStatus> : null}</FeedbackMotion>
      {resource.data === null ? null : (
          <>
            <TaskSummary data={resource.data} onOpenArtifact={onOpenArtifact} />
            {resource.data.recoveryIssues.length === 0 ? null : <ul role="status" className="grid gap-1 text-ink-muted">
              {resource.data.recoveryIssues.map(issue => <li key={issue}>{({
                historical_execution_not_resumable: '历史执行仅供查看，请新建任务以重新执行。',
                research_execution_intent_uncommitted: '执行关联尚未完成，无法继续。',
                research_stage_inputs_stale: '执行输入或审批已变更，请重新确认后新建任务。',
                research_stage_snapshot_invalid: '执行快照校验失败，无法继续。',
                research_scientific_review_stale: '审稿来源或人工判断已变更，请基于当前稿件新建审稿任务。',
                agent_tool_effect_receipt_missing: '操作回执缺失，无法验证执行结果。'
              })[issue]}</li>)}
            </ul>}
            {resource.data.eventDelivery.pending === 0 ? null : <p role="status" className="tabular-nums text-ink-muted">
              {number.format(resource.data.eventDelivery.pending)} 条事件等待同步，其中 {number.format(resource.data.eventDelivery.failed)} 条投递失败。刷新详情可重试。
            </p>}
            {resource.status === 'error' ? null : <TaskControls client={client} data={resource.data} onChanged={refresh} />}
          </>
        )}
      <TaskFactsPanel client={client} projectId={projectId} taskId={taskId} />
      <DetailsMotion className="task-usage-disclosure" data-testid="mgmt-task-diagnostics">
        <summary className="min-h-7 cursor-default py-1 text-ink-muted focus-visible:outline-2 focus-visible:outline-focus-ring">执行过程与诊断</summary>
        <div className="grid min-w-0 gap-4 py-2">
          {resource.data === null ? null : <>
            <p className="break-all font-mono text-ink-muted">任务 {resource.data.task.id}</p>
            <TaskUsage usage={resource.data.usage} />
            <TaskGraph graph={resource.data.graph} />
            <FormSection title="执行记录与成果来源" testId="mgmt-task-executions">
              <ExecutionTree client={client} executions={resource.data.executions} onOpenArtifact={onOpenArtifact}/>
            </FormSection>
          </>}
          <TaskDiagnosticsExportButton client={client} projectId={projectId} taskId={taskId} />
      <FormSection title="持久事件" testId="mgmt-task-events">
        <FeedbackMotion>{events.status === 'error' ? <ActionStatus state="error" className="text-[var(--st-bad)]">{events.error}</ActionStatus> : (
          <>
            <ol className="grid gap-2">
              {[...previousEvents, ...(events.data?.events ?? [])].map(event => (
                <li key={event.sequence} className="grid gap-1" data-testid="mgmt-task-event">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="tabular-nums text-ink-primary">#{number.format(event.sequence)} {eventLabels[event.eventType]}</span>
                    <span className="tabular-nums text-ink-muted">{formatBeijingDateTime(event.createdAt)}</span>
                  </div>
                  <p className="break-all font-mono text-ink-muted text-[length:var(--font-meta-size)]">
                    {event.payload.executionId === null ? '' : `执行 ${event.payload.executionKind} / ${event.payload.executionId}`}
                    {event.payload.callId === null ? '' : ` / 调用 ${event.payload.callId}`}
                  </p>
                  {event.payload.state === null && event.payload.reason === null ? null :
                    <p className="break-words text-ink-muted">{event.payload.state} {event.payload.reason}</p>}
                </li>
              ))}
            </ol>
            {events.data?.gap ? <p role="status" className="text-ink-muted">部分历史事件缺失，当前记录不完整。</p> : null}
            {events.status === 'loading' ? <ActionStatus state="pending" className="text-ink-muted">正在读取事件…</ActionStatus> : null}
            {events.data?.hasMore ? (
              <ActionButton variant="compact" className="justify-self-start" loading={events.status === 'loading'} loadingLabel="正在读取事件…"
                data-testid="mgmt-task-events-more" onClick={() => {
                  const page = events.data;
                  if (events.status !== 'ready' || page === null || consumedEvents.current === page ||
                    page.nextSequence <= afterSequence) return;
                  consumedEvents.current = page;
                  setPreviousEvents(current => [...current, ...page.events]);
                  setAfterSequence(page.nextSequence);
                }}>加载更多事件</ActionButton>
            ) : null}
          </>
        )}</FeedbackMotion>
      </FormSection>
        </div>
      </DetailsMotion>
    </div>
  );
}

type ResearchTasksSectionProps = {
  client: RocClient; projectId: string; selectedTaskId: string | null; onSelectTask: (taskId: string) => void;
  canvasView?: AppViewId | undefined;
  onOpenArtifact?: OpenResearchArtifact | undefined;
};

export function ResearchTasksSection(props: ResearchTasksSectionProps): React.JSX.Element {
  return <ManagementEditorBoundary key={props.projectId} projectId={props.projectId} canvasView={props.canvasView}>
    <ResearchTasksContent {...props} />
  </ManagementEditorBoundary>;
}

function ResearchTasksContent({ client, projectId, selectedTaskId, onSelectTask, onOpenArtifact, canvasView }: ResearchTasksSectionProps): React.JSX.Element {
  const guard = useManagementEditor();
  const detailId = useId();
  const listRoot = useRef<HTMLElement>(null);
  const [afterTaskId, setAfterTaskId] = useState<string | null>(null);
  const [previousTasks, setPreviousTasks] = useState<ResearchTask[]>([]);
  const resource = useAsyncResource(
    JSON.stringify(['task-list', projectId, afterTaskId]),
    () => client.api.research.listTasks({ projectId, afterTaskId, limit: 25 }), { label: '读取科研任务列表' }
  );
  const consumedTasks = useRef<object | null>(null);
  const currentPage = useRef(resource.data);
  currentPage.current = resource.data;
  const reload = resource.reload;
  useEffect(() => client.api.research.onTaskUpdated(event => {
    if (event.projectId === projectId) {
      consumedTasks.current = currentPage.current;
      setPreviousTasks([]);
      setAfterTaskId(null);
      reload();
    }
  }), [client, projectId, reload]);
  const tasks = [...previousTasks, ...(resource.data?.tasks ?? [])];
  const selectTask = (next: string): void => {
    if (next === selectedTaskId) return;
    requestManagementEditorChange(() => onSelectTask(next));
  };
  const listState = resource.status === 'error' ? (
    <div className="grid justify-items-start gap-1">
      <ActionStatus state="error" testId="mgmt-task-list-feedback" className="text-[var(--st-bad)]">{resource.error}</ActionStatus>
      <ActionButton variant="compact" onClick={reload}>重试任务列表</ActionButton>
    </div>
  ) : resource.status === 'loading' ? <ActionStatus state="pending" testId="mgmt-task-list-feedback" className="text-ink-muted">
    {tasks.length === 0 ? '正在读取科研任务…' : '正在更新科研任务列表…'}
  </ActionStatus> :
    tasks.length === 0 ? <p className="text-ink-muted">当前项目还没有科研任务。</p> : null;
  const moreTasks = resource.data?.hasMore ? (
    <ActionButton variant="compact" className="justify-self-start" loading={resource.status === 'loading'} loadingLabel="正在读取更多任务…"
      data-testid="mgmt-task-list-more" onClick={() => {
        const page = resource.data;
        if (resource.status !== 'ready' || page === null || consumedTasks.current === page ||
          page.nextTaskId === afterTaskId) return;
        consumedTasks.current = page;
        setPreviousTasks(current => [...current, ...page.tasks]);
        setAfterTaskId(page.nextTaskId);
      }}>加载更多任务</ActionButton>
  ) : null;
  const detail = selectedTaskId === null ? null :
    <TaskDetail key={`${projectId}:${selectedTaskId}`} client={client} projectId={projectId} taskId={selectedTaskId} onOpenArtifact={onOpenArtifact}/>;

  if (canvasView === 'runs') {
    return <div className="research-task-browser" data-testid="canvas-task-browser">
      <FormSection title="科研任务" testId="mgmt-research-tasks">
        <div className="research-task-layout">
          <aside ref={listRoot} className="research-task-master" aria-label="科研任务列表" data-testid="canvas-task-list">
            {tasks.length > 0 ? <p className="research-task-count">已加载 {number.format(tasks.length)} 项{resource.data?.hasMore ? ' / 还有更多' : ''}</p> : null}
            <ListMotion regionRef={listRoot} scope={projectId} ids={tasks.map(task => task.id)}>
            <ul className="research-task-list">
              {tasks.map(task => <li key={task.id} data-motion-row={task.id}>
                <button type="button" className="research-task-row" data-testid={`canvas-task-row-${task.id}`}
                  aria-pressed={task.id === selectedTaskId} aria-controls={detailId}
                  disabled={guard.busy()} onClick={() => selectTask(task.id)}>
                  <span className="research-task-goal">{task.goal}</span>
                  <span className="research-task-meta">
                    <span>{researchTaskPresentation(task).label}</span>
                    <time dateTime={task.updatedAt}>{formatBeijingDateTime(task.updatedAt)}</time>
                  </span>
                </button>
              </li>)}
            </ul>
            </ListMotion>
            {selectedTaskId !== null && !tasks.some(task => task.id === selectedTaskId) ?
              <p className="research-task-unlisted">当前任务尚未在已加载列表中。<span>{selectedTaskId}</span></p> : null}
            {listState}
            {moreTasks}
          </aside>
          <section id={detailId} className="research-task-detail" aria-label="科研任务详情" data-testid="canvas-task-detail">
            {detail}
          </section>
        </div>
      </FormSection>
    </div>;
  }
  return (
    <FormSection title="科研任务" testId="mgmt-research-tasks">
      <label className="grid gap-1">
        <span className="text-ink-muted">选择任务</span>
        <ChoiceField className={formSelectClass} value={selectedTaskId ?? ''} data-testid="mgmt-task-select"
          disabled={guard.busy()} onChange={choiceValue => selectTask(choiceValue)}>
          <option value="" disabled>选择科研任务</option>
          {selectedTaskId !== null && !tasks.some(task => task.id === selectedTaskId) ?
            <option value={selectedTaskId}>当前任务 {selectedTaskId}</option> : null}
          {tasks.map(task => <option key={task.id} value={task.id}>{task.goal} / {researchTaskPresentation(task).label}</option>)}
        </ChoiceField>
      </label>
      {listState}
      {moreTasks}
      {detail}
    </FormSection>
  );
}
