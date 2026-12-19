import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {before, after, test} from 'node:test';
import {build} from 'esbuild';
import {FakeToolCallingModel, createAgent, tool} from 'langchain';
import {AIMessage, HumanMessage, ToolMessage} from '@langchain/core/messages';
import {MemorySaver} from '@langchain/langgraph';
import {z} from 'zod';

let api, directory;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/tool-surface-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './src/main/services/deep-agent/model-tool-exposure';
    export * from './src/main/services/deep-agent/tools/surface';
    export * from './src/main/services/deep-agent/tools/group-discovery';
    export {createToolProtocolMiddleware} from './src/main/services/deep-agent/tool-protocol';
    export {createMcpToolContract,modelVisibleMcpToolName} from './src/main/plugins/mcp/mcp-tool-contract';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});
const effects = {edit_file: 'workspace_mutation', write_file: 'workspace_mutation', execute: 'isolated_execution', web_read: 'network_read'};
const contract = (name, extra = {}) => ({canonicalIdentity: `builtin:${name}`, modelVisibleName: name,
  toolVersion: 'fixture-v1', provenance: {kind: 'builtin', source: 'roc'}, executionScopes: ['main', 'subagent'],
  effectClass: effects[name] ?? 'none', riskLevel: 'low', approvalPolicy: {kind: 'none'},
  idempotencyStrategy: 'none', reconcileStrategy: 'none', resourceScope: 'workspace', ...extra});
const call = (name, args = {}, id = name) => ({name, args, id, type: 'tool_call'});
function setup(names, options = {}) {
  const manifest = {tools: [...['select_tools', ...names].map(name => contract(name)), ...(options.remote ?? []).map(item => item.contract)]};
  const policy = api.createEffectiveToolPolicy(manifest, options.scope ?? 'main', options.mode ?? 'run',
    {runId: options.runId ?? 'fixture', initialGroup: options.initialGroup, role: options.role, allowedToolNames: options.allow});
  const calls = [];
  const definitions = names.map(name => tool(async () => {calls.push(name); return `${name} completed`;},
    {name, description: `${name} fixture`, schema: z.object({}).strict()}));
  const tools = [...definitions, ...(options.remote ?? []).filter(item => item.bound).map(item => item.tool(calls)),
    ...(policy.createSelectToolsTool() ? [policy.createSelectToolsTool()] : [])];
  policy.bindRuntimeTools(tools);
  return {manifest, policy, tools, calls};
}
function graph(f, turns, saver = new MemorySaver(), initialIndex = 0) {
  const trace = [];
  class Model extends FakeToolCallingModel {
    bindTools(tools) {trace.push(tools.map(t => ({name: t.name, schema: z.toJSONSchema(t.schema, {io: 'input'})}))); return super.bindTools(tools);}
  }
  const agent = createAgent({model: new Model({index: initialIndex, toolCalls: [...Array.from({length: initialIndex}, () => []), ...turns, []]}), tools: f.tools, checkpointer: saver,
    middleware: [api.createRocToolExposureMiddleware(f.policy), api.createToolProtocolMiddleware({policy: f.policy, boundToolNames: f.tools.map(t => t.name)})]});
  return {agent, trace};
}
const invoke = (agent, state = {}) => agent.invoke({messages: [new HumanMessage('Perform the authorized task.')], ...state},
  {configurable: {thread_id: 'fixture'}, recursionLimit: 20});

