import { tool } from 'langchain';
import { z } from 'zod';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { literatureAddSchema, literatureCancelImportSchema, literatureGetImportToolSchema, literatureReadSearchSchema,
  literatureSearchToolSchema, literatureSearchResultSchema, literatureImportResultSchema, literatureCandidateSchema,
  literatureQueryPlanInputSchema, literatureSearchInputSchema, type LiteratureCandidate } from '../../../shared/schemas/literature-import';
import {planLiteratureQueries} from '../research/literature-query-planner';
import {changePaperAcquisitionToolSchema, listPaperAcquisitionToolSchema, listPaperAcquisitionResultSchema,
  paperAcquisitionJobSchema, type PaperAcquisitionJob} from '../../../shared/schemas/literature-acquisition';
import type { RocCapabilityRegistry } from '../../kernel/types';
import { withLiteratureContext, assertLiteratureActive, type LiteratureExecutionContext } from '../../services/literature-context';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';

const candidatePreviewSchema = literatureCandidateSchema.extend({
  origins: z.array(literatureCandidateSchema.shape.origins.element.omit({record: true, rawIdentifiers: true})),
  conflicts: z.array(literatureCandidateSchema.shape.conflicts.element.extend({
    totalValues: z.number().int().nonnegative(),
    values: z.array(literatureCandidateSchema.shape.conflicts.element.shape.values.element.extend({truncated: z.boolean()}))
  }))
});
const searchViewSchema = literatureSearchResultSchema.extend({candidates: z.array(candidatePreviewSchema)});
const queryPlanResult = defineToolResult(z.strictObject({version: z.literal(1), mode: z.enum(['quick', 'deep']), originalQuery: z.string(),
  routing: literatureSearchResultSchema.shape.planning.unwrap(),
  queries: z.array(literatureSearchInputSchema.safeExtend({sources: literatureSearchInputSchema.shape.sources.unwrap()})),
  maximumProviderPages: z.number().int().nonnegative(), time: z.strictObject({asOf: z.string(),
    rule: z.enum(['explicit_bounds', 'rolling_calendar_years_utc']), dateFrom: z.string().nullable(), dateTo: z.string().nullable()})
}), {discovery: {domain: 'literature', taskTags: ['discovery', 'planning']}});
const importReceiptSchema = literatureImportResultSchema.extend({statusScope: z.literal('metadata_import'),
  metadataImported: z.number().int().nonnegative(), reportingInstruction: z.string()});

