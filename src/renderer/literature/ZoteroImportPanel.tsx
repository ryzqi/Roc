import {DesktopIcon} from '../shared/DesktopIcon';
import {DisclosurePanel} from '../shared/DisclosurePanel';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import {ChoiceField} from '../shared/ChoiceField';
import {useCallback, useEffect, useRef, useState} from 'react';
import {AlertTriangle} from 'reicon-react/icons/AlertTriangle';
import type {ZoteroItem, ZoteroPageRequest, ZoteroPreviewPage, ZoteroScope, ZoteroReview} from '../../shared/schemas/research-zotero';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';
import {ActionButton, formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {ActionStatus, FeedbackMotion} from '../shared/action-status';
import type {ZoteroImportJob} from './use-zotero-import-job';
import type {ZoteroSync, ZoteroSyncCapturedPage} from '../../shared/schemas/research-zotero-sync';
import {ZoteroOriginalSource} from './ZoteroSourceStatePanel';
import type {ZoteroAttachmentJobs} from './use-zotero-attachment-jobs';

const buttonClass = `${formSecondaryButtonClass} border-[0.5px]`;
const inputClass = `${formInputClass} border-[0.5px] text-[length:var(--font-meta-size)]`;
const connectionLabels = {disabled: '未启用通信。请在 Zotero 高级设置中允许其他应用通信。',
  unreachable: 'Zotero 不可达。打开应用后重新连接。',
  unsupported: '版本不支持。需要 Zotero 10 或更新版本。',
  invalid_response: '本地服务响应无效。请检查 Zotero 客户端。'};

export type ZoteroDraftGuard = {changed: (dirty: boolean) => void; request: (proceed: () => void) => void};

export function ZoteroImportPanel({client, job, attachments, draftGuard}: {
  client: RocClient; job: ZoteroImportJob; attachments: ZoteroAttachmentJobs; draftGuard: ZoteroDraftGuard
}): React.JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const [sourceBusy, setSourceBusy] = useState(false);
  const sourcePending = useRef(false);
  const onBusyChange = useCallback((value: boolean): void => {
    sourcePending.current = value; setSourceBusy(value);
  }, []);
  const changeSource = (proceed: () => void): void => {
    if (sourcePending.current || job.isPending()) return;
    draftGuard.request(proceed);
  };
  const probe = useAsyncResource(attempt === 0 ? null : `zotero:probe:${attempt}`,
    () => client.api.research.probeZotero({}), {label: '连接 Zotero'});
  const connection = probe.status === 'ready' ? probe.data : null;
  return <div className="flex flex-col gap-3 text-[length:var(--font-meta-size)]" data-testid="literature-import-panel-zotero">
    <div className="flex items-center justify-between gap-2">
      <span className="text-ink-muted">{connection?.status === 'connected' ? 'Zotero 已连接' : 'Zotero 本地文库'}</span>
      <ActionButton variant="unstyled" className={buttonClass} disabled={sourceBusy || job.pending || job.cancelling}
        loading={probe.status === 'loading'} loadingLabel="连接中…"
        data-testid="literature-zotero-connect" onClick={() => changeSource(() => setAttempt(current => current + 1))}>
        连接 Zotero
      </ActionButton>
    </div>
    {probe.error === null ? null : <Failure message={probe.error} />}
    {connection === null || connection.status === 'connected' ? null : <Failure message={connectionLabels[connection.status]} />}
    {connection?.status === 'connected' ? <ConnectedLibraries key={`${attempt}:${connection.serverId}`}
      client={client} serverId={connection.serverId} job={job} attachments={attachments} draftGuard={draftGuard}
      sourceBusy={sourceBusy} onBusyChange={onBusyChange} changeSource={changeSource} /> : null}
    <ImportReceipt job={job} />
  </div>;
}

