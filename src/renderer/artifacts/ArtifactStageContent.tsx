import type {z} from 'zod';
import type {researchArtifactInspectionSchema} from '../../shared/schemas/research-artifact-inspector';
import {MarkdownView} from '../assistant/blocks/markdown-view';
import {ScientificReviewView} from './ScientificReviewView';
import type {RocClient} from '../shared/roc-client';
import {WritingChecks} from './WritingChecks';

export function ArtifactStageContent({snapshot, client}: {snapshot: z.infer<typeof researchArtifactInspectionSchema>; client: RocClient}): React.JSX.Element {
  const claims = new Map(snapshot.claims.map(claim => [claim.id, claim]));
  const manuscript = snapshot.manuscript;
  return <section className="flex flex-col gap-2" aria-label="保存的工件内容" data-testid="artifact-inspector-content">
    {manuscript != null ? manuscript.sections.map((section, index) => <section className="flex flex-col gap-2" key={index}>
      <h2 className="font-semibold">{section.title}</h2>
      {section.claimIds.map(id => <p key={id} className="whitespace-pre-wrap break-words">{claims.get(id)?.content ?? '缺少主张'}</p>)}
    </section>) : snapshot.content === null ? <p className="text-ink-muted">该工件尚无已保存的角色正文。</p> :
      <MarkdownView text={snapshot.content.output.markdown} />}
    {manuscript === null ? null : <WritingChecks key={`${snapshot.artifact.id}:${snapshot.version}`} client={client}
      projectId={snapshot.artifact.projectId} artifactId={snapshot.artifact.id}/>}
    {snapshot.scientificReview === undefined ? null : <ScientificReviewView report={snapshot.scientificReview}/>}
    {snapshot.claims.length === 0 ? null : <div className="flex flex-col gap-2 pt-4">
      <h2 className="font-semibold text-ink-primary">保存的主张</h2>
      {snapshot.claims.map(claim => <div key={claim.id} className="py-3">
        <p className="break-words text-ink-primary">{claim.content}</p>
        <p className="mt-1 text-ink-muted">版本 {claim.version}，{claim.status === 'hypothesis' ? '假设' : claim.status === 'pending' ? '待核对' : '原保存状态：支持'}</p>
      </div>)}
    </div>}
  </section>;
}
