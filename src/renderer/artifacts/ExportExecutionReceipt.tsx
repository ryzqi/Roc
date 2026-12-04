import {DetailsMotion} from '../shared/DetailsMotion';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import { useEffect, useRef, useState } from 'react';
import { LazyBoundary, retryableLazy } from '../shell/LazyBoundary';
import type {ResearchExportExecution} from '../../shared/schemas/research-exports';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';
import {formSecondaryButtonClass} from '../shared/form-ui';
import {ExportPublicationReceipt} from './ExportPublicationReceipt';

export const exportStatusLabels = {preparing: '正在生成', ready: '已生成', failed: '失败', cancelled: '已取消', interrupted: '已中断'} as const;
const approvals = {unpublished: '尚未登记科研工件', draft: '等待科研审核', approved: '科研审核已批准', superseded: '已被替代'} as const;
const Zenodo = retryableLazy(async () => ({default: (await import('./ZenodoPanel')).ZenodoPanel}));
const Submission = retryableLazy(async () => ({default: (await import('./SubmissionPanel')).SubmissionPanel}));
export function ExportExecutionReceipt({client, record, writable, onPending, onDirty}: {
  client: RocClient; record: ResearchExportExecution; writable: boolean; onPending: (value: boolean) => void;
  onDirty: (value: boolean) => void
}): React.JSX.Element {
  const [zenodoOpen, setZenodoOpen] = useState(false), [zenodoDirty, setZenodoDirty] = useState(false);
  const [zenodoPending, setZenodoPending] = useState(false);
  const [submissionOpen, setSubmissionOpen] = useState(false), [submissionDirty, setSubmissionDirty] = useState(false), [submissionPending, setSubmissionPending] = useState(false);
  const zenodoLocked = zenodoDirty || zenodoPending || submissionDirty || submissionPending;
  const mounted = useRef(true), busy = useRef(false);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const read = useAsyncResource(`export:execution:${record.projectId}:${record.id}`,
    () => client.api.research.getExport({projectId: record.projectId, exportId: record.id}), {label: '读取导出状态'});
  const cancel = useAsyncAction(() => client.api.research.cancelExport({projectId: record.projectId, exportId: record.id}), {label: '取消导出'});
  const current = read.status === 'ready' ? read.data : null;
  return <section className="flex min-w-0 flex-col gap-2" data-testid="artifact-export-execution">
    <h3 className="font-semibold break-words">{record.request.title}</h3>
    <TechnicalDetails><p className="break-all text-ink-muted">导出 ID {record.id}</p></TechnicalDetails>
    {read.status === 'loading' ? <p role="status">正在读取生成状态…</p> : null}
    {read.error === null ? null : <p role="alert" className="text-[var(--st-warn)]">{read.error}</p>}
    {cancel.error === null ? null : <p role="alert" className="text-[var(--st-warn)]">{cancel.error}</p>}
    {current === null ? null : <>
      <p role="status">{exportStatusLabels[current.status]}，{approvals[current.approval]}</p>
      {current.error === null ? null : <p role="alert" className="break-words text-[var(--st-warn)]">{current.error}</p>}
      {current.archive === null ? null : <div><p className="text-ink-muted">ZIP {current.archive.size} B</p><TechnicalDetails label="来源校验信息"><p className="break-all font-mono text-ink-muted">SHA-256 {current.archive.sha256}</p></TechnicalDetails></div>}
      <p className="text-ink-muted">创建时间 {current.createdAt}{current.endedAt === null ? '' : `，结束时间 ${current.endedAt}`}</p>
    </>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={formSecondaryButtonClass} disabled={read.status === 'loading' || cancel.pending || zenodoLocked}
        data-testid="artifact-export-status-refresh" onClick={read.reload}>刷新生成状态</button>
      {!writable || current?.status !== 'preparing' ? null : <button type="button" className={formSecondaryButtonClass}
        disabled={cancel.pending} data-testid="artifact-export-cancel" onClick={() => {
          if (!writable || busy.current) return;
          busy.current = true;
          onPending(true);
          void cancel.run().then(() => {
            busy.current = false;
            if (!mounted.current) return;
            onPending(false); read.reload();
          });
        }}>取消生成</button>}
    </div>
    <DetailsMotion className="min-w-0">
      <summary className="cursor-default focus-visible:outline-2 focus-visible:outline-focus-ring">查看已提交的公开交付清单</summary>
      <ExportPublicationReceipt review={record.request.publicationReview}/>
    </DetailsMotion>
    {current?.status !== 'ready' ? null : <>
      <button type="button" className={`${formSecondaryButtonClass} self-start`} disabled={zenodoLocked} aria-expanded={submissionOpen}
        data-testid="artifact-submission-toggle" onClick={() => setSubmissionOpen(!submissionOpen)}>{submissionOpen ? '收起投稿包' : '准备期刊投稿包'}</button>
      {!submissionOpen ? null : <LazyBoundary fallback={<p role="status">正在加载投稿包…</p>}>
        <Submission key={`${current.id}:${current.sourceHash}`} client={client} record={current} writable={writable && current.approval === 'approved' && !zenodoDirty && !zenodoPending}
          onDirty={value => {setSubmissionDirty(value); onDirty(value);}}
          onPending={value => {setSubmissionPending(value); onPending(value);}}/>
      </LazyBoundary>}
      <button type="button" className={`${formSecondaryButtonClass} self-start`}
        aria-expanded={zenodoOpen} disabled={zenodoLocked} data-testid="artifact-zenodo-toggle"
        onClick={() => setZenodoOpen(value => !value)}>{zenodoOpen ? '收起 Zenodo 发布' : '审查 Zenodo 发布'}</button>
      {!zenodoOpen ? null : <LazyBoundary fallback={<p role="status">正在加载 Zenodo 发布审查…</p>}>
        <Zenodo key={`${current.projectId}:${current.id}`} client={client} record={current}
          writable={writable && current.approval === 'approved'}
          onDirty={value => {setZenodoDirty(value); onDirty(value);}}
          onPending={value => {setZenodoPending(value); onPending(value);}}/>
      </LazyBoundary>}
    </>}
  </section>;
}
