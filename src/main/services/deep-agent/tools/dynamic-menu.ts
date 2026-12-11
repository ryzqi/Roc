import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { isContextContract } from '../context/context-contract';
import type { ToolCatalog } from './catalog';
import { createToolDiscovery, searchToolCards, type DenseEmbeddingAdapter } from './discovery';
import { mentionsExact, normalizeSearchText } from './discovery/text';
import { createTrustedRuntimeFacts, planDynamicTools, planToolDependencies, type ToolRuntimeObservation,
  type PlannedToolExposure, type DynamicToolPlan } from './planning';
import {observeToolResult as decodeToolResultHandles, type ToolResultContract} from './definitions/result-contract';
import {currentResearchToolName} from '../../../plugins/agent/research-tool-compatibility';

const searchSchema = z.object({
  query: z.string().trim().min(1).max(4096).describe('Exact tool name or a description of the task.'),
  domain: z.string().trim().min(1).optional().describe('Optional exact domain, for example literature, evidence, writing, wiki, stage, review or mcp.'),
  topK: z.number().int().min(1).max(32).default(5)
}).strict();
// File inspection stays reachable even when the task vocabulary has no retrieval match.
// Catalog candidates already intersect the frozen host and role authority.
const CORE_TOOLS = new Set(['tool_search', 'ask_user', 'write_todos', 'read_file', 'ls', 'glob', 'grep']);

// These large, mutating schemas need deliberate discovery. Semantic similarities
// such as “check writing” or quoted/negated tool names must not preload them.
const DEFERRED_TOOLS = new Set(['research_wiki_draft', 'research_propose_change']);
const AMBIENT_SCHEMA_BYTES = 32 * 1024;
const AMBIENT_TOOL_LIMIT = 16;

