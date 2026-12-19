import {useRef, useState} from 'react';
import {researchProposalCreateSchema, type ResearchProposalCreate} from '../../shared/schemas/research-proposals';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction} from '../app/use-async-resource';
import {ActionButton, formInputClass, formTextAreaClass} from '../shared/form-ui';
import {useArtifactEditorStatus} from './artifact-editor-guard';

/** 仅保存固定领域的提案草稿；不调用领域审核或发布接口。 */
export function ResearchProposalDraft({client, projectId, artifactId, artifactVersion, kind, disabled, onSubmitted}: {
  client: RocClient; projectId: string; artifactId: string; artifactVersion: string;
  kind: ResearchProposalCreate['proposal']['kind']; disabled: boolean; onSubmitted: () => void;
}): React.JSX.Element {
  const [rationale, setRationale] = useState(''), [payload, setPayload] = useState(''), [basis, setBasis] = useState('[]');
  const [validation, setValidation] = useState<string | null>(null);
  const requests = useRef(new Map<string, string>()), busy = useRef(false);
  const submit = useAsyncAction((request: ResearchProposalCreate) => client.api.research.submitResearchProposal(request), {label:'保存科研提案草稿'});
  const dirty = rationale !== '' || payload !== '' || basis !== '[]';
  const {locked} = useArtifactEditorStatus({label:'提案草稿',dirty,pending:submit.pending});
  const reset = (): void => {setRationale('');setPayload('');setBasis('[]');setValidation(null);submit.reset();};
  const save = (): void => {
    if (disabled || locked || busy.current || !dirty) return;
    let request: ResearchProposalCreate;
    try {
      const signature = JSON.stringify([projectId,artifactId,artifactVersion,kind,rationale,payload,basis]);
      let requestId = requests.current.get(signature);
      if (requestId === undefined) {requestId = crypto.randomUUID();requests.current.set(signature,requestId);}
      request = researchProposalCreateSchema.parse({projectId,artifactId,expectedArtifactVersion:artifactVersion,requestId,
        rationale, basis:JSON.parse(basis), proposal:{kind,payload:JSON.parse(payload)}});
    } catch (error) {
      setValidation(error instanceof Error ? error.message : String(error));return;
    }
    setValidation(null);busy.current = true;
    void submit.run(request).then(reply => {busy.current = false;if (reply.ok) {reset();onSubmitted();}});
  };
  return <div className="flex min-w-0 flex-col gap-2" data-testid="host-proposal-draft">
    <label className="flex min-w-0 flex-col gap-1">提案理由
      <textarea className={`${formInputClass} h-auto resize-y py-2`} rows={2} maxLength={12000} value={rationale}
        disabled={disabled || locked || submit.pending} onChange={event=>setRationale(event.target.value)} data-testid="host-proposal-rationale"/>
    </label>
    <label className="flex min-w-0 flex-col gap-1">领域草案 JSON（{kind}）
      <textarea className={formTextAreaClass} rows={8} value={payload} disabled={disabled || locked || submit.pending}
        onChange={event=>setPayload(event.target.value)} data-testid="host-proposal-payload"/>
    </label>
    <label className="flex min-w-0 flex-col gap-1">依据工件与固定版本
      <textarea className={formTextAreaClass} rows={2} value={basis} disabled={disabled || locked || submit.pending}
        onChange={event=>setBasis(event.target.value)} data-testid="host-proposal-basis"/>
    </label>
    {validation === null && submit.error === null ? null : <p role="alert" className="whitespace-pre-wrap break-words text-[var(--st-warn)]">{validation ?? submit.error}</p>}
    <div className="flex flex-wrap gap-2">
      <ActionButton variant="primary" loading={submit.pending} loadingLabel="正在保存草稿" disabled={disabled || locked || !dirty}
        data-testid="host-proposal-submit" onClick={save}>保存提案草稿</ActionButton>
      <ActionButton disabled={submit.pending} onClick={reset} data-testid="host-proposal-discard">放弃草稿</ActionButton>
    </div>
    <p className="text-ink-muted">保存后仍为待审核提案，不会直接写入科研审核结果。</p>
  </div>;
}
