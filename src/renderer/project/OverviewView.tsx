import {DesktopIcon} from '../shared/DesktopIcon';
import {useEffect, useId, useRef, useState} from 'react';
import {ArrowRight} from 'reicon-react/icons/ArrowRight';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {FileText} from 'reicon-react/icons/FileText';
import {Flask} from 'reicon-react/icons/Flask';
import {Image} from 'reicon-react/icons/Image';
import {Checklist} from 'reicon-react/icons/Checklist';
import {Search} from 'reicon-react/icons/Search';
import {Upload} from 'reicon-react/icons/Upload';
import type {IconComponent} from 'reicon-react/createIcon';
import type {ResearchArtifact} from '../../shared/types';
import {useWorkspaceScope} from '../app/workspace-scope';
import {useAsyncResource} from '../app/use-async-resource';
import {useLiterature} from '../literature/literature-scope';
import {libraryItemTitle} from '../literature/format';
import {researchTaskPresentation, researchTaskReasonLabel} from '../research/tasks/task-presentation';
import {EmptyState} from '../shell/EmptyState';
import {ErrorBar} from '../shell/ErrorBar';
import {ActionButton, formSecondaryButtonClass} from '../shared/form-ui';
import {PageHeader, PageListRow, PageSection} from '../shared/page-ui';
import {useTaskDiagnostics} from '../research/tasks/use-task-diagnostics';
import {formatBeijingDateTime} from '../shared/format';
import {useViewActive} from '../shared/view-activity';
import {projectStageLabel, projectStatusLabel} from './project-store';
import {FirstSteps} from './FirstSteps';
import {StageWorkflowPanel} from './StageWorkflowPanel';
import './project-workspace.css';
import './overview.css';

const artifactKinds: Record<ResearchArtifact['kind'], {label: string; icon: IconComponent}> = {
  search_strategy: {label: '检索策略', icon: Search}, source_corpus: {label: '文献集合', icon: BookOpen},
  reading_notes: {label: '阅读笔记', icon: BookOpen}, idea_canvas: {label: '研究构想', icon: FileText},
  research_plan: {label: '研究计划', icon: Checklist}, experiment_run: {label: '实验记录', icon: Flask},
  figure: {label: '图稿', icon: Image}, manuscript: {label: '文稿', icon: FileText},
  review_report: {label: '审稿报告', icon: FileText}, revision_plan: {label: '修订计划', icon: Checklist},
  export_package: {label: '导出成果', icon: FileText}
};

const artifactStatuses: Record<ResearchArtifact['status'], string> = {
  draft: '草稿', approved: '已批准', superseded: '已替代'
};

