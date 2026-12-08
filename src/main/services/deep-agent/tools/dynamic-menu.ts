import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { isContextContract } from '../context/context-contract';
import type { ToolCatalog } from './catalog';
import { createToolDiscovery, searchToolCards, type DenseEmbeddingAdapter } from './discovery';
import { mentionsExact } from './discovery/text';
import { createTrustedRuntimeFacts, planDynamicTools, planToolDependencies, type ToolRuntimeObservation,
  type PlannedToolExposure, type DynamicToolPlan } from './planning';

const searchSchema = z.object({
  query: z.string().trim().min(1).max(4096).describe('Exact tool name or a description of the task.'),
  domain: z.string().trim().min(1).optional().describe('Optional exact domain, for example literature, evidence, writing, wiki, stage, review or mcp.'),
  topK: z.number().int().min(1).max(32).default(5)
}).strict();
const CORE_TOOLS = new Set(['tool_search', 'ask_user', 'write_todos']);

/** One runtime instance per agent policy. Discovery selects schemas; execution still uses the frozen manifest. */
export function createDynamicToolMenu(input: {
  scope: 'main' | 'subagent'; allowedTools: ReadonlySet<string>;
  dense?: DenseEmbeddingAdapter; signal?: AbortSignal;
}) {
  const discovery = createToolDiscovery({dense: input.dense});
  let catalog: ToolCatalog | undefined;
  let selected = new Set<string>();
  let searchSelection: readonly string[] = [];
  let exposures = new Map<string, PlannedToolExposure>();
  const observations = new Map<string, ToolRuntimeObservation>();
  let lastPlans: DynamicToolPlan[] = [];
  let activeTurn: string | undefined;
  const requireCatalog = () => {
    if (!catalog) throw new Error('tool_search_catalog_not_bound');
    return catalog;
  };
  const constraints = (current: ToolCatalog) => ({executionScope: input.scope,
    allowedCanonicalIds: current.descriptors.filter(t => input.allowedTools.has(t.name)).map(t => t.id)});
  const facts = (current: ToolCatalog) => createTrustedRuntimeFacts(current,
    [...observations.values()].filter(o => current.descriptors.some(t => t.id === o.toolId)));
  const searchTool = tool(async (request, config) => {
    const current = requireCatalog();
    const signal = combinedSignal(input.signal, config?.signal);
    const result = await searchToolCards(current, discovery, constraints(current), request, signal);
    const plan = planToolDependencies(current, {...constraints(current), facts: facts(current),
      selectedIds: result.matches.map(match => match.id)});
    searchSelection = [...new Set([...searchSelection, ...plan.selectedIds])];
    return {catalogVersion: current.catalogVersion, confidence: result.confidence, dense: result.dense,
      selectedIds: plan.selectedIds, unavailableDependencies: plan.unavailableDependencies,
      cards: result.cards.map(card => ({id: card.id, name: card.name, description: card.description,
        domain: card.domain, source: card.provenance, parameters: card.parameterSummary,
        prerequisites: card.prerequisites, consumes: card.consumes, produces: card.produces})),
      instruction: 'These are discovery results, not execution results. Selected schemas are available on the next turn; approvals and scope still apply.'};
  }, {name: 'tool_search', schema: searchSchema,
    description: 'Discover currently authorized tools by exact name or task description. Returns purpose, parameter summaries and prerequisites; selected full schemas appear next turn. Does not execute tools or grant permissions.',
    metadata: {modelMetadataSource: 'roc', toolCatalog: {domain: 'navigation',
      aliases: ['查找工具', '发现能力', 'find tools'], taskTags: ['discovery']}}});

  return {
    searchTool,
    bind(current: ToolCatalog) { catalog = current; },
    selected: () => selected,
    exposure: (name: string) => exposures.get(name),
    summary: () => lastPlans.length === 0 ? undefined : {
      catalogVersion: lastPlans[0].catalogVersion,
      clauses: lastPlans.map(plan => ({confidence: plan.confidence, dense: plan.retrieval.dense})),
      needsToolSearch: lastPlans.some(plan => plan.needsToolSearch),
      unavailableDependencies: unique(lastPlans.flatMap(plan => plan.unavailableDependencies)),
      satisfiedDependencies: unique(lastPlans.flatMap(plan => plan.satisfiedDependencies))
    },
    async select(messages: readonly BaseMessage[], suppliedSignal?: AbortSignal): Promise<ReadonlySet<string>> {
      const current = requireCatalog();
      const signal = combinedSignal(input.signal, suppliedSignal);
      signal?.throwIfAborted();
      const task = taskContext(messages);
      if (task.key !== activeTurn) {
        searchSelection = [];
        if (!task.contextual) observations.clear();
        activeTurn = task.key;
      }
      const query = task.query;
      const explicit = current.descriptors.filter(t => [t.id, t.name, ...t.aliases]
        .some(name => mentionsExact(query.toLowerCase(), name.toLowerCase()))).map(t => t.id);
      // A replayed search card is only a visibility hint. It cannot create trusted runtime facts.
      const replay = replayedSearchSelection(task.messages, current.catalogVersion);
      const failed = latestFailedTool(messages);
      const repaired = failed && current.descriptors.find(t => t.name === failed);
      const requested = [...new Set([...explicit, ...searchSelection, ...replay, ...(repaired ? [repaired.id] : [])])]
        .filter(id => current.descriptors.some(t => t.id === id));
      const clauses = query.split(/[\n;；。]|然后|并且|同时|\b(?:then|also|and)\b/iu).map(s => s.trim()).filter(Boolean).slice(0, 8);
      const plans = [];
      for (const clause of clauses.length ? clauses : ['']) {
        plans.push(await planDynamicTools(current, discovery, {...constraints(current), query: clause,
          topK: 5, signal, facts: facts(current), explicitTaskToolIds: requested}));
      }
      signal?.throwIfAborted();
      lastPlans = plans;
      selected = new Set(current.descriptors.filter(t => CORE_TOOLS.has(t.name)).map(t => t.name));
      exposures = new Map([...selected].map(name => [name, {id: current.descriptors.find(t => t.name === name)!.id,
        exposureReason: 'core_navigation', scores: null, confidence: 'high' as const}]));
      for (const plan of plans) for (const exposure of plan.exposures) {
        const descriptor = current.descriptors.find(t => t.id === exposure.id)!;
        selected.add(descriptor.name); exposures.set(descriptor.name, exposure);
      }
      return selected;
    },
    observe(name: string, result: unknown) {
      if (!catalog || !ToolMessage.isInstance(result) || result.status === 'error') {
        const descriptor = catalog?.descriptors.find(t => t.name === name);
        if (descriptor) observations.delete(descriptor.id);
        return;
      }
      const descriptor = catalog.descriptors.find(t => t.name === name);
      // Remote prose can never satisfy a dependency. Only exact local result fields are recognized.
      if (!descriptor || descriptor.provenance.kind !== 'builtin') return;
      if (!result.tool_call_id) { observations.delete(descriptor.id); return; }
      const handles = observedHandles(name, result.content).filter(handle => descriptor.produces.includes(handle));
      if (!handles.length) { observations.delete(descriptor.id); return; }
      observations.set(descriptor.id, {source: 'runtime', toolId: descriptor.id, outcome: 'success',
        resultId: result.tool_call_id, producedHandles: handles});
    }
  };
}

