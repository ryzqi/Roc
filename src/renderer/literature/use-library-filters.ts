import {useState} from 'react';
import type {LibrarySortOrder} from './LibraryToolbar';
import type {LibraryStatusGroup} from './library-availability';
import type {ListScope} from './use-library-keyboard-nav';

export function useLibraryFilters(scope: ListScope) {
  const [sort, setSort] = useState<LibrarySortOrder>('updated');
  const [statusFilter, setStatusFilter] = useState<{scope: ListScope; value: LibraryStatusGroup}>({scope, value: 'all'});
  const statusGroup = statusFilter.scope === scope ? statusFilter.value : 'all';
  const setStatusGroup = (value: LibraryStatusGroup): void => setStatusFilter({scope, value});
  const [filtersOpen, setFiltersOpen] = useState(false);
  return {sort, setSort, statusGroup, setStatusGroup, filtersOpen, setFiltersOpen};
}
