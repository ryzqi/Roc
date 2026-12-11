import {selectedResearchBinding} from './research-tool-compatibility';
import {tool} from 'langchain';
import {claimComparisonToolSchema, claimComparisonSchema} from '../../../shared/schemas/research-claim-comparison';
import {z} from 'zod';
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../kernel/types';
import type {ResearchToolDescriptor} from './research-tools';
import {wikiCreateSchema, wikiSaveSchema, wikiSearchSchema, wikiUpdateSourcesSchema, wikiSectionReadSchema, wikiResynthesizeSchema,
  wikiPageSchema, wikiSectionSchema, wikiSectionDetailSchema, wikiSearchResultSchema, wikiRelationProjectionsSchema, type WikiPage, type WikiSearchResult} from '../../../shared/schemas/research-wiki-pages';
import {scientificEntitySearchSchema, scientificFactSearchSchema, scientificRelationSearchSchema,
  scientificKnowledgeSearchResultSchema} from '../../../shared/schemas/research-scientific-knowledge-search';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';
import {toolDiscovery} from '../../services/deep-agent/tools/definitions/discovery';

const readNames = ['research_wiki_search', 'research_wiki_search_science', 'research_wiki_search_entities', 'research_wiki_search_facts', 'research_wiki_search_relations',
  'research_wiki_read_content', 'research_wiki_read', 'research_wiki_read_relations', 'research_wiki_follow', 'research_wiki_lint', 'research_wiki_read_section', 'research_compare_claims'];
