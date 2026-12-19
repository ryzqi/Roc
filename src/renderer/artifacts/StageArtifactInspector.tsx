import {DetailsMotion} from '../shared/DetailsMotion';
import {ArtifactRefresh} from './artifact-refresh';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {contentHandoffDirection, useContentHandoff} from '../shared/use-content-handoff';
import {ToolPopover} from '../shared/ToolPopover';
import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';
import {useCopyFeedback} from '../shared/hooks/use-copy-feedback';
import { LazyBoundary, retryableLazy, useLazyPreload, type LazyPreloadable } from '../shell/LazyBoundary';
import type {ResearchArtifactInspectRequest} from '../../shared/schemas/research-artifact-inspector';
import type {ResearchGateReviewContext} from '../../shared/schemas/research-gate-review';
import type {RocClient} from '../shared/roc-client';
import {useAsyncResource} from '../app/use-async-resource';
import {ModalShell} from '../shell/ModalShell';
import {formSecondaryButtonClass} from '../shared/form-ui';
import type {ArtifactInspectorPanel as InspectorPanel, ArtifactReadingLocations} from './artifact-reading-location';
import {useArtifactReadingLocation} from './use-artifact-reading-location';
import {ArtifactEvidenceSource} from './ArtifactEvidenceSource';
import './artifact-workspace.css';
import {useViewSelected} from '../shared/view-activity';
import {ArtifactReadingBoundary} from './ArtifactReadingBoundary';

const StageContent = retryableLazy(async () => ({default: (await import('./ArtifactStageContent')).ArtifactStageContent}));
const ProductionView = retryableLazy(async () => {
  const module = await import('./ArtifactProductionView');
  return {default: module.ArtifactProductionView, preload: module.preloadArtifactProduction};
});
const Relations = retryableLazy(async () => ({default: (await import('./ArtifactRelations')).ArtifactRelations}));
const IdeaPlans = retryableLazy(async () => ({default: (await import('./IdeaPlans')).IdeaPlans}));
const IdeaOutcomes = retryableLazy(async () => ({default: (await import('./IdeaOutcomes')).IdeaOutcomes}));
const CitationCoverage = retryableLazy(async () => ({default: (await import('./ArtifactCitationCoverage')).ArtifactCitationCoverage}));
const Consistency = retryableLazy(async () => ({default: (await import('./ArtifactConsistency')).ArtifactConsistency}));
const FigureConsistency = retryableLazy(async () => ({default: (await import('./ArtifactFigureConsistency')).ArtifactFigureConsistency}));
const ResponseMatrix = retryableLazy(async () => ({default: (await import('./ArtifactResponseMatrix')).ArtifactResponseMatrix}));
const JournalCompliance = retryableLazy(async () => ({default: (await import('./ArtifactJournalCompliance')).ArtifactJournalCompliance}));
const ExportReview = retryableLazy(async () => ({default: (await import('./ArtifactExportReview')).ArtifactExportReview}));
const Impact = retryableLazy(async () => ({default: (await import('./ArtifactImpact')).ArtifactImpact}));
const ArgumentOutline = retryableLazy(async () => ({default: (await import('./ArtifactArgumentOutline')).ArtifactArgumentOutline}));
const Collaboration = retryableLazy(async () => ({default: (await import('./ArtifactCollaboration')).ArtifactCollaboration}));
import {useArtifactEditorActivity, useArtifactEditorGuard} from './artifact-editor-guard';

type InspectorTab = 'content' | 'verification' | 'delivery';
const panelTabs: Record<InspectorPanel, InspectorTab> = {content: 'content', outline: 'content', plans: 'content', outcomes: 'verification', impact: 'verification', coverage: 'verification', consistency: 'verification', figure: 'verification', relations: 'verification', collaboration: 'delivery', response: 'delivery', journal: 'delivery', export: 'delivery', production: 'delivery'};

