import {planLiteratureQueries, type ResolvedLiteratureSearch} from '../../shared/literature-query-planner';
import {RestoreCandidateDialog} from './RestoreCandidateDialog';
import type {LiteratureCandidate} from '../../shared/schemas/literature-import';
import {DetailsMotion} from '../shared/DetailsMotion';
import {DesktopIcon} from '../shared/DesktopIcon';
import { useEffect, useRef, useState } from 'react';
import {Loader} from 'reicon-react/icons/Loader';
import {Search} from 'reicon-react/icons/Search';
import type { LiteratureImportResult, LiteratureSearchResult, LiteratureSearchProgress } from '../../shared/schemas/literature-import';
import { ActionButton, formButtonClass, formInputClass } from '../shared/form-ui';
import {FeedbackMotion, ActionStatus } from '../shared/action-status';
import { useImeGuard } from '../shared/hooks/use-ime-guard';
import { EmptyState } from '../shell/EmptyState';
import { LiteratureCandidateReview } from './LiteratureCandidateReview';
import type { LiteratureSearchSource } from './library-store';
import type { LiteratureStore } from './use-literature-store';
import type { LiteratureImportActions } from './use-literature-import-actions';
import {DiscoveryCandidatePreview} from './DiscoveryCandidatePreview';
import {useViewSelected} from '../shared/view-activity';
import {ReadingViewBoundary} from './ReadingViewBoundary';
import {StatusBadge, type StatusBadgeTone} from '../shared/StatusBadge';
import './discovery-search.css';

const SOURCES: { id: LiteratureSearchSource; label: string }[] = [
  { id: 'openalex', label: 'OpenAlex' }, { id: 'crossref', label: 'Crossref' },
  { id: 'semantic_scholar', label: 'Semantic Scholar' }, { id: 'arxiv', label: 'arXiv' },
  { id: 'pubmed', label: 'PubMed' }, { id: 'europe_pmc', label: 'Europe PMC' },
  { id: 'openreview', label: 'OpenReview' }, { id: 'dblp', label: 'DBLP' }
];
const SOURCE_STATUS: Record<LiteratureSearchResult['sources'][number]['status'], string> = {
  ok: '已返回', empty: '无结果', partial: '部分结果', timeout: '超时', rate_limited: '请求受限', error: '失败'
};
const SOURCE_TONE: Record<LiteratureSearchResult['sources'][number]['status'], StatusBadgeTone> = {
  ok: 'ready', empty: 'neutral', partial: 'warning', timeout: 'warning', rate_limited: 'warning', error: 'danger'
};
const DISPOSITION: Record<LiteratureImportResult['items'][number]['disposition'], string> = {
  created: '已收录', linked: '已关联', already_present: '已在文献库', skipped_archived: '已归档，未加入',
  failed: '添加失败', cancelled: '已取消', not_processed: '尚未处理'
};
const DISPOSITION_TONE: Record<LiteratureImportResult['items'][number]['disposition'], StatusBadgeTone> = {
  created: 'neutral', linked: 'neutral', already_present: 'neutral', skipped_archived: 'warning',
  failed: 'danger', cancelled: 'neutral', not_processed: 'neutral'
};

type Props = {
  store: LiteratureStore; actions: LiteratureImportActions; writable: boolean; onOpenLibrary: (id?: string) => void;
};

export default function DiscoverySearch(props: Props): React.JSX.Element {
  return <DiscoverySearchScope key={props.store.projectId ?? 'global'} {...props}/>;
}

