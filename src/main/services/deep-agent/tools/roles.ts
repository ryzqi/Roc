import type { RunCapabilityManifestToolV1, RunCapabilityManifestV1 } from '../../../../shared/types';
import { runCapabilityManifestToolSchema } from '../../../../shared/schemas/agent';
import type { Immutable, ToolCatalog, ToolDescriptor } from './catalog';
import { compareCatalogStrings, copyCatalogJson, freezeCatalogValue, hashCatalogValue } from './catalog/schema';

export const TOOL_ROLE_IDS = Object.freeze([
  'research', 'literature', 'evidence', 'writing', 'review', 'experiment', 'general-purpose'
] as const);
export type ToolRole = typeof TOOL_ROLE_IDS[number];
type Effect = RunCapabilityManifestToolV1['effectClass'];
type Namespace = 'builtin' | 'web' | 'research';
export type ToolRoleRule = {
  readonly id: string;
  readonly selector:
    | { readonly kind: 'names'; readonly namespace: Namespace; readonly names: readonly string[] }
    | { readonly kind: 'domains'; readonly domains: readonly string[] };
  readonly effects: readonly Effect[];
  readonly explanation: string;
};
export type ToolRoleDefinition = {
  readonly role: ToolRole;
  readonly purpose: string;
  readonly rules: readonly ToolRoleRule[];
  readonly definitionVersion: string;
};
export type ToolRoleDecision = {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
  readonly effectClass: Effect;
  readonly allowed: boolean;
  readonly reason: 'allowed' | 'missing_subagent_scope' | 'outside_parent_allowlist' | 'role_selector_mismatch' | 'role_effect_not_allowed';
  readonly matchedRuleIds: readonly string[];
};
export type ToolRolePolicy = {
  readonly role: ToolRole;
  readonly executionScope: 'subagent';
  readonly definitionVersion: string;
  readonly authorityVersion: string;
  readonly catalogVersion: string | null;
  readonly policyVersion: string;
  readonly allowedCanonicalIds: readonly string[];
  readonly allowedToolNames: readonly string[];
  /** Detached frozen contracts; approvals, idempotency and reconciliation remain the manifest's. */
  readonly contracts: readonly Immutable<RunCapabilityManifestToolV1>[];
  readonly decisions: readonly ToolRoleDecision[];
};
export type ToolRolePolicyOptions = {
  readonly catalog?: ToolCatalog;
  /** Further intersection with the parent's effective mode/delegation policy, never a grant. */
  readonly allowedCanonicalIds?: readonly string[];
};
export type ToolRoleReceipt = {
  readonly source: 'runtime_tool_exposure';
  readonly role: ToolRole;
  readonly runId: string;
  readonly subagentId: string;
  readonly executionScope: 'subagent';
  readonly policyVersion: string;
  readonly authorityVersion: string;
  readonly catalogVersion: string | null;
  readonly receiptVersion: string;
  readonly actualAllowedCanonicalIds: readonly string[];
  readonly actualAllowedToolNames: readonly string[];
  readonly tools: readonly { readonly id: string; readonly name: string; readonly matchedRuleIds: readonly string[] }[];
};

const readEffects: readonly Effect[] = ['none', 'network_read'];
function named(id: string, namespace: Namespace, names: readonly string[], effects: readonly Effect[], explanation: string): ToolRoleRule {
  return { id, selector: { kind: 'names', namespace, names }, effects, explanation };
}
function domain(id: string, domains: readonly string[], explanation: string): ToolRoleRule {
  return { id, selector: { kind: 'domains', domains }, effects: readEffects, explanation };
}
const basicRead = named('basic_read', 'builtin', ['ls', 'read_file', 'glob', 'grep', 'read_context_artifact', 'tool_search'], ['none'],
  'Read supplied context, workspace files and this role\'s allowed tool cards; excludes delegation, todo writes, shell, network and research tools.');
const projectRead = named('project_context', 'research', ['research_project_status', 'research_overview',
  'research_stage_runs', 'research_inspect_workflow', 'research_list_artifacts', 'research_read_artifact', 'research_batch_read'], ['none'],
  'Inspect project status and artifacts. Exact legacy names remain usable only when present in the frozen manifest.');
