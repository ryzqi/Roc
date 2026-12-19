import { createAgent } from 'langchain';
import { ChatOpenAI } from '@langchain/openai';

const source = 'src/main/plugins/research/role-tools.ts';
const offlineOnly = () => { throw new Error('stage_inventory_execution_forbidden'); };

/** Construction fixtures satisfy the real frozen-input guards without opening a database or executing a tool. */
function stageFixture(api, profile) {
  const projectId = 'stage-inventory-project';
  const instruction = 'Inspect reproducible evidence for a synthetic research question.';
  const searchPlan = api.researchSearchPlanSchema.parse({schemaVersion: 1, version: 1,
    researchQuestion: instruction, refinedQuestion: instruction, keywords: ['reproducibility'],
    synonyms: [], domain: 'evaluation', excludedTerms: [],
    queries: [{id: 'reproducibility', query: 'reproducibility', sources: ['crossref']}],
    perspectives: [{id: 'methods', label: 'Methods', rationale: 'Inspect reproducibility methods.',
      expectedEvidence: 'Primary research', queryIds: ['reproducibility']}]});
  const output = {title: 'Approved synthetic search plan',
    markdown: `Synthetic inventory input.${api.searchPlanReviewMarkdown(searchPlan)}`,
    claims: [], sections: [], verdict: 'ready', searchPlan};
  const artifact = {id: 'stage-inventory-plan', projectId, kind: 'search_strategy',
    status: 'approved', updatedAt: '2026-01-01T00:00:00.000Z'};
  const context = {project: {id: projectId}, inputs: [{artifact, output}], reviewReports: []};
  const toolNames = [...new Set(profile.allowedCapabilities.map(capability => {
    const name = api.researchCapabilityToolNames[capability];
    if (!name) throw new Error(`stage_inventory_capability_unmapped:${capability}`);
    return name;
  }))];
  const run = {id: `stage-inventory-${profile.stage}`, projectId, stage: profile.stage,
    role: profile.role, status: 'running', skillHash: 'stage-inventory-skill', toolNames,
    retryOfRunId: null, instruction};
  const repository = {
    runs: {
      requireActive: () => run,
      getContext: () => context,
      get: id => id === 'stage-inventory-origin' ? {...run, stage: 'discovery'} : run,
      getArtifactContent: () => ({runId: 'stage-inventory-origin', output})
    },
    getWorkflow: () => ({stages: [{stage: 'discovery', gateApproved: true}]}),
    getArtifact: () => artifact
  };
  return {run, context, repository, capabilities: {invoke: offlineOnly}, signal: new AbortController().signal};
}

/** Stage names and effects live in a separate namespace; they never become Run manifest grants. */
export function generateStageToolInventory(api) {
  const model = new ChatOpenAI({apiKey: 'offline-fixture', model: 'stage-inventory-fixture'});
  const roles = [];
  const entries = new Map();
  for (const stage of api.researchStageSchema.options) {
    const profile = api.getResearchStageRoleProfile(stage);
    if (!profile) throw new Error(`stage_inventory_profile_missing:${stage}`);
    const input = stageFixture(api, profile);
    const tools = api.createResearchRoleTools(input);
    const graph = createAgent({model, tools});
    const registered = graph.graph?.nodes?.tools?.bound?.tools;
    if (!Array.isArray(registered)) throw new Error('stage_inventory_tool_node_unsupported');
    const names = registered.map(tool => tool.name);
    if (new Set(names).size !== names.length || names.length !== input.run.toolNames.length ||
        names.some(name => !input.run.toolNames.includes(name))) throw new Error(`stage_inventory_registration_mismatch:${stage}`);
    const observations = registered.map(tool => {
      const inputSchema = api.normalizeToolSchema(tool.schema);
      if (inputSchema === undefined) throw new Error(`stage_inventory_schema_missing:${tool.name}`);
      const schemaHash = api.hashToolInput(inputSchema);
      const capabilities = profile.allowedCapabilities.filter(id => api.researchCapabilityToolNames[id] === tool.name);
      const effect = api.workerEffectClasses[tool.name];
      const identity = `${tool.name}:${schemaHash}`;
      const entry = entries.get(identity) ?? {id: `stage:${tool.name}`, name: tool.name, capabilities,
        scope: 'research-stage', inputSchema, schemaHash, description: tool.description,
        definitionSource: source, registeredIn: [],
        outputContract: tool.metadata?.outputSchema === undefined ? {status: 'unknown', schema: null}
          : {status: 'declared', schema: tool.metadata.outputSchema},
        effect: effect === undefined ? {recording: 'domain-service', workerEffectClass: null}
          : {recording: 'worker-effects', workerEffectClass: effect}};
      if (entry.description !== tool.description || JSON.stringify(entry.capabilities) !== JSON.stringify(capabilities)) {
        throw new Error(`stage_inventory_definition_drift:${tool.name}`);
      }
      entry.registeredIn.push(stage);
      entries.set(identity, entry);
      return {name: tool.name, capabilities, schemaHash, registered: true};
    });
    roles.push({stage, role: profile.role, outputKind: profile.outputKind,
      allowedCapabilities: [...profile.allowedCapabilities], tools: observations,
      registrationMethod: 'createResearchRoleTools + createAgent.ToolNode'});
  }
  const catalog = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name) || a.schemaHash.localeCompare(b.schemaHash));
  const declared = new Set(Object.values(api.researchCapabilityToolNames));
  const implemented = new Set(catalog.map(tool => tool.name));
  if ([...declared].some(name => !implemented.has(name)) || [...implemented].some(name => !declared.has(name))) {
    throw new Error('stage_inventory_capability_coverage');
  }
  return {scope: 'research-stage', provenance: {kind: 'offline-production-factories',
    factory: source, profiles: 'src/main/plugins/research/role-profiles.ts', modelInvoked: false,
    toolsExecuted: false, databaseOpened: false,
    limitations: ['Role tool schemas and registrations are observed; live execution and scientific-review child construction are not measured.']},
    contract: {inputAuthority: 'approved frozen run inputs; scientific review additionally freezes evidence',
      effectIdentity: ['node.id', 'taskId', 'operationKey', 'inputHash', 'semanticArguments'],
      effectSource: 'src/main/plugins/research/execution/worker-effects.ts',
      chatAliasesGrantAuthority: false},
    counts: {roles: roles.length, implementations: implemented.size, schemaVariants: catalog.length,
      cumulative: roles.reduce((total,role)=>total+role.tools.length,0)}, catalog, roles};
}
