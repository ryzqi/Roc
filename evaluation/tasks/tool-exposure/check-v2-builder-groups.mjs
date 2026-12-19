import assert from 'node:assert/strict';
import {mkdir, readFile, symlink, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {build} from 'esbuild';
import {ChatOpenAI} from '@langchain/openai';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
import {MemorySaver, InMemoryStore} from '@langchain/langgraph';
import {hash} from '../../lib/common.mjs';

// Offline production builder check: current discovery, native child, real file and persisted wire receipts.
const outputDir = resolve(process.argv[2] ?? '.runtime/tool-surface-v3/builder-run1');
await mkdir(outputDir, {recursive: true});
await symlink(resolve('node_modules'), join(outputDir, 'node_modules'), 'dir').catch(error => {if (error.code !== 'EEXIST') throw error;});
const outfile = join(outputDir, 'builder-api.mjs');
await build({stdin: {contents: `
  export {buildDeepAgent} from './src/main/services/deep-agent/agent-builder';
  export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
  export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {RunUsageLedger} from './src/main/services/deep-agent/run-usage-ledger';
  export {RunUsageObserver} from './src/main/services/deep-agent/run-usage-observer';
  export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
  export {ContextArtifactStore} from './src/main/services/deep-agent/context/context-artifact-store';
  export {createContextTokenCounter, deriveContextCapacityProfile} from './src/main/services/deep-agent/context/context-capacity';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const db = new Database(join(outputDir, 'agent.sqlite'));
api.applyAgentDatabaseSchema(db);
const taskContract = {contractVersion: 1, objective: 'Read a bounded source through a readonly child.', constraints: [], kind: 'reply',
  criteria: [{id: 'response', description: 'Return the verified source.', check: {kind: 'response'}}]};
db.exec(`INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
  VALUES ('thread','chat','Groups','Groups','active','2026-12-17','2026-12-17');
  INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
  VALUES ('run','thread',1,'Root fixture','running','2026-12-17','{"mcpServers":[],"skills":[]}','chat');`);
db.prepare('INSERT INTO agent_task_contracts(run_id,contract_json) VALUES (?,?)').run('run', JSON.stringify(taskContract));
await writeFile(join(outputDir, 'source.txt'), '工具组原生子代理已读取源文件');
const requests = [];
let reads = 0;
const call = (name, args, id) => ({id, type: 'function', function: {name, arguments: JSON.stringify(args)}});
const model = new ChatOpenAI({model: 'groups-fixture', apiKey: 'fixture-only', streaming: false, maxRetries: 0,
  configuration: {baseURL: 'http://groups-fixture.invalid/v1', fetch: async (_url, init) => {
    const body = JSON.parse(String(init.body));
    const text = body.messages.filter(message => message.role === 'user').map(message => message.content).join('\n');
    const child = text.startsWith('child:');
    const count = body.messages.filter(message => message.role === 'tool').length;
    let message;
    if (child) message = count === 0
      ? {tool_calls: [call('read_file', {file_path: '/workspace/source.txt'}, 'source-read')]}
      : {content: 'Source verified.'};
    else if (count === 0) message = {tool_calls: [call('select_tools', {group: 'list', query: 'task'}, 'parent-list')]};
    else if (count === 1) {
      const reply = body.messages.find(item => item.role === 'tool' && item.tool_call_id === 'parent-list');
      const list = JSON.parse(reply.content);
      assert.equal(list.selectionChanged, false);
      assert.equal(list.referenceOnly, true);
      const group = list.groups.find(group => group.tools.some(tool => tool.name === 'task'));
      assert.equal(group.group, 'delegate');
      assert.ok(!body.tools.some(tool => tool.function.name === 'task'), 'listing alone does not expose task');
      message = {tool_calls: [call('select_tools', {group: group.group}, 'parent-select')]};
    } else if (count === 2) message = {tool_calls: [call('task', {subagent_type: 'general-purpose',
      description: 'child:read /workspace/source.txt and return the source.'}, 'delegate-read')]};
    else message = {content: 'Complete.'};
    const visible = body.tools.map(item => item.function.name);
    for (const item of message.tool_calls ?? []) assert.ok(visible.includes(item.function.name), `${item.function.name}: ${visible}`);
    assert.ok(visible.length <= 13);
    requests.push({child, count, visible, body});
    return Response.json({id: `fixture-${requests.length}`, object: 'chat.completion', created: 0, model: body.model,
      choices: [{index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: {role: 'assistant', content: null, ...message}}],
      usage: {prompt_tokens: 20, completion_tokens: 5, total_tokens: 25}});
  }}});
const manifest = api.compileRunCapabilityManifest({mode: 'chat', workflowHint: null, deleteFileApprovalMode: 'default',
  mcpApprovalMode: 'default', mcpServers: [], skills: [], requestedCapabilities: {mcpServers: [], skills: []}}).manifest;
const limits = {policyVersion: 1, contextWindowTokens: 128000, maxOutputTokens: 1000};
const ledger = new api.RunUsageLedger(db);
const observer = new api.RunUsageObserver(ledger, 'run', limits, 'pending');
const counter = api.createContextTokenCounter({modelId: 'groups-fixture', providerType: 'openai_compatible', baseUrl: 'http://groups-fixture.invalid'});
const profile = await api.deriveContextCapacityProfile({contextWindowTokens: 128000, counter, systemPrompt: 'Root', tools: []});
const backend = {lsInfo: async () => [], downloadFiles: async () => [], read: async path => {
  assert.equal(path, '/workspace/source.txt');
  reads++;
  return {content: await readFile(join(outputDir, 'source.txt'), 'utf8'), startLine: 1, endLine: 1, totalLines: 1};
}, write: async () => assert.fail('readonly child must not write'), edit: async () => assert.fail('readonly child must not edit')};
try {
  const {agent, revision} = api.buildDeepAgent({snapshot: {runId: 'run', threadId: 'thread', mode: 'run',
    model: {providerId: 'fixture', modelId: 'groups-fixture'}, modelConfig: limits, capabilityManifest: manifest,
    workspace: null, workspaceIdentity: null, researchProjectId: null, taskContract, runOrigin: 'chat'},
    usageLedger: ledger, usageObserver: observer, model, systemPrompt: 'Read the source through general-purpose task.', backend,
    store: new InMemoryStore(), memorySources: [], skillSources: [], subagents: [], tools: [], checkpointer: new MemorySaver(),
    toolEffectStore: new api.AgentToolEffectStore(db), contextCompaction: {artifactStore: new api.ContextArtifactStore(db),
      capacityProfile: profile, usageObserver: observer, tokenCounter: counter, emitEvent() {},
      sessionHistory: {recordPreCompactionFlush() {assert.fail('unexpected compaction');}}}});
  observer.setRevision(revision);
  const result = await agent.invoke({messages: [new HumanMessage('Root fixture')]}, {configurable: {thread_id: 'thread'}, recursionLimit: 60});
  assert.equal(result.messages.at(-1).content, 'Complete.');
  assert.equal(result.rocToolGroup.group, 'delegate');
  assert.equal(result.rocToolGroup.callSequence, 1);
  const task = result.messages.find(message => ToolMessage.isInstance(message) && message.name === 'task');
  assert.ok(task);
  assert.notEqual(task.status, 'error');
  assert.match(task.content, /Source verified\./u);
  assert.equal(typeof task.artifact.checkpoint_ns, 'string');
  assert.equal(reads, 1);
  assert.deepEqual(requests.filter(request => !request.child).map(request => request.visible), [
    ['read_file', 'ls', 'glob', 'grep', 'select_tools'], ['read_file', 'ls', 'glob', 'grep', 'select_tools'],
    ['read_file', 'ls', 'glob', 'grep', 'select_tools', 'task'], ['read_file', 'ls', 'glob', 'grep', 'select_tools', 'task']]);
  assert.deepEqual(requests.filter(request => request.child).map(request => request.visible), [
    ['read_file', 'ls', 'glob', 'grep', 'select_tools'], ['read_file', 'ls', 'glob', 'grep', 'select_tools']]);
  const rows = db.prepare('SELECT kind,envelope_json FROM agent_calls ORDER BY created_at,call_id').all()
    .map(row => ({...row, envelope: JSON.parse(row.envelope_json)}));
  const modelRows = rows.filter(row => row.kind === 'model');
  assert.equal(modelRows.length, 6);
  assert.ok(modelRows.every(row => row.envelope.toolDiscovery.mode === 'groups'));
  assert.ok(modelRows.every(row => row.envelope.toolDiscovery.visibleCount === row.envelope.visibleTools.length));
  // Match all frames, including repeated schemas and the independently metered child.
  const wireFingerprints = requests.map(request => JSON.stringify(request.body.tools.map(tool => ({
    name: tool.function.name, schemaHash: hash(tool.function.parameters)
  })))).sort();
  const ledgerFingerprints = modelRows.map(row => JSON.stringify(row.envelope.visibleTools.map(({name, schemaHash}) => ({
    name, schemaHash
  })))).sort();
  assert.deepEqual(ledgerFingerprints, wireFingerprints);
  assert.ok(modelRows.some(row => row.envelope.visibleTools.some(tool =>
    typeof tool.catalogSchemaHash === 'string' && tool.catalogSchemaHash !== tool.schemaHash)));

  const children = modelRows.filter(row => row.envelope.toolDiscovery.roleReceipt);
  assert.equal(children.length, 2);
  assert.ok(children.every(row => row.envelope.toolDiscovery.roleReceipt.role === 'general-purpose'));
  await writeFile(join(outputDir, 'result.json'), `${JSON.stringify({status: 'passed', reads, networkRequests: 0,
    rootState: result.rocToolGroup, requests, rows, checks: ['production-builder', 'browse-before-activation', 'native-task-child', 'first-turn-child-read', 'actual-provider-declarations',
      'readonly-backend-source', 'parent-child-group-isolation', 'persisted-usage-and-role-receipts', 'provider-schema-fingerprints']}, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({status: 'passed', outputDir, reads, modelCalls: modelRows.length})}\n`);
} finally {
  await writeFile(join(outputDir, 'transport.json'), JSON.stringify({requests, reads}, null, 2));
  db.close();
}