const fileWrite = named('workspace_authoring', 'builtin', ['write_file', 'edit_file'], ['workspace_mutation'],
  'Author workspace files only when the frozen manifest and parent policy already permit subagent writes.');
const wikiReads = ['research_wiki_search', 'research_wiki_search_science', 'research_wiki_search_entities',
  'research_wiki_search_facts', 'research_wiki_search_relations', 'research_wiki_read', 'research_wiki_read_relations',
  'research_wiki_follow', 'research_wiki_read_section', 'research_wiki_read_content', 'research_wiki_lint', 'research_compare_claims'];
const evidenceReads = ['research_search_knowledge', 'research_read_knowledge_context', 'research_search_scientific_knowledge',
  'research_read_scientific_context', 'research_validate_scientific_evidence', 'research_list_evidence'];

/**
 * Role selectors restrict existing authority. Domain rules are read-only and match exact local
 * research metadata; writes require exact local identities. No prefix/alias matching or MCP
 * name/domain impersonation. Unknown roles fail closed instead of falling back to a wider role.
 */
const definitionInputs: readonly Omit<ToolRoleDefinition, 'definitionVersion'>[] = [
  { role: 'research', purpose: 'Find and read public sources, returning evidence and source URLs.', rules: [basicRead,
    named('public_sources', 'web', ['web_search', 'web_read'], ['network_read'], 'Search and read public web sources.')] },
  { role: 'literature', purpose: 'Discover literature and inspect or manage authorized imports.', rules: [basicRead, projectRead,
    domain('literature_read', ['literature'], 'Read tools in the exact literature domain.'),
    named('literature_read_names', 'research', ['research_search_literature_plan', 'research_search_literature',
      'research_read_literature_search', 'research_literature_status', 'research_get_literature_import',
      'research_get_literature_processing'], readEffects, 'Current and legacy literature discovery/status names.'),
    named('literature_import', 'research', ['research_add_literature', 'research_cancel_literature_import',
      'research_retry_literature_processing', 'research_cancel_literature_processing'], ['external_call'],
      'Import/cancel/retry only if this run already authorizes the exact operation in subagent scope.')] },
  { role: 'evidence', purpose: 'Retrieve, inspect and validate scientific evidence.', rules: [basicRead, projectRead,
    domain('evidence_read', ['evidence'], 'Read tools in the exact evidence domain.'),
    named('evidence_read_names', 'research', [...evidenceReads, ...wikiReads], readEffects,
      'Inspect knowledge and Wiki evidence, including consolidated and legacy scientific search.'),
    named('evidence_capture', 'research', ['research_capture_evidence'], ['external_call'],
      'Capture evidence only under an existing subagent authorization.')] },
  { role: 'writing', purpose: 'Use Wiki guidance and original evidence for writing; author only authorized files.', rules: [basicRead, projectRead,
    domain('writing_read', ['writing', 'wiki'], 'Read tools in the exact writing or wiki domain.'),
    named('writing_read_names', 'research', [...wikiReads, ...evidenceReads, 'research_check_draft_grounding',
      'research_review_writing_impact', 'research_inspect_writing', 'research_lint_manuscript', 'research_lint_tex', 'research_check_references'], readEffects,
      'Cross-check Wiki guidance with knowledge search, original scientific objects and grounding reports.'), fileWrite,
    named('writing_prepare', 'research', ['research_prepare_writing_context', 'research_wiki_create', 'research_wiki_draft',
      'research_wiki_resynthesize', 'research_wiki_update_sources'], ['external_call'],
      'Prepare context and update Wiki only if the existing manifest allows the exact operation in subagent scope.')] },
  { role: 'review', purpose: 'Inspect systematic reviews and perform explicitly authorized review operations.', rules: [basicRead, projectRead,
    domain('review_read', ['review'], 'Read tools in the exact review domain.'),
    named('review_read_names', 'research', ['research_review_read', 'research_review_get_query'], ['none'],
      'Inspect review protocols, evidence and query receipts.'),
    named('review_operations', 'research', ['research_review_execute_query', 'research_review_cancel_query',
      'research_review_suggest_title', 'research_review_suggest_fulltext'], ['external_call'],
      'Review query/suggestion operations remain gated by frozen scope and approvals.')] },
  { role: 'experiment', purpose: 'Inspect experiment results and run authorized isolated workspace experiments.', rules: [basicRead, projectRead,
    domain('experiment_read', ['experiment'], 'Read tools in the exact experiment domain.'),
    named('experiment_results', 'research', ['research_derive_results'], ['none'], 'Inspect and derive results from existing experiment receipts.'),
    named('experiment_figures', 'research', ['research_prepare_result_figure'], ['workspace_mutation'], 'Prepare result figures only with an existing subagent grant.'),
    fileWrite, named('isolated_experiment', 'builtin', ['run_shell_command', 'run_isolated_read_command'], ['isolated_execution'],
      'Use existing isolated command tools for experiments, including Python scripts; host execution is excluded.'),
    named('experiment_command_read', 'builtin', ['read_command'], ['none'], 'Read a command session owned by this run and agent.'),
    named('experiment_command_cancel', 'builtin', ['cancel_command'], ['external_call'],
      'Cancel a command session owned by this run and agent under its original execution authority.')] },
  { role: 'general-purpose', purpose: 'Read supplied context and workspace files for a bounded general task.', rules: [basicRead] }
];
const definitions = freezeCatalogValue(definitionInputs.map(definition => ({
  ...definition, definitionVersion: `tool-role-definition-v1:${hashCatalogValue(definition)}`
})));

