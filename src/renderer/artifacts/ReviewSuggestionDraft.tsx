import {useRef, useState} from 'react';
import {researchReviewScreeningOutcomeSchema} from '../../shared/schemas/research-review-screening';
import type {ResearchReviewScreeningSuggestionCreate} from '../../shared/schemas/research-review-screening';
import type {IpcResult} from '../../shared/types';
import {useAsyncAction} from '../app/use-async-resource';
import {formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {ArtifactDraftDiscard, useArtifactDraft} from './artifact-editor-guard';

type Outcome = ResearchReviewScreeningSuggestionCreate['outcome'];

/** Only the outcome is untrusted draft input. The parent binds the selected source and revisions. */
export function ReviewSuggestionDraft({writable, onSubmit, onSaved, onPending}: {
  writable: boolean;
  onSubmit: (outcome: Outcome, requestId: string) => Promise<IpcResult<unknown>>;
  onSaved: () => void;
  onPending: (pending: boolean) => void;
}): React.JSX.Element {
  const [text, setText] = useState('');
  const busy = useRef(false), requests = useRef(new Map<string, string>());
  const editor = useArtifactDraft('助手筛选草稿', {text}, busy);
  const submit = useAsyncAction(async () => {
    let value: unknown;
    try {value = JSON.parse(text);}
    catch {throw new Error('草稿必须是筛选 outcome JSON。');}
    const parsed = researchReviewScreeningOutcomeSchema.safeParse(value);
    if (!parsed.success) throw new Error('草稿只能包含合法的筛选 outcome，不能携带项目、来源或审核身份。');
    const signature = JSON.stringify(parsed.data);
    let requestId = requests.current.get(signature);
    if (requestId === undefined) {requestId = crypto.randomUUID(); requests.current.set(signature, requestId);}
    return onSubmit(parsed.data, requestId);
  }, {label: '提交助手筛选草稿'});
  return <form className="flex min-w-0 flex-col gap-2" onSubmit={event => {
    event.preventDefault();
    if (!writable || busy.current || editor.isLocked() || text.trim() === '') return;
    busy.current = true; onPending(true);
    void submit.run().then(result => {
      busy.current = false; onPending(false);
      if (result.ok) {editor.saved(); onSaved();}
    });
  }}>
    <fieldset disabled={!writable || submit.pending || editor.locked} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">助手筛选草稿
        <textarea aria-label="助手筛选草稿" value={text} maxLength={16000} rows={4}
          className={`${formInputClass} h-auto resize-y py-1`} onChange={event => {setText(event.target.value); submit.reset();}} />
      </label>
      <button type="submit" data-testid="review-suggestion-draft-submit" className={`${formSecondaryButtonClass} self-start`}
        disabled={text.trim() === ''}>{submit.pending ? '正在提交…' : '提交助手草稿'}</button>
    </fieldset>
    <p className="text-ink-muted">仅保存未审核建议，不替代人工筛选。项目、准则和来源版本由当前记录绑定。</p>
    {submit.error === null ? null : <p role="alert" className="text-[var(--st-warn)] break-words">{submit.error}</p>}
    <ArtifactDraftDiscard dirty={editor.dirty} testId="review-suggestion-draft-discard" onDiscard={() => {
      setText(''); submit.reset(); editor.reset({text: ''});
    }} />
  </form>;
}