function combinedSignal(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  return a && b ? AbortSignal.any([a, b]) : a ?? b;
}

function taskContext(messages: readonly BaseMessage[]) {
  // Pinned contracts preserve runtime context; they are not new user turns or discovery queries.
  const users = messages.filter(message => HumanMessage.isInstance(message) &&
    !isContextContract(message) &&
    message.additional_kwargs.rocResearchTaskData !== true && typeof message.content === 'string');
  const latest = users.at(-1);
  if (!latest) return {key: '', query: '', contextual: false, messages: []};
  const contextual = /这些|上述|之前|刚才|它|这[个项份]|\b(this|that|these|those|previous|above)\b/iu.test(String(latest.content)) ||
    /^(roc-run-input|roc-correction):/u.test(latest.id ?? '');
  const relevant = contextual ? users.slice(-3) : [latest];
  return {key: latest.id ?? `${users.length}:${latest.content}`, contextual,
    query: relevant.map(message => message.content).join('\n').slice(-4096),
    messages: messages.slice(messages.indexOf(relevant[0]))};
}

function replayedSearchSelection(messages: readonly BaseMessage[], version: string): string[] {
  const calls = new Set(messages.flatMap(m => AIMessage.isInstance(m) ? (m.tool_calls ?? [])
    .filter(c => c.name === 'tool_search').map(c => c.id) : []));
  const result = messages.findLast(m => ToolMessage.isInstance(m) && m.name === 'tool_search' && m.status !== 'error' && calls.has(m.tool_call_id));
  const data = parseContent(result?.content);
  return data?.catalogVersion === version && Array.isArray(data.selectedIds)
    ? data.selectedIds.filter((id): id is string => typeof id === 'string') : [];
}

function latestFailedTool(messages: readonly BaseMessage[]): string | undefined {
  const latest = messages.at(-1);
  return latest && ToolMessage.isInstance(latest) && latest.status === 'error' ? latest.name : undefined;
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
}

function parseContent(content: unknown): Record<string, unknown> | undefined {
  if (typeof content !== 'string') return undefined;
  try { const value: unknown = JSON.parse(content); return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined; } catch { return undefined; }
}

function observedHandles(name: string, content: unknown): string[] {
  const result = parseContent(content);
  if (!result || result.error !== undefined) return [];
  const has = (key: string) => typeof result[key] === 'string' && String(result[key]).length > 0;
  if (name === 'research_search_scientific_knowledge' && has('searchId') && Array.isArray(result.candidates)) {
    return ['scientific.searchId', ...(result.candidates.some(c => isRecord(c) && typeof c.id === 'string' && c.id.length > 0)
      ? ['scientific.candidateId'] : [])];
  }
  if (name === 'research_read_scientific_context' && has('contextId') && Array.isArray(result.evidence)) {
    const sources = result.evidence.flatMap(item => isRecord(item) ? [
      ...(Array.isArray(item.passages) ? item.passages : []),
      ...(Array.isArray(item.hits) ? item.hits.flatMap(hit => isRecord(hit) && Array.isArray(hit.sources) ? hit.sources : []) : [])
    ] : []);
    return ['scientific.contextId', ...(sources.some(source => isRecord(source) &&
      typeof source.sourceId === 'string' && source.sourceId.length > 0) ? ['scientific.sourceId'] : [])];
  }
  if (name === 'research_search_literature' && has('searchId') && Array.isArray(result.candidates)) {
    return ['literature.searchId', ...(result.candidates.some(c => isRecord(c) && typeof c.candidateId === 'string' && c.candidateId.length > 0)
      ? ['literature.candidateId'] : [])];
  }
  if (name === 'research_list_artifacts' && Array.isArray(result.artifacts) && result.artifacts.some(a => isRecord(a) && typeof a.id === 'string' && a.id.length > 0)) {
    return ['artifact.artifactId'];
  }
  return [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
