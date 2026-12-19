import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {researchKnowledgeSearchRequestSchema} from '../../src/shared/schemas/research';
import {knowledgeContextRequestSchema} from '../../src/shared/schemas/research-knowledge-context';
import {scientificSearchToolRequestSchema,
  type ScientificSearchResult} from '../../src/shared/schemas/research-scientific-search';
import {scientificQueryRequestSchema, scientificQueryResultSchema} from '../../src/shared/schemas/research-scientific-query';
import {scientificContextBudgetSchema, scientificContextRequestSchema, scientificContextResultSchema,
  type ScientificContextResult} from '../../src/shared/schemas/research-scientific-context';
import {scientificEvidenceRequestSchema, scientificStatementSchema} from '../../src/shared/schemas/research-scientific-evidence';
import type {ResearchSourceLocator} from '../../src/shared/schemas/research-source-locator';

export type ProposedResearchTool = {id: string; function: {name: string; arguments: string}};
export type ResearchCapabilityName = 'research.knowledge.search' | 'research.knowledge.context'
  | 'research.knowledge.scientificQuery' | 'research.knowledge.scientificContext' | 'research.knowledge.scientificEvidence';
type ResearchCall = {name: ResearchCapabilityName; request: unknown; projectId: string; toolCallId?: string};
type QuoteSource = {evidenceId: string; text: string; sourceLocator: ResearchSourceLocator};
export type ScientificToolBindings = {
  searches: Map<string, ScientificSearchResult>;
  contexts: Map<string, {searchId: string; context: ScientificContextResult; sources: Map<string, QuoteSource>}>;
};
const names: Record<ResearchCapabilityName, string> = {
  'research.knowledge.search': 'research_search_knowledge',
  'research.knowledge.context': 'read_evidence_context',
  'research.knowledge.scientificQuery': 'research_search_scientific_knowledge',
  'research.knowledge.scientificContext': 'read_evidence_context',
  'research.knowledge.scientificEvidence': 'research_validate_scientific_evidence'
};
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const textContextArgsSchema = knowledgeContextRequestSchema.omit({projectId: true}).extend({view: z.literal('text')});
const contextArgsSchema = z.object({view: z.literal('scientific'), searchId: z.string().min(1),
  candidateIds: z.array(z.string().min(1)).max(100).default([]),
  budget: scientificContextBudgetSchema.default(scientificContextBudgetSchema.parse({}))}).strict();
const quoteSourceArgs = z.object({id: z.string().min(1).max(2048), kind: z.literal('quote'),
  sourceId: z.string().min(1).max(2048), selection: z.literal('source')}).strict();
const quoteTextArgs = quoteSourceArgs.omit({selection: true}).extend({text: z.string().min(1).max(32_000)});
const evidenceArgsSchema = z.object({searchId: z.string().min(1), contextId: z.string().min(1),
  statements: z.array(z.union([quoteSourceArgs, quoteTextArgs, scientificStatementSchema])).max(100)}).strict();

export function createScientificToolBindings(): ScientificToolBindings {
  return {searches: new Map(), contexts: new Map()};
}
export function clearScientificToolBindings(state: ScientificToolBindings): void {
  state.searches.clear(); state.contexts.clear();
}
function remember<T>(values: Map<string, T>, id: string, value: T, limit: number): void {
  values.delete(id); values.set(id, value);
  while (values.size > limit) values.delete(values.keys().next().value!);
}

// Retain the raw native result before the production tool projects it for the
// model. Limits and handles mirror that run's production closure.
export function retainScientificToolResult(state: ScientificToolBindings, call: ResearchCall, result: unknown): void {
  if (call.name === 'research.knowledge.scientificQuery') {
    const query = scientificQueryResultSchema.parse(result);
    if (query.projectId !== call.projectId || query.rounds.some(round => round.plan.scope.projectId !== call.projectId)) {
      throw new Error('benchmark_scientific_project_mismatch');
    }
    for (const round of query.rounds) {
      remember(state.searches, `scientific-search:${digest(round)}`, round, 8);
    }
  } else if (call.name === 'research.knowledge.scientificContext') {
    const request = scientificContextRequestSchema.parse(call.request);
    const context = scientificContextResultSchema.parse(result), searchId = `scientific-search:${digest(request.search)}`;
    if (context.projectId !== call.projectId || !state.searches.has(searchId)) {
      throw new Error('benchmark_scientific_context_binding_missing');
    }
    const sources = new Map<string, QuoteSource>();
    for (const evidence of context.evidence) {
      for (const source of [...evidence.hits.flatMap(hit => hit.sources),
        ...evidence.passages.map(passage => ({text: passage.text, locator: passage.sourceLocator}))]) {
        sources.set(`scientific-source:${digest([context.id, evidence.id, source.text, source.locator])}`,
          {evidenceId: evidence.id, text: source.text, sourceLocator: source.locator});
      }
    }
    remember(state.contexts, context.id, {searchId, context, sources}, 16);
  }
}

