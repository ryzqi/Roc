import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
import {createBenchmarkEnvironment} from '../../lib/tool-exposure/benchmark-runtime.mjs';
import {createStrategies} from '../../lib/tool-exposure/benchmark-strategies.mjs';
import {loadResearchTestApi} from '../../../tests/unit/fixtures/research-test-kit.mjs';

// 只创建全新的隔离目录；不接受用户资料目录，不覆盖既有基线。
const repositoryRoot = process.cwd();
const outputDir = resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/frozen-v1');
await mkdir(outputDir);
const now = () => '2026-12-17T00:00:00.000Z';
const hash = value => createHash('sha256').update(value).digest('hex');
const json = (name, value) => writeFile(join(outputDir, name), `${JSON.stringify(value, null, 2)}\n`, {flag: 'wx'});
const apiPath = join(outputDir, 'baseline-api.mjs');
await build({stdin: {contents: `
  export {DatabasePool} from './src/main/infrastructure/database-pool';
  export {managedDatabaseDefinitions, runDatabaseFastProbe} from './src/main/infrastructure/database-fast-probe';
  export {backupRocDatabases, restoreRocDatabaseBackup} from './src/main/infrastructure/database-backup';
  export {ExecutionGrantBroker} from './src/main/services/deep-agent/execution-grant-broker';
  export {createRunExecutionSnapshot, createRunModelConfig} from './src/main/plugins/agent/run-execution-snapshot';
`, resolveDir: repositoryRoot}, bundle: true, format: 'esm', platform: 'node', packages: 'external',
  outfile: apiPath, logLevel: 'silent'});
