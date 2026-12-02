import {useEffect, useMemo, useReducer} from 'react';
import type {ResearchLibraryItem} from '../../shared/types';
import type {ListScope} from './use-library-keyboard-nav';

const empty: ReadonlySet<string> = new Set();
type Selection = {scope: ListScope; key: string; selecting: boolean; ids: ReadonlySet<string>};
type Action =
  | {type: 'sync' | 'toggle'; scope: ListScope; key: string}
  | {type: 'prune'; scope: ListScope; key: string; listed: ReadonlySet<string>; hidden: ReadonlySet<string>}
  | {type: 'check'; scope: ListScope; key: string; id: string; checked: boolean}
  | {type: 'replace'; scope: ListScope; key: string; ids: ReadonlySet<string>};

function reducer(previous: Selection, action: Action): Selection {
  const {scope, key} = action;
  const current = previous.scope === scope && previous.key === key
    ? previous : {scope, key, selecting: previous.scope === scope && previous.selecting, ids: empty};
  switch (action.type) {
    case 'sync': return current;
    case 'toggle': return {...current, ids: empty, selecting: !current.selecting};
    case 'replace': return {...current, ids: action.ids};
    case 'prune': {
      const ids = new Set([...current.ids].filter(id => action.listed.has(id) && !action.hidden.has(id)));
      return ids.size === current.ids.size ? current : {...current, ids};
    }
    case 'check': {
      const ids = new Set(current.ids);
      if (action.checked) ids.add(action.id);
      else ids.delete(action.id);
      return {...current, ids};
    }
  }
}

export function useLibraryBatchSelection(scope: ListScope, key: string, listed: readonly ResearchLibraryItem[],
  visible: readonly ResearchLibraryItem[], hidden: ReadonlySet<string>) {
  const [selection, dispatch] = useReducer(reducer, {scope, key, selecting: false, ids: empty});
  const checkedIds = selection.scope === scope && selection.key === key ? selection.ids : empty;
  useEffect(() => {
    dispatch({type: 'sync', scope, key});
  }, [scope, key]);
  useEffect(() => {
    dispatch({type: 'prune', scope, key, listed: new Set(listed.map(item => item.id)), hidden});
  }, [scope, key, listed, hidden]);
  return {
    checkedIds,
    selecting: selection.scope === scope && selection.selecting,
    checkedItems: useMemo(() => {
      if (checkedIds.size === 0) return [];
      // List painting may be deferred. Commands must use the current records so
      // changed citation identities invalidate pending exports immediately.
      const currentItems = new Map(listed.map(item => [item.id, item]));
      return visible.flatMap(item => {
        const current = currentItems.get(item.id);
        return checkedIds.has(item.id) && current !== undefined ? [current] : [];
      });
    }, [visible, checkedIds, listed]),
    toggleSelection: () => dispatch({type: 'toggle', scope, key}),
    setChecked: (id: string, checked: boolean) => dispatch({type: 'check', scope, key, id, checked}),
    selectAll: (ids: string[]) => dispatch({type: 'replace', scope, key, ids: new Set(ids)}),
    clearSelection: () => dispatch({type: 'replace', scope, key, ids: empty})
  };
}
