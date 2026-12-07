import {DetailsMotion} from '../shared/DetailsMotion';
import {DesktopIcon} from '../shared/DesktopIcon';
import {usePreventCanvasEviction} from '../app/canvas-retention-scope';
import type {ScientificQueryResult} from '../../shared/schemas/research-scientific-query';
import type {KnowledgeJobsLiteratureScope} from '../../shared/schemas/research-knowledge-jobs';
import {scientificQueryHits} from './scientific-query-view';
import { useViewSelected, useVisiblePolling } from '../shared/view-activity';
import {KnowledgeJobs} from './KnowledgeJobs';
import {ReadingViewBoundary} from './ReadingViewBoundary';
import { startTransition, useDeferredValue, useEffect, useRef, useState } from 'react';
import {AlertCircle} from 'reicon-react/icons/AlertCircle';
import {ArrowLeft} from 'reicon-react/icons/ArrowLeft';
import {Bookmark} from 'reicon-react/icons/Bookmark';
import {Database} from 'reicon-react/icons/Database';
import {Export} from 'reicon-react/icons/Export';
import {Flask} from 'reicon-react/icons/Flask';
import {Loader} from 'reicon-react/icons/Loader';
import {Play} from 'reicon-react/icons/Play';
import {Refresh} from 'reicon-react/icons/Refresh';
import {Search} from 'reicon-react/icons/Search';
import {Settings2} from 'reicon-react/icons/Settings2';
import {Stop} from 'reicon-react/icons/Stop';
import type { ResearchIndexedFile, ResearchIndexJob, ResearchIndexStatus, ResearchKnowledgeSearchHit } from '../../shared/types';
import { useAsyncAction, useAsyncResource } from '../app/use-async-resource';
import { useWorkspaceScope } from '../app/workspace-scope';
import { useCopyFeedback } from '../shared/hooks/use-copy-feedback';
import { useImeGuard } from '../shared/hooks/use-ime-guard';
import { useSettingsRevision } from '../shared/settings-events';
import {ActionButton} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import { EmptyState } from '../shell/EmptyState';
import { ErrorBar } from '../shell/ErrorBar';
import { LazyBoundary, retryableLazy } from '../shell/LazyBoundary';
import { controlIndex, listIndexedFiles, listIndexJobs, queryScientificKnowledge } from './library-store';
import type { LiteratureStore } from './use-literature-store';
import {RagEvidenceSidebar} from './RagEvidenceSidebar';
import {useRagSearch} from './use-rag-search';
import './rag-studio.css';
import {ToolPopover} from '../shared/ToolPopover';
import {SegmentedControl} from '../shared/SegmentedControl';
import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';
import {AnimatedCount} from '../shared/AnimatedCount';

const ScientificMarkdown = retryableLazy(() => import('./ScientificMarkdown'));

/**
 * RAG Studio (P5/T5.5).
 *
 * What this screen is, after the contract correction (F16): **index status over
 * files** + retrieval hits. It is not a chunk browser, because the backend exposes
 * no chunks — `index.status.counts` counts files and `index.files` lists files
 * (B14). The panel states that instead of drawing a fake chunk list.
 *
 * Retrieval is `research.knowledge.scientificQuery`: keyword and vector ranks plus the
 * fused RRF score all arrive from the backend, so nothing is re-scored here. The
 * legacy `ragEngine.ts` (local BM25, fake dense vectors, local RRF) is gone.
 *
 * "Jump back to the source" is resolved from the hit's **own** fields rather than
 * from a guessed id: the knowledge document id says which kind of source it is
 * (`document:<parseId>` = a parsed document of a library item, `library:<id>` = a
 * library record's metadata, `project-index:<fileId>` = a workspace file), which
 * is exactly what decides between the reader and the files view. The legacy code
 * asked `index.evidenceSource` with a **chunkId** — a method whose argument is an
 * evidence id, so it could only ever throw `research_evidence_not_found` (F16).
 *
 * Index configuration is **read-only** with a jump to the settings centre: the
 * effective values are shown from `status.settings`, never edited.
 *
 * Every write passes back the revision it read (`expectedRevision`), because
 * `index.control` is an optimistic-concurrency call.
 */

export type RagStudioProps = {
  literature: LiteratureStore;
  indexRequest?: {id: number; literature: KnowledgeJobsLiteratureScope};
  openInFilesView: (relativePath: string) => void;
  /**
   * Open the reader for a hit. `parseId` is the hit's own parse when it named one
   * (so an item with several documents opens the right one); `null` means "the
   * selected item's first document".
   */
  onOpenInReader: (target: { parseId: string | null; libraryItemId: string | null; locator: string | null; text: string | null }) => void;
};

const PHASE_LABELS: Readonly<Record<ResearchIndexStatus['phase'], string>> = {
  unavailable: '不可用（项目未绑定工作目录）',
  idle: '空闲',
  queued: '排队中',
  scanning: '扫描中',
  indexing: '索引中',
  paused: '已暂停',
  failed: '失败'
};