export const WIKI_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  ...readNames.map(name => ({name, scope: 'app' as const, effectClass: 'none' as const, riskLevel: 'low' as const,
    executionScopes: ['main', 'subagent'] as ResearchToolDescriptor['executionScopes']})),
  ...['research_wiki_create', 'research_wiki_draft', 'research_wiki_resynthesize', 'research_wiki_update_sources', 'research_wiki_retry_paper'].map(name => ({name, scope: 'app' as const,
    effectClass: 'external_call' as const, riskLevel: 'low' as const, executionScopes: ['main'] as ResearchToolDescriptor['executionScopes']}))
];
const id = z.string().trim().min(1).max(300);
const {projectId: _projectId, ...createFields} = wikiCreateSchema.shape;
const createSchema = z.object(createFields).strict();
const pageSchema = z.object({pageId: id, offset: z.number().int().min(0).max(100).default(0)}).strict();
const sectionSchema = wikiSectionReadSchema.omit({projectId: true});
const contentRequestSchema = z.discriminatedUnion('view', [
  pageSchema.extend({view: z.literal('page')}), sectionSchema.extend({view: z.literal('section')})
]);
const contentToolSchema = z.object({
  view: z.enum(['page', 'section']), pageId: id,
  offset: z.number().int().nonnegative().optional(),
  sectionId: sectionSchema.shape.sectionId.optional(), expectedRevision: sectionSchema.shape.expectedRevision.optional(),
  maxChars: sectionSchema.shape.maxChars.unwrap().optional()
}).strict().pipe(contentRequestSchema);
const pageResultSchema = wikiPageSchema.pick({page: true, basisDigest: true, paperJob: true, sources: true, lint: true, links: true}).extend({
  derived: z.literal(true), scientificReview: z.string(), sections: z.array(wikiSectionSchema.omit({dependencies: true})),
  nextOffset: z.number().int().nonnegative().nullable(), sourcesTruncated: z.boolean(), lintTruncated: z.boolean(), fallback: z.string()
}).strict();
const contentResultSchema = z.discriminatedUnion('view', [
  z.object({view: z.literal('page'), data: pageResultSchema}).strict(),
  z.object({view: z.literal('section'), data: wikiSectionDetailSchema}).strict()
]);
const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}… [截断]` : value;

const scienceSearchSchema = z.discriminatedUnion('kind', [
  scientificEntitySearchSchema.omit({projectId: true}),
  scientificFactSearchSchema.omit({projectId: true}),
  scientificRelationSearchSchema.omit({projectId: true})
]);
const scienceResultSchema = scientificKnowledgeSearchResultSchema.extend({
  supportStatus: z.literal('requires_validation'), nextStep: z.string()
});
const navigationResultSchema = wikiSearchResultSchema.extend({
  derived: z.literal(true), scientificReview: z.string(), fallback: z.string()
});
// Providers need an object root. Apply defaults only after the exact kind has
// been validated, so omitted filters cannot introduce fields from another kind.
const scienceToolSchema = z.object({
  documentIds: scientificEntitySearchSchema.shape.documentIds.unwrap().optional(),
  query: scientificEntitySearchSchema.shape.query.unwrap().optional(),
  offset: scientificEntitySearchSchema.shape.offset.unwrap().optional(),
  limit: scientificEntitySearchSchema.shape.limit.unwrap().optional(),
  basisDigest: scientificEntitySearchSchema.shape.basisDigest.unwrap().optional(),
  kind: z.enum(['entity', 'fact', 'relation']).describe('entity: entityTypes；fact: factTypes/methodId/datasetId/metricId/baselineId/datasetVersion/split；relation: relationTypes/entityId/fromEntityId/toEntityId。只传对应类型的过滤字段。'),
  entityTypes: scientificEntitySearchSchema.shape.entityTypes.unwrap().optional(),
  factTypes: scientificFactSearchSchema.shape.factTypes.unwrap().optional(),
  methodId: scientificFactSearchSchema.shape.methodId.unwrap().optional(),
  datasetId: scientificFactSearchSchema.shape.datasetId.unwrap().optional(),
  metricId: scientificFactSearchSchema.shape.metricId.unwrap().optional(),
  baselineId: scientificFactSearchSchema.shape.baselineId.unwrap().optional(),
  datasetVersion: scientificFactSearchSchema.shape.datasetVersion.unwrap().optional(),
  split: scientificFactSearchSchema.shape.split.unwrap().optional(),
  relationTypes: scientificRelationSearchSchema.shape.relationTypes.unwrap().optional(),
  entityId: scientificRelationSearchSchema.shape.entityId.unwrap().optional(),
  fromEntityId: scientificRelationSearchSchema.shape.fromEntityId.unwrap().optional(),
  toEntityId: scientificRelationSearchSchema.shape.toEntityId.unwrap().optional()
}).strict().pipe(scienceSearchSchema);

/** Paginated navigation over derived drafts; all factual citations still target original evidence. */
export function createWikiTools(input: {projectId: string; signal: AbortSignal; capabilities: RocCapabilityRegistry; frozenToolNames?: ReadonlySet<string>}): StructuredToolInterface[] {
  const navigationResult = defineToolResult(navigationResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], aliases: ['Wiki 搜索'],
      produces: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']},
    handles: result => result.pages.length ? ['wiki.pageId', 'wiki.revision',
      ...(result.pages.some(page => page.matches.length) ? ['wiki.sectionId'] : [])] : []
  });
  const scienceResult = defineToolResult(scienceResultSchema);
  const pageResult = defineToolResult(pageResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], prerequisites: ['research:research_wiki_search'],
      consumes: ['wiki.pageId'], produces: ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', 'evidence.evidenceId']},
    handles: result => ['wiki.revision', 'wiki.basisDigest', ...(result.sections.length ? ['wiki.sectionId'] : []),
      ...(result.sources.length ? ['evidence.evidenceId'] : [])]
  });
  const sectionResult = defineToolResult(wikiSectionDetailSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], prerequisites: ['research:research_wiki_read'],
      consumes: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']}
  });
  const followResult = defineToolResult(pageResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation'], prerequisites: ['research:research_wiki_read'],
      consumes: ['wiki.pageId', 'wiki.revision', 'wiki.targetPageId']},
    handles: result => pageResult.contract.decodeHandles(JSON.stringify(result))
  });
  const contentResult = defineToolResult(contentResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], aliases: ['Wiki 正文', 'Wiki 章节', 'research_wiki_read', 'research_wiki_read_section'],
      prerequisites: ['research:research_wiki_search'], consumes: ['wiki.pageId'],
      produces: ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', 'evidence.evidenceId']},
    handles: result => result.view === 'page' ? pageResult.contract.decodeHandles(JSON.stringify(result.data))
      : ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', ...(result.data.section.evidenceIds.length ? ['evidence.evidenceId'] : [])]
  });
  const comparisonResult = defineToolResult(claimComparisonSchema);
  const draftResult = defineToolResult(wikiPageSchema.pick({page: true, basisDigest: true, lint: true}));
  const relationsResult = defineToolResult(z.strictObject({relations: wikiRelationProjectionsSchema, scientificApproval: z.literal('unreviewed')}));
  const retryResult = defineToolResult(wikiPageSchema.pick({page: true, paperJob: true}));
  const lintResult = defineToolResult(z.strictObject({page: wikiPageSchema.shape.page, issues: wikiPageSchema.shape.lint,
    nextOffset: z.number().int().nonnegative().nullable(), scope: z.string()}));
  const createResult = defineToolResult(z.strictObject({page: wikiPageSchema.shape.page, instruction: z.string()}));
  const visited = new Set<string>();
  const invoke = async <T>(name: string, request: object): Promise<T> => {
    input.signal.throwIfAborted();
    const result = await input.capabilities.invoke<unknown, T>(`research.wiki.${name}`, {...request, projectId: input.projectId}, input.signal);
    input.signal.throwIfAborted();return result;
  };
  const readSection = async (request: z.output<typeof sectionSchema>) => {
    const result = sectionResult.parse(await invoke('section', request));
    if (result.page.projectId !== input.projectId || result.page.id !== request.pageId ||
        result.page.revision !== request.expectedRevision || result.section.id !== request.sectionId) {
      throw new Error('research_wiki_tool_binding_mismatch');
    }
    return result;
  };
  const searchScience = async (kind: z.infer<typeof scienceSearchSchema>['kind'], request: object) => {
    const result = scientificKnowledgeSearchResultSchema.parse(await invoke('knowledge.search', {...request, kind}));
    if (result.projectId !== input.projectId || result.kind !== kind) throw new Error('research_scientific_tool_project_mismatch');
    return scienceResult.parse({...result, supportStatus: 'requires_validation',
      nextStep: '使用命中的documentId检索原始科学对象，再通过research_read_scientific_context及research_validate_scientific_evidence核查；来源有效不等于科学确认。'});
  };
  const projectPage = (page: WikiPage, offset: number, trackRead = true) => {
    if (page.page.projectId !== input.projectId) throw new Error('research_wiki_tool_project_mismatch');
    const key = `${page.page.id}:${page.page.revision}:${offset}`;
    if (trackRead && visited.has(key)) throw new Error('wiki_page_already_read: use the prior result or another section offset');
    if (trackRead) visited.add(key);
    const sections = page.current?.sections.slice(offset, offset + 3) ?? [];
    const evidenceIds = new Set(sections.flatMap(section => section.evidenceIds));
    return pageResult.parse({derived: true, scientificReview: 'Wiki 草稿不代表人工科学审核；事实必须引用下列原始 evidenceId，并核查原文。',
      page: page.page, basisDigest: page.basisDigest, paperJob: page.paperJob,
      sections: sections.map(({dependencies: _dependencies, ...section}) => ({...section, body: clip(section.body, 1200),
        evidenceIds: section.evidenceIds.slice(0, 10), claimIds: section.claimIds.slice(0, 10), links: section.links.slice(0, 10)})),
      nextOffset: (page.current?.sections.length ?? 0) > offset + 3 ? offset + 3 : null,
      sources: page.sources.filter(source => evidenceIds.has(source.evidenceId)).slice(0, 8)
        .map(source => ({...source, excerpt: clip(source.excerpt, 400)})),
      sourcesTruncated: [...evidenceIds].length > 8,
      lint: page.lint.slice(0, 8), lintTruncated: page.lint.length > 8, links: page.links.slice(0, 8),
      fallback: '证据不足、来源失效或原句问题：使用 research_search_scientific_knowledge 与 research_validate_scientific_evidence 核验，只有原始 knowledge chunkId 才能交给 research_capture_evidence；不要把 Wiki 文字当成新证据。'});
  };
  return [
    scienceResult.bind(tool(({kind, ...request}) => searchScience(kind, request), {
      name: 'research_wiki_search_science',
      metadata: {modelMetadataSource: 'roc', outputSchema: z.toJSONSchema(scienceResultSchema), toolCatalog: {
        domain: 'wiki', taskTags: ['evidence', 'entities', 'facts', 'relations'],
        aliases: ['科研实体', '科研事实', '科研关系', 'research_wiki_search_entities', 'research_wiki_search_facts', 'research_wiki_search_relations'], exemplars: [
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'entity', query: 'Original baseline', limit: 5}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'fact', factTypes: ['experimental_result'], split: 'test', limit: 5}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'relation', relationTypes: ['EVALUATES_WITH'], limit: 5}}
      ]}},
      description: '按 kind 检索已发布科研实体、事实或关系。保留原始定位、实验条件和单位；用相同筛选、basisDigest 与 nextOffset 续读。exactMatch 仅表示名称匹配，命中仍需原文核验。',
      schema: scienceToolSchema
    })),
    ...([
      {kind: 'entity', name: 'entities', schema: scientificEntitySearchSchema.omit({projectId: true, kind: true}),
        description: '按原始名称及显式别名分页查找当前项目的科研实体。exactMatch只表示名称匹配，不合并跨论文身份；用返回ID查事实和关系。'},
      {kind: 'fact', name: 'facts', schema: scientificFactSearchSchema.omit({projectId: true, kind: true}),
        description: '按Method/Model、Dataset、Metric及实验条件分页查找来源有效的科研事实。保留原值、单位、unknown条件和原始PDF定位；科学支持仍未审核。'},
      {kind: 'relation', name: 'relations', schema: scientificRelationSearchSchema.omit({projectId: true, kind: true}),
        description: '按实体端点和有来源的关系类型分页查找科研关系与有意义邻居。返回原始证据，不把相似名称当成关系。'}
    ] as const).flatMap(({kind, name, schema, description}) =>
      selectedResearchBinding(input.frozenToolNames, `research_wiki_search_${name}`, binding =>
        scienceResult.bind(tool(request => searchScience(kind, request), {name: binding, description,
          schema, metadata: toolDiscovery('wiki', ['evidence', name])})))),
    comparisonResult.bind(tool(async request => {
      input.signal.throwIfAborted();
      const result = await input.capabilities.invoke('research.claims.compare', {...request, projectId: input.projectId}, input.signal);
      input.signal.throwIfAborted();
      return comparisonResult.parse(result);
    }, {name: 'research_compare_claims', description: '比较两个准确主张版本的实验条件。条件差异不能认定矛盾，unknown 返回不可判定；可比的相反结论只产生未审核冲突候选，不确认任何科学关系。引用原始 evidenceIds。',
      schema: claimComparisonToolSchema})),
    navigationResult.bind(tool(async request => {
      const result = await invoke<WikiSearchResult>('search', request);
      if (result.pages.some(page => page.projectId !== input.projectId)) throw new Error('research_wiki_tool_project_mismatch');
      const {offset} = request;
      return navigationResult.parse({...result, derived: true, pages: result.pages.slice(0, 10),
        nextOffset: result.pages.length > 10 ? offset + 10 : result.nextOffset,
        scientificReview: '章节命中仅供导航；用页面 id、revision 和匹配项的 sectionId 读章节，再核查原文。',
        fallback: '无命中时使用 research_search_scientific_knowledge 检索原文，依据原轮次读取上下文和验证证据。'});
    }, {name: 'research_wiki_search', description: '搜索当前项目 Wiki 标题和章节。返回页面 id、revision、章节命中与 nextOffset。派生内容仅供导航，不能作为引文或独立证据。',
      schema: wikiSearchSchema.omit({projectId: true})})),
    contentResult.bind(tool(async request => {
      if (request.view === 'page') return contentResult.parse({view: request.view,
        data: projectPage(await invoke<WikiPage>('read', {pageId: request.pageId}), request.offset, false)});
      const {view, ...fields} = request;
      return contentResult.parse({view, data: await readSection(fields)});
    }, {name: 'research_wiki_read_content',
      description: '读取 Wiki。view=page 预览每页最多 3 节，offset 是章节索引；view=section 用 sectionId 和 expectedRevision 读匹配修订，offset 是字符位置。按 nextOffset 续读；引用回到原始来源。',
      schema: contentToolSchema})),
    ...selectedResearchBinding(input.frozenToolNames, 'research_wiki_read', name =>
      pageResult.bind(tool(async ({pageId, offset}) => projectPage(await invoke<WikiPage>('read', {pageId}), offset), {
        name, description: '分页读取派生草稿、修订和依据摘要。每次 3 节，按 nextOffset 继续；检查 lint 和原始 evidenceId。相同修订/页码不可重复访问。', schema: pageSchema}))),
    ...selectedResearchBinding(input.frozenToolNames, 'research_wiki_read_section', name =>
      sectionResult.bind(tool(readSection, {name,
        description: '按 expectedRevision 分页读一节 Wiki 草稿。paperSources 仅给原文定位；先定位原始对象或知识库命中，再核验，不把草稿存作证据。',
        schema: sectionSchema}))),
    draftResult.bind(tool(async request => {
      const result = await invoke<WikiPage>('resynthesize', request);
      return draftResult.parse({page: result.page, basisDigest: result.basisDigest, lint: result.lint.slice(0, 10)});
    }, {name: 'research_wiki_resynthesize', description: '对最多 3 节 stale 助手正文执行增量重新综合。先读最新修订和 basisDigest；只用当前原始依据，保留人工内容，结果仍未审核。',
      schema: wikiResynthesizeSchema.omit({projectId: true})})),
    draftResult.bind(tool(async request => {
      const result = await invoke<WikiPage>('updateSources', request);
      return draftResult.parse({page: result.page, basisDigest: result.basisDigest, lint: result.lint});
    }, {name: 'research_wiki_update_sources', description: '把新增或更新论文代次加入指定助手章节，只重新综合这些章节。先读当前 revision/basisDigest 和准确 generationId；保留人工章节及旧修订，结果仍未人工审核。',
      schema: wikiUpdateSourcesSchema.omit({projectId: true})})),
    relationsResult.bind(tool(async request => relationsResult.parse({relations: await invoke('relations', request), scientificApproval: 'unreviewed'}), {name: 'research_wiki_read_relations',
      metadata: toolDiscovery('wiki', ['evidence', 'relations'], {prerequisites: ['research:research_wiki_read'], consumes: ['wiki.pageId']}),
      description: '读取当前 Wiki 的有来源关系及跨论文条件比较。关系是未审核候选；条件不完整时不得宣称相互矛盾或合并实体。',
      schema: z.object({pageId: id}).strict()})),
    retryResult.bind(tool(async request => {
      const result = await invoke<WikiPage>('paper.retry', request);
      return retryResult.parse({page: result.page, paperJob: result.paperJob});
    }, {name: 'research_wiki_retry_paper', description: '默认模型配置修复后，重试当前来源页的自动 Paper Card。不会改写人工或助手正文。',
      schema: z.object({pageId: id}).strict()})),
    followResult.bind(tool(async request => projectPage(await invoke<WikiPage>('follow', request), 0), {
      name: 'research_wiki_follow', description: '沿已读取修订中的真实页面链接跳转；传原页的准确 revision。无法沿不存在的链接或其他项目导航。',
      schema: z.object({pageId: id, expectedRevision: z.number().int().positive(), targetPageId: id}).strict()})),
    lintResult.bind(tool(async ({pageId, offset}) => {
      const page = await invoke<WikiPage>('read', {pageId});
      return lintResult.parse({page: page.page, issues: page.lint.slice(offset, offset + 20),
        nextOffset: page.lint.length > offset + 20 ? offset + 20 : null,
        scope: '仅结构、依赖及已记录反对关系候选检查；不能验证语义支持或代替人工审核。'});
    }, {name: 'research_wiki_lint', description: '检查来源过期、依赖缺失、断链、无引用章节和反对关系候选。科学支持仍需原始关系审核。', schema: pageSchema})),
    createResult.bind(tool(async request => {
      const result = await invoke<WikiPage>('create', request);
      return createResult.parse({page: result.page, instruction: '来源摘录正在编译；之后读取页面，再依据准确原文综合草稿。'});
    }, {name: 'research_wiki_create', description: '用准确的已捕获 evidenceId/claimId 创建主题、比较或争议草稿。捕获证据会自动创建来源页；不能把 Wiki 文本回灌成证据。',
      schema: createSchema})),
    draftResult.bind(tool(async request => {
      const result = await invoke<WikiPage>('draft', request);
      return draftResult.parse({page: result.page, basisDigest: result.basisDigest, lint: result.lint.slice(0, 10)});
    }, {name: 'research_wiki_draft', description: '保存一节助手综合草稿。先读取当前页，用准确 revision/basisDigest 及有效原始 evidenceId；每个事实在正文标明证据。不能覆盖人工章节，不能确认科学支持。',
      metadata: toolDiscovery('wiki', ['writing'], {prerequisites: ['research:research_wiki_read'],
        consumes: ['wiki.pageId', 'wiki.revision', 'wiki.basisDigest', 'evidence.evidenceId']}),
      schema: wikiSaveSchema.omit({projectId: true})}))
  ];
}