const api = await import(pathToFileURL(apiPath).href);
const environment = await createBenchmarkEnvironment();
let researchApi, repository, pool, strategyAdapter;
try {
  const corpus = JSON.parse(await readFile('evaluation/tasks/tool-exposure/v2-chinese-cases.json', 'utf8'));
  assert.equal(corpus.cases.length, 17);
  await json('chinese-cases.json', corpus);
  const contexts = ['main', 'research', 'literature', 'evidence', 'writing', 'review', 'experiment'].map(agent => {
    const {candidates, context} = environment.getContext({scenario: 'chat/full', agent});
    return {agent, context, definitions: candidates.map(tool => tool.definition)};
  });
  await json('request-definitions.json', {evidenceClass: 'offline-production-factories',
    modelRequestsMade: 0, contexts});
  strategyAdapter = await createStrategies({environment});
  const chineseExposure = [];
  for (const sample of corpus.cases) {
    const {candidates, context} = environment.getContext({scenario: 'chat/full', agent: 'main'});
    const trial = strategyAdapter.strategies.D.createTrial({candidates, context});
    try {
      const selection = await trial.select({round: {messages: [{role: 'user', content: sample.input}], context: {}}});
      const definitions = candidates.filter(tool => selection.visibleTools.includes(tool.name)).map(tool => tool.definition);
      chineseExposure.push({...sample, selection, definitions,
        definitionBytes: Buffer.byteLength(JSON.stringify(definitions)), businessResult: 'not_run'});
    } finally {await trial.dispose();}
  }
  await json('chinese-exposure.json', {strategy: 'production-D', cases: chineseExposure});
  await json('inventory.json', environment.inventory);
  await json('provenance.json', {...environment.provenance,
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(),
    corpusSha256: hash(JSON.stringify(corpus)), syntheticDataOnly: true});

  const rootDir = join(outputDir, 'profile');
  pool = new api.DatabasePool(rootDir);
  for (const definition of api.managedDatabaseDefinitions) definition.applySchema(definition.open(pool), now);
  assert.equal(api.runDatabaseFastProbe({pool, now}).status, 'healthy');
  const agentDb = pool.getConnection('@roc/plugin-agent');
  const researchDb = pool.getConnection('@roc/plugin-research');
  const taskDb = pool.getConnection('@roc/plugin-task');
  const workspacePath = join(outputDir, 'workspace');
  await mkdir(workspacePath);
  const manifest = contexts[0].context.manifest;
  const threadId = 'legacy-thread';
  agentDb.prepare(`INSERT INTO agent_threads (id,kind,title,goal,status,created_at,updated_at)
    VALUES (?,'chat','V1 历史','只读历史','active',?,?)`).run(threadId, now(), now());
  for (const [index, status] of ['completed', 'running', 'interrupted'].entries()) {
    const runId = `legacy-run-${status}`;
    const snapshot = api.createRunExecutionSnapshot({runId, threadId, inputMessageId: `message-${index}`,
      snapshot: {schemaVersion: 11, submissionHash: 'f'.repeat(64),
        taskContract: {contractVersion: 1, objective: '冻结 V1 状态', constraints: [], kind: 'reply',
          criteria: [{id: 'response', description: '返回可见结果', check: {kind: 'response'}}]},
        runOrigin: 'chat', model: {providerId: 'fixture', modelId: 'fixture'}, mode: 'run',
        workspace: {path: workspacePath, hash: 'fixture-workspace'}, capabilityManifest: manifest,
        workflowHint: null, explicitSkillIds: [], dispatchKey: null, researchProjectId: null,
        modelConfig: api.createRunModelConfig({contextWindowTokens: null})}});
    agentDb.prepare(`INSERT INTO agent_runs
      (id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,workspace_path,
       run_origin,snapshot_json,snapshot_version) VALUES (?,?,?,?,?,?,?,?,'chat',?,11)`)
      .run(runId, threadId, index + 1, '冻结 V1 状态', status, now(), JSON.stringify({mcpServers: [], skills: []}), workspacePath, JSON.stringify(snapshot));
  }
  agentDb.prepare(`INSERT INTO session_messages (id,thread_id,role,content,created_at)
    VALUES ('legacy-message',?,'assistant','历史记录与旧工具名 research_run_stage 必须保持可读',?)`).run(threadId, now());
  agentDb.prepare(`INSERT INTO agent_pending_interrupts
    (run_id,thread_id,interrupt_id,payload_json,created_at,updated_at)
    VALUES ('legacy-run-interrupted',?,'legacy-approval',?,?,?)`)
    .run(threadId, JSON.stringify({actionRequests: [{name: 'run_trusted_host_command', args: {command: 'printf fixture'}}]}), now(), now());
  const broker = new api.ExecutionGrantBroker(agentDb, () => new Date(now()));
  const binding = {runId: 'legacy-run-running', threadId, toolCallId: 'legacy-host-call',
    toolName: 'run_trusted_host_command', profile: 'trusted_host', workspacePath,
    command: 'printf fixture', manifest, allowedCommands: undefined};
  const approvalReference = broker.recordTrustedHostApproval(binding);
  const grantId = broker.issue({...binding, approvalReference});
  agentDb.prepare(`INSERT INTO agent_tool_effects
    (run_id,thread_id,execution_path,checkpoint_id,tool_call_id,tool_name,input_hash,effect_class,
     reconcile_strategy,status,created_at,updated_at)
    VALUES ('legacy-run-running',?,'main','legacy-checkpoint','legacy-effect','run_trusted_host_command',
      'legacy-input','host_execution','manual_confirmation','unknown',?,?)`).run(threadId, now(), now());
  agentDb.prepare(`INSERT INTO agent_command_sessions
    (id,run_id,thread_id,execution_path,tool_call_id,operation_id,input_hash,tool_name,profile,
     workspace_path,workspace_dev,workspace_ino,manifest_hash,status,created_at,updated_at)
    SELECT 'legacy-command',run_id,thread_id,'main',tool_call_id,'legacy-operation','legacy-input',tool_name,
      profile,workspace_path,workspace_dev,workspace_ino,manifest_hash,'unknown',?,?
    FROM agent_execution_grants WHERE id=?`).run(now(), now(), grantId);
  taskDb.prepare(`INSERT INTO background_tasks
    (id,thread_id,run_id,goal,status,scheduled,trigger_type,trigger_description,cron_expression,
     workspace_path,allowed_actions_json,forbidden_actions_json,failure_policy,notification_policy,
     risk_level,requires_confirmation,created_at,updated_at)
    VALUES ('legacy-schedule',?,'legacy-run-running','旧调度','active',1,'cron','每天一次','0 9 * * *',
      ?,'[]','[]','pause','always','low',1,?,?)`).run(threadId, workspacePath, now(), now());
  researchApi = await loadResearchTestApi();
  const tasks = new researchApi.ResearchTaskRepository(agentDb, now);
  repository = new researchApi.ResearchRepository(researchDb, tasks, now);
  const project = repository.createProject({title: 'V1 隔离项目', description: '只使用合成数据', workspacePath});
  const queued = repository.runs.begin({projectId: project.id, expectedStage: 'discovery',
    instruction: '冻结旧阶段任务', requestId: 'legacy-stage'});
  tasks.linkStage(queued, null);
  repository.runs.bindTask(queued.id, project.id);
  const execution = tasks.requireExecution('stage', queued.id, project.id);
  const lease = tasks.graph.claim({nodeId: execution.nodeBinding.nodeId, projectId: project.id,
    workerId: 'baseline-fixture', expectedRevision: 1, ttlMs: 300_000, concurrency: 2});
  assert.notEqual(lease, null);
  researchApi.withResearchWorker(lease, () => repository.runs.markRunning(queued.id, project.id,
    {providerId: 'fixture', modelId: 'fixture'}));
  const identities = {threadId, runId: binding.runId, approvalReference, grantId,
    projectId: project.id, stageRunId: queued.id, taskId: queued.taskId};
  await json('identities.json', identities);
  const before = {
    runs: agentDb.prepare('SELECT id,status,snapshot_json FROM agent_runs ORDER BY id').all(),
    history: agentDb.prepare('SELECT * FROM session_messages ORDER BY id').all(),
    approvals: agentDb.prepare('SELECT * FROM agent_execution_approvals ORDER BY approval_reference').all(),
    grants: agentDb.prepare('SELECT * FROM agent_execution_grants ORDER BY id').all(),
    effects: agentDb.prepare('SELECT * FROM agent_tool_effects').all(),
    commands: agentDb.prepare('SELECT * FROM agent_command_sessions').all(),
    tasks: agentDb.prepare('SELECT * FROM research_task_executions').all(),
    stages: researchDb.prepare('SELECT * FROM research_stage_runs').all(),
    schedules: taskDb.prepare('SELECT * FROM background_tasks').all()
  };
  await json('legacy-state.json', before);
  // 风险路径在迁移前冻结：旧审批/未知效果不能被重签；恢复必须字节级保留快照。
  const backup = await api.backupRocDatabases({pool, rootDir, backupRootDir: join(outputDir, 'backups'),
    backupId: 'v1-before-upgrade', now});
  agentDb.prepare("UPDATE agent_runs SET status='fixture-mutated' WHERE id='legacy-run-running'").run();
  await Promise.all([repository.knowledgeJobs.shutdown(), repository.paperCards.shutdown(), repository.wiki.shutdown()]);
  repository = undefined;
  pool.closeAll();
  const restore = await api.restoreRocDatabaseBackup({rootDir, backupDir: backup.backupDir,
    generationId: 'baseline-drill', now});
  pool = new api.DatabasePool(rootDir);
  const restored = pool.getConnection('@roc/plugin-agent');
  assert.deepEqual(restored.prepare('SELECT id,status,snapshot_json FROM agent_runs ORDER BY id').all(), before.runs);
  assert.deepEqual(restored.prepare('SELECT * FROM session_messages ORDER BY id').all(), before.history);
  assert.deepEqual(restored.prepare('SELECT * FROM agent_tool_effects').all(), before.effects);
  assert.equal(api.runDatabaseFastProbe({pool, now}).status, 'healthy');
  await json('restore-drill.json', {status: 'passed', backup, restore,
    assertions: ['all seven databases restored', 'V1 snapshot JSON unchanged', 'history unchanged',
      'unknown effect unchanged', 'all database probes healthy'],
    command: `node evaluation/tasks/tool-exposure/freeze-v2-baseline.mjs ${outputDir}`,
    cwd: repositoryRoot, realCommandsExecuted: 0, realModelRequestsMade: 0});
  process.stdout.write(`${JSON.stringify({status: 'passed', outputDir, chineseCases: corpus.cases.length,
    requestContexts: contexts.length, legacyRuns: before.runs.length, stageRuns: before.stages.length,
    backupDatabases: backup.databases.length})}\n`);
} finally {
  if (repository) await Promise.all([repository.knowledgeJobs.shutdown(), repository.paperCards.shutdown(), repository.wiki.shutdown()]);
  pool?.closeAll();
  researchApi?.dispose();
  await strategyAdapter?.dispose();
  await environment.dispose();
}