export function getToolRoleDefinition(role: ToolRole): ToolRoleDefinition {
  const definition = definitions.find(candidate => candidate.role === role);
  if (!definition) throw new Error(`tool_role_unknown:${role}`);
  return definition;
}

const generatedPolicies = new WeakSet<ToolRolePolicy>();
const contractKeys = Object.keys(runCapabilityManifestToolSchema.shape);

/** Domain metadata is optional so capability previews can use exact names before runtime binding. */
export function createToolRolePolicy(manifest: Pick<RunCapabilityManifestV1, 'tools'>, role: ToolRole,
  options: ToolRolePolicyOptions = {}): ToolRolePolicy {
  const definition = getToolRoleDefinition(role);
  if (options.allowedCanonicalIds !== undefined && (!Array.isArray(options.allowedCanonicalIds) ||
    !options.allowedCanonicalIds.every(id => typeof id === 'string' && id.trim().length > 0))) {
    throw new Error('tool_role_parent_allowlist_invalid');
  }
  const contracts = manifest.tools.map(value => runCapabilityManifestToolSchema.parse(value))
    .sort((a, b) => compareCatalogStrings(a.canonicalIdentity, b.canonicalIdentity));
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const contract of contracts) {
    if (!contract.canonicalIdentity.trim() || !contract.modelVisibleName.trim()) throw new Error('tool_role_identity_invalid');
    if (ids.has(contract.canonicalIdentity) || names.has(contract.modelVisibleName)) throw new Error('tool_role_identity_collision');
    ids.add(contract.canonicalIdentity); names.add(contract.modelVisibleName);
  }
  const descriptors = new Map<string, ToolDescriptor>();
  for (const descriptor of options.catalog?.descriptors ?? []) {
    const contract = contracts.find(value => value.canonicalIdentity === descriptor.id);
    if (descriptors.has(descriptor.id)) throw new Error('tool_role_catalog_identity_collision');
    if (!contract || descriptor.id !== descriptor.canonicalIdentity || hashCatalogValue(contractData(contract)) !== hashCatalogValue(contractData(descriptor))) {
      throw new Error(`tool_role_catalog_authority_mismatch:${descriptor.id}`);
    }
    descriptors.set(descriptor.id, descriptor);
  }
  const decisions = contracts.map((contract): ToolRoleDecision => {
    const descriptor = descriptors.get(contract.canonicalIdentity);
    const selectors = definition.rules.filter(rule => matchesRuleSelector(rule, contract, descriptor));
    const rules = selectors.filter(rule => rule.effects.includes(contract.effectClass));
    const reason = !contract.executionScopes.includes('subagent') ? 'missing_subagent_scope'
      : options.allowedCanonicalIds !== undefined && !options.allowedCanonicalIds.includes(contract.canonicalIdentity) ? 'outside_parent_allowlist'
        : selectors.length === 0 ? 'role_selector_mismatch' : rules.length === 0 ? 'role_effect_not_allowed' : 'allowed';
    return { id: contract.canonicalIdentity, name: contract.modelVisibleName, domain: descriptor?.domain ?? null,
      effectClass: contract.effectClass, allowed: reason === 'allowed', reason, matchedRuleIds: rules.map(rule => rule.id) };
  });
  const allowed = new Set(decisions.filter(decision => decision.allowed).map(decision => decision.id));
  const selected = contracts.filter(contract => allowed.has(contract.canonicalIdentity)).map(contract => contractData(contract));
  const result = { role, executionScope: 'subagent' as const, definitionVersion: definition.definitionVersion,
    authorityVersion: `tool-role-authority-v1:${hashCatalogValue(contracts.map(contractData))}`,
    catalogVersion: options.catalog?.catalogVersion ?? null,
    allowedCanonicalIds: [...allowed], allowedToolNames: selected.map(contract => contract.modelVisibleName),
    contracts: selected, decisions };
  const policy = freezeCatalogValue({ ...result, policyVersion: `tool-role-policy-v1:${hashCatalogValue(result)}` });
  generatedPolicies.add(policy);
  return policy;
}

