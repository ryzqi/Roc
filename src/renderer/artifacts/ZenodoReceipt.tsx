import {useCopyFeedback} from '../shared/hooks/use-copy-feedback';
import {ActionButton} from '../shared/form-ui';
import {TechnicalDetails} from '../shared/TechnicalDetails';
import type {ZenodoPrepared} from '../../shared/schemas/research-zenodo';
import type {ZenodoOperation} from '../../shared/schemas/research-zenodo-remote';
export const zenodoStatusLabels = {creating:'正在创建草稿',create_unknown:'草稿创建结果待查询',draft:'草稿待核对',uploading:'正在上传',upload_unknown:'上传结果待查询',ready:'文件已核对，等待公开批准',publish_requested:'已请求发布',publish_unknown:'发布结果待查询',published:'已公开发布',remote_error:'远端操作失败'} as const;
export function approvalCurrent(operation: ZenodoOperation, preparation: ZenodoPrepared): boolean {
  return operation.status === 'ready' && !operation.error && operation.remote !== null && operation.approval !== null &&
    operation.preparationId === preparation.id && operation.approval.request.operationId === operation.id &&
    operation.approval.request.expectedRevision + 1 === operation.revision &&
    operation.approval.request.expectedRemoteHash === operation.remote.contentHash &&
    operation.approval.request.expectedPreparationHash === preparation.contentHash;
}
const errors: Record<string,string> = {
  research_zenodo_inputs_changed:'本地来源已变化，请重新准备并审核。',
  research_zenodo_remote_metadata_changed:'远端元数据已变化，请核对远端草稿。',
  research_zenodo_remote_files_changed:'远端文件与准备清单不同，请核对文件后重新审查。',
  research_zenodo_publication_receipt_incomplete:'公开记录的回执不完整，请稍后查询远端实际状态。',
  research_zenodo_create_unresolved:'无法确认草稿是否已创建，请核对关联标识后再次查询。',
  research_zenodo_publication_review_changed:'批准依据已变化，请重新核对并批准。',
  research_zenodo_cancelled:'请求已停止，请核对远端实际状态。',
  research_zenodo_interrupted:'上次请求中断，请核对远端实际状态。'
};
export function ZenodoReceipt({preparation, operation}: {preparation: ZenodoPrepared; operation?: ZenodoOperation}): React.JSX.Element {
  const copy = useCopyFeedback();
  const {metadata,environment}=preparation.request;
  const disclose = operation?.status === 'ready';
  const approved = operation && approvalCurrent(operation, preparation);
  const snapshot = operation?.remote && <div className="flex min-w-0 flex-col gap-2">
    <pre className="whitespace-pre-wrap break-all font-mono text-[length:var(--font-code-size)]" aria-label="远端完整元数据">{JSON.stringify(operation.remote.metadata,null,2)}</pre>
    <p className="break-all">上传目标 {operation.remote.bucket??'未提供'}</p>
    <p className="break-all font-mono">远端 SHA-256 {operation.remote.contentHash}</p>
  </div>;
  return <section className="flex min-w-0 flex-col gap-2" data-testid="artifact-zenodo-receipt" aria-label="Zenodo 公开清单">
    <h3 className="font-semibold">{environment==='sandbox'?'Zenodo 测试环境':'Zenodo 正式环境'}</h3>
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 break-words">
      <dt>标题</dt><dd>{metadata.title}</dd><dt>说明</dt><dd className="whitespace-pre-wrap">{metadata.description}</dd>
      <dt>类型</dt><dd>{metadata.publication_type}</dd><dt>日期</dt><dd>{metadata.publication_date}</dd>
      <dt>访问</dt><dd>{operation?.status === 'published' ? '已公开' : '发布后公开'}</dd><dt>许可</dt><dd>{metadata.license}</dd><dt>版本</dt><dd>{metadata.version}</dd>
      <dt>作者</dt><dd>{metadata.creators.map((creator,index)=><p key={index}>{creator.name}{creator.affiliation===undefined?'':`，${creator.affiliation}`}{creator.orcid===undefined?'':`，${creator.orcid}`}</p>)}</dd>
      <dt>准备时间</dt><dd>{preparation.createdAt}</dd><dt>审核方式</dt><dd>人工审核</dd>
    </dl>
    <ul className="flex min-w-0 flex-col gap-2" aria-label="拟上传文件">
      {preparation.inputs.files.map(file=><li key={file.name} className="break-all pt-4">
        <p>{file.name}，<span className="tabular-nums">{file.size.toLocaleString('zh-CN')} B</span></p><p className="text-ink-muted">{file.area} / {file.path}</p>
        {disclose ? <p className="break-all font-mono">SHA-256 {file.sha256}，MD5 {file.md5}</p> : <TechnicalDetails label="来源校验信息">
          <p className="font-mono text-ink-muted">SHA-256 {file.sha256}</p><p className="font-mono text-ink-muted">MD5 {file.md5}</p>
        </TechnicalDetails>}
      </li>)}
    </ul>
    <TechnicalDetails label="来源校验信息">
      <p className="break-all">准备请求 {preparation.request.requestId}</p>
      <p className="break-all">准备标识 {preparation.id}，导出标识 {preparation.request.exportId}</p>
      <p className="break-all">审核人标识 {preparation.actor.id}</p>
      <p className="break-all font-mono text-ink-muted">准备 SHA-256 {preparation.contentHash}</p></TechnicalDetails>
    {operation===undefined?null:<>
      <p role="status">{approved ? '已独立批准，等待最终发布' : zenodoStatusLabels[operation.status]}</p>
      {disclose && <p className="break-all">公开关联标识 {operation.marker}，准备 SHA-256 {preparation.contentHash}</p>}
      {operation.error===null?null:<><p role="alert" className="break-words text-[var(--st-warn)]">{errors[operation.error] ?? '操作未完成，请先核对远端实际状态。'}</p>
        <TechnicalDetails label="错误详情"><p className="break-all">{/^research_zenodo_[a-z0-9_]+$/u.test(operation.error) ? operation.error : '未识别的远端错误'}</p></TechnicalDetails></>}
      <p className="text-ink-muted">操作修订 {operation.revision}，{operation.updatedAt}</p>
      <TechnicalDetails>
        <p className="break-all">操作标识 {operation.id}</p>
        <ActionButton loading={copy.pending} onClick={() => void copy.copy(operation.id)}>{copy.copied ? '已复制' : '复制操作标识'}</ActionButton>
        {copy.error && <p role="alert">{copy.error}</p>}
        <p className="break-all">创建请求 {operation.request.requestId}</p>
        <p className="break-all">公开关联标识 {operation.marker}</p>
        {operation.approval === null ? null : <p className="break-all">公开批准标识 {operation.approval.id}，审核人标识 {operation.approval.actor.id}</p>}
      </TechnicalDetails>
      {operation.remote===null?null:<section className="flex min-w-0 flex-col gap-2" data-testid="artifact-zenodo-remote">
        <h3 className="font-semibold">{disclose ? '完整远端快照' : '远端记录'}</h3>
        <p>草稿 {operation.remote.id}，所有者 {operation.remote.owner}，{operation.remote.state}，{operation.remote.submitted?'已提交':'未提交'}</p>
        <p>远端修改时间 {operation.remote.modified}</p>
        {disclose ? snapshot : <TechnicalDetails label="查看远端快照">{snapshot}</TechnicalDetails>}
        <ul aria-label="远端文件">{operation.remote.files.map(file=><li className="break-all py-1" key={file.id}>
          {file.name}，<span className="tabular-nums">{file.size.toLocaleString('zh-CN')} B</span>
          {disclose ? <p className="break-all">MD5 {file.md5}，文件 ID {file.id}</p> :
            <TechnicalDetails label="来源校验信息"><p className="break-all">MD5 {file.md5}，文件 ID {file.id}</p></TechnicalDetails>}
        </li>)}</ul>
        <p className="break-all">DOI {operation.remote.doi??'尚未取得'}，记录 {operation.remote.recordId??'尚未取得'}</p>
        <p className="break-all">公开地址 {operation.remote.recordUrl??'尚未取得'}</p>
      </section>}
      {approved && <p className="break-all">批准时间 {operation.approval!.createdAt}</p>}
      {operation.status==='ready' && operation.approval && !approved && <p role="alert">原批准已失效，请重新审查。</p>}
    </>}
  </section>;
}
