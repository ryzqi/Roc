import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { loadInventoryRuntime, repositoryRoot } from '../../evaluation/lib/tool-exposure/runtime.mjs';
import { assertRegistryIntegrity, assertUniqueNames, executorInput, generateToolInventory,
  serializeInventory } from '../../evaluation/lib/tool-exposure/inventory.mjs';
import { compileScenario, createMcpFixture, inventoryScenarios, mcpFixture, offlineOnly }
  from '../../evaluation/lib/tool-exposure/fixtures.mjs';
import { extractModelExposure } from '../../evaluation/lib/tool-exposure/ledger-exposure.mjs';

let runtime;
let report;
before(async () => {
  runtime = await loadInventoryRuntime();
  report = await generateToolInventory(runtime.api);
});
after(async () => { await runtime?.dispose(); });

const scenario = id => report.scenarios.find(item => item.id === id);
const agent = (id, name = 'main') => scenario(id).agents.find(item => item.name === name);
const state = (id, tool, name = 'main') => agent(id, name).tools.find(item => item.name === tool);

test('real factory inventory covers schema modes, every configured child and complete registries', () => {
  const api = runtime.api;
  assert.deepEqual(new Set(report.scenarios.map(s => s.mode)), new Set(api.chatRunModeSchema.options));
  assert.deepEqual(new Set(report.scenarios.map(s => s.runtimeMode)), new Set(api.runExecutionModeSchema.options));
  const definitions = [...api.BASE_TOOL_DECLARATIONS,
    ...api.RESEARCH_TOOL_DESCRIPTORS, ...api.RESEARCH_RUNTIME_TOOL_DESCRIPTORS];
  assertRegistryIntegrity('baseline', definitions, report.catalog.filter(t => t.source === 'builtin'));
  for (const s of report.scenarios) {
    assert.deepEqual(s.agents.map(a => a.name), ['main', 'general-purpose', 'research',
      ...(s.researchProjectId ? ['literature', 'evidence', 'writing', 'review', 'experiment'] : [])]);
    for (const a of s.agents) {
      assert.equal(a.counts.authorized, a.tools.filter(t => t.authorized).length);
      assert.equal(a.counts.registered, a.tools.filter(t => t.registered).length);
      assert.equal(a.counts.modelVisible, a.rounds[0].visibleTools.length);
    }
  }
  assert.equal(report.counts.implementations, report.catalog.length);
  for (const entry of report.catalog) {
    assert.ok(entry.inputSchema);
    assert.equal(entry.schemaHash, api.hashToolInput(entry.inputSchema));
    assert.ok(entry.contracts.every(c => c.modelVisibleName === entry.name));
    assert.ok(entry.registrationSource && entry.definitionSource);
  }
});

test('callable origin distinguishes native tools, adapters, domain tools and MCP', () => {
  const origins = new Map(report.catalog.map(t => [t.name, t.implementation]));
  assert.equal(origins.get('fixture_lookup').kind, 'external-mcp');
  assert.equal(origins.get('research_search_knowledge').kind, 'roc-domain');
  for (const name of ['ls', 'read_file', 'write_file', 'glob', 'grep', 'task', 'write_todos']) {
    assert.equal(origins.get(name).kind, 'framework-native', name);
  }
  assert.equal(origins.get('delete_file').nativeName, 'delete');
  assert.equal(origins.get('edit_file').kind, 'framework-adapter');
  assert.equal(origins.get('edit_file').schemaChanged, true);
  assert.equal(origins.get('execute').kind, 'roc-domain');
  const exposesExecute = a => a.rounds.some(round => round.visibleTools.some(tool => tool.name === 'execute'));
  assert.ok(exposesExecute(agent('chat/full')));
  for (const child of scenario('chat/full').agents.slice(1)) {
    assert.equal(exposesExecute(child), false, child.name);
    assert.ok(!child.tools.some(t => t.name === 'execute' && t.registered), child.name);
  }
});

