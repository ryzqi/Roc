import { tool } from 'langchain';
import { z } from 'zod';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { literatureAddSchema, literatureCancelImportSchema, literatureGetImportToolSchema, literatureReadSearchSchema,
  literatureSearchToolSchema, literatureSearchResultSchema, literatureImportResultSchema, literatureCandidateSchema,
  type LiteratureCandidate } from '../../../shared/schemas/literature-import';
import {listPaperAcquisitionToolSchema, listPaperAcquisitionResultSchema,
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
// LangChain serializes the Zod output shape to the provider. Mark defaulted
// fields optional there too, while retaining the pinned Zod runtime defaults.
const searchParameters = z.object({
  ...literatureSearchToolSchema.shape,
  query: literatureSearchToolSchema.shape.query.describe('论文主题、题名或检索关键词；不要把对话要求放进查询。'),
  limit: literatureSearchToolSchema.shape.limit.optional().describe('最多保留的去重候选数（1–30，默认 10），不是来源命中总数。'),
  maxPages: literatureSearchToolSchema.shape.maxPages.optional().describe('每个来源最多抓取的页数（1–3，默认 1）。')
}).strict().superRefine((input, ctx) => {
  // Reuse the same range restrictions as the application's shared schema.
  const parsed = literatureSearchToolSchema.safeParse(input);
  if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({code: 'custom', path: issue.path, message: issue.message});
});
const searchViewSchema = literatureSearchResultSchema.extend({candidates: z.array(candidatePreviewSchema)});
const importReceiptSchema = literatureImportResultSchema.extend({statusScope: z.literal('metadata_import'),
  metadataImported: z.number().int().nonnegative(), reportingInstruction: z.string()});

/** Context is captured by the main-process factory, never accepted as a model argument. */
export function createLiteratureTools(capabilities: RocCapabilityRegistry, context: LiteratureExecutionContext,
  names: { search: string; read: string; add: string; cancel?: string; importStatus?: string }): StructuredToolInterface[] {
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
  const cancelResult = defineToolResult(importReceiptSchema, {
    discovery: {domain: 'literature', taskTags: ['import', 'cancel'], prerequisites: [names.importStatus ?? 'research:research_literature_status'],
      consumes: ['literature.operationId']}
  });
  const invoke = async (capability: string, input: unknown, queryId?: string): Promise<unknown> => {
    assertLiteratureActive(context);
    return withLiteratureContext({...context, ...(queryId === undefined ? {} : {queryId})}, () => capabilities.invoke(capability, input));
  };
  const search = async (input: z.input<typeof literatureSearchToolSchema>, queryId?: string) => {
      const request = literatureSearchToolSchema.parse(input);
      const result = literatureSearchResultSchema.parse(await invoke('research.literature.search', request, queryId));
      return searchResult.parse({ ...result, candidates: result.candidates.map(candidate => previewCandidate(candidate, 800)) });
  };
  const strategy = context.searchStrategy;
  const searchTool = strategy === undefined ? tool(input => search(input), {name: names.search,
      description: '从外部学术来源发现论文；检索已入库正文请用知识检索。返回 searchId、候选 ID 和来源覆盖信息，不入库。摘要仅供导航，partial 不代表完整检索。',
      schema: searchParameters }) : tool(({queryId}) => {
        const query = strategy.plan.queries.find(entry => entry.id === queryId);
        if (query === undefined) throw new Error('research_search_query_id_invalid');
        const {id: _id, ...parameters} = query;
        return search(parameters, queryId);
      }, {name: names.search, description: '执行本阶段已批准检索计划中的 queryId 对应的固定查询。从已批准的 search_strategy 取得 queryId；如未取得且当前允许，使用 artifact_read 查看计划。不能修改查询、来源、年份、条数或页数；计划变更后旧运行拒绝执行。返回候选和实际逐页回执，未加入文献库。',
        // Role tools reuse this schema to reject unapproved IDs before reserving an external effect.
        schema: z.object({queryId: z.enum(strategy.plan.queries.map(query => query.id),
          {error: 'research_search_query_id_invalid'}).describe('当前已批准、固定且不可改写的查询 ID。')}).strict()});
  return [
    searchResult.bind(searchTool),
    readResult.bind(tool(async (input) => {
      const result = literatureSearchResultSchema.parse(await invoke('research.literature.getSearch', input));
      return readResult.parse({ ...result, candidates: result.candidates.map(candidate => previewCandidate(candidate, 1500)) });
    }, { name: names.read, description: '读取本会话、本项目已保存的候选页，不重新联网搜索。候选有效 7 天；nextOffset 为 null 即无更多已保存候选。',
      schema: literatureReadSearchSchema.omit({projectId: true}).extend({
        searchId: literatureReadSearchSchema.shape.searchId.describe('原检索返回的 searchId，不是 executionId 或 candidateId。'),
        offset: literatureReadSearchSchema.shape.offset.optional().describe('首屏省略；续读填上页的 nextOffset，不用来源页码。'),
        limit: literatureReadSearchSchema.shape.limit.optional().describe('本页最多返回的已保存候选数（1–30，默认 10）。')
      }) })),
    importResult.bind(tool(async (input) => importReceipt(await invoke('research.library.addLiterature', input)), {
      name: names.add,
      description: '在明确授权下导入 entries（1–30 项）：候选、DOI 或已获 Zotero 预览条目。默认关联项目，library_only 仅入全局库。返回元数据回执；fulltext_auto 默认排队全文处理，metadata_only 不排队。同一请求重试复用 requestId。',
      schema: literatureAddSchema.omit({ projectId: true }).extend({
        entries: literatureAddSchema.shape.entries.describe('kind=candidate 用同一候选的 searchId 与 candidateId；kind=doi 用真实 DOI；kind=zotero 用已授权预览的 previewId 与 itemKey。'),
        requestId: literatureAddSchema.shape.requestId.describe('此次导入的操作标识；核对状态后重试同一请求时沿用，不为同一次导入另造 ID。'),
        destination: literatureAddSchema.shape.destination.optional().describe('默认 current_project；library_only 不关联当前项目。'),
        ingestionPolicy: literatureAddSchema.shape.ingestionPolicy.optional().describe('默认 fulltext_auto；只有用户明确只导入元数据时才用 metadata_only。')
      })
    })),
    ...(names.importStatus ? [importResult.bind(tool(async input => importReceipt(await invoke('research.library.getImportOperation', input)), {
      name: names.importStatus, description: '按原 operationId 或 requestId 分页查本会话的元数据导入回执。completed 只指元数据，全文另查后台状态。',
      schema: literatureGetImportToolSchema
    }))] : []),
    ...(names.cancel ? [cancelResult.bind(tool(async (input) => importReceipt(await invoke('research.library.cancelImportOperation', input)), {
      name: names.cancel, description: '请求取消未完成的元数据导入，不回滚已提交项或停止全文任务。返回当前回执，按原 operationId 检查终态。', schema: literatureCancelImportSchema.omit({ projectId: true })
    }))] : []),

  ];
}

function importReceipt(value: unknown) {
  const result = literatureImportResultSchema.parse(value);
  return importReceiptSchema.parse({...result, statusScope: 'metadata_import' as const,
    metadataImported: result.counts.created + result.counts.linked + result.counts.alreadyPresent,
    reportingInstruction: 'status/counts 是元数据回执；processingQueued 是提交时排队数，不是全文完成数。'});
}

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
      aliases: ['文献处理状态', '导入进度'],
      consumes: ['literature.operationId', 'literature.requestId', 'literature.acquisitionBatchId', 'literature.libraryItemId'],
      produces: ['literature.jobId', 'literature.generation', 'literature.libraryItemId']},
    handles: result => 'jobs' in result.processing && result.processing.jobs.length
      ? ['literature.jobId', 'literature.generation', 'literature.libraryItemId'] : []
  });
  const invoke = async (capability: string, input: Record<string, unknown>): Promise<unknown> => {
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
      description: '只读元数据导入与后台全文状态。metadataImport 按原 operationId/requestId 查回执并关联批次；processing 直接筛选后台任务。无参数读当前项目任务。unknown 未观测，只有后台 ready 表示该篇全文链路完成。'
    })),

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
