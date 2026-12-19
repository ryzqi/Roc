import {createHash} from 'node:crypto';
import {tool} from 'langchain';
import {z} from 'zod';
import type {StructuredToolInterface} from '@langchain/core/tools';
import type {RocCapabilityRegistry} from '../../kernel/types';
import {createResearchCapabilityInvoker} from './research-capability-invoker';
import type {ResearchToolDescriptor} from './research-tools';
import {wikiSearchSchema, wikiSectionReadSchema,
  wikiPageSchema, wikiSectionSchema, wikiSectionDetailSchema, wikiSearchResultSchema, wikiRelationProjectionsSchema, type WikiPage, type WikiSearchResult} from '../../../shared/schemas/research-wiki-pages';
import {scientificEntitySearchSchema, scientificFactSearchSchema, scientificRelationSearchSchema,
  scientificKnowledgeSearchResultSchema} from '../../../shared/schemas/research-scientific-knowledge-search';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';

const readNames = ['wiki_search', 'wiki_read'];
export const WIKI_TOOL_DESCRIPTORS: readonly ResearchToolDescriptor[] = [
  ...readNames.map(name => ({name, scope: 'app' as const, effectClass: 'none' as const, riskLevel: 'low' as const,
    executionScopes: ['main', 'subagent'] as ResearchToolDescriptor['executionScopes']}))
];
const id = z.string().trim().min(1).max(300);
const pageVersion = z.string().regex(/^[a-f0-9]{64}$/u);
const pageSchema = z.object({view: z.literal('page'), pageId: id, offset: z.number().int().min(0).max(100).default(0),
  expectedVersion: pageVersion.optional()}).strict().refine(request => request.offset === 0 || request.expectedVersion !== undefined,
  {path: ['expectedVersion'], message: 'research_wiki_page_version_required: use the version from the first page.'});
const sectionSchema = wikiSectionReadSchema.omit({projectId: true});
const relationsRequestSchema = z.object({view: z.literal('relations'), pageId: id}).strict();
const followRequestSchema = z.object({view: z.literal('follow'), pageId: id,
  expectedRevision: z.number().int().positive(), targetPageId: id}).strict();