function Goal({text}: {text: string}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  if (text.trim() === '') return null;
  const long = text.length > 180 || text.split('\n').length > 3;
  return <div className="grid min-w-0 gap-1">
    <p id={id} data-testid="overview-goal" className={long && !expanded ? 'overview-goal' : undefined}>{text}</p>
    {long ? <button type="button" className={`${formSecondaryButtonClass} justify-self-start`}
      aria-expanded={expanded} aria-controls={id} data-testid="overview-goal-toggle" onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起研究目标' : '展开研究目标'}</button> : null}
  </div>;
}

export function OverviewView(): React.JSX.Element {
  const {projectId} = useWorkspaceScope();
  return projectId === null ? <EmptyState icon={BookOpen} title="选择研究项目" testId="overview-no-project"/> :
    <ProjectOverview key={projectId} projectId={projectId}/>;
}

function ProjectOverview({projectId}: {projectId: string}): React.JSX.Element {
  const scope = useWorkspaceScope();
  const literature = useLiterature();
  const active = useViewActive();
  const project = useAsyncResource(`overview-project:${projectId}`,
    () => scope.client.api.research.getProject({id: projectId}), {label: '读取项目目标'});
  const tasks = useAsyncResource(`overview-tasks:${projectId}`,
    () => scope.client.api.research.listTasks({projectId, afterTaskId: null, limit: 25}), {label: '读取项目任务'});
  const artifacts = useAsyncResource(`overview-artifacts:${projectId}`,
    () => scope.client.api.research.listArtifacts({projectId}), {label: '读取项目成果'});
  const reloadTasks = tasks.reload;
  const reloadArtifacts = artifacts.reload;
  const reloadProject = project.reload;
  const wasActive = useRef(active);
  useEffect(() => {
    if (!active) return;
    return scope.client.api.research.onTaskUpdated(event => {
      if (event.projectId !== projectId) return;
      reloadTasks();
      reloadArtifacts();
    });
  }, [active, scope.client, projectId, reloadTasks, reloadArtifacts]);
  useEffect(() => {
    const resumed = active && !wasActive.current;
    wasActive.current = active;
    if (!resumed) return;
    reloadProject();
    reloadTasks();
    reloadArtifacts();
  }, [active, reloadProject, reloadTasks, reloadArtifacts]);

  const recentTasks = [...(tasks.data?.tasks ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const currentTask = recentTasks.find(task => researchTaskPresentation(task).group === 'current') ??
    recentTasks.find(task => task.status === 'waiting_approval' && researchTaskPresentation(task).group === 'pending') ??
    recentTasks.find(task => ['pending', 'failed'].includes(researchTaskPresentation(task).group));
  const currentPresentation = currentTask === undefined ? null : researchTaskPresentation(currentTask);
  const currentReason = currentTask === undefined ? null : researchTaskReasonLabel(currentTask.statusReason);
  const diagnostics = useTaskDiagnostics(scope.client, active && currentTask !== undefined ? {projectId, taskId: currentTask.id} : null,
    currentTask?.updatedAt ?? '');
  const taskFacts = diagnostics.data;
  const continuation = diagnostics.status === 'ready' && taskFacts !== null && ['paused', 'interrupted', 'failed', 'cancelled'].includes(taskFacts.task.status) &&
    taskFacts.continuationRunId !== null && !taskFacts.canRestoreApproval && researchTaskPresentation(taskFacts.task).cleanupReason === null;
  const actionLabel = currentPresentation?.cleanupReason ? '查看任务' : currentTask?.status === 'active' ? '查看运行' : currentTask?.status === 'waiting_approval' ? '处理审批' :
    currentTask !== undefined ? continuation ? '继续研究' : '查看任务' : tasks.error !== null ? '查看任务' : '开始研究';
  const primaryAction = (): void => {
    if (currentTask !== undefined || tasks.error !== null) scope.openTasks(currentTask?.id);
    else scope.openAssistant();
  };
  const pendingTasks = recentTasks.filter(task => task.id !== currentTask?.id && ['pending', 'failed'].includes(researchTaskPresentation(task).group))
    .sort((a, b) => Number(b.status === 'waiting_approval') - Number(a.status === 'waiting_approval'));
  const latestExecution = taskFacts?.executions.filter(execution => execution.endedAt !== null && ['completed', 'complete'].includes(execution.status))
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];
  const recentItems = [...literature.items].filter(item => !item.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
  const recentArtifacts = [...(artifacts.data ?? [])].filter(artifact => artifact.status !== 'superseded')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
  const emptyProject = tasks.status === 'ready' && recentTasks.length === 0 && !tasks.data?.hasMore &&
    artifacts.status === 'ready' && artifacts.data?.length === 0 && literature.status === 'ready' &&
    literature.query.trim() === '' && !literature.hasMore && recentItems.length === 0;
  const openLiterature = (id: string): void => {
    scope.openLiterature({kind: 'reader', libraryItemId: id});
  };
  const addLiterature = (): void => {
    scope.openView('library', literature.requestImport);
  };
  const firstSteps = scope.firstStepsVisible ? <FirstSteps writable={scope.writable} requestId={scope.firstStepsRequestId}
    onDismiss={scope.dismissFirstSteps} onDiscover={() => scope.openView('discover')} onImport={addLiterature}
    onRead={() => scope.openLiterature({kind: 'reader', libraryItemId: literature.selectedId})}
    onAsk={() => scope.openView('knowledge')} onWrite={() => scope.openView('writing')}/> : null;

  return <div data-testid="overview" className="overview ui-scroll-region h-full">
    <div className="overview-content">
      <div className="overview-heading">
        <PageHeader testId="overview-header" title={scope.projectTitle ?? '项目工作台'}
          status={project.data === null ? undefined : <span className="text-[length:var(--font-meta-size)] text-ink-muted">{projectStatusLabel(project.data.status)}</span>}
          action={scope.writable || currentTask !== undefined || tasks.error !== null ? <ActionButton variant="primary" data-testid="overview-primary-action" loading={tasks.data === null && tasks.error === null}
            loadingLabel="正在读取任务"
            title={currentTask !== undefined || tasks.error !== null ? '打开任务详情，核对后继续操作' : '打开助手后输入研究目标'} onClick={primaryAction}>{actionLabel}</ActionButton> : undefined}/>
        <Goal text={project.data?.description ?? ''}/>
        {scope.firstStepsVisible ? null : <nav aria-label="研究操作" className="overview-shortcuts" data-testid="overview-shortcuts">
          <button type="button" className={formSecondaryButtonClass} onClick={() => scope.openView('discover')}><DesktopIcon glyph={Search}/>检索论文</button>
          {scope.writable ? <button type="button" className={formSecondaryButtonClass} onClick={addLiterature}><DesktopIcon glyph={Upload}/>导入 PDF</button> : null}
          <button type="button" className={formSecondaryButtonClass} onClick={() => scope.openView('writing')}><DesktopIcon glyph={FileText}/>打开写作</button>
          <button type="button" className={formSecondaryButtonClass} onClick={() => scope.openView('knowledge')}><DesktopIcon glyph={BookOpen}/>问我的资料</button>
        </nav>}
      </div>
      {project.error === null ? null : <ErrorBar error={{level: 'page', message: project.error, retry: project.reload}}/>}
      {scope.workspaceError === null ? null : <ErrorBar error={{level: 'blocked', message: scope.workspaceError, retry: scope.rebindWorkspace}}/>}

      <StageWorkflowPanel client={scope.client} projectId={projectId} writable={scope.writable}
        onOpenTask={scope.openTasks} onOpenArtifact={scope.openArtifact}/>
      {currentTask === undefined ? firstSteps : null}

      {emptyProject ? <div className="overview-empty-project" data-testid="overview-empty-project">
        {scope.firstStepsVisible ? <p className="text-ink-muted">添加资料或开始研究后，可在这里继续阅读、查看任务与已保存的成果。</p> :
          <EmptyState compact icon={BookOpen} title="尚未添加文献" testId="overview-literature-empty"
            description={scope.writable ? '添加第一篇论文，开始阅读与整理。任务进展和已保存的成果会显示在这里。' : '打开文献库查看资料，或从项目导航查看已有内容。'}
            action={scope.writable ? {label: '添加文献', onClick: addLiterature} : {label: '打开文献库', onClick: () => scope.openView('library')}}/>}
      </div> : <div className="overview-dashboard" data-testid="overview-dashboard">
        <div className="overview-column">
          <PageSection className="overview-section" title="当前研究" action={<ActionButton variant="compact" onClick={() => scope.openTasks()}>全部任务</ActionButton>}>
            {tasks.error !== null ? <ErrorBar error={{level: 'page', message: tasks.error, retry: tasks.reload}}/> : null}
            {tasks.data === null ? tasks.error === null ? <EmptyState compact="inline" tone="loading" title="正在读取任务" testId="overview-tasks-loading"/> : null :
              currentTask === undefined ? <EmptyState compact="inline" icon={Checklist} title={tasks.data.hasMore ? '近期任务中没有进行中的研究' : '暂无进行中的研究'} testId="overview-tasks-empty"/> :
                <PageListRow className="overview-current-task" title={<span className="overview-task-title">{currentTask.goal}</span>}
                  trailing={<DesktopIcon glyph={ArrowRight}/>}
                  data-testid="overview-current-task" onClick={() => scope.openTasks(currentTask.id)} description={<>
                    <span className="overview-task-facts">
                      <span className="overview-record-meta"><span className="overview-task-state">{currentPresentation?.label}</span>
                        {project.data === null ? null : <span>项目阶段：{projectStageLabel(project.data.currentStage)}</span>}</span>
                      {currentReason === null ? null : <span className="overview-task-reason" data-testid={`overview-task-reason-${currentTask.id}`}>{currentReason}</span>}
                      {latestExecution === undefined ? null : <span data-testid="overview-last-completed">最近完成：{latestExecution.stage === null ? '任务执行' : projectStageLabel(latestExecution.stage)}</span>}
                      <time dateTime={currentTask.updatedAt} className="tabular-nums">更新于 {formatBeijingDateTime(currentTask.updatedAt)}</time>
                    </span>
                  </>}/>}
            {diagnostics.error === null ? null : <ErrorBar error={{level:'page', message:diagnostics.error, retry:diagnostics.reload}}/>}
            {tasks.data?.hasMore ? <p className="text-[length:var(--font-meta-size)] text-ink-muted" data-testid="overview-task-scope">仅显示近期 {recentTasks.length} 项任务，完整记录见全部任务。</p> : null}
          </PageSection>
          {tasks.data === null || pendingTasks.length > 0 ? <PageSection className="overview-section" title="待我处理" action={pendingTasks.length > 3 || tasks.data?.hasMore ?
            <ActionButton variant="compact" onClick={() => scope.openTasks()}>查看全部待办</ActionButton> : undefined}>
            {tasks.data === null ? <EmptyState compact="inline" title={tasks.error === null ? '正在读取待办' : '待办尚未读取'} tone={tasks.error === null ? 'loading' : 'empty'}/> :
              <ul className="overview-records" data-testid="overview-pending">{pendingTasks.slice(0, 3).map(task => <li key={task.id}>
                <PageListRow title={task.goal} onClick={() => scope.openTasks(task.id)} trailing={<DesktopIcon glyph={ArrowRight}/>}
                  description={<><span>{researchTaskPresentation(task).label}</span>{researchTaskReasonLabel(task.statusReason) === null ? null :
                    <span className="overview-task-reason mt-1" data-testid={`overview-task-reason-${task.id}`}>{researchTaskReasonLabel(task.statusReason)}</span>}</>}/>
              </li>)}</ul>}
          </PageSection> : null}
        </div>
        <div className="overview-column">
          <PageSection className="overview-section" title="近期成果">
            {artifacts.error !== null ? <ErrorBar error={{level: 'page', message: artifacts.error, retry: artifacts.reload}}/> :
              artifacts.data === null ? <EmptyState compact="inline" tone="loading" title="正在读取成果"/> :
                recentArtifacts.length === 0 ? <EmptyState compact="inline" icon={FileText} title="尚无研究成果"/> :
                  <ul className="overview-records" data-testid="overview-artifacts">{recentArtifacts.map(artifact => {
                    const kind = artifactKinds[artifact.kind];
                    return <li key={artifact.id}><PageListRow title={artifact.title} leading={<DesktopIcon glyph={kind.icon}/>}
                      description={<span className="grid gap-1"><span className="overview-record-meta"><span>{kind.label}</span>
                        <span>{artifactStatuses[artifact.status]}</span></span>
                        <time dateTime={artifact.updatedAt} className="tabular-nums">更新于 {formatBeijingDateTime(artifact.updatedAt)}</time></span>}
                      onClick={() => scope.openArtifact({projectId, artifactId: artifact.id, expectedVersion: null}, () => undefined)}/></li>;
                  })}</ul>}
          </PageSection>
          <PageSection className="overview-section" title={literature.query.trim() === '' ? '近期文献' : '当前筛选文献'}
            action={scope.firstStepsVisible ? undefined : <ActionButton variant="compact" onClick={() => scope.openView('library')}>打开文献库</ActionButton>}>
            {literature.error !== null ? <ErrorBar error={{level:'page', message:literature.error, retry:literature.reload}}/> :
              literature.status === 'loading' && recentItems.length === 0 ? <EmptyState compact="inline" tone="loading" title="正在读取文献"/> :
                recentItems.length === 0 ? <EmptyState compact icon={BookOpen} title={literature.query.trim() === '' ? '尚未添加文献' : '当前筛选没有文献'}
                  action={scope.firstStepsVisible || !scope.writable || literature.query.trim() !== '' ? undefined : {label: '添加文献', onClick: addLiterature}}/> :
                  <ul className="overview-records" data-testid="overview-literature">{recentItems.map(item => <li key={item.id}>
                    <PageListRow title={libraryItemTitle(item)} leading={<DesktopIcon glyph={BookOpen}/>} onClick={() => openLiterature(item.id)}
                      description={<span className="overview-record-meta">
                        {item.metadata.publishedYear === null ? null : <span className="tabular-nums">{item.metadata.publishedYear} 年</span>}
                        <time dateTime={item.updatedAt}>更新于 {formatBeijingDateTime(item.updatedAt)}</time></span>}/>
                  </li>)}</ul>}
          </PageSection>
        </div>
      </div>}
      {currentTask === undefined ? null : firstSteps}
    </div>
  </div>;
}
