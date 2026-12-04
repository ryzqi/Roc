import {DetailsMotion} from '../../shared/DetailsMotion';
import {TechnicalDetails} from '../../shared/TechnicalDetails';
import {ChoiceField} from '../../shared/ChoiceField';
import {useEffect, useRef, useState} from 'react';
import type {TaskFactsSave} from '../../../shared/schemas/research-task-facts';
import {useAsyncAction, useAsyncResource} from '../../app/use-async-resource';
import {FormSection, formPrimaryButtonClass, formSecondaryButtonClass, formSelectClass, formTextAreaClass} from '../../shared/form-ui';
import type {RocClient} from '../../shared/roc-client';
import {useManagementEditor, useManagementEditorDraft} from '../../management/management-editor-guard';

type Fact = TaskFactsSave['entries'][number];
const kinds: Record<Fact['kind'], string> = {
  constraint: '已确认约束', source_version: '来源版本', human_decision: '人工决定', hypothesis: '未验证假设',
  todo: '待办', counterevidence: '反证', evaluation_condition: '评估条件', correction: '用户纠正'
};
const states = {active: '有效记录', resolved: '已完成', superseded: '已替代'};
const sourceLabels = {user: '用户', artifact: '工件', document: '文档', execution: '执行'};
const reasons: Record<string, string> = {
  artifact_version_changed: '工件版本已改变', document_source_changed: '文档来源已改变', document_parse_changed: '解析版本已改变',
  document_unlinked: '文档已取消项目关联', execution_unlinked: '执行关联已移除', execution_manifest_changed: '执行快照已改变', source_missing: '来源已删除'
};

