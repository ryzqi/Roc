import type { FileNameSearchResult, FileSearchResult } from '../../shared/types';
import type { IpcLikeResult } from '../app/loaded-state';
import type { RocClient } from '../shared/roc-client';
import { useDebouncedValue } from '../app/use-debounced-value';
import { useAsyncResource } from '../app/use-async-resource';
import { searchFileContents, searchFileNames } from './workspace-store';

/**
 * File search (P3/T3.4).
 *
 * `files.searchByName` and `files.search` are **different** backend queries, and
 * the plan gives them different entry points:
 *
 *   - the sidebar's file tab searches names (`useFileNameSearch`)
 *   - ⌘K searches both and shows the results as two groups (`useFileSearchGroups`)
 *
 * Both share the same debounce-and-drop-stale discipline: when a query is typed
 * quickly, an earlier response must not overwrite a later one.
 */

const FILE_SEARCH_DEBOUNCE_MS = 180;

export type QueryState<Result> = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: Result | null;
  error: string | null;
  reload: () => void;
};

/** Debounce the request, but retire the previous matches as soon as the user types. */
function useDebouncedQuery<Result>(
  key: string | null,
  query: string,
  run: (query: string) => Promise<IpcLikeResult<Result>>
): QueryState<Result> {
  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, FILE_SEARCH_DEBOUNCE_MS);
  const enabled = key !== null && trimmed.length > 0;
  const waiting = enabled && trimmed !== debounced;
  const resource = useAsyncResource(
    enabled && !waiting ? JSON.stringify([key, trimmed]) : null,
    () => run(trimmed),
    { label: '搜索文件' }
  );
  return waiting ? { ...resource, status: 'loading' } : resource;
}

/** Sidebar file tab: name-only search. */
export function useFileNameSearch(client: RocClient, key: string | null, query: string): QueryState<FileNameSearchResult> {
  return useDebouncedQuery(key, query, value => searchFileNames(client, value));
}

export type FileSearchGroups = {
  names: FileNameSearchResult | null;
  contents: FileSearchResult | null;
  namesError: string | null;
  contentsError: string | null;
  loading: boolean;
};

/**
 * ⌘K file group: both queries at once.
 *
 * The two calls are independent — one failing must not blank the other, which is
 * the palette's "each group degrades on its own" rule.
 */
export function useFileSearchGroups(client: RocClient, key: string | null, query: string): FileSearchGroups {
  const names = useFileNameSearch(client, key, query);
  const contents = useDebouncedQuery(key, query, value => searchFileContents(client, value));

  return {
    names: names.data,
    contents: contents.data,
    namesError: names.error,
    contentsError: contents.error,
    loading: names.status === 'loading' || contents.status === 'loading'
  };
}
