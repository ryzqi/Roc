import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { isContextContract } from '../context/context-contract';
import type { ToolCatalog } from './catalog';
import { createToolDiscovery, searchToolCards, type DenseEmbeddingAdapter } from './discovery';
import { mentionsExact, normalizeSearchText } from './discovery/text';
import { createTrustedRuntimeFacts, planDynamicTools, planToolDependencies, type ToolRuntimeObservation,
  type PlannedToolExposure, type DynamicToolPlan, type ToolPlanningContext } from './planning';
import {observeToolResult as decodeToolResultHandles, type ToolResultContract} from './definitions/result-contract';
import {currentResearchToolName} from '../../../plugins/agent/research-tool-compatibility';

const MAX_SEARCH_CANDIDATES = 32;
const searchSchema = z.object({
  query: z.string().trim().min(1).max(4096).describe('Exact tool name or a description of the task.'),
  domain: z.string().trim().min(1).optional().describe('Optional exact domain, for example literature, evidence, writing, wiki, stage, review or mcp.'),
  topK: z.number().int().min(1).max(MAX_SEARCH_CANDIDATES).default(5)
}).strict();
// File inspection stays reachable even when the task vocabulary has no retrieval match.
// Catalog candidates already intersect the frozen host and role authority.
const CORE_TOOLS = new Set(['tool_search', 'ask_user', 'write_todos', 'read_file', 'ls', 'glob', 'grep']);
const coreToolRanks = new Map([...CORE_TOOLS].map((name, rank) => [name, rank]));

