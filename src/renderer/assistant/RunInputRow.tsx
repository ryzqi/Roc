import {useState} from 'react';
import {ActionButton, formInputClass} from '../shared/form-ui';
import type {RunInputReceipt} from './session-store';

export function RunInputRow({item, active, busy, onChange, onCorrect}: {
  item: RunInputReceipt; active: boolean; busy: boolean;
  onChange: (item: RunInputReceipt, content: string | null) => Promise<boolean>;
  onCorrect?: (text: string) => Promise<boolean>;
}): React.JSX.Element {
  const [draft, setDraft] = useState<{revision: number; text: string} | null>(null);
  const editable = active && item.status === 'queued' && item.revision != null;
  const taken = item.status === 'claimed' || item.status === 'consumed';
  const label = item.status === 'withdrawn' ? '已撤回' : item.status === 'consumed' ? '已送入上下文' :
    item.status === 'claimed' ? '已领取，无法撤回' : active ? '已排队' : '未送入上下文，运行已结束';
  const text = draft?.text.trim() ?? '';
  return <li data-testid="assistant-run-input" data-status={item.status}>
    <div className="flex flex-wrap items-center justify-between gap-2 text-ink-muted">
      <span>{item.kind === 'steer' ? '纠正当前任务' : '完成后追加'}</span>
      <span role="status">{label}</span>
    </div>
    {item.status === 'withdrawn' ? null : <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-ink-primary">{item.content}</p>}
    {draft === null ? !editable ? null : <div className="form-action-row">
      <ActionButton disabled={busy} onClick={() => setDraft({revision: item.revision!, text: item.content})}>编辑</ActionButton>
      <ActionButton disabled={busy} onClick={() => void onChange(item, null)}>撤回</ActionButton>
    </div> : <div className="flex min-w-0 flex-col gap-1">
      <textarea aria-label="编辑补充指令" className={formInputClass} rows={2} maxLength={32000} disabled={busy}
        value={draft.text} onChange={event => setDraft({...draft, text: event.target.value})}/>
      <div className="form-action-row">
        {editable && item.revision === draft.revision ?
          <ActionButton disabled={busy || !text || text === item.content} onClick={async () => {
            if (await onChange(item, text)) setDraft(null);
          }}>保存修改</ActionButton> : taken && onCorrect ?
          <ActionButton disabled={busy || !text} onClick={async () => {
            if (await onCorrect(text)) setDraft(null);
          }}>补充纠正</ActionButton> : <span role="status">原指令已变化，请复制保留草稿。</span>}
        <ActionButton disabled={busy} onClick={() => setDraft(null)}>放弃修改</ActionButton>
      </div>
    </div>}
  </li>;
}
