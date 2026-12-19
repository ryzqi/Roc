import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import Database from 'better-sqlite3';
import {build} from 'esbuild';

const directory = resolve(process.argv[2]);
assert.ok(!existsSync(join(directory, 'result.json')), '每次 E2E 使用独立目录');
mkdirSync(directory, {recursive: true});
const outfile = join(directory, 'api.mjs');
await build({stdin: {contents: `
  export {createRuntimeToolsPlugin} from './src/main/plugins/runtime-tools';
  export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
  export {createRunExecutionSnapshot, createRunModelConfig} from './src/main/plugins/agent/run-execution-snapshot';
  export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {ExecutionGrantBroker} from './src/main/services/deep-agent/execution-grant-broker';
  export {CommandSessions, awaitCommandSessionsForRun} from './src/main/services/deep-agent/command-sessions';
  export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
  export {drainToolEffectExecutions} from './src/main/services/deep-agent/tool-effect-execution-scope';
  export {createRocCommandTool} from './src/main/services/deep-agent/command-tool';
  export {createPreparedToolEffectMiddleware, createToolAdmissionMiddleware} from './src/main/services/deep-agent/prepared-tool-effect';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const db = new Database(join(directory, 'agent.sqlite'));
api.applyAgentDatabaseSchema(db);
db.prepare("INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at) VALUES ('thread','chat','Stop','Stop','active','now','now')").run();
db.prepare("INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json) VALUES ('run','thread',1,'Stop','running','now','{}')").run();
const workspace = join(directory, 'workspace'); mkdirSync(workspace);
const workspacePath = realpathSync(workspace), identity = statSync(workspacePath);
const manifest = api.compileRunCapabilityManifest({mode: 'chat', workflowHint: null, mcpServers: [], skills: [],
  requestedCapabilities: {mcpServers: [], skills: []}, deleteFileApprovalMode: 'default', mcpApprovalMode: 'default'}).manifest;
const snapshot = api.createRunExecutionSnapshot({runId: 'run', threadId: 'thread', inputMessageId: 'input', snapshot: {
  schemaVersion: 11, submissionHash: 'f'.repeat(64), runOrigin: 'chat', model: {providerId: 'fixture', modelId: 'fixture'},
  mode: 'run', workspace: {path: workspacePath, hash: 'workspace'}, capabilityManifest: manifest,
  workflowHint: null, explicitSkillIds: [], dispatchKey: null, researchProjectId: null,
  modelConfig: api.createRunModelConfig({contextWindowTokens: null}),
  taskContract: {contractVersion: 1, objective: 'Verify host stop', constraints: [], kind: 'reply',
    criteria: [{id: 'response', description: 'Return actual results', check: {kind: 'response'}}]}
}});
db.prepare("UPDATE agent_runs SET workspace_path=?,run_origin='chat',snapshot_json=?,snapshot_version=? WHERE id='run'")
  .run(workspacePath, JSON.stringify(snapshot), snapshot.schemaVersion);
const broker = new api.ExecutionGrantBroker(db), effects = new api.AgentToolEffectStore(db);
const controller = new AbortController(), capabilities = new Map(), checks = [];
const plugin = api.createRuntimeToolsPlugin({rootDir: join(directory, 'runtime'), workspacePath,
  executionGrantBroker: broker, searchPlatform: {registerAcademicSearch() {}}});
await plugin.initialize({capabilities: {register(_id, descriptor, handler) {capabilities.set(descriptor.name, {descriptor, handler});}}});
const owner = {runId: 'run', threadId: 'thread', executionPath: 'main', manifestHash: manifest.manifestHash,
  workspacePath, workspaceDev: String(identity.dev), workspaceIno: String(identity.ino)};
const manager = new api.CommandSessions({owner, executionPath: () => 'main', manifest,
  sessions: broker.commandSessions, effects, signal: controller.signal});
let dispatched = 0;
const adapter = {executeAgentCommand: input => manager.start({...input, prepare: async () => {
  const binding = {...input, runId: 'run', threadId: 'thread', workspacePath, manifest, toolName: 'execute'};
  const grantId = broker.issue(binding);
  return async signal => {
    dispatched++;
    const {handler, descriptor} = capabilities.get('shell.executeAgent');
    const actual = descriptor.outputSchema.parse(await handler({grantId, binding, signal}));
    return {command: actual.command, cwd: actual.cwd, exitCode: actual.exitCode,
      output: [actual.stdout, actual.stderr].filter(Boolean).join('\n'), usedRtk: actual.usedRtk};
  };
}})};
const prepared = api.createPreparedToolEffectMiddleware();
const admission = api.createToolAdmissionMiddleware({runId: 'run', maxConcurrent: 1, manifest,
  workspacePath, workspaceHash: 'workspace', workspaceIdentity: snapshot.workspaceIdentity,
  researchProjectId: null, toolEffectStore: effects});
const tool = api.createRocCommandTool(adapter, 'isolated_write');
const invoke = call => prepared.wrapToolCall({toolCall: call, runtime: {signal: controller.signal}},
  request => admission.wrapToolCall(request, () => tool.invoke(call)));
try {
  const completed = await invoke({id: 'normal', name: 'execute', type: 'tool_call', args: {command: 'printf command-completed'}});
  const normal = JSON.parse(completed.content);
  assert.equal(normal.state, 'completed');
  assert.equal(normal.result.exitCode, 0);
  assert.equal(normal.result.output, 'command-completed');
  checks.push('model-command-awaits-actual-completion-without-polling');
  const command = "printf '%s' $$ | tee running.pid; sleep 30";
  const pending = invoke({id: 'long', name: 'execute', type: 'tool_call', args: {command}});
  const pidFile = join(workspacePath, 'running.pid');
  for (let n = 0; !existsSync(pidFile) && n < 300; n++) await delay(20);
  assert.ok(existsSync(pidFile), '真实隔离子进程必须启动');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  const live = db.prepare("SELECT * FROM agent_command_sessions WHERE tool_call_id='long'").get();
  assert.equal(live.status, 'running');
  controller.abort(new Error('user_run_stop'));
  const stopped = JSON.parse((await pending).content);
  assert.equal(stopped.state, 'unknown', '有副作用的中止不得伪装完成/自动重放');
  assert.equal(stopped.effectOutcome, 'unknown');
  await assert.rejects(api.awaitCommandSessionsForRun(broker.commandSessions, 'run'), /agent_tool_effect_reconciliation_required/);
  assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
  assert.equal(dispatched, 2);
  checks.push('host-run-abort-stops-original-process-and-fences-effects');
  const restart = new api.CommandSessions({owner, executionPath: () => 'main', manifest,
    sessions: broker.commandSessions, effects, signal: new AbortController().signal});
  const receipt = await restart.read({sessionId: stopped.sessionId, wait: true});
  assert.equal(receipt.state, 'unknown');
  assert.equal(dispatched, 2);
  checks.push('restart-reads-persisted-unknown-without-dispatch');
  writeFileSync(join(directory, 'receipts.json'), JSON.stringify({normal, live, stopped, receipt}, null, 2));
  writeFileSync(join(directory, 'result.json'), JSON.stringify({status: 'passed', checks, dispatched,
    command: `node evaluation/tasks/tool-exposure/check-v2-command-host-stop.mjs ${process.argv[2]}`, cwd: process.cwd(),
    limitations: ['Run 停止使用生产 AbortSignal 与真实 macOS 沙箱子进程；不是完整聊天 UI 自动化。']}, null, 2));
  console.log(JSON.stringify({status: 'passed', checks: checks.length, directory}));
} finally {controller.abort(); await api.drainToolEffectExecutions(effects, 'run'); await plugin.shutdown?.(); db.close();}
