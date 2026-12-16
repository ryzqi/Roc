import type {WikiPagesProps} from './wiki-page-presentation';
import {useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {InspectorPane} from '../shell/InspectorPane';
import {jobs, reasons} from './wiki-page-presentation';
import {ToolPopover} from '../shared/ToolPopover';
import {TechnicalDetails} from '../shared/TechnicalDetails';

import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';

import {ActionButton, formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';

import {ScientificStatementReference} from './ScientificPaperKnowledge';
import {WikiScientificExplanation} from './WikiScientificExplanation';
import {statementReferenceKey} from './scientific-wiki';

import {classification, kinds, layers, templates} from './wiki-page-presentation';

import {useWikiPageEditor} from './use-wiki-page-editor';
import {WikiSectionEditor} from './WikiSectionEditor';
import {WikiRevisionInspector, PaperOriginal, ScientificPaperSourceReference} from './WikiRevisionInspector';
import {ClaimComparisonPanel} from './ClaimComparisonPanel';
import {WikiReadingGuide} from './WikiReadingGuide';
const ScientificMarkdown = retryableLazy(() => import('./ScientificMarkdown'));
const button = formSecondaryButtonClass;
const paperJobs = {queued: '排队中', running: '生成中', ready: '已生成', failed: '生成失败'};
const jobStates = {queued: 'pending', running: 'pending', ready: 'success', failed: 'error'} as const;
export function WikiPageDetail({client, projectId, pageId, writable, onAskAssistant, onEditing, onNavigate, onChanged, inspectionAnchor}: Omit<WikiPagesProps, 'snapshot' | 'onLock'> & {
  pageId: string; inspectionAnchor: RefObject<HTMLElement | null>; onEditing: (value: boolean) => void; onNavigate: (id: string) => void; onChanged: () => void}): React.JSX.Element {
  const historyTrigger = useRef<HTMLButtonElement>(null);
  const sectionHeadings = useRef(new Map<string, HTMLHeadingElement>());
  const [sectionFocus, setSectionFocus] = useState<string | null>(null);
  const {
    page, edit, setEdit, sectionOffset, setSectionOffset, historyOpen, setHistoryOpen, compile,
    retryPaper, synthesize, editor, pending, locked, onHistoryPending, mutate
  } = useWikiPageEditor({client, projectId, pageId, writable, onEditing, onChanged});
  const data = page.data;
  useLayoutEffect(() => {
    if (sectionFocus === null || edit !== null) return;
    const heading = sectionHeadings.current.get(sectionFocus);
    if (!heading) return;
    heading.focus({preventScroll: true});
    heading.scrollIntoView({block: 'start', behavior: 'instant'});
    setSectionFocus(null);
  }, [sectionFocus, sectionOffset, edit]);
  if (data === null) return <div><FeedbackMotion><ActionStatus state={page.error ? 'error' : 'pending'} icon={page.error ? undefined : null}>{page.error ?? '正在读取页面…'}</ActionStatus></FeedbackMotion>
    <ActionButton variant="compact" aria-label="重试读取" loading={page.status === 'loading'} loadingLabel="正在读取页面…" onClick={page.reload}>重试读取</ActionButton></div>;
  // Routine provenance notes stay in the audit data; reading only surfaces actionable issues.
  const checks = [...new Map(data.lint.filter(issue => issue.code !== 'uncited' && issue.code !== 'isolated')
    .map(issue => [`${issue.code}:${issue.message}`, issue])).values()];
  return <article className="knowledge-article space-y-3" data-testid="wiki-page-detail" aria-busy={pending}>
    <h2 className="break-words text-[length:var(--font-h2-size)] font-semibold">{data.page.title}</h2>
    <div className="flex flex-wrap gap-x-2 text-xs text-ink-muted" data-testid="wiki-page-status">
      <span>{kinds[data.page.kind]}</span><span>草稿</span>
      <ActionStatus key={data.page.job ? `${data.page.job.generation}:${data.page.job.status}` : 'uncompiled'}
        state={data.page.job ? jobStates[data.page.job.status] : 'idle'} announce={false}>
        {data.page.job ? jobs[data.page.job.status] : '待编译'}
      </ActionStatus>
      {data.paperJob && data.paperJob.status !== 'ready' && <ActionStatus key={`${data.paperJob.generation}:${data.paperJob.status}`}
        state={jobStates[data.paperJob.status]} announce={false}>论文卡片：{paperJobs[data.paperJob.status]}</ActionStatus>}
      {data.current && <span>{reasons[data.current.reason]}</span>}
      <span>{layers[classification(data.page).layer]}</span><span>{templates[classification(data.page).template]}</span>
    </div>
    <div className="knowledge-page-actions">
      <ActionButton variant="compact" aria-label="刷新页面" disabled={locked} loading={page.status === 'loading'}
        loadingLabel="正在刷新页面…" onClick={page.reload}>刷新页面</ActionButton>
      {writable && <ActionButton variant="compact" aria-label="重新编译" loading={compile.pending} loadingLabel="正在提交编译…"
        disabled={locked || ['running', 'queued'].includes(data.page.job?.status ?? '')}
        onClick={() => {void mutate(() => compile.run(data.page.revision));}}>重新编译</ActionButton>}
      {writable && data.paperJob && <ActionButton variant="compact" aria-label="重新生成论文卡片" loading={retryPaper.pending} loadingLabel="正在提交生成…"
        disabled={locked || ['running', 'queued'].includes(data.paperJob.status)}
        onClick={() => {void mutate(() => retryPaper.run());}}>重新生成论文卡片</ActionButton>}
      <button ref={historyTrigger} data-inspector-trigger type="button" className={button} disabled={locked} aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}>修订历史</button>
      <ToolPopover label="查看诊断信息" triggerTestId="wiki-page-diagnostics-toggle" testId="wiki-page-diagnostics">
        <p className="break-all py-2 text-xs tabular-nums text-ink-muted">草稿修订 r{data.page.revision}</p>
      </ToolPopover>
      {writable && onAskAssistant && <button className={button} disabled={locked} onClick={() => onAskAssistant(
        `请用 research_wiki_read_content（view=page）读取当前项目的 Wiki 页面 ${pageId}（${data.page.title}），核对 lint 与原始证据后综合主题草稿。每个事实注明原始 evidenceId；过期依据先回原文检索。可用 research_wiki_draft 保存生成章节，保留人工章节，不确认科学支持。`)}>交给助手综合</button>}
    </div>
    <WikiReadingGuide projectId={projectId} data={data} disabled={locked || page.status !== 'ready'} onAskAssistant={onAskAssistant}
      onInspectSection={(id, index) => {setSectionOffset(() => Math.floor(index / 10) * 10); setSectionFocus(id);}}/>
    {synthesize.pending && <ActionStatus state="pending" testId="wiki-synthesis-status">正在更新助手章节…</ActionStatus>}
    <FeedbackMotion>{(page.error || compile.error || retryPaper.error || synthesize.error || data.page.job?.error || data.paperJob?.error) &&
      <ActionStatus state="error">{page.error ?? compile.error ?? retryPaper.error ?? synthesize.error ?? data.page.job?.error ?? data.paperJob?.error}</ActionStatus>}</FeedbackMotion>
    <InspectorPane open={historyOpen} overlay anchorRef={inspectionAnchor} returnFocusRef={historyTrigger}
      title="修订历史" testId="wiki-revision-inspector" onClose={() => {if (!pending) setHistoryOpen(() => false);}}>
      <WikiRevisionInspector key={data.page.revision} client={client} projectId={projectId} pageId={pageId} currentRevision={data.page.revision}
      writable={writable} locked={locked} onPending={onHistoryPending} onChanged={() => {page.reload(); onChanged();}}/>
    </InspectorPane>
    {(data.page.kind === 'comparison' || data.page.kind === 'dispute') && <ClaimComparisonPanel client={client} projectId={projectId}/>}
    {checks.length > 0 && <section className="knowledge-page-checks" data-testid="wiki-page-lint">
      <h3 className="inline-flex flex-wrap gap-x-2"><span>来源待处理</span><span className="tabular-nums text-ink-muted">{checks.length} 项</span></h3>
      <ul className="max-h-40 overflow-auto text-xs">{checks.map(issue => <li key={`${issue.code}:${issue.message}`} className="break-words py-1">{issue.message}</li>)}</ul>
    </section>}
    {edit !== null && <WikiSectionEditor client={client} projectId={projectId} data={edit.page} section={edit.section} writable={writable}
      onClose={() => setEdit(null)} onSaved={() => {setEdit(null); page.reload(); onChanged();}}/>}
    {edit === null && <div>{data.current?.sections.slice(sectionOffset, sectionOffset + 10).map(section => <section key={section.id} className="knowledge-section">
        <div className="flex flex-wrap items-start justify-between gap-2"><h3 tabIndex={-1}
          ref={node => {if (node) sectionHeadings.current.set(section.id, node); else sectionHeadings.current.delete(section.id);}}
          className="min-w-0 flex-1 break-words text-[length:var(--font-h3-size)] font-semibold">{section.title}</h3>
          {writable && <button className={`${button} shrink-0`} disabled={pending} onClick={() => {
            if (!writable || editor.busy()) return;
            onEditing(true); setEdit({section, page: data});
          }}>编辑章节</button>}</div>
        <p className="flex flex-wrap gap-x-2 text-xs text-ink-muted">
          <span>{section.owner === 'human' ? '人工维护' : '生成草稿'}</span>
          {section.status === 'stale' && <span>依据已改变，待更新</span>}
        </p>
        {writable && section.owner === 'assistant' && section.status === 'stale' && <button className={button} disabled={pending}
          onClick={() => {void mutate(() => synthesize.run(data, section.id));}}>更新此助手章节</button>}
        {writable && onAskAssistant && data.page.kind !== 'source' && section.owner !== 'human' && Boolean(section.paperKnowledgeSources?.length) &&
          <button className={button} disabled={pending} onClick={() => onAskAssistant(
            `请为此 Wiki 章节补充新论文来源。当前操作上下文：${JSON.stringify({projectId, pageId,
              sectionIds: [section.id], expectedRevision: data.page.revision, expectedBasisDigest: data.basisDigest,
              existingPaperKnowledgeSources: section.paperKnowledgeSources})}。先用 research_wiki_read_content（view=page）核对当前修订，读取相关新论文已发布的科研知识代次；` +
            '若来源或目标不明确，先询问我。调用 research_wiki_update_sources 仅更新此节的 paperKnowledgeSources，保留人工章节和历史修订。' +
            '依据更新收据中的最新 revision 与 basisDigest 调用 research_wiki_resynthesize，仅重建此节。展示原始来源、未解决问题与未人工审核状态。'
          )}>用新论文更新此节</button>}
        {section.scientificExplanation ? <>
          <WikiScientificExplanation client={client} projectId={projectId} explanation={section.scientificExplanation}
            current={section.status === 'current'} sourceReady={page.status === 'ready'}/>
          <TechnicalDetails label="完整章节记录与原始条件">
            <div className="knowledge-section-body" data-testid="wiki-section-body"><LazyBoundary fallback={<p className="whitespace-pre-wrap">{section.body}</p>}><ScientificMarkdown text={section.body}/></LazyBoundary></div>
          </TechnicalDetails>
        </> : <div className="knowledge-section-body" data-testid="wiki-section-body"><LazyBoundary fallback={<p className="whitespace-pre-wrap">{section.body}</p>}><ScientificMarkdown text={section.body}/></LazyBoundary></div>}
        {page.status === 'ready' && <>
          {section.scientificStatements?.map((statement, index) => <ScientificStatementReference
            key={`${statementReferenceKey(statement)}:${index}`} client={client} projectId={projectId} statement={statement}/>)}
          {section.paperKnowledgeSources?.map(source => <ScientificPaperSourceReference
            key={JSON.stringify(source)} client={client} projectId={projectId} source={source}/>)}
        </>}
        {section.paperSources?.map(source => <PaperOriginal key={`${source.chunkId}:${source.indexedVersion}`}
          client={client} projectId={projectId} source={source}/>)}
        {section.evidenceIds.map(id => {
          const source = data.sources.find(item => item.evidenceId === id);
          return <div key={id} className="flex flex-wrap items-center gap-2 text-xs">
            <span className="break-words">原始证据：{source?.title ?? '来源不可读取'}</span>
            <span className="text-ink-muted">{source?.status === 'recorded' ? '已记录来源' : '失效或缺失'}</span>
            <TechnicalDetails label="原文摘录与校验">
              <p className="break-words">{source?.locator}</p>
              <p className="break-all">证据标识 {id}</p>
              <blockquote className="ui-scroll-region max-h-60 whitespace-pre-wrap break-words border-l-[0.5px] border-line-default pl-3">
                {source?.excerpt ?? '此证据已不可读取，请核对来源。'}
              </blockquote>
            </TechnicalDetails>
          </div>;
        })}
        <div className="flex flex-wrap gap-2">{section.links.map(id => <button key={id} className={button} disabled={pending}
          onClick={() => {if (!editor.busy()) onNavigate(id);}}>
          {data.links.find(link => link.id === id)?.title ?? '链接已缺失'}</button>)}</div>
      </section>)}</div>}
    {edit === null && (data.current?.sections.length ?? 0) > 10 && <div className="flex flex-wrap gap-2"><button className={button} disabled={pending || sectionOffset === 0} onClick={() => setSectionOffset(v => Math.max(0, v - 10))}>前 10 节</button>
      <button className={button} disabled={pending || sectionOffset + 10 >= (data.current?.sections.length ?? 0)} onClick={() => setSectionOffset(v => v + 10)}>后 10 节</button></div>}
  </article>;
}