const FILE_STATUS_LABELS: Readonly<Record<ResearchIndexedFile['status'], string>> = {
  queued: '排队',
  running: '进行中',
  ready: '已索引',
  failed: '失败',
  missing: '文件缺失'
};

const JOB_STATUS_LABELS: Readonly<Record<ResearchIndexJob['status'], string>> = {
  queued: '排队',
  running: '进行中',
  ready: '完成',
  failed: '失败',
  cancelled: '已取消'
};

const POLL_INTERVAL_MS = 1_500;
type IndexIntent =
  | { action: 'scan' | 'rebuild' | 'pause' | 'resume' }
  | { action: 'retry'; fileId: string | null };

export function RagStudio(props: RagStudioProps): React.JSX.Element {
  return <RagStudioContent key={props.literature.projectId} {...props} />;
}

function RagStudioContent({ literature, openInFilesView, onOpenInReader, indexRequest }: RagStudioProps): React.JSX.Element {
  const client = literature.client;
  const projectId = literature.projectId;
  const [query, setQuery] = useState('');
  const [composing, setComposing] = useState(false);
  const [indexNavigation, setIndexNavigation] = useState({handledRequestId: 0, projectIndexOpen: false});
  const literatureIndex = indexRequest?.id === indexNavigation.handledRequestId ? undefined : indexRequest;
  const projectIndexOpen = literatureIndex === undefined && indexNavigation.projectIndexOpen;
  const indexOpen = projectIndexOpen || literatureIndex !== undefined;
  const showProjectIndex = (open: boolean): void => {
    setIndexNavigation({handledRequestId: indexRequest?.id ?? 0, projectIndexOpen: open});
  };
  const [expandedHits, setExpandedHits] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedHitId, setSelectedHitId] = useState<string | null>(null);
  const hitRefs = useRef(new Map<string, HTMLLIElement>());
  const lastOpenedHit = useRef<string | null>(null);
  const viewSelected = useViewSelected();
  const readingRoot = useRef<HTMLDivElement>(null);
  const wasSelected = useRef(viewSelected);
  const queryRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const indexVisited = useRef(false);
  const [rerank,setRerank]=useState<'none'|'semantic'>('semantic');
  const [asking, setAsking] = useState(false);
  const [controlIntent, setControlIntent] = useState<IndexIntent | null>(null);
  const [result, setResult] = useState<(ScientificQueryResult & {displayHits: ResearchKnowledgeSearchHit[]}) | null>(null);
  const controlAction = useAsyncAction(
    (request: Parameters<typeof controlIndex>[1]) => controlIndex(client, request),
    { label: '操作索引' }
  );
  usePreventCanvasEviction(asking || controlAction.pending || controlIntent !== null);
  const askInFlight = useRef(false);
  const controlInFlight = useRef(false);
  const mounted = useRef(true);
  const ime = useImeGuard();
  const [fileQuery, setFileQuery] = useState('');
  const indexedFileQuery = useDeferredValue(fileQuery);
  const actionPending = controlAction.pending;
  const [note, setNote] = useState<string | null>(null);
  /**
   * Per-hit copy feedback.
   *
   * A hit is the only place a *chunk* is visible — the contract exposes no chunk
   * browser (B14) — so copying the retrieved text is how a researcher moves it into
   * a note or a manuscript, and it needs to say which row was copied rather than
   * flipping one shared flag on every row at once.
   */
  const [copiedChunkId, setCopiedChunkId] = useState<string | null>(null);
  const hitCopy = useCopyFeedback();
  const scope = useWorkspaceScope();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const resumed = viewSelected && !wasSelected.current;
    wasSelected.current = viewSelected;
    if (!resumed || lastOpenedHit.current === null) return;
    hitRefs.current.get(lastOpenedHit.current)?.querySelector<HTMLButtonElement>('[data-testid^="rag-hit-open-"]')?.focus({preventScroll: true});
    lastOpenedHit.current = null;
  }, [viewSelected]);

  useEffect(() => {
    if (indexOpen) {
      indexVisited.current = true;
      backRef.current?.focus();
    } else if (indexVisited.current) {
      queryRef.current?.focus();
    }
  }, [indexOpen]);

  /**
   * The index configuration is written by the settings centre, and `settings.*`
   * has no push channel — so the effective-config block below re-reads when settings change
   * (P8/T8.4). Without the revision the panel would keep showing the pre-save revision and
   * a stale include/exclude list.
   */
  const settingsRevision = useSettingsRevision();
  const statusResource = useAsyncResource(
    projectId === null ? null : `index-status:${projectId}:${settingsRevision}`,
    () => client.api.research.getIndexStatus({projectId: projectId ?? ''}),
    { label: '读取索引状态' }
  );
  const status = statusResource.data;
  const search = useRagSearch({
    query, projectId, rerank,
    embeddingConfigId: status?.settings.embeddingConfigId ?? null,
    settingsRevision, indexRevision: status?.settings.revision ?? null, indexGeneration: status?.generation ?? null,
    enabled: viewSelected && !indexOpen && !composing,
    load: request => queryScientificKnowledge(client, request),
    received: data => {
      const displayHits = scientificQueryHits(data);
      startTransition(() => {
        setResult({...data, displayHits});
        setExpandedHits(new Set());
        setSelectedHitId(displayHits[0]?.chunkId ?? null);
      });
      lastOpenedHit.current = null;
    }
  });
  const searching = search.pending;
  const searchError = search.error;
  useEffect(() => {
    if (query.trim()) return;
    setResult(null);
    setExpandedHits(new Set());
    setSelectedHitId(null);
    lastOpenedHit.current = null;
  }, [query]);

  const filesResource = useAsyncResource(
    projectId === null || !projectIndexOpen ? null : `index-files:${projectId}:${indexedFileQuery}`,
    () => listIndexedFiles(client, { projectId: projectId ?? '', query: indexedFileQuery, includeMissing: true, limit: 100 }),
    { label: '读取索引文件' }
  );
  const jobsResource = useAsyncResource(
    projectId === null || !projectIndexOpen ? null : `index-jobs:${projectId}`,
    () => listIndexJobs(client, { projectId: projectId ?? '', limit: 50 }),
    { label: '读取索引作业' }
  );

  /**
   * Poll while the backend is actually working.
   *
   * `phase` is the backend's own state; there is no push channel for indexing, so
   * polling is the honest mechanism. The interval only exists while queued /
   * scanning / indexing, so an idle panel costs nothing.
   */
  const busy = status !== null && ['queued', 'scanning', 'indexing'].includes(status.phase);
  const reloadStatus = statusResource.reload;
  const reloadFiles = filesResource.reload;
  const reloadJobs = jobsResource.reload;
  useVisiblePolling(() => {
    reloadStatus();
    if (projectIndexOpen) {
      reloadFiles();
      reloadJobs();
    }
  }, POLL_INTERVAL_MS, busy);

  const counts = status?.counts ?? null;
  const revision = status?.settings.revision ?? null;

  const runControl = async (intent: IndexIntent): Promise<void> => {
    if (!scope.writable || controlInFlight.current || projectId === null || revision === null) {
      return;
    }
    controlInFlight.current = true;
    setControlIntent(intent);
    const result = await controlAction.run({
      projectId, ...intent, expectedRevision: revision
    });
    controlInFlight.current = false;
    if (!mounted.current) return;
    setControlIntent(null);
    if (!result.ok) {
      literature.clearActionError();
      return;
    }
    reloadStatus();
    reloadFiles();
    reloadJobs();
  };

  const runSearch = async () => {
    setNote(null);
    return search.run();
  };

  const runAsk = async (): Promise<void> => {
    if (askInFlight.current || composing || literature.assistant.pending || !query.trim()) return;
    askInFlight.current = true;
    setAsking(true);
    try {
      const ticket = await runSearch();
      if (ticket === null || !ticket.outcome.ok || !search.isCurrent(ticket) || !mounted.current) return;
      const evidence = ticket.outcome.data;
      await literature.askAssistant([
        '请依据当前项目的资料回答以下问题，并在助手中给出答案。',
        `问题：${evidence.query}`,
        '以下是本次检索返回的来源标识。请核验原文后引用来源与页码；证据不足时明确说明，不要把检索片段当作已验证结论。',
        JSON.stringify({retrievalReceiptId: evidence.retrievalReceiptId, sourceRefs: evidence.sourceRefs,
          legacySources: evidence.legacy?.hits.map(hit => ({documentId: hit.documentId, chunkId: hit.chunkId}))}),
        '请调用 research_search_scientific_knowledge 获取本次运行句柄，再读取原文并验证。'
      ].join('\n'));
    } finally {
      askInFlight.current = false;
      if (mounted.current) setAsking(false);
    }
  };

  /**
   * Opens a hit at its source.
   *
   * The knowledge document id prefix is the discriminator (it is the backend's own
   * naming, not a guess):
   *
   *   - `document:<parseId>` → a parsed document; `sourceId` is the **library item**
   *     id and `locator` is a real `blocks[].locator`, so the reader can align it;
   *   - `library:<id>`      → the record's own metadata/abstract (no document block
   *     carries that locator), so the item is opened *without* a locator rather
   *     than reporting a false "position not found";
   *   - `project-index:<id>` → a workspace file; the contract has no line numbers,
   *     so the only honest jump is opening the file.
   */
  const openHit = (hit: ResearchKnowledgeSearchHit): void => {
    setNote(null);
    setSelectedHitId(hit.chunkId);
    lastOpenedHit.current = hit.chunkId;
    if (hit.sourceType === 'scientific') {
      const candidate = result?.hits.find(value => value.id === hit.chunkId);
      const locator = candidate?.sourceLocator;
      if (locator?.knowledgeDocumentId.startsWith('project-index:')) {
        const target = result?.sourceTargets.find(value => value.documentId === locator.documentId);
        if (target) openInFilesView(target.path);
        else setNote('请在管理索引中定位该来源文件。');
      } else if (locator) onOpenInReader({parseId: locator.parseId, libraryItemId: null,
        locator: locator.rawLocator, text: hit.content});
      return;
    }
    if (hit.documentId.startsWith('document:')) {
      onOpenInReader({
        parseId: hit.documentId.slice('document:'.length),
        libraryItemId: hit.sourceId,
        locator: hit.locator,
        text: hit.content
      });
      return;
    }
    if (hit.documentId.startsWith('library:')) {
      onOpenInReader({ parseId: null, libraryItemId: hit.sourceId, locator: null, text: null });
      return;
    }
    if (hit.documentId.startsWith('project-index:')) {
      openInFilesView(hit.sourceId);
      return;
    }
  };

  const captureHit = (hit: ResearchKnowledgeSearchHit): void => {
    if (!scope.writable) return;
    setNote(null);
    void literature.captureChunkEvidence(hit.chunkId).then((ok) => {
      if (ok) {
        setNote(`已捕获为证据：${hit.title}`);
      }
    });
  };

  const saveHitAsNote = (hit: ResearchKnowledgeSearchHit): void => {
    if (!scope.writable) return;
    setNote(null);
    void literature
      .saveKnowledgeNote({
        title: hit.title,
        content: hit.content,
        locator: hit.locator,
        sourceId: hit.chunkId
      })
      .then((ok) => {
        if (ok) {
          setNote('已保存到知识库。');
        }
      });
  };

  if (projectId === null) {
    return (
      <EmptyState
        icon={Database}
        title="选择项目后检索知识"
        testId="rag-no-project"
      />
    );
  }

  const indexedFiles = filesResource.data ?? [];
  const jobs = jobsResource.data ?? [];
  const sourceLabel = (hit: ResearchKnowledgeSearchHit): string =>
    ({literature: '文献', file: '工作区文件', note: '知识笔记', experiment: '实验记录', scientific: '论文原文'} as Readonly<Record<string, string>>)[hit.sourceType] ?? '知识来源';

  return (
    <ReadingViewBoundary selected={viewSelected} identity={result} containerRef={readingRoot}
      scrollSelectors={['.rag-results','.rag-evidence-sidebar']}>
    <div ref={readingRoot} className="rag-studio flex h-full min-h-0 min-w-0 flex-col" data-testid="rag-studio">
      <header className="rag-heading">
        <div className="rag-heading-title">
          {indexOpen ? <button ref={backRef} type="button" className="rag-button" aria-label="返回检索" onClick={() => showProjectIndex(false)}>
            <DesktopIcon glyph={ArrowLeft} />
          </button> : null}
          <h2>{literatureIndex ? '文献索引' : projectIndexOpen ? '管理索引' : '问我的资料'}</h2>
          {!scope.writable ? <span className="text-ink-muted" data-testid="rag-readonly">只读</span> : null}
        </div>
        {indexOpen ? null : <button type="button" className="rag-button" onClick={() => showProjectIndex(true)} data-testid="rag-index-toggle">
          <DesktopIcon glyph={Database} />
          管理索引
          {counts && counts.failed > 0 ? <span className="text-[var(--st-warn)] tabular-nums">{counts.failed.toLocaleString()} 项失败</span> : null}
        </button>}
      </header>

      <FeedbackMotion>{literatureIndex ? (
        <div className="rag-body rag-index-panel" data-testid="rag-index-panel">
          <KnowledgeJobs key={literatureIndex.id} client={client} projectId={projectId} literature={literatureIndex.literature} />
        </div>
      ) : projectIndexOpen ? (
        <div className="rag-body rag-index-panel" data-testid="rag-index-panel">
          <section className="rag-index-summary">
            <div className="flex flex-wrap items-center gap-2">
              <ActionStatus announce={false} testId="rag-phase" data-phase={status?.phase ?? 'loading'}
                state={statusResource.status==='error'||status?.phase==='failed'?'error':statusResource.status==='loading'||busy?'pending':'idle'}>
                {status === null ? statusResource.status === 'error' ? '索引状态不可用' : '读取索引状态…' : PHASE_LABELS[status.phase]}
              </ActionStatus>
              {counts === null ? null : <span className="text-ink-muted tabular-nums" data-testid="rag-counts">
                {counts.total.toLocaleString()} 个工作区文件，已索引 {counts.ready.toLocaleString()}，排队 {counts.queued.toLocaleString()}，进行中 {counts.running.toLocaleString()}，失败 {counts.failed.toLocaleString()}
              </span>}
            </div>
        <div className="ml-auto flex items-center gap-1">
          {scope.writable ? <ActionButton
            variant="unstyled"
            aria-label="增量扫描"
            loading={controlIntent?.action === 'scan'}
            loadingLabel="正在提交扫描"
            disabled={revision === null || actionPending}
            onClick={() => void runControl({ action: 'scan' })}
            data-testid="rag-scan"
            className="rag-button rag-open-source"
          >
            <DesktopIcon glyph={Refresh} />
            增量扫描
          </ActionButton> : null}
          {scope.writable ? <ActionButton
            variant="unstyled"
            aria-label="重建"
            loading={controlIntent?.action === 'rebuild'}
            loadingLabel="正在提交重建"
            disabled={revision === null || actionPending}
            onClick={() => void runControl({ action: 'rebuild' })}
            data-testid="rag-rebuild"
            className="rag-button rag-open-source"
          >
            <DesktopIcon glyph={Play} />
            重建
          </ActionButton> : null}
          {scope.writable ? <ActionButton
            variant="unstyled"
            aria-label={status?.phase === 'paused' ? '继续' : '暂停'}
            loading={controlIntent?.action === 'pause' || controlIntent?.action === 'resume'}
            loadingLabel={controlIntent?.action === 'resume' ? '正在提交继续' : '正在提交暂停'}
            disabled={revision === null || actionPending}
            onClick={() => void runControl({ action: status?.phase === 'paused' ? 'resume' : 'pause' })}
            data-testid="rag-toggle-pause"
            className="rag-button rag-open-source"
          >
            <DesktopIcon glyph={Stop} />
            {status?.phase === 'paused' ? '继续' : '暂停'}
          </ActionButton> : null}
        </div>
          </section>
          {statusResource.status === 'error' ? <ErrorBar error={{level: 'page', message: statusResource.error ?? '读取索引状态失败', retry: reloadStatus}} /> : null}
          {controlAction.error === null ? null : <ErrorBar error={{level: 'page', message: controlAction.error}} onDismiss={controlAction.reset} />}
          <KnowledgeJobs client={client} projectId={projectId} />
        <section className="mb-4">
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-ink-muted text-[length:var(--font-meta-size)]">已索引文件</h3>
            <input
              value={fileQuery}
              onChange={(event) => setFileQuery(event.target.value)}
              placeholder="按路径过滤"
              aria-label="按路径过滤索引文件"
              data-testid="rag-file-filter"
              className="ml-auto h-[var(--control-height-compact)] w-40 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 text-ink-primary text-[length:var(--font-micro-size)] placeholder:text-ink-muted"
            />
          </div>
          {filesResource.status === 'error' ? (
            <ErrorBar error={{ level: 'page', message: filesResource.error ?? '读取索引文件失败', retry: reloadFiles }} />
          ) : filesResource.status === 'loading' ? <ActionStatus state="pending">正在读取索引文件…</ActionStatus> : indexedFiles.length === 0 ? (
            <p className="text-ink-muted text-[length:var(--font-micro-size)]" data-testid="rag-no-files">
              暂无已索引文件，选择「增量扫描」添加。
            </p>
          ) : (
            <div role="region" aria-label="已索引文件" tabIndex={0} className="max-w-full overflow-x-auto" data-testid="rag-files-scroll">
              <table className="w-full min-w-[36rem] table-fixed border-collapse text-[length:var(--font-meta-size)]" data-testid="rag-files">
                <thead>
                  <tr className="text-left text-ink-muted text-[length:var(--font-micro-size)]">
                    <th scope="col" className="w-2/5 py-1 pr-3 font-normal">路径</th>
                    <th scope="col" className="w-24 py-1 pr-3 font-normal">类型</th>
                    <th scope="col" className="py-1 pr-3 font-normal">状态</th>
                    <th scope="col" className="w-24 py-1 font-normal">文本</th>
                  </tr>
                </thead>
                <tbody>
                  {indexedFiles.map((file) => (
                    <tr key={file.id} className="border-t-[0.5px] border-line-subtle" data-testid={`rag-file-${file.id}`}>
                      <td title={file.path} className="break-all py-1 pr-3 align-top font-mono text-ink-primary">{file.path}</td>
                      <td className="break-words py-1 pr-3 align-top text-ink-muted">{file.kind}</td>
                      <td className="break-words py-1 pr-3 align-top" data-file-status={file.status}>
                        <span className={file.status === 'failed' ? 'text-[var(--st-bad)]' : file.status === 'ready' ? 'text-[var(--st-ok)]' : 'text-ink-muted'}>
                          {FILE_STATUS_LABELS[file.status]}
                        </span>
                        {file.error === null ? null : <span className="ml-1 text-ink-muted">（{file.error}）</span>}
                      </td>
                      <td className="py-1 align-top text-ink-muted">{file.textIndexed ? '已抽文本' : '未抽文本'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="mb-4">
          <h3 className="mb-2 text-ink-muted text-[length:var(--font-meta-size)]">索引作业</h3>
          {jobsResource.error ? (
            <ErrorBar error={{level: 'page', message: jobsResource.error, retry: reloadJobs}} />
          ) : jobsResource.status === 'loading' ? <ActionStatus state="pending">正在读取索引作业…</ActionStatus> : jobs.length === 0 ? (
            <p className="text-ink-muted text-[length:var(--font-micro-size)]" data-testid="rag-no-jobs">
              还没有索引作业记录。
            </p>
          ) : (
            <ul className="flex flex-col gap-1" data-testid="rag-jobs">
              {jobs.map((job) => (
                <li key={job.id} className="flex items-start gap-2 text-[length:var(--font-meta-size)]" data-testid={`rag-job-${job.id}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="shrink-0 text-ink-muted">{JOB_STATUS_LABELS[job.status]}</span>
                      <span title={job.path} className="min-w-0 flex-1 break-all font-mono text-ink-primary">{job.path}</span>
                    </div>
                    {job.finishedAt === null ? null : <time dateTime={job.finishedAt} className="mt-1 block break-all tabular-nums text-ink-muted text-[length:var(--font-micro-size)]">{job.finishedAt}</time>}
                    <ToolPopover label="查看诊断信息" triggerTestId={`rag-job-diagnostics-toggle-${job.id}`} testId={`rag-job-diagnostics-${job.id}`}>
                      <p className="tabular-nums">索引代次 {job.generation}</p>
                    </ToolPopover>
                  </div>
                  {scope.writable ? <ActionButton
                    variant="unstyled"
                    aria-label="重试"
                    loading={controlIntent?.action === 'retry' && controlIntent.fileId === job.fileId}
                    loadingLabel="正在提交重试"
                    disabled={revision === null || actionPending}
                    onClick={() => void runControl({ action: 'retry', fileId: job.fileId })}
                    data-testid={`rag-job-retry-${job.id}`}
                    className="rag-button rag-open-source"
                  >
                    重试
                  </ActionButton> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 flex items-center gap-2 text-ink-muted text-[length:var(--font-meta-size)]">
            索引设置
            <button
              type="button"
              onClick={() => scope.openSettings()}
              data-testid="rag-open-settings"
              className="rag-button rag-open-source ml-auto"
            >
              <DesktopIcon glyph={Settings2} />
              打开设置中心
            </button>
          </h3>
          {status === null ? null : (
            <dl className="rag-settings-grid" data-testid="rag-settings">
              <dt className="text-ink-muted">文件类型</dt>
              <dd className="text-ink-primary">{status.settings.kinds.join(', ')}</dd>
              <dt className="text-ink-muted">包含路径</dt>
              <dd className="text-ink-primary">{status.settings.include.join(', ')}</dd>
              <dt className="text-ink-muted">排除路径</dt>
              <dd className="text-ink-primary">{status.settings.exclude.join(', ')}</dd>
              <dt className="text-ink-muted">自动监听 / 暂停</dt>
              <dd className="text-ink-primary">
                {status.settings.watch ? '开启' : '关闭'} / {status.settings.paused ? '是' : '否'}
              </dd>
              <dt className="text-ink-muted">嵌入模型配置</dt>
              <dd className="text-ink-primary">{status.settings.embeddingConfigId ?? '未配置'}</dd>
              <dt className="text-ink-muted">工作目录</dt>
              <dd className="min-w-0 truncate text-ink-primary">{status.workspacePath ?? '未绑定'}</dd>
              <dt className="text-ink-muted">最近扫描</dt>
              <dd className="text-ink-primary">{status.lastScanAt ?? '从未'}</dd>
            </dl>
          )}
          {status === null ? null : (
            <ToolPopover label="查看诊断信息" triggerTestId="rag-index-diagnostics" testId="rag-index-diagnostics-popover">
              <dl className="rag-settings-grid py-1">
                <dt className="text-ink-muted">阶段</dt><dd className="font-mono text-ink-primary">{status.phase}</dd>
                <dt className="text-ink-muted">设置修订</dt><dd className="tabular-nums text-ink-primary">{status.settings.revision}</dd>
                <dt className="text-ink-muted">索引代次</dt><dd className="tabular-nums text-ink-primary">{status.generation}</dd>
              </dl>
            </ToolPopover>
          )}
          {status === null ? null : status.error === null ? null : (
            <p role="alert" className="mt-1 text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
              {status.error}
            </p>
          )}
        </section>
        </div>
      ) : (
        <>
          <section className="rag-search-header" aria-label="检索条件">
            <form className="rag-query-form" onSubmit={event => {event.preventDefault(); void runAsk();}}>
              <label className="rag-query-field">
                <DesktopIcon glyph={Search} className="shrink-0 text-ink-muted" />
                <span className="sr-only">向项目资料提问</span>
                <input ref={queryRef} type="search" value={query} onChange={event => {
                  search.invalidate();
                  setQuery(event.target.value);
                }}
                  onCompositionStart={() => {ime.onCompositionStart(); search.invalidate(); setComposing(true);}}
                  onCompositionEnd={event => {
                    ime.onCompositionEnd();
                    search.invalidate();
                    setQuery(event.currentTarget.value);
                    setComposing(false);
                  }}
                  onKeyDown={event => {if (event.key === 'Enter' && ime.shouldIgnoreKeyDown(event)) event.preventDefault();}}
                  placeholder="输入问题、关键词或原文片段" data-testid="rag-query" />
              </label>
              <ActionButton variant="unstyled" type="submit" aria-label="提问" disabled={!query.trim() || composing || asking || literature.assistant.pending}
                loading={asking || literature.assistant.pending} loadingLabel={searching ? '检索中' : '正在移交助手'}
                data-testid="rag-ask" className="rag-search-button" title="检索证据并在助手中回答">提问</ActionButton>
            </form>
            <div className="rag-search-options">
              <ActionButton variant="unstyled" aria-label="检索证据" disabled={!query.trim() || composing || searching || asking} loading={searching && !asking} loadingLabel="检索中"
                onClick={() => {void runSearch();}} data-testid="rag-search" className="rag-button"><DesktopIcon glyph={Search} />检索证据</ActionButton>
              <ActionStatus state={asking || literature.assistant.pending ? 'pending' : 'idle'} icon={null}
                className="text-ink-muted" testId="rag-ask-status">
                {asking || literature.assistant.pending ? searching ? '正在检索证据…' : '正在移交助手…' : null}
              </ActionStatus>
              <ToolPopover label="检索选项" triggerTestId="rag-search-options" testId="rag-search-options-popover">
                <SegmentedControl ariaLabel="排序方式" value={rerank} disabled={searching || asking} onChange={setRerank}
                  options={[{value: 'semantic', label: '语义精排'}, {value: 'none', label: '关键词与语义融合'}]}/>
                <p className="mt-2 text-ink-muted">检索范围：项目文献、笔记与工作区文件</p>
              </ToolPopover>
            </div>
            <ActionStatus className="rag-availability text-ink-muted" testId="rag-availability"
              state={statusResource.error ? 'error' : status === null || busy ? 'pending' : 'idle'}>
              {statusResource.error ? '工作区文件索引状态读取失败，可在管理索引中重试。'
                : status === null ? '正在读取工作区文件可用性…'
                  : status.phase === 'unavailable' ? '未绑定工作目录，可检索已收录的文献与笔记。'
                    : `工作区文件可检索 ${status.counts.ready.toLocaleString()} 个${busy ? '，索引处理中' : status.counts.failed > 0 ? `，${status.counts.failed.toLocaleString()} 个失败` : ''}`}
            </ActionStatus>
            <FeedbackMotion>{literature.assistant.error ? <ActionStatus state="error" className="rag-feedback text-[var(--st-bad)]" testId="rag-ask-error">{literature.assistant.error}</ActionStatus> : null}</FeedbackMotion>
            {result?.degradation.length ? <ActionStatus state="idle" role="status" className="rag-feedback" testId="rag-degraded" icon={<DesktopIcon glyph={AlertCircle} className="ui-icon-first-line" />}>
              部分检索能力未完成，请结合来源核验结果。<DetailsMotion><summary>查看原因</summary>{result.degradation.join('、')}</DetailsMotion>
            </ActionStatus> : null}
            <FeedbackMotion>{searchError === null ? null : <ActionStatus state="error" className="rag-feedback text-[var(--st-bad)]" testId="rag-search-error">{searchError}</ActionStatus>}</FeedbackMotion>
            {literature.action.pending ? <ActionStatus state="pending" className="rag-feedback">正在写入资料…</ActionStatus> : null}
            {note === null && literature.action.error === null ? null : <ActionStatus state={literature.action.error === null ? 'success' : 'error'} className="rag-feedback" testId="rag-note">
              {literature.action.error ?? note}
            </ActionStatus>}
            <FeedbackMotion>{hitCopy.error ? <ActionStatus state="error" className="rag-feedback text-[var(--st-bad)]">{hitCopy.error}</ActionStatus> : null}</FeedbackMotion>
          </section>

          <div className="rag-results-layout" data-has-evidence={Boolean(result?.displayHits.length)}>
          <section className="rag-body rag-results" aria-label="检索结果" aria-busy={searching} data-testid="rag-results">
            {!viewSelected ? null : result === null ? (
              searching ? <EmptyState tone="loading" icon={Loader} title="正在查找相关内容…" testId="rag-search-empty" /> : null
            ) : <>
              <div className="rag-results-heading">
                <ActionStatus state="success" className="min-w-0 break-words"><strong><AnimatedCount value={result.displayHits.length}/> 条结果</strong><span className="ml-2 text-ink-muted">“{result.query}”</span></ActionStatus>
                <ToolPopover label="检索详情" triggerTestId="rag-result-details" testId="rag-result-details-popover">
                  <div className="text-ink-muted" data-testid="rag-search-meta">
                    <p>科研检索 {result.rounds.length} 轮，原文命中 {result.hits.length} 条，其他资料 {result.legacy?.hits.length ?? 0} 条</p>
                    <p>来源版本已核对；科学支持关系仍需核验。</p>
                    <p>用时 {Math.round(result.elapsedMs)} ms</p>
                  </div>
                </ToolPopover>
              </div>
              {result.displayHits.length === 0 ? <EmptyState compact icon={Search} title="没有找到相关内容"
                action={{label: '修改查询', onClick: () => queryRef.current?.focus()}} testId="rag-no-hits" /> : (
                <ol className="rag-hit-list" data-testid="rag-hits">
                  {result.displayHits.map((hit, index) => {
                    const expanded = expandedHits.has(hit.chunkId);
                    const longContent = hit.content.length > 300 || hit.content.split('\n').length > 5;
                    return <li key={hit.chunkId} className="rag-hit" data-testid={`rag-hit-${hit.chunkId}`} tabIndex={-1}
                      ref={element => {if (element) hitRefs.current.set(hit.chunkId, element); else hitRefs.current.delete(hit.chunkId);}}>
                      <div className="rag-hit-title">
                        <span className="rag-hit-number" aria-hidden="true">{index + 1}</span>
                        <h3>{hit.title}</h3>
                      </div>
                      <div className="rag-hit-source"><span>{sourceLabel(hit)}</span>{hit.locator ? <span>{hit.locator.replace(/^page:(\d+)$/u, '第 $1 页')}</span> : null}</div>
                      <div className={`rag-hit-content${longContent && !expanded ? ' is-collapsed' : ''}`} data-testid={`rag-hit-content-${hit.chunkId}`}>
                        <LazyBoundary fallback={<p>{hit.content}</p>}><ScientificMarkdown text={hit.content} /></LazyBoundary>
                      </div>
                      {longContent ? <button type="button" className="rag-expand" aria-expanded={expanded} onClick={() => setExpandedHits(current => {
                        const next = new Set(current); if (next.has(hit.chunkId)) next.delete(hit.chunkId); else next.add(hit.chunkId); return next;
                      })}>{expanded ? '收起原文' : '展开原文'}</button> : null}
                      <footer className="rag-hit-actions">
                        {(hit.sourceType === 'scientific' && hit.locator !== null) || ['document:', 'library:', 'project-index:'].some(prefix => hit.documentId.startsWith(prefix)) ? <button type="button" onClick={() => openHit(hit)} data-testid={`rag-hit-open-${hit.chunkId}`} className="rag-button rag-open-source">
                          <DesktopIcon glyph={Export} />{hit.documentId.startsWith('project-index:') ? '打开来源文件' : hit.documentId.startsWith('library:') ? '查看文献信息' : '在阅读器里定位'}
                        </button> : <span className="rag-source-unavailable">此来源暂无可定位原文</span>}
                        <ActionButton variant="unstyled" onClick={() => {hitCopy.copy(hit.content); setCopiedChunkId(hit.chunkId);}}
                          data-testid={`rag-hit-copy-${hit.chunkId}`} className="rag-button">
                          <CopyFeedbackIcon copied={hitCopy.copied && copiedChunkId === hit.chunkId}/>
                          {hitCopy.copied && copiedChunkId === hit.chunkId ? '已复制' : '复制'}
                        </ActionButton>
                        {scope.writable ? <ActionButton variant="unstyled" disabled={literature.action.pending || hit.sourceType === 'scientific'} title={hit.sourceType === 'scientific' ? '请从阅读器核验原文后存为证据' : undefined} onClick={() => captureHit(hit)}
                          data-testid={`rag-hit-capture-${hit.chunkId}`} className="rag-button"><DesktopIcon glyph={Flask} />存为证据</ActionButton> : null}
                        {scope.writable ? <ActionButton variant="unstyled" disabled={literature.action.pending} onClick={() => saveHitAsNote(hit)}
                          data-testid={`rag-hit-save-${hit.chunkId}`} className="rag-button"><DesktopIcon glyph={Bookmark} />写入知识库</ActionButton> : null}
                      </footer>
                      <DetailsMotion className="rag-hit-ranking" data-reading-detail={`ranking:${hit.chunkId}`}><summary>匹配依据</summary>
                        <span>融合分数 {hit.rrfScore.toFixed(4)}</span>
                        {hit.keywordRank === null ? null : <span>关键词第 {hit.keywordRank} 名</span>}
                        {hit.vectorRank === null ? null : <span>语义第 {hit.vectorRank} 名</span>}
                      </DetailsMotion>
                    </li>;
                  })}
                </ol>
              )}
            </>}
          </section>
          {result?.displayHits.length ? <RagEvidenceSidebar hits={result.displayHits} selectedId={selectedHitId} onSelect={hit => {
            setSelectedHitId(hit.chunkId);
            const element = hitRefs.current.get(hit.chunkId);
            element?.scrollIntoView({block: 'start'});
            element?.focus({preventScroll: true});
          }}/> : null}
          </div>
        </>
      )}</FeedbackMotion>
    </div></ReadingViewBoundary>
  );
}