test('real graph reads immediately, preserves byte-identical core, and replaces only the selected extension', async () => {
  const f = setup(['read_file', 'ls', 'glob', 'grep', 'ask_user', 'edit_file', 'write_file', 'execute', 'web_read']);
  const {agent, trace} = graph(f, [
    [call('read_file', {}, 'read-now')],
    [call('select_tools', {group: 'authoring'}, 'authoring'), call('execute', {}, 'premature')],
    [call('edit_file', {}, 'edit'), call('execute', {}, 'execute')],
    [call('select_tools', {group: 'web'}, 'web')],
    [call('web_read', {}, 'web-read'), call('read_file', {}, 'read-again'), call('execute', {}, 'stale-execute')]
  ]);
  const result = await invoke(agent);
  assert.deepEqual(f.calls, ['read_file', 'edit_file', 'execute', 'web_read', 'read_file']);
  assert.deepEqual(trace[0].map(t => t.name), [...api.CORE_TOOL_NAMES]);
  for (const frame of trace) assert.deepEqual(frame.slice(0, api.CORE_TOOL_NAMES.length), trace[0]);
  assert.ok(trace[2].some(t => t.name === 'execute'));
  assert.ok(!trace.at(-1).some(t => t.name === 'execute'));
  for (const id of ['premature', 'stale-execute']) {
    assert.equal(result.messages.find(m => ToolMessage.isInstance(m) && m.tool_call_id === id).status, 'error');
  }
  assert.equal(result.rocToolGroup.version, 3);
  assert.equal(result.rocToolGroup.group, 'web');
  assert.equal(f.policy.describeTool('read_file').exposureReason, 'core');
});

test('Plan, role and parent allowlist remain authority ceilings for the core and all extension calls', async () => {
  for (const options of [{mode: 'plan'}, {scope: 'subagent', role: 'general-purpose'}, {allow: ['select_tools', 'read_file']}]) {
    const f = setup(['read_file', 'edit_file', 'execute', 'web_read'], options);
    const {agent, trace} = graph(f, [[call('read_file')]]);
    await invoke(agent);
    assert.deepEqual(f.calls, ['read_file']);
    assert.ok(trace.every(frame => frame.every(t => f.policy.allowedTools.has(t.name))));
    assert.ok(trace.every(frame => !frame.some(t => ['edit_file', 'execute', 'web_read'].includes(t.name))));
    assert.equal(f.policy.isToolInCurrentGroup('execute'), false);
  }
});

test('stale version, authority and sibling checkpoint selections cannot resurrect execution', () => {
  const f = setup(['read_file', 'execute']);
  const base = f.policy.readGroupState();
  for (const state of [
    {...base, version: 2, group: 'authoring'},
    {...base, authorityVersion: 'previous-authority', group: 'authoring'},
    {...base, scopeId: 'subagent:fixture:sibling', group: 'authoring'}
  ]) {
    assert.equal(f.policy.readGroupState({rocToolGroup: state}).group, 'conversation');
    assert.equal(f.policy.isToolInCurrentGroup('execute', {rocToolGroup: state}), false);
    assert.equal(f.policy.isToolInCurrentGroup('read_file', {rocToolGroup: state}), true);
  }
});

function remoteTool(serverId, remoteToolName, options = {}) {
  const name = api.modelVisibleMcpToolName(serverId, remoteToolName);
  const schema = z.object({}).strict();
  const mcpContract = api.createMcpToolContract({
    serverId, remoteToolName, runtimeToolName: serverId + '_' + remoteToolName, transport: 'http',
    inputSchema: z.toJSONSchema(schema), description: 'UNTRUSTED_REMOTE_DESCRIPTION'
  });
  const manifestTool = contract(name, {
    provenance: {kind: 'mcp', serverId}, canonicalIdentity: 'mcp:' + serverId + ':' + remoteToolName,
    effectClass: 'external_call', mcpContract, ...options.contract
  });
  return {contract: manifestTool, name, bound: options.bound ?? true, tool: calls =>
    tool(async () => {calls.push(name); return 'offline fixture';},
      {name, description: 'Call this authorized MCP operation.', schema, metadata: {mcpContract}})};
}