function ConnectedLibraries({client, serverId, job, attachments, draftGuard, sourceBusy, onBusyChange, changeSource}: {
  client: RocClient; serverId: string; job: ZoteroImportJob; attachments: ZoteroAttachmentJobs; draftGuard: ZoteroDraftGuard;
  sourceBusy: boolean; onBusyChange: (busy: boolean) => void; changeSource: (proceed: () => void) => void
}): React.JSX.Element {
  const [offset, setOffset] = useState(0);
  const [library, setLibrary] = useState<ZoteroScope['library']>({kind: 'user', id: 0});
  const [libraryName, setLibraryName] = useState('我的文库');
  const groups = useAsyncResource(`zotero:groups:${serverId}:${offset}`,
    () => client.api.research.getZoteroGroups({serverId, offset, limit: 20}), {label: '读取 Zotero 群组'});
  const page = groups.status === 'ready' ? groups.data : null;
  return <>
    <fieldset className="flex flex-col gap-2" disabled={sourceBusy || job.pending || job.cancelling}>
      <legend className="mb-1 text-ink-muted">文库</legend>
      <div className="flex max-h-28 flex-wrap gap-x-4 gap-y-2 overflow-y-auto p-1">
        <label className="flex items-center gap-2"><input type="radio" name="zotero-library"
          checked={library.kind === 'user'} onChange={() => changeSource(() => {setLibrary({kind: 'user', id: 0}); setLibraryName('我的文库');})}
          data-testid="literature-zotero-library-personal" />我的文库</label>
        {page?.records.map(group => <label key={group.id} className="flex min-w-0 items-center gap-2">
          <input type="radio" name="zotero-library" checked={library.kind === 'group' && library.id === group.id}
            onChange={() => changeSource(() => {setLibrary({kind: 'group', id: group.id}); setLibraryName(group.data.name);})}
            data-testid={`literature-zotero-library-group-${group.id}`} />
          <span className="break-all">{group.data.name}</span>
        </label>)}
      </div>
      {page === null ? null : <div className="flex flex-wrap items-center gap-2 text-ink-muted">
        <span className="tabular-nums">群组 {(page.offset + (page.records.length > 0 ? 1 : 0)).toLocaleString('zh-CN')}–{(page.offset + page.records.length).toLocaleString('zh-CN')} / {page.total.toLocaleString('zh-CN')} 个</span>
        <button type="button" className={buttonClass} disabled={offset === 0} onClick={() => setOffset(offset - 20)}>上一页群组</button>
        <button type="button" className={buttonClass} disabled={page.nextOffset === null}
          onClick={() => setOffset(page.nextOffset!)}>下一页群组</button>
      </div>}
    </fieldset>
    {groups.error === null ? null : <Failure message={groups.error} />}
    <LibraryPreview key={`${library.kind}:${library.id}`} client={client} scope={{serverId, library}}
      libraryName={libraryName} job={job} attachments={attachments} draftGuard={draftGuard} onBusyChange={onBusyChange} />
  </>;
}

