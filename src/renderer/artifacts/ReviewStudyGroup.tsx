import {TechnicalDetails} from '../shared/TechnicalDetails';
import {useDraftUndo} from '../shared/use-draft-undo';
import {ChoiceField} from '../shared/ChoiceField';
import type {ResearchReviewStudiesSave} from '../../shared/schemas/research-review-studies';
import type {ResearchReviewFullTextFrozenPhase} from '../../shared/schemas/research-review-fulltext-screening';
import {formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {useArtifactEditorGuard} from './artifact-editor-guard';

export type StudyGroupDraft = ResearchReviewStudiesSave['groups'][number] & {
  key: string; pendingReport: {hitId: string; sourceNote: string}
};
export function blankStudyGroup(): StudyGroupDraft {
  return {key: crypto.randomUUID(), studyId: '', label: '', reason: '', reports: [], pendingReport: {hitId: '', sourceNote: ''}};
}
export function ReviewStudyGroup({group, index, included, writable, disabled, onChange, onRemove}: {
  group: StudyGroupDraft; index: number; included: NonNullable<ResearchReviewFullTextFrozenPhase['freeze']>['authority']['items'];
  writable: boolean; disabled: boolean; onChange: (group: StudyGroupDraft) => void; onRemove: () => void
}): React.JSX.Element {
  const input = `${formInputClass} border-[0.5px]`, button = `${formSecondaryButtonClass} border-[0.5px]`;
  const label = `研究 ${index + 1}`;
  const {hitId, sourceNote} = group.pendingReport;
  const guard = useArtifactEditorGuard();
  const setPendingReport = (next: StudyGroupDraft['pendingReport']): void => onChange({...group, pendingReport: next});
  const selected = included.find(item => item.hit.id === hitId);
  const duplicate = group.reports.some(report => report.hitId === hitId);
  const undo = useDraftUndo(group, onChange, !writable || disabled);
  return <section className="flex min-w-0 flex-col gap-2 border-t-[0.5px] border-line-default pt-2" data-testid="artifact-review-study-group">
    {undo.notice}
    <h3 className="font-medium">{label}</h3>
    {([['ID', 'studyId'], ['名称', 'label']] as const).map(([suffix, field]) => <label key={field} className="flex flex-col gap-1 text-ink-muted">
      {label}{suffix}<input required maxLength={300} aria-label={`${label}${suffix}`} className={input} value={group[field]}
        onChange={event => onChange({...group, [field]: event.target.value})} />
    </label>)}
    <label className="flex flex-col gap-1 text-ink-muted">{label}身份理由
      <textarea required maxLength={10000} rows={3} aria-label={`${label}身份理由`} className={`${input} h-auto resize-y py-1`}
        value={group.reason} onChange={event => onChange({...group, reason: event.target.value})} />
    </label>
    <label className="flex flex-col gap-1 text-ink-muted">{label}纳入报告
      <ChoiceField aria-label={`${label}纳入报告`} className={input} value={hitId}
        onChange={choiceValue => setPendingReport({hitId: choiceValue, sourceNote})}>
        <option value="">明确选择冻结纳入的报告</option>
        {included.map((item, position) => <option key={item.hit.id} value={item.hit.id}>纳入报告 {position + 1} 原始命中 {item.hit.recordIndex + 1}</option>)}
      </ChoiceField>
    </label>
    <label className="flex flex-col gap-1 text-ink-muted">{label}报告原文说明
      <textarea maxLength={10000} rows={3} aria-label={`${label}报告原文说明`} className={`${input} h-auto resize-y py-1`}
        value={sourceNote} onChange={event => setPendingReport({hitId, sourceNote: event.target.value})} />
    </label>
    {writable ? <button type="button" className={`${button} self-start`} data-testid="artifact-review-study-report-add"
      disabled={selected === undefined || selected.binding === null || duplicate || sourceNote.trim() === '' || group.reports.length >= 1620}
      onClick={() => {
        if (selected === undefined || selected.binding === null || duplicate || sourceNote.trim() === '') return;
        onChange({...group, reports: [...group.reports, {hitId: selected.hit.id, expectedBindingHash: selected.binding.expectedHash, sourceNote}],
          pendingReport: {hitId: '', sourceNote: ''}});
      }}>加入已选纳入报告</button> : null}
    {hitId === '' && sourceNote === '' ? null : <>
      <p className="text-ink-muted" role="status">已填写的报告和说明尚未加入研究。</p>
      <button type="button" className={`${button} self-start`} data-testid="artifact-review-study-report-discard"
        onClick={() => guard.request(() => setPendingReport({hitId: '', sourceNote: ''}), '尚未加入研究的报告选择与原文说明将被放弃。')}>
        放弃未加入的报告
      </button>
    </>}
    <ul className="flex flex-col gap-2">{group.reports.map(report => <li key={report.hitId} className="flex min-w-0 flex-col gap-1">
      <TechnicalDetails label="来源校验信息"><p className="text-ink-muted break-all">命中 {report.hitId} 来源 SHA-256 {report.expectedBindingHash}</p></TechnicalDetails>
      <p className="break-words">{report.sourceNote}</p>
      {writable ? <button type="button" className={`${button} self-start`} onClick={() => undo.remove({...group, reports: group.reports.filter(item => item.hitId !== report.hitId)}, "已移除报告关联")}>移除此报告关联</button> : null}
    </li>)}</ul>
    {writable ? <button type="button" className={`${button} self-start`} onClick={onRemove}>移除此声明研究</button> : null}
  </section>;
}