const panelModules: Record<InspectorPanel, LazyPreloadable> = {
  content: StageContent, outline: ArgumentOutline, plans: IdeaPlans, outcomes: IdeaOutcomes,
  relations: Relations, impact: Impact, coverage: CitationCoverage, consistency: Consistency,
  figure: FigureConsistency, collaboration: Collaboration, response: ResponseMatrix,
  journal: JournalCompliance, export: ExportReview, production: ProductionView
};

const button = formSecondaryButtonClass;

export function StageArtifactInspector({client, request, writable, onClose, onOpenTask, onReviewContext, readingLocations, embedded = false}: {
  client: RocClient; request: ResearchArtifactInspectRequest; onClose: () => void; onOpenTask: (taskId: string) => void;
  writable: boolean; onReviewContext: (context: ResearchGateReviewContext) => void; readingLocations: ArtifactReadingLocations;
  embedded?: boolean;
}): React.JSX.Element {
  const selected = useViewSelected();
  const preloadPanel = useLazyPreload();
  const contentRef = useRef<HTMLDivElement>(null);
  const versionCopy = useCopyFeedback();
  const baseline = useRef(request.expectedVersion);
  const read = useAsyncResource(`artifact:inspect:${JSON.stringify(request)}`,
    () => client.api.research.inspectArtifact({...request, expectedVersion: baseline.current}), {label: '读取科研工件'});
  const autoRead = useRef<string | null>(null);
  const retained = autoRead.current !== null || read.status === 'error';
  const result = read.status === 'ready' || retained ? read.data : null;
  const fresh = read.status === 'ready' && result?.status === 'current';
  const snapshot = result?.snapshot;
  const [reviewNonce, setReviewNonce] = useState(0);
  const [relationSaved, setRelationSaved] = useState(false);
  const guard = useArtifactEditorGuard();
  const plan = useArtifactEditorActivity('方法计划'), outcome = useArtifactEditorActivity('结果评估');
  const {pending: planPending, dirty: planDirty, setPending: setPlanPending, setDirty: setPlanDirty} = plan;
  const {pending: outcomePending, dirty: outcomeDirty, setPending: setOutcomePending, setDirty: setOutcomeDirty} = outcome;
  const citation = useArtifactEditorActivity('引用审核');
  const {pending: citationPending, dirty: citationDirty, setPending: setCitationPending, setDirty: setCitationDirty} = citation;
  const consistency = useArtifactEditorActivity('数值审核');
  const {pending: consistencyPending, dirty: consistencyDirty, setPending: setConsistencyPending, setDirty: setConsistencyDirty} = consistency;
  const figure = useArtifactEditorActivity('图稿数据审核');
  const {pending: figurePending, dirty: figureDirty, setPending: setFigurePending, setDirty: setFigureDirty} = figure;
  const response = useArtifactEditorActivity('审稿矩阵');
  const {pending: responsePending, dirty: responseDirty, setPending: setResponsePending, setDirty: setResponseDirty} = response;
  const journal = useArtifactEditorActivity('投稿检查');
  const {pending: journalPending, dirty: journalDirty, setPending: setJournalPending, setDirty: setJournalDirty} = journal;
  const exporting = useArtifactEditorActivity('公开导出');
  const {pending: exportPending, dirty: exportDirty, setPending: setExportPending, setDirty: setExportDirty} = exporting;
  const otherLocked = planPending || planDirty || outcomePending || outcomeDirty || citationPending || citationDirty;
  const consistencyLocked = consistencyPending || consistencyDirty;
  const figureLocked = figurePending || figureDirty;
  const responseLocked = responsePending || responseDirty;
  const journalLocked = journalPending || journalDirty;
  const exportLocked = exportPending || exportDirty;
  const legacyLocked = otherLocked || consistencyLocked || figureLocked || responseLocked || journalLocked || exportLocked;
  const planLocked = guard.locked();
  const refreshReport = (): void => {
    if (!selected || !snapshot || guard.locked() || read.status !== 'ready' || autoRead.current === snapshot.version) return;
    autoRead.current = snapshot.version;
    baseline.current = null;
    reading.save();
    setReviewNonce(0);
    read.reload();
  };
  const savedLocation = readingLocations.get(JSON.stringify([request.projectId, request.artifactId]));
  const [panelChoice, setPanelChoice] = useState<{panel: InspectorPanel; version: string} | null>(null);
  const requestedPanel = panelChoice?.panel ?? (savedLocation?.version === snapshot?.version ? savedLocation?.panel ?? (savedLocation?.productionOpen ? 'production' : 'content') : 'content');
  const navigationId = useId();
  const panels = ([
    {id: 'content', label: '正文', testId: 'artifact-content-toggle', available: true},
    {id: 'outline', label: '论证大纲', testId: 'artifact-outline-toggle', available: ['reading_notes', 'manuscript'].includes(snapshot?.artifact.kind ?? '')},
    {id: 'plans', label: '方法计划', testId: 'artifact-plan-toggle', available: snapshot?.ideaCanvas != null},
    {id: 'relations', label: '证据与关系', testId: 'artifact-relations-toggle', available: true},
    {id: 'impact', label: '变更影响', testId: 'artifact-impact-toggle', available: true},
    {id: 'coverage', label: '正文引用', testId: 'artifact-citation-coverage-toggle', available: snapshot?.artifact.kind === 'manuscript'},
    {id: 'consistency', label: '科研数值', testId: 'artifact-consistency-toggle', available: ['manuscript', 'figure'].includes(snapshot?.artifact.kind ?? '')},
    {id: 'figure', label: '图稿数据', testId: 'artifact-figure-consistency-toggle', available: snapshot?.artifact.kind === 'figure'},
    {id: 'outcomes', label: '结果评估', testId: 'artifact-outcome-toggle', available: snapshot?.ideaCanvas != null},
    {id: 'collaboration', label: '外部协作', testId: 'artifact-collaboration-toggle', available: snapshot?.artifact.kind === 'manuscript'},
    {id: 'response', label: '审稿回复', testId: 'artifact-response-toggle', available: snapshot?.artifact.kind === 'manuscript'},
    {id: 'journal', label: '投稿检查', testId: 'artifact-journal-toggle', available: snapshot?.artifact.kind === 'manuscript'},
    {id: 'export', label: '公开导出', testId: 'artifact-export-toggle', available: snapshot?.artifact.kind === 'manuscript' && snapshot.artifact.status === 'approved'},
    {id: 'production', label: '生成产物', testId: 'artifact-inspector-production', available: snapshot?.production != null}
  ] satisfies {id: InspectorPanel; label: string; testId: string; available: boolean}[]).filter(panel => panel.available);
  const activePanel = !panels.some(panel => panel.id === requestedPanel) ||
    (requestedPanel === 'production' && panelChoice !== null && panelChoice.version !== snapshot?.version) ? 'content' : requestedPanel;
  const productionOpen = activePanel === 'production';
  const activeTab = panelTabs[activePanel];
  const tabs: {id: InspectorTab; label: string}[] = [
    {id: 'content', label: '内容与大纲'}, {id: 'verification', label: '核验与关系'},
    ...(panels.some(panel => panelTabs[panel.id] === 'delivery') ? [{id: 'delivery' as const, label: '协作与交付'}] : [])
  ];
  const reading = useArtifactReadingLocation(request, snapshot?.version, readingLocations, productionOpen, !embedded, selected, activePanel);
  const handoff = useContentHandoff({active: selected,
    scopeKey: JSON.stringify([request.projectId, request.artifactId, snapshot?.version]), regionRef: contentRef});
  const current = useRef({activePanel, guard, reading, snapshot, panels});
  current.current = {activePanel, guard, reading, snapshot, panels};
  const changePanel = (panel: InspectorPanel): void => {
    if (panel === activePanel) { handoff.cancel(); return; }
    if (guard.locked() || snapshot === undefined) return;
    const version = snapshot.version;
    handoff.run(() => {
      current.current.reading.save();
      setPanelChoice({panel, version});
    }, {direction: contentHandoffDirection(panels.findIndex(entry => entry.id === activePanel), panels.findIndex(entry => entry.id === panel)),
      prepare: () => preloadPanel([panelModules[panel]]), canCommit: () => {
      const state = current.current;
      return !state.guard.locked() && state.snapshot?.version === version && state.activePanel === activePanel &&
        state.panels.some(candidate => candidate.id === panel);
    }});
  };
  const close = (): void => {if (guard.busy()) return; handoff.cancel(); reading.save(); onClose();};
  const review = useAsyncResource(reviewNonce > 0 ? `gate:${JSON.stringify(request)}:${reviewNonce}` : null,
    () => {
      if (snapshot === undefined) throw new Error('research_artifact_snapshot_required');
      return client.api.research.getGateReviewContext({projectId: request.projectId, expectedStage: snapshot.currentStage, artifactId: request.artifactId});
    }, {label: '读取整阶段审核上下文'});
  const reviewedSelection = review.data?.artifactLinks.find(link => link.artifactId === request.artifactId);
  const matchesDisplayedSnapshot = reviewedSelection !== undefined && snapshot !== undefined &&
    reviewedSelection.expectedVersion === snapshot.version;
  useEffect(() => {
    if (result?.status === 'current') baseline.current = result.snapshot.version;
  }, [result]);
  const statuses = {draft: '草稿', approved: '已批准', superseded: '已被替代'};
  return <ArtifactReadingBoundary selected={selected} onSuspend={reading.save}>
    <ModalShell open kind="drawer" embedded={embedded} title={snapshot?.artifact.title ?? '科研工件'} onClose={close} bodyRef={reading.bodyRef}
    widthClassName="artifact-inspector-window" testId="artifact-inspector" beforeClose={() => !guard.busy()}
    closeDisabled={guard.busy()} closeOnBackdrop={false}>
    <div className="artifact-workspace flex flex-col text-[length:var(--font-body-size)]">
      <div className="flex flex-wrap items-center gap-2">
        {!writable || snapshot?.projectStatus === 'archived' ? <span className="text-ink-muted" data-testid="artifact-inspector-readonly">只读</span> : null}
        <button type="button" className={button} disabled={read.status === 'loading' || planLocked}
          data-testid="artifact-inspector-refresh" data-reading-key="refresh" onClick={()=>{if (guard.locked()) return; reading.save(); read.reload();}}>刷新工件</button>
        {result?.status !== 'stale' ? null : <button type="button" className={button} disabled={planLocked}
          data-testid="artifact-inspector-recapture" onClick={() => {baseline.current = result.snapshot.version; read.reload();}}>
          按当前版本重新核对
        </button>}
        {snapshot?.origin === null || snapshot?.origin === undefined || snapshot.origin.taskId === null ||
          !snapshot.availableActions.includes('return_to_task') ? null : <button type="button" className={button}
          disabled={planLocked} data-testid="artifact-inspector-task" onClick={() => {reading.save(); onOpenTask(snapshot.origin!.taskId!);}}>查看关联任务</button>}
        {snapshot?.availableActions.includes('review_gate') ? <button type="button" className={button}
          disabled={review.status === 'loading' || planLocked} data-testid="artifact-inspector-review"
          onClick={() => setReviewNonce(value => value + 1)}>读取本阶段全部审核工件</button> : null}

      </div>
      {read.status === 'loading' ? <p role="status">正在读取工件…</p> : null}
      {planPending ? <p role="status">正在保存方法计划，请等待回执。</p> :
        planDirty ? <p role="status">方法计划含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {outcomePending ? <p role="status">正在关联指标证据并保存评估，请等待回执。</p> :
        outcomeDirty ? <p role="status">结果评估含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {citationPending ? <p role="status">正在保存引用直接性，请等待回执。</p> :
        citationDirty ? <p role="status">引用审核含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {consistencyPending ? <p role="status">正在保存数值审核，请等待回执。</p> :
        consistencyDirty ? <p role="status">数值审核含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {figurePending ? <p role="status">正在保存图稿数据审核，请等待回执。</p> :
        figureDirty ? <p role="status">图稿数据审核含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {responsePending ? <p role="status">正在保存审稿矩阵，请等待回执。</p> :
        responseDirty ? <p role="status">审稿矩阵含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {journalPending ? <p role="status">正在核对或保存投稿检查，请等待回执。</p> :
        journalDirty ? <p role="status">投稿检查含未保存修改，保存或放弃后可关闭工件。</p> : null}
      {exportPending ? <p role="status">正在提交导出操作，请等待回执。</p> :
        exportDirty ? <p role="status">公开导出含未完成审查，生成或放弃后可关闭工件。</p> : null}
      {read.error === null ? null : <p role="alert" className="break-words text-[var(--st-warn)]">{read.error}</p>}
      {result?.status === 'stale' ? <p role="alert" className="text-[var(--st-warn)]">
        工件或来源已变更。当前内容需要重新核对。
      </p> : null}
      {reviewNonce > 0 && review.status === 'loading' ? <p role="status">正在读取整个阶段的审核上下文…</p> : null}
      {review.error === null ? null : <p role="alert" className="break-words text-[var(--st-warn)]">{review.error}</p>}
      {relationSaved ? <p role="status">关系变更已保存，请核对刷新后的工件版本。</p> : null}
      {review.data === null ? null : <section className="flex flex-col gap-2 pt-4" data-testid="artifact-inspector-gate-context">
        <h2 className="font-semibold">本阶段全部待核对工件</h2>
        <ul className="flex flex-col gap-1">
          {review.data.artifactLinks.map(link => <li className="break-words" key={link.artifactId}>{link.title}</li>)}
        </ul>
        <ToolPopover label="审核版本详情" testId="artifact-review-versions">
          <dl className="grid gap-2 text-[length:var(--font-meta-size)]">{review.data.artifactLinks.map(link => <div key={link.artifactId}>
            <dt>{link.title}</dt><dd className="break-all font-mono text-ink-muted">{link.expectedVersion}</dd>
          </div>)}</dl>
        </ToolPopover>
        <p className="text-ink-muted">重读时间 {review.data.readAt}。返回后核对全部内容，再提交人工决定。</p>
        {matchesDisplayedSnapshot ? null : <p role="alert" className="text-[var(--st-warn)]">
          审核版本与当前显示的工件快照不同。请刷新工件，核对新内容后再返回助手。
        </p>}
        <button type="button" disabled={!matchesDisplayedSnapshot || read.status !== 'ready' || review.status !== 'ready' || planLocked}
          className={`${button} self-start disabled:cursor-default disabled:opacity-50`} data-testid="artifact-inspector-return-review" onClick={() => {
          onReviewContext(review.data!);
          close();
        }}>返回助手重新确认</button>
      </section>}
      {snapshot === undefined ? null : <>
        <div className="artifact-inspector-navigation">
          <div role="tablist" aria-label="工件内容分组" className="flex flex-wrap gap-1">
            {tabs.map((tab, index) => <button key={tab.id} type="button" role="tab"
              id={`${navigationId}-${tab.id}`} aria-selected={activeTab === tab.id}
              aria-controls={`${navigationId}-panel`} tabIndex={activeTab === tab.id ? 0 : -1}
              disabled={planLocked} className={`${button} relative isolate whitespace-nowrap`}
              data-testid={`artifact-tab-${tab.id}`} onClick={() => changePanel(panels.find(panel => panelTabs[panel.id] === tab.id)!.id)}
              onKeyDown={event => {
                const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
                if (next === null) return;
                event.preventDefault();
                changePanel(panels.find(panel => panelTabs[panel.id] === tabs[next].id)!.id);
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              }}>
              {activeTab === tab.id ? <SelectionIndicator layoutId={`${navigationId}-selection`} testId="artifact-tab-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}
              {tab.label}
            </button>)}
          </div>
          <div role="group" aria-label="当前分组内容" className="flex flex-wrap gap-1">
            {panels.map(panel => <button key={panel.id}
              type="button" hidden={panelTabs[panel.id] !== activeTab} className={button} aria-pressed={activePanel === panel.id} disabled={planLocked}
              data-testid={panel.testId} onClick={() => changePanel(panel.id)}>{panel.label}</button>)}
          </div>
        </div>
        <div className="artifact-inspector-content" ref={contentRef} role="tabpanel" id={`${navigationId}-panel`}
          aria-labelledby={`${navigationId}-${activeTab}`} aria-busy={handoff.preparing || undefined}>
        <ArtifactRefresh.Provider value={refreshReport}><Fragment key={activePanel}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ink-muted">
          <dt>工件状态</dt><dd>{statuses[snapshot.artifact.status]}</dd>
          <dt>确认状态</dt><dd>{snapshot.stage.gateApproved ? '已确认通过' :
            snapshot.stage.status === 'waiting_approval' ? '待你确认' : '尚未确认'}</dd>
        </dl>
        <ToolPopover label="版本详情" triggerTestId="artifact-version-details" testId="artifact-version-popover">
          <p className="break-all font-mono text-[length:var(--font-meta-size)]">{snapshot.version}</p>
          <button type="button" className={button} onClick={() => versionCopy.copy(snapshot.version)}>
            <CopyFeedbackIcon copied={versionCopy.copied}/>复制版本
          </button>
          {versionCopy.error ? <p role="alert">{versionCopy.error}</p> : null}
        </ToolPopover>
        {!selected || activePanel !== 'content' ? null : <LazyBoundary fallback={<p role="status">正在加载工件正文…</p>}>
          <StageContent snapshot={snapshot} client={client} />
        </LazyBoundary>}
        {snapshot.artifact.kind !== 'manuscript' ? null : <section hidden={activePanel !== 'collaboration'}>
          {activePanel !== 'collaboration' ? null : <LazyBoundary fallback={<p role="status">正在加载外部协作…</p>}>
            <Collaboration key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
              writable={writable && fresh && snapshot.projectStatus !== 'archived'}
              onChanged={() => {baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        {!['reading_notes', 'manuscript'].includes(snapshot.artifact.kind) ? null : <section hidden={activePanel !== 'outline'}>
          {activePanel !== 'outline' ? null : <LazyBoundary fallback={<p role="status">正在加载论证大纲…</p>}>
            <ArgumentOutline key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
              writable={writable && fresh && snapshot.projectStatus !== 'archived'}
              onSaved={() => {baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        <section hidden={activePanel !== 'impact'}>
          {activePanel !== 'impact' ? null : <LazyBoundary fallback={<p role="status">正在加载影响检查…</p>}>
            <Impact key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
              writable={writable && fresh && snapshot.projectStatus !== 'archived'}
              onRepaired={() => {baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>
        {snapshot.artifact.kind !== 'manuscript' ? null : <section hidden={activePanel !== 'coverage'}>
          {activePanel !== 'coverage' ? null : <LazyBoundary fallback={<p role="status">正在加载引用检查…</p>}>
            <CitationCoverage key={`${snapshot.artifact.id}:${snapshot.version}`} client={client}
              projectId={request.projectId} artifactId={request.artifactId} artifactVersion={snapshot.version}
              writable={writable && !citation.locked && fresh && snapshot.projectStatus !== 'archived' &&
                snapshot.artifact.status === 'draft' && snapshot.currentStage === snapshot.artifact.stage &&
                snapshot.stage.artifactIds.includes(snapshot.artifact.id) &&
                ['ready', 'running', 'paused', 'blocked', 'failed', 'waiting_approval'].includes(snapshot.stage.status)}
              onPending={setCitationPending} onDirty={setCitationDirty}
              onSaved={() => {setCitationPending(false); setCitationDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        {!['manuscript', 'figure'].includes(snapshot.artifact.kind) ? null : <section hidden={activePanel !== 'consistency'}>
          {activePanel !== 'consistency' ? null : <LazyBoundary fallback={<p role="status">正在加载数值检查…</p>}>
            <Consistency key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot} locked={consistency.locked}
              writable={writable && fresh && snapshot.projectStatus !== 'archived' &&
                snapshot.artifact.status === 'draft' && snapshot.currentStage === snapshot.artifact.stage &&
                snapshot.stage.artifactIds.includes(snapshot.artifact.id) &&
                ['ready', 'running', 'paused', 'blocked', 'failed', 'waiting_approval'].includes(snapshot.stage.status)}
              onDirty={setConsistencyDirty} onPending={setConsistencyPending}
              onSaved={() => {setConsistencyPending(false); setConsistencyDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        {snapshot.artifact.kind !== 'figure' ? null : <section hidden={activePanel !== 'figure'}>
          {activePanel !== 'figure' ? null : <LazyBoundary fallback={<p role="status">正在加载绘制数据检查…</p>}>
            <FigureConsistency key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
              locked={figure.locked}
              writable={writable && fresh && snapshot.projectStatus !== 'archived' &&
                snapshot.artifact.status === 'draft' && snapshot.currentStage === snapshot.artifact.stage &&
                snapshot.stage.artifactIds.includes(snapshot.artifact.id) &&
                ['ready', 'running', 'paused', 'blocked', 'failed', 'waiting_approval'].includes(snapshot.stage.status)}
              onDirty={setFigureDirty} onPending={setFigurePending}
              onSaved={() => {setFigurePending(false); setFigureDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        {snapshot.artifact.kind !== 'manuscript' ? null : <section hidden={activePanel !== 'response'}>
          {activePanel !== 'response' ? null : <LazyBoundary fallback={<p role="status">正在加载审稿矩阵…</p>}>
            <ResponseMatrix key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
              locked={response.locked}
              writable={writable && fresh && snapshot.projectStatus !== 'archived'}
              onDirty={setResponseDirty} onPending={setResponsePending}
              onSaved={() => {setResponsePending(false); setResponseDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        {snapshot.artifact.kind !== 'manuscript' ? null : <section hidden={activePanel !== 'journal'}>
          {activePanel !== 'journal' ? null : <LazyBoundary fallback={<p role="status">正在加载投稿检查…</p>}>
            <JournalCompliance key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
              locked={journal.locked}
              writable={writable && fresh && snapshot.projectStatus !== 'archived' &&
                snapshot.artifact.status === 'draft' && snapshot.currentStage === snapshot.artifact.stage &&
                snapshot.stage.artifactIds.includes(snapshot.artifact.id) &&
                ['ready', 'running', 'paused', 'blocked', 'failed', 'waiting_approval'].includes(snapshot.stage.status)}
              onDirty={setJournalDirty} onPending={setJournalPending}
              onSaved={() => {setJournalPending(false); setJournalDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
          </LazyBoundary>}
        </section>}
        {snapshot.artifact.kind !== 'manuscript' || snapshot.artifact.status !== 'approved' ? null :
          <section hidden={activePanel !== 'export'}>
            {activePanel !== 'export' ? null : <LazyBoundary fallback={<p role="status">正在加载公开导出审查…</p>}>
              <ExportReview key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} snapshot={snapshot}
                locked={exporting.locked}
                writable={writable && fresh && snapshot.projectStatus !== 'archived' && snapshot.currentStage === 'export'}
                onDirty={setExportDirty} onPending={setExportPending}/>
            </LazyBoundary>}
          </section>}
        {snapshot.ideaCanvas === null || activePanel !== 'plans' ? null : <LazyBoundary fallback={<p role="status">正在加载方法计划…</p>}>
          <IdeaPlans key={`${snapshot.artifact.id}:${snapshot.ideaCanvas.contentHash}:${snapshot.ideaPlan?.versionHash ?? 'new'}:${snapshot.ideaPlan?.freezeHash ?? 'draft'}`}
            client={client} canvas={snapshot.ideaCanvas} artifactVersion={snapshot.version} current={snapshot.ideaPlan}
            locked={plan.locked}
            writable={writable && fresh && snapshot.projectStatus !== 'archived' && snapshot.artifact.status !== 'superseded'}
            onPending={setPlanPending} onDirty={setPlanDirty}
            onSaved={() => {setPlanPending(false); setPlanDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
        </LazyBoundary>}
        {snapshot.ideaCanvas === null || activePanel !== 'outcomes' ? null : <LazyBoundary fallback={<p role="status">正在加载结果评估…</p>}>
          <IdeaOutcomes key={`${snapshot.artifact.id}:${snapshot.version}`} client={client} canvas={snapshot.ideaCanvas}
            heads={snapshot.ideaOutcomes} locked={outcome.locked}
            writable={writable && fresh && snapshot.projectStatus !== 'archived' && snapshot.artifact.status !== 'superseded'}
            onPending={setOutcomePending} onDirty={setOutcomeDirty}
            onSaved={() => {setOutcomePending(false); setOutcomeDirty(false); baseline.current = null; reading.save(); read.reload();}}/>
        </LazyBoundary>}
        {!productionOpen||snapshot.production===null ? null : <LazyBoundary fallback={<p role="status">正在加载生产视图…</p>}>
          <ProductionView key={snapshot.version} client={client} writable={writable && fresh && snapshot.projectStatus !== 'archived'} request={{projectId:request.projectId,
            artifactId:request.artifactId,expectedVersion:snapshot.version}}
            initialLocation={reading.location?.productionFile ?? null} onLocationChange={reading.setProductionFile}/>
        </LazyBoundary>}
        {activePanel !== 'relations' ? null : <><section className="flex flex-col gap-2 pt-4" aria-label="工件证据来源">
          <h2 className="font-semibold text-ink-primary">证据来源</h2>
          {snapshot.evidence.length === 0 ? <p className="text-ink-muted">尚无保存的证据关联。</p> :
            snapshot.evidence.map(source => <ArtifactEvidenceSource key={`${snapshot.version}:${source.evidence.id}`}
              client={client} source={source} canDecide={writable && !legacyLocked && fresh && snapshot.projectStatus !== 'archived'}
              onChanged={() => {reading.save(); read.reload();}}/>)}
        </section>
        <LazyBoundary fallback={<p role="status">正在加载证据关系…</p>}>
          <Relations key={snapshot.version} client={client} snapshot={snapshot} current={writable && !legacyLocked && fresh}
            onChanged={() => {reading.save(); setRelationSaved(true); read.reload();}}/>
        </LazyBoundary>
        </>}
        <DetailsMotion data-reading-key="raw-snapshot" className="text-ink-muted"><summary data-reading-key="raw-snapshot-summary" className="cursor-default">工件与来源快照原文</summary>
          {!selected ? null : <pre data-testid="artifact-inspector-raw-snapshot" className="mt-2 whitespace-pre-wrap break-all font-mono text-[length:var(--font-meta-size)]">{JSON.stringify(snapshot, null, 2)}</pre>}
        </DetailsMotion>
        </Fragment></ArtifactRefresh.Provider></div>
      </>}
    </div>
  </ModalShell></ArtifactReadingBoundary>;
}
