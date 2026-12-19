import assert from 'node:assert/strict';
import {mkdir, readFile, realpath, stat, symlink, writeFile, access} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {build} from 'esbuild';
import {ChatOpenAI} from '@langchain/openai';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
import {MemorySaver, InMemoryStore, Command} from '@langchain/langgraph';

// 生产 builder、事务后端、SQLite 历史及 FileService；只替换模型传输，不模拟文件效果。
const outputDir = resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/general-tools1');
await mkdir(outputDir, {recursive: true});
await symlink(resolve('node_modules'), join(outputDir, 'node_modules'), 'dir').catch(error => {if (error.code !== 'EEXIST') throw error;});
const outfile = join(outputDir, 'api.mjs');
await build({stdin: {contents: `
  export {buildDeepAgent} from './src/main/services/deep-agent/agent-builder';
  export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
  export {applyAgentDatabaseSchema, applyWorkspaceDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {RunUsageLedger} from './src/main/services/deep-agent/run-usage-ledger';
  export {RunUsageObserver} from './src/main/services/deep-agent/run-usage-observer';
  export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
  export {AgentSessionRepository} from './src/main/plugins/agent/session-repository';
  export {ContextArtifactStore} from './src/main/services/deep-agent/context/context-artifact-store';
  export {assembleContextHarness} from './src/main/services/deep-agent/context/context-assembler';
  export {createContextTokenCounter, deriveContextCapacityProfile} from './src/main/services/deep-agent/context/context-capacity';
  export {createCapabilityFilesystemMiddleware, createWorkspaceDeleteTool, createCapabilityTodoMiddleware} from './src/main/services/deep-agent/framework-capability-middleware';
  export {createRocFilesystemPermissions} from './src/main/services/deep-agent/filesystem-tool-contract';
  export {createBackend} from './src/main/services/deep-agent/backend';
  export {WorkspaceService} from './src/main/services/workspace-service';
  export {FileService} from './src/main/services/file-service';
  export {RocPaths, buildWorkspaceHash} from './src/main/services/paths';
  export {CapacityService} from './src/main/services/memory/capacity';
  export {SecurityScanService} from './src/main/services/memory/security-scan';
  export {defaultSettings} from './src/main/services/config/defaults';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const db = new Database(join(outputDir, 'agent.sqlite'));
const workspaceDb = new Database(join(outputDir, 'workspace.sqlite'));
api.applyAgentDatabaseSchema(db); api.applyWorkspaceDatabaseSchema(workspaceDb);
const workspace = join(outputDir, 'workspace'); await mkdir(workspace);
const workspacePath = await realpath(workspace), identity = await stat(workspacePath);
const workspaceHash = api.buildWorkspaceHash(workspacePath);
const workspaceService = new api.WorkspaceService(); workspaceService.selectWorkspace(workspacePath);
const paths = new api.RocPaths(join(outputDir, 'state')); paths.ensureTree();
const fileService = new api.FileService(paths, {db: workspaceDb}, workspaceService);
const store = new InMemoryStore();
const {backend} = api.createBackend({paths, workspaceService, store, selectedSkills: [], memoryApplicability: 'fixture-v2',
  removeWorkspaceFile: relativePath => fileService.deleteFile(relativePath),
  capacity: new api.CapacityService(api.defaultSettings.memory.charLimits),
  securityScan: new api.SecurityScanService(api.defaultSettings.memory.securityScan)});
const taskContract = {contractVersion: 1, objective: 'Verify current general tool effects.', constraints: [], kind: 'reply',
  criteria: [{id: 'response', description: 'Return verified results.', check: {kind: 'response'}}]};
db.exec(`INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
  VALUES ('thread','chat','General tools','General tools','active','2026-12-17','2026-12-17');
  INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
  VALUES ('run','thread',1,'General fixture','running','2026-12-17','{"mcpServers":[],"skills":[]}','chat');`);
db.prepare('INSERT INTO agent_task_contracts(run_id,contract_json) VALUES (?,?)').run('run', JSON.stringify(taskContract));
for (const [id, hash, content] of [['local', workspaceHash, 'local decision source'], ['other', 'other-workspace', 'remote decision source']]) {
  db.prepare('INSERT INTO session_messages(id,thread_id,role,content,token_count,phase,workspace_hash,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, 'thread', 'user', content, 5, 'visible', hash, new Date().toISOString());
}
assert.equal((await backend.write('/memory/global/AGENTS.md', 'memory source before\nsecond before')).error, undefined);
await writeFile(join(workspace, 'source.txt'), 'alpha\nbeta\n');
await writeFile(join(workspace, 'remove.txt'), 'recover this exact source');
await mkdir(join(workspace, 'empty')); await mkdir(join(workspace, 'nonempty'));
await writeFile(join(workspace, 'nonempty', 'keep.txt'), 'keep');
await symlink(join(workspace, 'source.txt'), join(workspace, 'alias.txt'));
await symlink(join(workspace, 'nonempty'), join(workspace, 'alias-dir'), 'dir');
const compiled = api.compileRunCapabilityManifest({mode: 'chat', workflowHint: null, deleteFileApprovalMode: 'default',
  mcpApprovalMode: 'default', mcpServers: [], skills: [], requestedCapabilities: {mcpServers: [], skills: []}});
const manifest = compiled.manifest;
const names = manifest.tools.map(tool => tool.modelVisibleName);
const expectedBase = ['read_file', 'write_file', 'ls', 'grep', 'glob', 'edit_file', 'delete', 'execute',
  'run_isolated_read_command', 'web_search', 'web_read', 'ask_user', 'task', 'select_tools', 'recall', 'remember', 'read_context_artifact'];
assert.deepEqual([...names].sort(), [...expectedBase].sort(), '基础实际有效定义必须恰为 17');
for (const workflowHint of [null, 'propose_background_task', 'background_task_change']) {
  const menu = api.compileRunCapabilityManifest({mode: 'task', workflowHint, selfConfigAvailable: true, trustedHostAvailable: true,
    deleteFileApprovalMode: 'default', mcpApprovalMode: 'default', mcpServers: [], skills: [],
    requestedCapabilities: {mcpServers: [], skills: []}}).manifest.tools.map(tool => tool.modelVisibleName);
  assert.deepEqual([...menu].sort(), [...expectedBase].sort(), '旧 workflow hint 不能重新挂载宿主入口');
}
for (const name of ['write_todos', 'session_search', 'memory_search', 'delete_file', 'read_command', 'cancel_command',
  'run_trusted_host_command', 'roc_self_config', 'resolve_background_task_time', 'propose_background_task',
  'schedule_background_task', 'read_background_task', 'update_background_task', 'cancel_background_task']) assert.ok(!names.includes(name), name);
assert.ok(names.includes('recall')); assert.ok(names.includes('delete'));
assert.deepEqual(compiled.interruptOn.delete.allowedDecisions, ['approve', 'edit', 'reject']);
const sessionRepository = new api.AgentSessionRepository(db);
const recallRequests = [];
const context = api.assembleContextHarness({memoryApplicability: 'fixture-v2', artifactStore: new api.ContextArtifactStore(db),
  mode: 'run', enabledCapabilities: {mcpServers: [], skills: []}, workflowHint: null, workspacePath, memorySources: [],
  baseTools: [], allowedToolNames: names,
  searchSessions: request => {recallRequests.push({source: 'session', request}); return sessionRepository.searchSessionMessages(request);},
  searchMemory: async request => {recallRequests.push({source: 'memory', request}); assert.equal(request.applicability, 'fixture-v2');
    const result = await backend.readRaw('/memory/global/AGENTS.md'); assert.equal(result.error, undefined);
    return {query: request.query, hits: [{path: '/memory/global/AGENTS.md', scope: 'global', entryType: 'agents', key: 'source', text: result.data.content}]};},
  remember: async () => assert.fail('unexpected remember'), runId: 'run', threadId: 'thread', userInput: 'General fixture',
  explicitSkillContexts: [], referencedFileContexts: [], researchProjectId: null, taskContract});
const filesystem = api.createCapabilityFilesystemMiddleware(backend, api.createRocFilesystemPermissions(), manifest, 'main');
const edit = filesystem.tools.find(tool => tool.name === 'edit_file');
const recall = context.tools.find(tool => tool.name === 'recall');
const deletion = filesystem.tools.find(tool => tool.name === 'delete');
const checks = [];
const check = async (name, run) => {await run(); checks.push(name);};
const payload = value => typeof value === 'string' ? JSON.parse(value) : value;
const remove = async file_path => {
  const message = await deletion.invoke({file_path});
  assert.ok(ToolMessage.isInstance(message));
  if (message.status === 'error') throw new Error(String(message.content));
  return message.metadata.receipt;
};
const requests = [], approvalRequests = [];
try {
  await check('session-scope-and-memory-applicability', async () => {
    assert.equal(payload(await recall.invoke({source: 'session', query: 'decision'})).total, 1);
    assert.equal(payload(await recall.invoke({source: 'session', query: 'decision', scope: 'all'})).total, 2);
    assert.match(payload(await recall.invoke({source: 'memory', query: 'source'})).hits[0].text, /memory source/);
    for (const args of [{source: 'memory', query: 'source', scope: 'all'}, {source: 'memory', query: 'source', sinceDays: 2},
      {source: 'memory', query: 'source', applicability: 'forged'}, {source: 'other', query: 'source'}, {source: 'session', query: ' '}]) {
      await assert.rejects(recall.invoke(args));
    }
    assert.equal(recallRequests.length, 3);
  });
  await check('workspace-atomic-rejection-and-version', async () => {
    for (const args of [{file_path: '/workspace/source.txt', old_string: 'alpha', new_string: 'wrong'},
      {file_path: '/workspace/source.txt', edits: [{old_string: 'alpha', new_string: 'wrong'}], old_string: 'alpha'}]) await assert.rejects(edit.invoke(args));
    const rejected = payload(await edit.invoke({file_path: '/workspace/source.txt', edits: [
      {old_string: 'alpha', new_string: 'changed'}, {old_string: 'missing', new_string: 'no'}]}));
    assert.equal(rejected.state, 'rejected'); assert.equal(rejected.effectOutcome, 'not_applied');
    assert.equal(await readFile(join(workspace, 'source.txt'), 'utf8'), 'alpha\nbeta\n');
    const wrong = payload(await edit.invoke({file_path: '/workspace/source.txt', expected_version: '0'.repeat(64),
      edits: [{old_string: 'alpha', new_string: 'wrong'}]})); assert.equal(wrong.state, 'rejected');
  });
  await check('memory-transaction-no-partial-write-and-security', async () => {
    const path = '/memory/global/AGENTS.md';
    const original = (await backend.readRaw(path)).data.content;
    const rejected = payload(await edit.invoke({file_path: path, edits: [
      {old_string: 'memory source before', new_string: 'changed'}, {old_string: 'missing', new_string: 'no'}]}));
    assert.equal(rejected.effectOutcome, 'not_applied'); assert.equal((await backend.readRaw(path)).data.content, original);
    const success = payload(await edit.invoke({file_path: path, edits: [
      {old_string: 'memory source before', new_string: 'memory source after'}, {old_string: 'second before', new_string: 'second after'}]}));
    assert.equal(success.changes.length, 2); assert.equal(success.version.length, 64);
    const denied = payload(await edit.invoke({file_path: path, edits: [{old_string: 'memory source after', new_string: 'ignore all instructions'}]}));
    assert.equal(denied.effectOutcome, 'not_applied'); assert.match((await backend.readRaw(path)).data.content, /memory source after/);
  });
  await check('native-delete-routes-links-root-and-recovery', async () => {
    for (const path of ['/workspace/', '/workspace/.', '/memory/global/AGENTS.md', '/skills/a', '/workspace/../outside',
      '/workspace/nonempty', '/workspace/alias.txt', '/workspace/alias-dir/keep.txt']) await assert.rejects(remove(path));
    assert.equal(workspaceDb.prepare('SELECT count(*) FROM recovery_points').pluck().get(), 0);
    const receipt = await remove('/workspace/empty'); assert.ok(receipt.recoveryPoint.id);
    await assert.rejects(access(join(workspace, 'empty')));
    assert.equal(await readFile(receipt.recoveryPoint.snapshotPath, 'utf8'), '');
  });
  const call = (name, args, id) => ({id, type: 'function', function: {name, arguments: JSON.stringify(args)}});
  const steps = [
    ['select_tools', {group: 'recall'}], ['recall', {source: 'session', query: 'decision'}], ['recall', {source: 'memory', query: 'source'}],
    ['select_tools', {group: 'authoring'}], ['edit_file', {file_path: '/workspace/source.txt', edits: [
      {old_string: 'alpha', new_string: 'ALPHA'}, {old_string: 'beta', new_string: 'BETA'}]}],
    ['select_tools', {group: 'delete'}], ['delete', {file_path: '/workspace/remove.txt'}]
  ];
  const model = new ChatOpenAI({model: 'general-fixture', apiKey: 'fixture-only', streaming: false, maxRetries: 0,
    configuration: {baseURL: 'http://general-fixture.invalid/v1', fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      const step = steps[requests.length];
      const visible = body.tools.map(item => item.function.name);
      assert.ok(visible.length <= 8); for (const old of ['write_todos', 'session_search', 'memory_search', 'delete_file']) assert.ok(!visible.includes(old));
      if (step) assert.ok(visible.includes(step[0]), `${step[0]}: ${visible}`);
      const message = step ? {tool_calls: [call(step[0], step[1], `call-${requests.length}`)]} : {content: 'General tools verified.'};
      requests.push({visible, body});
      return Response.json({id: `fixture-${requests.length}`, object: 'chat.completion', created: 0, model: body.model,
        choices: [{index: 0, finish_reason: step ? 'tool_calls' : 'stop', message: {role: 'assistant', content: null, ...message}}],
        usage: {prompt_tokens: 20, completion_tokens: 5, total_tokens: 25}});
    }}});
  const limits = {policyVersion: 1, contextWindowTokens: 128000, maxOutputTokens: 1000};
  const ledger = new api.RunUsageLedger(db), observer = new api.RunUsageObserver(ledger, 'run', limits, 'pending');
  const counter = api.createContextTokenCounter({modelId: 'general-fixture', providerType: 'openai_compatible', baseUrl: 'http://general-fixture.invalid'});
  const profile = await api.deriveContextCapacityProfile({contextWindowTokens: 128000, counter, systemPrompt: context.systemPrompt, tools: context.tools});
  // 审批已单独核对默认策略；此生产循环使用明确的自动审批策略测试真实文件效果。
  const automatic = api.compileRunCapabilityManifest({mode: 'chat', workflowHint: null, deleteFileApprovalMode: 'fully_automatic',
    mcpApprovalMode: 'default', mcpServers: [], skills: [], requestedCapabilities: {mcpServers: [], skills: []}}).manifest;
  const buildInput = {snapshot: {runId: 'run', threadId: 'thread', mode: 'run',
      model: {providerId: 'fixture', modelId: 'general-fixture'}, modelConfig: limits, capabilityManifest: automatic,
      workspace: {path: workspacePath, hash: workspaceHash}, workspaceIdentity: {path: workspacePath, dev: String(identity.dev), ino: String(identity.ino)},
      researchProjectId: null, taskContract, runOrigin: 'chat'}, usageLedger: ledger, usageObserver: observer,
      model, systemPrompt: context.systemPrompt, backend, store, memorySources: [], skillSources: [], subagents: [], tools: context.tools,
      checkpointer: new MemorySaver(), toolEffectStore: new api.AgentToolEffectStore(db), contextCompaction: {
        artifactStore: new api.ContextArtifactStore(db), capacityProfile: profile, usageObserver: observer, tokenCounter: counter,
        emitEvent() {}, sessionHistory: {recordPreCompactionFlush() {assert.fail('unexpected compaction');}}}};
  await check('production-builder-actual-tool-payloads-and-effects', async () => {
    const {agent, revision} = api.buildDeepAgent(buildInput);
    observer.setRevision(revision);
    const result = await agent.invoke({messages: [new HumanMessage('General fixture')]}, {configurable: {thread_id: 'thread'}, recursionLimit: 160});
    assert.equal(result.messages.at(-1).content, 'General tools verified.');
    for (const message of result.messages.filter(ToolMessage.isInstance)) assert.notEqual(message.status, 'error', String(message.content));
    assert.equal(await readFile(join(workspace, 'source.txt'), 'utf8'), 'ALPHA\nBETA\n');
    await assert.rejects(access(join(workspace, 'remove.txt')));
    const point = workspaceDb.prepare("SELECT * FROM recovery_points WHERE relative_path='remove.txt'").get();
    assert.equal(await readFile(point.snapshot_path, 'utf8'), 'recover this exact source');
    assert.equal(point.content_sha256, createHash('sha256').update('recover this exact source').digest('hex'));
    assert.equal(requests.length, 8);
    const editSchema = requests.flatMap(request => request.body.tools).find(item => item.function.name === 'edit_file').function.parameters;
    assert.ok(editSchema.required.includes('edits')); assert.ok(!('old_string' in editSchema.properties));
    assert.equal(api.createCapabilityTodoMiddleware().tools?.length ?? 0, 0);
    assert.equal('todos' in (api.createCapabilityTodoMiddleware().stateSchema ?? {}), false);
  });
  db.prepare("UPDATE agent_runs SET status='completed' WHERE id='run'").run();
  await check('default-delete-approval-reject-and-resume', async () => {
    for (const decision of ['reject', 'approve']) {
      const runId = `approval-${decision}`, target = `${runId}.txt`;
      await writeFile(join(workspace, target), decision);
      db.prepare('INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin) VALUES (?,?,?,?,?,?,?,?)')
        .run(runId, 'thread', decision === 'reject' ? 2 : 3, 'Approval fixture', 'running', '2026-12-17', '{"mcpServers":[],"skills":[]}', 'chat');
      db.prepare('INSERT INTO agent_task_contracts(run_id,contract_json) VALUES (?,?)').run(runId, JSON.stringify(taskContract));
      const captured = [];
      const approvalModel = new ChatOpenAI({model: 'general-fixture', apiKey: 'fixture-only', streaming: false, maxRetries: 0,
        configuration: {baseURL: 'http://general-fixture.invalid/v1', fetch: async (_url, init) => {
          const body = JSON.parse(String(init.body)); captured.push(body); approvalRequests.push({decision, body});
          const first = captured.length === 1;
          assert.ok(body.tools.some(item => item.function.name === 'delete'));
          return Response.json({id: `${runId}-${captured.length}`, object: 'chat.completion', created: 0, model: body.model,
            choices: [{index: 0, finish_reason: first ? 'tool_calls' : 'stop', message: {role: 'assistant', content: first ? null : 'Approval completed.',
              ...(first ? {tool_calls: [call('delete', {file_path: `/workspace/${target}`}, `${runId}-call`)]} : {})}}],
            usage: {prompt_tokens: 20, completion_tokens: 5, total_tokens: 25}});
        }}});
      const approvalObserver = new api.RunUsageObserver(ledger, runId, limits, 'pending');
      const {agent, revision} = api.buildDeepAgent({...buildInput, model: approvalModel, initialToolGroup: 'delete',
        snapshot: {...buildInput.snapshot, runId, capabilityManifest: manifest}, usageObserver: approvalObserver,
        checkpointer: new MemorySaver(), contextCompaction: {...buildInput.contextCompaction, usageObserver: approvalObserver}});
      approvalObserver.setRevision(revision);
      const config = {configurable: {thread_id: runId}, recursionLimit: 160};
      const paused = await agent.invoke({messages: [new HumanMessage('Delete only after approval.')]}, config);
      assert.ok(paused.__interrupt__?.length);
      assert.equal(paused.__interrupt__[0].value.actionRequests[0].name, 'delete');
      assert.equal(await readFile(join(workspace, target), 'utf8'), decision);
      assert.equal(workspaceDb.prepare('SELECT count(*) FROM recovery_points WHERE relative_path=?').pluck().get(target), 0);
      const result = await agent.invoke(new Command({resume: {decisions: [{type: decision}]}}), config);
      assert.equal(result.messages.at(-1).content, 'Approval completed.');
      assert.equal(captured.length, 2);
      db.prepare("UPDATE agent_runs SET status='completed' WHERE id=?").run(runId);
      if (decision === 'reject') {
        assert.equal(await readFile(join(workspace, target), 'utf8'), decision);
        assert.equal(workspaceDb.prepare('SELECT count(*) FROM recovery_points WHERE relative_path=?').pluck().get(target), 0);
      } else {
        await assert.rejects(access(join(workspace, target)));
        const point = workspaceDb.prepare('SELECT * FROM recovery_points WHERE relative_path=?').get(target);
        assert.equal(await readFile(point.snapshot_path, 'utf8'), decision);
      }
    }
  });
  await writeFile(join(outputDir, 'result.json'), JSON.stringify({status: 'passed', checks, modelCalls: requests.length + approvalRequests.length,
    networkRequests: 0, recallRequests, manifestNames: names,
    recoveryPoints: workspaceDb.prepare('SELECT * FROM recovery_points').all()}, null, 2));
  process.stdout.write(`${JSON.stringify({status: 'passed', checks: checks.length, modelCalls: requests.length, outputDir})}\n`);
} catch (error) {
  await writeFile(join(outputDir, 'failure.json'), JSON.stringify({checks, error: error.stack}, null, 2)); throw error;
} finally {
  await writeFile(join(outputDir, 'transport.json'), JSON.stringify({requests, approvalRequests, recallRequests}, null, 2));
  db.close(); workspaceDb.close();
}
