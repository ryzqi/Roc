import {DetailsMotion} from '../shared/DetailsMotion';
import type {WikiPagesProps} from './wiki-page-presentation';
import type {WikiTemplate} from '../../shared/schemas/research-wiki-pages';
import {useEffect, useRef, useState} from 'react';

import {SegmentedControl} from '../shared/SegmentedControl';
import {SelectMenu} from '../shared/SelectMenu';
import {ToolPopover} from '../shared/ToolPopover';

import {useAsyncAction} from '../app/use-async-resource';

import {ActionButton, formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';

import {useLiteratureEditor} from './literature-editor-guard';

import {templateEntries} from './wiki-page-presentation';

const button = formSecondaryButtonClass;
const field = formInputClass;
type CreateDraft = {title: string; kind: 'topic' | 'comparison' | 'dispute';
  template: Exclude<WikiTemplate, 'paper_source'>; evidenceIds: string[]; claimIds: string[]};
const emptyCreateDraft = (template: CreateDraft['template']): CreateDraft => ({title: '', kind: 'topic', template, evidenceIds: [], claimIds: []});

export function WikiCreatePage({client, projectId, snapshot, writable, defaultTemplate, onClose, onCreated}: Pick<WikiPagesProps, 'client' | 'projectId' | 'snapshot' | 'writable'> & {
  defaultTemplate: CreateDraft['template']; onClose: () => void; onCreated: (id: string) => void}): React.JSX.Element {
  const [draft, setDraft] = useState<CreateDraft>(() => emptyCreateDraft(defaultTemplate));
  const current = useRef(draft), submitting = useRef(false), mounted = useRef(true);
  const {title, kind, template, evidenceIds, claimIds} = draft;
  const [filter, setFilter] = useState(''), [offset, setOffset] = useState(0);
  const create = useAsyncAction((value: CreateDraft) => client.api.research.createWiki({projectId, ...value}), {label: '创建 Wiki 页'});
  const editor = useLiteratureEditor({label: 'Wiki 主题草稿', dirty: () => current.current.title !== '' ||
    current.current.kind !== 'topic' || current.current.template !== defaultTemplate ||
    current.current.evidenceIds.length + current.current.claimIds.length > 0,
    busy: () => submitting.current, discard: () => {
      current.current = emptyCreateDraft(defaultTemplate); setDraft(current.current); create.reset(); editor.notify();
    }});
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const change = (patch: Partial<CreateDraft>): void => {
    if (!writable || submitting.current) return;
    current.current = {...current.current, ...patch}; setDraft(current.current); editor.notify();
  };
  const submit = async (): Promise<void> => {
    const value = current.current;
    if (!writable || submitting.current || !value.title.trim() || value.evidenceIds.length + value.claimIds.length === 0) return;
    submitting.current = true; editor.notify();
    try {
      const result = await create.run(value);
      if (!mounted.current || !result.ok) return;
      current.current = emptyCreateDraft(defaultTemplate); onCreated(result.data.page.id);
    } finally {
      submitting.current = false;
      if (mounted.current) editor.notify();
    }
  };
  const disabled = !writable || create.pending;
  const choices = (snapshot?.sources ?? []).filter(source => source.referenceStatus === 'recorded' &&
    `${source.evidence.title}\n${source.evidence.excerpt}`.toLowerCase().includes(filter.toLowerCase()));
  return <form className="space-y-3" data-testid="wiki-create" aria-busy={create.pending} onSubmit={event => {event.preventDefault(); void submit();}}>
    <h3 className="text-[length:var(--font-h3-size)] font-medium">新建主题页</h3>
    <label className="flex flex-col gap-2 text-xs">标题<input aria-label="页面标题" className={field} value={title} maxLength={300} required readOnly={!writable} disabled={create.pending} onChange={event => change({title: event.target.value})}/></label>
    {writable ? <ToolPopover label="更改模板" disabled={disabled}>
      <div className="flex flex-col gap-3">
        <SegmentedControl ariaLabel="页面类型" value={kind} disabled={disabled} onChange={next => change({kind: next})}
          options={[{value: 'topic', label: '主题'}, {value: 'comparison', label: '比较'}, {value: 'dispute', label: '争议'}]}/>
        <SelectMenu label="页面模板" value={template} disabled={disabled} onChange={next => change({template: next})}
          options={templateEntries.filter((entry): entry is [Exclude<WikiTemplate, 'paper_source'>, string] => entry[0] !== 'paper_source').map(([value, label]) => ({value, label}))}/>
      </div>
    </ToolPopover> : null}
    <label className="flex flex-col gap-2 text-xs">选择原始证据（最多 50 条）<input aria-label="筛选原始证据" className={field} value={filter} disabled={create.pending}
      onChange={event => {setFilter(event.target.value); setOffset(0);}}/></label>
    <div className="ui-scroll-region max-h-52 rounded-control border-[0.5px] border-line-default p-2">
      {choices.slice(offset, offset + 20).map(source => <label key={source.evidence.id} className="flex items-start gap-2 py-1 text-xs">
        <input type="checkbox" checked={evidenceIds.includes(source.evidence.id)} disabled={disabled || (!evidenceIds.includes(source.evidence.id) && evidenceIds.length >= 50)}
          onChange={event => change({evidenceIds: event.target.checked ? [...current.current.evidenceIds, source.evidence.id] :
            current.current.evidenceIds.filter(id => id !== source.evidence.id)})}/>
        <span className="min-w-0 break-words">
          <span className="flex flex-wrap gap-x-2"><span>{source.evidence.title}</span><span className="text-ink-muted">{source.evidence.locator}</span></span>
          <span className="block text-ink-muted">{source.evidence.excerpt.slice(0, 160)}</span>
        </span>
      </label>)}
      {choices.length === 0 && <p className="text-xs">没有符合条件的有效证据。</p>}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs"><span className="tabular-nums">已选 {evidenceIds.length} 条</span><button type="button" className={button} disabled={create.pending || offset === 0} onClick={() => setOffset(v => Math.max(0, v - 20))}>前 20 条</button>
      <button type="button" className={button} disabled={create.pending || offset + 20 >= choices.length} onClick={() => setOffset(v => v + 20)}>后 20 条</button></div>
    <DetailsMotion><summary className="cursor-default text-xs">关联主张（可选）</summary>
      {(snapshot?.claims ?? []).filter(claim => claim.evidenceIds.some(id => evidenceIds.includes(id))).slice(0, 50).map(claim =>
        <label key={claim.id} className="flex items-start gap-2 py-1 text-xs"><input type="checkbox" checked={claimIds.includes(claim.id)} disabled={disabled}
          onChange={event => change({claimIds: event.target.checked ? [...current.current.claimIds, claim.id] :
            current.current.claimIds.filter(id => id !== claim.id)})}/><span>{claim.content.slice(0, 200)}</span></label>)}
    </DetailsMotion>
    <FeedbackMotion>{create.error && <ActionStatus state="error">{create.error}</ActionStatus>}</FeedbackMotion>
    <div className="flex flex-wrap gap-2">{writable ? <ActionButton variant="primary" type="submit" aria-label="创建草稿" loading={create.pending} loadingLabel="正在创建草稿…"
      disabled={disabled || title.trim() === '' || evidenceIds.length + claimIds.length === 0}>创建草稿</ActionButton> : null}
      <button type="button" className={button} disabled={create.pending} onClick={() => editor.request(onClose, '继续将放弃尚未创建的 Wiki 主题草稿。')}>取消</button></div>
  </form>;
}
