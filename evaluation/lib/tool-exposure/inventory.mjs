import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { createFilesystemMiddleware, createSubAgent } from 'deepagents';
import { todoListMiddleware } from 'langchain';
import { loadInventoryRuntime, repositoryRoot } from './runtime.mjs';
import { compileScenario, createMcpFixture, exposureQueries, fixtureSource,
  inventoryScenarios, offlineOnly, taskContract } from './fixtures.mjs';
import { generateStageToolInventory } from './stage-inventory.mjs';

const sourcePaths = {
  base: 'src/main/services/deep-agent/base-tool-declarations.ts',
  research: 'src/main/plugins/agent/research-tools.ts',
  executor: 'src/main/plugins/agent/run-harness.ts',
  context: 'src/main/services/deep-agent/context/context-assembler.ts',
  builder: 'src/main/services/deep-agent/agent-builder.ts',
  manifest: 'src/main/plugins/agent/run-capability-manifest.ts',
  exposure: 'src/main/services/deep-agent/model-tool-exposure.ts',
  usage: 'src/main/services/deep-agent/run-usage-middleware.ts',
  mcp: 'src/main/plugins/mcp/mcp-client-adapter.ts'
};
const sorted = values => [...values].sort();

export function assertUniqueNames(label, entries, key = 'name') {
  const seen = new Set();
  for (const entry of entries) {
    const name = entry[key];
    if (typeof name !== 'string' || name.length === 0) throw new Error(`inventory_invalid_name:${label}`);
    if (seen.has(name)) throw new Error(`inventory_duplicate:${label}:${name}`);
    seen.add(name);
  }
}

// Compare independently constructed implementations with declarations BEFORE any
// manifest filtering. A set-only comparison would hide duplicate registrations.
export function assertRegistryIntegrity(label, definitions, implementations) {
  assertUniqueNames(`${label}:definitions`, definitions);
  assertUniqueNames(`${label}:implementations`, implementations);
  const defined = new Set(definitions.map(tool => tool.name));
  const implemented = new Set(implementations.map(tool => tool.name));
  const missing = sorted([...defined].filter(name => !implemented.has(name)));
  const undeclared = sorted([...implemented].filter(name => !defined.has(name)));
  if (missing.length || undeclared.length) {
    throw new Error(`inventory_registry_mismatch:${label}:missing=${missing.join(',')}:undeclared=${undeclared.join(',')}`);
  }
}

export function registeredTools(agent) {
  const tools = agent.graph?.nodes?.tools?.bound?.tools;
  if (!Array.isArray(tools)) throw new Error('inventory_framework_tool_node_shape_unsupported');
  assertUniqueNames('ToolNode', tools);
  return tools;
}

function schemaRecord(api, tool) {
  const inputSchema = api.normalizeToolSchema(tool.schema);
  if (inputSchema === undefined) throw new Error(`inventory_schema_missing:${tool.name}`);
  return { inputSchema, schemaHash: api.hashToolInput(inputSchema) };
}

function resultContractRecord(api, tool) {
  const schema = tool.metadata?.outputSchema;
  return schema === undefined || schema === null
    ? {status: 'unknown', source: 'unknown', schemaHash: null, localDecoderBound: false}
    : {status: 'declared', source: 'runtime.metadata.outputSchema', schemaHash: api.hashToolInput(schema),
      localDecoderBound: api.readToolResultContract(tool) !== undefined};
}

export function executorInput(scenario, manifest, mcpTools) {
  return {
    executionGrantBroker: {}, threadId: 'inventory-thread', runId: 'inventory-run',
    capabilities: { invoke: async name => name === 'mcp.tools.get' ? mcpTools() : offlineOnly() },
    capabilityManifest: manifest, enabledCapabilities: manifest.resolvedCapabilities,
    runtimeWorkspacePath: null, selfConfigService: scenario.selfConfigAvailable ? {} : undefined,
    shellExecutionAdapter: scenario.shellAdapterAvailable ? {
      executeAgentCommand: offlineOnly, readCommandSession: offlineOnly, cancelCommandSession: offlineOnly
    } : undefined,
    shellAllowedCommands: scenario.shellAllowedCommands, mode: scenario.mode === 'chat' ? 'run' : scenario.mode,
    abortSignal: new AbortController().signal, researchProjectId: scenario.researchProjectId
  };
}