/** Context is captured by the main-process factory, never accepted as a model argument. */
export function createLiteratureTools(capabilities: RocCapabilityRegistry, context: LiteratureExecutionContext,
  names: { search: string; read: string; add: string; get: string; cancel: string }): StructuredToolInterface[] {
  const searchResult = defineToolResult(searchViewSchema, {
    discovery: {domain: 'literature', taskTags: ['discovery'], aliases: ['文献检索', 'literature search'],
      produces: ['literature.searchId', 'literature.candidateId']},
    handles: result => result.searchId.length ? ['literature.searchId',
      ...(result.candidates.some(candidate => candidate.candidateId.length) ? ['literature.candidateId'] : [])] : []
  });
  const readResult = defineToolResult(searchViewSchema, {
    discovery: {domain: 'literature', taskTags: ['discovery', 'pagination'], prerequisites: [`research:${names.search}`],
      consumes: ['literature.searchId'], produces: ['literature.candidateId']},
    handles: result => result.candidates.some(candidate => candidate.candidateId.length) ? ['literature.candidateId'] : []
  });
  const importResult = defineToolResult(importReceiptSchema, {
    discovery: {domain: 'literature', taskTags: ['import'], aliases: ['文献导入'],
      consumes: ['literature.candidateId', 'doi'], produces: ['literature.operationId', 'literature.libraryItemId', 'literature.acquisitionBatchId']},
    handles: result => ['literature.operationId', ...(result.items.some(item => item.libraryItemId) ? ['literature.libraryItemId'] : []),
      ...(result.acquisitionBatchId ? ['literature.acquisitionBatchId'] : [])]
  });
  const importStatusResult = defineToolResult(importReceiptSchema, {
    discovery: {domain: 'literature', taskTags: ['import', 'status'], consumes: ['literature.operationId', 'literature.requestId'],
      produces: ['literature.libraryItemId']},
    handles: result => result.items.some(item => item.libraryItemId) ? ['literature.libraryItemId'] : []
  });
  const cancelResult = defineToolResult(importReceiptSchema, {
    discovery: {domain: 'literature', taskTags: ['import', 'cancel'], prerequisites: [`research:${names.get}`],
      consumes: ['literature.operationId']}
  });
  const invoke = async (capability: string, input: unknown, queryId?: string): Promise<unknown> => {
    assertLiteratureActive(context);
    return withLiteratureContext({...context, ...(queryId === undefined ? {} : {queryId})}, () => capabilities.invoke(capability, input));
  };
  const search = async (input: z.infer<typeof literatureSearchToolSchema>, queryId?: string) => {
      const limit = input.limit;
      const result = literatureSearchResultSchema.parse(await invoke('research.literature.search', { ...input, limit }, queryId));
      return searchResult.parse({ ...result, candidates: result.candidates.map(candidate => previewCandidate(candidate, 800)) });
  };
  const strategy = context.searchStrategy;
  const searchTool = strategy === undefined ? tool(input => search(input), {name: names.search,
      description: '在外部学术来源发现新论文。输入查询，可指定来源、日期和页数。返回候选、searchId、candidateId 和逐页回执。候选未入库，摘要仅供导航，partial 表示部分来源或页面失败。深度或滚动时间检索可先生成查询计划。',
      schema: literatureSearchToolSchema }) : tool(({queryId}) => {
        const query = strategy.plan.queries.find(entry => entry.id === queryId);
        if (query === undefined) throw new Error('research_search_query_id_invalid');
        const {id: _id, ...parameters} = query;
        return search(parameters, queryId);
      }, {name: names.search, description: '执行本阶段已批准检索计划中的 queryId 对应的固定查询。先用 read_artifact 查看 search_strategy 的固定计划。不能修改查询、来源、年份、条数或页数；计划变更后旧运行拒绝执行。返回候选和实际逐页回执，未加入文献库。',
        // Role tools reuse this schema to reject unapproved IDs before reserving an external effect.
        schema: z.object({queryId: z.enum(strategy.plan.queries.map(query => query.id),
          {error: 'research_search_query_id_invalid'})}).strict()});
  return [
    searchResult.bind(searchTool),
    readResult.bind(tool(async (input) => {
      const result = literatureSearchResultSchema.parse(await invoke('research.literature.getSearch', input));
      return readResult.parse({ ...result, candidates: result.candidates.map(candidate => previewCandidate(candidate, 1500)) });
    }, { name: names.read, description: '按 searchId 分页读取本会话、本项目的候选。候选有效7天。', schema: literatureReadSearchSchema.omit({ projectId: true }) })),
    importResult.bind(tool(async (input) => importReceipt(await invoke('research.library.addLiterature', input)), {
      name: names.add,
      description: '按用户明确要求或已授权的检索阶段导入文献。使用真实候选或 DOI，每批最多 30 项，未指定数量时选 5 篇。默认关联当前项目，library_only 只入全局库。默认 fulltext_auto 将 PDF、解析、索引和 Wiki 持久排队，明确只要元数据时选 metadata_only。返回 libraryItemId/citationKey 及元数据回执。重试复用 requestId。全文状态另查后台处理回执，仅 ready 表示完成。',
      schema: literatureAddSchema.omit({ projectId: true }).extend({ingestionPolicy: literatureAddSchema.shape.ingestionPolicy
        .describe('默认 fulltext_auto；只有用户明确要求只导入元数据、不获取全文时才用 metadata_only。')})
    })),
    importStatusResult.bind(tool(async (input) => importReceipt(await invoke('research.library.getImportOperation', input)), {
      name: names.get, description: '分页读取本会话的元数据导入账本；completed 只表示元数据提交，不表示全文处理完成。operationId 与 requestId 二选一，响应丢失时用原 requestId 查回，勿用新ID盲目重试。后台阶段另用 research_get_literature_processing 查询。',
      schema: literatureGetImportToolSchema
    })),
    cancelResult.bind(tool(async (input) => importReceipt(await invoke('research.library.cancelImportOperation', input)), {
      name: names.cancel, description: '取消未完成的元数据导入；已提交项保留。不会取消已创建的后台处理任务；用户明确要求停止后台处理时用 research_cancel_literature_processing。终态重复取消返回原结果。', schema: literatureCancelImportSchema.omit({ projectId: true })
    })),
    ...(strategy === undefined ? [queryPlanResult.bind(tool(input => {
      assertLiteratureActive(context);
      return queryPlanResult.parse(planLiteratureQueries(input));
    }, {name: `${names.search}_plan`, schema: literatureQueryPlanInputSchema,
      description: '生成有界文献查询计划，不请求网络、不导入。quick 保留原查询；deep 最多3个互补术语展开查询，返回固定来源、日期和最大来源页预算。recentYears 按 asOf 或当前 UTC 日期解释滚动年数。执行返回的 queries 可逐条取得独立搜索回执；不声称已覆盖主题或提高召回。'}))] : [])
  ];
}