/**
 * Host records actual model-boundary names after framework tools exist and all filters apply.
 * This is an exposure receipt, not an execution-success assertion or permission token.
 */
export function createToolRoleReceipt(policy: ToolRolePolicy, input: {
  readonly runId: string; readonly subagentId: string; readonly actualToolNames: readonly string[];
}): ToolRoleReceipt {
  if (!generatedPolicies.has(policy)) throw new Error('tool_role_policy_not_created');
  if (![input.runId, input.subagentId].every(value => typeof value === 'string' && value.trim().length > 0) ||
    !Array.isArray(input.actualToolNames)) throw new Error('tool_role_receipt_input_invalid');
  const names = new Set<string>();
  const tools = input.actualToolNames.map(name => {
    if (names.has(name)) throw new Error(`tool_role_receipt_duplicate_name:${name}`);
    names.add(name);
    const decision = policy.decisions.find(candidate => candidate.name === name && candidate.allowed);
    if (!decision) throw new Error(`tool_role_receipt_tool_not_allowed:${name}`);
    return { id: decision.id, name: decision.name, matchedRuleIds: [...decision.matchedRuleIds] };
  }).sort((a, b) => compareCatalogStrings(a.id, b.id));
  const receipt = { source: 'runtime_tool_exposure' as const, role: policy.role, runId: input.runId,
    subagentId: input.subagentId, executionScope: policy.executionScope, policyVersion: policy.policyVersion,
    authorityVersion: policy.authorityVersion, catalogVersion: policy.catalogVersion,
    actualAllowedCanonicalIds: tools.map(tool => tool.id), actualAllowedToolNames: tools.map(tool => tool.name), tools };
  return freezeCatalogValue({ ...receipt, receiptVersion: `tool-role-receipt-v1:${hashCatalogValue(receipt)}` });
}

function matchesRuleSelector(rule: ToolRoleRule, contract: RunCapabilityManifestToolV1, descriptor?: ToolDescriptor): boolean {
  if (contract.provenance.kind !== 'builtin') return false;
  if (rule.selector.kind === 'names') return rule.selector.names.includes(contract.modelVisibleName) &&
    contract.canonicalIdentity === `${rule.selector.namespace}:${contract.modelVisibleName}`;
  return contract.canonicalIdentity === `research:${contract.modelVisibleName}` && descriptor !== undefined &&
    descriptor.discoverySource !== 'unknown' && rule.selector.domains.includes(descriptor.domain);
}

function contractData(value: RunCapabilityManifestToolV1 | ToolDescriptor): RunCapabilityManifestToolV1 {
  return copyCatalogJson(Object.fromEntries(contractKeys.flatMap(key => {
    const field = value[key as keyof RunCapabilityManifestToolV1];
    return field === undefined ? [] : [[key, field]];
  }))) as RunCapabilityManifestToolV1;
}
