import {useFormProblem} from './use-form-problem';
import {ChoiceField} from '../shared/ChoiceField';
import {useLayoutEffect, useRef, useState} from 'react';
import type {ResearchIdeaPlanInspection} from '../../shared/schemas/research-idea-plans';
import type {ResearchIdeaOutcomeHead, ResearchIdeaOutcomeSave} from '../../shared/schemas/research-idea-outcomes';
import {researchIdeaOutcomeSaveSchema} from '../../shared/schemas/research-idea-outcomes';
import type {ResearchExperimentResultReceipt} from '../../shared/schemas/research-experiment-results';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction} from '../app/use-async-resource';
import {formInputClass, formPrimaryButtonClass, formSecondaryButtonClass} from '../shared/form-ui';
import {PlanText} from './IdeaPlanFields';
import {useArtifactEditorGuard} from './artifact-editor-guard';
import {outcomeVerdicts} from './IdeaOutcomeReceipt';
import {ExperimentResultReceipt} from './production/ExperimentResultReceipt';

type Choice = {metricId: string; reason: string};
const input = formInputClass;

export function IdeaOutcomeForm({client, plan, result, parent, writable, locked, onDirty, onPending, onSaved}: {
  client: RocClient; plan: ResearchIdeaPlanInspection; result: ResearchExperimentResultReceipt;
  parent: ResearchIdeaOutcomeHead | null; writable: boolean; locked: boolean;
  onDirty: (value: boolean, message?: string) => void; onPending: (value: boolean) => void; onSaved: () => void
}): React.JSX.Element {
  const guard = useArtifactEditorGuard();
  const [choices, setChoices] = useState<Choice[]>(() => plan.version.request.body.metrics.map(() => ({metricId: '', reason: ''})));
  const [verdict, setVerdict] = useState<ResearchIdeaOutcomeSave['verdict'] | ''>('');
  const [reviewNote, setReviewNote] = useState('');
  const [revisionReason, setRevisionReason] = useState('');
  const problem = useFormProblem();
  const [captured, setCaptured] = useState<string[]>([]);
  const plannedMetrics = plan.version.request.body.metrics;
  const {definitions} = result.snapshot.request;
  const suggestions = plannedMetrics.map((planned, index) => {
    if (choices[index].metricId) return null;
    const matches = definitions.filter(metric => metric.id === planned.id);
    const measured = result.snapshot.result.metrics.filter(metric => metric.id === planned.id);
    if (!matches.length || !measured.length) return '没有同标识的实测值';
    if (matches.length !== 1 || measured.length !== 1 || plannedMetrics.filter(item => item.id === planned.id).length !== 1 ||
      choices.some(choice => choice.metricId === `metric:${planned.id}`)) return '标识重复或实测值已关联';
    const mismatch = (['definition', 'unit', 'direction'] as const).filter(key => planned[key] !== matches[0][key]);
    return mismatch.length ? `${mismatch.map(key => ({definition: '定义', unit: '单位', direction: '方向'})[key]).join('、')}不同` : 'match';
  });
  const matches = suggestions.filter(item => item === 'match').length;
  const dirty = verdict !== '' || reviewNote !== '' || revisionReason !== '' ||
    choices.some(choice => choice.metricId !== '' || choice.reason !== '');
  const description = `将放弃方法版本 ${plan.version.version} 的未保存结果评估。` +
    (captured.length ? '已保存的指标证据将保留。' : '');
  useLayoutEffect(() => {onDirty(dirty, dirty ? description : undefined);}, [dirty, description, onDirty]);
  const requestId = useRef(crypto.randomUUID()), busy = useRef(false);
  const mounted = useRef(true), interrupted = useRef(false);
  useLayoutEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  useLayoutEffect(() => {if (!writable || locked) interrupted.current = true;}, [writable, locked]);
  const save = useAsyncAction(async (request: ResearchIdeaOutcomeSave) => {
    const metrics: ResearchIdeaOutcomeSave['metrics'] = [];
    for (const mapping of request.metrics) {
      if (mapping.kind === 'missing') {metrics.push(mapping); continue;}
      const capture = await client.api.research.captureExperimentResultEvidence({
        projectId: request.projectId, ...request.result, metricId: mapping.evidenceId
      });
      if (!capture.ok) return capture;
      if (capture.data.projectId !== request.projectId || capture.data.sourceType !== 'experiment' ||
        capture.data.sourceId !== result.snapshot.execution.runId) {
        throw new Error('指标证据回执与当前实验不符。请核对后重试。');
      }
      if (mounted.current) setCaptured(ids => ids.includes(capture.data.id) ? ids : [...ids, capture.data.id]);
      // Each successful capture is durable. Recheck before issuing the next write, even if access returned.
      if (!mounted.current || interrupted.current || request.requestId !== requestId.current) {
        throw new Error('编辑状态已变化，未提交结果评估。请核对草稿后重试。');
      }
      metrics.push({...mapping, evidenceId: capture.data.id});
    }
    const reply = await client.api.research.saveIdeaOutcome({...request, metrics});
    if (reply.ok) {
      const saved = reply.data.snapshot.request;
      if (saved.requestId !== request.requestId || saved.projectId !== request.projectId || saved.artifactId !== request.artifactId ||
        saved.plan.versionId !== request.plan.versionId || saved.plan.versionHash !== request.plan.versionHash ||
        saved.plan.freezeHash !== request.plan.freezeHash || saved.result.resultId !== request.result.resultId ||
        saved.result.expectedHash !== request.result.expectedHash || saved.parent?.outcomeId !== request.parent?.outcomeId ||
        saved.parent?.outcomeHash !== request.parent?.outcomeHash) {
        throw new Error('保存回执与当前结果评估不符。请核对后重试。');
      }
    }
    return reply;
  }, {label: '关联指标证据并保存评估'});
  const change = (): void => {requestId.current = crypto.randomUUID(); problem.clear(); save.reset();};
  const discard = (): void => {
    const request = requestId.current;
    guard.request(() => {
      if (!mounted.current || requestId.current !== request) return;
      setChoices(plan.version.request.body.metrics.map(() => ({metricId: '', reason: ''})));
      setVerdict(''); setReviewNote(''); setRevisionReason(''); change();
    });
  };
  const differences = plan.version.request.body.metrics.flatMap((planned, index) => {
    const choice = choices[index];
    if (choice.metricId === '') return [];
    if (choice.metricId === '__missing') return [`${planned.label}：缺失指标`];
    const actual = result.snapshot.request.definitions.find(metric => metric.id === choice.metricId.slice(7))!;
    const fields = (['definition', 'unit', 'direction'] as const).filter(field => planned[field] !== actual[field]);
    return fields.length === 0 ? [] : [`${planned.label}：${fields.map(field => ({definition: '定义', unit: '单位', direction: '方向'})[field]).join('、')}`];
  });
  return <form ref={problem.form} noValidate className="flex min-w-0 flex-col gap-3" data-testid="artifact-idea-outcome-form" onSubmit={event => {
    event.preventDefault();
    if (!writable || locked || busy.current) return;
    const incomplete = choices.findIndex(choice => !choice.metricId || (choice.metricId === '__missing' && !choice.reason.trim()));
    if (incomplete >= 0) {
      const missing = choices[incomplete].metricId === '__missing';
      problem.show(`${plannedMetrics[incomplete].label} ${missing ? '缺失原因' : '实测指标'}`,
        missing ? '请说明该指标缺失的原因。' : '请选择实测指标或标记缺失。', `指标 ${incomplete + 1}`);
      return;
    }
    if (choices.every(choice => choice.metricId === '__missing')) {
      problem.show(`${plannedMetrics[0].label} 实测指标`, '至少关联一项实测指标。', '指标 1'); return;
    }
    if (!verdict) {problem.show('人工结果评估','请选择人工判断。'); return;}
    if ((differences.length > 0) !== (verdict === 'not_comparable')) {
      problem.show('人工结果评估', differences.length > 0 ? '指标存在差异，请选择不可比并说明原因。' : '指标无可比性差异，请选择支持、反驳或结果不确定。'); return;
    }
    const parsed = researchIdeaOutcomeSaveSchema.safeParse({
      projectId: plan.version.request.projectId, artifactId: plan.version.request.artifactId, requestId: requestId.current,
      plan: {versionId: plan.version.id, versionHash: plan.versionHash, freezeHash: plan.freezeHash},
      result: {resultId: result.snapshot.id, expectedHash: result.snapshotHash},
      metrics: choices.map((choice, index) => choice.metricId === '__missing' ?
        {kind: 'missing', plannedMetricId: plan.version.request.body.metrics[index].id, reason: choice.reason} :
        {kind: 'measured', plannedMetricId: plan.version.request.body.metrics[index].id, evidenceId: choice.metricId.slice(7)}),
      verdict, reviewNote, parent: parent === null ? null : {outcomeId: parent.outcomeId, outcomeHash: parent.outcomeHash},
      revisionReason: parent === null ? null : revisionReason
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0], [key,index] = issue.path;
      if (key === 'metrics' && typeof index === 'number' && plannedMetrics[index]) {
        const field = issue.path[2] === 'reason' ? '缺失原因' : '实测指标';
        problem.report(issue, `${plannedMetrics[index].label} ${field}`, `指标 ${index + 1}`);
      } else problem.report(issue, key === 'reviewNote' ? '结果评估审核说明' : key === 'revisionReason' ? '结果评估修订原因' : undefined);
      return;
    }
    busy.current = true; interrupted.current = false; onPending(true);
    void save.run(parsed.data).then(reply => {
      busy.current = false;
      if (!mounted.current) return;
      onPending(false);
      if (reply.ok && parsed.data.requestId === requestId.current) {onDirty(false); onSaved();}
    });
  }}>
    <ExperimentResultReceipt receipt={result}/>
    <fieldset disabled={locked || save.pending} className="flex min-w-0 flex-col gap-3">
      {!writable || !matches ? null : <button type="button" className={`${formSecondaryButtonClass} self-start`}
        data-testid="artifact-idea-confirm-matches" onClick={() => {
          setChoices(choices.map((item, index) => suggestions[index] === 'match' ?
            {...item, metricId: `metric:${plannedMetrics[index].id}`} : item));
          change();
        }}>确认 {matches} 项匹配（标识、定义、单位和方向一致）</button>}
      {plan.version.request.body.metrics.map((planned, index) => <section key={planned.id} aria-label={`指标 ${index + 1}`}
        className="flex min-w-0 flex-col gap-2 pt-4">
        <h3 className="font-semibold break-words">{planned.label} {planned.id}</h3>
        <p className="break-words">{planned.definition}，{planned.unit}，{{higher: '越高越好', lower: '越低越好', neutral: '无优劣方向'}[planned.direction]}</p>
        <p className="break-words">预期结果：{planned.expectedOutcome}</p>
        {!suggestions[index] ? null : <p className="break-words text-ink-muted">{suggestions[index] === 'match' ?
          `建议关联 ${planned.id}` : `需人工核对，${suggestions[index]}`}</p>}
        <label className="flex min-w-0 flex-col gap-1 text-ink-muted">{planned.label} 实测指标
          <ChoiceField disabled={!writable} aria-label={`${planned.label} 实测指标`} required className={input} value={choices[index].metricId}
            onChange={choiceValue => {setChoices(choices.map((item, at) => at === index ? {...item, metricId: choiceValue} : item)); change();}}>
            <option value="">请选择实测指标或缺失</option>
            {definitions.map((metric, at) => <option key={at} value={`metric:${metric.id}`}
              disabled={definitions.some((other, i) => i !== at && other.id === metric.id) ||
                result.snapshot.result.metrics.filter(item => item.id === metric.id).length !== 1 ||
                choices.some((choice, i) => i !== index && choice.metricId === `metric:${metric.id}`)}>{metric.label} {metric.id} {metric.unit}</option>)}
            <option value="__missing">此结果缺失该指标</option>
          </ChoiceField>
        </label>
        {choices[index].metricId !== '__missing' ? null : <PlanText readOnly={!writable} label={`${planned.label} 缺失原因`} value={choices[index].reason}
          onChange={reason => {setChoices(choices.map((item, at) => at === index ? {...item, reason} : item)); change();}}/>}
      </section>)}
      {differences.length === 0 ? null : <ul className="break-words text-[var(--st-warn)]" data-testid="artifact-idea-outcome-differences">
        {differences.map(value => <li key={value}>{value}</li>)}
      </ul>}
      <label className="flex min-w-0 flex-col gap-1 text-ink-muted">人工结果评估
        <ChoiceField disabled={!writable} aria-label="人工结果评估" required className={input} value={verdict}
          onChange={choiceValue => {setVerdict(choiceValue as typeof verdict); change();}}>
          <option value="">请选择人工判断</option>
          {Object.entries(outcomeVerdicts).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </ChoiceField>
      </label>
      <PlanText readOnly={!writable} label="结果评估审核说明" value={reviewNote} onChange={value => {setReviewNote(value); change();}}/>
      {parent === null ? null : <PlanText readOnly={!writable} label="结果评估修订原因" value={revisionReason} onChange={value => {setRevisionReason(value); change();}}/>}
    </fieldset>
    {problem.feedback}
    {save.error === null ? null : <p role="alert" className="break-words text-[var(--st-warn)]">{save.error}</p>}
    {captured.length === 0 ? null : <p role="status" className="break-all text-ink-muted">
      已保存指标证据 {captured.join('、')}。评估失败时这些证据仍保留。
    </p>}
    <div className="flex flex-wrap gap-2">
      {writable ? <button type="submit" className={formPrimaryButtonClass} disabled={!writable || locked || save.pending}
        data-testid="artifact-idea-outcome-save">{save.pending ? '正在保存…' : '关联指标证据并保存评估'}</button> : null}
      <button type="button" className={formSecondaryButtonClass} disabled={locked || save.pending}
        data-testid="artifact-idea-outcome-discard" onClick={discard}>放弃未保存评估</button>
    </div>
  </form>;
}