async function observeExposure(api, tools, manifest, scope, mode, query, allowedToolNames) {
  // Use the production observation payload; this sink does not implement a ledger.
  let visibleTools;
  const observer = { invoke: async input => { visibleTools = input.visibleTools; return input.invoke(); } };
  const usage = api.createRunUsageMiddleware({}, 'inventory-run', {}, observer);
  const exposure = api.createRocToolExposureMiddleware(api.createEffectiveToolPolicy(manifest, scope, mode, { allowedToolNames }));
  await exposure.wrapModelCall({ tools, messages: [new HumanMessage(query.text)],
    systemMessage: new SystemMessage('Offline inventory.'), runtime: {}, state: {} },
  request => usage.wrapModelCall(request, async () => null));
  if (!Array.isArray(visibleTools)) throw new Error('inventory_visible_tools_not_observed');
  assertUniqueNames('visibleTools', visibleTools);
  return { queryId: query.id, count: visibleTools.length,
    visibleTools: visibleTools.sort((a, b) => Number(a.name > b.name) - Number(a.name < b.name)) };
}

function buildInput(api, scenario, manifest, executor, model) {
  const mode = scenario.mode === 'chat' ? 'run' : scenario.mode;
  const context = api.assembleContextHarness({
    mode, memoryApplicability: '', artifactStore: {}, enabledCapabilities: manifest.resolvedCapabilities,
    workflowHint: scenario.workflowHint, workspacePath: null, memorySources: [], baseTools: executor.runTools,
    allowedToolNames: manifest.tools.filter(tool => tool.executionScopes.includes('main')).map(tool => tool.modelVisibleName),
    searchSessions: offlineOnly, searchMemory: offlineOnly, remember: offlineOnly,
    runId: 'inventory-run', threadId: 'inventory-thread', userInput: exposureQueries[0].text,
    explicitSkillContexts: [], referencedFileContexts: [], researchProjectId: scenario.researchProjectId, taskContract
  });
  assertUniqueNames('context', context.tools);
  return {
    snapshot: { mode, capabilityManifest: manifest, runId: 'inventory-run', threadId: 'inventory-thread',
      workspace: null, workspaceIdentity: null, researchProjectId: scenario.researchProjectId,
      workflowHint: scenario.workflowHint, runOrigin: scenario.workflowHint ? 'workbench_creation' : 'chat',
      taskContract, model: { providerId: 'offline-fixture', modelId: 'inventory-fixture' }, modelConfig: {} },
    usageLedger: { freezeRevision: () => 'offline-inventory-revision' }, usageObserver: { invoke: offlineOnly },
    model, systemPrompt: context.systemPrompt, backend: {}, memorySources: [], skillSources: [],
    subagents: api.createRoleSubagents({ manifest, tools: context.tools, roles: scenario.researchProjectId
      ? ['research', 'literature', 'evidence', 'writing', 'review', 'experiment'] : ['research'] }), tools: context.tools,
    contextCompaction: { tokenCounter: {}, capacityProfile: {}, artifactStore: {}, sessionHistory: {}, emitEvent: offlineOnly }
  };
}

async function inspectAgent(api, agent, scope, name, input, queries, permissions) {
  const registered = registeredTools(agent);
  const manifest = input.snapshot.capabilityManifest;
  const rolePolicy = scope === 'subagent' ? api.createToolRolePolicy(manifest, name) : undefined;
  const authorized = rolePolicy?.allowedToolNames ?? manifest.tools.filter(tool => tool.executionScopes.includes(scope)).map(tool => tool.modelVisibleName);
  for (const tool of registered) if (!authorized.includes(tool.name)) {
    throw new Error(`inventory_registration_unauthorized:${name}:${tool.name}`);
  }
  const rounds = [];
  for (const query of queries) rounds.push(await observeExposure(api, registered, manifest, scope, input.snapshot.mode, query, rolePolicy?.allowedToolNames));
  const visible = new Set(rounds[0].visibleTools.map(tool => tool.name));
  const registeredNames = new Set(registered.map(tool => tool.name));
  const registeredSchemas = new Map(registered.map(tool => [tool.name, schemaRecord(api, tool).schemaHash]));
  api.observeRegisteredTools?.(registered);
  return {
    tools: registered,
    report: { name, scope, registrationMethod: scope === 'main' ? 'buildDeepAgent.ToolNode'
      : 'createDeepAgentSubagentSpecs + createSubAgent.ToolNode',
    ...(permissions ? { filesystemPermissions: permissions } : {}),
    ...(rolePolicy ? { rolePolicy: { role: name, policyVersion: rolePolicy.policyVersion, decisions: rolePolicy.decisions } } : {}),
    counts: { authorized: authorized.length, registered: registered.length, modelVisible: visible.size },
    // modelVisible is the first query; every other query retains its observed payload below.
    tools: sorted(new Set([...authorized, ...registeredNames])).map(toolName => ({
      name: toolName, authorized: authorized.includes(toolName), registered: registeredNames.has(toolName),
      modelVisible: visible.has(toolName),
      ...(registeredSchemas.has(toolName) ? {schemaHash: registeredSchemas.get(toolName)} : {})
    })), rounds }
  };
}