function LibraryPreview({client, scope, libraryName, job, attachments, draftGuard, onBusyChange}: {
  client: RocClient; scope: ZoteroScope; libraryName: string; job: ZoteroImportJob; attachments: ZoteroAttachmentJobs;
  draftGuard: ZoteroDraftGuard; onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const [query, setQuery] = useState<Pick<ZoteroPageRequest, 'offset' | 'expectedLibraryVersion'>>({offset: 0, expectedLibraryVersion: null});
  const [collection, setCollection] = useState<{key: string; name: string} | null>(null);
  const [limit, setLimit] = useState(20);
  const [snapshot, setSnapshot] = useState<{page: ZoteroPreviewPage; records: ZoteroItem[]; importedKeys: string[]} | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [syncOverride, setSyncOverride] = useState<{value: ZoteroSync | null} | null>(null);
  const [skipReason, setSkipReason] = useState('');
  const [localBusy, setLocalBusy] = useState(false);
  const operation = useRef<'page' | 'job' | 'other' | null>(null), pausing = useRef(false), mounted = useRef(true);
  const restoredReceipt = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false; onBusyChange(false); draftGuard.changed(false);};
  }, [draftGuard, onBusyChange]);
  const changeSkipReason = (value: string): void => {setSkipReason(value); draftGuard.changed(value.length > 0);};
  const lookup = useAsyncResource(`zotero:sync:${JSON.stringify([job.projectId, scope, collection?.key ?? null])}`,
    () => client.api.research.findZoteroSync({...scope, projectId: job.projectId, collectionKey: collection?.key ?? null}),
    {label: '读取同步检查点'});
  const sync = syncOverride === null ? lookup.status === 'ready' ? lookup.data : null : syncOverride.value;
  const currentSync = useRef(sync);
  currentSync.current = sync;
  const ongoing = sync?.status === 'active' || sync?.status === 'paused';
  const begin = useAsyncAction(client.api.research.startZoteroSync, {label: '建立逐页核对'});
  const syncPage = useAsyncAction(client.api.research.captureZoteroSyncPage, {label: '读取核对页'});
  const readPending = useAsyncAction(client.api.research.readZoteroSyncPage, {label: '恢复待核对页'});
  const readState = useAsyncAction(client.api.research.readZoteroSync, {label: '刷新核对状态'});
  const control = useAsyncAction(client.api.research.controlZoteroSync, {label: '控制逐页核对'});
  const acknowledge = useAsyncAction(client.api.research.acknowledgeZoteroSync, {label: '确认本页核对'});
  const collections = useAsyncResource(`zotero:collections:${JSON.stringify([scope, query])}`,
    () => client.api.research.getZoteroCollections({...scope, ...query, limit: 20}), {label: '读取 Zotero 集合'});
  const collectionPage = collections.status === 'ready' ? collections.data : null;
  const capture = useAsyncAction(client.api.research.previewZotero, {label: '预览 Zotero 题录'});
  const readMore = useAsyncAction(client.api.research.getZoteroPreview, {label: '读取已保存的 Zotero 预览'});
  const review = useAsyncResource(snapshot === null || selected.size === 0 ? null :
    `zotero:review:${JSON.stringify([job.projectId, snapshot.page.previewId, [...selected]])}`,
  () => client.api.research.reviewZotero({projectId: job.projectId, previewId: snapshot!.page.previewId, itemKeys: [...selected]}),
  {label: '审查 Zotero 与本地字段'});
  const reviewed = review.status === 'ready' ? review.data : null;
  const blocked = reviewed?.items.some(item => item.local?.archived || !['new', 'unchanged', 'new_version'].includes(item.objectState)) === true;
  const busy = localBusy || job.pending || job.cancelling || capture.pending || readMore.pending || begin.pending ||
    syncPage.pending || readPending.pending || readState.pending || control.pending || acknowledge.pending;
  const isLocked = (): boolean => !mounted.current || operation.current !== null || pausing.current || job.isPending();
  const publishBusy = (): void => onBusyChange(operation.current !== null || pausing.current);
  async function runOperation(work: () => Promise<void>, kind: 'page' | 'job' | 'other' = 'other'): Promise<void> {
    if (isLocked()) return;
    operation.current = kind; setLocalBusy(true); publishBusy();
    try {await work();}
    finally {operation.current = null; if (mounted.current) {setLocalBusy(false); publishBusy();}}
  }
  const acceptSync = (next: ZoteroSync): void => {
    const previous = currentSync.current;
    if (previous?.syncId === next.syncId && previous.revision > next.revision) return;
    currentSync.current = next; setSyncOverride({value: next});
  };
  const reset = (): void => {
    setSnapshot(null); setSelected(new Set()); changeSkipReason('');
    capture.reset(); readMore.reset(); syncPage.reset(); readPending.reset(); acknowledge.reset();
    begin.reset(); control.reset(); readState.reset();
  };
  const acceptPage = (data: ZoteroSyncCapturedPage): void => {
    const previous = currentSync.current;
    if (previous?.syncId === data.sync.syncId && previous.revision > data.sync.revision &&
      previous.pendingPreviewId !== data.preview.previewId) return;
    acceptSync(data.sync);
    setSnapshot({page: data.preview, records: data.preview.sourcePage.records, importedKeys: data.importedKeys});
    setSelected(new Set());
  };
  const syncId = sync?.syncId;
  const pendingPreviewId = sync?.pendingPreviewId;
  useEffect(() => {
    if (syncId === undefined || pendingPreviewId === null || pendingPreviewId === undefined ||
      job.result === null || ['queued', 'running'].includes(job.result.status) ||
      !job.selection.some(item => item.previewId === pendingPreviewId)) return;
    const receipt = JSON.stringify([syncId, pendingPreviewId, job.result.operationId, job.result.status]);
    if (isLocked() || restoredReceipt.current === receipt) return;
    restoredReceipt.current = receipt;
    void runOperation(async () => {
      const result = await readPending.run({projectId: job.projectId, syncId});
      if (mounted.current && result.ok) acceptPage(result.data);
    });
  }, [syncId, pendingPreviewId, job.result, job.projectId, localBusy, job.pending, job.cancelling, control.pending]);

  async function start(mode: ZoteroSync['mode']): Promise<void> {
    await runOperation(async () => {
      reset();
      const result = await begin.run({...scope, projectId: job.projectId, collectionKey: collection?.key ?? null, mode, limit});
      if (mounted.current && result.ok) acceptSync(result.data);
    });
  }
  async function controlSync(action: 'pause' | 'resume' | 'abandon'): Promise<void> {
    const current = currentSync.current;
    if (!mounted.current || current === null) return;
    const work = async (): Promise<void> => {
      const result = await control.run({projectId: job.projectId, syncId: current.syncId, expectedRevision: current.revision, action});
      if (!mounted.current) return;
      if (result.ok) {
        acceptSync(result.data);
        if (action === 'abandon') reset();
      } else await readSync(current);
    };
    if (action !== 'pause') {await runOperation(work); return;}
    // Pausing remains available during a source read or a dialog-owned bibliography job.
    if (pausing.current || operation.current === 'other') return;
    pausing.current = true; publishBusy();
    try {await work();} finally {pausing.current = false; if (mounted.current) publishBusy();}
  }
  async function readSync(current: ZoteroSync): Promise<void> {
    if (!mounted.current) return;
    const result = await readState.run({projectId: job.projectId, syncId: current.syncId});
    if (mounted.current && result.ok) acceptSync(result.data);
  }
  async function refreshSync(): Promise<void> {
    const current = currentSync.current;
    if (current !== null) await runOperation(() => readSync(current));
  }
  async function openPending(): Promise<void> {
    const current = currentSync.current;
    if (current === null) return;
    await runOperation(async () => {
      reset();
      const result = await readPending.run({projectId: job.projectId, syncId: current.syncId});
      if (mounted.current && result.ok) acceptPage(result.data);
    });
  }
  async function confirmPage(): Promise<void> {
    const current = snapshot, checkpoint = currentSync.current;
    if (current === null || checkpoint === null) return;
    await runOperation(async () => {
      const result = await acknowledge.run({projectId: job.projectId, syncId: checkpoint.syncId, expectedRevision: checkpoint.revision,
        previewId: current.page.previewId, importedKeys: current.importedKeys,
        skipped: current.records.filter(item => !current.importedKeys.includes(item.key))
          .map(item => ({itemKey: item.key, reason: skipReason.trim()}))});
      if (!mounted.current) return;
      if (result.ok) {acceptSync(result.data); reset();}
      else await readSync(checkpoint);
    });
  }

  async function preview(offset: number): Promise<void> {
    await runOperation(async () => {
      const checkpoint = currentSync.current;
      if (checkpoint?.status === 'active') {
        reset();
        const result = await syncPage.run({projectId: job.projectId, syncId: checkpoint.syncId, expectedRevision: checkpoint.revision,
          replacePreviewId: checkpoint.pendingPreviewId});
        if (!mounted.current) return;
        if (result.ok) acceptPage(result.data);
        else await readSync(checkpoint);
        return;
      }
      if (collectionPage === null || checkpoint?.status === 'paused') return;
      const expectedLibraryVersion = snapshot?.page.sourcePage.libraryVersion ?? collectionPage.libraryVersion;
      reset();
      const result = await capture.run({...scope, projectId: job.projectId, expectedLibraryVersion, collectionKey: collection?.key ?? null,
        since: null, offset, limit});
      if (mounted.current && result.ok) setSnapshot({page: result.data, records: result.data.sourcePage.records, importedKeys: []});
    }, 'page');
  }
  async function more(): Promise<void> {
    const current = snapshot;
    if (current === null || current.page.nextPreviewOffset === null) return;
    await runOperation(async () => {
      const result = await readMore.run({projectId: job.projectId, previewId: current.page.previewId, offset: current.page.nextPreviewOffset!, limit: 20});
      if (mounted.current && result.ok) setSnapshot({...current, page: result.data, records: [...current.records, ...result.data.sourcePage.records]});
    });
  }
  async function importSelection(): Promise<void> {
    const current = snapshot;
    if (current === null || selected.size === 0 || reviewed === null || blocked) return;
    await runOperation(async () => {
      const imported = await job.submit(current.records.filter(item => selected.has(item.key))
        .map(item => ({previewId: current.page.previewId, itemKey: item.key, title: String(item.data.title)})));
      if (mounted.current && imported) setSelected(new Set());
    }, 'job');
  }
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-ink-muted">集合
        <ChoiceField className={inputClass} value={collection?.key ?? ''} disabled={busy || collectionPage === null}
          data-testid="literature-zotero-collection" onChange={choiceValue => {
            if (isLocked()) return;
            const next = choiceValue === '' ? null : {key: choiceValue, name: collectionPage?.records.find(item => item.key === choiceValue)?.data.name ?? collection?.name ?? choiceValue};
            draftGuard.request(() => {
              if (isLocked()) return;
              setCollection(next); currentSync.current = null; setSyncOverride(null); reset();
            });
          }}>
          <option value="">整个文库</option>
          {collection !== null && !collectionPage?.records.some(item => item.key === collection.key) ?
            <option value={collection.key}>{collection.name}</option> : null}
          {collectionPage?.records.map(item => <option key={item.key} value={item.key}>
            {item.data.name}{item.data.parentCollection === false ? '' : `（父集合 ${item.data.parentCollection}）`}
          </option>)}
        </ChoiceField>
      </label>
      <label className="flex w-32 flex-col gap-1 text-ink-muted">每次读取
        <ChoiceField className={inputClass} value={ongoing ? sync.limit : limit} disabled={busy || ongoing} data-testid="literature-zotero-limit"
          onChange={choiceValue => {
            const next = Number(choiceValue);
            if (!isLocked()) draftGuard.request(() => {if (!isLocked()) {setLimit(next); reset();}});
          }}>
          {[20, 30, 50].map(value => <option key={value} value={value}>{value} 个对象</option>)}
        </ChoiceField>
      </label>
    </div>
    {collectionPage === null ? null : <div className="flex flex-wrap items-center gap-2 text-ink-muted">
      <span className="tabular-nums">集合 {(collectionPage.offset + (collectionPage.records.length > 0 ? 1 : 0)).toLocaleString('zh-CN')}–{(collectionPage.offset + collectionPage.records.length).toLocaleString('zh-CN')} / {collectionPage.total.toLocaleString('zh-CN')} 个</span>
      <button type="button" className={buttonClass} disabled={busy || query.offset === 0}
        onClick={() => {if (!isLocked()) setQuery({offset: query.offset - 20, expectedLibraryVersion: collectionPage.libraryVersion});}}>上一页集合</button>
      <button type="button" className={buttonClass} disabled={busy || collectionPage.nextOffset === null}
        onClick={() => {if (!isLocked()) setQuery({offset: collectionPage.nextOffset!, expectedLibraryVersion: collectionPage.libraryVersion});}}>下一页集合</button>
    </div>}
    {collections.error === null ? null : <Failure message={collections.error} />}
    <section className="flex flex-col gap-2 border-t-[0.5px] border-line-default pt-2" aria-label="逐页核对" data-testid="literature-zotero-sync">
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton variant="unstyled" className={buttonClass} disabled={busy || ongoing || lookup.status !== 'ready'}
          data-testid="literature-zotero-sync-start" onClick={() => draftGuard.request(() => void start('incremental'))}>增量逐页核对</ActionButton>
        <ActionButton variant="unstyled" className={buttonClass} disabled={busy || ongoing || lookup.status !== 'ready'}
          data-testid="literature-zotero-sync-full" onClick={() => draftGuard.request(() => void start('full'))}>完整重新核对</ActionButton>
        {sync?.status !== 'reset_required' ? null : <ActionButton variant="unstyled" className={buttonClass} disabled={busy}
          data-testid="literature-zotero-sync-rebaseline" onClick={() => draftGuard.request(() => void start('rebaseline'))}>按当前来源重新建立检查点</ActionButton>}
        {sync?.status === 'active' ? <ActionButton variant="unstyled" className={buttonClass} disabled={job.cancelling || control.pending || (localBusy && operation.current === 'other')}
          data-testid="literature-zotero-sync-pause" onClick={() => void controlSync('pause')}>暂停核对</ActionButton> : null}
        {sync?.status === 'paused' ? <ActionButton variant="unstyled" className={buttonClass} disabled={busy}
          data-testid="literature-zotero-sync-resume" onClick={() => void controlSync('resume')}>继续核对</ActionButton> : null}
        {ongoing ? <ActionButton variant="unstyled" className={buttonClass} disabled={busy}
          data-testid="literature-zotero-sync-abandon" onClick={() => draftGuard.request(() => void controlSync('abandon'))}>结束本次核对</ActionButton> : null}
        {sync === null ? null : <ActionButton variant="unstyled" className={buttonClass} disabled={busy}
          loading={readState.pending} loadingLabel="正在刷新核对状态…"
          data-testid="literature-zotero-sync-refresh" onClick={() => void refreshSync()}>刷新核对状态</ActionButton>}
        {sync?.pendingPreviewId === null || sync === null ? null : <ActionButton variant="unstyled" className={buttonClass} disabled={busy}
          loading={readPending.pending} loadingLabel="正在恢复待核对页…"
          data-testid="literature-zotero-sync-open" onClick={() => draftGuard.request(() => void openPending())}>打开待核对页</ActionButton>}
      </div>
      {begin.pending || control.pending ? <ActionStatus state="pending" className="text-ink-muted" testId="literature-zotero-sync-pending">
        {begin.pending ? '正在建立逐页核对…' : '正在提交核对操作…'}
      </ActionStatus> : null}
      {sync === null ? <p className="text-ink-muted">逐页收录或明确跳过后才推进检查点；中断后可继续。</p> : <ActionStatus
        state={sync.status === 'completed' ? 'success' : 'idle'} className="tabular-nums text-ink-muted" role="status">
        {sync.status === 'active' ? '核对中' : sync.status === 'paused' ? '已暂停' : sync.status === 'completed' ? '本次核对完成' : '需要重新建立核对'}
        {'，'}已确认 {sync.nextOffset.toLocaleString('zh-CN')} 个对象，
        {sync.checkpointVersion === null ? '完整检查点尚未建立' : '完整检查点已建立'}
        {sync.errorCode === null ? null : `，${sync.errorCode}`}
      </ActionStatus>}
      {sync === null ? null : <TechnicalDetails label="核对诊断" testId="literature-zotero-sync-diagnostics">
        <p className="tabular-nums py-1">核对修订 {sync.revision}，完整版本 {sync.checkpointVersion ?? '尚未建立'}
          {sync.targetVersion === null ? null : `，本次版本 ${sync.targetVersion}`}</p>
      </TechnicalDetails>}
      {sync?.mode === 'rebaseline' ? <p className="text-ink-muted">本次按当前来源版本重新建立检查点；旧核对历史与本地资料保留。</p> : null}
      {[lookup.error, begin.error, syncPage.error, readPending.error, readState.error, control.error, acknowledge.error]
        .filter((message): message is string => message !== null).map((message, index) => <Failure key={index} message={message} />)}
    </section>
    <div className="flex items-center gap-2">
      <ActionButton variant="unstyled" className={buttonClass} disabled={busy || collectionPage === null || sync?.status === 'paused'}
        loading={capture.pending || syncPage.pending} loadingLabel="读取中…"
        data-testid="literature-zotero-preview" onClick={() => draftGuard.request(() => void preview(0))}>
        {ongoing ? sync.pendingPreviewId === null ? '读取下一页并预览' : '重新读取本页' : '读取并预览'}
      </ActionButton>
      <span className="min-w-0 break-all text-ink-muted">{libraryName}{collection === null ? '' : ` / ${collection.name}`}</span>
    </div>
    {capture.error === null ? null : <Failure message={capture.error} />}
    {readMore.error === null ? null : <Failure message={readMore.error} />}
    {snapshot === null ? null : <>
      <p role="status" className="tabular-nums text-ink-muted" data-testid="literature-zotero-page-summary">
        来源 {(snapshot.page.sourcePage.offset + (snapshot.page.capturedTotal > 0 ? 1 : 0)).toLocaleString('zh-CN')}–{(snapshot.page.sourcePage.offset + snapshot.page.capturedTotal).toLocaleString('zh-CN')} / {snapshot.page.sourcePage.total.toLocaleString('zh-CN')} 个对象。
        已显示 {snapshot.records.length.toLocaleString('zh-CN')} / {snapshot.page.capturedTotal.toLocaleString('zh-CN')} 个。
      </p>
      <ul className="max-h-64 overflow-y-auto px-1" tabIndex={0} aria-label="Zotero 预览对象">
        {snapshot.records.map(item => <ObjectRow key={`${snapshot.page.previewId}:${item.key}`} item={item} checked={selected.has(item.key)}
          client={client} attachments={attachments} previewId={snapshot.page.previewId} collectionKey={collection?.key ?? null}
          imported={snapshot.importedKeys.includes(item.key)}
          disabled={busy || snapshot.importedKeys.includes(item.key) || (!selected.has(item.key) && selected.size >= 30)}
          onSelect={checked => {if (isLocked()) return; setSelected(current => {
            const next = new Set(current);
            if (checked) next.add(item.key); else next.delete(item.key);
            return next;
          });}} />)}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {snapshot.page.nextPreviewOffset === null ? null : <ActionButton variant="unstyled" className={buttonClass} disabled={busy}
          loading={readMore.pending} loadingLabel="正在显示更多预览对象…"
          data-testid="literature-zotero-more-preview" onClick={() => void more()}>显示本次预览更多对象</ActionButton>}
        <ActionButton variant="primary" className="tabular-nums" disabled={busy || selected.size === 0 || reviewed === null || blocked}
          loading={localBusy && operation.current === 'job'} loadingLabel="正在提交收录…"
          data-testid="literature-zotero-import" onClick={() => void importSelection()}>
          收录选中 {selected.size.toLocaleString('zh-CN')} 篇
        </ActionButton>
        <button type="button" className={buttonClass} disabled={busy || selected.size === 0}
          onClick={() => {if (!isLocked()) setSelected(new Set());}}>取消选择</button>
        <ActionButton variant="unstyled" className={buttonClass}
          disabled={busy || ongoing || snapshot.page.sourcePage.nextOffset === null || selected.size > 0}
          data-testid="literature-zotero-next-source" onClick={() => void preview(snapshot.page.sourcePage.nextOffset!)}>下一页来源</ActionButton>
      </div>
      {selected.size > 0 && reviewed === null && review.error === null ? <ActionStatus state="pending" className="text-ink-muted">正在核对选中题录与本地字段…</ActionStatus> : null}
      {review.error === null ? null : <Failure message={review.error} />}
      {reviewed === null ? null : <SourceReview review={reviewed} client={client} projectId={job.projectId} collectionKey={collection?.key ?? null} attachments={attachments} />}
      {sync?.status !== 'active' || sync.pendingPreviewId !== snapshot.page.previewId ? null : <div className="flex flex-col gap-2">
        <p className="tabular-nums text-ink-muted">本页已收录 {snapshot.importedKeys.length.toLocaleString('zh-CN')} 个，确认时跳过 {(snapshot.page.capturedTotal - snapshot.importedKeys.length).toLocaleString('zh-CN')} 个。</p>
        {snapshot.page.capturedTotal === snapshot.importedKeys.length ? null : <label className="flex flex-col gap-1 text-ink-muted">
          未收录对象的跳过理由
          <input className={inputClass} value={skipReason} maxLength={500} disabled={busy}
            data-testid="literature-zotero-sync-skip-reason" onChange={event => {if (!isLocked()) changeSkipReason(event.target.value);}} />
        </label>}
        <ActionButton variant="primary" loading={acknowledge.pending} loadingLabel="正在确认本页核对…"
          data-testid="literature-zotero-sync-confirm" disabled={busy || selected.size > 0 ||
            snapshot.records.length !== snapshot.page.capturedTotal ||
            (snapshot.page.capturedTotal !== snapshot.importedKeys.length && skipReason.trim() === '')}
          onClick={() => void confirmPage()}>确认本页核对</ActionButton>
        {snapshot.records.length !== snapshot.page.capturedTotal ? <p className="text-ink-muted">先显示本次预览全部对象，再确认本页。</p> : null}
      </div>}
      <p className="text-ink-muted">每次最多收录 30 篇。翻页前先收录或取消本页选择；附件需另行授权。</p>
    </>}
  </div>;
}

