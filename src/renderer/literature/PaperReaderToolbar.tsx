import {ResourceStatus} from './ResourceStatus';
import {SharedTitle} from '../shared/SharedTitle';

import {ToolPopover} from '../shared/ToolPopover';

import type {PaperReaderView} from './paper-reader-view';

export function PaperReaderToolbar(view: PaperReaderView): React.JSX.Element {
  const {
    actionNote, activeDocument, changeReadingMode, copy, counts, literature,
    metadataOpen, onOpenKnowledge, paperAuthors, paperTitle, reader, readerDoi,
    revealDisclosure, scope, selected, setMetadataOpen,
  } = view;
  return (<header className="reading-paper-header">
        <div className="reading-paper-heading">
        <h2 className="text-ink-primary" data-testid="reader-title" data-paper-title={selected.id} title={paperTitle}>
          <SharedTitle>{paperTitle}</SharedTitle>
        </h2>
        <p className="flex gap-x-2 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="reader-authors">
          <span className="reading-paper-authors" title={paperAuthors}>{paperAuthors}</span>
          {selected.metadata.publishedYear === null ? null : <span>{selected.metadata.publishedYear}</span>}
          {selected.metadata.citationCount === null ? null : <span>被引 {selected.metadata.citationCount}</span>}
        </p>
        </div>
        <div className="reading-paper-header-actions">
        {!scope.writable ? <span className="text-ink-muted text-[length:var(--font-meta-size)]" data-testid="reader-readonly">只读</span> : null}
        <ToolPopover label="文献信息" triggerTestId="reader-tools-disclosure" testId="reader-metadata-popover" open={metadataOpen} onOpenChange={setMetadataOpen}>
          <div className="reading-disclosure-body">
        <p className="break-words text-ink-primary">{paperTitle}</p>
        <p className="break-words text-ink-muted">{paperAuthors}</p>
        <p className="flex flex-wrap items-center gap-2 text-[length:var(--font-micro-size)]">
          <span className="rounded-control border-[0.5px] border-line-default px-1 font-mono text-ink-muted" data-testid="reader-citation-key">
            {selected.bibliography.citationKey}
          </span>
          {readerDoi === null ? null : (
            <span className="text-ink-muted" data-testid="reader-doi">
              {readerDoi}
            </span>
          )}
          <span className="text-ink-muted" data-testid="reader-revision">
            版本 {selected.revision}
          </span>
          {counts === null ? null : (
            <span className="flex flex-wrap gap-x-2 text-ink-muted" data-testid="reader-block-counts">
              <span>{counts.total} 块</span><span>标题 {counts.headings}</span><span>公式 {counts.formulas}</span>
              <span>表格 {counts.tables}</span><span>图 {counts.figures}</span><span>覆盖 {counts.pagesCovered} 页</span>
            </span>
          )}
          {selected.archived ? <span className="text-[var(--st-warn)]">已归档</span> : null}
        </p>
          </div>
        </ToolPopover>
        <ResourceStatus key={JSON.stringify([literature.projectId, selected.id])} itemId={selected.id} document={activeDocument} presentation="popover"
          acquisition={view.acquisition} onMetadata={() => revealDisclosure('reader-tools-disclosure')}
          onPdf={() => {
            if (activeDocument?.mediaType === 'application/pdf') changeReadingMode('original');
            else if (activeDocument !== null) revealDisclosure('reader-parse-disclosure');
            else literature.requestImport('document');
          }}
          onParse={() => {revealDisclosure('reader-parse-disclosure'); if (reader.parsed !== null) changeReadingMode('parsed');}}
          onKnowledge={onOpenKnowledge ?? (() => scope.openView('knowledge'))}/>
        </div>
        {actionNote === null ? null : (
          <p role="status" className="text-ink-muted text-[length:var(--font-micro-size)]" data-testid="reader-action-note">
            {actionNote}
          </p>
        )}
        {copy.error === null ? null : (
          <p role="alert" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]" data-testid="reader-copy-error">
            {copy.error}
          </p>
        )}
        {literature.assistant.error === null ? null : (
          <p role="alert" className="text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
            {literature.assistant.error}
          </p>
        )}
      </header>);
}
