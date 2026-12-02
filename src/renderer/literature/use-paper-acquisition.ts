import {useEffect} from 'react';
import type {ResearchDocument} from '../../shared/types';
import {useAsyncResource} from '../app/use-async-resource';
import {useWorkspaceScope} from '../app/workspace-scope';
import {useVisiblePolling} from '../shared/view-activity';

export function usePaperAcquisition(itemId: string | null, document: ResearchDocument | null, reloadDocuments: () => void) {
  const {client, projectId} = useWorkspaceScope();
  const receipt = useAsyncResource(itemId === null ? null : JSON.stringify(['library-pipeline', projectId, itemId]),
    () => client.api.research.listAcquisition({projectId, destination: projectId === null ? 'library_only' : 'current_project',
      libraryItemId: itemId!, limit: 1, offset: 0}), {label: '读取文献处理回执'});
  const latestJob = receipt.data?.jobs.find(entry => entry.projectId === projectId && entry.libraryItemId === itemId) ?? null;
  const job = document !== null && latestJob?.documentId !== document.id ? null : latestJob;
  const projectPdfPath = projectId === null ? null : job?.receipt?.relativePath ?? null;
  // Registration can notify the reader before the worker records the document ID on its job.
  useVisiblePolling(receipt.reload, 4000, latestJob?.status === 'queued' || latestJob?.status === 'running');
  useEffect(() => {
    if (itemId === null) return;
    return client.api.research.onLibraryChanged(event => {
      if (event.affectedItemIds.includes(itemId) && (projectId === null || event.affectedProjectIds.includes(projectId))) receipt.reload();
    });
  }, [client, itemId, projectId, receipt.reload]);

  // A completed parse may arrive between document reads, before either read saw it running.
  const missingResult = document === null || (document.currentParseId === null && (job?.stage === 'index' || job?.stage === 'wiki'));
  const documentToReload = missingResult ? job?.documentId ?? null : null;
  useEffect(() => {
    if (documentToReload !== null) reloadDocuments();
  }, [documentToReload, reloadDocuments]);
  return {receipt, job, projectPdfPath};
}
