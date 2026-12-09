import type { CatalogJson, CatalogSchema, ToolCard, ToolCatalog, ToolDescriptor } from '../catalog';
import { copyCatalogJson, freezeCatalogValue } from '../catalog/schema';
import { filteredTools, MAX_TOOL_SEARCH_TOP_K } from './text';
import type { ToolDiscovery, ToolDiscoveryConstraints, ToolDiscoveryResult } from './types';

export type ToolParameterSummary = {
  readonly name: string;
  readonly required: boolean;
  readonly type: string;
  readonly description: string | null;
  readonly enumValues?: readonly CatalogJson[];
};
export type ToolParameters = {
  /** False when property names/types or conditional requirements cannot be resolved locally. */
  readonly complete: boolean;
  readonly parameters: readonly ToolParameterSummary[];
};
export type ToolSearchDefinition = { readonly name: 'tool_search'; readonly description: string; readonly schema: CatalogSchema };
export type ToolSearchInput = { readonly query: string; readonly domain?: string; readonly topK?: number };
export type ToolSearchResult = ToolDiscoveryResult & {
  readonly cards: readonly (ToolCard & { readonly parameterSummary: ToolParameters })[];
};

/** A definition only. The host owns runtime binding and permission checks. Domain names are exact. */
export function createToolSearchDefinition(catalog: ToolCatalog, constraints: ToolDiscoveryConstraints): ToolSearchDefinition {
  const domains = [...new Set(filteredTools(catalog, constraints).map(tool => tool.domain))].sort();
  return freezeCatalogValue({ name: 'tool_search',
    description: 'Search currently allowed tool names, purposes, parameters and prerequisites. Use exact tool names or a task description.',
    schema: { type: 'object', additionalProperties: false, required: ['query'], properties: {
      query: { type: 'string', minLength: 1, maxLength: 4096, description: 'Exact tool name or task description.' },
      domain: { type: 'string', enum: domains, description: 'Optional exact catalog domain name.' },
      topK: { type: 'integer', minimum: 1, maximum: MAX_TOOL_SEARCH_TOP_K, description: 'Maximum number of returned cards.' }
    } } });
}

export async function searchToolCards(catalog: ToolCatalog, discovery: ToolDiscovery, constraints: ToolDiscoveryConstraints,
  input: ToolSearchInput, signal?: AbortSignal): Promise<ToolSearchResult> {
  const allowed = filteredTools(catalog, constraints);
  if (typeof input.query !== 'string' || input.query.trim().length === 0 ||
    Object.keys(input).some(key => !['query', 'domain', 'topK'].includes(key))) throw new Error('tool_search_input_invalid');
  if (input.domain !== undefined && !allowed.some(tool => tool.domain === input.domain)) throw new Error('tool_search_domain_unknown');
  const result = await discovery.search(catalog, { ...constraints, query: input.query, topK: input.topK, signal, preferExact: true,
    domains: input.domain === undefined ? constraints.domains : [input.domain] });
  if (result.catalogVersion !== catalog.catalogVersion) throw new Error('tool_discovery_catalog_version_mismatch');
  const selected = new Set(allowed.filter(tool => input.domain === undefined || tool.domain === input.domain).map(tool => tool.id));
  const cards = result.matches.map(match => {
    if (!selected.has(match.id)) throw new Error('tool_discovery_result_not_allowed');
    const card = catalog.cards.find(candidate => candidate.id === match.id)!;
    const descriptor = catalog.descriptors.find(candidate => candidate.id === match.id)!;
    return { ...card, parameterSummary: summarizeToolParameters(descriptor) };
  });
  return freezeCatalogValue({ ...result, cards });
}

/** Only summarize supplied schema declarations; refs/combinators remain explicitly incomplete. */
export function summarizeToolParameters(tool: ToolDescriptor): ToolParameters {
  const schema = tool.inputSchema;
  if (!record(schema) || !record(schema.properties)) return freezeCatalogValue({ complete: false, parameters: [] });
  const required = Array.isArray(schema.required) ? schema.required : [];
  const parameters = Object.entries(schema.properties).map(([name, value]): ToolParameterSummary => {
    const property = record(value) ? value : {};
    const type = typeof property.type === 'string' ? property.type
      : Array.isArray(property.type) && property.type.every(item => typeof item === 'string') ? property.type.join(' | ') : 'unknown';
    return { name, required: required.includes(name), type,
      description: typeof property.description === 'string' ? property.description : null,
      ...(Array.isArray(property.enum) ? { enumValues: copyCatalogJson(property.enum) as readonly CatalogJson[] } : {}) };
  });
  const unresolved = ['$ref', 'allOf', 'oneOf', 'anyOf', 'if', 'dependentRequired', 'dependencies'];
  return freezeCatalogValue({ complete: parameters.every(parameter => parameter.type !== 'unknown') &&
    ![schema, ...Object.values(schema.properties).filter(record)].some(value => unresolved.some(key => Object.hasOwn(value, key))), parameters });
}

function record(value: unknown): value is Record<string, CatalogJson> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
