import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {before, after, test} from 'node:test';
import {build} from 'esbuild';
import {FakeToolCallingModel, createAgent, tool} from 'langchain';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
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
    export {createToolProtocolMiddleware} from './src/main/services/deep-agent/tool-protocol';
    export {createMcpToolContract} from './src/main/plugins/mcp/mcp-tool-contract';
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
  const manifest = {tools: ['select_tools', ...names].map(name => contract(name))};
  const policy = api.createEffectiveToolPolicy(manifest, options.scope ?? 'main', options.mode ?? 'run',
    {runId: options.runId ?? 'fixture', initialGroup: options.initialGroup, role: options.role, allowedToolNames: options.allow});
  const calls = [];
  const definitions = names.map(name => tool(async () => {calls.push(name); return `${name} completed`;},
    {name, description: `${name} fixture`, schema: z.object({}).strict()}));
  const tools = [...definitions, ...(policy.createSelectToolsTool() ? [policy.createSelectToolsTool()] : [])];
  policy.bindRuntimeTools(tools);
  return {manifest, policy, tools, calls};
}
function graph(f, turns, saver = new MemorySaver()) {
  const trace = [];
  class Model extends FakeToolCallingModel {
    bindTools(tools) {trace.push(tools.map(t => ({name: t.name, schema: z.toJSONSchema(t.schema, {io: 'input'})}))); return super.bindTools(tools);}
  }
  const agent = createAgent({model: new Model({toolCalls: [...turns, []]}), tools: f.tools, checkpointer: saver,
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

test('large MCP servers are explicitly paged without dropping tools or widening frozen authorization', () => {
  for (const count of [1, 7, 8, 31, 117]) {
    const contracts = [contract('read_file'), contract('select_tools'), ...Array.from({length: count}, (_, index) =>
      contract(`mcp_${index}`, {provenance: {kind: 'mcp', serverId: 'fixture'}, canonicalIdentity: `mcp:fixture:${index}`}))];
    const present = new Set(contracts.map(t => t.modelVisibleName));
    const surface = api.buildToolSurface({contracts, present, plan: false});
    const remote = surface.groups.filter(g => g.mcp);
    assert.deepEqual(remote.flatMap(g => g.names).sort(), [...present].filter(n => n.startsWith('mcp_')).sort());
    assert.ok(remote.every(g => g.names.length <= api.TOOL_EXTENSION_PAGE_SIZE));
    assert.ok(remote.every(g => g.names.length + surface.core.length <= api.TOOL_SURFACE_MAX_TOOLS));
    assert.equal(new Set(remote.map(g => g.id)).size, remote.length);
    assert.ok(remote.every(g => g.names.every(name => g.purpose.includes(name))));
    assert.ok(remote.every(g => g.purpose.length < 800));
    present.delete('mcp_0');
    assert.ok(api.buildToolSurface({contracts, present, plan: false}).groups.every(g => !g.names.includes('mcp_0')));
  }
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