test('integrity rejects missing, extra and duplicate definitions or implementations', () => {
  const definitions = runtime.api.RESEARCH_TOOL_DESCRIPTORS;
  const implementations = report.catalog.filter(t => definitions.some(d => d.name === t.name));
  const first = implementations[0];
  assert.throws(() => assertRegistryIntegrity('mutation', definitions.slice(1), implementations), /undeclared=/);
  assert.throws(() => assertRegistryIntegrity('mutation', [...definitions, { name: 'missing_factory' }], implementations), /missing=missing_factory/);
  assert.throws(() => assertRegistryIntegrity('mutation', [...definitions, definitions[0]], implementations), /inventory_duplicate:mutation:definitions/);
  assert.throws(() => assertRegistryIntegrity('mutation', definitions, [...implementations, first]), /inventory_duplicate:mutation:implementations/);
  const manifest = report.catalog.flatMap(t => t.contracts.slice(0, 1));
  assert.throws(() => assertUniqueNames('manifest', [...manifest, manifest[0]], 'canonicalIdentity'), /inventory_duplicate:manifest/);
});

test('inventory distinguishes declared outputs and trusted local decoders from unknown framework outputs', () => {
  const required = new Set([...runtime.api.RESEARCH_TOOL_DESCRIPTORS.map(tool => tool.name),
    'edit_file', 'run_isolated_read_command', 'execute', 'run_trusted_host_command', 'read_command', 'cancel_command']);
  for (const entry of report.catalog) {
    const result = entry.outputContract;
    if (required.has(entry.name)) {
      assert.equal(result.status, 'declared', entry.name);
      assert.equal(result.localDecoderBound, true, entry.name);
    }
    if (result.status === 'declared') {
      assert.match(result.schemaHash, /^[a-f0-9]{64}$/u);
      assert.equal(result.source, 'runtime.metadata.outputSchema');
    } else assert.deepEqual(result, {status: 'unknown', source: 'unknown', schemaHash: null, localDecoderBound: false});
  }
  assert.equal(report.catalog.find(tool => tool.name === 'read_file').outputContract.status, 'unknown');
  assert.equal(report.catalog.find(tool => tool.source === 'mcp').outputContract.localDecoderBound, false);
});

test('research inventory registers only current tools', () => {
  const a = runtime.api;
  const mcp = createMcpFixture(a);
  const s = inventoryScenarios(a.chatRunModeSchema.options).find(s => s.id === 'chat/research');
  const current = compileScenario(a, s, mcp);
  for (const name of ['research_project_status', 'research_wiki_read_content', 'research_literature_status',
    'research_inspect_writing', 'research_wiki_search_science']) {
    assert.equal(current.tools.filter(tool => tool.modelVisibleName === name).length, 1);
    assert.equal(report.catalog.filter(tool => tool.name === name).length, 1);
  }
});

test('context and background factory candidates have declarations before manifest filtering', () => {
  const a = runtime.api;
  const context = [a.createMemorySearchTool({ search: offlineOnly, applicability: '' }),
    a.createRememberTool({ remember: offlineOnly, applicability: '', runId: 'inventory', threadId: 'inventory', workspacePath: null, userInput: '' }),
    a.createSessionSearchTool({ runtimeWorkspacePath: null, search: offlineOnly }),
    a.createContextArtifactReadTool({ artifactStore: {}, threadId: 'inventory', workspaceHash: null })];
  const deps = { enabledCapabilities: { mcpServers: [], skills: [] }, previewStore: {},
    runtimeWorkspacePath: null, taskAdapter: {} };
  const background = [...a.createBackgroundTaskTools(deps), a.createResolveBackgroundTaskTimeTool()];
  assertUniqueNames('background', background);
  assert.deepEqual(background.map(tool => tool.name), [
    'propose_background_task', 'schedule_background_task', 'read_background_task',
    'update_background_task', 'cancel_background_task', 'resolve_background_task_time'
  ]);
  for (const tool of [...context, ...background]) {
    assert.equal(a.BASE_TOOL_DECLARATIONS.filter(d => d.name === tool.name).length, 1, tool.name);
    assert.ok(report.catalog.some(t => t.name === tool.name), tool.name);
  }
});