function DiscoverySearchScope({store, actions, writable, onOpenLibrary}: Props): React.JSX.Element {
  const viewSelected = useViewSelected();
  const readingRoot = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const [years, setYears] = useState<0 | 2 | 5>(0);
  const [planMode, setPlanMode] = useState<'quick' | 'deep'>('quick');
  const [plan, setPlan] = useState<ReturnType<typeof planLiteratureQueries> | null>(null);
  const [sources, setSources] = useState<LiteratureSearchSource[]>(SOURCES.slice(0, 6).map(source => source.id));
  const [resultQuery, setResultQuery] = useState('');
  const [result, setResult] = useState<LiteratureSearchResult | null>(null);
  const [selection, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewCandidate = result?.candidates.find(candidate => candidate.candidateId === previewId) ?? result?.candidates[0] ?? null;
  const resultList = useRef<HTMLDivElement>(null);
  const [added, setAdded] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [restore, setRestore] = useState<LiteratureCandidate | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<'search' | 'more' | 'add' | null>(null);
  const [progress, setProgress] = useState<LiteratureSearchProgress[]>([]);
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const operationInFlight = useRef(false);
  const [addingIds, setAddingIds] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ result: LiteratureImportResult; titles: string[]; rowId?: string } | null>(null);
  const receiptRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!viewSelected || !receipt || document.activeElement !== document.body) return;
    const row = receipt.rowId && resultList.current?.querySelector<HTMLButtonElement>(`[data-testid="literature-import-hit-${CSS.escape(receipt.rowId)}"]`);
    const target = row || receiptRef.current;
    target?.focus({preventScroll: true});
    target?.scrollIntoView({block: 'nearest'});
  }, [receipt]);
  useEffect(() => {
    if (error === null) return;
    setPreviewOpen(false);
    if (!viewSelected) return;
    const frame = requestAnimationFrame(() => {errorRef.current?.focus(); errorRef.current?.scrollIntoView({block: 'nearest'});});
    return () => cancelAnimationFrame(frame);
  }, [error]);
  const ime = useImeGuard();
  const itemId = (candidate: LiteratureCandidate) => added.get(candidate.candidateId) ??
    (!candidate.archived && candidate.matchedLibraryItemId && (store.projectId === null ||
      store.items.some(item => item.id === candidate.matchedLibraryItemId && !item.archived)) ? candidate.matchedLibraryItemId : null);
  const inLibrary = (candidate: LiteratureCandidate) => added.has(candidate.candidateId) || !!itemId(candidate);
  const selectable = result?.candidates.filter(candidate => !candidate.archived && !inLibrary(candidate)) ?? [];
  const selected = new Set([...selection].filter(id => selectable.some(candidate => candidate.candidateId === id)));
  const action = (candidate: LiteratureCandidate) => {
    const {candidateId, archived, matchedLibraryItemId} = candidate;
    const id = itemId(candidate);
    if (inLibrary(candidate)) return {actionLabel: id ? '打开' : '查看文献库', pending: pending !== null,
      onAdd: () => onOpenLibrary(id ?? undefined)};
    const recover = archived && !restored.has(candidateId);
    const actionLabel = recover ? store.projectId === null ? '恢复文献' : '恢复并加入' :
      archived ? '重试关联' : matchedLibraryItemId ? '关联到项目' : '加入文献库';
    return {actionLabel, pending: pending !== null || !writable || (recover && !matchedLibraryItemId),
      onAdd: () => {
        if (recover) setRestore(candidate);
        else void add([candidateId], candidate.record.id);
      }};
  };
  const batch = selectable.slice(0, 30);

  const search = async (planned?: ResolvedLiteratureSearch): Promise<void> => {
    if (operationInFlight.current || (planned?.query ?? query.trim()) === '' || (planned?.sources ?? sources).length === 0) return;
    operationInFlight.current = true;
    setPending('search'); setError(null); setReceipt(null); setProgress([]);
    try {
      const year = new Date().getFullYear();
      const response = await actions.searchLiterature(planned?.query ?? query.trim(), planned?.sources ?? sources, planned?.limit ?? 30,
        planned ?? (years === 0 ? undefined : { yearFrom: year - years + 1, yearTo: year }),
        {paginated: true, onProgress: event => {
          if (mounted.current) setProgress(current => [...current.filter(item => item.source.source !== event.source.source), event]);
        }});
      if (!mounted.current) return;
      if (!response.ok) { setError(response.message); return; }
      setResult(response.result); setResultQuery(planned?.query ?? query.trim()); setSelected(new Set()); setAdded(new Map()); setRestored(new Set());
      setPreviewId(response.result.candidates[0]?.candidateId ?? null); setPreviewOpen(false);
      resultList.current?.scrollTo({top: 0});
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { operationInFlight.current = false; if (mounted.current) {setPending(null); setProgress([]);} }
  };

  const loadMore = async (): Promise<void> => {
    if (operationInFlight.current || result?.nextOffset == null) return;
    operationInFlight.current = true;
    const previous = result;
    setPending('more'); setError(null);
    try {
      const response = await actions.readSearch(previous.searchId, previous.nextOffset!, 30);
      if (!mounted.current) return;
      if (!response.ok) {setError(response.message); return;}
      const next = response.result;
      if (next.searchId !== previous.searchId || next.total !== previous.total ||
          next.nextOffset !== null && next.nextOffset <= previous.nextOffset!) throw new Error('检索分页未推进，请重新搜索。');
      const ids = new Set(previous.candidates.map(candidate => candidate.candidateId));
      if (next.candidates.some(candidate => ids.has(candidate.candidateId)) || next.candidates.length === 0) {
        throw new Error('检索分页内容不一致，请重新搜索。');
      }
      setResult({...next, candidates: [...previous.candidates, ...next.candidates]});
    } catch (cause) {if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause));}
    finally {operationInFlight.current = false; if (mounted.current) setPending(null);}
  };
  const add = async (ids: string[], rowId?: string): Promise<void> => {
    if (operationInFlight.current || result === null || !writable || ids.length === 0 || ids.length > 30) return;
    operationInFlight.current = true;
    setPending('add'); setAddingIds(new Set(ids)); setError(null); setReceipt(null);
    try {
      const response = await actions.addCandidates(result.searchId, ids);
      if (!mounted.current) return;
      if (!response.ok) { setError(response.message); return; }
      const accepted = response.result.items.filter(item =>
        item.disposition === 'created' || item.disposition === 'linked' || item.disposition === 'already_present')
        .flatMap(item => item.inputPositions.map(index => [ids[index], item.libraryItemId] as const));
      const successful = accepted.map(([id]) => id);
      setAdded(current => new Map([...current, ...accepted]));
      const skipped = new Map(response.result.items.filter(item => item.disposition === 'skipped_archived')
        .flatMap(item => item.inputPositions.map(index => [ids[index], item] as const)));
      if (skipped.size) {
        setRestored(current => new Set([...current].filter(id => !skipped.has(id))));
        setResult({...result, candidates: result.candidates.map(candidate => {
          const item = skipped.get(candidate.candidateId);
          return item ? {...candidate, archived: true, matchedLibraryItemId: item.libraryItemId} : candidate;
        })});
      }
      setSelected(current => new Set([...current].filter(id => !successful.includes(id) && !skipped.has(id))));
      setReceipt({result: response.result, rowId, titles: ids.map(id => result.candidates.find(candidate => candidate.candidateId === id)!.record.title)});
      setPreviewOpen(false);
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { operationInFlight.current = false; if (mounted.current) {setPending(null); setAddingIds(new Set());} }
  };

  return <ReadingViewBoundary selected={viewSelected} identity={result?.searchId} containerRef={readingRoot}
    scrollSelectors={['.discovery-result-list', '.discovery-preview-scroll']}>
  <section ref={readingRoot} className="discovery-search flex h-full min-h-0 flex-col" aria-label="学术搜索" data-testid="discovery-search">
    <form className="discovery-query-form ui-scroll-region" onSubmit={event => { event.preventDefault(); void search(); }}>
      <label htmlFor="discovery-query" className="discovery-query-label">研究主题或关键词</label>
      <div className="flex items-center gap-2">
        <input id="discovery-query" type="search" value={query} disabled={pending === 'search' || pending === 'more'} onChange={event => setQuery(event.target.value)} className={formInputClass}
          onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={event => { if (event.key === 'Enter' && ime.shouldIgnoreKeyDown(event)) event.preventDefault(); }} />
        <ActionButton type="submit" variant={selected.size > 0 ? 'secondary' : 'primary'}
          disabled={pending !== null || query.trim() === '' || sources.length === 0}
          data-testid="discovery-submit" loading={pending === 'search'} loadingLabel="搜索中">
          <DesktopIcon glyph={Search} />搜索
        </ActionButton>
      </div>
      <div className="discovery-query-options">
      <div className="discovery-date-options" role="group" aria-label="发表时间">
        {([0, 2, 5] as const).map(value => <button key={value} type="button" aria-pressed={years === value} disabled={pending !== null}
          onClick={() => setYears(value)}>
          {value === 0 ? '不限时间' : `近 ${value} 年`}
        </button>)}
      </div>
      <DetailsMotion>
        <summary className="min-h-7 py-1 text-ink-muted">检索来源（{sources.length} 个）</summary>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {SOURCES.map(source => <label key={source.id} className="flex min-h-6 items-center gap-2 text-ink-muted">
            <input type="checkbox" checked={sources.includes(source.id)} disabled={pending !== null}
              onChange={event => setSources(current => event.target.checked ? [...current, source.id] : current.filter(id => id !== source.id))} />
            {source.label}
          </label>)}
        </div>
      </DetailsMotion>
      </div>
      <DetailsMotion>
        <summary>检索策略预览</summary>
        <div className="flex flex-col gap-2 py-2" data-testid="discovery-plan">
          <div role="group" aria-label="检索策略" className="flex gap-3">
            {(['quick', 'deep'] as const).map(mode => <label key={mode}><input type="radio" name="discovery-plan-mode"
              checked={planMode === mode} disabled={pending !== null} onChange={() => {setPlanMode(mode); setPlan(null);}}/>
              {mode === 'quick' ? '原始查询' : '互补术语展开'}</label>)}
          </div>
          <ActionButton disabled={pending !== null || query.trim() === '' || sources.length === 0} data-testid="discovery-plan-preview"
            onClick={() => {try {setPlan(planLiteratureQueries({query: query.trim(), sources, mode: planMode, limit: 30, maxPages: 1,
              ...(years === 0 ? {} : {recentYears: years})})); setError(null);} catch (cause) {setPlan(null); setError(cause instanceof Error ? cause.message : String(cause));}}}>预览查询与预算</ActionButton>
          {plan === null ? null : <>
            <p className="text-ink-muted tabular-nums">至多 {plan.maximumProviderPages.toLocaleString()} 个来源页；仅展开术语，不保证主题覆盖。</p>
            <p className="text-ink-muted">时间范围：{plan.time.dateFrom ?? '不限'} 至 {plan.time.dateTo ?? '不限'}（UTC）</p>
            <ul className="flex flex-col gap-2">{plan.queries.map((entry, index) => <li key={index} className="flex min-w-0 flex-col items-start gap-1">
              <p className="break-words">{entry.query}</p><p className="break-words text-ink-muted">{entry.sources.join(', ')}</p>
              <ActionButton disabled={pending !== null} data-testid={`discovery-plan-execute-${index}`} onClick={() => void search(entry)}>执行此查询</ActionButton>
            </li>)}</ul>
          </>}
        </div>
      </DetailsMotion>
    </form>

    {viewSelected ? <div className="discovery-result-workspace" data-preview-open={previewOpen}>
    <div ref={resultList} className="discovery-result-list" aria-busy={pending === 'search'}>
      <FeedbackMotion>{error === null ? null : <ActionStatus ref={errorRef} tabIndex={-1} state="error" className="mb-3 text-[var(--st-bad)]">{error}</ActionStatus>}</FeedbackMotion>
      {pending !== 'search' ? null : <section className="mb-4 flex flex-col gap-2" aria-label="来源检索进度" data-testid="discovery-source-progress">
        <ul className="flex flex-wrap gap-x-4 gap-y-2 text-ink-muted">{sources.map(source => {
          const completed = progress.find(item => item.source.source === source)?.source;
          return <li key={source} className="flex min-w-0 items-center gap-2">
            <span>{SOURCES.find(item => item.id === source)?.label ?? source}：</span>
            <StatusBadge tone={completed === undefined ? 'processing' : SOURCE_TONE[completed.status]}
              label={completed === undefined ? '等待结果' : SOURCE_STATUS[completed.status]} />
            {completed !== undefined && completed.returnedCount > 0 ? <span className="tabular-nums">{completed.returnedCount} 篇</span> : null}
          </li>;
        })}</ul>
        {progress.every(item => item.records.length === 0) ? null : <>
          <p className="text-ink-muted">已返回原始记录，来源合并完成后可选择加入。</p>
          <ul>{progress.flatMap(item => item.records.map((record, index) => <li key={`${item.source.source}:${index}`}
            className="py-2 break-words">{record.title}</li>)).slice(0, 30)}</ul>
        </>}
      </section>}
      <FeedbackMotion>{result === null ? (pending === 'search' ? <EmptyState compact tone="loading" icon={Loader} title="正在检索论文…" /> : null) : <>
        <div role="status" className="flex flex-col gap-2" data-testid="discovery-source-report">
          <h3 className="break-words font-medium text-ink-primary">{resultQuery}</h3>
          <ActionStatus state={result.status === 'failed' ? 'error' : result.status === 'partial' ? 'idle' : 'success'}
            announce={false} className="tabular-nums text-ink-primary">
            {result.status === 'failed' ? '各来源均未完成检索' : result.status === 'partial' ? '部分来源未完成，已保留可用结果' : '检索已返回'}，{result.total.toLocaleString('zh-CN')} 篇候选
          </ActionStatus>
          <ul className="flex flex-wrap gap-x-4 gap-y-2 text-ink-muted">
            {result.sources.map(source => <li key={source.source} className="flex min-w-0 flex-wrap items-center gap-2">
              <span>{SOURCES.find(entry => entry.id === source.source)?.label ?? source.source}：</span>
              <StatusBadge tone={SOURCE_TONE[source.status]} label={SOURCE_STATUS[source.status]} />
              {source.returnedCount > 0 ? <span className="tabular-nums">{source.returnedCount.toLocaleString('zh-CN')} 篇</span> : null}
              {source.retryAfterMs === null ? null : <span className="tabular-nums">{Math.ceil(source.retryAfterMs / 1000)} 秒后可重试</span>}
              {source.errorCode === null ? null : <span>（{source.errorCode}）</span>}
            </li>)}
          </ul>
          {result.warnings.length === 0 ? null : <DetailsMotion data-reading-detail="search-warnings" className="text-ink-muted"><summary>检索说明</summary>
            <ul className="mt-2 space-y-2">{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </DetailsMotion>}
          {result.truncated ? <p className="text-ink-muted">候选仅覆盖本次已请求的来源页面，可缩小主题或时间范围继续检索。</p> : null}
        </div>
        {result.candidates.length === 0 ? <EmptyState compact title="没有匹配的文献" action={{ label: '修改查询', onClick: () => document.getElementById('discovery-query')?.focus() }} /> : <>
          {writable && batch.length > 0 && <div className="mt-4 flex flex-wrap items-center justify-between gap-2 py-2">
            <label className="flex min-h-6 items-center gap-2 text-ink-muted">
              <input type="checkbox" checked={batch.every(candidate => selected.has(candidate.candidateId))}
                disabled={pending !== null}
                onChange={event => setSelected(event.target.checked ? new Set(batch.map(candidate => candidate.candidateId)) : new Set())} />
              选择可添加文献
            </label>
            <span className="tabular-nums text-ink-muted">已选 {selected.size} 篇{selectable.length > 30 ? '，每次最多 30 篇' : ''}</span>
          </div>}
          <ul>{result.candidates.map(candidate => <LiteratureCandidateReview key={candidate.candidateId} candidate={candidate}
            compact active={candidate.candidateId === previewCandidate?.candidateId}
            onPreview={() => {setPreviewId(candidate.candidateId); setPreviewOpen(true);}}
            {...action(candidate)} inLibrary={inLibrary(candidate)} adding={addingIds.has(candidate.candidateId)} selected={selected.has(candidate.candidateId)}
            onSelectionChange={!writable ? undefined : checked => setSelected(() => {
              const next = new Set(selected); if (checked && next.size < 30) next.add(candidate.candidateId); else if (!checked) next.delete(candidate.candidateId); return next;
            })} />)}</ul>
          {result.nextOffset == null ? null : <ActionButton className="my-3" data-testid="discovery-load-more"
            disabled={pending !== null} loading={pending === 'more'} loadingLabel="正在加载…" onClick={() => void loadMore()}>
            加载更多（{result.candidates.length} / {result.total}）
          </ActionButton>}
        </>}
      </>}</FeedbackMotion>
      <FeedbackMotion>{receipt === null ? null : <section ref={receiptRef} tabIndex={-1} aria-label="添加结果" data-testid="discovery-receipt" className="mt-4 pt-4">
        <ActionStatus state={receipt.result.status === 'completed' ? 'success' : receipt.result.counts.failed > 0 ? 'error' : 'idle'}
          role="status" className="tabular-nums">
          已收录 {receipt.result.counts.created + receipt.result.counts.linked} 篇，重复 {receipt.result.counts.alreadyPresent} 篇，
          需处理 {receipt.result.counts.skippedArchived + receipt.result.counts.cancelled + receipt.result.counts.notProcessed} 篇，失败 {receipt.result.counts.failed} 篇
        </ActionStatus>
        <ul className="mt-2 space-y-2">{receipt.result.items.map(item => <li key={item.entryKey} className="flex min-w-0 flex-wrap items-center gap-2 text-ink-muted">
          <span>{item.inputPositions.map(index => receipt.titles[index]).join('、')}：</span>
          <StatusBadge tone={DISPOSITION_TONE[item.disposition]} label={DISPOSITION[item.disposition]} />
          {item.errorCode === null ? null : <span>（{item.errorCode}）</span>}
        </li>)}</ul>
        <button type="button" className={`${formButtonClass} mt-3`} onClick={() => onOpenLibrary()}>查看文献库</button>
      </section>}</FeedbackMotion>
      {!writable ? <p role="note" className="mt-3 text-ink-muted">项目已归档，可搜索和查看，恢复项目后可添加文献。</p> : null}
    </div>
    {previewCandidate ? <DiscoveryCandidatePreview key={previewCandidate.candidateId} candidate={previewCandidate} revealed={previewOpen}
      {...action(previewCandidate)} adding={addingIds.has(previewCandidate.candidateId)}
      onBack={() => {setPreviewOpen(false); requestAnimationFrame(() => {
        resultList.current?.querySelector<HTMLButtonElement>(`[data-testid="discovery-preview-${CSS.escape(previewCandidate.candidateId)}"]`)?.focus({preventScroll: true});
      });}}/> : null}
    </div> : null}
    {selected.size === 0 ? null : <div className="flex shrink-0 items-center justify-end gap-2 px-6 py-3">
      {writable ? <ActionButton variant="primary" disabled={pending !== null || !writable}
        loading={pending === 'add' && [...selected].every(id => addingIds.has(id))} loadingLabel="添加中"
        data-testid="discovery-add-selected" onClick={() => void add([...selected])}>
        加入文献库（{selected.size} 篇）
      </ActionButton> : null}
    </div>}
    {restore && <RestoreCandidateDialog candidate={restore} client={store.client} projectId={store.projectId} writable={writable}
      onCancel={() => setRestore(null)} onRestored={linked => {
        setRestore(null);
        setRestored(current => new Set(current).add(restore.candidateId));
        if (linked) {
          setAdded(current => new Map(current).set(restore.candidateId, restore.matchedLibraryItemId!));
          store.reload();
        } else void add([restore.candidateId], restore.record.id);
      }}/>}
  </section></ReadingViewBoundary>;
}
