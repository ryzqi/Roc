import {scientificQueryResultSchema} from '../../../shared/schemas/research-scientific-query';
import {knowledgeContextRequestSchema, knowledgeContextResultSchema} from '../../../shared/schemas/research-knowledge-context';
import {tool, ToolInputParsingException, type StructuredToolInterface} from '@langchain/core/tools';
import {z} from 'zod';
import type {RocCapabilityRegistry} from '../../kernel/types';
import {createResearchCapabilityInvoker} from './research-capability-invoker';
import {scientificSearchToolRequestSchema, scientificSearchResultSchema, scientificCandidateSchema,
  type ScientificSearchResult} from '../../../shared/schemas/research-scientific-search';
import {scientificContextBudgetSchema, scientificContextResultSchema, scientificContextEvidenceSchema,
  type ScientificContextResult} from '../../../shared/schemas/research-scientific-context';
import {scientificStatementSchema, scientificEvidenceResultSchema,
  type ScientificStatement} from '../../../shared/schemas/research-scientific-evidence';
import {researchSourceLocatorSchema, type ResearchSourceLocator} from '../../../shared/schemas/research-source-locator';
import {researchContentHash} from '../research/research-files';
import {defineToolResult} from '../../services/deep-agent/tools/definitions/result-contract';

export const scientificToolNames = {
  search: 'research_search_scientific_knowledge',
  context: 'read_evidence_context',
  validate: 'research_validate_scientific_evidence'
} as const;
type Names = {search: string; context: string; validate: string};
type QuoteSource = {evidenceId: string; text: string; sourceLocator: ResearchSourceLocator};
const quoteSelectionSchema = z.object({
  id: z.string().min(1).max(2048), kind: z.literal('quote'),
  sourceId: z.string().min(1).max(2048).describe('sourceId from the selected context hit source or passage'),
  text: z.string().min(1).max(32_000).describe('Copy a unique exact excerpt, preserving newlines, punctuation and hyphenation')
}).strict();
const sourceSelectionSchema = z.object({
  id: z.string().min(1).max(2048), kind: z.literal('quote'),
  sourceId: z.string().min(1).max(2048).describe('sourceId from the selected context hit source or passage'),
  selection: z.literal('source').describe('Select the complete original source; host returns its exact text and offsets')
}).strict();

const candidateViewSchema = scientificCandidateSchema.pick({id: true, paperId: true, objectId: true, objectType: true, title: true});
const roundViewSchema = z.object({
  searchId: z.string().min(1), plan: scientificSearchResultSchema.shape.plan,
  snapshotId: z.string().min(1), generationCount: z.number().int().nonnegative(),
  channels: scientificSearchResultSchema.shape.channels, candidates: z.array(candidateViewSchema),
  hits: z.array(candidateViewSchema.extend({preview: z.string(), contentChars: z.number().int().nonnegative()}))
}).strict();
const searchViewSchema = roundViewSchema.partial().extend({
  rounds: z.array(roundViewSchema), retrievalReceiptId: scientificQueryResultSchema.shape.retrievalReceiptId,
  sourceRefs: scientificQueryResultSchema.shape.sourceRefs, degradation: scientificQueryResultSchema.shape.degradation,
  stopReason: scientificQueryResultSchema.shape.stopReason,
  legacyHits: z.array(z.object({chunkId: z.string(), documentId: z.string(), title: z.string(), preview: z.string()}).strict()),
  supportStatus: z.literal('requires_validation'), nextStep: z.string()
}).strict();
const evidenceViewSchema = scientificContextEvidenceSchema.extend({
  hits: z.array(scientificContextEvidenceSchema.shape.hits.element.extend({
    sources: z.array(scientificContextEvidenceSchema.shape.hits.element.shape.sources.element.extend({sourceId: z.string().min(1)}))
  })),
  passages: z.array(scientificContextEvidenceSchema.shape.passages.element.extend({sourceId: z.string().min(1)}))
});
const contextViewSchema = scientificContextResultSchema.extend({
  contextId: z.string().min(1), evidence: z.array(evidenceViewSchema),
  supportStatus: z.literal('requires_validation'), nextStep: z.string()
});
const scientificContextRequestSchema = z.object({searchId: z.string().min(1), candidateIds: z.array(z.string().min(1)).max(100).default([]),
  budget: scientificContextBudgetSchema.default(scientificContextBudgetSchema.parse({}))}).strict();
const textContextRequestSchema = knowledgeContextRequestSchema.omit({projectId: true}).extend({view: z.literal('text')});
const evidenceContextRequestSchema = z.object({view: z.enum(['text', 'scientific']),
  chunkId: textContextRequestSchema.shape.chunkId.optional(), expectedIndexedVersion: textContextRequestSchema.shape.expectedIndexedVersion.optional(),
  maxChars: textContextRequestSchema.shape.maxChars.unwrap().optional(), neighbors: textContextRequestSchema.shape.neighbors.unwrap().optional(),
  searchId: scientificContextRequestSchema.shape.searchId.optional(), candidateIds: scientificContextRequestSchema.shape.candidateIds.unwrap().optional(),
  budget: scientificContextBudgetSchema.partial().optional()
}).strict().pipe(z.discriminatedUnion('view', [textContextRequestSchema,
  scientificContextRequestSchema.extend({view: z.literal('scientific')})]));
