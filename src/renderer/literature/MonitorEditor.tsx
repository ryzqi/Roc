import {DetailsMotion} from '../shared/DetailsMotion';
import {ChoiceField} from '../shared/ChoiceField';
import {ToolPopover} from '../shared/ToolPopover';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ResearchLibraryItem} from '../../shared/types';
import {monitorSaveSchema, type MonitorSave, type MonitorQuery, type MonitorVersion, type ResearchMonitor,
  type MonitorAlert, type MonitorCheck} from '../../shared/schemas/research-monitors';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';
import type {IpcLikeResult} from '../app/loaded-state';
import MonitorHistory, {monitorButton, monitorStatus, MonitorReadState} from './MonitorHistory';
import {useLiteratureEditor} from './literature-editor-guard';

type Api = RocClient['api']['research'];
type Command =
  | {kind: 'save'; input: MonitorSave}
  | {kind: 'control'; input: Parameters<Api['controlMonitor']>[0]}
  | {kind: 'check'; input: Parameters<Api['checkMonitor']>[0]}
  | {kind: 'acknowledge'; input: Parameters<Api['acknowledgeMonitorAlert']>[0]};
type Receipt =
  | {kind: 'save' | 'control'; value: ResearchMonitor}
  | {kind: 'check'; value: MonitorCheck}
  | {kind: 'acknowledge'; value: MonitorAlert};
