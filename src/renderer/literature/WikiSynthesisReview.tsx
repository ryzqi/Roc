import {useEffect, useRef, useState} from 'react';
import type {WikiPage, WikiPaperKnowledgeSource, WikiSynthesisDraft} from '../../shared/schemas/research-wiki-pages';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';
import {ActionButton, formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {ActionStatus, FeedbackMotion} from '../shared/action-status';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import {useLiteratureEditor} from './literature-editor-guard';

/** 固定页面和原始来源上的章节草稿，不接受模型提交任意管理动作。 */
export function WikiSynthesisReview({client, projectId, data, sectionIds, updateSources, writable, onClose, onSourcesSaved, onSaved}: {
  client: RocClient; projectId: string; data: WikiPage; sectionIds: string[]; updateSources: boolean; writable: boolean;
  onClose: () => void; onSourcesSaved: (page: WikiPage) => void; onSaved: (page: WikiPage) => void;
}): React.JSX.Element {
  const [basis, setBasis] = useState(data), [targets, setTargets] = useState(sectionIds);
  const [selected, setSelected] = useState<WikiPaperKnowledgeSource[]>([]), [draft, setDraft] = useState<WikiSynthesisDraft | null>(null);
  const [query, setQuery] = useState(''), [search, setSearch] = useState<{query: string; offset: number; digest: string | null}>({query: '', offset: 0, digest: null});
  const busy = useRef(false), mounted = useRef(true), registered = useRef(false);
  const current = useRef({draft, selected}); current.current = {draft, selected};
  const candidates = useAsyncResource(updateSources ? `wiki-sources:${projectId}:${search.query}:${search.offset}:${search.digest}` : null,
    () => client.api.research.searchWikiKnowledge({projectId, documentIds: [], kind: 'entity', entityTypes: [],
      query: search.query, offset: search.offset, limit: 20, basisDigest: search.digest}), {label: '读取可用论文来源'});
  const sources = [...new Map((candidates.data?.hits ?? []).filter(hit => hit.kind === 'entity')
    .map(hit => [hit.source.documentId, {source: hit.source, title: hit.value.canonicalName}])).values()];
  const enroll = useAsyncAction(() => client.api.research.updateWikiSources({projectId, pageId: basis.page.id,
    expectedRevision: basis.page.revision, expectedBasisDigest: basis.basisDigest, sectionIds: targets,
    paperKnowledgeSources: selected}), {label: '登记论文来源'});
  const prepare = useAsyncAction((page: WikiPage) => client.api.research.prepareWikiSynthesis({projectId, pageId: page.page.id,
    expectedRevision: page.page.revision, expectedBasisDigest: page.basisDigest, sectionIds: targets}), {label: '生成章节草稿'});
  const submit = useAsyncAction((value: WikiSynthesisDraft) => client.api.research.submitWikiSynthesis(value), {label: '保存章节草稿'});
  const refresh = useAsyncAction(() => client.api.research.readWiki({projectId, pageId: basis.page.id}), {label: '读取最新修订'});
  const pending = enroll.pending || prepare.pending || submit.pending || refresh.pending;
  const editor = useLiteratureEditor({label: 'Wiki 生成草稿', dirty: () => current.current.draft !== null || current.current.selected.length > 0,
    busy: () => busy.current, discard: () => {setDraft(null); setSelected([]);}});
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const generate = async (): Promise<void> => {
    if (!writable || busy.current || targets.length === 0 || (updateSources && !registered.current && selected.length === 0)) return;
    busy.current = true; editor.notify();
    try {
      let page = basis;
      if (updateSources && !registered.current) {
        const receipt = await enroll.run();
        if (!mounted.current || !receipt.ok) return;
        registered.current = true; page = receipt.data; setBasis(page); onSourcesSaved(page);
      }
      const result = await prepare.run(page);
      if (mounted.current && result.ok) setDraft(result.data);
    } finally {busy.current = false; if (mounted.current) editor.notify();}
  };
  const save = async (): Promise<void> => {
    if (!writable || busy.current || draft === null) return;
    busy.current = true; editor.notify();
    try {
      const result = await submit.run(draft);
      if (mounted.current && result.ok) {setDraft(null); onSaved(result.data);}
    } finally {busy.current = false; if (mounted.current) editor.notify();}
  };
  const reload = async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true; editor.notify();
    try {
      const result = await refresh.run();
      if (mounted.current && result.ok) {setBasis(result.data); setDraft(null); prepare.reset(); submit.reset(); enroll.reset();}
    } finally {busy.current = false; if (mounted.current) editor.notify();}
  };
  return <section className="space-y-3 border-t-[0.5px] border-line-default pt-3" aria-label="Wiki 草稿审核" data-testid="wiki-synthesis-review" aria-busy={pending}>
    <h3 className="text-[length:var(--font-h3-size)] font-semibold">{updateSources ? '更新章节来源' : '生成章节草稿'}</h3>
    <p className="text-xs tabular-nums text-ink-muted">依据修订 r{basis.page.revision}，最多选择 3 节。生成草稿不会确认科学支持。</p>
    <fieldset disabled={pending || draft !== null || registered.current} className="space-y-2 text-xs">
      <legend className="mb-2">目标章节</legend>
      {(basis.current?.sections ?? []).filter(section => section.owner === 'assistant' &&
        (updateSources ? sectionIds.includes(section.id) : section.status === 'stale')).map(section => <label key={section.id} className="flex items-center gap-2">
        <input type="checkbox" checked={targets.includes(section.id)} disabled={!targets.includes(section.id) && targets.length >= 3}
          onChange={event => setTargets(value => event.target.checked ? [...value, section.id] : value.filter(id => id !== section.id))}/>{section.title}
      </label>)}
    </fieldset>
    {updateSources && !registered.current && <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-2 text-xs">查找原始论文<input className={formInputClass} value={query} maxLength={300}
          disabled={pending} onChange={event => setQuery(event.target.value)}/></label>
        <ActionButton variant="compact" disabled={pending} onClick={() => setSearch({query: query.trim(), offset: 0, digest: null})}>查找来源</ActionButton>
      </div>
      <fieldset disabled={pending} className="space-y-2 text-xs"><legend className="mb-2">已发布的原始来源</legend>
        {sources.map(({source, title}) => <label key={source.documentId} className="flex items-start gap-2">
          <input type="checkbox" checked={selected.some(value => value.documentId === source.documentId)}
            disabled={!selected.some(value => value.documentId === source.documentId) && selected.length >= 12}
            onChange={event => setSelected(value => event.target.checked ? [...value, source] : value.filter(item => item.documentId !== source.documentId))}/>
          <span className="min-w-0 break-words">{title}<TechnicalDetails label="来源身份"><p className="break-all">{source.documentId}</p>
            <p className="break-all">{source.generationId}</p></TechnicalDetails></span>
        </label>)}
      </fieldset>
      {candidates.status === 'loading' && <ActionStatus state="pending">正在读取论文来源…</ActionStatus>}
      {candidates.status === 'ready' && sources.length === 0 && <ActionStatus state="idle">没有可用来源，请先在文献库完成论文深读。</ActionStatus>}
      {candidates.error && <><ActionStatus state="error">{candidates.error}</ActionStatus><ActionButton variant="compact" onClick={candidates.reload}>重试读取来源</ActionButton></>}
      {candidates.data?.nextOffset !== null && candidates.data?.nextOffset !== undefined && <ActionButton variant="compact" disabled={pending}
        onClick={() => {
          const result = candidates.data;
          if (result && result.nextOffset !== null) setSearch(value => ({...value, offset: result.nextOffset ?? 0, digest: result.basisDigest}));
        }}>下一页来源</ActionButton>}
      <p className="text-xs text-ink-muted">已选 {selected.length} 篇。登记来源不覆盖正文；生成失败后可在此重试。</p>
    </div>}
    {registered.current && <ActionStatus state="success" testId="wiki-source-receipt">来源已登记 r{basis.page.revision}，章节草稿尚未保存。</ActionStatus>}
    {draft !== null && <div className="space-y-3" data-testid="wiki-synthesis-diff">
      {draft.sections.map(section => <section key={section.id} className="space-y-2" aria-label={`${section.title}差异`}>
        <h4>{section.title}</h4><div className="knowledge-editor-preview">
          <div><h5 className="text-xs text-ink-muted">当前版本</h5><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{basis.current?.sections.find(value => value.id === section.id)?.body}</pre></div>
          <div><h5 className="text-xs text-ink-muted">待保存草稿</h5><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{section.body}</pre></div>
        </div>
      </section>)}
    </div>}
    <FeedbackMotion>{(enroll.error || prepare.error || submit.error || refresh.error) && <ActionStatus state="error">
      {enroll.error ?? prepare.error ?? submit.error ?? refresh.error}</ActionStatus>}</FeedbackMotion>
    <div className="flex flex-wrap gap-2">
      {draft === null ? <ActionButton variant="primary" disabled={!writable || pending || targets.length === 0 || (updateSources && !registered.current && selected.length === 0)}
        loading={prepare.pending || enroll.pending} loadingLabel="正在生成章节草稿…" onClick={() => {void generate();}}>
        {updateSources && !registered.current ? '登记来源并生成草稿' : '生成草稿'}</ActionButton> :
        <ActionButton variant="primary" disabled={!writable || pending} loading={submit.pending} loadingLabel="正在保存章节草稿…" onClick={() => {void save();}}>保存审核后的草稿</ActionButton>}
      <ActionButton variant="compact" disabled={pending} loading={refresh.pending} loadingLabel="正在读取最新修订…" onClick={() => {void reload();}}>读取最新修订</ActionButton>
      <button type="button" className={formSecondaryButtonClass} disabled={pending}
        onClick={() => editor.request(onClose, '继续将放弃未保存的 Wiki 草稿；已经登记的来源和历史修订会保留。')}>取消草稿</button>
    </div>
  </section>;
}
