import {TechnicalDetails} from '../shared/TechnicalDetails';
import {useDraftUndo} from '../shared/use-draft-undo';
import {ChoiceField} from '../shared/ChoiceField';
import {useState} from 'react';
import type {ResearchArtifactInspectResult} from '../../shared/schemas/research-artifact-inspector';
import {researchClaimSchema} from '../../shared/schemas/research-evidence';
import {researchResponseLocationSchema, type ResearchResponseMatrixSave, type ResearchResponseMatrixInspection} from '../../shared/schemas/research-response-matrix';
import {useAsyncResource} from '../app/use-async-resource';
import {formInputClass, formSecondaryButtonClass, formTextAreaClass} from '../shared/form-ui';
import {responseStatusLabels} from './ResponseMatrixReceipt';

type Row = ResearchResponseMatrixSave['rows'][number];
const input = `${formInputClass} border-[0.5px]`, textarea = `${formTextAreaClass} border-[0.5px] font-sans`;
export function ResponseMatrixRow({row, original, snapshot, report, writable, disabled, onChange, onCandidate}: {
  row: Row; original: boolean; snapshot: ResearchArtifactInspectResult['snapshot']; report: ResearchResponseMatrixInspection['report'];
  writable: boolean; disabled: boolean; onChange: (value: Row) => void; onCandidate: (dirty: boolean) => void
}): React.JSX.Element {
  const [claimId, setClaimId] = useState(''), [start, setStart] = useState(''), [end, setEnd] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const claim = report.material.claims.find(item => item.id === claimId);
  const digest = useAsyncResource(claim === undefined ? null : `response:claim:${report.artifactVersion}:${claim.id}`, async () => {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(researchClaimSchema.parse(claim))));
    return {ok: true as const, data: Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')};
  }, {label: '核对修改稿位置'});
  const sources = [...new Map([...snapshot.evidence, ...report.material.evidence].map(source => [source.evidence.id, source])).values()];
  const candidate = (): void => {onCandidate(true); setValidation(null);};
  const clear = (): void => {setClaimId(''); setStart(''); setEnd(''); setValidation(null); onCandidate(false);};
  const findingLink = row.finding;
  const originalReview = report.scientificReviews.find(review => review.artifactId === findingLink?.artifactId);
  const finding = originalReview?.output.kind === 'reviewer'
    ? originalReview.output.findings.find(item => item.id === findingLink?.findingId) : undefined;
  const verifiers = report.scientificReviews.filter(review => review.status === 'current' &&
    review.manuscriptArtifactId === report.artifactId && review.output.kind === 'verifier');
  const undo = useDraftUndo({row, claimId, start, end}, next => {
    onChange(next.row); setClaimId(next.claimId); setStart(next.start); setEnd(next.end); setValidation(null);
    onCandidate(next.claimId !== '' || next.start !== '' || next.end !== '');
  }, !writable || disabled);
  return <fieldset disabled={!writable || disabled} className="flex min-w-0 flex-col gap-3" data-testid="artifact-response-row">
    {undo.notice}
    <legend className="mb-2 break-all font-medium">意见 {row.commentId}</legend>
    <label className="flex min-w-0 flex-col gap-1 text-ink-muted">审稿人{original ? '（原始记录，只读）' : ''}
      <input required maxLength={300} aria-label="审稿人" className={input} readOnly={original} value={row.reviewer}
        onChange={event => onChange({...row, reviewer: event.target.value})}/>
    </label>
    <label className="flex min-w-0 flex-col gap-1 text-ink-muted">原始审稿意见{original ? '（只读）' : ''}
      <textarea required maxLength={12000} rows={4} aria-label="原始审稿意见" className={textarea} readOnly={original} value={row.comment}
        onChange={event => onChange({...row, comment: event.target.value})}/>
    </label>
    {finding === undefined ? null : <div className="flex min-w-0 flex-col gap-1" data-testid="artifact-response-linked-finding">
      <p className="text-ink-muted">{originalReview?.status === 'stale' ? '历史审稿意见' : '独立审稿意见'}</p>
      <p className="break-words">修改建议：{finding.action}</p><p className="break-words">验收条件：{finding.acceptance}</p>
    </div>}
    <label className="flex min-w-0 flex-col gap-1 text-ink-muted">人工处理状态
      <ChoiceField aria-label="人工处理状态" className={input} value={row.status}
        onChange={choiceValue => onChange({...row, status: choiceValue as Row['status'],
          ...(findingLink === undefined ? {} : {finding: {...findingLink, reverification: choiceValue === 'addressed' ? findingLink.reverification : null}})})}>
        {Object.entries(responseStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </ChoiceField>
    </label>
    {findingLink === undefined || row.status !== 'addressed' ? null : <label className="flex min-w-0 flex-col gap-1 text-ink-muted">当前稿件核验记录
      <ChoiceField required aria-label="当前稿件核验记录" className={input}
        value={verifiers.some(review => review.artifactId === findingLink.reverification?.artifactId && review.reportHash === findingLink.reverification.reportHash)
          ? findingLink.reverification!.artifactId : ''} onChange={choiceValue => {
          const verifier = verifiers.find(review => review.artifactId === choiceValue);
          onChange({...row, finding: {...findingLink, reverification: verifier === undefined ? null : {artifactId: verifier.artifactId, reportHash: verifier.reportHash}}});
        }}>
        <option value="">{verifiers.length === 0 ? '当前稿件尚无有效核验记录' : '选择核验记录'}</option>
        {verifiers.map(review => <option key={review.artifactId} value={review.artifactId}>{review.producer.role} / {review.producer.modelId}</option>)}
      </ChoiceField>
    </label>}
    <label className="flex min-w-0 flex-col gap-1 text-ink-muted">审稿回复或未采纳理由
      <textarea required={row.status !== 'open'} maxLength={12000} rows={5} aria-label="审稿回复或未采纳理由"
        className={textarea} value={row.response} onChange={event => onChange({...row, response: event.target.value})}/>
    </label>
    <h3 className="font-medium">修改稿位置</h3>
    <ul className="flex min-w-0 flex-col gap-2" data-testid="artifact-response-locations">
      {row.locations.map((location, index) => <li className="min-w-0 break-words" key={`${location.claimId}:${location.start}:${location.end}`}>
        <p className="break-all">{location.claimId}，字符 {location.start}–{location.end}</p>
        <p className="whitespace-pre-wrap">{location.text}</p>
        {writable ? <button type="button" className={formSecondaryButtonClass} onClick={() => undo.remove({row: {...row,
          locations: row.locations.filter((_, position) => position !== index)}, claimId, start, end}, "已移除修改稿位置")}>移除此位置</button> : null}
      </li>)}
    </ul>
    <label className="flex min-w-0 flex-col gap-1 text-ink-muted">选择修改稿段落
      <ChoiceField aria-label="选择修改稿段落" className={input} value={claimId}
        onChange={choiceValue => {setClaimId(choiceValue); setStart(''); setEnd(''); candidate();}}>
        <option value="">请选择</option>
        {report.material.claims.map(item => <option key={item.id} value={item.id}>{item.content}</option>)}
      </ChoiceField>
    </label>
    {claim === undefined ? null : <div className="flex min-w-0 flex-col gap-2">
      <p className="whitespace-pre-wrap break-words" data-testid="artifact-response-current-text">{claim.content}</p>
      <p className="text-ink-muted">字符位置从 0 开始，结束位置不包含在选区内。</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-ink-muted">起始字符
          <input type="number" min={0} max={claim.content.length - 1} step={1} aria-label="起始字符" className={input} value={start}
            onChange={event => {setStart(event.target.value); candidate();}}/>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-ink-muted">结束字符
          <input type="number" min={1} max={claim.content.length} step={1} aria-label="结束字符" className={input} value={end}
            onChange={event => {setEnd(event.target.value); candidate();}}/>
        </label>
      </div>
      {writable ? <button type="button" className={`${formSecondaryButtonClass} self-start`} data-testid="artifact-response-whole-paragraph"
        onClick={() => {setStart('0'); setEnd(String(claim.content.length)); candidate();}}>选择整段</button> : null}
      {start === '' || end === '' ? null : <p className="whitespace-pre-wrap break-words" data-testid="artifact-response-selected-text">
        {claim.content.slice(Number(start), Number(end))}
      </p>}
    </div>}
    {digest.error === null ? null : <p role="alert" className="text-[var(--st-warn)]">{digest.error}</p>}
    <div className="flex flex-wrap gap-2">
      {writable ? <button type="button" className={formSecondaryButtonClass} disabled={disabled || digest.status !== 'ready' || start === '' || end === ''}
        data-testid="artifact-response-location-add" onClick={() => {
          if (claim === undefined || digest.status !== 'ready') return;
          const parsed = researchResponseLocationSchema.safeParse({claimId: claim.id, claimHash: digest.data,
            start: Number(start), end: Number(end), text: claim.content.slice(Number(start), Number(end))});
          if (!parsed.success || Number(end) > claim.content.length) {setValidation('请选择段落中的有效字符范围。'); return;}
          onChange({...row, locations: [...row.locations.filter(location => location.claimId !== parsed.data.claimId ||
            location.start !== parsed.data.start || location.end !== parsed.data.end), parsed.data]});
          clear();
        }}>关联此位置</button> : null}
      {writable ? <button type="button" className={formSecondaryButtonClass} data-testid="artifact-response-location-clear" onClick={() => undo.remove({row, claimId: '', start: '', end: ''}, "已清空待关联位置")}>清空待关联位置</button> : null}
    </div>
    {validation === null ? null : <p role="alert" className="text-[var(--st-warn)]">{validation}</p>}
    <h3 className="font-medium">关联证据</h3>
    {sources.length === 0 ? <p className="text-ink-muted">当前工件没有可选证据。</p> : <div className="flex min-w-0 flex-col gap-2">
      {sources.map(source => <div key={source.evidence.id} className="flex min-w-0 flex-col gap-1">
        <label className="flex min-w-0 items-start gap-2 text-ink-muted">
          <input type="checkbox" className="mt-1 shrink-0" checked={row.evidenceIds.includes(source.evidence.id)}
            disabled={disabled || (source.referenceStatus !== 'recorded' && !row.evidenceIds.includes(source.evidence.id))} aria-label={`关联证据 ${source.evidence.title}，${source.evidence.locator}`} data-evidence-id={source.evidence.id}
            onChange={event => onChange({...row, evidenceIds: event.target.checked ? [...row.evidenceIds, source.evidence.id] :
              row.evidenceIds.filter(id => id !== source.evidence.id)})}/>
          <span className="min-w-0 break-words">{source.evidence.title}
            <span className="block break-words">{source.evidence.locator}</span>
            {source.referenceStatus === 'recorded' ? null : <span className="block">来源已变化</span>}
          </span>
        </label>
        <TechnicalDetails><p className="break-all">证据标识 {source.evidence.id}</p></TechnicalDetails>
      </div>)}
    </div>}
  </fieldset>;
}
