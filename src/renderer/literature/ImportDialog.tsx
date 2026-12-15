import {cancelNavigation} from '../app/navigation-guard';
import {DetailsMotion} from '../shared/DetailsMotion';
import {useId} from 'react';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {ModalShell} from '../shell/ModalShell';
import {ConfirmDialog} from '../shell/ConfirmDialog';
import {formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus, TransientStatus} from '../shared/action-status';
import type {ImportTabRequest} from './hub-route';
import type {ImportDialogProps} from './import-dialog-types';
import {useImportDialogController, type LocalOperation} from './use-import-dialog-controller';
import {ZoteroImportPanel} from './ZoteroImportPanel';
import {ImportPdfTab} from './ImportPdfTab';
import {ImportDoiTab} from './ImportDoiTab';
import {ImportBibliographyTab} from './ImportBibliographyTab';
import {ImportManualTab} from './ImportManualTab';
import {ImportSearchTab} from './ImportSearchTab';
import './import-workspace.css';

export type {ImportDialogProps} from './import-dialog-types';

const METHODS: Array<{ id: ImportTabRequest; label: string }> = [
  { id: 'document', label: '从 PDF' },
  { id: 'doi', label: 'DOI / 链接' },
  { id: 'search', label: '学术搜索' },
  { id: 'zotero', label: 'Zotero / 引用文件' }
];

const operationLabels: Record<LocalOperation, string> = {
  import: '正在导入…',
  pick: '正在选择文件…',
  search: '正在检索…'
};

export function ImportDialog(props: ImportDialogProps): React.JSX.Element | null {
  const selectionId = useId();
  const controller = useImportDialogController(props);
  const {
    open, onClose, writable, tab, busy, dirty, zoteroDraft,
    pendingNavigation, setDiscardOpen, pending, selectTab, zoteroJob, attachmentJobs, zoteroDraftGuard,
    operation, message, discardOpen, zoteroDirty,
  } = controller;
  const method = tab === 'bibliography' ? 'zotero' : tab === 'manual' ? null : tab;
  return (
    <>
    <ModalShell
      closeOnBackdrop={false}
      open={open}
      title="添加文献"
      onClose={onClose}
      beforeClose={() => {
        if (busy.current !== null) return false;
        if (!dirty && !zoteroDraft.current) return true;
        pendingNavigation.current = null;
        setDiscardOpen(true);
        return false;
      }}
      testId="literature-import-dialog"
      widthClassName="literature-import-window"
      bodyPadding="none"
      footer={null}
    >
      <fieldset disabled={pending} className="literature-import-layout" data-testid="literature-import-body">
        <div className="literature-import-navigation">
          <div role="tablist" aria-label="导入方式" className="literature-import-methods"
            onKeyDown={event => {
              if (busy.current !== null || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const index = METHODS.findIndex(entry => entry.id === method);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? METHODS.length - 1 :
                (index + (event.key === 'ArrowRight' ? 1 : -1) + METHODS.length) % METHODS.length;
              selectTab(METHODS[next]!.id, true);
            }}>
            {METHODS.map((entry, index) => (
              <button key={entry.id} type="button" role="tab" aria-selected={entry.id === method}
                tabIndex={entry.id === method || (method === null && index === 0) ? 0 : -1}
                onClick={() => selectTab(entry.id)} data-testid={`literature-import-tab-${entry.id}`}
                className="literature-import-method relative isolate">
                {entry.id === method ? <SelectionIndicator layoutId={selectionId} testId="literature-import-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                {entry.label}
              </button>
            ))}
          </div>
          <DetailsMotion className="literature-import-other" open={tab === 'manual' ? true : undefined}>
            <summary data-testid="literature-import-other">其他方式</summary>
            <button type="button" onClick={() => selectTab('manual')} aria-pressed={tab === 'manual'}
              data-testid="literature-import-tab-manual" className={formSecondaryButtonClass}>
              手工录入
            </button>
          </DetailsMotion>
        </div>

        <div ref={controller.contentRef} className="literature-import-content">
        {method === 'zotero' ? <div className="flex flex-wrap gap-2" role="group" aria-label="引用来源">
          <button type="button" className={formSecondaryButtonClass} aria-pressed={tab === 'zotero'}
            onClick={() => selectTab('zotero')} data-testid="literature-import-source-zotero">Zotero</button>
          <button type="button" className={formSecondaryButtonClass} aria-pressed={tab === 'bibliography'}
            onClick={() => selectTab('bibliography')} data-testid="literature-import-tab-bibliography">引用文件</button>
        </div> : null}
        {tab === 'document' ? <ImportPdfTab {...controller}/> : null}

        {tab === 'doi' ? <ImportDoiTab {...controller}/> : null}

        {tab === 'bibliography' ? <ImportBibliographyTab {...controller}/> : null}

        {tab === 'manual' ? <ImportManualTab {...controller}/> : null}

        {tab === 'zotero' ? <fieldset disabled={!writable} className="literature-import-readonly-fieldset">
          <ZoteroImportPanel client={props.client} job={zoteroJob} attachments={attachmentJobs}
            draftGuard={zoteroDraftGuard}/>
        </fieldset> : null}

        {tab === 'search' ? <ImportSearchTab {...controller}/> : null}

        {pending ? (
          <ActionStatus state="pending" icon={tab === 'search' && operation === 'import' ? undefined : null}
            className="text-ink-muted text-[length:var(--font-micro-size)]" testId="literature-import-pending">
            {operationLabels[operation!]}
          </ActionStatus>
        ) : null}

        <FeedbackMotion>{message === null ? null : message.tone === 'ok' ? <div className="text-[length:var(--font-meta-size)] text-[var(--st-ok)]">
          <TransientStatus completionId={message.receiptId ?? null} announce={false}>{message.registered ? '导入任务已登记' : '导入操作已完成'}</TransientStatus>
          <p role="status" data-testid="literature-import-message">{message.text}</p>
        </div> : (
          <ActionStatus
            state="error" errorId={message.receiptId}
            testId="literature-import-message"
            className="text-[length:var(--font-meta-size)] text-[var(--st-bad)]"
          >
            {message.text}
          </ActionStatus>
        )}</FeedbackMotion>
        {!writable ? <p role="note" className="text-ink-muted text-[length:var(--font-meta-size)]"
          data-testid="literature-import-readonly">项目已归档，恢复项目后可添加文献。</p> : null}

        </div>
      </fieldset>
    </ModalShell>
    <ConfirmDialog
      open={open && discardOpen}
      title={zoteroDirty ? '放弃尚未确认的核对说明？' : '放弃尚未导入的内容？'}
      message={zoteroDirty ? '核对说明尚未确认，放弃后需要重新填写。' : '录入内容尚未导入文献库，放弃后需要重新填写。'}
      confirmLabel={zoteroDirty ? '放弃说明并继续' : '放弃录入'}
      cancelLabel="继续录入"
      confirmDisabled={pending}
      tone="destructive"
      testId="literature-import-discard"
      onCancel={() => { cancelNavigation(); pendingNavigation.current = null; setDiscardOpen(false); }}
      onConfirm={() => {
        if (busy.current !== null) return;
        const proceed = pendingNavigation.current;
        pendingNavigation.current = null;
        setDiscardOpen(false);
        if (proceed === null) onClose();
        else proceed();
      }}
    />
    </>
  );
}
