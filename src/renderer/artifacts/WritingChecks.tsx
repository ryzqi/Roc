import {useEffect, useRef, useState} from 'react';
import type {RocClient} from '../shared/roc-client';
import type {ResearchProseLintReport} from '../../shared/schemas/research-prose';
import type {ReferenceCheckReport} from '../../shared/schemas/research-reference-check';
import {useAsyncAction} from '../app/use-async-resource';
import {ActionButton, formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {ErrorBar} from '../shell/ErrorBar';

type Mode = 'manuscript' | 'tex' | 'references';
type Report = ResearchProseLintReport | ReferenceCheckReport;
const modes: {id: Mode; label: string}[] = [
  {id: 'manuscript', label: '已保存正文'}, {id: 'tex', label: '已保存 TeX'}, {id: 'references', label: '项目文献元数据'}
];

/** 只检查保存的对象；生成、人工审核和修改正文不属于此流程。 */
export function WritingChecks({client, projectId, artifactId}: {
  client: RocClient; projectId: string; artifactId: string;
}): React.JSX.Element {
  const [mode, setMode] = useState<Mode>('manuscript');
  const [path, setPath] = useState('');
  const [ids, setIds] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [page, setPage] = useState(0);
  const mounted = useRef(true), lock = useRef(false);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const action = useAsyncAction<[], Report>(() => {
    const expectedHash = report !== null && 'target' in report ? report.target.contentHash : undefined;
    if (mode === 'manuscript') return client.api.research.lintManuscript({projectId, artifactId, expectedHash});
    if (mode === 'tex') return client.api.research.lintTex({projectId, path: path.trim(), expectedHash});
    return client.api.research.checkReferences({projectId, ids: ids.split(',').map(id => id.trim()).filter(Boolean), titleSearch: false});
  }, {label: '检查已保存的写作对象'});
  const run = async (): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    try {
      const result = await action.run();
      if (mounted.current && result.ok) {setReport(result.data); setPage(0);}
    } finally {lock.current = false;}
  };
  return <section className="min-w-0 space-y-3 border-t-[0.5px] border-line-default pt-3" aria-label="写作检查" data-testid="writing-checks">
    <h2 className="font-semibold">写作检查</h2>
    <p className="text-ink-muted">检查保存版本，不包含未保存编辑，也不表示科学审核通过。文献核对会将 DOI 发送至外部元数据服务，不修改文献。</p>
    <div className="flex flex-wrap gap-2" aria-label="检查对象">
      {modes.map(choice => <button type="button" key={choice.id} className={`${formSecondaryButtonClass} aria-pressed:font-semibold aria-pressed:underline aria-pressed:underline-offset-4`}
        aria-pressed={mode === choice.id} disabled={action.pending} onClick={() => {
          setMode(choice.id); setReport(null); setPage(0); action.reset();
        }}>{choice.label}{mode === choice.id && <span>（当前）</span>}</button>)}
    </div>
    {mode !== 'tex' ? null : <label className="block">工作区内的 TeX 相对路径
      <input className={formInputClass} value={path} disabled={action.pending} onChange={event => {
        setPath(event.target.value); setReport(null); action.reset();
      }}/></label>}
    {mode !== 'references' ? null : <label className="block">当前项目文献 ID（逗号分隔，1–10项）
      <input className={formInputClass} value={ids} disabled={action.pending} onChange={event => {
        setIds(event.target.value); setReport(null); action.reset();
      }}/></label>}
    <ActionButton loading={action.pending} disabled={action.pending || (mode === 'tex' ? !path.trim() : mode === 'references' ? !ids.trim() : false)}
      onClick={() => {void run();}}>运行写作检查</ActionButton>
    {action.error ? <ErrorBar error={{level: 'blocked', message: action.error, retry: () => {void run();}}}/> : null}
    {report === null ? null : 'target' in report ? <div className="space-y-2" role="status">
      <p>检查完成：{report.findings.length}项发现；错误{report.counts.error}、警告{report.counts.warning}、建议{report.counts.suggestion}。缓存：{report.cache}。</p>
      <p className="break-all">保存内容哈希：{report.target.contentHash}；检查器：{report.valeVersion}</p>
      {report.truncated ? <p>报告已截断，不能据此声称没有其他问题。</p> : null}
      {report.target.limitations.map((limitation, index) => <p key={index}>覆盖限制：{limitation}</p>)}
      {report.droppedUnits.map((unit, index) => <p key={index}>未定位检查单元：{unit}</p>)}
      <ol>{report.findings.slice(page * 20, (page + 1) * 20).map((finding, index) => <li key={index} className="break-words py-2">
        {finding.sectionTitle} · 行{finding.line} · {finding.severity} · {finding.check}：{finding.message}
        {finding.claimId ? <p>主张：{finding.claimId}</p> : null}
      </li>)}</ol>
      <div className="flex gap-2">
        <button type="button" className={formSecondaryButtonClass} disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一页发现</button>
        <button type="button" className={formSecondaryButtonClass} disabled={(page + 1) * 20 >= report.findings.length} onClick={() => setPage(value => value + 1)}>下一页发现</button>
      </div>
    </div> : <div className="space-y-2" role="status">
      <p>核对完成：{report.results.length}篇。字段一致不是可信度证明；unknown 或 needs_review 必须人工核对。</p>
      {report.results.map(item => <div key={item.id} className="break-words">
        <p>{item.input.title} · {item.id} · 文献版本{item.revision}</p>
        {item.observations.map((observation, index) => <div key={index} className="py-2">
          <p>{observation.source}：{observation.verdict}；{observation.status}；DOI：{observation.identity}</p>
          <p>题名：{observation.fields.title}；作者：{observation.fields.authors}；年份：{observation.fields.year}</p>
          {observation.errorCode ? <p>未完成原因：{observation.errorCode}</p> : null}
          <p className="break-all">响应哈希：{observation.responseHash ?? '未取得响应'}</p>
        </div>)}
      </div>)}
    </div>}
  </section>;
}