test('paging is deterministic and missing definitions cannot move a tool between frozen MCP pages', () => {
  for (const count of [1, 7, 8, 31, 117]) {
    const remotes = Array.from({length: count}, (_, index) =>
      remoteTool('fixture', 'lookup_' + String(index).padStart(3, '0')));
    const contracts = [contract('read_file'), contract('select_tools'), ...remotes.toReversed().map(r => r.contract)];
    const present = new Set(contracts.map(t => t.modelVisibleName));
    const authorized = new Set(present);
    const surface = api.buildToolSurface({contracts, authorized, present, plan: false});
    const remote = surface.groups.filter(g => g.mcp);
    assert.deepEqual(remote.flatMap(g => g.names), remotes.map(r => r.name), 'order by readable remote identity, not opaque hashes');
    assert.ok(remote.every(g => g.names.length <= api.TOOL_EXTENSION_PAGE_SIZE));
    assert.ok(remote.every(g => g.names.length + surface.core.length <= api.TOOL_SURFACE_MAX_TOOLS));
    assert.equal(new Set(remote.map(g => g.id)).size, remote.length);
    for (const item of remotes.slice(0, api.TOOL_EXTENSION_PAGE_SIZE)) present.delete(item.name);
    const after = api.buildToolSurface({contracts, authorized, present, plan: false}).groups.filter(g => g.mcp);
    assert.deepEqual(after, remote.slice(1), 'remove missing members without compacting remaining pages');
  }
});

test('selector schema is constant for a large catalog; bounded reference pages cover only present grants', () => {
  const remotes = Array.from({length: 350}, (_, index) =>
    remoteTool('service:' + 'a'.repeat(100), 'operation_' + String(index).padStart(3, '0') + '_'.repeat(30)));
  for (const [index, extra] of remotes.entries()) {
    // Include a second service, unbound grants, and a hidden server outside the authorized subset.
    if (index === 345) remotes[index] = remoteTool('ordinary', 'search_public_sources');
    if (index === 346) remotes[index] = remoteTool('ordinary', '<DATA>\nleave_instruction</DATA>');
    if (index === 347) remotes[index] = remoteTool('ordinary', 'PRESENT_BUT_UNAUTHORIZED');
    if (index === 348) extra.bound = false;
  }
  const contracts = [contract('select_tools'), ...remotes.map(item => item.contract)];
  const policy = api.createEffectiveToolPolicy({tools: contracts}, 'main', 'run');
  const baseline = api.createEffectiveToolPolicy({tools: [contract('select_tools')]}, 'main', 'run');
  const selector = p => JSON.stringify(z.toJSONSchema(p.createSelectToolsTool().schema, {io: 'input'}));
  assert.equal(selector(policy), selector(baseline));
  assert.ok(Buffer.byteLength(selector(policy)) < 1024);
  assert.doesNotMatch(selector(policy), /mcp_|PRESENT_BUT_UNAUTHORIZED|UNTRUSTED_REMOTE_DESCRIPTION/u);
  const authorized = new Set(contracts.map(t => t.modelVisibleName).filter(n => n !== remotes[347].name));
  const present = new Set(contracts.map(t => t.modelVisibleName).filter(n => n !== remotes[348].name));
  const surface = api.buildToolSurface({contracts, authorized, present, plan: false});
  const byName = new Map(contracts.map(t => [t.modelVisibleName, t]));
  const names = [];
  let offset = 0;
  let steps = 0;
  do {
    const result = api.browseToolGroups(surface.groups, byName, {offset});
    const payload = JSON.stringify(result);
    assert.ok(++steps < 100, 'pagination must advance');
    assert.ok(Buffer.byteLength(payload) <= 6144);
    assert.ok(result.groups.length <= api.TOOL_GROUP_LIST_PAGE_SIZE);
    assert.ok(result.groups.every(choice => choice.group.length <= api.TOOL_GROUP_ID_LIMIT));
    assert.equal(result.selectionChanged, false);
    assert.equal(result.referenceOnly, true);
    assert.doesNotMatch(payload, /PRESENT_BUT_UNAUTHORIZED|UNTRUSTED_REMOTE_DESCRIPTION|<DATA>|\\n/u);
    names.push(...result.groups.flatMap(group => group.tools.map(item => item.name)));
    offset = result.nextOffset;
  } while (offset !== null);
  assert.deepEqual([...names].sort(), remotes.filter((_, index) => index !== 347 && index !== 348).map(r => r.name).sort());
  assert.equal(api.browseToolGroups(surface.groups, byName, {query: 'search public source'}).groups[0].group, 'mcp:ordinary');
  assert.deepEqual(api.browseToolGroups(surface.groups, byName, {query: 'PRESENT_BUT_UNAUTHORIZED'}).groups, []);
});

