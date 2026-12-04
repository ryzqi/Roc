import {DetailsMotion} from '../shared/DetailsMotion';
import {DesktopIcon} from '../shared/DesktopIcon';
import type {ImportDialogController} from './use-import-dialog-controller';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {ActionButton, formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import {fieldClass, labelClass} from './import-dialog-fields';
import {DOCUMENT_EXTENSIONS, documentImportFallback, documentKindLabel, isCitationKeyValid} from './format';
import {DocumentImportBatches} from './DocumentImportBatches';

type Props = Pick<ImportDialogController, 'documentTarget' | 'setDocumentTarget' | 'writable' | 'props' | 'documentPaths' | 'documentPath' | 'multipleDocuments' | 'documentMetadataMode' | 'setDocumentMetadataMode' | 'documentTitle' | 'setDocumentTitle' | 'documentKey' | 'setDocumentKeyOverride' | 'titleRef' | 'documentReady' | 'run' | 'perform' | 'setDocumentPaths' | 'submitBatch' | 'activeBatchId' | 'pending' | 'writableRef' | 'operation' | 'busy' | 'documentKeyOverride' | 'documentDerivedKey' | 'open'>;

export function ImportPdfTab({
    documentTarget, setDocumentTarget, writable, props, documentPaths, documentPath,
    multipleDocuments, documentMetadataMode, setDocumentMetadataMode, documentTitle, setDocumentTitle, documentKey,
    setDocumentKeyOverride, titleRef, documentReady, run, perform, setDocumentPaths,
    submitBatch, activeBatchId, pending,
    writableRef, operation, busy, documentKeyOverride, documentDerivedKey, open,
}: Props): React.JSX.Element {
  return (<div className="flex flex-col gap-2" data-testid="literature-import-panel-document">
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2 text-[length:var(--font-meta-size)]">
          <input
            type="radio"
            name="document-target"
            checked={documentTarget === 'new-item'}
            disabled={!writable}
            onChange={() => setDocumentTarget('new-item')}
            data-testid="literature-import-target-new"
          />
          作为新条目
        </label>
        <label className="flex items-center gap-2 text-[length:var(--font-meta-size)]">
          <input
            type="radio"
            name="document-target"
            checked={documentTarget === 'library-item'}
            disabled={!writable || props.selectedItem === null || !props.canAttachToSelection}
            onChange={() => setDocumentTarget('library-item')}
            data-testid="literature-import-target-existing"
          />
          附加到{props.selectedItem === null ? '（先在列表里选一条）' : `「${props.selectedItem.title}」`}
        </label>
      </div>
      <div className="flex items-center gap-2">
        <ActionButton
          onClick={() => void perform('pick', props.pickFiles, paths => {
            if (paths.length > 0 && writableRef.current) setDocumentPaths(paths);
          })}
          disabled={!writable}
          data-testid="literature-import-pick-document"
          loading={operation === 'pick'}
          loadingLabel="正在选择文件…"
        >
          选择文件…
        </ActionButton>
        <span className="min-w-0 flex-1 truncate font-mono text-ink-muted text-[length:var(--font-micro-size)]" data-testid="literature-import-document-path">
          {multipleDocuments ? `已选择 ${documentPaths.length} 份文档` : documentPath === null ? '未选择' : `${documentPath}（${documentKindLabel(documentPath)}）`}
        </span>
      </div>
      <DetailsMotion className={labelClass}>
        <summary>支持的文件格式</summary>
        <p>支持 {DOCUMENT_EXTENSIONS.join(' / ')}；单文件最大 512 MB。</p>
      </DetailsMotion>
      {documentTarget === 'new-item' && !multipleDocuments ? (
        <DetailsMotion className="literature-import-document-metadata" open={documentMetadataMode === 'provided'}>
          <summary className={`${formSecondaryButtonClass} literature-import-document-disclosure`}
            aria-disabled={pending || !writable || undefined}
            aria-expanded={documentMetadataMode === 'provided'}
            aria-controls="literature-import-document-fields"
            onClick={event => {
              event.preventDefault();
              if (busy.current !== null || !writableRef.current) return;
              setDocumentMetadataMode(documentMetadataMode === 'automatic' ? 'provided' : 'automatic');
            }}
            data-testid="literature-import-document-metadata-toggle">
            <DesktopIcon glyph={ChevronDown}/>
            手动填写题名和引用键
          </summary>
          <div id="literature-import-document-fields" className="literature-import-document-fields"
            hidden={documentMetadataMode !== 'provided'}
            data-testid="literature-import-document-metadata-fields">
            <label className={labelClass} htmlFor="literature-import-document-title">
              题名（必填）
            </label>
            <input
              id="literature-import-document-title"
              ref={titleRef}
              value={documentTitle}
              onChange={(event) => setDocumentTitle(event.target.value)}
              className={fieldClass}
              data-testid="literature-import-document-title"
            />
            <label className={labelClass} htmlFor="literature-import-document-key">
              引用键（必填）
            </label>
            <input
              id="literature-import-document-key"
              value={documentKey}
              onChange={(event) => setDocumentKeyOverride(event.target.value)}
              className={fieldClass}
              data-testid="literature-import-document-key"
            />
            {documentKeyOverride === null ? null : (
              <button type="button" className={`${formSecondaryButtonClass} self-start`}
                onClick={() => setDocumentKeyOverride(null)} data-testid="literature-import-document-key-auto">
                恢复自动生成
              </button>
            )}
            <FeedbackMotion>{documentKey.trim().length > 0 && !isCitationKeyValid(documentKey.trim()) ? (
              <ActionStatus state="error" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
                引用键含有不支持的字符，请检查空格、逗号、花括号、反斜杠、%、# 和引号。
              </ActionStatus>
            ) : null}</FeedbackMotion>
            {documentDerivedKey === null && documentKey.trim().length === 0 && documentTitle.trim().length > 0 ? (
              <p className="text-ink-muted text-[length:var(--font-micro-size)]">无法从题名生成引用键，请填写引用键。</p>
            ) : null}
          </div>
        </DetailsMotion>
      ) : null}
      <FeedbackMotion>{documentPaths.length > 500 && <ActionStatus state="error">一次最多可添加 500 份文档。</ActionStatus>}</FeedbackMotion>
      {writable ? <ActionButton
        variant="primary"
        disabled={!documentReady || pending || !writable}
        loading={operation === 'import'}
        loadingLabel="正在添加文档…"
        onClick={() => {
          const path = documentPath;
          if (path === null || !documentReady || !writableRef.current) return;
          if (multipleDocuments) {
            submitBatch();
            return;
          }
          void run(async () => {
            if (documentTarget === 'library-item' && props.selectedItem !== null && props.canAttachToSelection) {
              return await props.addDocumentToItem({ sourcePath: path, libraryItemId: props.selectedItem.id });
            }
            return await props.addDocumentToNewItem({
              sourcePath: path,
              ...(documentMetadataMode === 'provided'
                ? {title: documentTitle.trim(), citationKey: documentKey.trim()}
                : documentImportFallback(path)),
              metadataMode: documentMetadataMode
            });
          });
        }}
        data-testid="literature-import-document-submit"
        className="mt-1 self-start"
      >
        {multipleDocuments ? `添加 ${documentPaths.length} 份文档` : '添加文档'}
      </ActionButton> : null}
      {open && <DocumentImportBatches key={JSON.stringify([props.projectId, activeBatchId])}
        client={props.client} projectId={props.projectId} initialBatchId={activeBatchId}
        writable={writable} onDocumentsChanged={props.onZoteroImported} />}
    </div>);
}
