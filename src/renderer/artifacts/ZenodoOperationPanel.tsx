import {useEffect,useRef,useState} from 'react';
import type {ZenodoPrepared} from '../../shared/schemas/research-zenodo';
import type {ZenodoOperation} from '../../shared/schemas/research-zenodo-remote';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction,useAsyncResource} from '../app/use-async-resource';
import {formPrimaryButtonClass,formSecondaryButtonClass} from '../shared/form-ui';
import {approvalCurrent,ZenodoReceipt} from './ZenodoReceipt';
type Api=RocClient['api']['research'];
type Command={kind:'start';input:Parameters<Api['startZenodoOperation']>[0]}|{kind:'resume';input:Parameters<Api['resumeZenodoOperation']>[0]}|{kind:'approve';input:Parameters<Api['approveZenodoPublication']>[0]}|{kind:'publish';input:Parameters<Api['publishZenodo']>[0]}|{kind:'refresh';input:Parameters<Api['refreshZenodoOperation']>[0]};
const button=formSecondaryButtonClass;
export function ZenodoOperationPanel({client,preparation,initial,writable,onDirty,onPending,onSaved}:{client:RocClient;preparation:ZenodoPrepared;initial:ZenodoOperation|null;writable:boolean;onDirty:(v:boolean)=>void;onPending:(v:boolean)=>void;onSaved:()=>void}):React.JSX.Element {
  const [operation,setOperation]=useState(initial),[command,setCommand]=useState<Command|null>(null),[confirmed,setConfirmed]=useState(false),[reviewed,setReviewed]=useState<string|null>(null);
  const busy=useRef(false),cancelBusy=useRef(false),mounted=useRef(true),startId=useRef(crypto.randomUUID());
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const reportPending=():void=>onPending(busy.current||cancelBusy.current);
  const existing=useAsyncResource(`zenodo:operation-for-preparation:${preparation.projectId}:${preparation.id}`,
    ()=>client.api.research.getZenodoOperationForPreparation({projectId:preparation.projectId,preparationId:preparation.id}),
    {label:'读取已保存的远端操作'});
  useEffect(()=>{if(existing.status==='ready'){setOperation(existing.data);setConfirmed(false);setReviewed(null);}},[existing.status,existing.data]);
  const action=useAsyncAction(async (value:Command)=>{
    switch(value.kind){
      case 'start':return client.api.research.startZenodoOperation(value.input);
      case 'resume':return client.api.research.resumeZenodoOperation(value.input);
      case 'publish':return client.api.research.publishZenodo(value.input);
      case 'refresh':return client.api.research.refreshZenodoOperation(value.input);
      case 'approve':{
        const approved=await client.api.research.approveZenodoPublication(value.input);
        if(!approved.ok)return approved;
        return client.api.research.getZenodoOperation({projectId:preparation.projectId,operationId:value.input.operationId});
      }
    }
  },{label:'Zenodo 远端操作'});
  const cancel=useAsyncAction(async ()=>{
    if(operation!==null)return client.api.research.cancelZenodoOperation({projectId:preparation.projectId,operationId:operation.id});
    const lookup=await client.api.research.getZenodoOperationForPreparation({projectId:preparation.projectId,preparationId:preparation.id});
    if(!lookup.ok)return lookup;
    const found=lookup.data;
    if(!found || found.request.requestId!==startId.current || found.preparationId!==preparation.id)return {ok:false as const,error:{code:'research_zenodo_operation_not_started',message:'尚未建立可取消的远端操作，请等待当前请求回执。'}};
    return client.api.research.cancelZenodoOperation({projectId:preparation.projectId,operationId:found.id});
  },{label:'取消当前 Zenodo 请求'});
  const run=(value:Command):void=>{
    if(busy.current||cancelBusy.current||!writable)return;
    busy.current=true;reportPending();cancel.reset();read.reset();setCommand(value);onDirty(true);
    void action.run(value).then(result=>{
      busy.current=false;if(!mounted.current)return;reportPending();
      if(!result.ok)return;
      setOperation(result.data);setCommand(null);onDirty(false);setConfirmed(false);setReviewed(null);onSaved();
    });
  };
  const credential=useAsyncResource(`zenodo:credential:${preparation.projectId}:${preparation.request.environment}`,
    ()=>client.api.research.getZenodoCredentialStatus({projectId:preparation.projectId,environment:preparation.request.environment}),{label:'读取凭据状态'});
  const read=useAsyncAction(async ()=>operation===null ?
    client.api.research.getZenodoOperationForPreparation({projectId:preparation.projectId,preparationId:preparation.id}) :
    client.api.research.getZenodoOperation({projectId:preparation.projectId,operationId:operation.id}),{label:'读取已保存状态'});
  const pending=action.pending||read.pending||cancel.pending,locked=pending||command!==null||existing.status!=='ready';
  const reviewValid=operation?.remote!==null&&operation?.remote!==undefined&&reviewed===`${operation.revision}:${operation.remote.contentHash}`;
  const ready=operation?.status==='ready' && operation.error===null && operation.remote!==null;
  const approved=operation!==null&&approvalCurrent(operation,preparation);
  const uncertain=!pending&&command!==null&&['publish','start','resume'].includes(command.kind);
  const reconcile=():void=>{
    if(busy.current||cancelBusy.current)return;
    busy.current=true;reportPending();
    void read.run().then(result=>{
      busy.current=false;if(!mounted.current)return;reportPending();if(!result.ok)return;
      setOperation(result.data);setCommand(null);onDirty(false);setConfirmed(false);setReviewed(null);action.reset();onSaved();
    });
  };
  return <section className="flex min-w-0 flex-col gap-3" data-testid="artifact-zenodo-operation">
    <ZenodoReceipt preparation={preparation} {...(operation===null?{}:{operation})}/>
    {existing.error && <p role="alert">未能确认已有操作，请重新读取后继续。</p>}
    {existing.status!=='error'?null:<button type="button" className={`${button} self-start`} onClick={existing.reload}>重试读取既有操作</button>}
    {credential.error && <p role="alert">未能读取当前环境的凭据状态，请刷新凭据状态。</p>}
    {action.error && !uncertain && <p role="alert">操作未确认，请重新读取已保存状态或重试同一请求。</p>}
    {read.error && <p role="alert">读取已保存状态失败，请再次核对。</p>}
    {cancel.error && <p role="alert">停止请求未确认，请等待并核对实际结果。</p>}
    {pending?<p role="status">{cancel.pending?'正在等待取消请求回执…':'正在等待 Zenodo 操作回执…'}</p>:null}
    {uncertain ? <>
      <p role="status">回执未确认，请先核对结果。取消本地请求无法撤回远端操作。</p>
      <button type="button" className={`${formPrimaryButtonClass} self-start`} disabled={pending} onClick={reconcile}>
        {command.kind==='publish'?'核对发布结果':'核对上传结果'}</button>
    </> : operation===null ? <>
      <p>创建草稿会上传清单中的全部文件，并写入公开关联标识。正式环境的最终发布将公开这些内容。</p>
      <p>{credential.status==='ready'?(credential.data!.stored?'该环境凭据已保存':'该环境尚未保存凭据'):'正在读取凭据状态…'}</p>
      <div className="flex flex-wrap gap-2">{writable && <button type="button" className={formPrimaryButtonClass} disabled={locked||credential.status!=='ready'||!credential.data!.stored}
        onClick={()=>run({kind:'start',input:{projectId:preparation.projectId,preparationId:preparation.id,requestId:startId.current,expectedPreparationHash:preparation.contentHash}})}>创建草稿并上传文件</button>}
        <button type="button" className={button} disabled={locked} onClick={credential.reload}>刷新凭据状态</button></div>
    </> : operation.status==='published' ? <>
      {operation.remote?.recordUrl && <a className={`${button} self-start`} target="_blank" rel="noreferrer" href={operation.remote.recordUrl}>查看公开记录</a>}
      <p>公开记录已发布。取消本地请求不会撤回远端记录。</p>
    </> : <>
      {ready&&writable&&!approved&&command===null && <label className="flex items-start gap-2">
        <input type="checkbox" disabled={locked} checked={confirmed&&reviewValid} onChange={event=>{
          setConfirmed(event.target.checked);setReviewed(event.target.checked?`${operation.revision}:${operation.remote!.contentHash}`:null);
        }}/><span>已审查完整远端元数据、文件、公开关联标识和环境，单独批准公开发布</span></label>}
      <div className="flex flex-wrap gap-2">
        {writable && command===null && ready && operation.remote && (approved ?
          <button type="button" className={formPrimaryButtonClass} disabled={locked} onClick={()=>run({kind:'publish',input:{projectId:preparation.projectId,operationId:operation.id,expectedRevision:operation.revision,approvalId:operation.approval!.id}})}>使用该批准公开发布</button> :
          <button type="button" className={formPrimaryButtonClass} disabled={locked||!confirmed||!reviewValid} onClick={()=>run({kind:'approve',input:{projectId:preparation.projectId,operationId:operation.id,expectedRevision:operation.revision,requestId:crypto.randomUUID(),expectedRemoteHash:operation.remote!.contentHash,expectedPreparationHash:preparation.contentHash,confirmPublic:true}})}>保存独立公开批准</button>)}
        {writable && operation.status==='draft' && operation.remoteId!==null && operation.error===null &&
          <button type="button" className={formPrimaryButtonClass} disabled={locked} onClick={()=>run({kind:'resume',input:{projectId:preparation.projectId,operationId:operation.id,expectedRevision:operation.revision}})}>核对草稿并补传缺失文件</button>}
        {writable && (operation.remoteId!==null||operation.status==='create_unknown') &&
          <button type="button" className={button} disabled={locked} onClick={()=>run({kind:'refresh',input:{projectId:preparation.projectId,operationId:operation.id}})}>查询远端实际状态</button>}
        <button type="button" className={button} disabled={pending} onClick={reconcile}>读取已保存状态</button>
      </div>
    </>}
    {command!==null&&!pending&&!uncertain&&writable && <button type="button" className={`${button} self-start`} onClick={()=>run(command)}>重试同一远端请求</button>}
    {!action.pending||!writable||command?.kind==='approve'?null:<button type="button" className={`${button} self-start`} disabled={cancel.pending} onClick={()=>{
      if(cancelBusy.current||!busy.current)return;
      cancelBusy.current=true;reportPending();
      void cancel.run().then(()=>{cancelBusy.current=false;if(mounted.current)reportPending();});
    }}>{command?.kind==='publish'?'停止等待发布回执':command?.kind==='refresh'?'取消查询':'取消上传'}</button>}
    {command?.kind==='publish' && pending && <p>停止等待不会撤回已发出的发布请求。</p>}
  </section>;
}
