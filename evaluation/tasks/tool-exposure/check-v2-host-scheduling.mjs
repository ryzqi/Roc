import assert from 'node:assert/strict';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const root = process.cwd();
const directory = resolve(process.argv[2]);
assert.ok(!existsSync(join(directory, 'result.json')), '使用独立 E2E 目录');
mkdirSync(directory, {recursive: true});
const outfile = join(directory, 'api.mjs');
await build({stdin: {contents: `
  export {DatabasePool} from './src/main/infrastructure/database-pool';
  export {applyAgentDatabaseSchema, applyTaskDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {migrateDatabasesOnStartup} from './src/main/infrastructure/database-migrations';
  export {createTaskPlugin} from './src/main/plugins/task';
  export {AgentTaskHistoryContract} from './src/main/plugins/agent/agent-task-history-contract';
  export {executeIpcRequest} from './src/main/ipc/ipc-common';
  export {ipcChannels} from './src/shared/ipc';
`, resolveDir: root}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const profile = join(directory, 'profile');
await api.migrateDatabasesOnStartup(profile);
const pool = new api.DatabasePool(profile);
const db = pool.getConnection('@roc/plugin-task');
const agentDb = pool.getConnection('@roc/plugin-agent');
api.applyTaskDatabaseSchema(db);
api.applyAgentDatabaseSchema(agentDb);
const capabilities = new Map(), events = [], checks = [];
const plugin = api.createTaskPlugin({agentTaskHistory: new api.AgentTaskHistoryContract(agentDb)});
const context = {database: {getConnection: () => db}, logger: {warn() {}},
  eventBus: {subscribe: () => () => {}, publish: async event => events.push(event)},
  capabilities: {register: (_id, descriptor, handler) => capabilities.set(descriptor.name, {descriptor, handler}),
    invoke: async () => {throw new Error('E2E 不允许自动发起模型作业');}}};
const invoke = async (name, input) => {
  assert.ok(capabilities.has(name), `实际宿主接线: ${name}`);
  const {descriptor, handler} = capabilities.get(name);
  return descriptor.outputSchema.parse(await handler(descriptor.inputSchema.parse(input)));
};
const request = {goal: '宿主确认后的任务', trigger: {type: 'manual', description: '由人发起'},
  workspacePath: join(directory, 'workspace'), allowedActions: ['read_file'], forbiddenActions: [],
  failurePolicy: 'pause_and_report', notificationPolicy: 'failures_and_confirmations', enabledCapabilities: null};
mkdirSync(request.workspacePath);
const count = () => db.prepare('SELECT count(*) AS total FROM background_tasks').get().total;
try {
  await plugin.initialize(context);
  const preview = await invoke('task.background.previewCreation', request);
  assert.equal(count(), 0, '未确认/放弃预览不得建任务');
  assert.equal(preview.goal, request.goal);
  assert.equal(preview.workspacePath, request.workspacePath);
  assert.ok(preview.previewId && Date.parse(preview.expiresAt) > Date.now());
  checks.push('host-preview-real-facts-no-task-before-commit');
  const task = await invoke('task.background.commitCreation', {previewId: preview.previewId});
  assert.equal(task.goal, preview.goal);
  assert.equal(task.workspacePath, preview.workspacePath);
  assert.equal(count(), 1);
  assert.equal(agentDb.prepare('SELECT goal FROM agent_threads WHERE id=?').get(task.threadId).goal, task.goal);
  assert.ok(events.some(event => event.payload.kind === 'task_created' && event.payload.taskId === task.id));
  checks.push('commit-bound-preview-real-db-history-and-push');
  await assert.rejects(invoke('task.background.commitCreation', {previewId: preview.previewId}), /preview.*unavailable/);
  assert.equal(count(), 1);
  checks.push('consumed-preview-cannot-create-twice');
  const stale = await invoke('task.background.previewCreation', request);
  const now = Date.now;
  Date.now = () => Date.parse(stale.expiresAt) + 1;
  try {await assert.rejects(invoke('task.background.commitCreation', {previewId: stale.previewId}), /preview.*expired/);}
  finally {Date.now = now;}
  assert.equal(count(), 1);
  checks.push('expired-preview-no-create-or-replay');
  const forged = await invoke('task.background.previewCreation', request);
  await assert.rejects(invoke('task.background.commitCreation', {previewId: forged.previewId, goal: '替换目标'}), /Unrecognized key/);
  assert.equal(count(), 1);
  checks.push('renderer-cannot-replace-accepted-preview-input');
  assert.equal((await invoke('task.background.pause', {id: task.id})).status, 'paused');
  assert.equal((await invoke('task.background.resume', {id: task.id})).status, 'running');
  assert.equal((await invoke('task.background.cancel', {id: task.id})).status, 'cancelled');
  assert.equal((await invoke('task.background.list', {}))[0].id, task.id);
  checks.push('host-read-pause-resume-cancel-real-state');
  await plugin.shutdown();
  const restarted = api.createTaskPlugin({agentTaskHistory: new api.AgentTaskHistoryContract(agentDb)});
  await restarted.initialize(context);
  try {
    await assert.rejects(invoke('task.background.commitCreation', {previewId: forged.previewId}), /preview.*unavailable/);
    assert.equal(count(), 1);
    assert.equal((await invoke('task.background.list', {}))[0].status, 'cancelled');
  } finally {await restarted.shutdown();}
  checks.push('restart-preserves-task-and-requires-new-preview');
  assert.ok(api.ipcChannels.tasksPreviewCreation && api.ipcChannels.tasksCommitCreation, '生成 IPC 必须接线');
  writeFileSync(join(directory, 'receipts.json'), JSON.stringify({preview, task, events}, null, 2));
  writeFileSync(join(directory, 'result.json'), JSON.stringify({status: 'passed', checks,
    command: `node evaluation/tasks/tool-exposure/check-v2-host-scheduling.mjs ${process.argv[2]}`, cwd: root,
    limitations: ['未触发外部模型作业；UI 放弃与单次提交另由 renderer E2E 验证。']}, null, 2));
  console.log(JSON.stringify({status: 'passed', checks: checks.length, directory}));
} finally {await plugin.shutdown(); pool.closeAll();}
