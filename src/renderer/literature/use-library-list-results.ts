import {useDeferredValue, useMemo} from 'react';
import {libraryItemTitle} from './format';
import {libraryAvailability, type LibraryStatusGroup} from './library-availability';
import type {LibrarySortOrder} from './LibraryToolbar';
import type {LiteratureStore} from './use-literature-store';

const EMPTY_IDS: ReadonlySet<string> = new Set();

export function useLibraryListResults(literature: LiteratureStore, entryType: string | null,
  sort: LibrarySortOrder, statusGroup: LibraryStatusGroup, hiddenIds: ReadonlySet<string>) {
  const snapshot = useMemo(() => ({items: literature.items, projectId: literature.projectId, client: literature.client}),
    [literature.items, literature.projectId, literature.client]);
  const deferred = useDeferredValue(snapshot);
  const deferredItems = deferred.projectId === snapshot.projectId && deferred.client === snapshot.client
    ? deferred.items : snapshot.items;
  const baseItems = useMemo(() => deferredItems.filter(item => entryType === null || item.bibliography.entryType === entryType)
    .sort((left, right) => sort === 'year' ? (right.metadata.publishedYear ?? 0) - (left.metadata.publishedYear ?? 0)
      : sort === 'title' ? libraryItemTitle(left).localeCompare(libraryItemTitle(right), 'zh-CN')
        : right.updatedAt.localeCompare(left.updatedAt)), [deferredItems, entryType, sort]);
  const requestedIds = useMemo(() => {
    const ids = new Set<string>();
    if (!literature.parsingDocumentIds?.size) return EMPTY_IDS;
    for (const receipt of literature.documentStatuses?.values() ?? []) {
      if (receipt.documents.some(document => literature.parsingDocumentIds.has(document.id))) ids.add(receipt.libraryItemId);
    }
    for (const document of literature.documents ?? []) {
      if (literature.parsingDocumentIds.has(document.id)) ids.add(document.libraryItemId);
    }
    return ids;
  }, [literature.documentStatuses, literature.parsingDocumentIds, literature.documents]);
  const availability = useMemo(() => new Map(baseItems.map(item => [item.id,
    libraryAvailability(item, literature.documentStatuses?.get(item.id), undefined, requestedIds.has(item.id))])),
  [baseItems, literature.documentStatuses, requestedIds]);
  const statusCounts = useMemo(() => {
    const counts = {all: 0, processing: 0, ready: 0, attention: 0};
    for (const item of baseItems) {
      if (hiddenIds.has(item.id)) continue;
      counts.all++;
      const group = availability.get(item.id)?.group;
      if (group !== undefined && group !== 'all') counts[group]++;
    }
    return counts;
  }, [baseItems, availability, hiddenIds]);
  const items = useMemo(() => statusGroup === 'all' && hiddenIds.size === 0 ? baseItems
    : baseItems.filter(item => !hiddenIds.has(item.id) &&
      (statusGroup === 'all' || availability.get(item.id)?.group === statusGroup)),
  [baseItems, hiddenIds, statusGroup, availability]);
  return {items, statusCounts, requestedIds};
}
