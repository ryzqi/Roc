export const fixtureSource = 'evaluation/lib/tool-exposure/fixtures.mjs';

export function offlineOnly() { throw new Error('tool_inventory_live_operation_forbidden'); }

// Synthetic discovery result. Neither credentials nor a remote transport are used.
export const mcpFixture = {
  server: { id: 'inventory-fixture', name: 'Inventory fixture', enabled: true,
    transport: 'http', status: 'ready', tools: 1, riskLevel: 'medium',
    url: 'https://inventory.invalid/mcp', allowedTools: ['fixture_lookup'] },
  remoteTool: { name: 'fixture_lookup', description: 'Synthetic inventory lookup.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } },
      required: ['query'], additionalProperties: false },
    outputSchema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] }
  }
};

const base = { researchProjectId: null, selfConfigAvailable: false,
  shellAllowedCommands: [], shellAdapterAvailable: false, trustedHostAvailable: false,
  workflowHint: null, mcp: 'none' };
const full = { researchProjectId: 'inventory-project', selfConfigAvailable: true,
  shellAllowedCommands: ['pwd'], shellAdapterAvailable: true, trustedHostAvailable: true, mcp: 'enabled' };

export function inventoryScenarios(modes) {
  const profiles = [
    ['minimal', {}],
    ['research', { researchProjectId: 'inventory-project' }],
    ['full', full],
    ['background-create', { workflowHint: 'propose_background_task' }],
    ['background-change', { workflowHint: 'background_task_change' }]
  ];
  return [
    ...modes.flatMap(mode => profiles.map(([profile, overrides]) => ({
      id: `${mode}/${profile}`, mode, ...base, ...overrides
    }))),
    ...['disabled', 'unselected', 'no-allowlist', 'not-found'].map(mcp => ({
      id: `chat/mcp-${mcp}`, mode: 'chat', ...base, mcp
    })),
    { id: 'chat/shell-adapter-unavailable', mode: 'chat', ...base, shellAllowedCommands: ['pwd'] },
    { id: 'chat/shell-isolated', mode: 'chat', ...base, shellAllowedCommands: ['pwd'], shellAdapterAvailable: true }
  ];
}

// Independent requests each start with a fresh router; these are model-boundary
// observations, not claims about live traffic or tool execution success.
export const exposureQueries = [
  { id: 'greeting', text: '你好' },
  { id: 'wiki', text: 'Search the project wiki and read the matching page.' },
  { id: 'literature', text: 'Search literature and import the selected papers.' },
  { id: 'writing', text: 'Prepare writing context and check draft grounding.' },
  { id: 'workflow', text: 'Run the next research stage and inspect its status.' },
  { id: 'review', text: 'Execute the systematic review query and inspect its status.' }
];

export const taskContract = { contractVersion: 1, objective: 'Inventory tool registration.',
  constraints: [], kind: 'reply',
  criteria: [{ id: 'response', description: 'Produce a visible response.', check: { kind: 'response' } }]
};

export function createMcpFixture(api) {
  const { server, remoteTool } = mcpFixture;
  const runtimeToolName = `${server.id}_${remoteTool.name}`;
  const contract = api.createMcpToolContract({ serverId: server.id, remoteToolName: remoteTool.name,
    runtimeToolName, transport: server.transport, ...remoteTool });
  return { contract, createTool: () => api.createLangChainTool({
    client: { callTool: offlineOnly }, contract, remoteTool, runtimeToolName,
    runSignal: new AbortController().signal, semaphore: { acquire: offlineOnly }
  }) };
}

export function compileScenario(api, scenario, mcp) {
  const server = { ...mcpFixture.server, enabled: scenario.mcp !== 'disabled' };
  if (scenario.mcp === 'no-allowlist') delete server.allowedTools;
  const compiled = api.compileRunCapabilityManifest({
    mode: scenario.mode, workflowHint: scenario.workflowHint,
    researchProjectId: scenario.researchProjectId, selfConfigAvailable: scenario.selfConfigAvailable,
    shellAllowedCommands: scenario.shellAllowedCommands, trustedHostAvailable: scenario.trustedHostAvailable,
    deleteFileApprovalMode: 'default', mcpApprovalMode: 'default', skills: [],
    mcpServers: ['none', 'not-found'].includes(scenario.mcp) ? [] : [server],
    requestedCapabilities: { skills: [], mcpServers: ['none', 'unselected'].includes(scenario.mcp) ? [] : [server.id] }
  });
  return api.bindMcpToolContracts(compiled.manifest, scenario.mcp === 'enabled' ? [mcp.contract] : []);
}
