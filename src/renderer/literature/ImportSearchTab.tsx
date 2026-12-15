import {useState} from 'react';
import {RestoreCandidateDialog} from './RestoreCandidateDialog';
import {DesktopIcon} from '../shared/DesktopIcon';
import type {ImportDialogController} from './use-import-dialog-controller';
import {Search} from 'reicon-react/icons/Search';
import {ActionButton} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import {fieldClass, labelClass} from './import-dialog-fields';
import type {LiteratureSearchSource} from './library-store';
import {LiteratureCandidateReview} from './LiteratureCandidateReview';
/** General search defaults; collection-scoped sources are configured in plans and monitors. */
const SEARCH_SOURCES: LiteratureSearchSource[] = [
  'openalex',
  'crossref',
  'semantic_scholar',
  'arxiv',
  'pubmed',
  'europe_pmc'
];

type Props = Pick<ImportDialogController, 'searchQuery' | 'setSearchQuery' | 'searchHits' | 'setSearchHits' | 'searchResult' | 'setSearchResult' | 'searchError' | 'setSearchError' | 'arxivId' | 'writable' | 'props' | 'run' | 'perform' | 'pending' | 'operation' | 'busy'>;

export function ImportSearchTab({
    searchQuery, setSearchQuery, searchHits, setSearchHits, searchResult, setSearchResult,
    searchError, setSearchError, arxivId, writable, props, run,
    perform, pending, operation,
    busy,
}: Props): React.JSX.Element {
  const [restore, setRestore] = useState<(typeof searchHits)[number] | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const [accepted, setAccepted] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const add = (id: string, linkedId?: string): void => {
    if (!searchResult) return;
    void run(async () => {
      const result = linkedId ? {ok: true as const, libraryItemId: linkedId, duplicateCount: 1, createdCount: 0} : await props.addCandidate(searchResult.searchId, id);
      if (result.ok) setAccepted(current => new Map(current).set(id, result.libraryItemId));
      else if (result.archivedItemId) {
        const matchedLibraryItemId = result.archivedItemId;
        setRestored(current => new Set([...current].filter(candidateId => candidateId !== id)));
        setSearchHits(searchHits.map(candidate => candidate.candidateId === id
          ? {...candidate, archived: true, matchedLibraryItemId} : candidate));
      }
      return result;
    });
  };
  return (<div className="flex flex-col gap-2" data-testid="literature-import-panel-search">
      <label className={labelClass} htmlFor="literature-import-search">
        关键词或 arXiv 链接
      </label>
      <div className="flex gap-2">
        <input
          id="literature-import-search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          className={fieldClass}
          data-testid="literature-import-search"
        />
        <ActionButton
          variant="primary"
          disabled={searchQuery.trim().length === 0 || pending}
          loading={operation === 'search'}
          loadingLabel="正在检索…"
          onClick={() => {
            const query = arxivId ?? searchQuery.trim();
            const sources: LiteratureSearchSource[] = arxivId === null ? SEARCH_SOURCES : ['arxiv'];
            if (busy.current !== null) return;
            setRestored(new Set()); setAccepted(new Map()); setSearchError(null);
            setSearchResult(null);
            setSearchHits([]);
            void perform('search', () => props.searchLiterature(query, sources, 10), result => {
                if (result.ok) {
                  setSearchHits(result.result.candidates);
                  setSearchResult(result.result);
                  return;
                }
                setSearchHits([]);
                setSearchError(result.message);
              });
          }}
          data-testid="literature-import-search-submit"
        >
          <DesktopIcon glyph={Search} />检索
        </ActionButton>
      </div>
      {arxivId === null ? null : (
        <p className="text-ink-muted text-[length:var(--font-micro-size)]">
          识别为 arXiv id <span className="font-mono">{arxivId}</span>，只在 arXiv 上检索。
        </p>
      )}
      <FeedbackMotion>{searchError === null ? null : (
        <ActionStatus state="error" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
          {searchError}
        </ActionStatus>
      )}</FeedbackMotion>
      <FeedbackMotion>{searchResult === null ? null : (
        <ActionStatus state={searchResult.status === 'failed' ? 'error' : searchResult.status === 'partial' ? 'idle' : 'success'}
          role="status" className="text-ink-muted tabular-nums text-[length:var(--font-micro-size)]">
          {searchResult.status === 'failed' ? '检索失败，请稍后重试。' : searchResult.status === 'partial' ? '部分来源未完成，以下为可用结果。' : `找到 ${searchResult.total} 篇候选，尚未加入文献库。`}
          {searchResult.warnings.join(' ')}
        </ActionStatus>
      )}</FeedbackMotion>
      {searchHits.length === 0 ? null : (
        <ul className="flex flex-col pe-1" aria-label="检索结果" tabIndex={0}>
          {searchHits.map(candidate => {
            const {candidateId, archived, matchedLibraryItemId} = candidate;
            const known = accepted.has(candidateId) || (!archived && matchedLibraryItemId !== null &&
              (props.projectId === null || props.libraryIds?.includes(matchedLibraryItemId)));
            const recover = archived && !restored.has(candidateId);
            const itemId = accepted.get(candidateId) ?? matchedLibraryItemId;
            const open = known && itemId && props.onOpenItem;
            return <LiteratureCandidateReview key={candidateId} candidate={candidate}
              pending={pending || !searchResult || (known ? !open : !writable || (recover && !matchedLibraryItemId))}
              actionLabel={known ? open ? '打开' : '已收录' : recover ? props.projectId ? '恢复并加入' : '恢复文献' :
                archived ? '重试关联' : undefined}
              onAdd={() => {
                if (open) open(itemId);
                else if (recover) setRestore(candidate);
                else add(candidateId);
              }}/>;
          })}
        </ul>
      )}
      {restore && <RestoreCandidateDialog client={props.client} candidate={restore} projectId={props.projectId}
        writable={writable} onCancel={() => setRestore(null)} onRestored={linked => {
          setRestore(null); setRestored(current => new Set(current).add(restore.candidateId));
          add(restore.candidateId, linked ? restore.matchedLibraryItemId! : undefined);
        }}/>}
    </div>);
}