export function TaskFactsPanel({client, projectId, taskId}: {client: RocClient; projectId: string; taskId: string}): React.JSX.Element {
  const resource = useAsyncResource(JSON.stringify(['task-facts', projectId, taskId]),
    () => client.api.research.getTaskFacts({projectId, taskId}), {label: '读取任务事实'});
  const action = useAsyncAction((request: TaskFactsSave) => client.api.research.saveTaskFacts(request), {label: '保存任务事实'});
  const [kind, setKind] = useState<Fact['kind']>('constraint');
  const [content, setContent] = useState('');
  const fields = useRef({kind, content});
  const saving = useRef(false);
  const guard = useManagementEditor();
  useManagementEditorDraft({
    label: '任务事实',
    dirty: () => fields.current.content.trim().length > 0,
    busy: () => saving.current,
    discard: () => {
      if (saving.current) return;
      fields.current.content = '';
      setContent('');
    }
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useAsyncResource(historyOpen ? JSON.stringify(['task-facts-history', projectId, taskId]) : null,
    () => client.api.research.getTaskFactsHistory({projectId, taskId, beforeRevision: null, limit: 50}), {label: '读取事实历史'});
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const reload = resource.reload;
  useEffect(() => client.api.research.onTaskUpdated(event => {
    if (event.projectId === projectId && event.taskId === taskId) reload();
  }), [client, projectId, taskId, reload]);
  const entries = resource.data?.snapshot?.entries ?? [];
  const locked = action.pending || resource.status !== 'ready';
  const save = async (next: Fact[], clearDraft: boolean): Promise<void> => {
    if (saving.current || resource.status !== 'ready' || (!clearDraft && fields.current.content.trim().length > 0)) return;
    saving.current = true;
    guard.notify();
    try {
      const result = await action.run({projectId, taskId, expectedRevision: resource.data?.snapshot?.revision ?? 0, entries: next});
      if (!mounted.current || !result.ok) return;
      if (clearDraft) {
        fields.current.content = '';
        setContent('');
      }
      resource.reload();
      history.reload();
    } finally {
      saving.current = false;
      if (mounted.current) guard.notify();
    }
  };
  return <FormSection title="任务事实" testId="mgmt-task-facts">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-ink-muted tabular-nums">版本 {resource.data?.snapshot?.revision ?? 0}</span>
      <button type="button" className={formSecondaryButtonClass} disabled={action.pending}
        data-testid="mgmt-task-facts-refresh" onClick={() => {if (!saving.current) resource.reload();}}>刷新事实</button>
      <button type="button" className={formSecondaryButtonClass} aria-expanded={historyOpen}
        onClick={() => setHistoryOpen(value => !value)}>修订历史</button>
    </div>
    {resource.status === 'loading' ? <p role="status">读取事实中…</p> : null}
    {resource.error === null ? null : <p role="alert" className="break-words text-[var(--st-bad)]">{resource.error}</p>}
    {action.error === null ? null : <p role="alert" className="break-words text-[var(--st-bad)]">{action.error}</p>}
    {resource.status === 'ready' && entries.length === 0 ? <p className="text-ink-muted">尚无任务事实。</p> : null}
    <ol className="grid gap-3">
      {entries.map(entry => <li key={entry.id} className="grid gap-2 py-2" data-testid="mgmt-task-fact">
        <div className="flex flex-wrap justify-between gap-2"><span>{kinds[entry.kind]}</span><span className="text-ink-muted">{states[entry.state]}</span></div>
        <p className="select-text whitespace-pre-wrap break-words">{entry.content}</p>
        <ul className="grid select-text gap-2 text-ink-muted text-[length:var(--font-meta-size)]" aria-label="事实出处">
          {entry.sources.map((source, index) => {
            const freshness = resource.data?.freshness.find(row => row.entryId === entry.id && row.sourceIndex === index);
            const locator = source.kind === 'user' ? source.locator : source.kind === 'artifact' ? `${source.artifactId} / ${source.version}`
              : source.kind === 'document' ? `${source.documentId} / ${source.sourceHash} / ${source.parseId ?? '未解析'}`
                : `${source.executionKind} / ${source.executionId} / ${source.manifestHash}`;
            return <li key={index} className="break-all">
              {sourceLabels[source.kind]} {source.kind === 'user' ? locator :
                <TechnicalDetails label="来源校验信息"><p className="break-all">{locator}</p></TechnicalDetails>}
              {freshness?.state === 'expired' ? <span className="ml-2 text-[var(--st-warn)]">出处已失效：{reasons[freshness.reason ?? ''] ?? freshness.reason}</span> : null}
            </li>;
          })}
        </ul>
        {entry.state !== 'active' ? null : <div className="flex flex-wrap gap-2">
          {(['resolved', 'superseded'] as const).map(state => <button key={state} type="button" className={formSecondaryButtonClass}
            disabled={locked || content.trim().length > 0} onClick={() => void save(entries.map(row => row.id === entry.id ? {...row, state} : row), false)}>
            {state === 'resolved' ? '标记完成' : '标记已替代'}
          </button>)}
        </div>}
      </li>)}
    </ol>
    <form className="grid gap-3" aria-busy={action.pending} onSubmit={event => {
      event.preventDefault();
      const draft = fields.current;
      if (locked || saving.current || draft.content.trim().length === 0 || entries.length >= 100) return;
      void save([...entries, {id: crypto.randomUUID(), kind: draft.kind, content: draft.content, state: 'active',
        sources: [{kind: 'user', locator: '用户在任务事实面板录入'}]}], true);
    }}>
      <label className="grid gap-1"><span className="text-ink-muted">记录类型</span>
        <ChoiceField className={formSelectClass} value={kind} disabled={locked} data-testid="mgmt-task-fact-kind"
          onChange={choiceValue => {
            if (saving.current) return;
            fields.current.kind = choiceValue as Fact['kind'];
            setKind(fields.current.kind);
          }}>
          {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </ChoiceField>
      </label>
      <label className="grid gap-1"><span className="text-ink-muted">事实内容</span>
        <textarea className={formTextAreaClass} value={content} disabled={locked} maxLength={2000} rows={3}
          data-testid="mgmt-task-fact-content" onChange={event => {
            if (saving.current) return;
            fields.current.content = event.target.value;
            setContent(fields.current.content);
          }} />
      </label>
      <button type="submit" className={`${formPrimaryButtonClass} justify-self-start`} data-testid="mgmt-task-fact-save"
        disabled={locked || content.trim().length === 0 || entries.length >= 100}>{action.pending ? '保存中…' : '添加事实'}</button>
    </form>
    {historyOpen ? <div className="grid gap-2" data-testid="mgmt-task-facts-history">
      {history.error === null ? null : <p role="alert">{history.error}</p>}
      {history.status === 'loading' ? <p role="status">读取历史中…</p> : null}
      {history.data?.snapshots.map(snapshot => <DetailsMotion key={snapshot.revision}>
        <summary className="cursor-default text-ink-muted">版本 {snapshot.revision} / {snapshot.createdAt}</summary>
        <p className="break-all text-ink-muted">记录来源标识 {snapshot.savedBy.id}</p>
        <ul className="grid gap-1 pt-2">{snapshot.entries.map(entry => <li key={entry.id} className="whitespace-pre-wrap break-words">
          {kinds[entry.kind]} / {states[entry.state]}：{entry.content}
        </li>)}</ul>
      </DetailsMotion>)}
      {history.data?.hasMore ? <p className="text-ink-muted">展示最近 50 个修订。</p> : null}
    </div> : null}
  </FormSection>;
}
