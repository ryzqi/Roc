import {TechnicalDetails} from '../../shared/TechnicalDetails';
import {ChoiceField} from '../../shared/ChoiceField';
import {useEffect,useRef,useState} from 'react';
import type {ResearchExperimentResultReceipt} from '../../../shared/schemas/research-experiment-results';
import type {ResearchEvidence} from '../../../shared/types';
import type {RocClient} from '../../shared/roc-client';
import {useAsyncAction} from '../../app/use-async-resource';
import {formInputClass,formSecondaryButtonClass} from '../../shared/form-ui';
import {useArtifactEditorStatus} from '../artifact-editor-guard';

export function ExperimentMetricEvidence({client,receipt,writable}:{
  client:RocClient;receipt:ResearchExperimentResultReceipt;writable:boolean
}):React.JSX.Element {
  const [metricId,setMetricId]=useState('');
  const [evidence,setEvidence]=useState<ResearchEvidence|null>(null);
  const busy=useRef(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const status=useArtifactEditorStatus({label:'保存指标证据',dirty:false,pending:()=>busy.current});
  const save=useAsyncAction((id:string)=>client.api.research.captureExperimentResultEvidence({
    projectId:receipt.snapshot.request.projectId,resultId:receipt.snapshot.id,expectedHash:receipt.snapshotHash,metricId:id
  }),{label:'保存指标证据'});
  return <form className="flex min-w-0 flex-col gap-2" data-testid="artifact-experiment-metric-evidence" onSubmit={event=>{
    event.preventDefault();
    if(!writable||metricId===''||busy.current||status.isLocked())return;
    busy.current=true;
    void save.run(metricId).then(result=>{busy.current=false;if(mounted.current&&result.ok)setEvidence(result.data);});
  }}>
    <fieldset disabled={!writable||save.pending||status.locked} className="flex min-w-0 flex-col gap-2">
      <label className="flex flex-col gap-1 text-ink-muted">证据指标
        <ChoiceField aria-label="证据指标" className={`${formInputClass} border-[0.5px]`} value={metricId}
          onChange={choiceValue =>{if(busy.current||status.isLocked())return;setMetricId(choiceValue);setEvidence(null);save.reset();}}>
          <option value="">选择固定回执中的指标</option>
          {receipt.snapshot.request.definitions.map(metric=><option key={metric.id} value={metric.id}>{metric.label} ({metric.id})</option>)}
        </ChoiceField>
      </label>
      {writable ? <button type="submit" className={`${formSecondaryButtonClass} border-[0.5px] self-start`}
        disabled={metricId===''} data-testid="artifact-experiment-metric-evidence-save">{save.pending?'正在保存指标证据…':'保存指标为证据'}</button> : null}
    </fieldset>
    {save.error===null?null:<p role="alert" className="break-words text-[var(--st-warn)]">{save.error}</p>}
    {evidence===null?null:<div data-testid="artifact-experiment-metric-evidence-saved" className="flex min-w-0 flex-col gap-1">
      <p role="status">指标证据已保存。</p>
      <p className="break-all text-ink-muted">{evidence.locator}</p>
      <TechnicalDetails label="来源校验信息"><p className="break-all">证据 {evidence.id}</p>
        <p className="break-all font-mono">来源版本 {evidence.sourceVersion}</p>
      </TechnicalDetails>
    </div>}
  </form>;
}