test('exposure uses existing visibleTools payload and is bounded by actual registration and manifest scope', () => {
  for (const s of report.scenarios) for (const a of s.agents) for (const round of a.rounds) {
    assert.equal(round.count, round.visibleTools.length);
    assertUniqueNames('round', round.visibleTools);
    for (const t of round.visibleTools) {
      assert.ok(a.tools.some(registered => registered.name === t.name && registered.authorized && registered.registered));
      assert.equal(t.schemaHash, a.tools.find(tool => tool.name === t.name).schemaHash);
      const entry = report.catalog.find(tool => tool.name === t.name);
      assert.ok([entry, ...(entry.schemaVariants ?? [])].some(variant => variant.schemaHash === t.schemaHash));
    }
  }
  assert.ok(agent('chat/research').rounds.length > 1);
  assert.ok(report.scenarios.every(s => !state(s.id, 'task', 'general-purpose')));
  assert.ok(agent('chat/full', 'general-purpose').counts.registered < agent('chat/full', 'research').counts.registered);
  assert.ok(agent('chat/full', 'general-purpose').tools.every(tool => !tool.authorized || !tool.name.startsWith('research_')));
  assert.ok(!state('chat/full', 'web_search', 'literature'));
  assert.ok(agent('chat/full', 'evidence').tools.some(tool => tool.name === 'research_read_scientific_context' && tool.registered));
});

test('Plan authorization, registration, visibility and filesystem permissions remain distinct', () => {
  const blocked = new Set(runtime.api.PLAN_MODE_BLOCKED_TOOL_NAMES);
  for (const s of report.scenarios.filter(s => s.mode === 'plan')) for (const a of s.agents) {
    assert.ok(a.rounds.every(r => r.visibleTools.every(t => !blocked.has(t.name))));
  }
  assert.equal(state('plan/minimal', 'remember').authorized, true);
  assert.equal(state('plan/minimal', 'remember').registered, false);
  for (const s of report.scenarios.filter(item => item.runtimeMode === 'plan')) {
    for (const a of s.agents) {
      assert.ok(!a.tools.some(t => ['write_file', 'edit_file', 'delete_file'].includes(t.name) && t.registered));
    }
  }
  assert.equal(state('plan/minimal', 'write_file').modelVisible, false);
  assert.ok(agent('chat/full', 'general-purpose').filesystemPermissions.length > 0);
  assert.ok(!report.disabledFramework.some(t => t.name === 'execute'));
});

test('conditional availability records unsupported adapters and MCP compiler rejections separately', () => {
  assert.equal(state('chat/shell-adapter-unavailable', 'execute').authorized, true);
  assert.equal(state('chat/shell-adapter-unavailable', 'execute').registered, false);
  assert.equal(state('chat/shell-isolated', 'execute').registered, true);
  assert.equal(state('chat/shell-isolated', 'run_trusted_host_command'), undefined);
  assert.equal(state('chat/full', 'roc_self_config').registered, true);
  assert.equal(state('chat/background-create', 'schedule_background_task').registered, true);
  assert.equal(state('chat/background-change', 'cancel_background_task').registered, true);
  assert.equal(scenario('chat/mcp-disabled').mcp.authorized, 0);
  assert.ok(scenario('chat/mcp-disabled').skippedCapabilities.some(s => s.reason === 'disabled'));
  assert.ok(scenario('chat/mcp-not-found').skippedCapabilities.some(s => s.reason === 'not_found'));
  assert.equal(scenario('chat/mcp-unselected').mcp.authorized, 0);
  assert.ok(report.rejectedScenarios.some(s => s.mcp === 'no-allowlist' && s.issues.some(i => i.path.includes('allowedTools'))));
});