function importReceipt(value: unknown) {
  const result = literatureImportResultSchema.parse(value);
  return importReceiptSchema.parse({...result, statusScope: 'metadata_import' as const,
    metadataImported: result.counts.created + result.counts.linked + result.counts.alreadyPresent,
    reportingInstruction: 'status/counts 仅表示元数据导入。processingQueued 是提交时排队数，不是完成数；PDF、全文索引和 Wiki 进度须查询后台任务，不要等待任务结束或声称全部完成。'});
}

export const literatureProcessingToolNames = {
  get: 'research_get_literature_processing', retry: 'research_retry_literature_processing', cancel: 'research_cancel_literature_processing'
} as const;

const literatureStatusSchema = z.object({
  metadataImport: literatureGetImportToolSchema.optional().describe('本会话的导入账本；operationId/requestId 二选一，独立分页。提供后自动用回执中的 acquisitionBatchId 查询后台批次。'),
  processing: listPaperAcquisitionToolSchema.optional().describe('后台批量查询及分页。与 metadataImport 同时提供时，仅传 libraryItemId/offset/limit；批次和目标由导入回执决定。')
}).strict().refine(request => request.metadataImport === undefined ||
  (request.processing?.operationId === undefined && request.processing?.destination === undefined),
'literature_status_import_controls_processing_scope');

const unknownProcessingSchema = z.object({status: z.literal('unknown'), reason: z.literal('no_acquisition_batch_receipt')}).strict();
const literaturePhaseSchema = z.object({
  jobId: paperAcquisitionJobSchema.shape.id, libraryItemId: paperAcquisitionJobSchema.shape.libraryItemId,
  generation: paperAcquisitionJobSchema.shape.generation, updatedAt: paperAcquisitionJobSchema.shape.updatedAt,
  status: z.union([paperAcquisitionJobSchema.shape.status, z.literal('unknown')]),
  basis: z.enum(['pipeline_ready', 'current_stage', 'not_observed']), errorCode: paperAcquisitionJobSchema.shape.errorCode,
  lastFailure: paperAcquisitionJobSchema.shape.lastFailure
}).strict();
const literatureStatusResultSchema = z.object({
  readAt: z.string(), metadataImport: z.union([
    importReceiptSchema,
    z.object({statusScope: z.literal('metadata_import'), status: z.literal('unknown'), reason: z.literal('metadata_lookup_not_requested')}).strict()
  ]),
  processing: z.union([listPaperAcquisitionResultSchema.extend({statusScope: z.literal('fulltext_processing'),
    offset: z.number().int().nonnegative(), limit: z.number().int().min(1).max(50)}), unknownProcessingSchema]),
  acquisition: z.union([z.array(literaturePhaseSchema), unknownProcessingSchema]),
  parsing: z.union([z.array(literaturePhaseSchema), unknownProcessingSchema]),
  indexing: z.union([z.array(literaturePhaseSchema), unknownProcessingSchema]),
  wiki: z.union([z.array(literaturePhaseSchema), unknownProcessingSchema]), limitations: z.array(z.string())
}).strict();