export function takeProposedResearchTool(pending: ProposedResearchTool[], call: ResearchCall,
  scientific: ScientificToolBindings = createScientificToolBindings()): ProposedResearchTool {
  const matches = pending.map((tool, index) => ({tool, index})).filter(({tool}) =>
    tool.function.name === names[call.name]
    && (call.toolCallId === undefined || call.toolCallId === tool.id)
    && matchesRequest(tool, call, scientific));
  if (!matches.length) throw new Error('benchmark_research_tool_binding_missing');
  // Identical read-only requests without a native operation ID cannot prove
  // which asynchronous execution was observed. Scientific receipts fail closed.
  if (call.name.startsWith('research.knowledge.scientific') && matches.length !== 1) {
    throw new Error('benchmark_research_tool_binding_ambiguous');
  }
  return pending.splice(matches[0]!.index, 1)[0]!;
}

function matchesRequest(tool: ProposedResearchTool, call: ResearchCall, state: ScientificToolBindings): boolean {
  try {
    const args = z.record(z.string(), z.unknown()).parse(JSON.parse(tool.function.arguments));
    if (call.name === 'research.knowledge.search') {
      return isDeepStrictEqual(researchKnowledgeSearchRequestSchema.parse({
        query: args.query, projectId: call.projectId, limit: args.limit ?? 6,
        ...(args.documentId ? {documentId: args.documentId} : {}), embeddingConfigId: null
      }), researchKnowledgeSearchRequestSchema.parse(call.request));
    }
    if (call.name === 'research.knowledge.context') {
      const {view: _view, ...fields} = textContextArgsSchema.parse(args);
      return isDeepStrictEqual(knowledgeContextRequestSchema.parse({...fields, projectId: call.projectId}),
        knowledgeContextRequestSchema.parse(call.request));
    }
    if (call.name === 'research.knowledge.scientificQuery') {
      return isDeepStrictEqual({...scientificSearchToolRequestSchema.parse(args), projectId: call.projectId},
        scientificQueryRequestSchema.parse(call.request));
    }
    if (call.name === 'research.knowledge.scientificContext') {
      const selection = contextArgsSchema.parse(args), search = state.searches.get(selection.searchId);
      if (!search || search.plan.scope.projectId !== call.projectId) return false;
      return isDeepStrictEqual(scientificContextRequestSchema.parse({search,
        candidateIds: selection.candidateIds, budget: selection.budget}), scientificContextRequestSchema.parse(call.request));
    }
    const selection = evidenceArgsSchema.parse(args), saved = state.contexts.get(selection.contextId);
    const search = state.searches.get(selection.searchId);
    if (!saved || !search || saved.searchId !== selection.searchId || search.plan.scope.projectId !== call.projectId
      || saved.context.projectId !== call.projectId) return false;
    const statements = selection.statements.map(statement => {
      if (!('sourceId' in statement)) return statement;
      const source = saved.sources.get(statement.sourceId);
      if (!source) throw new Error('benchmark_scientific_quote_source_missing');
      const text = 'selection' in statement ? source.text : statement.text, start = source.text.indexOf(text);
      if (start < 0 || source.text.indexOf(text, start + 1) >= 0) throw new Error('benchmark_scientific_quote_invalid');
      return {id: statement.id, kind: 'quote' as const, evidenceId: source.evidenceId, text,
        sourceLocator: source.sourceLocator, start, end: start + text.length};
    });
    return isDeepStrictEqual(scientificEvidenceRequestSchema.parse({search, context: saved.context, statements}),
      scientificEvidenceRequestSchema.parse(call.request));
  } catch {
    return false;
  }
}
