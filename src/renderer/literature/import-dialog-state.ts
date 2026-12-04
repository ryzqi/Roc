import {useCallback, useReducer, type SetStateAction} from 'react';
import type {LiteratureSearchResult, LiteratureCandidate} from '../../shared/schemas/literature-import';
import type {ResearchBibliographyFormat} from '../../shared/types';

type Drafts = {
  document: {documentPaths: string[]; documentTarget: 'new-item' | 'library-item'; documentMetadataMode: 'automatic' | 'provided'; documentTitle: string; documentKeyOverride: string | null; activeBatchId: string | null;};
  doi: {doiInput: string;};
  bibliography: {bibliographyFormat: ResearchBibliographyFormat; bibliographyPath: string | null;};
  manual: {manualTitle: string; manualAuthors: string; manualYear: string; manualDoi: string; manualUrl: string; manualAbstract: string; manualKey: string;};
  search: {searchQuery: string; searchHits: LiteratureCandidate[]; searchResult: LiteratureSearchResult | null; searchError: string | null;};
};

const initialDrafts: Drafts = {
  document: {documentPaths: [], documentTarget: 'new-item', documentMetadataMode: 'automatic', documentTitle: '', documentKeyOverride: null, activeBatchId: null},
  doi: {doiInput: ''},
  bibliography: {bibliographyFormat: 'bibtex', bibliographyPath: null},
  manual: {manualTitle: '', manualAuthors: '', manualYear: '', manualDoi: '', manualUrl: '', manualAbstract: '', manualKey: ''},
  search: {searchQuery: '', searchHits: [], searchResult: null, searchError: null},
};

type DraftAction = {
  [Tab in keyof Drafts]: {type: Tab; patch: Partial<Drafts[Tab]>}
}[keyof Drafts] | {type: 'reset'; target: Drafts['document']['documentTarget']}
  | {type: 'document-metadata-mode'; value: SetStateAction<Drafts['document']['documentMetadataMode']>};

function reducer(state: Drafts, action: DraftAction): Drafts {
  if (action.type === 'document-metadata-mode') {
    const documentMetadataMode = typeof action.value === 'function'
      ? action.value(state.document.documentMetadataMode) : action.value;
    return {...state, document: {...state.document, documentMetadataMode}};
  }
  if (action.type === 'reset') {
    return {
      ...initialDrafts,
      bibliography: {...initialDrafts.bibliography, bibliographyFormat: state.bibliography.bibliographyFormat},
      document: {...initialDrafts.document, documentTarget: action.target}
    };
  }
  return {...state, [action.type]: {...state[action.type], ...action.patch}};
}

export function useImportDialogDrafts() {
  const [drafts, dispatch] = useReducer(reducer, initialDrafts);
  const resetDrafts = useCallback((target: Drafts['document']['documentTarget']) => dispatch({type: 'reset', target}), []);
  return {
    ...drafts.document, ...drafts.doi, ...drafts.bibliography, ...drafts.manual, ...drafts.search, resetDrafts,
    setDocumentPaths: (documentPaths: string[]) => dispatch({type: 'document', patch: {documentPaths}}),
    setActiveBatchId: (activeBatchId: string | null) => dispatch({type: 'document', patch: {activeBatchId}}),
    setDocumentTarget: (documentTarget: 'new-item' | 'library-item') => dispatch({type: 'document', patch: {documentTarget}}),
    setDocumentMetadataMode: (value: SetStateAction<Drafts['document']['documentMetadataMode']>) => dispatch({type: 'document-metadata-mode', value}),
    setDocumentTitle: (documentTitle: string) => dispatch({type: 'document', patch: {documentTitle}}),
    setDocumentKeyOverride: (documentKeyOverride: string | null) => dispatch({type: 'document', patch: {documentKeyOverride}}),
    setDoiInput: (doiInput: string) => dispatch({type: 'doi', patch: {doiInput}}),
    setBibliographyFormat: (bibliographyFormat: ResearchBibliographyFormat) => dispatch({type: 'bibliography', patch: {bibliographyFormat}}),
    setBibliographyPath: (bibliographyPath: string | null) => dispatch({type: 'bibliography', patch: {bibliographyPath}}),
    setManualTitle: (manualTitle: string) => dispatch({type: 'manual', patch: {manualTitle}}),
    setManualAuthors: (manualAuthors: string) => dispatch({type: 'manual', patch: {manualAuthors}}),
    setManualYear: (manualYear: string) => dispatch({type: 'manual', patch: {manualYear}}),
    setManualDoi: (manualDoi: string) => dispatch({type: 'manual', patch: {manualDoi}}),
    setManualUrl: (manualUrl: string) => dispatch({type: 'manual', patch: {manualUrl}}),
    setManualAbstract: (manualAbstract: string) => dispatch({type: 'manual', patch: {manualAbstract}}),
    setManualKey: (manualKey: string) => dispatch({type: 'manual', patch: {manualKey}}),
    setSearchQuery: (searchQuery: string) => dispatch({type: 'search', patch: {searchQuery}}),
    setSearchHits: (searchHits: LiteratureCandidate[]) => dispatch({type: 'search', patch: {searchHits}}),
    setSearchResult: (searchResult: LiteratureSearchResult | null) => dispatch({type: 'search', patch: {searchResult}}),
    setSearchError: (searchError: string | null) => dispatch({type: 'search', patch: {searchError}}),
  };
}