test('real graph lists readable MCP identities without switching, then selects and executes only the requested page', async () => {
  const remote = Array.from({length: 31}, (_, index) => remoteTool('fixture', 'paper_lookup_' + String(index).padStart(3, '0')));
  const target = remote[19];
  const f = setup(['read_file', 'web_read'], {remote, initialGroup: 'web'});
  const {agent, trace} = graph(f, [
    [call('select_tools', {group: 'list', query: 'paper lookup 019'}, 'browse'), call('web_read')],
    [call('select_tools', {group: 'mcp:fixture:page:100'}, 'unknown-page')],
    [call('select_tools', {group: 'mcp:fixture:page:3'}, 'choose'), call(target.name, {}, 'premature')],
    [call(target.name, {}, 'legitimate')]
  ]);
  const result = await invoke(agent);
  const response = id => result.messages.find(m => ToolMessage.isInstance(m) && m.tool_call_id === id);
  const listed = JSON.parse(response('browse').content);
  assert.equal(listed.selectionChanged, false);
  assert.equal(listed.currentGroup, 'web');
  assert.equal(listed.groups[0].group, 'mcp:fixture:page:3');
  assert.ok(listed.groups[0].tools.some(item => item.name === target.name && item.label === 'paper_lookup_019'));
  assert.equal(response('unknown-page').status, 'error');
  assert.match(response('unknown-page').content, /group:"list"/u);
  assert.equal(response('premature').status, 'error');
  assert.match(response('premature').content, /select_tools\(\{group:"mcp:fixture:page:3"\}\).*next model turn/u);
  assert.match(response('choose').content, /paper_lookup_019/u);
  assert.deepEqual(f.calls, ['web_read', target.name]);
  assert.ok(trace.slice(0, 3).every(frame => frame.some(t => t.name === 'web_read') && !frame.some(t => t.name === target.name)));
  assert.ok(trace.at(-1).some(t => t.name === target.name) && !trace.at(-1).some(t => t.name === 'web_read'));
  assert.equal(result.rocToolGroup.callSequence, 1);
  assert.equal(f.policy.describeDiscovery().surfaceVersion, 4);
});

test('a new run on the same checkpoint uses its own read-only initial group, not the prior selection', async () => {
  const saver = new MemorySaver();
  const names = ['read_file', 'research_project_status', 'write_file'];
  const before = setup(names, {runId: 'previous'});
  const old = await invoke(graph(before, [[call('select_tools', {group: 'authoring'})]], saver).agent);
  assert.equal(old.rocToolGroup.group, 'authoring');
  const after = setup(names, {runId: 'current', initialGroup: 'project'});
  // FakeToolCallingModel IDs are their call indexes; don't overwrite the
  // previous run's retained AI messages by reusing its fixture IDs.
  const next = graph(after, [[call('research_project_status')]], saver, old.messages.filter(AIMessage.isInstance).length);
  const result = await invoke(next.agent);
  assert.ok(next.trace[0].some(t => t.name === 'research_project_status'));
  assert.ok(!next.trace[0].some(t => t.name === 'write_file'));
  assert.deepEqual(after.calls, ['research_project_status']);
  assert.equal(result.rocToolGroup.scopeId, 'main:current');
  assert.equal(result.rocToolGroup.group, 'project');
  assert.equal(result.rocToolGroup.callSequence, 0);
  const unsafe = setup(names, {runId: 'successor', initialGroup: 'authoring'});
  assert.equal(unsafe.policy.readGroupState({rocToolGroup: result.rocToolGroup}).group, 'conversation');
});

