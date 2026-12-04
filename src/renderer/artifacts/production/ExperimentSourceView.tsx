import {DetailsMotion} from '../../shared/DetailsMotion';
import {TechnicalDetails} from '../../shared/TechnicalDetails';
import {researchExperimentSourcePath} from '../../../shared/schemas/research-experiments';
import type {ResearchProductionInput} from '../../../shared/schemas/research-production-inputs';
import type {ResearchArtifactInspectRequest} from '../../../shared/schemas/research-artifact-inspector';
import type {RocClient} from '../../shared/roc-client';
import {ExperimentResults} from './ExperimentResults';
import {useViewSelected} from '../../shared/view-activity';

export function ExperimentSourceView({source,client,request,writable}: {
  source: Extract<ResearchProductionInput['source'],{kind:'experiment'}>;client: RocClient;
  request: ResearchArtifactInspectRequest;writable: boolean
}): React.JSX.Element {
  const selected = useViewSelected();
  const run=source.execution;
  return <section className="flex flex-col gap-2" data-testid="artifact-production-experiment">
    <h2 className="font-semibold">实验执行来源</h2>
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ink-muted">
      <dt>源文件</dt><dd className="break-all">{run.request.engine==='python'&&run.request.source.kind==='notebook'?`Notebook ${run.request.source.notebookId}`:researchExperimentSourcePath(run.request)}</dd>
      <dt>运行环境</dt><dd>{run.environment===null?'未记录':<>{run.environment.runtime.kind}<span className="ml-2">{run.environment.version}</span></>}</dd>
      <dt>退出码</dt><dd>{run.exitCode===null?'未记录':run.exitCode}</dd>
      <dt>开始时间</dt><dd className="break-words">{run.startedAt??'未记录'}</dd>
      <dt>结束时间</dt><dd className="break-words">{run.endedAt??'未记录'}</dd>
    </dl>
    <TechnicalDetails label="来源校验信息">
      <p className="break-all">执行标识 {run.id}</p>
      <p className="break-all font-mono">输入 SHA-256 {run.inputHash??'未记录'}</p>
    </TechnicalDetails>
    <DetailsMotion data-reading-key="experiment-request" className="text-ink-muted"><summary data-reading-key="experiment-request-summary" className="cursor-default">保存的运行参数</summary>
      {!selected ? null : <pre className="mt-2 whitespace-pre-wrap break-all font-mono text-[length:var(--font-meta-size)]">{JSON.stringify(run.request,null,2)}</pre>}
    </DetailsMotion>
    <ExperimentResults client={client} run={run} request={request} writable={writable}/>
  </section>;
}
