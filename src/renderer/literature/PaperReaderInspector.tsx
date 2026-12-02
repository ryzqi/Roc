import {DesktopIcon} from '../shared/DesktopIcon';
import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';
import {Edit} from 'reicon-react/icons/Edit';
import {Save} from 'reicon-react/icons/Save';
import {X} from 'reicon-react/icons/X';

import {deriveCitationKey} from './format';

import {ReaderInspector, type ReaderInspectorTab} from './ReaderInspector';

import {SegmentedControl} from '../shared/SegmentedControl';

import {CopyFeedbackIcon} from '../shared/CopyFeedbackIcon';
import {ReaderEvidencePanel} from './ReaderEvidencePanel';

import type {PaperReaderView} from './paper-reader-view';
const PaperDeepKnowledge = retryableLazy(() => import('./PaperDeepKnowledge'));
const ReadingDiscoveryPanel = retryableLazy(() => import('./ReadingDiscoveryPanel'));
const ReadingNotesPanel = retryableLazy(() => import('./ReadingNotesPanel'));
const ScholarlyRelationsPanel = retryableLazy(() => import('./ScholarlyRelationsPanel'));
const ResearchResourcesPanel = retryableLazy(() => import('./ResearchResourcesPanel'));
const HuggingFacePanel = retryableLazy(() => import('./HuggingFacePanel'));
const OpenReviewPanel = retryableLazy(() => import('./OpenReviewPanel'));