/** One runtime instance per agent policy. Discovery selects schemas; execution still uses the frozen manifest. */
export function createDynamicToolMenu(input: {
  scope: 'main' | 'subagent'; allowedTools: ReadonlySet<string>;
  dense?: DenseEmbeddingAdapter; signal?: AbortSignal;
}) {
  const discovery = createToolDiscovery({dense: input.dense});
  let catalog: ToolCatalog | undefined;
  let selected = new Set<string>();
  let schemaBytes = new Map<string, number>();
  let searchSelection: readonly string[] = [];
  const usedTools = new Set<string>();
  let exposures = new Map<string, PlannedToolExposure>();
  const observations = new Map<string, ToolRuntimeObservation>();
  let lastPlans: DynamicToolPlan[] = [];
  let omittedAmbientCount = 0;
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
    const exact = normalizeSearchText(request.query);
    const byId = new Map(current.descriptors.map(descriptor => [descriptor.id, descriptor]));
    const eligible = constraints(current);
    const exposureIds = eligible.allowedCanonicalIds.filter(id => {
      const descriptor = byId.get(id)!;
      return !DEFERRED_TOOLS.has(descriptor.name) || [id, descriptor.name].some(name => normalizeSearchText(name) === exact);
    });
    const plan = planToolDependencies(current, {...eligible, allowedCanonicalIds: exposureIds, facts: facts(current),
      selectedIds: result.matches.filter(({id}) => exposureIds.includes(id)).map(match => match.id)});
    searchSelection = [...new Set([...searchSelection, ...plan.selectedIds])];
    return {catalogVersion: current.catalogVersion, confidence: result.confidence, dense: result.dense,
      selectedIds: plan.selectedIds, unavailableDependencies: plan.unavailableDependencies,
      cards: result.cards.map(card => ({id: card.id, name: card.name, description: card.description,
        domain: card.domain, source: card.provenance, parameters: card.parameterSummary,
        ...(!plan.selectedIds.includes(card.id) && DEFERRED_TOOLS.has(card.name)
          ? {selection: `Search again with exactly "${card.name}" to load this schema, only if needed for the user's task.`} : {}),
        prerequisites: card.prerequisites, consumes: card.consumes, produces: card.produces})),
      instruction: 'These are discovery results, not execution results. Selected schemas are available on the next turn; approvals and scope still apply.'};
  }, {name: 'tool_search', schema: searchSchema,
    description: 'Find authorized tools by exact name or task. Returns cards with parameters and prerequisites; selected schemas appear on the next model call. Does not run tools or grant permissions.',
    metadata: {modelMetadataSource: 'roc', toolCatalog: {domain: 'navigation',
      aliases: ['查找工具', '发现能力', 'find tools'], taskTags: ['discovery']}}});

  return {
    searchTool,
    bind(current: ToolCatalog) {
      if (catalog === current) return;
      catalog = current;
      schemaBytes = new Map(current.descriptors.map(t => [t.id, Buffer.byteLength(JSON.stringify(t.inputSchema))]));
    },
    selected: () => selected,
    exposure: (name: string) => exposures.get(name),
    summary: () => lastPlans.length === 0 ? undefined : {
      catalogVersion: lastPlans[0].catalogVersion,
      clauses: lastPlans.map(plan => ({confidence: plan.confidence, dense: plan.retrieval.dense})),
      needsToolSearch: omittedAmbientCount > 0 || lastPlans.some(plan => plan.needsToolSearch),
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
        if (!task.contextual) { observations.clear(); usedTools.clear(); }
        activeTurn = task.key;
      }
      const query = task.query;
      const deferred = new Set(current.descriptors.filter(t => DEFERRED_TOOLS.has(t.name)).map(t => t.id));
      const normalized = normalizeSearchText(query);
      const explicit = current.descriptors.filter(t => !deferred.has(t.id) && [t.id, t.name, ...t.aliases]
        .some(name => mentionsExact(normalized, name))).map(t => t.id);
      // Replayed cards are visibility hints, never trusted facts; deferred writes do
      // not carry over from a prior user turn, even for contextual follow-ups.
      const replay = [...replayedSearchSelection(task.messages, current.catalogVersion).filter(id => !deferred.has(id)),
        ...replayedSearchSelection(task.currentTurn, current.catalogVersion, (id, query) => {
          const tool = current.descriptors.find(t => t.id === id);
          return deferred.has(id) && [id, tool!.name].some(name => normalizeSearchText(name) === query);
        })];
      const failed = latestFailedTool(messages);
      const repairedName = failed && currentResearchToolName(failed, new Set(current.descriptors.map(t => t.name)));
      const repaired = repairedName && current.descriptors.find(t => t.name === repairedName);
      const requested = [...new Set([...explicit, ...searchSelection, ...replay, ...[...usedTools].filter(id => !deferred.has(id)),
        ...(repaired && !deferred.has(repaired.id) ? [repaired.id] : [])])]
        .filter(id => current.descriptors.some(t => t.id === id));
      const clauses = query.split(/[\n;；。]|然后|并且|同时|\b(?:then|also|and)\b/iu).map(s => s.trim()).filter(Boolean).slice(0, 8);
      const planning = {...constraints(current), facts: facts(current)};
      const plans = [];
      for (const clause of clauses.length ? clauses : ['']) {
        plans.push(await planDynamicTools(current, discovery, {...planning, query: clause,
          topK: 5, signal, explicitTaskToolIds: requested, deferredToolIds: [...deferred]}));
      }
      signal?.throwIfAborted();
      lastPlans = plans;
      selected = new Set(current.descriptors.filter(t => CORE_TOOLS.has(t.name)).map(t => t.name));
      exposures = new Map([...selected].map(name => [name, {id: current.descriptors.find(t => t.name === name)!.id,
        exposureReason: 'core_navigation', scores: null, confidence: 'high' as const}]));
      const byId = new Map(current.descriptors.map(t => [t.id, t]));
      const accepted = new Set(current.descriptors.filter(t => selected.has(t.name)).map(t => t.id));
      const add = (exposure: PlannedToolExposure) => {
        const {name} = byId.get(exposure.id)!;
        accepted.add(exposure.id);
        selected.add(name);
        exposures.set(name, usedTools.has(exposure.id) && !explicit.includes(exposure.id)
          ? {...exposure, exposureReason: 'retained_task'} : exposure);
      };
      // Keep explicit selections, core navigation and their complete closures.
      // Preserve exact-match provenance rather than recording a synthetic retrieval score.
      const explicitExposures = new Map<string, PlannedToolExposure>();
      for (const exposure of plans.flatMap(plan => plan.exposures)) {
        if (exposure.exposureReason === 'exact_name' ||
            exposure.exposureReason === 'alias' && !explicitExposures.has(exposure.id)) {
          explicitExposures.set(exposure.id, exposure);
        }
      }
      const requestedIds = new Set(requested);
      for (const exposure of planToolDependencies(current, {...planning, selectedIds: requested}).exposures) {
        add(requestedIds.has(exposure.id) ? explicitExposures.get(exposure.id) ??
          {...exposure, exposureReason: 'explicit_task'} : exposure);
      }
      omittedAmbientCount = 0;
      let ambientCount = 0, ambientBytes = 0;
      const candidates = new Map<string, PlannedToolExposure>();
      // Round-robin the ranks so the first clause cannot consume the entire budget.
      const ranked = plans.map(plan => plan.exposures.filter(t => t.exposureReason !== 'prerequisite'));
      for (let rank = 0; rank < Math.max(...ranked.map(list => list.length)); rank++) {
        for (const list of ranked) {
          const match = list[rank];
          if (match && !candidates.has(match.id)) candidates.set(match.id, match);
        }
      }
      for (const candidate of candidates.values()) {
        if (accepted.has(candidate.id)) continue;
        const closure = planToolDependencies(current, {...planning, selectedIds: [candidate.id]});
        const additions = closure.exposures.filter(entry => !accepted.has(entry.id));
        const bytes = additions.reduce((total, entry) => total + schemaBytes.get(entry.id)!, 0);
        if (additions.some(entry => deferred.has(entry.id)) || ambientCount + additions.length > AMBIENT_TOOL_LIMIT ||
            ambientBytes + bytes > AMBIENT_SCHEMA_BYTES) {
          omittedAmbientCount++;
          continue;
        }
        ambientCount += additions.length;
        ambientBytes += bytes;
        for (const entry of additions) add(entry.id === candidate.id ? candidate : entry);
      }
      return selected;
    },
    observe(name: string, callId: string | undefined, result: unknown, contract?: ToolResultContract) {
      if (!catalog || !ToolMessage.isInstance(result) || result.status === 'error' ||
          !callId || result.tool_call_id !== callId || result.name !== name) {
        const descriptor = catalog?.descriptors.find(t => t.name === name);
        if (descriptor) observations.delete(descriptor.id);
        return;
      }
      const descriptor = catalog.descriptors.find(t => t.name === name);
      // Remote prose can never satisfy a dependency. Only exact local result fields are recognized.
      if (!descriptor || descriptor.provenance.kind !== 'builtin') return;
      usedTools.add(descriptor.id);
      const handles = decodeToolResultHandles(contract, result.content).filter(handle => descriptor.produces.includes(handle));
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
  if (!latest) return {key: '', query: '', contextual: false, messages: [], currentTurn: []};
  const contextual = /这些|上述|之前|刚才|它|这[个项份]|\b(this|that|these|those|previous|above)\b/iu.test(String(latest.content)) ||
    /^(roc-run-input|roc-correction):/u.test(latest.id ?? '');
  const relevant = contextual ? users.slice(-3) : [latest];
  return {key: latest.id ?? `${users.length}:${latest.content}`, contextual,
    query: relevant.map(message => message.content).join('\n').slice(-4096),
    messages: messages.slice(messages.indexOf(relevant[0])), currentTurn: messages.slice(messages.indexOf(latest))};
}

function replayedSearchSelection(messages: readonly BaseMessage[], version: string,
  accept: (id: string, exactQuery: string) => boolean = () => true): string[] {
  const calls = new Map<string, string>();
  const selected = new Set<string>();
  for (const message of messages) {
    if (AIMessage.isInstance(message)) {
      for (const call of message.tool_calls ?? []) {
        if (call.id && call.name === 'tool_search' && typeof call.args.query === 'string') {
          calls.set(call.id, normalizeSearchText(call.args.query));
        }
      }
    } else if (ToolMessage.isInstance(message) && message.name === 'tool_search' && message.status !== 'error') {
      const query = calls.get(message.tool_call_id);
      calls.delete(message.tool_call_id);
      if (query === undefined) continue;
      const data = parseContent(message.content);
      if (data?.catalogVersion !== version || !Array.isArray(data.selectedIds)) continue;
      for (const id of data.selectedIds) if (typeof id === 'string' && accept(id, query)) selected.add(id);
    }
  }
  return [...selected];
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
