import {DetailsMotion} from '../shared/DetailsMotion';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import type {ResearchIdeaOutcomeReceipt as Receipt, ResearchIdeaOutcomeSave} from '../../shared/schemas/research-idea-outcomes';
import {ExperimentResultReceipt} from './production/ExperimentResultReceipt';

export const outcomeVerdicts: Record<ResearchIdeaOutcomeSave['verdict'], string> = {
  supports: '支持假设', contradicts: '反驳假设', inconclusive: '结果不确定', not_comparable: '不可比'
};
const differenceLabels = {missing_metric: '缺失指标', definition: '定义', unit: '单位', direction: '方向'};

export function IdeaOutcomeReceipt({receipt}: {receipt: Receipt}): React.JSX.Element {
  const {snapshot, snapshotHash} = receipt, {request, material} = snapshot;
  return <section className="flex min-w-0 flex-col gap-2" data-testid="artifact-idea-outcome-receipt">
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      <dt>人工评估</dt><dd>{outcomeVerdicts[request.verdict]}</dd>
      <dt>评估版本</dt><dd>{snapshot.version}</dd>
      <dt>审核方式</dt><dd>人工审核</dd>
      <dt>记录时间</dt><dd>{snapshot.recordedAt}</dd>
      <dt>冻结假设</dt><dd className="break-words">{material.plan.version.request.body.hypothesis}</dd>
      <dt>实际运行时间</dt><dd className="break-words">{material.executionTime.startedAt} — {material.executionTime.endedAt}</dd>
      <dt>审核说明</dt><dd className="break-words">{request.reviewNote}</dd>
      {request.revisionReason === null ? null : <><dt>修订原因</dt><dd className="break-words">{request.revisionReason}</dd></>}
    </dl>
    <TechnicalDetails label="来源校验信息">
      <p className="break-all">审核人标识 {snapshot.actor.id}</p>
      <p className="break-all font-mono text-ink-muted text-[length:var(--font-meta-size)]">评估 SHA-256 {snapshotHash}</p>
      <p className="break-all font-mono text-ink-muted text-[length:var(--font-meta-size)]">冻结 SHA-256 {material.plan.freezeHash}</p>
    </TechnicalDetails>
    <ul className="flex flex-col gap-2">{request.metrics.map(mapping => {
      const planned = material.plan.version.request.body.metrics.find(metric => metric.id === mapping.plannedMetricId)!;
      const differences = material.differences.find(item => item.plannedMetricId === mapping.plannedMetricId);
      return <li key={mapping.plannedMetricId} className="flex min-w-0 flex-col gap-1 pt-4">
        <h3 className="font-semibold break-words">{planned.label} {planned.id}</h3>
        <p className="break-words">预期结果：{planned.expectedOutcome}</p>
        {mapping.kind === 'missing' ? <p className="break-words">未测量：{mapping.reason}</p> :
          <TechnicalDetails label="来源校验信息"><p className="break-all">指标证据：{mapping.evidenceId}</p></TechnicalDetails>}
        {differences === undefined ? null : <p className="break-words text-[var(--st-warn)]">
          不可比项：{differences.fields.map(field => differenceLabels[field]).join('、')}
        </p>}
      </li>;
    })}</ul>
    <DetailsMotion><summary className="cursor-default">保存的实际结果与统计方法</summary>
      <div className="mt-2"><ExperimentResultReceipt receipt={material.result}/></div>
    </DetailsMotion>
    <DetailsMotion><summary className="cursor-default text-ink-muted">完整冻结方法、证据与评估回执</summary>
      <pre tabIndex={0} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all font-mono text-[length:var(--font-meta-size)]">
        {JSON.stringify(receipt, null, 2)}
      </pre>
    </DetailsMotion>
  </section>;
}