export function PaperReaderInspector(view: PaperReaderView): React.JSX.Element | null {
  const {
    actionBusy, activeDocumentId, copy, copyBibtex, evidenceTab, exportBibtexToWorkspace,
    huggingFaceLockRef, huggingFaceLocked, inspectorTab, keyDraft, literature, networkTab,
    noteSeed, notesOpen, notesVisited, onHuggingFaceLock, onOpenReviewLock, onResourcesLock,
    openReviewLockRef, openReviewLocked, preloadInspector, resourceTab, resourcesLockRef, resourcesLocked,
    revealNotes, saveCitationKey, scope, selected, setEvidenceTab, setInspectorTab,
    setKeyDraft, setNetworkTab, setNoteSeed, setNotesOpen, setNotesVisited, setResourceTab,
  } = view;
  const citationControls = <section className="reading-inspector-scroll" aria-label="文献引用">
    <p className="mb-3 break-all font-mono">{selected.bibliography.citationKey}</p>
    <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={actionBusy}
            onClick={copyBibtex}
            data-testid="reader-copy-bibtex"
            className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
          >
            <CopyFeedbackIcon copied={copy.copied}/>
            {copy.copied ? '已复制' : '复制 BibTeX'}
          </button>
          {scope.writable ? <button
            type="button"
            disabled={actionBusy || !scope.writable}
            onClick={exportBibtexToWorkspace}
            data-testid="reader-export-bibtex"
            title="导出到项目工作目录"
            className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
          >
            <DesktopIcon glyph={Save} />
            导出 .bib 到工作区
          </button> : null}
          {scope.writable ? <button
            type="button"
            disabled={actionBusy || !scope.writable}
            onClick={() => setKeyDraft(selected.bibliography.citationKey)}
            data-testid="reader-edit-key"
            className="flex h-[var(--control-height-compact)] items-center gap-1 rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
          >
            <DesktopIcon glyph={Edit} />
            修改引用键
          </button> : null}
        {keyDraft === null ? null : (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="reader-key-editor">
            <input
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
              aria-label="引用 key"
              data-testid="reader-key-input"
              readOnly={!scope.writable}
              className="h-[var(--control-height-compact)] min-w-0 max-w-full flex-1 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 font-mono text-ink-primary text-[length:var(--font-micro-size)]"
            />
            {scope.writable ? <button
              type="button"
              disabled={actionBusy || !scope.writable}
              onClick={saveCitationKey}
              data-testid="reader-key-save"
              className="h-[var(--control-height-compact)] rounded-control border-[0.5px] border-line-default px-2 text-ink-primary text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] disabled:opacity-40"
            >
              保存
            </button> : null}
            {scope.writable ? <button
              type="button"
              disabled={!scope.writable}
              onClick={() => setKeyDraft(deriveCitationKey({
                title: selected.metadata.title,
                authors: selected.metadata.authors,
                year: selected.metadata.publishedYear
              }) ?? '')}
              data-testid="reader-key-derive"
              className="h-[var(--control-height-compact)] rounded-control border-[0.5px] border-line-default px-2 text-ink-muted text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] hover:text-ink-primary"
            >
              推导
            </button> : null}
            <button
              type="button"
              onClick={() => setKeyDraft(null)}
              data-testid="reader-key-cancel"
              className="flex h-[var(--control-height-compact)] items-center gap-0.5 rounded-control border-[0.5px] border-line-default px-2 text-ink-muted text-[length:var(--font-micro-size)] hover:bg-[var(--overlay-hover)] hover:text-ink-primary"
            >
              <DesktopIcon glyph={X} />
              取消
            </button>
          </div>
        )}

    </div>
  </section>;

  const inspectorLocked = resourcesLocked || huggingFaceLocked || openReviewLocked;
  const chooseInspectorTab = (tab: ReaderInspectorTab): void => {
    if (resourcesLockRef.current || huggingFaceLockRef.current || openReviewLockRef.current) return;
    setInspectorTab(tab);
    if (tab === 'notes') setNotesVisited(true);
  };
  const inspector = (notesOpen || notesVisited) && literature.projectId ? <ReaderInspector
    open={notesOpen} activeTab={inspectorTab} locked={inspectorLocked} onTabChange={chooseInspectorTab}
    scopeKey={JSON.stringify([literature.projectId, selected.id, activeDocumentId, evidenceTab, networkTab, resourceTab])}
    prepareTab={tab => {
      switch (tab) {
        case 'notes': return preloadInspector([ReadingNotesPanel]);
        case 'evidence': return preloadInspector(evidenceTab === 'deep' && activeDocumentId ? [PaperDeepKnowledge] : []);
        case 'network': return preloadInspector([networkTab === 'discovery' ? ReadingDiscoveryPanel : ScholarlyRelationsPanel]);
        case 'resources': return preloadInspector([resourceTab === 'resources' ? ResearchResourcesPanel :
          resourceTab === 'huggingface' ? HuggingFacePanel : OpenReviewPanel]);
      }
    }}
    onClose={() => {
      if (resourcesLockRef.current || huggingFaceLockRef.current || openReviewLockRef.current) return;
      setNotesOpen(false);
    }} tabs={[
      {id: 'notes', label: '笔记', content: notesVisited ? <LazyBoundary fallback={<p role="status">加载笔记…</p>}><ReadingNotesPanel key={literature.projectId}
        client={literature.client} projectId={literature.projectId}
        items={literature.items.some(item => item.id === selected.id) ? literature.items : [selected, ...literature.items]}
        itemId={selected.id} writable={scope.writable} seed={noteSeed} onReveal={revealNotes} onSeedConsumed={() => setNoteSeed(null)}/></LazyBoundary> : null},
      {id: 'evidence', label: '证据与引用', content: <>
        <SegmentedControl ariaLabel="证据与引用内容" value={evidenceTab} onChange={setEvidenceTab} size="compact"
          options={[{value: 'citations', label: '引用'}, {value: 'evidence', label: '证据'}, {value: 'deep', label: '深读'}]}/>
        <div className="reading-inspector-panel" hidden={evidenceTab !== 'citations'}>{citationControls}</div>
        {inspectorTab === 'evidence' && evidenceTab === 'evidence' ? <ReaderEvidencePanel key={selected.id} literature={literature}/> : null}
        {inspectorTab === 'evidence' && evidenceTab === 'deep' ? activeDocumentId ? <LazyBoundary fallback={<p role="status">加载深读…</p>}>
          <PaperDeepKnowledge key={JSON.stringify([literature.projectId, activeDocumentId])} client={literature.client}
            projectId={literature.projectId} documentId={activeDocumentId}/>
        </LazyBoundary> : <p className="text-xs text-ink-muted">选择文档后可深入阅读。</p> : null}
      </>},
      {id: 'network', label: '关联网络', content: <>
        <SegmentedControl ariaLabel="关联网络内容" value={networkTab} onChange={setNetworkTab} size="compact"
          options={[{value: 'discovery', label: '引文发现'}, {value: 'relations', label: '学术关系'}]}/>
        <div className="reading-inspector-scroll">
        {inspectorTab === 'network' && networkTab === 'discovery' ? <LazyBoundary fallback={<p role="status">加载引文发现…</p>}><ReadingDiscoveryPanel key={`${literature.projectId}:${selected.id}`} client={literature.client} projectId={literature.projectId} itemId={selected.id} writable={scope.writable} onImported={literature.reload}/></LazyBoundary> : null}
        {inspectorTab === 'network' && networkTab === 'relations' ? <LazyBoundary fallback={<p role="status">载入学术关系…</p>}>
          <ScholarlyRelationsPanel key={`${literature.projectId}:${selected.id}`} client={literature.client}
            projectId={literature.projectId} item={selected} writable={scope.writable}/>
        </LazyBoundary> : null}
        </div>
      </>},
      {id: 'resources', label: '外部资源', content: <>
        <SegmentedControl ariaLabel="资源服务" value={resourceTab} size="compact" onChange={tab => {
          if (resourcesLockRef.current || huggingFaceLockRef.current || openReviewLockRef.current) return;
          setResourceTab(tab);
        }} options={[{value: 'resources', label: '科研资源', disabled: inspectorLocked},
          {value: 'huggingface', label: 'Hugging Face', disabled: inspectorLocked},
          {value: 'openreview', label: 'OpenReview', disabled: inspectorLocked}]}/>
        <div className="reading-inspector-scroll">
        {inspectorTab === 'resources' && resourceTab === 'resources' ? <LazyBoundary fallback={<p role="status">载入科研资源…</p>}>
          <ResearchResourcesPanel key={`${literature.projectId}:${selected.id}`} client={literature.client}
            projectId={literature.projectId} writable={scope.writable} onLockChange={onResourcesLock}/>
        </LazyBoundary> : null}
        {inspectorTab === 'resources' && resourceTab === 'huggingface' ? <LazyBoundary fallback={<p role="status">载入 Hugging Face…</p>}>
          <HuggingFacePanel key={`${literature.projectId}:${selected.id}`} client={literature.client}
            projectId={literature.projectId} writable={scope.writable} onLockChange={onHuggingFaceLock}/>
        </LazyBoundary> : null}
        {inspectorTab === 'resources' && resourceTab === 'openreview' ? <LazyBoundary fallback={<p role="status">载入 OpenReview…</p>}>
          <OpenReviewPanel key={`${literature.projectId}:${selected.id}`} client={literature.client}
            projectId={literature.projectId} writable={scope.writable} onLockChange={onOpenReviewLock}/>
        </LazyBoundary> : null}
        </div>
      </>}
    ]}/> : null;

  return inspector;
}

export function PaperReaderInspectorToggle(view: PaperReaderView): React.JSX.Element {
  const {
    huggingFaceLockRef, inspectorLocked, inspectorTab, notesOpen, openReviewLockRef, resourcesLockRef,
    setNotesOpen, setNotesVisited,
  } = view;
  const toggleInspector = <button type="button" aria-expanded={notesOpen} aria-controls="reader-inspector"
    disabled={inspectorLocked} data-testid="reader-inspector-toggle" onClick={() => {
      if (resourcesLockRef.current || huggingFaceLockRef.current || openReviewLockRef.current) return;
      if (!notesOpen && inspectorTab === 'notes') setNotesVisited(true);
      setNotesOpen(!notesOpen);
    }}>{notesOpen ? '关闭检视器' : '文献检视器'}</button>;

  return toggleInspector;
}
