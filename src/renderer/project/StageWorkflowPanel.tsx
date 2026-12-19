import {useRef, useState} from 'react';
import type {ResearchGateReviewContext} from '../../shared/schemas/research-gate-review';
import type {ResearchWorkflowTransitionRequest} from '../../shared/types';
import type {RocClient} from '../shared/roc-client';
import type {OpenResearchArtifact} from '../artifacts/artifact-interactions';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';
import {ActionButton, formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {DetailsMotion} from '../shared/DetailsMotion';
import {ResearchSnapshotHandoff} from '../shared/ResearchSnapshotHandoff';
import {projectStageLabel} from './project-store';

/** 人工启动与审核属于项目宿主，助手只能消费已保存的阶段材料。 */
export function StageWorkflowPanel({client, projectId, writable, onOpenTask, onOpenArtifact}: {
  client: RocClient; projectId: string; writable: boolean; onOpenTask: (id: string) => void;
  onOpenArtifact: OpenResearchArtifact;
}): React.JSX.Element {
  const [open, setOpen] = useState(false), [instruction, setInstruction] = useState('');
  const [review, setReview] = useState<ResearchGateReviewContext | null>(null);
  const [reviewDecision, setReviewDecision] = useState<'accept' | 'revise'>('revise');
  const busy = useRef(false), requests = useRef(new Map<string, string>());
  const workflow = useAsyncResource(open ? `host-workflow:${projectId}` : null,
    () => client.api.research.getWorkflow({id: projectId}), {label:'读取项目阶段'});
  const runs = useAsyncResource(open ? `host-stage-runs:${projectId}` : null,
    () => client.api.research.listStageRuns({projectId, limit:20}), {label:'恢复阶段运行'});
  const start = useAsyncAction((request: Parameters<typeof client.api.research.startStageRun>[0]) => client.api.research.startStageRun(request), {label:'启动当前阶段'});
  const cancel = useAsyncAction((runId: string) => client.api.research.cancelStageRun({projectId,runId}), {label:'停止阶段运行'});
  const readReview = useAsyncAction((stage: ResearchWorkflowTransitionRequest['expectedStage']) => client.api.research.getGateReviewContext({projectId,expectedStage:stage,artifactId:null}), {label:'读取整阶段审核材料'});
  const decide = useAsyncAction((request: ResearchWorkflowTransitionRequest) => client.api.research.transitionWorkflow(request), {label:'提交阶段审核'});
  const current = workflow.data?.stages.find(stage => stage.stage === workflow.data?.currentStage);
  const currentRun = runs.data?.find(run => run.stage === current?.stage && run.parentRunId === null && ['queued','running'].includes(run.status));
  const pending = start.pending || cancel.pending || readReview.pending || decide.pending;
  const canWrite = writable && workflow.status === 'ready' && workflow.data?.projectStatus !== 'archived';
  const refresh = (): void => {setReview(null); workflow.reload(); runs.reload();};
  const error = start.error ?? cancel.error ?? readReview.error ?? decide.error ?? workflow.error ?? runs.error;
  const reviewCurrent = !readReview.pending && readReview.error === null && review?.projectId === projectId &&
    review.stage === current?.stage && current?.status === 'waiting_approval';
  const submit = (action: 'approve' | 'reject'): void => {
    if (!canWrite || !reviewCurrent || review === null || busy.current) return;
    const expectedArtifactVersions = review.artifactLinks.map(link => ({artifactId:link.artifactId,version:link.expectedVersion}));
    const request: ResearchWorkflowTransitionRequest = action === 'reject'
      ? {projectId,expectedStage:review.stage,action,expectedArtifactVersions}
      : {projectId,expectedStage:review.stage,action,expectedArtifactVersions,
        ...(review.stage === 'discovery' && review.searchPlanHash !== null ? {expectedSearchPlanHash:review.searchPlanHash} : {}),
        ...(review.stage === 'review' ? {reviewDecision} : {})};
    busy.current = true;
    void decide.run(request).then(reply => {busy.current = false; if (reply.ok) refresh();});
  };
  return <section className="flex min-w-0 flex-col gap-3" data-testid="host-stage-panel">
    <button type="button" className={`${formSecondaryButtonClass} self-start`} aria-expanded={open}
      disabled={pending} onClick={() => setOpen(value => !value)} data-testid="host-stage-toggle">项目阶段与审核</button>
    {!open ? null : <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span data-testid="host-stage-current">{current === undefined ? '正在读取阶段' : projectStageLabel(current.stage)}</span>
        <ActionButton variant="compact" disabled={pending} onClick={refresh} data-testid="host-stage-refresh">刷新阶段</ActionButton>
      </div>
      {error === null ? null : <p role="alert" className="break-words text-[var(--st-warn)]">{error}</p>}
      {workflow.status !== 'ready' || workflow.data === null ? null : <ResearchSnapshotHandoff projectId={projectId}
        subject="项目阶段状态" version={workflow.data.lastEvent?.createdAt ?? '尚无阶段事件'} snapshot={workflow.data} disabled={pending}/> }
      {!canWrite || current === undefined || current.status === 'waiting_approval' || currentRun !== undefined ? null : <>
        <label className="flex flex-col gap-1">阶段指令
          <textarea className={`${formInputClass} h-auto resize-y py-2`} rows={3} maxLength={10000} value={instruction}
            disabled={pending} onChange={event => setInstruction(event.target.value)} data-testid="host-stage-instruction"/>
        </label>
        <ActionButton className="self-start" variant="primary" loading={start.pending} loadingLabel="正在提交阶段"
          disabled={pending || instruction.trim() === ''} data-testid="host-stage-start" onClick={() => {
            if (busy.current || !canWrite || current === undefined || instruction.trim() === '') return;
            const signature = JSON.stringify([projectId,current.stage,instruction.trim()]);
            let requestId = requests.current.get(signature);
            if (requestId === undefined) {requestId = crypto.randomUUID(); requests.current.set(signature,requestId);}
            busy.current = true;
            void start.run({projectId,expectedStage:current.stage,instruction:instruction.trim(),requestId}).then(reply => {
              busy.current = false; if (reply.ok) refresh();
            });
          }}>{current.stage === 'discovery' ? '生成检索策略' : '执行当前阶段'}</ActionButton>
      </>}
      {currentRun === undefined ? null : <div className="flex flex-wrap items-center gap-2">
        <span role="status" data-testid="host-stage-running">{currentRun.status === 'queued' ? '已排队' : '执行中'}</span>
        {currentRun.taskId === null ? null : <ActionButton variant="compact" onClick={() => {if (currentRun.taskId !== null) onOpenTask(currentRun.taskId);}}>查看任务</ActionButton>}
        {!canWrite ? null : <ActionButton variant="compact" loading={cancel.pending} loadingLabel="等待安全停止" disabled={pending}
          data-testid="host-stage-cancel" onClick={() => {if (busy.current) return; busy.current = true;
            void cancel.run(currentRun.id).then(reply => {busy.current = false; if (reply.ok) refresh();});}}>停止阶段</ActionButton>}
      </div>}
      {current?.status !== 'waiting_approval' ? null : <>
        <ActionButton className="self-start" loading={readReview.pending} loadingLabel="正在读取审核材料" disabled={pending}
          data-testid="host-stage-review-read" onClick={() => {setReview(null); void readReview.run(current.stage).then(reply => {
            if (reply.ok && reply.data.projectId === projectId && reply.data.stage === current.stage) setReview(reply.data);
          });}}>读取整阶段审核材料</ActionButton>
        {review === null ? null : <>
          <ul className="flex flex-col gap-2">{review.artifactLinks.map(link => <li key={link.artifactId}>
            <button type="button" className={formSecondaryButtonClass} disabled={pending} onClick={() => onOpenArtifact(link, context => {if (context.projectId === projectId && context.stage === current?.stage) setReview(context);})}>{link.title}</button>
            <span className="ms-2 break-all text-ink-muted">{link.expectedVersion}</span>
          </li>)}</ul>
          {review.searchPlan === null ? null : <DetailsMotion open data-testid="host-stage-search-plan">
            <summary>检索策略</summary>
            <dl className="mt-2 grid gap-2"><dt>原始研究指令</dt><dd className="whitespace-pre-wrap break-words">{review.searchPlan.researchQuestion}</dd>
              <dt>建议研究问题</dt><dd>{review.searchPlan.refinedQuestion}</dd>
              <dt>关键词</dt><dd>{review.searchPlan.keywords.join('、')}</dd>
              <dt>排除项</dt><dd>{review.searchPlan.excludedTerms.join('、') || '无'}</dd></dl>
            <ul className="mt-2 grid gap-2">{review.searchPlan.queries.map(query => <li key={query.id} className="break-words">
              {query.query}<span className="ms-2 text-ink-muted">{query.sources.join('、')}，每页 {query.limit} 项，最多 {query.maxPages} 页</span>
            </li>)}</ul>
          </DetailsMotion>}
          {review.stage !== 'review' ? null : <label className="flex flex-col gap-1">总评决定
            <select className={formInputClass} value={reviewDecision} disabled={pending} onChange={event => setReviewDecision(event.target.value === 'accept' ? 'accept' : 'revise')}>
              <option value="revise">需要修订</option><option value="accept">接受稿件</option></select></label>}
          {!canWrite ? null : <div className="flex flex-wrap gap-2">
            <ActionButton disabled={pending || !reviewCurrent} loading={decide.pending} data-testid="host-stage-approve" onClick={() => submit('approve')}>批准阶段</ActionButton>
            <ActionButton disabled={pending || !reviewCurrent} data-testid="host-stage-reject" onClick={() => submit('reject')}>退回阶段</ActionButton>
          </div>}
        </>}
      </>}
      {runs.status !== 'ready' ? null : <DetailsMotion data-testid="host-stage-history"><summary>近期阶段运行</summary>
        <ul className="mt-2 grid gap-2">{runs.data?.map(run => <li key={run.id} className="flex min-w-0 flex-wrap items-center gap-2">
          <span>{projectStageLabel(run.stage)}：{run.status}</span>{run.error === null ? null : <span className="break-words">{run.error}</span>}
          {run.taskId === null ? null : <ActionButton variant="compact" onClick={() => {if (run.taskId !== null) onOpenTask(run.taskId);}}>查看关联任务</ActionButton>}
        </li>)}</ul></DetailsMotion>}
    </div>}
  </section>;
}
