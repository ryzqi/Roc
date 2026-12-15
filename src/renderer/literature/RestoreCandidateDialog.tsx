import {useLayoutEffect, useRef, useState} from 'react';
import type {LiteratureCandidate} from '../../shared/schemas/literature-import';
import type {RocClient} from '../shared/roc-client';
import {ConfirmDialog} from '../shell/ConfirmDialog';

export function RestoreCandidateDialog({candidate, client, projectId, writable, onCancel, onRestored}: {
  candidate: LiteratureCandidate; client: RocClient; projectId: string | null; writable: boolean;
  onCancel: () => void; onRestored: (alreadyLinked: boolean) => void;
}): React.JSX.Element {
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null);
  const id = candidate.matchedLibraryItemId;
  const generation = useRef(0), busy = useRef(false);
  useLayoutEffect(() => () => {generation.current++;}, [id, projectId, writable]);
  const restore = async (): Promise<void> => {
    if (!writable || busy.current || !id) return;
    busy.current = true;
    const token = generation.current;
    setPending(true); setError(null);
    try {
      const item = await client.api.research.getLibraryItem({id});
      if (generation.current !== token) return;
      if (!item.ok) throw new Error(item.error.message);
      if (item.data.id !== id) throw new Error('文献已变化，请重新检索。');
      const reply = item.data.archived ? await client.api.research.archiveLibraryItem({
        id, expectedRevision: item.data.revision, archived: false
      }) : item;
      if (generation.current !== token) return;
      if (!reply.ok) throw new Error(reply.error.message);
      if (reply.data.id !== id || reply.data.archived) throw new Error('恢复状态未确认，请重试。');
      onRestored(projectId === null || reply.data.projectIds.includes(projectId));
    } catch (cause) {
      if (generation.current === token) setError(cause instanceof Error ? cause.message : '请重试恢复。');
    } finally {busy.current = false; setPending(false);}
  };
  return <ConfirmDialog open title="恢复已归档文献？" message={`《${candidate.record.title}》将恢复到全局文献库，原有关联项目也能再次使用。`}
    detail={projectId === null ? '保留原有项目关联。' : '若当前项目尚未关联，将加入本项目并提交后台全文处理。关联失败时保留已恢复的文献。'}
    confirmLabel={projectId === null ? '恢复文献' : '恢复并加入'} testId="discovery-restore" pending={pending}
    confirmDisabled={!writable || !id} error={error} onCancel={onCancel} onConfirm={restore}/>;
}
