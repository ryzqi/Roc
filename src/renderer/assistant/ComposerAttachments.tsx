import {DesktopIcon} from '../shared/DesktopIcon';
import {ListMotion} from '../shared/ListMotion';
import type {ComposerController} from './use-composer-controller';
import {Image as ImageIcon} from 'reicon-react/icons/Image';
import {FileText} from 'reicon-react/icons/FileText';
import {X} from 'reicon-react/icons/X';

type Props = Pick<ComposerController, 'attachmentIds' | 'attachments' | 'attachmentsRef' | 'attachmentScope' | 'onAttachmentsCommit' | 'inputLocked' | 'readingAttachments' | 'sendPending' | 'updateAttachments'>;

export function ComposerAttachments({
    attachmentIds, attachments, attachmentsRef, attachmentScope, onAttachmentsCommit, inputLocked, readingAttachments, sendPending,
    updateAttachments,
}: Props): React.JSX.Element {
  const ids = attachments.map(attachment => {
    let id = attachmentIds.current.get(attachment);
    if (id === undefined) {
      id = 'assistant-attachment-' + crypto.randomUUID();
      attachmentIds.current.set(attachment, id);
    }
    return id;
  });
  return (<div ref={attachmentsRef} className="assistant-attachment-strip">
      <ListMotion regionRef={attachmentsRef} ids={ids} scope={attachmentScope} onCommit={onAttachmentsCommit}>
        {attachments.length === 0 ? null : (
          <div className="mb-2 flex gap-1 overflow-x-auto p-1" data-testid="assistant-composer-attachments">
            {attachments.map((attachment, index) => {
              const id = ids[index]!;
              return (
                <span key={id} data-motion-row={id}
                  className="assistant-attachment flex min-w-0 max-w-full shrink-0 items-center gap-1 rounded-card border-[0.5px] border-line-default bg-surface-rail p-1 text-ink-muted text-[length:var(--font-meta-size)]">
                  {attachment.kind === 'document' ? (
                    <DesktopIcon glyph={FileText} className="shrink-0" />
                  ) : attachment.previewUrl === null ? (
                    <DesktopIcon glyph={ImageIcon} className="shrink-0" />
                  ) : (
                    <img src={attachment.previewUrl} alt="" className="h-4 w-4 shrink-0 rounded-control object-cover" />
                  )}
                  <span className="max-w-36 truncate" title={attachment.name}>{attachment.name}</span>
                  <button
                    type="button"
                    disabled={inputLocked || sendPending || readingAttachments}
                    aria-label={`移除附件 ${attachment.name}`}
                    onClick={(event) =>
                      void updateAttachments((current) => ({
                        ...current,
                        attachments: current.attachments.filter((item) => item !== attachment)
                      }), document.activeElement === event.currentTarget)
                    }
                    className="ui-press flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted enabled:hover:bg-[var(--overlay-hover)] enabled:hover:text-ink-primary enabled:active:bg-[var(--overlay-active)] disabled:opacity-40"
                  >
                    <DesktopIcon glyph={X} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </ListMotion>
      </div>);
}
