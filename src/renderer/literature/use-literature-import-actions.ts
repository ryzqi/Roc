import { useCallback, useMemo, useRef } from 'react';
import type { LiteratureImportResult, LiteratureSearchInput, LiteratureSearchResult, LiteratureSearchProgress } from '../../shared/schemas/literature-import';
import type { LiteratureImportOutcome, LiteratureStore } from './use-literature-store';
import type { LiteratureSearchSource } from './library-store';

type CandidateImportOutcome = LiteratureImportOutcome & {archivedItemId?: string};

/**
 * The two import actions that need the IPC surface rather than the store.
 *
 * Splitting them out of the hub keeps the store free of raw `files.*` calls: the
 * store owns library/document writes, while picking a path in a **native dialog**
 * is a different concern (it can be cancelled, and a cancellation is not an
 * error — the P2 lesson about `selectFromDialog` returning `null` vs `{ok:false}`).
 */

export type LiteratureImportActions = {
  /** Native picker; resolves `null` on cancellation, throws a failure for the dialog to display. */
  pickFile: () => Promise<string | null>;
  pickFiles: () => Promise<string[]>;
  /** `research.literature.search`, normalized so the dialog never sees `{ok:false}`. */
  searchLiterature: (
    query: string,
    sources: LiteratureSearchSource[],
    limit: number,
    filters?: Pick<LiteratureSearchInput, 'yearFrom' | 'yearTo' | 'dateFrom' | 'dateTo' | 'collections'>,
    options?: {paginated?: boolean; onProgress?: (progress: LiteratureSearchProgress) => void}
  ) => Promise<{ ok: true; result: LiteratureSearchResult } | { ok: false; message: string }>;
  readSearch: (searchId: string, offset: number, limit: number) => Promise<{ok: true; result: LiteratureSearchResult} | {ok: false; message: string}>;
  addCandidates: (searchId: string, candidateIds: string[]) => Promise<{ ok: true; result: LiteratureImportResult } | { ok: false; message: string }>;
  addCandidate: (searchId: string, candidateId: string) => Promise<CandidateImportOutcome>;
};

export function useLiteratureImportActions({ store }: { store: LiteratureStore }): LiteratureImportActions {
  const client = store.client;
  const { projectId, reload } = store;
  const requests = useRef(new Map<string, string>());

  const pickFiles = useCallback(async (): Promise<string[]> => {
    const result = await client.api.files.selectFromDialog();
    if (!result.ok) throw new Error(result.error.message);
    return result.data?.filePaths ?? [];
  }, [client]);

  const pickFile = useCallback(async (): Promise<string | null> => (await pickFiles())[0] ?? null, [pickFiles]);

  const searchLiterature = useCallback(
    async (query: string, sources: LiteratureSearchSource[], limit: number, filters?: Pick<LiteratureSearchInput, 'yearFrom' | 'yearTo' | 'dateFrom' | 'dateTo' | 'collections'>,
      options?: {paginated?: boolean; onProgress?: (progress: LiteratureSearchProgress) => void}) => {
      const requestId = crypto.randomUUID();
      const unsubscribe = options?.onProgress === undefined ? undefined : client.api.research.onLiteratureSearchProgress(progress => {
        if (progress.requestId === requestId && progress.projectId === projectId) options.onProgress?.(progress);
      });
      try {
        const result = await client.api.research.searchLiterature({ query, sources, limit, maxPages: 1, projectId, ...filters,
          ...(options?.paginated ? {pageSize: limit, requestId} : {}) });
        if (!result.ok) return { ok: false as const, message: result.error.message };
        return { ok: true as const, result: result.data };
      } finally {
        unsubscribe?.();
      }
    },
    [client, projectId]
  );

  const readSearch = useCallback(async (searchId: string, offset: number, limit: number) => {
    const result = await client.api.research.readLiteratureSearch({searchId, offset, limit, projectId});
    if (!result.ok) return {ok: false as const, message: result.error.message};
    return {ok: true as const, result: result.data};
  }, [client, projectId]);

  const addCandidates = useCallback(async (searchId: string, candidateIds: string[]) => {
    const ids = [...new Set(candidateIds)];
    const key = JSON.stringify([projectId, searchId, ids]);
    let requestId = requests.current.get(key);
    if (requestId === undefined) { requestId = crypto.randomUUID(); requests.current.set(key, requestId); }
    const response = await client.api.research.addLiterature({ projectId, requestId,
      destination: projectId === null ? 'library_only' : 'current_project', ingestionPolicy: 'fulltext_auto',
      entries: ids.map(candidateId => ({ kind: 'candidate' as const, searchId, candidateId })) });
    if (!response.ok) return { ok: false as const, message: response.error.message };
    reload();
    // Only observed terminal receipts end this intent; unknown failures retain its id.
    // A late caller sharing an old id must not release a newer intent's request.
    if (response.data.status !== 'queued' && response.data.status !== 'running' && requests.current.get(key) === requestId) {
      requests.current.delete(key);
    }
    return { ok: true as const, result: response.data };
  }, [client, projectId, reload]);

  const addCandidate = useCallback(async (searchId: string, candidateId: string): Promise<CandidateImportOutcome> => {
    const response = await addCandidates(searchId, [candidateId]);
    if (!response.ok) return response;
    const { counts } = response.result;
    const item = response.result.items.find(entry => entry.inputPositions.includes(0));
    if (item?.disposition === 'skipped_archived' && item.libraryItemId) {
      return {ok: false, archivedItemId: item.libraryItemId, message: '文献已归档，请先确认恢复。'};
    }
    if (counts.failed + counts.cancelled + counts.skippedArchived + counts.notProcessed > 0) {
      return { ok: false, message: counts.skippedArchived > 0 ? '文献已归档，请先在文献库恢复后再加入。' : '元数据导入未完成，请查看导入结果。' };
    }
    if (!item?.libraryItemId || !['created', 'linked', 'already_present'].includes(item.disposition)) {
      return {ok: false, message: '尚未确认收录结果，请核对文献库后重试。'};
    }
    return {ok: true, libraryItemId: item.libraryItemId, createdCount: counts.created + counts.linked, duplicateCount: counts.alreadyPresent};
  }, [addCandidates]);

  return useMemo(
    () => ({ pickFile, pickFiles, searchLiterature, readSearch, addCandidate, addCandidates }),
    [pickFile, pickFiles, searchLiterature, readSearch, addCandidate, addCandidates]
  );
}