const contentRequestSchema = z.discriminatedUnion('view', [
  pageSchema, sectionSchema.extend({view: z.literal('section')}),
  relationsRequestSchema, followRequestSchema
]);
const contentToolSchema = z.object({
  view: z.enum(['page', 'section', 'relations', 'follow']), pageId: id,
  offset: z.number().int().nonnegative().optional(), expectedVersion: pageVersion.optional(),
  sectionId: sectionSchema.shape.sectionId.optional(), expectedRevision: sectionSchema.shape.expectedRevision.optional(),
  maxChars: sectionSchema.shape.maxChars.unwrap().optional(), targetPageId: id.optional()
}).strict().pipe(contentRequestSchema);
const pageResultSchema = wikiPageSchema.pick({page: true, basisDigest: true, paperJob: true, sources: true, lint: true, links: true}).extend({
  derived: z.literal(true), version: pageVersion, scientificReview: z.string(), sections: z.array(wikiSectionSchema.omit({dependencies: true})),
  nextOffset: z.number().int().nonnegative().nullable(), sourcesTruncated: z.boolean(), lintTruncated: z.boolean(), fallback: z.string()
}).strict();
const relationsResultSchema = z.strictObject({relations: wikiRelationProjectionsSchema, scientificApproval: z.literal('unreviewed')});
const contentResultSchema = z.discriminatedUnion('view', [
  z.object({view: z.literal('page'), data: pageResultSchema}).strict(),
  z.object({view: z.literal('section'), data: wikiSectionDetailSchema}).strict(),
  z.object({view: z.literal('relations'), data: relationsResultSchema}).strict(),
  z.object({view: z.literal('follow'), data: pageResultSchema}).strict()
]);
const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}… [截断]` : value;

const scienceSearchSchema = z.discriminatedUnion('kind', [
  wikiSearchSchema.omit({projectId: true}).extend({kind: z.literal('page')}),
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
const searchResultSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('page'), data: navigationResultSchema}).strict(),
  z.object({kind: z.enum(['entity', 'fact', 'relation']), data: scienceResultSchema}).strict()
]);
// Providers need an object root. Apply defaults only after the exact kind has
// been validated, so omitted filters cannot introduce fields from another kind.
const scienceToolSchema = z.object({
  documentIds: scientificEntitySearchSchema.shape.documentIds.unwrap().optional(),
  query: scientificEntitySearchSchema.shape.query.unwrap().optional(),
  ...wikiSearchSchema.pick({kinds: true, layers: true, templates: true}).shape,
  offset: scientificEntitySearchSchema.shape.offset.unwrap().optional(),
  limit: scientificEntitySearchSchema.shape.limit.unwrap().optional(),
  basisDigest: scientificEntitySearchSchema.shape.basisDigest.unwrap().optional(),
  kind: z.enum(['page', 'entity', 'fact', 'relation']).describe('page: kinds/layers/templates；entity: entityTypes；fact: factTypes/methodId/datasetId/metricId/baselineId/datasetVersion/split；relation: relationTypes/entityId/fromEntityId/toEntityId。只传对应分支字段。'),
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
export function createWikiTools(input: {projectId: string; signal: AbortSignal; capabilities: RocCapabilityRegistry}): StructuredToolInterface[] {
  const navigationResult = defineToolResult(navigationResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], aliases: ['Wiki 搜索'],
      produces: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']},
    handles: result => result.pages.length ? ['wiki.pageId', 'wiki.revision',
      ...(result.pages.some(page => page.matches.length) ? ['wiki.sectionId'] : [])] : []
  });
  const scienceResult = defineToolResult(scienceResultSchema);
  const pageResult = defineToolResult(pageResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], prerequisites: ['research:wiki_search'],
      consumes: ['wiki.pageId'], produces: ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', 'evidence.evidenceId']},
    handles: result => ['wiki.revision', 'wiki.basisDigest', ...(result.sections.length ? ['wiki.sectionId'] : []),
      ...(result.sources.length ? ['evidence.evidenceId'] : [])]
  });
  const sectionResult = defineToolResult(wikiSectionDetailSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], prerequisites: ['research:wiki_read'],
      consumes: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']}
  });
  const searchResult = defineToolResult(searchResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence', 'entities', 'facts', 'relations'], aliases: ['Wiki 搜索', '科研实体', '科研事实', '科研关系'],
      produces: ['wiki.pageId', 'wiki.revision', 'wiki.sectionId']},
    handles: result => result.kind === 'page' ? navigationResult.contract.decodeHandles(JSON.stringify(result.data)) : []
  });
  const contentResult = defineToolResult(contentResultSchema, {
    discovery: {domain: 'wiki', taskTags: ['navigation', 'evidence'], aliases: ['Wiki 正文', 'Wiki 章节'],
      prerequisites: ['research:wiki_search'], consumes: ['wiki.pageId'],
      produces: ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', 'evidence.evidenceId']},
    handles: result => result.view === 'page' || result.view === 'follow' ? pageResult.contract.decodeHandles(JSON.stringify(result.data))
      : result.view === 'section' ? ['wiki.revision', 'wiki.basisDigest', 'wiki.sectionId', ...(result.data.section.evidenceIds.length ? ['evidence.evidenceId'] : [])] : []
  });
  const visited = new Set<string>();
  const capability = createResearchCapabilityInvoker(input, {projectId: input.projectId});
  const invoke = <T>(name: string, request: Record<string, unknown>): Promise<T> =>
    capability.invoke<T>(`research.wiki.${name}`, request);
  const readSection = async (request: z.output<typeof sectionSchema>) => {
    const result = sectionResult.parse(await invoke('section', request));
    if (result.page.projectId !== input.projectId || result.page.id !== request.pageId ||
        result.page.revision !== request.expectedRevision || result.section.id !== request.sectionId) {
      throw new Error('research_wiki_tool_binding_mismatch');
    }
    return result;
  };
  const searchScience = async (kind: Exclude<z.infer<typeof scienceSearchSchema>['kind'], 'page'>, request: Record<string, unknown>) => {
    const result = scientificKnowledgeSearchResultSchema.parse(await invoke('knowledge.search', {...request, kind}));
    if (result.projectId !== input.projectId || result.kind !== kind) throw new Error('research_scientific_tool_project_mismatch');
    return scienceResult.parse({...result, supportStatus: 'requires_validation',
      nextStep: '使用命中的documentId检索原始科学对象，再通过read_evidence_context(view=scientific)及research_validate_scientific_evidence核查；来源有效不等于科学确认。'});
  };
  const projectPage = (page: WikiPage, offset: number, trackRead = true, expectedVersion?: string) => {
    if (page.page.projectId !== input.projectId) throw new Error('research_wiki_tool_project_mismatch');
    // Hash material visible in any page, including source or stale-status
    // changes that do not save a new prose revision.
    const version = createHash('sha256').update(JSON.stringify({
      page: page.page, basisDigest: page.basisDigest, current: page.current,
      paperJob: page.paperJob, sources: page.sources, lint: page.lint, links: page.links
    })).digest('hex');
    if (expectedVersion !== undefined && expectedVersion !== version) {
      throw new Error('research_wiki_page_version_changed: discard old pages and restart at offset 0.');
    }
    const key = `${page.page.id}:${version}:${offset}`;
    if (trackRead && visited.has(key)) throw new Error('wiki_page_already_read: use the prior result or another section offset');
    if (trackRead) visited.add(key);
    const sections = page.current?.sections.slice(offset, offset + 3) ?? [];
    const evidenceIds = new Set(sections.flatMap(section => section.evidenceIds));
    return pageResult.parse({derived: true, version, scientificReview: 'Wiki 草稿不代表人工科学审核；事实必须引用下列原始 evidenceId，并核查原文。',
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
    searchResult.bind(tool(async request => {
      if (request.kind !== 'page') {
        const {kind, ...fields} = request;
        return searchResult.parse({kind, data: await searchScience(kind, fields)});
      }
      const {kind, ...fields} = request;
      const result = await invoke<WikiSearchResult>('search', fields);
      if (result.pages.some(page => page.projectId !== input.projectId)) throw new Error('research_wiki_tool_project_mismatch');
      return searchResult.parse({kind, data: navigationResult.parse({...result, derived: true, pages: result.pages.slice(0, 10),
        nextOffset: result.pages.length > 10 ? fields.offset + 10 : result.nextOffset,
        scientificReview: '章节命中仅供导航；用页面 id、revision 和匹配项的 sectionId 读章节，再核查原文。',
        fallback: '无命中时使用 research_search_scientific_knowledge 检索原文，依据原轮次读取上下文和验证证据。'})});
    }, {name: 'wiki_search',
      metadata: {toolCatalog: {exemplars: [
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'page', query: ''}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'entity', query: 'Original baseline', limit: 5}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'fact', factTypes: ['experimental_result'], split: 'test', limit: 5}},
        {source: 'tests/unit/research-tool-consolidation.test.mjs: catalog exemplars', input: {kind: 'relation', relationTypes: ['EVALUATES_WITH'], limit: 5}}
      ]}},
      description: 'kind=page 搜索当前项目 Wiki 标题和章节，派生内容仅供导航；entity/fact/relation 检索已发布科研事实，保留原始定位、条件和单位。使用相同筛选、basisDigest 和 nextOffset 续读；命中不是人工科学确认。',
      schema: scienceToolSchema})),
    contentResult.bind(tool(async request => {
      if (request.view === 'page') {
        const page = await invoke<WikiPage>('read', {pageId: request.pageId});
        if (page.page.id !== request.pageId) throw new Error('research_wiki_tool_binding_mismatch');
        return contentResult.parse({view: request.view,
          data: projectPage(page, request.offset, false, request.expectedVersion)});
      }
      if (request.view === 'section') {
        const {view, ...fields} = request;
        return contentResult.parse({view, data: await readSection(fields)});
      }
      if (request.view === 'relations') return contentResult.parse({view: request.view,
        data: {relations: await invoke('relations', {pageId: request.pageId}), scientificApproval: 'unreviewed'}});
      const {view, ...fields} = request;
      return contentResult.parse({view, data: projectPage(await invoke<WikiPage>('follow', fields), 0)});
    }, {name: 'wiki_read',
      description: 'view=page 每页预览3节，offset 是章节索引；续读传 expectedVersion=上一页的 version，版本变化时从第一页重读。section 用 sectionId/expectedRevision 分页读准确修订，offset 是字符位置；relations 读未审核关系；follow 用原页 expectedRevision/targetPageId 沿真实链接跳转。各分支严格独立；引文回到原始来源。',
      schema: contentToolSchema}))
  ];
}