function phaseStatus(job: PaperAcquisitionJob, stages: PaperAcquisitionJob['stage'][]) {
  const current = stages.includes(job.stage);
  // The job is a current checkpoint, not a per-phase history. A receipt or a
  // later stage alone cannot establish that an earlier phase is still valid.
  const complete = job.status === 'ready' && job.stage === 'wiki';
  return {jobId: job.id, libraryItemId: job.libraryItemId, generation: job.generation, updatedAt: job.updatedAt,
    status: complete ? 'ready' : current ? job.status : 'unknown',
    basis: complete ? 'pipeline_ready' : current ? 'current_stage' : 'not_observed',
    errorCode: current ? job.errorCode : null,
    ...(current && job.lastFailure !== undefined ? {lastFailure: job.lastFailure} : {})};
}

/** The main conversation can inspect durable jobs from earlier conversations in this project. */
export function createLiteratureProcessingTools(capabilities: RocCapabilityRegistry, context: LiteratureExecutionContext): StructuredToolInterface[] {
  const statusResult = defineToolResult(literatureStatusResultSchema, {
    discovery: {domain: 'literature', taskTags: ['import', 'processing', 'status'],
      aliases: ['文献处理状态', '导入进度', 'research_get_literature_import', 'research_get_literature_processing'],
      consumes: ['literature.operationId', 'literature.requestId', 'literature.acquisitionBatchId', 'literature.libraryItemId'],
      produces: ['literature.jobId', 'literature.generation', 'literature.libraryItemId']},
    handles: result => 'jobs' in result.processing && result.processing.jobs.length
      ? ['literature.jobId', 'literature.generation', 'literature.libraryItemId'] : []
  });
  const processingResult = defineToolResult(listPaperAcquisitionResultSchema, {
    discovery: {domain: 'literature', taskTags: ['processing', 'status'],
      consumes: ['literature.acquisitionBatchId', 'literature.libraryItemId'],
      produces: ['literature.jobId', 'literature.generation']},
    handles: result => result.jobs.length ? ['literature.jobId', 'literature.generation'] : []
  });
  const jobResult = (action: 'retry' | 'cancel') => defineToolResult(paperAcquisitionJobSchema, {
    discovery: {domain: 'literature', taskTags: ['processing', action], prerequisites: [`research:${literatureProcessingToolNames.get}`],
      consumes: ['literature.jobId', 'literature.generation']}
  });
  const invoke = async (capability: string, input: object): Promise<unknown> => {
    assertLiteratureActive(context);
    const result = await withLiteratureContext(context, () => capabilities.invoke(capability, {...input, projectId: context.projectId}));
    assertLiteratureActive(context);
    return result;
  };
  const getProcessing = async (request: z.infer<typeof listPaperAcquisitionToolSchema>) =>
    listPaperAcquisitionResultSchema.parse(await invoke('research.library.listAcquisition', request));
  return [
    statusResult.bind(tool(async request => {
      const metadata = request.metadataImport === undefined ? null
        : importReceipt(await invoke('research.library.getImportOperation', request.metadataImport));
      if (metadata !== null && metadata.destinationProjectId !== null && metadata.destinationProjectId !== context.projectId) {
        throw new Error('literature_status_project_mismatch');
      }
      const metadataImport = metadata ?? {statusScope: 'metadata_import', status: 'unknown', reason: 'metadata_lookup_not_requested'};
      if (metadata !== null && metadata.acquisitionBatchId === undefined) {
        const unknown = {status: 'unknown', reason: 'no_acquisition_batch_receipt'};
        return statusResult.parse({readAt: new Date().toISOString(), metadataImport, processing: unknown,
          acquisition: unknown, parsing: unknown, indexing: unknown, wiki: unknown,
          limitations: ['元数据回执未记录后台批次，不能推断全文已完成或未请求。可用 processing.libraryItemId 独立查询持久任务。']});
      }
      const query = listPaperAcquisitionToolSchema.parse({...request.processing,
        ...(metadata === null ? {} : {operationId: metadata.acquisitionBatchId,
          destination: metadata.destinationProjectId === null ? 'library_only' : 'current_project'})});
      const result = await getProcessing(query);
      return statusResult.parse({readAt: new Date().toISOString(), metadataImport,
        processing: {...result, statusScope: 'fulltext_processing', offset: query.offset, limit: query.limit},
        acquisition: result.jobs.map(job => phaseStatus(job, ['resolve', 'download', 'import'])),
        parsing: result.jobs.map(job => phaseStatus(job, ['parse'])),
        indexing: result.jobs.map(job => phaseStatus(job, ['index'])),
        wiki: result.jobs.map(job => phaseStatus(job, ['wiki'])),
        limitations: ['metadataImport.status/counts 只描述元数据；processingQueued 不是完成数。',
          '阶段数组仅覆盖 processing 当前页，total 是任务总数；按 processing.nextOffset 续读，不能据本页宣称整批完成。',
          '账本只记录当前阶段；非当前阶段在全流程 ready 前标为 unknown，保留原始 job、错误与重试时间供核查。readAt 是读取时间，各页不是原子快照。']});
    }, {
      name: 'research_literature_status', schema: literatureStatusSchema,
      metadata: {toolCatalog: {exemplars: [
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {processing: {offset: 0, limit: 20}}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {metadataImport: {requestId: 'request', offset: 0, limit: 10}, processing: {offset: 0, limit: 20}}}
      ]}},
      description: '只读聚合元数据导入与持久后台处理。可传 metadataImport（operationId/requestId 与分页）自动关联 acquisitionBatchId，或 processing（批次/libraryItemId/目标及分页）批量读取。无参数列出当前项目任务；未知元数据及未观测阶段如实返回 unknown。保留获取、解析、索引、Wiki 的失败/阻塞及分页；只有后台 ready 表示全流程完成。重试和取消仍用独立工具。'
    })),
    processingResult.bind(tool(getProcessing, {
      name: literatureProcessingToolNames.get, schema: listPaperAcquisitionToolSchema,
      description: '分页查询当前项目持久后台文献任务，可按 operationId（导入返回的 acquisitionBatchId）或 libraryItemId 过滤。无需重新检索，跨对话读取真实 stage/status/errorCode。total 是匹配任务总数，jobs 只是当前页，按 nextOffset 继续；不得把当前页完成数当作整批完成。只有 ready 才代表该篇全流程完成，blocked/failed/unavailable/cancelled 均须如实报告。library_only 显式查询全局任务。'
    })),
    jobResult('retry').bind(tool(async input => paperAcquisitionJobSchema.parse(await invoke('research.library.retryAcquisition', input)), {
      name: literatureProcessingToolNames.retry, schema: changePaperAcquisitionToolSchema,
      description: '用户要求重试失败、受阻、不可获取或已取消的后台文献任务时调用。先查询，传准确 jobId 和 generation；返回新 generation 及后台排队状态，不等待完成。保留已获取的 PDF 和已有阶段结果。版本冲突应重新查询，不能盲目重放。'
    })),
    jobResult('cancel').bind(tool(async input => paperAcquisitionJobSchema.parse(await invoke('research.library.cancelAcquisition', input)), {
      name: literatureProcessingToolNames.cancel, schema: changePaperAcquisitionToolSchema,
      description: '仅用户明确要求取消该篇后台处理时调用。先查询并传准确 jobId/generation，按返回状态确认取消。保留元数据、已下载 PDF 和已生成工件；会话结束不是取消授权。版本冲突应重新查询。'
    }))
  ];
}

/** Provider snapshots stay in the scoped search store; model tools receive bounded previews. */
function previewCandidate(candidate: LiteratureCandidate, abstractLimit: number) {
  return {...candidate, record: {...candidate.record, abstract: candidate.record.abstract?.slice(0, abstractLimit) ?? null},
    origins: candidate.origins.map(({record: _record, rawIdentifiers: _rawIdentifiers, ...origin}) => origin),
    conflicts: candidate.conflicts.map(conflict => ({field: conflict.field, totalValues: conflict.values.length,
      values: conflict.values.slice(0, 6).map(value => ({...value,
        truncated: typeof value.value === 'string' ? value.value.length > 800 :
          Array.isArray(value.value) && value.value.length > 20,
        value: typeof value.value === 'string' ? value.value.slice(0, 800) :
          Array.isArray(value.value) ? value.value.slice(0, 20) : value.value}))}))};
}