async function execute(client: RocClient, command: Command): Promise<IpcLikeResult<Receipt>> {
  switch (command.kind) {
    case 'save': {
      const result = await client.api.research.saveMonitor(command.input);
      return result.ok ? {ok: true, data: {kind: 'save', value: result.data}} : result;
    }
    case 'control': {
      const result = await client.api.research.controlMonitor(command.input);
      return result.ok ? {ok: true, data: {kind: 'control', value: result.data}} : result;
    }
    case 'check': {
      const result = await client.api.research.checkMonitor(command.input);
      return result.ok ? {ok: true, data: {kind: 'check', value: result.data}} : result;
    }
    case 'acknowledge': {
      const result = await client.api.research.acknowledgeMonitorAlert(command.input);
      return result.ok ? {ok: true, data: {kind: 'acknowledge', value: result.data}} : result;
    }
  }
}
const fieldStyle = 'w-full min-w-0 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 py-1 text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring disabled:opacity-50';
const sources: Array<{id: Extract<MonitorQuery, {kind: 'search'}>['search']['sources'][number]; label: string}> = [
  {id: 'openalex', label: 'OpenAlex'}, {id: 'crossref', label: 'Crossref'}, {id: 'semantic_scholar', label: 'Semantic Scholar'},
  {id: 'arxiv', label: 'arXiv'}, {id: 'pubmed', label: 'PubMed'}, {id: 'europe_pmc', label: 'Europe PMC'},
  {id: 'openreview', label: 'OpenReview'}, {id: 'acl', label: 'ACL Anthology'}, {id: 'dblp', label: 'DBLP'}, {id: 'cvf', label: 'CVF'}
];
export type MonitorDefaults = {title: string; sources?: Extract<MonitorQuery, {kind: 'search'}>['search']['sources']};
function initialDraft(monitor: ResearchMonitor | null, version: MonitorVersion | null, defaults?: MonitorDefaults) {
  const query = version?.query;
  return {title: monitor?.title ?? defaults?.title.slice(0, 200) ?? '', cadence: monitor?.cadence ?? 'weekly' as ResearchMonitor['cadence'],
    kind: query?.kind ?? 'search' as MonitorQuery['kind'],
    search: query?.kind === 'search' ? query.search.query : defaults?.title ?? '',
    sources: query?.kind === 'search' ? query.search.sources : defaults?.sources ?? ['openalex', 'crossref'] as Extract<MonitorQuery, {kind: 'search'}>['search']['sources'],
    limit: query?.kind === 'search' ? String(query.search.limit) : '10',
    maxPages: query?.kind === 'search' ? String(query.search.maxPages) : '1',
    yearFrom: query?.kind === 'search' && query.search.yearFrom !== undefined ? String(query.search.yearFrom) : '',
    yearTo: query?.kind === 'search' && query.search.yearTo !== undefined ? String(query.search.yearTo) : '',
    dateFrom: query?.kind === 'search' ? query.search.dateFrom ?? '' : '',
    dateTo: query?.kind === 'search' ? query.search.dateTo ?? '' : '',
    rerank: query?.kind === 'search' ? query.search.rerank ?? '' : '',
    acl: query?.kind === 'search' ? query.search.collections?.acl ?? '' : '',
    cvf: query?.kind === 'search' ? query.search.collections?.cvf ?? '' : '',
    target: query?.kind === 'updates' ? query : null as Extract<MonitorQuery, {kind: 'updates'}> | null};
}
export default function MonitorEditor({client, projectId, items, writable, active, monitor, version, defaults, onLockChange, onSaved}: {
  client: RocClient; projectId: string; items: ResearchLibraryItem[]; writable: boolean; active: boolean;
  monitor: ResearchMonitor | null; version: MonitorVersion | null; onLockChange: (locked: boolean) => void;
  defaults?: MonitorDefaults;
  onSaved: (value: ResearchMonitor) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => initialDraft(monitor, version, defaults));
  const [dirty, setDirty] = useState(false);
  const [command, setCommand] = useState<Command | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const mounted = useRef(true), pollCount = useRef(0);
  const submitting = useRef(false), cancelling = useRef(false), dirtyRef = useRef(false);
  const commandRef = useRef<Command | null>(null);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const action = useAsyncAction((value: Command) => execute(client, value), {label: '文献监控操作'});
  const target = useAsyncResource(draft.kind !== 'updates' || draft.target === null ? null :
    JSON.stringify([projectId, draft.target.itemId, items.map(item => [item.id, item.revision, item.archived, item.projectIds])]),
    () => client.api.research.getLibraryItem({id: draft.target!.itemId}), {label: '目标文献'});
  const cancel = useAsyncAction((checkId: string) => client.api.research.cancelMonitorCheck({
    projectId, monitorId: monitor!.id, checkId
  }), {label: '取消文献检查'});
  const live = useAsyncResource(monitor === null ? null : JSON.stringify([projectId, monitor.id, monitor.revision, refresh]),
    () => client.api.research.getMonitorChecks({projectId, monitorId: monitor!.id, offset: 0, limit: 20}), {label: '当前检查'});
  const running = live.data?.records.find(value => value.status === 'running');
  const checking = action.pending && command?.kind === 'check';
  const busy = action.pending || cancel.pending, locked = busy || command !== null || dirty;
  const editor = useLiteratureEditor({label: '监控查询', dirty: () => dirtyRef.current || commandRef.current !== null,
    busy: () => submitting.current || cancelling.current, discard: () => discard()});
  const reportLock = (): void => {
    onLockChange(submitting.current || cancelling.current || dirtyRef.current || commandRef.current !== null);
    editor.notify();
  };
  useLayoutEffect(() => {onLockChange(locked);}, [locked, onLockChange]);
  useEffect(() => () => onLockChange(false), [onLockChange]);
  useEffect(() => {
    if (!active || live.status !== 'ready' || (!checking && running === undefined) || pollCount.current >= 120) return;
    const timer = window.setTimeout(() => {pollCount.current += 1; live.reload();}, 1000);
    return () => window.clearTimeout(timer);
  }, [active, live.status, live.data, live.reload, checking, running]);
  const reload = (): void => {pollCount.current = 0; setRefresh(value => value + 1);};
  const submit = async (value: Command): Promise<void> => {
    if (!writable || submitting.current || cancelling.current || (commandRef.current !== null && commandRef.current !== value)) return;
    submitting.current = true; commandRef.current = value; reportLock();
    setCommand(value); setNote(null); setValidation(null); cancel.reset(); pollCount.current = 0;
    if (value.kind === 'check') live.reload();
    try {
      const result = await action.run(value);
      if (!mounted.current || !result.ok) return;
      commandRef.current = null; dirtyRef.current = false;
      setCommand(null); setDirty(false); reload();
      if (result.data.kind === 'save' || result.data.kind === 'control') onSaved(result.data.value);
      else if (result.data.kind === 'check') setNote(monitorStatus[result.data.value.status]);
      else setNote('提醒已标为已读');
    } finally {
      submitting.current = false;
      if (mounted.current) reportLock();
    }
  };
  const change = (patch: Partial<typeof draft>): void => {
    if (!writable || submitting.current || cancelling.current || commandRef.current !== null) return;
    dirtyRef.current = true; reportLock();
    setDraft(value => ({...value, ...patch})); setDirty(true); setValidation(null);
  };
  const save = (): void => {
    if (!writable || submitting.current || cancelling.current || commandRef.current !== null) return;
    const query = draft.kind === 'updates' ? draft.target : {kind: 'search', search: {
      query: draft.search, sources: draft.sources, limit: Number(draft.limit), maxPages: Number(draft.maxPages),
      ...(draft.yearFrom === '' ? {} : {yearFrom: Number(draft.yearFrom)}),
      ...(draft.yearTo === '' ? {} : {yearTo: Number(draft.yearTo)}),
      ...(draft.dateFrom === '' ? {} : {dateFrom: draft.dateFrom}),
      ...(draft.dateTo === '' ? {} : {dateTo: draft.dateTo}),
      ...(draft.rerank === '' ? {} : {rerank: draft.rerank}),
      ...((draft.acl || draft.cvf) ? {collections: {
        ...(draft.acl ? {acl: draft.acl} : {}), ...(draft.cvf ? {cvf: draft.cvf} : {})
      }} : {})
    }};
    const parsed = monitorSaveSchema.safeParse({projectId, requestId: crypto.randomUUID(),
      monitorId: monitor?.id ?? null, expectedRevision: monitor?.revision ?? 0, title: draft.title, cadence: draft.cadence, query});
    if (!parsed.success) {setValidation('填写名称及查询；选择至少一个来源，检查结果上限、页数及日期与年份范围是否重叠，或选择项目内 DOI 文献。'); return;}
    void submit({kind: 'save', input: parsed.data});
  };
  const stop = async (): Promise<void> => {
    if (!writable || cancelling.current || running === undefined) return;
    cancelling.current = true; reportLock();
    try {
      const result = await cancel.run(running.id);
      if (!mounted.current || !result.ok) return;
      setNote(result.data.cancelled ? '主进程已接收取消信号；等待检查终态。' : '没有对应的进行中检查，请刷新状态。');
      reload();
    } finally {
      cancelling.current = false;
      if (mounted.current) reportLock();
    }
  };
  const discard = (): void => {
    dirtyRef.current = false; commandRef.current = null; reportLock();
    setDraft(initialDraft(monitor, version, defaults)); setDirty(false); setCommand(null); action.reset(); cancel.reset();
    setValidation(null); setNote(null); reload();
  };
  const eligible = items.filter(item => !item.archived && item.projectIds.includes(projectId) && item.metadata.doi !== null);
  const targetCurrent = draft.kind !== 'updates' || draft.target === null || (target.status === 'ready' && target.data !== null &&
    !target.data.archived && target.data.projectIds.includes(projectId) && target.data.revision === draft.target.itemRevision);
  const targetChanged = draft.target !== null && target.status === 'ready' && !targetCurrent;
  const editable = writable && !busy && command === null;
  return <div className="monitor-editor space-y-4" data-testid="literature-monitor-editor">
    {monitor === null ? null : <><dl className="flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
      <dt>状态</dt><dd>{monitor.status === 'active' ? '已启用' : '已暂停'}</dd>
      <dt>下次检查</dt><dd>{monitor.nextCheckAt}</dd>
    </dl>
      <ToolPopover label="查看诊断信息" triggerTestId="literature-monitor-diagnostics-toggle" testId="literature-monitor-diagnostics">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 py-1">
          <dt>查询版本</dt><dd className="tabular-nums">{monitor.queryVersion}</dd>
          <dt>控制版本</dt><dd className="tabular-nums">{monitor.revision}</dd>
          {running === undefined ? null : <><dt>当前检查 ID</dt><dd className="break-all">{running.id}</dd></>}
        </dl>
      </ToolPopover>
    </>}
    {monitor?.lastError === null || monitor === null ? null : <p role="alert" className="break-all">{monitor.lastError}</p>}
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(100px,auto)] gap-2">
      <label>监控名称<input className={fieldStyle} aria-label="监控名称" value={draft.title} maxLength={200} disabled={!editable}
        onChange={event => change({title: event.target.value})}/></label>
      <label>检查频率<ChoiceField className={fieldStyle} value={draft.cadence} disabled={!editable}
        onChange={choiceValue => change({cadence: choiceValue as ResearchMonitor['cadence']})}>
        <option value="daily">每日</option><option value="weekly">每周</option>
      </ChoiceField></label>
    </div>
    <label className="block">监控类型<ChoiceField className={fieldStyle} value={draft.kind} disabled={!editable}
      onChange={choiceValue => change({kind: choiceValue as MonitorQuery['kind']})}>
      <option value="search">新论文检索</option><option value="updates">文献撤稿与勘误</option>
    </ChoiceField></label>
    {draft.kind === 'search' ? <>
      <label className="block">检索式<input className={fieldStyle} value={draft.search} maxLength={1000} disabled={!editable}
        onChange={event => change({search: event.target.value})}/></label>
      <fieldset disabled={!editable}><legend>检索来源</legend><div className="flex flex-wrap gap-x-4 gap-y-2 py-1">
        {sources.map(source => <label key={source.id} className="flex items-center gap-1"><input type="checkbox"
          checked={draft.sources.includes(source.id)} onChange={event => change({
            sources: event.target.checked ? [...draft.sources, source.id] : draft.sources.filter(value => value !== source.id)
          })}/>{source.label}</label>)}
      </div></fieldset>
      {draft.sources.includes('acl') ? <label className="block">ACL 集合（必填，如 2025.acl）<input className={fieldStyle} value={draft.acl} disabled={!editable} onChange={event => change({acl: event.target.value})}/></label> : null}
      {draft.sources.includes('cvf') ? <label className="block">CVF 集合（必填，如 CVPR2025）<input className={fieldStyle} value={draft.cvf} disabled={!editable} onChange={event => change({cvf: event.target.value})}/></label> : null}
      <DetailsMotion><summary className="cursor-default text-ink-muted">检索范围</summary><div className="grid grid-cols-2 gap-2 py-2">
        <label>每来源结果上限<input className={fieldStyle} type="number" min={1} max={30} value={draft.limit} disabled={!editable} onChange={event => change({limit: event.target.value})}/></label>
        <label>每来源页数<input className={fieldStyle} type="number" min={1} max={3} value={draft.maxPages} disabled={!editable} onChange={event => change({maxPages: event.target.value})}/></label>
        <label>起始年份<input className={fieldStyle} type="number" min={1000} max={9999} value={draft.yearFrom} disabled={!editable} onChange={event => change({yearFrom: event.target.value})}/></label>
        <label>截止年份<input className={fieldStyle} type="number" min={1000} max={9999} value={draft.yearTo} disabled={!editable} onChange={event => change({yearTo: event.target.value})}/></label>
        <label className="min-w-0">起始日期<input className={fieldStyle} type="date" value={draft.dateFrom} disabled={!editable} onChange={event => change({dateFrom: event.target.value})}/></label>
        <label className="min-w-0">截止日期<input className={fieldStyle} type="date" value={draft.dateTo} disabled={!editable} onChange={event => change({dateTo: event.target.value})}/></label>
        <label className="col-span-2">结果排序<ChoiceField className={fieldStyle} aria-label="结果排序" value={draft.rerank} disabled={!editable} onChange={choiceValue => change({rerank: choiceValue})}>
          <option value="">默认融合排序</option><option value="none">融合排序</option><option value="lexical">词项相关性与多样性</option>
        </ChoiceField></label>
        <p className="col-span-2 text-ink-muted">日期与年份同时填写时取交集。arXiv 按提交日期筛选；其他来源按各自的发表日期筛选。</p>
      </div></DetailsMotion>
      {monitor === null ? <p className="text-ink-muted">首次成功检索建立基线；后续发现新论文时提醒。</p> : null}
    </> : <>
      <label className="block">目标文献<ChoiceField className={fieldStyle} value={draft.target === null ? '' : `${draft.target.itemId}:${draft.target.itemRevision}`} disabled={!editable}
        onChange={choiceValue => {
          const item = eligible.find(value => `${value.id}:${value.revision}` === choiceValue);
          change({target: item === undefined ? null : {kind: 'updates', itemId: item.id, itemRevision: item.revision, doi: item.metadata.doi!}});
        }}><option value="">选择项目内 DOI 文献</option>
        {draft.target !== null && !eligible.some(item => item.id === draft.target!.itemId && item.revision === draft.target!.itemRevision) ?
          <option value={`${draft.target.itemId}:${draft.target.itemRevision}`}>已绑定目标 / {draft.target.doi}</option> : null}
        {eligible.map(item => <option key={item.id} value={`${item.id}:${item.revision}`}>{item.metadata.title} / {item.metadata.doi}</option>)}
      </ChoiceField></label>
      {draft.target === null ? null : <DetailsMotion className="text-ink-muted" data-testid="literature-monitor-target-details">
        <summary className="cursor-default">目标文献版本</summary>
        <p className="break-all py-1">{draft.target.doi} / 文献版本 {draft.target.itemRevision}</p>
      </DetailsMotion>}
      <MonitorReadState resource={target} label="目标文献"/>
      {targetChanged ? <p role="alert">目标文献已变化；重新选择后保存新的查询版本。</p> : null}
    </>}
    <div className="flex flex-wrap gap-2">
      {writable ? <button type="button" className={monitorButton} disabled={!editable || !targetCurrent || (monitor !== null && !dirty)} onClick={save}>
        {action.pending && command?.kind === 'save' ? '保存监控中' : '保存查询版本'}</button> : null}
      {!busy && (dirty || command !== null) ? <button type="button" className={monitorButton}
        onClick={() => editor.request(discard, '尚未保存的监控查询和原请求将被放弃。')}>放弃监控修改</button> : null}
      {!busy && command !== null ? (writable ? <button type="button" className={monitorButton} disabled={!writable} onClick={() => void submit(command)}>重试原监控请求</button> : null) : null}
      {monitor === null ? null : <>
        {writable ? <button type="button" className={monitorButton} disabled={!writable || locked} onClick={() => void submit({kind: 'control', input: {
          projectId, monitorId: monitor.id, expectedRevision: monitor.revision, requestId: crypto.randomUUID(),
          action: monitor.status === 'active' ? 'pause' : 'resume'
        }})}>{monitor.status === 'active' ? '暂停监控' : '恢复监控'}</button> : null}
        {writable ? <button type="button" className={monitorButton} disabled={!writable || locked || running !== undefined || !targetCurrent}
          onClick={() => void submit({kind: 'check', input: {projectId, monitorId: monitor.id,
            expectedRevision: monitor.revision, requestId: crypto.randomUUID()}})}>立即检查</button> : null}
        <button type="button" className={monitorButton} onClick={reload}>刷新检查与提醒</button>
        {running === undefined || !writable ? null : <button type="button" className={monitorButton} disabled={cancel.pending}
          onClick={() => void stop()}>取消当前检查</button>}
      </>}
    </div>
    {validation === null ? null : <p role="alert">{validation}</p>}
    {action.error === null ? null : <p role="alert" className="break-words text-[var(--st-bad)]">{action.error}</p>}
    {cancel.error === null ? null : <p role="alert" className="break-words text-[var(--st-bad)]">{cancel.error}</p>}
    {note === null ? null : <p role="status">{note}</p>}
    <MonitorReadState resource={live} label="当前检查"/>
    {running === undefined ? null : <p role="status">检查中</p>}
    {pollCount.current >= 120 && running !== undefined ? <p className="text-ink-muted">自动刷新已停止，请手动刷新检查状态。</p> : null}
    {monitor === null ? null : <MonitorHistory client={client} projectId={projectId} monitorId={monitor.id}
      queryVersion={monitor.queryVersion} refresh={refresh} locked={locked} writable={writable}
      onAcknowledge={value => void submit({kind: 'acknowledge', input: {projectId, monitorId: monitor.id, alertId: value.id, expectedRevision: 0}})}/>}
  </div>;
}