async function installedVersion(packageName) {
  const require = createRequire(import.meta.url);
  let directory = dirname(require.resolve(packageName));
  for (;;) {
    try {
      const info = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      if (info.name === packageName) return info.version;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`inventory_package_version_missing:${packageName}`);
    directory = parent;
  }
}

// Classify the callable, independently of where Roc registers or authorizes it.
function implementationInfo(api, tool, source, framework) {
  if (source === 'mcp') return {kind: 'external-mcp'};
  if (tool.name === 'task') return {kind: 'framework-native', factory: 'deepagents.createSubAgentMiddleware'};
  if (tool.name === 'execute') return {kind: 'roc-domain', factory: '@langchain/core.tool',
    reason: 'isolated command sessions and durable receipts'};
  const native = framework.find(candidate => candidate.name === tool.name);
  if (!native) return {kind: 'roc-domain'};
  const reason = tool.name === 'edit_file' ? 'atomic multi-edit and version checks' : undefined;
  const schemaProjection = {
    ls: 'virtual directory and Plan default',
    glob: 'virtual directory and Plan default',
    grep: 'virtual directory, Plan default and search options',
    read_file: 'virtual path and optional pagination',
    write_file: 'writable virtual path',
    delete: 'non-root workspace path'
  }[tool.name];
  const schemaChanged = schemaRecord(api, native).schemaHash !== schemaRecord(api, tool).schemaHash;
  if (!reason && !schemaProjection && schemaChanged) throw new Error(`inventory_unclassified_adapter:${tool.name}`);
  return {kind: reason ? 'framework-adapter' : 'framework-native',
    factory: native.name === 'write_todos' ? 'langchain.todoListMiddleware' : 'deepagents.createFilesystemMiddleware',
    nativeName: native.name, schemaChanged, ...(reason ? {reason} : {}),
    ...(schemaChanged && schemaProjection ? {schemaProjection} : {})};
}