test('real MCP adapter and run-harness validate runtime contracts, missing tools and duplicates offline', async () => {
  const a = runtime.api;
  const mcp = createMcpFixture(a);
  const s = inventoryScenarios(a.chatRunModeSchema.options).find(s => s.id === 'chat/full');
  const manifest = compileScenario(a, s, mcp);
  const input = tools => executorInput(s, manifest, () => tools);
  await assert.rejects(a.createExecutorTools(input([])), /mcp_manifest_tool_unavailable:fixture_lookup/);
  await assert.rejects(a.createExecutorTools(input([mcp.createTool(), mcp.createTool()])), /mcp_manifest_tool_duplicate:fixture_lookup/);
  const original = mcp.createTool();
  assert.throws(() => { original.metadata.mcpContract = { ...mcp.contract, schemaHash: '0'.repeat(64) }; }, TypeError);
  const remoteTool = structuredClone(mcpFixture.remoteTool);
  remoteTool.inputSchema.properties.query.maxLength = 10;
  const contract = a.createMcpToolContract({serverId: mcp.contract.serverId, transport: mcp.contract.transport,
    runtimeToolName: mcp.contract.runtimeToolName, remoteToolName: remoteTool.name, ...remoteTool});
  const drifted = a.createLangChainTool({remoteTool, contract, runtimeToolName: contract.runtimeToolName,
    client: {callTool: offlineOnly}, runSignal: new AbortController().signal, semaphore: {acquire: offlineOnly}});
  await assert.rejects(a.createExecutorTools(input([drifted])), /mcp_tool_contract_drift:fixture_lookup/);
  const tools = await a.createExecutorTools(input([mcp.createTool()]));
  assert.equal(tools.runTools.filter(t => t.name === 'fixture_lookup').length, 1);
  const catalog = report.catalog.find(t => t.name === 'fixture_lookup');
  assert.equal(catalog.source, 'mcp');
  assert.equal(catalog.definitionSource, 'evaluation/lib/tool-exposure/fixtures.mjs');
  assert.equal(catalog.contracts[0].mcpContract.runtimeToolName, mcp.contract.runtimeToolName);
  assert.equal(report.provenance.liveConnections, false);
});

test('existing ledger extraction distinguishes absent, empty, populated and invalid visibleTools', () => {
  const row = { run_id: 'run', call_id: 'call', kind: 'model', envelope_json: '{}' };
  assert.equal(extractModelExposure({ ...row, kind: 'tool' }), null);
  assert.equal(extractModelExposure(row).observed, false);
  assert.equal(extractModelExposure(row).count, null);
  assert.equal(extractModelExposure({ ...row, envelope_json: '{"visibleTools":[]}' }).count, 0);
  const visibleTools = [{ name: 'read_file', schemaHash: 'schema' }];
  assert.deepEqual(extractModelExposure({ ...row, envelope_json: JSON.stringify({ visibleTools }) }).visibleTools, visibleTools);
  assert.throws(() => extractModelExposure({ ...row, envelope_json: '{"visibleTools":null}' }), /visible_tools_invalid/);
  assert.throws(() => extractModelExposure({ ...row, envelope_json: 'null' }), /envelope_invalid/);
});

test('baseline is byte deterministic and standalone CLI verifies it from a different cwd', async () => {
  const baseline = await readFile(join(repositoryRoot, 'evaluation/reports/tool-inventory.json'), 'utf8');
  assert.equal(serializeInventory(report), baseline);
  assert.equal(serializeInventory(await generateToolInventory(runtime.api)), baseline);
  const output = execFileSync(process.execPath, [join(repositoryRoot, 'scripts/generate-tool-inventory.mjs'), '--check'],
    { cwd: join(repositoryRoot, 'evaluation'), encoding: 'utf8' });
  assert.match(output, /matches production factories and fixtures/);
  assert.throws(() => execFileSync(process.execPath, [join(repositoryRoot, 'scripts/generate-tool-inventory.mjs'), '--invalid'],
    { encoding: 'utf8', stdio: 'pipe' }), { status: 2 });
});
