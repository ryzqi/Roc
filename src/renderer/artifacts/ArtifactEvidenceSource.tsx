import { useState } from 'react';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import { LazyBoundary, retryableLazy } from '../shell/LazyBoundary';
import type {ResearchInspectedEvidence} from '../../shared/schemas/research-evidence-source';
import type {RocClient} from '../shared/roc-client';
import {formSecondaryButtonClass} from '../shared/form-ui';
import {useArtifactEditorGuard} from './artifact-editor-guard';
import {useViewSelected} from '../shared/view-activity';

const SourceMigrations = retryableLazy(async () => ({default: (await import('./ArtifactSourceMigrations')).ArtifactSourceMigrations}));
const SourceReplacements = retryableLazy(async () => ({default: (await import('./ArtifactSourceReplacements')).ArtifactSourceReplacements}));
const DocumentSource = retryableLazy(async () => ({default: (await import('./ArtifactDocumentSource')).ArtifactDocumentSource}));
const ExperimentSource = retryableLazy(async () => ({default:(await import('./ArtifactExperimentEvidence')).ArtifactExperimentEvidence}));

export function ArtifactEvidenceSource({client, source, canDecide, onChanged}: {
  client: RocClient; source: ResearchInspectedEvidence; canDecide: boolean; onChanged: () => void
}): React.JSX.Element {
  const selected = useViewSelected();
  const [showMigrations, setShowMigrations] = useState(false);
  const [showReplacements, setShowReplacements] = useState(false);
  const [showDocument, setShowDocument] = useState(false);
  const [showExperiment,setShowExperiment]=useState(false);
  const guard = useArtifactEditorGuard();
  const evidence = source.evidence;
  return <details data-reading-key={`evidence:${evidence.id}`} className="border-b-[0.5px] border-line-default py-2 [&::details-content]:overflow-clip!">
    <summary data-reading-key={`evidence-summary:${evidence.id}`} className="cursor-pointer break-words text-ink-primary">{evidence.title}
      <span className="ml-2 text-ink-muted">{source.referenceStatus === 'superseded' ? '来源引用已失效' : '已保存的来源片段'}</span>
    </summary>
    {!selected ? null : <><p className="mt-2 break-words text-ink-muted">{evidence.locator}</p>
    <blockquote className="mt-1 whitespace-pre-wrap break-words text-ink-primary">{evidence.excerpt}</blockquote>
    {source.invalidatedAt === null ? null : <p className="text-ink-muted">失效时间 {source.invalidatedAt}</p>}
    <TechnicalDetails label="来源校验信息">
      <p className="break-all text-ink-muted">证据 {evidence.id}，来源版本 {evidence.sourceVersion}</p>
      <p className="break-all font-mono text-[length:var(--font-meta-size)] text-ink-muted">SHA-256 {evidence.contentHash}</p>
    </TechnicalDetails></>}
    {evidence.sourceType!=='experiment'?null:<>
      <button type="button" className={`${formSecondaryButtonClass} mt-2 border-[0.5px]`} aria-expanded={showExperiment}
        data-testid={`artifact-experiment-evidence-toggle-${evidence.id}`} onClick={()=>setShowExperiment(value=>!value)}>
        {showExperiment?'收起实验结果来源':'查看实验结果来源'}
      </button>
      {!showExperiment?null:<LazyBoundary fallback={<p role="status">加载实验结果来源…</p>}>
        <ExperimentSource key={`${evidence.id}:${evidence.sourceVersion}`} client={client} evidence={evidence}/>
      </LazyBoundary>}
    </>}
    {source.sourceLocator === null ? null : <>
      <button type="button" className={`${formSecondaryButtonClass} mt-2 border-[0.5px]`}
        aria-expanded={showDocument} data-testid={`artifact-document-source-toggle-${evidence.id}`}
        data-reading-key={`document-source-toggle:${evidence.id}`} onClick={() => setShowDocument(open => !open)}>
        {showDocument ? '收起原文固定版本' : '查看原文固定版本'}
      </button>
      {!showDocument ? null : <LazyBoundary fallback={<p role="status">加载原文阅读器…</p>}>
        <DocumentSource client={client} evidence={evidence} locator={source.sourceLocator}/>
      </LazyBoundary>}
    </>}
    {source.referenceStatus !== 'superseded' || source.sourceLocator === null ? null : <>
      <button type="button" className={`${formSecondaryButtonClass} mt-2 border-[0.5px]`}
        aria-expanded={showMigrations} disabled={guard.locked()} data-testid={`artifact-source-migrations-toggle-${evidence.id}`}
        data-reading-key={`source-migrations-toggle:${evidence.id}`} onClick={() => {
          if (!guard.locked()) setShowMigrations(open => !open);
        }}>
        {showMigrations ? '收起定位候选' : '查看定位候选'}
      </button>
      {!showMigrations ? null : <LazyBoundary fallback={<p role="status">正在加载定位候选…</p>}>
        <SourceMigrations client={client} projectId={evidence.projectId} evidenceId={evidence.id} canDecide={canDecide}/>
      </LazyBoundary>}
    </>}
    <button type="button" className={`${formSecondaryButtonClass} mt-2 border-[0.5px]`}
      aria-expanded={showReplacements} disabled={guard.locked()} data-testid={`artifact-source-replacements-toggle-${evidence.id}`}
      data-reading-key={`source-replacements-toggle:${evidence.id}`} onClick={() => {
        if (!guard.locked()) setShowReplacements(open => !open);
      }}>
      {showReplacements ? '收起来源替代' : '查看来源替代'}
    </button>
    {!showReplacements ? null : <LazyBoundary fallback={<p role="status">正在加载来源替代…</p>}>
      <SourceReplacements client={client} source={source} canDecide={canDecide} onChanged={onChanged}/>
    </LazyBoundary>}
  </details>;
}
