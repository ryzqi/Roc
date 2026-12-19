import {ReviewSuggestionDraft} from './ReviewSuggestionDraft';
import {DetailsMotion} from '../shared/DetailsMotion';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import {useRef, useState} from 'react';
import type {ResearchReviewProtocolInspection} from '../../shared/schemas/research-systematic-review';
import type {
  ResearchReviewFullTextDecisionInspection, ResearchReviewFullTextDecisionSave
} from '../../shared/schemas/research-review-fulltext-screening';
import type {ResearchReviewScreeningPlanInspection} from '../../shared/schemas/research-review-screening';
import type {ResearchReviewFullTextBindingInspection} from '../../shared/schemas/research-review-fulltext';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';
import {formInputClass, formPrimaryButtonClass, formSecondaryButtonClass} from '../shared/form-ui';
import {ReviewScreeningOutcome, screeningOutcome, screeningOutcomeDraft, screeningDecisions} from './ReviewScreeningOutcome';
import {ArtifactDraftDiscard, useArtifactDraft} from './artifact-editor-guard';

const button = formSecondaryButtonClass;
export function ReviewFullTextDecision({client, protocol, plan, titleFreezeHash, binding, hitId, reviewerId, parent, writable, onPending, onSaved}: {
  client: RocClient; protocol: ResearchReviewProtocolInspection; plan: ResearchReviewScreeningPlanInspection; hitId: string;
  reviewerId: string; titleFreezeHash: string; binding: ResearchReviewFullTextBindingInspection; parent: ResearchReviewFullTextDecisionInspection | null; writable: boolean;
  onPending: (pending: boolean) => void; onSaved: () => void
}): React.JSX.Element {
  const {projectId, corpusId} = plan.snapshot.request;
  const [editing, setEditing] = useState(parent === null);
  const [draft, setDraft] = useState(() => screeningOutcomeDraft(parent === null ? null : parent.snapshot.request.outcome));
  const [revisionReason, setRevisionReason] = useState('');
  const [considered, setConsidered] = useState<ResearchReviewFullTextDecisionSave['consideredSuggestion']>(
    parent === null ? null : parent.snapshot.request.consideredSuggestion);
  const [offset, setOffset] = useState(0);
  const suggestions = useAsyncResource(`review:full-suggestions:${plan.snapshotHash}:${hitId}:${offset}`,
    () => client.api.research.listReviewFullTextSuggestions({projectId, corpusId, hitId, phase: 'full_text', offset, limit: 30}),
    {label: '读取独立模型建议'});
  const history = useAsyncResource(parent === null ? null : `review:full-history:${plan.snapshotHash}:${parent.snapshotHash}`,
    () => {
      if (parent === null) throw new Error('research_review_fulltext_decision_required');
      return client.api.research.getReviewFullTextDecisionHistory({projectId, corpusId, decisionId: parent.snapshot.id});
    }, {label: '读取人工筛选修订历史'});
  const save = useAsyncAction((request: ResearchReviewFullTextDecisionSave) => client.api.research.saveReviewFullTextDecision(request),
    {label: '保存人工全文资格决定'});
  const busy = useRef(false), requests = useRef(new Map<string, string>());
  const editor = useArtifactDraft('全文资格人工决定', {draft, revisionReason, considered}, busy);
  const canEdit = writable && binding.referenceStatus === 'current' && editing;
  return <section className="flex min-w-0 flex-col gap-3" data-testid="artifact-review-full-decision">
    {parent === null ? null : <section className="flex flex-col gap-1" data-testid="artifact-review-full-current">
      <h4 className="font-medium">人工决定 {screeningDecisions[parent.snapshot.request.outcome.decision]} 版本 {parent.snapshot.version}</h4>
      <p className="break-words">{parent.snapshot.request.outcome.reason}</p>
      <p className="text-ink-muted">{parent.sourceCurrent ? '对应当前来源' : '来源已变化，原决定保留'}</p>
      <p className="text-ink-muted break-words">审核人 {parent.snapshot.reviewer.name} {parent.snapshot.reviewer.id}</p>
      <p className="text-ink-muted">记录时间 {parent.snapshot.recordedAt}</p>
      <TechnicalDetails label="来源校验信息" testId="artifact-review-full-details-toggle">
        <p className="break-all">记录来源标识 {parent.snapshot.actor.id}</p>
      </TechnicalDetails>
      <DetailsMotion><summary className="cursor-default text-ink-muted">决定准则与准确引用</summary>
        <pre tabIndex={0} className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-[length:var(--font-meta-size)] font-mono">
          {JSON.stringify(parent.snapshot.request, null, 2)}
        </pre>
      </DetailsMotion>
      {!writable || editing ? null : <button type="button" className={`${button} self-start`}
        disabled={editor.locked} data-testid="artifact-review-full-revise"
        onClick={() => {if (!editor.isLocked()) setEditing(true);}}>修订此审核人决定</button>}
    </section>}
    <section className="flex flex-col gap-2 pt-4" data-testid="artifact-review-full-suggestions">
      <h4 className="font-medium">独立助手建议</h4>
      <ReviewSuggestionDraft key={`${plan.snapshotHash}:${binding.snapshotHash}:${hitId}`}
        writable={writable && binding.referenceStatus === 'current' && !save.pending}
        onPending={onPending} onSaved={suggestions.reload} onSubmit={(outcome, requestId) =>
          client.api.research.submitReviewFullTextSuggestion({projectId, corpusId, expectedPlanHash: plan.snapshotHash,
            expectedTitleFreezeHash: titleFreezeHash, bindingId: binding.snapshot.id, expectedBindingHash: binding.snapshotHash,
            hitId, phase: 'full_text', requestId, outcome})} />
      <button type="button" className={`${button} self-start`} disabled={save.pending || editor.locked || suggestions.status === 'loading'}
        onClick={() => {if (!editor.isLocked()) suggestions.reload();}}>重读模型建议</button>
      {suggestions.status !== 'loading' ? null : <p role="status">正在读取原始建议…</p>}
      {suggestions.error === null ? null : <p role="alert" className="text-[var(--st-warn)] break-words">{suggestions.error}</p>}
      {suggestions.status !== 'ready' ? null : suggestions.data!.length === 0 ? <p className="text-ink-muted">本页没有模型建议。</p> :
        <ul className="flex flex-col gap-2">{suggestions.data!.map(item => <li key={item.snapshot.id}
          className="flex flex-col gap-1" data-testid="artifact-review-full-suggestion">
          <p>建议 {screeningDecisions[item.snapshot.request.outcome.decision]}</p>
          <p className="text-ink-muted">{item.sourceCurrent ? '当前来源建议' : '历史来源建议，不适用于当前绑定'}</p>
          <p className="break-words">{item.snapshot.request.outcome.reason}</p>
          <DetailsMotion><summary className="cursor-default text-ink-muted">建议准则与记录来源</summary>
            <pre tabIndex={0} className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-[length:var(--font-meta-size)] font-mono">
              {JSON.stringify({outcome: item.snapshot.request.outcome, origin: item.snapshot.origin, recordedAt: item.snapshot.recordedAt}, null, 2)}
            </pre>
          </DetailsMotion>
          {!canEdit ? null : <button type="button" className={`${button} self-start`} disabled={save.pending || editor.locked || !item.sourceCurrent || item.snapshot.request.bindingId !== binding.snapshot.id || item.snapshot.request.expectedBindingHash !== binding.snapshotHash}
            data-testid="artifact-review-full-consider" onClick={() => {
              if (busy.current || editor.isLocked()) return;
              setConsidered({id: item.snapshot.id, expectedHash: item.snapshotHash}); save.reset();
            }}>记录已参考此建议</button>}
        </li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={save.pending || editor.locked || suggestions.status === 'loading' || offset === 0}
          onClick={() => {if (!editor.isLocked()) setOffset(offset - 30);}}>上一页建议</button>
        <span className="text-ink-muted">第 {Math.floor(offset / 30) + 1} 页</span>
        <button type="button" className={button} disabled={save.pending || editor.locked || suggestions.status !== 'ready' || suggestions.data!.length < 30}
          onClick={() => {if (!editor.isLocked()) setOffset(offset + 30);}}>下一页建议</button>
      </div>
    </section>
    {considered === null ? null : <div className="flex flex-col gap-1">
      <p className="text-ink-muted">已参考建议</p>
      <TechnicalDetails label="建议引用信息" testId="artifact-review-full-suggestion-details-toggle">
        <p className="break-all">建议标识 {considered.id}</p>
      </TechnicalDetails>
      {!canEdit ? null : <button type="button" className={`${button} self-start`} disabled={save.pending || editor.locked}
        onClick={() => {if (!busy.current && !editor.isLocked()) {setConsidered(null); save.reset();}}}>清除建议引用</button>}
    </div>}
    {(!canEdit) && !editor.dirty ? null : <form className="flex flex-col gap-2" data-testid="artifact-review-full-form" onSubmit={event => {
      event.preventDefault();
      if (busy.current || !canEdit || editor.isLocked() || draft.decision === '') return;
      const body = {projectId, corpusId, expectedPlanHash: plan.snapshotHash, expectedTitleFreezeHash: titleFreezeHash,
        bindingId: binding.snapshot.id, expectedBindingHash: binding.snapshotHash, hitId, phase: 'full_text' as const,
        reviewerId, outcome: screeningOutcome(draft.decision, draft), consideredSuggestion: considered,
        parentDecisionId: parent === null ? null : parent.snapshot.id,
        expectedParentHash: parent === null ? null : parent.snapshotHash, revisionReason: parent === null ? null : revisionReason};
      const signature = JSON.stringify(body);
      let requestId = requests.current.get(signature);
      if (requestId === undefined) {requestId = crypto.randomUUID(); requests.current.set(signature, requestId);}
      busy.current = true; onPending(true);
      void save.run({...body, requestId}).then(result => {
        busy.current = false; onPending(false); if (result.ok) {editor.saved(); onSaved();}
      });
    }}>
      <fieldset disabled={!canEdit || save.pending || editor.locked} className="flex flex-col gap-2">
        <ReviewScreeningOutcome protocol={protocol} value={draft} allowUncertain onChange={value => {setDraft(value); save.reset();}} />
        {parent === null ? null : <label className="flex flex-col gap-1 text-ink-muted">筛选修订原因
          <textarea required aria-label="筛选修订原因" maxLength={10000} rows={3}
            className={`${formInputClass} h-auto resize-y py-1`} value={revisionReason}
            onChange={event => {setRevisionReason(event.target.value); save.reset();}} />
        </label>}
        {canEdit ? <button type="submit" className={`${formPrimaryButtonClass} self-start`}
          disabled={draft.decision === '' || (draft.decision === 'include' && draft.inclusionCriterionIds.length === 0)}
          data-testid="artifact-review-full-save">保存全文资格人工决定</button> : null}
      </fieldset>
      <ArtifactDraftDiscard dirty={editor.dirty} testId="artifact-review-full-decision-discard" onDiscard={() => {
        const next = {draft: screeningOutcomeDraft(parent?.snapshot.request.outcome ?? null), revisionReason: '',
          considered: parent?.snapshot.request.consideredSuggestion ?? null};
        setDraft(next.draft); setRevisionReason(''); setConsidered(next.considered); setEditing(parent === null);
        save.reset(); editor.reset(next);
      }} />
    </form>}
    {save.error === null ? null : <p role="alert" className="text-[var(--st-warn)] break-words">{save.error}</p>}
    {history.error === null ? null : <p role="alert" className="text-[var(--st-warn)] break-words">{history.error}</p>}
    {history.status !== 'ready' ? null : <DetailsMotion data-testid="artifact-review-full-history">
      <summary className="cursor-default text-ink-muted">人工决定修订历史 {history.data!.length} 版</summary>
      <ul className="mt-2 flex flex-col gap-2">{history.data!.map(item => <li key={item.snapshot.id} className="break-words text-ink-muted">
        版本 {item.snapshot.version} {screeningDecisions[item.snapshot.request.outcome.decision]} {item.snapshot.request.outcome.reason}
        <p>{item.snapshot.request.revisionReason}</p><p>记录人 {item.snapshot.actor.id} {item.snapshot.recordedAt}</p>
      </li>)}</ul>
    </DetailsMotion>}
  </section>;
}
