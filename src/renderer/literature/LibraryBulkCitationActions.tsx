import {DesktopIcon} from '../shared/DesktopIcon';
import {useEffect, useRef, useState} from 'react';
import {useIsPresent} from 'motion/react';
import {LinkBroken} from 'reicon-react/icons/LinkBroken';
import {X} from 'reicon-react/icons/X';
import type {ResearchLibraryItem} from '../../shared/types';
import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';
import {ActionButton} from '../shared/form-ui';
import {useCopyFeedback} from '../shared/hooks/use-copy-feedback';
import {useAsyncAction} from '../app/use-async-resource';
import type {LiteratureStore} from './use-literature-store';

export function BulkCitationActions({items, literature, isCurrent, canRemove, pendingRemoval, onRemove, onClear}: {
  items: ResearchLibraryItem[]; literature: LiteratureStore; isCurrent: () => boolean;
  canRemove: boolean; pendingRemoval: boolean; onRemove: () => void; onClear: () => void;
}): React.JSX.Element {
  const present = useIsPresent();
  const citationCopy = useCopyFeedback();
  const bibliographyCopy = useCopyFeedback();
  const selectionIdentity = JSON.stringify(items.map(item => [item.id, item.updatedAt, item.bibliography.citationKey]));
  const currentSelection = useRef(selectionIdentity);
  currentSelection.current = selectionIdentity;
  const [citationReceipt, setCitationReceipt] = useState<string | null>(null);
  const [bibliographyReceipt, setBibliographyReceipt] = useState<string | null>(null);
  const citationCopied = citationCopy.copied && citationReceipt === selectionIdentity;
  const bibliographyCopied = bibliographyCopy.copied && bibliographyReceipt === selectionIdentity;
  const mounted = useRef(false);
  useEffect(() => {mounted.current = present; return () => {mounted.current = false;};}, [present]);
  const exportAction = useAsyncAction(() => literature.client.api.research.exportBibliography({
    ids: items.map(item => item.id), format: 'bibtex'
  }), {label: '导出引用'});
  return <div className="library-bulk-pill" data-testid="literature-bulk-actions">
    <span role="status" className="library-bulk-count">{citationCopied ? '引用键已复制' : bibliographyCopied ? 'BibTeX 已复制' : `已选 ${items.length.toLocaleString('zh-CN')} 篇`}</span>
    <div className="library-bulk-copy">
    <ActionButton variant="compact" disabled={exportAction.pending || bibliographyCopy.pending} loading={citationCopy.pending} loadingLabel="正在复制…"
      onClick={() => {
        if (!isCurrent()) return;
        setCitationReceipt(selectionIdentity);
        void citationCopy.copy(items.map(item => item.bibliography.citationKey).join(','));
      }}><CopyFeedbackIcon copied={citationCopied}/>复制引用键</ActionButton>
    <ActionButton variant="compact" disabled={citationCopy.pending} loading={exportAction.pending || bibliographyCopy.pending}
      loadingLabel={exportAction.pending ? '正在导出…' : '正在复制…'}
      onClick={() => {
        if (!isCurrent()) return;
        setBibliographyReceipt(null);
        void exportAction.run().then(async result => {
          if (!mounted.current || !isCurrent() || currentSelection.current !== selectionIdentity || !result.ok) return;
          const copied = await bibliographyCopy.copy(result.data.content);
          if (mounted.current && isCurrent() && currentSelection.current === selectionIdentity && copied) setBibliographyReceipt(selectionIdentity);
        });
      }}><CopyFeedbackIcon copied={bibliographyCopied}/>复制 BibTeX</ActionButton>
    </div>
    {canRemove ? <button type="button" className="library-bulk-remove" disabled={pendingRemoval} title="从当前项目移除" aria-label="从当前项目移除"
      data-testid="literature-bulk-remove" onClick={onRemove}><DesktopIcon glyph={LinkBroken}/><span>移除</span></button> : null}
    <button type="button" className="library-icon-button" onClick={onClear} aria-label="清除选择" title="清除选择" data-testid="literature-bulk-clear">
      <DesktopIcon glyph={X}/>
    </button>
    {citationCopy.error === null && bibliographyCopy.error === null && exportAction.error === null ? null :
      <p role="alert" className="library-bulk-error">{citationCopy.error ?? bibliographyCopy.error ?? exportAction.error}</p>}
  </div>;
}