const evidenceResultViewSchema = scientificEvidenceResultSchema.extend({
  resolvedQuotes: z.array(z.object({statementId: z.string().min(1), sourceId: z.string().min(1), evidenceId: z.string().min(1),
    text: z.string(), sourceLocator: researchSourceLocatorSchema,
    start: z.number().int().nonnegative(), end: z.number().int().nonnegative()}).strict()).optional()
});

/** Keep full receipts in this run. Model arguments select handles; they never replace source data or project scope. */
export function createScientificTools(input: {
  capabilities: RocCapabilityRegistry; projectId: string; signal: AbortSignal; assertActive?: () => void;
}, names: Names = scientificToolNames): StructuredToolInterface[] {
  const searchResult = defineToolResult(searchViewSchema, {
    discovery: {domain: 'evidence', taskTags: ['retrieval', 'scientific'], produces: ['scientific.searchId', 'scientific.candidateId']},
    handles: result => result.rounds.length ? ['scientific.searchId',
      ...(result.rounds.some(round => round.candidates.some(candidate => candidate.id.length > 0)) ? ['scientific.candidateId'] : [])] : []
  });
  const contextResult = defineToolResult(contextViewSchema, {
    discovery: {domain: 'evidence', taskTags: ['context', 'scientific'], prerequisites: [`research:${names.search}`],
      consumes: ['scientific.searchId', 'scientific.candidateId'], produces: ['scientific.contextId', 'scientific.sourceId']},
    handles: result => ['scientific.contextId', ...(result.evidence.some(evidence => evidence.passages.length ||
      evidence.hits.some(hit => hit.sources.length)) ? ['scientific.sourceId'] : [])]
  });
  const evidenceContextResult = defineToolResult(z.discriminatedUnion('view', [
    z.object({view: z.literal('text'), data: knowledgeContextResultSchema}).strict(),
    z.object({view: z.literal('scientific'), data: contextViewSchema}).strict()
  ]), {
    discovery: {domain: 'evidence', taskTags: ['context', 'scientific', 'text'],
      consumes: ['knowledge.chunkId', 'knowledge.indexedVersion', 'scientific.searchId', 'scientific.candidateId'],
      produces: ['scientific.contextId', 'scientific.sourceId']},
    handles: result => result.view === 'scientific' ? contextResult.contract.decodeHandles(JSON.stringify(result.data)) : []
  });
  const validationResult = defineToolResult(evidenceResultViewSchema, {
    discovery: {domain: 'evidence', taskTags: ['validation', 'scientific'], prerequisites: [`research:${names.context}`],
      aliases: ['核对表格', '验证引文', '核对公式', 'verify table cell', 'verify exact quote', 'verify equation'],
      consumes: ['scientific.searchId', 'scientific.contextId', 'scientific.sourceId']}
  });
  const searches = new Map<string, ScientificSearchResult>();
  const contexts = new Map<string, {searchId: string; context: ScientificContextResult; sources: Map<string, QuoteSource>}>();
  const {active, invoke} = createResearchCapabilityInvoker(input);
  const search = (searchId: string) => {
    const saved = searches.get(searchId);
    if (!saved) throw new ToolInputParsingException(`research_scientific_search_handle_missing: run ${names.search} again.`);
    return saved;
  };
  const readContext = async ({searchId, candidateIds, budget}: z.output<typeof scientificContextRequestSchema>) => {
    active();
    const result = scientificContextResultSchema.parse(await invoke('research.knowledge.scientificContext',
      {search: search(searchId), candidateIds, budget}));
    if (result.projectId !== input.projectId) throw new Error('research_scientific_tool_project_mismatch');
    const sources = new Map<string, QuoteSource>();
    const sourceId = (evidenceId: string, text: string, sourceLocator: ResearchSourceLocator) => {
      const id = `scientific-source:${researchContentHash(JSON.stringify([result.id, evidenceId, text, sourceLocator]))}`;
      sources.set(id, {evidenceId, text, sourceLocator});
      return id;
    };
    const evidence = result.evidence.map(e => ({...e,
      hits: e.hits.map(h => ({...h, sources: h.sources.map(s => ({...s,
        sourceId: sourceId(e.id, s.text, s.locator)}))})),
      passages: e.passages.map(p => ({...p, sourceId: sourceId(e.id, p.text, p.sourceLocator)}))}));
    contexts.set(result.id, {searchId, context: result, sources});
    return contextResult.parse({contextId: result.id, ...result, evidence,
      supportStatus: 'requires_validation', nextStep: names.validate});
  };
  return [
    searchResult.bind(tool(async request => {
      const result = scientificQueryResultSchema.parse(await invoke('research.knowledge.scientificQuery',
        {...request, projectId: input.projectId}));
      if (result.projectId !== input.projectId) throw new Error('research_scientific_tool_project_mismatch');
      const rounds = result.rounds.map(round => {
        if (round.plan.scope.projectId !== input.projectId) throw new Error('research_scientific_tool_project_mismatch');
        const searchId = `scientific-search:${researchContentHash(JSON.stringify(round))}`;
        searches.set(searchId, round);
        return {searchId, plan: round.plan, snapshotId: round.snapshot.id,
          generationCount: round.snapshot.generations.length, channels: round.channels,
          candidates: round.candidates.map(c => ({id: c.id, paperId: c.paperId, objectId: c.objectId,
            objectType: c.objectType, title: c.title})),
          hits: round.hits.map(c => ({id: c.id, paperId: c.paperId, objectId: c.objectId,
            objectType: c.objectType, title: c.title, preview: c.content.slice(0, 400), contentChars: c.content.length}))};
      });
      return searchResult.parse({...rounds[0], rounds, retrievalReceiptId: result.retrievalReceiptId,
        sourceRefs: result.sourceRefs, degradation: result.degradation, stopReason: result.stopReason,
        legacyHits: result.legacy?.hits.map(hit => ({chunkId: hit.chunkId, documentId: hit.documentId,
          title: hit.title, preview: hit.content.slice(0, 400)})) ?? [],
        supportStatus: 'requires_validation', nextStep: names.context});
    }, {name: names.search,
      description: '定位已索引论文的表格、公式、图、原句和实验条件。用同轮 searchId 及候选 ID 读取科学上下文；预览和 legacyHits 不是已验证证据。',
      schema: scientificSearchToolRequestSchema})),
    names.context === scientificToolNames.context ? evidenceContextResult.bind(tool(async request => {
      if (request.view === 'text') {
        const {view: _view, ...textFields} = request;
        return evidenceContextResult.parse({view: 'text', data: await invoke('research.knowledge.context', {...textFields, projectId: input.projectId})});
      }
      return evidenceContextResult.parse({view: 'scientific', data: await readContext(request)});
    }, {name: names.context,
      description: 'view=text 用 chunkId/expectedIndexedVersion 读父块及可选邻块，预算内原文不生成 evidenceId；scientific 用同轮 searchId/candidateIds/budget 读科学对象和原文，返回 contextId/sourceId/omissions。版本变化须重新检索；读取不等于核验。仅传对应分支字段。',
      schema: evidenceContextRequestSchema})) : contextResult.bind(tool(readContext, {name: names.context,
      description: '用同轮 searchId 读取预算内原文、科学对象与图片引用，省略 candidateIds 时读命中。返回 contextId、sourceId 和 omissions；依据变化须重新检索，读取不等于核验。',
      schema: scientificContextRequestSchema})),
    validationResult.bind(tool(async ({searchId, contextId, statements}) => {
      active();
      const saved = contexts.get(contextId);
      if (!saved || saved.searchId !== searchId) {
        throw new ToolInputParsingException(`research_scientific_context_handle_missing: run ${names.context} with this searchId.`);
      }
      const resolvedQuotes: Array<{statementId: string; sourceId: string} & QuoteSource & {start: number; end: number}> = [];
      const resolved: ScientificStatement[] = statements.map(statement => {
        if (!('sourceId' in statement)) return statement;
        const source = saved.sources.get(statement.sourceId);
        if (!source) throw new ToolInputParsingException(
          `research_scientific_quote_source_handle_missing: use a sourceId from this ${names.context} result.`);
        const text = 'selection' in statement ? source.text : statement.text;
        const start = source.text.indexOf(text);
        if (start < 0) throw new ToolInputParsingException(
          'research_scientific_quote_text_missing: copy exact source text, preserving newlines, punctuation and hyphenation.');
        if (source.text.indexOf(text, start + 1) >= 0) throw new ToolInputParsingException(
          'research_scientific_quote_text_ambiguous: copy a longer exact excerpt that occurs once in this source.');
        const end = start + text.length;
        resolvedQuotes.push({statementId: statement.id, sourceId: statement.sourceId,
          evidenceId: source.evidenceId, text, sourceLocator: source.sourceLocator, start, end});
        return {id: statement.id, kind: 'quote', evidenceId: source.evidenceId, text,
          sourceLocator: source.sourceLocator, start, end};
      });
      const result = scientificEvidenceResultSchema.parse(await invoke('research.knowledge.scientificEvidence',
        {search: search(searchId), context: saved.context, statements: resolved}));
      return validationResult.parse(resolvedQuotes.length ? {...result, resolvedQuotes} : result);
    }, {name: names.validate,
      description: '用同一检索的 searchId/contextId 核验引文、表格原始 Cell 值或完整 LaTeX。quote 可用 sourceId + selection:"source"，或提交唯一逐字 text；只引用已支持的原文。claim/comparison 不判断科学支持，inference 须标为推断。',
      schema: z.object({searchId: z.string().min(1), contextId: z.string().min(1),
        statements: z.array(z.union([sourceSelectionSchema, quoteSelectionSchema, scientificStatementSchema])).max(100)}).strict()}))
  ];
}