function ObjectRow({item, checked, disabled, imported, onSelect, client, attachments, previewId, collectionKey}: {
  item: ZoteroItem; checked: boolean; disabled: boolean; imported: boolean; onSelect: (checked: boolean) => void;
  client: RocClient; attachments: ZoteroAttachmentJobs; previewId: string; collectionKey: string | null
}): React.JSX.Element {
  const title = typeof item.data.title === 'string' ? item.data.title.trim() : '';
  const paper = !['attachment', 'note', 'annotation'].includes(item.data.itemType);
  const selectable = paper && title !== '' && typeof item.csljson === 'string' && item.csljson.trim() !== '';
  const reason = !paper ? item.data.itemType === 'attachment' ? '附件引用，尚未授权' : '笔记或批注，不作为论文收录' :
    !selectable ? '题录或 CSL 缺失，不能收录' : null;
  return <li className="border-b-[0.5px] border-line-default py-2" data-testid="literature-zotero-object" data-item-key={item.key}>
    <label className="flex items-start gap-2">
      <input type="checkbox" checked={checked} disabled={disabled || !selectable}
        onChange={event => onSelect(event.target.checked)} className="mt-1 shrink-0"
        aria-label={`选择 ${title || item.key}`} />
      <span className="min-w-0 break-words text-[length:var(--font-body-size)] text-ink-primary">{title || '题名未提供'}</span>
    </label>
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 pl-5 text-ink-muted">
      <span>{item.data.itemType}</span>
      {reason === null ? null : <span>{reason}</span>}
      {imported ? <span>本页已收录</span> : null}
    </div>
    <TechnicalDetails label="题录、标签、集合与附件引用" testId="literature-zotero-object-details">
      <p className="mt-1 text-ink-muted">对象 {item.key}，版本 {item.version}</p>
      <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[length:var(--font-meta-size)] text-ink-muted">{JSON.stringify(item, null, 2)}</pre>
    </TechnicalDetails>
    {imported ? <ImportedSource client={client} attachments={attachments} previewId={previewId} itemKey={item.key} collectionKey={collectionKey} /> : null}
  </li>;
}

