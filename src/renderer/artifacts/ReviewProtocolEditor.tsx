import {useFormProblem, protocolField} from './use-form-problem';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import {useEffect, useRef, useState} from 'react';
import type {ResearchReviewProtocolInspection, ResearchReviewProtocolSaveRequest, ResearchReviewProtocolFreezeRequest} from '../../shared/schemas/research-systematic-review';
import {researchReviewProtocolSaveRequestSchema} from '../../shared/schemas/research-systematic-review';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction} from '../app/use-async-resource';
import {formInputClass, formPrimaryButtonClass, formSecondaryButtonClass} from '../shared/form-ui';
import {emptyReviewProtocolBody, type ReviewProtocolDraft, type ReviewProtocolDrafts} from './review-protocol-draft';
import {ReviewProtocolFields} from './ReviewProtocolFields';
import {useArtifactEditorStatus} from './artifact-editor-guard';

const button = formSecondaryButtonClass;
export function ReviewProtocolEditor({client, projectId, current, writable, drafts, onPending, onSaved}: {
  client: RocClient; projectId: string; current: ResearchReviewProtocolInspection | null;
  writable: boolean; drafts: ReviewProtocolDrafts; onPending: (pending: boolean) => void;
  onSaved: (inspection: ResearchReviewProtocolInspection) => void
}): React.JSX.Element {
  const draftKey = JSON.stringify([projectId, current?.version.id ?? null]);
  const [draft, setDraft] = useState<ReviewProtocolDraft>(() => drafts.get(draftKey) ?? {
    body: current === null ? emptyReviewProtocolBody() : current.version.body,
    deviationReason: '', reviewNote: '', editing: current === null,
    saveRequestId: crypto.randomUUID(), freezeRequestId: crypto.randomUUID()
  });
  const problem = useFormProblem();
  const [showRetainedDraft, setShowRetainedDraft] = useState(false);
  const busy = useRef(false);
  const activity = useArtifactEditorStatus({
    label: '综述协议', dirty: false, unloadDirty: drafts.has(draftKey), pending: () => busy.current
  });
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const save = useAsyncAction((input: ResearchReviewProtocolSaveRequest) => client.api.research.saveReviewProtocol(input), {label: '保存综述协议'});
  const freeze = useAsyncAction((input: ResearchReviewProtocolFreezeRequest) => client.api.research.freezeReviewProtocol(input), {label: '冻结综述协议'});
  const pending = save.pending || freeze.pending;
  const editable = writable && (current === null || current.isLatest) && draft.editing;
  const historicalDraft = draft.editing && current !== null && !current.isLatest;
  const displayDraft = draft.editing && (!historicalDraft || showRetainedDraft);
  const update = (change: Partial<ReviewProtocolDraft>): void => {
    if (busy.current || activity.isLocked()) return;
    const next = {...draft, ...change, saveRequestId: crypto.randomUUID(), freezeRequestId: crypto.randomUUID()};
    drafts.set(draftKey, next); setDraft(next); problem.clear(); save.reset(); freeze.reset();
  };
  const begin = (): void => {busy.current = true; onPending(true); drafts.set(draftKey, draft);};
  const finish = (result: {ok: true; data: ResearchReviewProtocolInspection} | {ok: false; error: string}): void => {
    busy.current = false;
    if (!mounted.current) return;
    onPending(false);
    if (result.ok) {drafts.delete(draftKey); onSaved(result.data);}
  };
  return <section className="flex min-w-0 flex-col gap-3 pt-4" data-testid="artifact-review-protocol-editor">
    {current === null ? null : <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ink-muted" data-testid="artifact-review-protocol-state">
        <dt>协议状态</dt><dd>{current.freeze === null ? '草稿' : '已冻结'}{current.isLatest ? ' 当前版本' : ' 历史版本'}</dd>
        <dt>版本</dt><dd>{current.version.version}</dd>
        <dt>记录时间</dt><dd>{current.version.recordedAt}</dd>
        {current.version.deviationReason === null ? null : <><dt>修订说明</dt><dd className="break-words">{current.version.deviationReason}</dd></>}
        {current.freeze === null ? null : <><dt>冻结时间</dt><dd>{current.freeze.frozenAt}</dd>
          <dt>审核说明</dt><dd className="break-words">{current.freeze.request.reviewNote}</dd></>}
      </dl>
      <TechnicalDetails label="来源校验信息" testId="artifact-review-protocol-details-toggle">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt>记录来源标识</dt><dd className="break-all">{current.version.actor.id}</dd>
          {current.freeze === null ? null : <><dt>审核来源标识</dt><dd className="break-all">{current.freeze.actor.id}</dd></>}
        </dl>
      </TechnicalDetails>
      {!writable || !current.isLatest || draft.editing ? null : <button type="button" className={`${button} self-start`}
        disabled={pending || activity.locked} data-testid="artifact-review-revise" onClick={() => update({editing: true})}>修订协议</button>}
    </>}
    {!draft.editing ? null : <p role="status" data-testid="artifact-review-draft-status">{displayDraft ? '未保存草稿' : '未保存草稿已保留'}</p>}
    {!historicalDraft ? null : <button type="button" className={`${button} self-start`}
      data-testid="artifact-review-retained-draft-toggle" onClick={() => setShowRetainedDraft(value => !value)}>
      {showRetainedDraft ? '返回历史版本' : '查看未保存草稿'}
    </button>}
    <form ref={problem.form} noValidate onSubmit={event => {
      event.preventDefault();
      if (!editable || busy.current || activity.isLocked()) return;
      const input: ResearchReviewProtocolSaveRequest = {
        projectId, requestId: draft.saveRequestId, protocolId: current?.version.protocolId ?? null,
        expectedVersionId: current?.version.id ?? null, expectedVersionHash: current?.versionHash ?? null,
        body: draft.body, deviationReason: current === null ? null : draft.deviationReason
      };
      const parsed = researchReviewProtocolSaveRequestSchema.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (issue.message === 'review_database_duplicate') {
          const row = draft.body.databases.findIndex(({source}, index, rows) => rows.findIndex(row => row.source === source) < index);
          if (row >= 0) {problem.show('数据库', '已选择此数据库，请合并检索式或改选其他数据库。', `数据库 ${row + 1}`); return;}
        }
        const index = issue.path[2];
        if (issue.path[1] === 'databases' && typeof index === 'number' &&
            (issue.message === 'literature_collection_scope_required' || issue.path[3] === 'collections')) {
          const source = draft.body.databases[index].source;
          problem.report(issue, source === 'acl' ? 'ACL 集合（如 2025.acl）' : 'CVF 集合（如 CVPR2025）', `数据库 ${index + 1}`);
          return;
        }
        if (issue.message === 'review_query_duplicate') {
          for (const [index, database] of draft.body.databases.entries()) {
            const at = database.queries.findIndex((query, i) => database.queries.some((value, j) => j < i && value.trim() === query.trim()));
            if (at >= 0) {problem.report(issue, `检索式 ${at + 1}`, `数据库 ${index + 1}`); return;}
          }
        }
        problem.report(issue, ...protocolField(issue)); return;
      }
      begin(); void save.run(parsed.data).then(finish);
    }} className="flex min-w-0 flex-col gap-3" data-testid="artifact-review-save-form">
      <ReviewProtocolFields writable={editable} body={displayDraft || current === null ? draft.body : current.version.body} disabled={!editable || pending || activity.locked}
        onChange={body => update({body})} />
      {!displayDraft || current === null ? null : <label className="flex flex-col gap-1 text-ink-muted">修订原因
        <textarea aria-label="修订原因" required maxLength={10000} rows={3} disabled={!editable || pending || activity.locked} value={draft.deviationReason}
          className={`${formInputClass} h-auto py-1 resize-y`} onChange={event => update({deviationReason: event.target.value})} />
      </label>}
      {!editable ? null : (writable ? <button type="submit" className={`${formPrimaryButtonClass} self-start`} disabled={pending || activity.locked}
        data-testid="artifact-review-save">{pending ? '正在保存…' : current === null ? '保存协议草稿' : '保存新版本'}</button> : null)}
    </form>
    {problem.feedback}
    {save.error === null ? null : <p role="alert" className="text-[var(--st-warn)] break-words">{save.error}</p>}
    {current === null || !writable || !current.isLatest || current.freeze !== null || draft.editing ? null :
      <form className="flex flex-col gap-2 pt-4" data-testid="artifact-review-freeze-form" onSubmit={event => {
        event.preventDefault();
        if (busy.current || activity.isLocked()) return;
        const input = {projectId, requestId: draft.freezeRequestId, versionId: current.version.id,
          expectedVersionHash: current.versionHash, reviewNote: draft.reviewNote};
        begin(); void freeze.run(input).then(finish);
      }}>
        <label className="flex flex-col gap-1 text-ink-muted">人工审核说明
          <textarea aria-label="人工审核说明" required maxLength={10000} disabled={pending || activity.locked} rows={3} className={`${formInputClass} h-auto py-1 resize-y`}
            value={draft.reviewNote} onChange={event => update({reviewNote: event.target.value})} />
        </label>
        {writable ? <button type="submit" disabled={pending || activity.locked || draft.reviewNote.trim() === ''} className={`${formPrimaryButtonClass} self-start`}
          data-testid="artifact-review-freeze">确认并冻结此版本</button> : null}
      </form>}
    {freeze.error === null ? null : <p role="alert" className="text-[var(--st-warn)] break-words">{freeze.error}</p>}
  </section>;
}