export async function generateToolInventory(api) {
  if (api === undefined) {
    const runtime = await loadInventoryRuntime();
    try { return await generateToolInventory(runtime.api); } finally { await runtime.dispose(); }
  }
  const mcp = createMcpFixture(api);
  const definitions = [...api.BASE_TOOL_DECLARATIONS, ...api.RESEARCH_TOOL_DESCRIPTORS];
  assertUniqueNames('registry', definitions);
  const research = api.createResearchTools({ capabilities: { invoke: offlineOnly }, projectId: 'inventory-project',
    threadId: 'inventory-thread', runId: 'inventory-run', signal: new AbortController().signal,
    dispatchStage: offlineOnly, dispatchReviewQuery: offlineOnly });
  assertRegistryIntegrity('research', api.RESEARCH_TOOL_DESCRIPTORS, research);
  const framework = [...createFilesystemMiddleware({ backend: {} }).tools, ...todoListMiddleware().tools];
  assertUniqueNames('framework', framework);
  const model = new ChatOpenAI({ apiKey: 'offline-fixture', model: 'inventory-fixture' });
  const scenarios = [];
  const rejectedScenarios = [];
  const implementations = new Map();
  const schemaVariants = new Map();
  const contracts = new Map();
  const origins = new Map();
  const directoryTools = new Set(['ls', 'glob', 'grep']);
  const directoryModeHashes = new Map();
  const addTools = (tools, origin, mode) => {
    for (const tool of tools) {
      const previous = implementations.get(tool.name);
      const schema = schemaRecord(api, tool);
      if (directoryTools.has(tool.name)) {
        // Plan defaults its directory; Run/Task require an explicit directory.
        // Within each contract the same schema must hold across scopes.
        if (mode === undefined) throw new Error(`inventory_directory_mode_missing:${tool.name}`);
        const key = tool.name + ':' + (mode === 'plan' ? 'plan' : 'explicit');
        const expected = directoryModeHashes.get(key);
        if (expected !== undefined && expected !== schema.schemaHash) throw new Error(`inventory_schema_drift:${key}`);
        directoryModeHashes.set(key, schema.schemaHash);
      } else if (previous && schemaRecord(api, previous).schemaHash !== schema.schemaHash && !['task', 'select_tools'].includes(tool.name)) {
        throw new Error(`inventory_schema_drift:${tool.name}`);
      }
      // Record actual registered variants; stable tools still fail on drift.
      const variants = schemaVariants.get(tool.name) ?? new Map();
      variants.set(schema.schemaHash, schema);
      schemaVariants.set(tool.name, variants);
      if (!previous) implementations.set(tool.name, tool);
      if (!origins.has(tool.name)) origins.set(tool.name, origin);
    }
  };
  addTools(research, sourcePaths.research);
  // Native framework extras remain separately disabled, not silently counted as Roc registrations.
  const disabledFramework = framework.filter(tool => !api.BASE_TOOL_DECLARATIONS.some(def => def.name === tool.name));
  for (const scenario of inventoryScenarios(api.chatRunModeSchema.options)) {
    let manifest;
    try { manifest = compileScenario(api, scenario, mcp); } catch (error) {
      if (scenario.mcp !== 'no-allowlist' || error.name !== 'ZodError') throw error;
      rejectedScenarios.push({ ...scenario, status: 'rejected_by_manifest_schema', issues: error.issues });
      continue;
    }
    if (!api.isRunCapabilityManifestIntegrityValid(manifest)) throw new Error(`inventory_manifest_invalid:${scenario.id}`);
    assertUniqueNames('manifest names', manifest.tools, 'modelVisibleName');
    assertUniqueNames('manifest identities', manifest.tools, 'canonicalIdentity');
    for (const contract of manifest.tools) {
      const variants = contracts.get(contract.modelVisibleName) ?? new Map();
      variants.set(api.hashToolInput(contract), contract);
      contracts.set(contract.modelVisibleName, variants);
    }
    const executor = await api.createExecutorTools(executorInput(scenario, manifest, () => [mcp.createTool()]));
    assertUniqueNames('executor', executor.runTools);
    addTools(executor.runTools, sourcePaths.executor);
    const input = buildInput(api, scenario, manifest, executor, model);
    addTools(input.tools, sourcePaths.context);
    const { agent } = api.buildDeepAgent(input);
    const queries = input.snapshot.mode === 'run' && scenario.researchProjectId ? exposureQueries : exposureQueries.slice(0, 1);
    const main = await inspectAgent(api, agent, 'main', 'main', input, queries);
    addTools(main.tools, sourcePaths.builder, input.snapshot.mode);
    const agents = [main.report];
    const policy = api.compileDeepAgentBuildPolicy(input);
    const {subagents: specs} = api.createDeepAgentSubagentSpecs(input, policy, input.tools);
    assertUniqueNames('subagents', specs);
    for (const spec of specs) {
      const child = createSubAgent({ ...spec, model });
      const inspected = await inspectAgent(api, child, 'subagent', spec.name, input, exposureQueries.slice(0, 1), spec.permissions);
      addTools(inspected.tools, sourcePaths.builder, input.snapshot.mode);
      agents.push(inspected.report);
    }
    scenarios.push({ ...scenario, runtimeMode: input.snapshot.mode,
      manifestHash: manifest.manifestHash, skippedCapabilities: manifest.skippedCapabilities,
      mcp: { condition: scenario.mcp, authorized: manifest.tools.filter(tool => tool.provenance.kind === 'mcp').length,
        provenance: fixtureSource, liveDiscovery: false }, agents });
  }
  const builtinImplementations = [...implementations.values()].filter(tool => contracts.get(tool.name)?.values().next().value.provenance.kind !== 'mcp');
  assertRegistryIntegrity('production', definitions, builtinImplementations);
  // Framework definitions are compared with its unfiltered real middleware factories too.
  assertRegistryIntegrity('framework', api.BASE_TOOL_DECLARATIONS.filter(def => (def.registration === 'framework' && def.name !== 'task') || ['execute', 'delete'].includes(def.name)),
    framework.filter(tool => !disabledFramework.some(disabled => disabled.name === tool.name)));
  const scenarioIds = predicate => scenarios.filter(predicate).map(s => s.id);
  const catalog = sorted(implementations.keys()).map(name => {
    const variants = [...(contracts.get(name)?.values() ?? [])];
    if (variants.length === 0) throw new Error(`inventory_definition_missing:${name}`);
    const source = variants[0]?.provenance.kind ?? 'builtin';
    const implementation = implementations.get(name);
    const registeredIn = scenarioIds(s => s.agents.some(a => a.tools.some(t => t.name === name && t.registered)));
    const authorizedIn = scenarioIds(s => s.agents.some(a => a.tools.some(t => t.name === name && t.authorized)));
    const modelVisibleIn = scenarioIds(s => s.agents.some(a => a.rounds.some(r => r.visibleTools.some(t => t.name === name))));
    let definitionSource = source === 'mcp' ? fixtureSource : sourcePaths.base;
    if (api.RESEARCH_TOOL_DESCRIPTORS.some(t => t.name === name)) definitionSource = sourcePaths.research;
    return { name, source, implementation: implementationInfo(api, implementation, source, framework),
      registrationSource: source === 'mcp' ? sourcePaths.mcp : origins.get(name),
      definitionSource,
      // No invented domain taxonomy: resourceScope comes directly from the manifest.
      contracts: variants, ...schemaRecord(api, implementation), outputContract: resultContractRecord(api, implementation),
      ...(schemaVariants.get(name).size > 1 ? {schemaVariants: [...schemaVariants.get(name).values()]
        .sort((a, b) => a.schemaHash.localeCompare(b.schemaHash))} : {}),
      registered: registeredIn.length > 0, authorized: authorizedIn.length > 0, modelVisible: modelVisibleIn.length > 0,
      conditional: registeredIn.length !== scenarios.length, registeredIn, authorizedIn, modelVisibleIn };
  });
  const versions = await Promise.all(['deepagents', 'langchain', '@langchain/core', '@langchain/langgraph', 'zod'].map(async name => [name, await installedVersion(name)]));
  return {
    schemaVersion: 2, provenance: { authorization: 'src/main/services/deep-agent/prepared-tool-effect.ts',
      implementationMeaning: 'Callable origin; contracts record execution scopes, effects, approvals and tool versions', kind: 'offline-production-factories', fixtureSource,
      runtimeLoader: 'evaluation/lib/tool-exposure/runtime.mjs', sources: sourcePaths,
      packageVersions: Object.fromEntries(versions), liveConnections: false, modelInvoked: false,
      registeredMeaning: 'ToolNode registration; does not imply execution permission or backend availability',
      modelVisibleMeaning: 'Production exposure and usage middleware observed with the declared query fixture',
      subagentMethod: 'Production Roc specs recompiled with installed createSubAgent; provider cache/repair/skills middleware adds no tools in these fixtures' },
    coverage: { modes: api.chatRunModeSchema.options, runtimeModes: api.runExecutionModeSchema.options,
      queries: exposureQueries, scope: 'RunCapabilityManifest tools and every declarative Run harness subagent; separate research-stage inventory',
      unsupported: [
        { condition: 'live-mcp-discovery', reason: 'Live discovery is not performed; MCP counts cover only the supplied offline fixture' },
        { condition: 'research-stage-execution', source: 'src/main/plugins/research/role-profiles.ts',
          reason: 'Stage factories and registrations are observed separately; live effects and scientific-review child construction are not executed' },
        { condition: 'async-or-compiled-subagents', source: 'src/main/services/deep-agent/subagents.ts',
          reason: 'No such subagents configured by createRoleSubagents; Roc builder requires declarative specs' }
      ] },
    counts: { implementations: catalog.length, registered: catalog.filter(t => t.registered).length,
      builtin: catalog.filter(t => t.source === 'builtin').length, mcpFixture: catalog.filter(t => t.source === 'mcp').length,
      conditional: catalog.filter(t => t.conditional).length, disabledFramework: disabledFramework.length,
      scenarios: scenarios.length, rejectedScenarios: rejectedScenarios.length },
    disabledFramework: disabledFramework.map(tool => ({ name: tool.name, registered: false, authorized: false, modelVisible: false,
      reason: 'no_roc_manifest_declaration',
      source: 'deepagents.createFilesystemMiddleware', ...schemaRecord(api, tool) })),
    catalog, scenarios, rejectedScenarios, stageWorkers: generateStageToolInventory(api),
    perRoundExposure: { source: 'agent_calls.envelope_json.visibleTools', observation: sourcePaths.usage,
      storage: 'existing RunUsageLedger', fixtureRounds: true,
      extraction: 'evaluation/lib/tool-exposure/ledger-exposure.mjs', missingFieldMeaning: 'unobserved, not zero' }
  };
}

// Canonical keys plus production-sorted arrays produce identical bytes across runs.
export function serializeInventory(report) {
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return `${JSON.stringify(canonical(report), null, 2)}\n`;
}

export { repositoryRoot };