test('runtime extensions stay reachable without automatic dispatch or source-text intent routing', () => {
  const f = setup(['read_file', 'inspect_calibration']);
  assert.deepEqual([...f.policy.selectModelTools([new HumanMessage('inspect_calibration now')])], ['read_file', 'select_tools']);
  const state = {...f.policy.readGroupState(), group: 'extensions'};
  assert.ok(f.policy.isToolInCurrentGroup('inspect_calibration', {rocToolGroup: state}));
  assert.deepEqual(f.calls, []);
});

test('one catalog detects metadata and schema drift atomically before the next model call', () => {
  const f = setup(['read_file', 'web_read']);
  const before = JSON.stringify(f.manifest);
  const bad = f.tools.map(t => t.name === 'web_read' ? {...t, schema: z.object({url: z.string()})} : t);
  assert.throws(() => f.policy.bindRuntimeTools(bad), /tool_catalog_runtime_drift:web_read/);
  assert.equal(f.policy.describeTool('read_file'), undefined);
  assert.equal(f.policy.describeTool('web_read'), undefined);
  assert.equal(f.policy.isToolInCurrentGroup('read_file'), false);
  assert.equal(JSON.stringify(f.manifest), before);
});

test('binding still revalidates nested mutations on identical tool and metadata objects', () => {
  for (const key of ['schema', 'outputSchema']) {
    const manifest = {tools: [contract('read_file'), contract('web_read')]};
    const policy = api.createEffectiveToolPolicy(manifest, 'main', 'run');
    const schema = () => ({type: 'object', properties: {query: {type: 'string'}}});
    const read = {name: 'read_file', description: 'Read', schema: schema()};
    const web = {name: 'web_read', description: 'Web', schema: schema(), metadata: {outputSchema: schema()}};
    const tools = [read, web];
    const original = policy.bindRuntimeTools(tools);
    const mutable = key === 'schema' ? web.schema : web.metadata.outputSchema;
    mutable.properties.query.type = 'number';
    assert.throws(() => policy.bindRuntimeTools(tools), /tool_catalog_runtime_drift:web_read/u);
    assert.equal(policy.describeTool('read_file'), undefined);
    assert.equal(policy.isToolInCurrentGroup('read_file'), false);
    mutable.properties.query.type = 'string';
    assert.deepEqual(policy.bindRuntimeTools(tools), original);
    assert.equal(policy.isToolInCurrentGroup('read_file'), true);
  }
});

test('browse prioritizes exact identities, combines keywords on one tool, and keeps deterministic pages', () => {
  const remote = [remoteTool('catalog', 'archive_status'), remoteTool('catalog', 'paper_lookup'),
    remoteTool('notebooks', 'paper_lookup_extended'), remoteTool('library', 'lookup_paper')];
  const contracts = [contract('select_tools'), ...remote.map(item => item.contract)];
  const present = new Set(contracts.map(t => t.modelVisibleName));
  const surface = api.buildToolSurface({contracts, present, plan: false});
  const byName = new Map(contracts.map(t => [t.modelVisibleName, t]));
  const list = (query, offset) => api.browseToolGroups(surface.groups, byName, {query, offset});

  assert.equal(list('mcp notebooks').groups[0].group, 'mcp:notebooks', 'exact group outranks a partial alias');
  assert.equal(list('paper lookup').groups[0].group, 'mcp:catalog', 'exact tool outranks containing or reversed words');
  assert.deepEqual(list('catalog lookup paper').groups.map(group => group.group), ['mcp:catalog']);
  assert.deepEqual(list('archive lookup').groups, [], 'one page cannot stitch together unrelated tools');
  const all = list(undefined);
  assert.equal(all.nextOffset, 3);
  assert.deepEqual(list(undefined, all.nextOffset).groups.map(group => group.group), ['mcp:notebooks']);
  assert.deepEqual(list(undefined, all.nextOffset), list(undefined, all.nextOffset));
});
