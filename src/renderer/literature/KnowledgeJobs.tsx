import {ActionButton} from '../shared/form-ui';
import { useVisiblePolling } from '../shared/view-activity';
import {useEffect, useRef, useState} from 'react';
import type {RocClient} from '../shared/roc-client';
import type {KnowledgeJobsLiteratureScope} from '../../shared/schemas/research-knowledge-jobs';
import {useAsyncResource, useAsyncAction} from '../app/use-async-resource';
import {formSecondaryButtonClass} from '../shared/form-ui';

const labels = {queued:'排队中', running:'生成向量中', blocked:'待配置', failed:'失败', ready:'已完成'};
export function KnowledgeJobs({client, projectId, literature}: {
  client: RocClient; projectId: string | null; literature?: KnowledgeJobsLiteratureScope
}): React.JSX.Element {
  const [offset, setOffset] = useState(0);
  const jobs = useAsyncResource(JSON.stringify(['knowledge-jobs', projectId, literature, offset]),
    ()=>client.api.research.knowledgeJobs({projectId, offset, ...(literature === undefined ? {} : {literature})}),
    {label:'读取文献向量索引任务'});
  const retry = useAsyncAction((input: {documentId:string; generation:string})=>client.api.research.retryKnowledgeJob(input),
    {label:'重试向量索引'});
  const retryInFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(()=>{
    mounted.current = true;
    return ()=>{mounted.current = false;};
  },[]);
  const runRetry = async (input: {documentId:string; generation:string}): Promise<void> => {
    if (retryInFlight.current || !mounted.current) return;
    retryInFlight.current = true;
    await retry.run(input);
    retryInFlight.current = false;
    if (mounted.current) jobs.reload();
  };
  useEffect(()=>{setOffset(0);},[projectId]);
  useVisiblePolling(jobs.reload, 3000, jobs.data?.some(job => job.status === 'queued' || job.status === 'running') ?? false);
  return <section className="border-b-[0.5px] border-line-default p-4" data-testid="rag-source-jobs">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-[length:var(--font-body-size)] font-medium">
      {literature === undefined ? '文献与实验索引任务' : '当前文献索引任务'}</h3>
      <ActionButton variant="unstyled" loading={jobs.status === 'loading'} type="button" className={formSecondaryButtonClass} disabled={jobs.status === 'loading'} onClick={jobs.reload}>
        刷新任务
      </ActionButton></div>
    {jobs.error && <p role="alert">{jobs.error}</p>}{retry.error && <p role="alert">{retry.error}</p>}
    {jobs.data === null && !jobs.error && <p role="status" className="text-xs text-ink-muted">正在读取任务…</p>}
    {jobs.data?.length===0 && <p className="text-xs text-ink-muted">当前没有任务。</p>}
    <ul>{jobs.data?.map(job=><li key={job.documentId} className="flex items-start justify-between gap-2 py-2 text-xs">
      <div className="min-w-0"><p className="flex flex-wrap gap-x-2 break-words"><span>{job.title}</span><span className="text-ink-muted">{labels[job.status]}</span></p>
        {job.error && <p className="break-words text-ink-muted">{job.error}</p>}</div>
      {(job.status==='failed'||job.status==='blocked') && <ActionButton variant="unstyled" loading={retry.pending} type="button" className={formSecondaryButtonClass}
        disabled={retry.pending} onClick={()=>{void runRetry({documentId:job.documentId,generation:job.generation});}}>
          重试</ActionButton>}
    </li>)}</ul>
    <div className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className={formSecondaryButtonClass} disabled={offset===0 || jobs.status === 'loading'}
      onClick={()=>setOffset(value=>Math.max(0,value-50))}>上一页</button><span className="tabular-nums">第 {(offset/50+1).toLocaleString()} 页{jobs.data ? `，本页 ${jobs.data.length} 项` : ''}</span>
      <button type="button" className={formSecondaryButtonClass} disabled={jobs.data?.length!==50 || jobs.status === 'loading'} onClick={()=>setOffset(value=>value+50)}>下一页</button></div>
  </section>;
}
