import assert from 'node:assert/strict';
import {mkdir, readFile, symlink, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {FakeToolCallingModel, createAgent, createMiddleware, tool} from 'langchain';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
import {MemorySaver} from '@langchain/langgraph';
import {z} from 'zod';

// Kept at the existing verification entry point; assertions cover the V3 core + extensions surface.
const outputDir = resolve(process.argv[2] ?? '.runtime/tool-surface-v3/groups-run1');
await mkdir(outputDir, {recursive: true});
await symlink(resolve('node_modules'), join(outputDir, 'node_modules'), 'dir').catch(error => {if (error.code !== 'EEXIST') throw error;});
const outfile = join(outputDir, 'groups-api.mjs');
await build({stdin: {contents: `
  export {compileRunCapabilityManifest, bindMcpToolContracts} from './src/main/plugins/agent/run-capability-manifest';
  export {createMcpToolContract} from './src/main/plugins/mcp/mcp-tool-contract';
  export {createEffectiveToolPolicy, createRocToolExposureMiddleware} from './src/main/services/deep-agent/model-tool-exposure';
  export {createToolProtocolMiddleware} from './src/main/services/deep-agent/tool-protocol';
  export {withToolRoleExecution} from './src/main/services/deep-agent/tools/role-execution';
  export {toolGroupMiddlewareStateSchema} from './src/main/services/deep-agent/tools/groups';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const compile = overrides => api.compileRunCapabilityManifest({mode: 'chat', deleteFileApprovalMode: 'default',
  mcpApprovalMode: 'default', mcpServers: [], skills: [], workflowHint: null,
  requestedCapabilities: {mcpServers: [], skills: []}, ...overrides}).manifest;
const manifest = compile();
const records = [];
let reads = 0;
let writes = 0;
await writeFile(join(outputDir, 'fixture.txt'), '固定工具组真实文件读取\n');
const read = tool(async ({path}) => {
  assert.equal(path, '/workspace/fixture.txt');
  reads++;
  return readFile(join(outputDir, 'fixture.txt'), 'utf8');
}, {name: 'read_file', description: 'Read the fixture file.', schema: z.object({path: z.string()}).strict()});
const write = tool(async () => {writes++; return 'authorized fixture write';},
  {name: 'write_file', description: 'Write a fixture.', schema: z.object({}).strict()});
const ask = tool(async () => '需要用户选择对象', {name: 'ask_user', description: 'Ask a question.', schema: z.object({}).strict()});
const call = (name, args = {}, id = name) => ({name, args, id, type: 'tool_call'});
function harness({scope = 'main', mode = 'run', identity = 'parent', role, calls = [], saver = new MemorySaver(), source = manifest,
  initialGroup, reusePolicy, modelIndex = 0, candidates = [read, write, ask]} = {}) {
  const policy = reusePolicy ?? api.createEffectiveToolPolicy(source, scope, mode, {runId: identity, role, initialGroup});
  const select = policy.createSelectToolsTool();
  assert.ok(select);
  const tools = [...candidates, select];
  const trace = [], admissions = [];
  class RecordingModel extends FakeToolCallingModel {
    bindTools(bound) {trace.push(bound.map(item => item.name)); return super.bindTools(bound);}
  }
  const model = new RecordingModel({toolCalls: [...calls, []], index: modelIndex});
  const agent = createAgent({model, tools, checkpointer: saver, middleware: [
    api.createRocToolExposureMiddleware(policy),
    createMiddleware({name: 'GroupFixtureTrace', stateSchema: api.toolGroupMiddlewareStateSchema, wrapToolCall: (request, handler) => {
      admissions.push({id: request.toolCall.id, name: request.toolCall.name, group: request.state.rocToolGroup});
      return handler(request);
    }}),
    api.createToolProtocolMiddleware({policy, boundToolNames: tools.map(item => item.name)})
  ]});
  return {agent, policy, trace, saver, admissions};
}
const invoke = (current, thread, state = {}) => current.agent.invoke({messages: [new HumanMessage('处理已给定资料')], ...state},
  {configurable: {thread_id: thread}, recursionLimit: 12});
const first = harness({calls: [[call('select_tools', {group: 'authoring'}, 'switch'),
  call('write_file', {}, 'premature')], [call('write_file', {}, 'authorized-write'), call('read_file', {path: '/workspace/fixture.txt'}, 'after-switch')]]});
const result = await invoke(first, 'parent');
await writeFile(join(outputDir, 'first-run.json'), JSON.stringify({trace: first.trace, state: result.rocToolGroup,
  messages: result.messages.map(message => ({type: message.getType(), content: message.content, id: message.tool_call_id, status: message.status}))}, null, 2));
assert.deepEqual(first.trace[0], ['read_file', 'ask_user', 'select_tools']);
assert.deepEqual(first.trace[1], ['read_file', 'ask_user', 'select_tools', 'write_file']);
assert.equal(reads, 1);
assert.equal(writes, 1);
assert.match(result.messages.find(message => message instanceof ToolMessage && message.tool_call_id === 'premature').content, /select_tools/u);
assert.match(result.messages.find(message => message instanceof ToolMessage && message.tool_call_id === 'after-switch').content, /真实文件读取/u);
assert.equal(result.rocToolGroup.group, 'authoring');
assert.equal(result.rocToolGroup.callSequence, 1);
records.push({case: 'next-turn-only-parallel-denial', trace: first.trace, state: result.rocToolGroup, reads, writes});

const recovered = harness({saver: first.saver});
await invoke(recovered, 'parent');
assert.deepEqual(recovered.trace[0], ['read_file', 'ask_user', 'select_tools', 'write_file']);
const stale = harness({saver: first.saver, identity: 'different-run'});
const reset = await invoke(stale, 'parent');
assert.deepEqual(stale.trace[0], ['read_file', 'ask_user', 'select_tools']);
assert.equal(reset.rocToolGroup.callSequence, 0);
const invalid = harness();
await invoke(invalid, 'invalid', {rocToolGroup: {...result.rocToolGroup, version: 'invalid'}});
assert.deepEqual(invalid.trace[0], ['read_file', 'ask_user', 'select_tools']);
records.push({case: 'checkpoint-recovery-and-stale-reset', recovered: recovered.trace, stale: stale.trace, invalid: invalid.trace});
const interrupted = harness({calls: [[call('select_tools', {group: 'known_file'}, 'pending-switch')]]});
const pending = await interrupted.agent.invoke({messages: [new HumanMessage('暂停后继续读文件')]},
  {configurable: {thread_id: 'interrupted'}, interruptBefore: ['tools']});
assert.equal(pending.rocToolGroup.group, 'conversation');
const readsBeforeResume = reads;
// Fake model 的消息 ID 等于其 index；新进程不能重用已保存的 AI ID 0。
const resumed = harness({saver: interrupted.saver, modelIndex: 1, calls: [[], [call('read_file', {path: '/workspace/fixture.txt'}, 'resumed-read')]]});
const resumedResult = await resumed.agent.invoke(null, {configurable: {thread_id: 'interrupted'}, recursionLimit: 12});
await writeFile(join(outputDir, 'resumed-run.json'), JSON.stringify({trace: resumed.trace, admissions: resumed.admissions,
  messages: resumedResult.messages.map(message => ({type: message.getType(), content: message.content, status: message.status, id: message.tool_call_id}))}, null, 2));
assert.equal(resumedResult.rocToolGroup.group, 'known_file');
assert.equal(resumedResult.rocToolGroup.callSequence, 1);
assert.equal(reads - readsBeforeResume, 1);
assert.ok(resumed.trace[0].includes('read_file'));
records.push({case: 'pending-tool-checkpoint-new-agent-resume', interrupted: interrupted.trace, resumed: resumed.trace});

const repeated = harness({calls: [[call('select_tools', {group: 'known_file'}, 'one')],
  [call('select_tools', {group: 'known_file'}, 'two')]]});
const twice = await invoke(repeated, 'repeated');
assert.equal(twice.rocToolGroup.callSequence, 2);
assert.equal(twice.rocToolGroup.group, 'known_file');
const duplicate = harness({calls: [[call('select_tools', {group: 'known_file'}, 'a'), call('select_tools', {group: 'authoring'}, 'b')]]});
const duplicateResult = await invoke(duplicate, 'duplicate');
assert.equal(duplicateResult.rocToolGroup.group, 'conversation');
assert.equal(duplicateResult.rocToolGroup.callSequence, 0);
assert.equal(duplicateResult.messages.filter(message => message instanceof ToolMessage && message.status === 'error').length, 2);
records.push({case: 'replacement-idempotent-selection-and-duplicate-turn', repeated: repeated.trace, duplicate: duplicate.trace});

const plan = harness({mode: 'plan', initialGroup: 'workspace', calls: [[call('select_tools', {group: 'authoring'}, 'denied-write')]]});
const planned = await invoke(plan, 'plan');
assert.equal(writes, 1);
assert.ok(plan.trace.every(names => !names.some(name => ['write_file', 'edit_file', 'execute', 'run_isolated_read_command'].includes(name))));
assert.equal(planned.rocToolGroup.group, 'workspace');
assert.equal(planned.messages.find(message => message instanceof ToolMessage && message.tool_call_id === 'denied-write').status, 'error');
const child = harness({scope: 'subagent', role: 'general-purpose', calls: [[call('select_tools', {group: 'known_file'})]]});
await api.withToolRoleExecution({runId: 'parent', subagentId: 'child-a', role: 'general-purpose'}, () => invoke(child, 'child-a'));
const sibling = harness({scope: 'subagent', role: 'general-purpose'});
await api.withToolRoleExecution({runId: 'parent', subagentId: 'child-b', role: 'general-purpose'}, () => invoke(sibling, 'child-b'));
assert.deepEqual(sibling.trace[0], ['read_file', 'select_tools']);
assert.ok(child.trace.every(names => !names.includes('write_file') && !names.includes('ask_user')));
assert.equal(result.rocToolGroup.group, 'authoring');
records.push({case: 'plan-role-parent-sibling-isolation', plan: plan.trace, child: child.trace, sibling: sibling.trace});
const left = harness({reusePolicy: child.policy, calls: [[call('select_tools', {group: 'known_file'})]]});
const right = harness({reusePolicy: child.policy, calls: [[call('select_tools', {group: 'workspace'})]]});
const [leftResult, rightResult] = await Promise.all([
  api.withToolRoleExecution({runId: 'parent', subagentId: 'parallel-a', role: 'general-purpose'}, () => invoke(left, 'parallel-a')),
  api.withToolRoleExecution({runId: 'parent', subagentId: 'parallel-b', role: 'general-purpose'}, () => invoke(right, 'parallel-b'))
]);
assert.equal(leftResult.rocToolGroup.group, 'known_file');
assert.equal(rightResult.rocToolGroup.group, 'workspace');
assert.notEqual(leftResult.rocToolGroup.scopeId, rightResult.rocToolGroup.scopeId);
assert.deepEqual(left.trace[0], ['read_file', 'select_tools']);
assert.deepEqual(right.trace[0], ['read_file', 'select_tools']);
assert.equal(result.rocToolGroup.group, 'authoring');
records.push({case: 'parallel-children-shared-policy-private-graph-state', left: left.trace, right: right.trace});

const unbound = harness({initialGroup: 'web'});
await invoke(unbound, 'unbound');
assert.deepEqual(unbound.trace[0], ['read_file', 'ask_user', 'select_tools']);
const server = {id: 'explicit', name: '独立 MCP', enabled: true, riskLevel: 'medium', transport: 'http', status: 'ready',
  tools: 1, url: 'https://example.test/mcp', allowedTools: ['lookup']};
const contract = api.createMcpToolContract({serverId: 'explicit', remoteToolName: 'lookup', runtimeToolName: 'explicit_lookup',
  transport: 'stdio', inputSchema: {type: 'object'}, description: 'Explicit remote fixture.'});
const mcp = api.bindMcpToolContracts(compile({mcpServers: [server], requestedCapabilities: {mcpServers: ['explicit'], skills: []}}), [contract]);
const externalName = mcp.tools.find(item => item.provenance.kind === 'mcp').modelVisibleName;
const external = tool(async () => '无网络的远端 fixture', {name: externalName, description: 'Explicit remote fixture.', schema: z.object({}).strict(), metadata: {mcpContract: contract}});
const remote = harness({source: mcp, candidates: [ask, external], calls: [[call('select_tools', {group: 'mcp:explicit'})], [call(externalName)]]});
await invoke(remote, 'mcp');
assert.ok(!remote.trace[0].includes(externalName));
assert.ok(remote.trace[1].includes(externalName));
assert.ok(remote.trace.every(names => !names.includes('tool_search') && !names.includes('lookup')));
records.push({case: 'actual-binding-and-explicit-mcp', unbound: unbound.trace, remote: remote.trace});

for (const trace of records.flatMap(record => Object.values(record).filter(value => Array.isArray(value) && value.every(Array.isArray)))) {
  for (const names of trace) assert.ok(names.length <= 13, names.join(','));
}
const noDiscoveryFiles = [
  'src/main/services/deep-agent/model-tool-exposure.ts', 'src/main/services/deep-agent/agent-builder.ts',
  'src/main/plugins/agent/run-harness.ts', 'src/main/services/deep-agent/middleware-stack.ts'
];
for (const path of noDiscoveryFiles) assert.doesNotMatch(await readFile(path, 'utf8'),
  /createResearchToolEmbeddingAdapter|createProviderDiscoveryMiddleware|createDynamicToolMenu|createResearchToolRouter|\.\/tools\/discovery/u, path);
const prompt = await readFile('src/main/services/deep-agent/context/prompt-blocks.ts', 'utf8');
assert.doesNotMatch(prompt, /Use tool_search|Use write_todos/u);
await writeFile(join(outputDir, 'result.json'), `${JSON.stringify({status: 'passed', records, reads, writes,
  networkRequests: 0, checks: ['actual-provider-tool-lists', 'next-turn-switch', 'same-turn-execution-denied', 'checkpoint-state',
    'stale-readonly-reset', 'replace-not-accumulate', 'duplicate-switch-denied', 'plan-no-writes', 'child-role-isolation',
    'actual-bound-intersection', 'explicit-mcp', 'no-production-discovery-path']}, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({status: 'passed', outputDir, cases: records.length, reads, writes})}\n`);
