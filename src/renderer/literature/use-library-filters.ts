import {useEffect, useState} from 'react';
import type {LibrarySortOrder} from './LibraryToolbar';
import type {LibraryStatusGroup} from './library-availability';
import type {ListScope} from './use-library-keyboard-nav';

export function useLibraryFilters(query: string, scope: ListScope) {
  const [searchDraft, setSearchDraft] = useState(query);
  const [sort, setSort] = useState<LibrarySortOrder>('updated');
  const [statusFilter, setStatusFilter] = useState<{scope: ListScope; value: LibraryStatusGroup}>({scope, value: 'all'});
  const statusGroup = statusFilter.scope === scope ? statusFilter.value : 'all';
  const setStatusGroup = (value: LibraryStatusGroup): void => setStatusFilter({scope, value});
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => setSearchDraft(query), [query]);
  return {searchDraft, setSearchDraft, sort, setSort, statusGroup, setStatusGroup, filtersOpen, setFiltersOpen};
}