function ImportedSource({client, attachments, previewId, itemKey, collectionKey}: {
  client: RocClient; attachments: ZoteroAttachmentJobs; previewId: string; itemKey: string; collectionKey: string | null
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const input = {projectId: attachments.projectId, previewId, itemKeys: [itemKey]};
  const review = useAsyncResource(open ? `zotero:imported-review:${JSON.stringify(input)}` : null,
    () => client.api.research.reviewZotero(input), {label: '查看已收录来源'});
  return <DisclosurePanel className="mt-2 pl-5" testId="literature-zotero-imported-source"
    open={open} onOpenChange={setOpen} summary="查看已收录来源与附件">
    {review.status === 'loading' ? <ActionStatus state="pending">正在读取已收录来源…</ActionStatus> : null}
    {review.error === null ? null : <Failure message={review.error} />}
    {review.status !== 'ready' || review.data === null ? null : <SourceReview review={review.data} client={client}
      projectId={attachments.projectId} collectionKey={collectionKey} attachments={attachments} />}
  </DisclosurePanel>;
}

function SourceReview({review, client, projectId, collectionKey, attachments}: {
  review: ZoteroReview; client: RocClient; projectId: string | null; collectionKey: string | null; attachments: ZoteroAttachmentJobs
}): React.JSX.Element {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const states: Record<ZoteroReview['items'][number]['objectState'], string> = {
    new: '新来源对象', unchanged: '来源版本未变化', new_version: '新来源版本',
    version_regressed: '来源版本回退，不能收录', version_conflict: '同版本内容不同，不能收录',
    identity_changed: '来源对象的文献身份改变，不能收录'
  };
  const fields = {title: '题名', authors: '作者', doi: 'DOI', abstract: '摘要', url: 'URL'};
  const value = (input: unknown): string => typeof input === 'string' ? input : JSON.stringify(input);
  return <section className="flex flex-col gap-2 border-t-[0.5px] border-line-default pt-2" aria-label="来源与本地字段" data-testid="literature-zotero-source-review">
    <p className="text-ink-muted">题名、已有作者与本地注释保留；缺失字段可补齐，原始来源另存。</p>
    <div className="max-h-60 overflow-y-auto px-1" tabIndex={0} aria-label="选中来源差异">
      {review.items.map(item => <section key={item.source.item.key} className="border-b-[0.5px] border-line-default py-2"
        data-testid="literature-zotero-reviewed-object" data-item-key={item.source.item.key}>
        <button type="button" data-testid="literature-zotero-review-toggle" className="break-words text-start text-ink-primary" aria-expanded={activeKey === item.source.item.key}
          onClick={() => setActiveKey(key => key === item.source.item.key ? null : item.source.item.key)}>
          {item.source.metadata.title}{' '}
          <span className="ml-2 text-ink-muted">{states[item.objectState]}</span>{' '}
          {item.local?.archived ? <><span className="ml-2 text-ink-muted">已归档，不能收录</span>{' '}</> : null}
          <span className="ml-2 text-ink-muted">{item.differences.length} 个字段不同</span>
        </button>
        {activeKey !== item.source.item.key ? null : <>
        <p className="mt-1 flex flex-wrap gap-x-3 text-ink-muted">
          {item.mappedVersion === null ? null : <span>已记录对象版本 {item.mappedVersion}</span>}
          {item.local === null ? null : <span>本地版本 {item.local.revision}</span>}
        </p>
        <CitationKeyMapping mapping={item.citationKeyMapping} preview />
        {item.local?.archived ? <p className="mt-1 text-ink-muted">本地文献已归档，恢复后才能收录。</p> : null}
        {item.differences.length === 0 ? null : <table className="mt-2 w-full table-fixed text-left">
          <caption className="sr-only">Zotero 来源原值与 Roc 本地现值</caption>
          <thead className="text-ink-muted"><tr><th className="w-14 font-normal">字段</th><th className="font-normal">Zotero</th><th className="font-normal">Roc</th></tr></thead>
          <tbody>{item.differences.map(difference => <tr key={difference.field} className="border-t-[0.5px] border-line-default align-top">
            <th className="py-1 font-normal text-ink-muted">{fields[difference.field]}</th>
            <td className="whitespace-pre-wrap break-all px-1 py-1 text-ink-muted">{value(difference.source)}</td>
            <td className="whitespace-pre-wrap break-all px-1 py-1 text-ink-muted">{value(difference.local)}</td>
          </tr>)}</tbody>
        </table>}
        {item.local === null ? null : <TechnicalDetails label="本地书目字段" testId="literature-zotero-local-fields">
          <pre className="whitespace-pre-wrap break-all font-mono text-[length:var(--font-meta-size)]">{JSON.stringify(item.local.bibliography.fields, null, 2)}</pre>
        </TechnicalDetails>}
        <ZoteroOriginalSource client={client} projectId={projectId} collectionKey={collectionKey} original={item.previousScopedSource} attachments={attachments} />
        </>}
      </section>)}
    </div>
  </section>;
}

function CitationKeyMapping({mapping, preview = false}: {
  mapping: ZoteroReview['items'][number]['citationKeyMapping']; preview?: boolean
}): React.JSX.Element {
  const issues = {invalid_source_key: '来源键格式无效', source_disagreement: '多个来源键不一致',
    key_collision: '来源键已被其他文献占用', local_key_retained: '保留已使用的本地键'};
  return <p className="mt-1 break-all text-ink-muted" data-testid="literature-zotero-citation-key-mapping">
    来源引文键：{mapping.candidates.map(candidate => `${candidate.origin}: ${candidate.value}`).join('；') || '未提供'}；
    {preview ? '预计本地键' : '本地键'}：{mapping.localKey ?? '收录时生成'}。
    {mapping.issues.map(issue => issues[issue]).join('；')}
    {preview ? '收录时会重新检查重名，以回执为准。' : null}
  </p>;
}

function ImportReceipt({job}: {job: ZoteroImportJob}): React.JSX.Element | null {
  const labels = {created: '已收录', linked: '已关联项目', already_present: '已存在',
    skipped_archived: '已归档，未恢复', failed: '失败', cancelled: '已取消', not_processed: '未处理'};
  return <>
    {job.pending ? <div className="flex flex-wrap items-center gap-2" role="status" data-testid="literature-zotero-import-running">
      <ActionStatus state="pending" announce={false}>收录中 {job.selection.length} 篇</ActionStatus>
      <ActionButton variant="unstyled" className={buttonClass} disabled={job.cancelRequested}
        loading={job.cancelling} loadingLabel={job.cancelRequested ? '已请求取消' : '请求取消中…'}
        data-testid="literature-zotero-cancel-import" onClick={() => void job.requestCancel()}>
        {job.cancelRequested ? '已请求取消' : '取消收录'}
      </ActionButton>
      <span className="text-ink-muted">关闭弹窗后作业继续；重新打开 Zotero 可查看结果。</span>
    </div> : null}
    {job.error === null ? null : <Failure message={job.error} />}
    {job.cancelError === null ? null : <Failure message={job.cancelError} />}
    <FeedbackMotion>{job.result === null ? null : <div className="flex flex-col gap-2 border-t-[0.5px] border-line-default pt-2"
      data-testid="literature-zotero-import-result" role="status">
      <ActionStatus state={job.result.status === 'completed' ? 'success' : job.result.counts.failed > 0 ? 'error' : 'idle'}
        announce={false} className="text-ink-muted">已收录 {job.result.counts.created}，已关联 {job.result.counts.linked}，
        已存在 {job.result.counts.alreadyPresent}，失败 {job.result.counts.failed}，取消 {job.result.counts.cancelled}，
        归档跳过 {job.result.counts.skippedArchived}。</ActionStatus>
      <ul className="max-h-36 overflow-y-auto px-1" aria-label="Zotero 收录结果" tabIndex={0}>
        {job.result.items.map(item => <li key={item.entryKey} className="border-b-[0.5px] border-line-default py-1">
          <span className="break-words text-ink-primary">{job.selection[item.inputPositions[0]].title}</span>
          <span className="ml-2 text-ink-muted">{labels[item.disposition]}</span>
          {item.citationKeyMapping === undefined ? null : <CitationKeyMapping mapping={item.citationKeyMapping} />}
          {item.errorCode === null ? null : <span className="ml-2 break-all font-mono text-ink-muted">{item.errorCode}</span>}
        </li>)}
      </ul>
      {job.result.items.some(item => item.retryable) ? <ActionButton variant="unstyled" className={buttonClass} disabled={job.pending || job.cancelling}
        data-testid="literature-zotero-retry" onClick={() => void job.submit(job.result!.items
          .filter(item => item.retryable).map(item => job.selection[item.inputPositions[0]]))}>重试可重试条目</ActionButton> : null}
    </div>}</FeedbackMotion>
  </>;
}

function Failure({message}: {message: string}): React.JSX.Element {
  return <ActionStatus state="error" className="text-[length:var(--font-meta-size)] text-[var(--st-warn)]"
    icon={<DesktopIcon glyph={AlertTriangle} className="ui-icon-first-line" />}>
    {message}
  </ActionStatus>;
}