/** Keep a byte-stable navigation prefix when optional schemas arrive or leave. */
export function orderModelToolList<T extends {name: string}>(tools: readonly T[]): T[] {
  return [...tools].sort((a, b) =>
    (coreToolRanks.get(a.name) ?? CORE_TOOLS.size) - (coreToolRanks.get(b.name) ?? CORE_TOOLS.size) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// These large, mutating schemas need deliberate discovery. Semantic similarities
// such as “check writing” or quoted/negated tool names must not preload them.
const DEFERRED_TOOLS = new Set(['research_wiki_draft', 'research_propose_change']);
const AMBIENT_SCHEMA_BYTES = 32 * 1024;
const AMBIENT_TOOL_LIMIT = 16;
// Searching is a working set, not a way to accumulate the entire catalog.
const SEARCH_SCHEMA_BYTES = 48 * 1024;
const SEARCH_TOOL_LIMIT = 10;
const SEARCH_RESULT_BYTES = 8 * 1024;

/** One runtime instance per agent policy. Discovery selects schemas; execution still uses the frozen manifest. */
export function createDynamicToolMenu(input: {
  scope: 'main' | 'subagent'; allowedTools: ReadonlySet<string>;
  dense?: DenseEmbeddingAdapter; signal?: AbortSignal;
}) {
  const discovery = createToolDiscovery({dense: input.dense});
  let catalog: ToolCatalog | undefined;
  let selected = new Set<string>();
  let schemaBytes = new Map<string, number>();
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
    const byId = new Map(current.descriptors.map(descriptor => [descriptor.id, descriptor]));
    const exact = normalizeSearchText(request.query);
    const eligible = {...constraints(current), facts: facts(current)};
    const allowed = {...eligible, allowedCanonicalIds: eligible.allowedCanonicalIds.filter(id =>
      admitsSearch(byId.get(id), exact, true))};
    const loadout = chooseSearchLoadout(current, allowed,
      result.matches.filter(({id}) => allowed.allowedCanonicalIds.includes(id)).map(match => match.id), schemaBytes);
    signal?.throwIfAborted();
    const response = {
      catalogVersion: current.catalogVersion, confidence: result.confidence, dense: result.dense,
      selectedIds: loadout.ids, selectedRootIds: loadout.roots, selectionLimited: loadout.budgetRejected.size > 0,
      unavailableDependencies: loadout.unavailable.slice(0, 8),
      omittedDependencies: Math.max(0, loadout.unavailable.length - 8),
      cards: [] as object[], omittedCards: result.cards.length,
      instruction: 'These are discovery results, not execution results or permissions. The latest nonempty selection replaces prior search choices; for parallel searches, the last successful selection in call order wins.'
    };
    for (const card of result.cards) {
      const loaded = loadout.ids.includes(card.id);
      const rejected = loadout.budgetRejected.get(card.id);
      const missing = loadout.dependencyBlocked.has(card.id);
      const selection = loaded ? undefined : rejected === 'closure_too_large'
        ? 'This tool and its required dependencies exceed the schema budget even alone. Use a narrower authorized tool.'
        : rejected === 'working_set_full' || DEFERRED_TOOLS.has(card.name) && !missing
          ? `Search again with exactly "${card.name}" to load this schema, only if needed for the user's task.`
          : undefined;
      const minimal = {id: card.id, name: card.name, domain: card.domain, loaded,
        ...(selection === undefined ? {} : {selection})};
      const details = {...minimal, description: card.description, source: card.provenance, parameters: card.parameterSummary,
        prerequisites: card.prerequisites, consumes: card.consumes, produces: card.produces};
      response.cards.push(details);
      response.omittedCards--;
      if (jsonBytes(response) <= SEARCH_RESULT_BYTES) continue;
      // Preserve the exact identifier even when a long description or enum does not fit.
      response.cards[response.cards.length - 1] = {...minimal, detailsOmitted: true};
      if (jsonBytes(response) > SEARCH_RESULT_BYTES) {
        response.cards.pop();
        response.omittedCards++;
      }
    }
    // Path diagnostics are optional; graph paths can contain many exact tool IDs.
    while (jsonBytes(response) > SEARCH_RESULT_BYTES && response.unavailableDependencies.length > 0) {
      response.unavailableDependencies.pop();
      response.omittedDependencies++;
    }
    if (jsonBytes(response) > SEARCH_RESULT_BYTES) throw new Error('tool_search_result_budget_exceeded');
    return response;
  }, {name: 'tool_search', schema: searchSchema,
    description: 'Find authorized tools by name or task. Returns bounded cards and loads a limited working set on the next model call; search by exact name if a card is not loaded. Does not run tools or grant permissions.',
    metadata: {modelMetadataSource: 'roc', toolCatalog: {domain: 'navigation',
      aliases: ['查找工具', '发现能力', 'find tools'], taskTags: ['discovery']}}});

  return {
    searchTool,
    bind(current: ToolCatalog) {
      if (catalog === current) return;
      catalog = current;
      schemaBytes = new Map(current.descriptors.map(t => [t.id, jsonBytes(t.inputSchema)]));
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
        if (!task.contextual) { observations.clear(); usedTools.clear(); }
        activeTurn = task.key;
      }
      const query = task.query;
      const deferred = new Set(current.descriptors.filter(t => DEFERRED_TOOLS.has(t.name)).map(t => t.id));
      const normalized = normalizeSearchText(query);
      const explicit = current.descriptors.filter(t => !deferred.has(t.id) && [t.id, t.name, ...t.aliases]
        .some(name => mentionsExact(normalized, name))).map(t => t.id);
      // The visible working set comes from paired conversation receipts, not mutable state
      // in the handler; cancellation and parallel completion order cannot leak a selection.
      const byId = new Map(current.descriptors.map(t => [t.id, t]));
      const planning = {...constraints(current), facts: facts(current)};
      const receipt = latestSearchReceipt(task.messages, current.catalogVersion, task.latest);
      const replay = receipt === undefined ? [] : chooseSearchLoadout(current, {
        ...planning, allowedCanonicalIds: planning.allowedCanonicalIds.filter(id =>
          admitsSearch(byId.get(id), receipt.query, receipt.currentTurn))
      }, receipt.roots, schemaBytes).roots;
      const failed = latestFailedTool(messages);
      const repairedName = failed && currentResearchToolName(failed, new Set(current.descriptors.map(t => t.name)));
      const repaired = repairedName && current.descriptors.find(t => t.name === repairedName);
      const requested = [...new Set([...explicit, ...replay, ...[...usedTools].filter(id => !deferred.has(id)),
        ...(repaired && !deferred.has(repaired.id) ? [repaired.id] : [])])]
        .filter(id => current.descriptors.some(t => t.id === id));
      const clauses = query.split(/[\n;；。]|然后|并且|同时|\b(?:then|also|and)\b/iu).map(s => s.trim()).filter(Boolean).slice(0, 8);
      const plans = [];
      for (const clause of clauses.length ? clauses : ['']) {
        plans.push(await planDynamicTools(current, discovery, {...planning, query: clause,
          topK: 5, signal, lexicalOnly: true, explicitTaskToolIds: requested, deferredToolIds: [...deferred]}));
      }
      signal?.throwIfAborted();
      lastPlans = plans;
      selected = new Set(current.descriptors.filter(t => CORE_TOOLS.has(t.name)).map(t => t.name));
      exposures = new Map([...selected].map(name => [name, {id: current.descriptors.find(t => t.name === name)!.id,
        exposureReason: 'core_navigation', scores: null, confidence: 'high' as const}]));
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
  if (!latest) return {key: '', query: '', contextual: false, messages: [], latest: undefined};
  const contextual = /这些|上述|之前|刚才|它|这[个项份]|\b(this|that|these|those|previous|above)\b/iu.test(String(latest.content)) ||
    /^(roc-run-input|roc-correction):/u.test(latest.id ?? '');
  const relevant = contextual ? users.slice(-3) : [latest];
  return {key: latest.id ?? `${users.length}:${latest.content}`, contextual,
    query: relevant.map(message => message.content).join('\n').slice(-4096),
    messages: messages.slice(messages.indexOf(relevant[0])), latest};
}

function admitsSearch(descriptor: ToolCatalog['descriptors'][number] | undefined, exact: string, currentTurn: boolean): boolean {
  return descriptor !== undefined && (!DEFERRED_TOOLS.has(descriptor.name) ||
    currentTurn && [descriptor.id, descriptor.name].some(name => normalizeSearchText(name) === exact));
}

function chooseSearchLoadout(catalog: ToolCatalog, planning: ToolPlanningContext,
  candidates: readonly string[], schemaBytes: ReadonlyMap<string, number>) {
  const allowed = new Set(planning.allowedCanonicalIds);
  const selected = new Set<string>();
  const roots: string[] = [];
  const unavailable = [];
  const dependencyBlocked = new Set<string>();
  const budgetRejected = new Map<string, 'closure_too_large' | 'working_set_full'>();
  let bytes = 0;
  for (const id of new Set(candidates.slice(0, MAX_SEARCH_CANDIDATES))) {
    if (!allowed.has(id)) continue;
    const plan = planToolDependencies(catalog, {...planning, selectedIds: [id]});
    unavailable.push(...plan.unavailableDependencies);
    if (!plan.selectedIds.includes(id)) { dependencyBlocked.add(id); continue; }
    const extra = plan.selectedIds.filter(name => !selected.has(name));
    const cost = extra.reduce((total, name) => total + schemaBytes.get(name)!, 0);
    // The closure is admitted in full or not at all.
    if (selected.size + extra.length > SEARCH_TOOL_LIMIT || bytes + cost > SEARCH_SCHEMA_BYTES) {
      const closureBytes = plan.selectedIds.reduce((total, name) => total + schemaBytes.get(name)!, 0);
      budgetRejected.set(id, plan.selectedIds.length > SEARCH_TOOL_LIMIT || closureBytes > SEARCH_SCHEMA_BYTES
        ? 'closure_too_large' : 'working_set_full');
      continue;
    }
    roots.push(id);
    bytes += cost;
    for (const name of extra) selected.add(name);
  }
  return {roots, ids: [...selected], budgetRejected, dependencyBlocked, unavailable: unique(unavailable)};
}

function latestSearchReceipt(messages: readonly BaseMessage[], version: string, latest: BaseMessage | undefined) {
  type Call = {query: string; order: number; currentTurn: boolean};
  const calls = new Map<string, Call>();
  let currentTurn = false;
  let order = 0;
  let receipt: (Call & {roots: string[]}) | undefined;
  for (const message of messages) {
    if (message === latest) currentTurn = true;
    if (AIMessage.isInstance(message)) {
      for (const call of message.tool_calls ?? []) {
        if (call.id && call.name === 'tool_search' && typeof call.args.query === 'string') {
          calls.set(call.id, {query: normalizeSearchText(call.args.query), order: order++, currentTurn});
        }
      }
    } else if (ToolMessage.isInstance(message) && message.name === 'tool_search') {
      const call = calls.get(message.tool_call_id);
      calls.delete(message.tool_call_id);
      if (!call || message.status === 'error' || receipt && call.order < receipt.order) continue;
      const data = parseContent(message.content);
      if (data?.catalogVersion !== version || !Array.isArray(data.selectedIds) || !Array.isArray(data.selectedRootIds)) continue;
      const roots = data.selectedRootIds;
      const selected = new Set(data.selectedIds.slice(0, SEARCH_TOOL_LIMIT));
      const validRoots = roots.slice(0, SEARCH_TOOL_LIMIT).filter((id): id is string => typeof id === 'string' && selected.has(id));
      if (validRoots.length > 0) receipt = {...call, roots: validRoots};
    }
  }
  return receipt;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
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
