import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {loadResearchTestApi} from '../../../tests/unit/fixtures/research-test-kit.mjs';

// 先固定失效路径：旧快照/许可/审批不能执行；历史和未知回执不改写；
// 新 Run、Stage 显式协议 2 可用；错误版本与缺失工具版本在边界拒绝。
// 只恢复批次 0 的合成备份，不连接真实 profile，不启动命令或联网作业。
const baselineDir = resolve(process.argv[2]);
const outputDir = resolve(process.argv[3]);
await mkdir(outputDir);
const json = (name, value) => writeFile(join(outputDir, name), JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
const outfile = join(outputDir, 'upgrade-api.mjs');
await build({stdin: {contents: `
  export {DatabasePool} from './src/main/infrastructure/database-pool';
  export {restoreRocDatabaseBackup} from './src/main/infrastructure/database-backup';
  export {migrateDatabasesOnStartup} from './src/main/infrastructure/database-migrations';
  export {ExecutionGrantBroker, assertReviewSearchOwner} from './src/main/services/deep-agent/execution-grant-broker';
  export {AgentSessionRepository} from './src/main/plugins/agent/session-repository';
  export {projectDeepAgentInterrupts, normalizeChatInterruptPayload} from './src/main/plugins/agent/interrupt-projection';
  export {BackgroundTaskRepository} from './src/main/plugins/task/background-task-repository';
  export {ScheduledOccurrenceRepository} from './src/main/plugins/task/scheduled-occurrence-repository';
  export {createRunExecutionSnapshot, parseRunExecutionSnapshot} from './src/main/plugins/agent/run-execution-snapshot';
  export {compileRunCapabilityManifest, bindMcpToolContracts} from './src/main/plugins/agent/run-capability-manifest';
  export {createMcpToolContract} from './src/main/plugins/mcp/mcp-tool-contract';
  export {createEffectiveToolPolicy} from './src/main/services/deep-agent/model-tool-exposure';
  export {createToolProtocolMiddleware} from './src/main/services/deep-agent/tool-protocol';
  export {getResearchStageRoleProfile, stageRoleToolNames} from './src/main/plugins/research/role-profiles';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node',
format: 'esm', logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const rootDir = join(outputDir, 'profile');
await mkdir(join(rootDir, 'data'), {recursive: true});
// 旧存储用冻结的匹配发行版恢复，再由当前启动迁移创建 V2 空许可表。
const baselineApi = await import(pathToFileURL(join(baselineDir, 'baseline-api.mjs')).href);
const restore = await baselineApi.restoreRocDatabaseBackup({rootDir, backupDir: join(baselineDir, 'backups/v1-before-upgrade'),
  generationId: 'v2-boundary', now: () => '2026-12-17T00:00:00.000Z'});
const identities = JSON.parse(await readFile(join(baselineDir, 'identities.json'), 'utf8'));
const stageRequest = {projectId: identities.projectId, expectedStage: 'discovery', instruction: '授权边界验证', requestId: 'grant-boundary'};
const sourceDb = new Database(join(rootDir, 'data/plugins/@roc/plugin-agent.db'));
try {
  sourceDb.prepare(`INSERT INTO agent_research_dispatch_grants
    (id,run_id,thread_id,project_id,request_hash,manifest_hash,state,created_at,expires_at,tool_name)
    VALUES (?,?,?,?,?,?,'issued',?,?,'research_run_stage')`).run('legacy-stage-dispatch', identities.runId,
      identities.threadId, identities.projectId, 'legacy-request-hash', 'legacy-manifest-hash',
      '2026-12-17T00:00:00.000Z', '2026-12-17T00:30:00.000Z');
} finally { sourceDb.close(); }
await api.migrateDatabasesOnStartup(rootDir);
const pool = new api.DatabasePool(rootDir);
let research, researchApi;
try {
  const db = pool.getConnection('@roc/plugin-agent');
  const legacyRows = db.prepare('SELECT id,snapshot_json FROM agent_runs ORDER BY id').all();
  const raw = legacyRows.find(row => row.id === identities.runId).snapshot_json;
  const legacy = JSON.parse(raw);
  assert.throws(() => api.parseRunExecutionSnapshot(legacy), /run_tool_protocol_unsupported/u);
  const {runId: _runId, threadId: _threadId, inputMessageId: _inputMessageId, workspaceIdentity: _workspaceIdentity,
    nodeBinding: _nodeBinding, origin: _origin, frozenInputs: _frozenInputs, ...seed} = legacy;
  const current = api.createRunExecutionSnapshot({runId: 'new-v2-run', threadId: 'new-v2-thread', inputMessageId: legacy.inputMessageId, snapshot: {...seed, researchProjectId: identities.projectId}});
  assert.equal(current.toolProtocolVersion, 2);
  api.parseRunExecutionSnapshot(current);
  for (const toolProtocolVersion of [1, 3, null]) {
    assert.throws(() => api.parseRunExecutionSnapshot({...current, toolProtocolVersion}), /run_tool_protocol_unsupported/u);
  }
  const retiredChatNames = ['research_overview', 'research_stage_runs', 'research_get_literature_import',
    'research_get_literature_processing', 'research_check_draft_grounding', 'research_review_writing_impact',
    'research_wiki_read', 'research_wiki_read_section', 'research_wiki_search_entities', 'research_wiki_search_facts', 'research_wiki_search_relations'];
  const retiredStageNames = ['read_source_migrations', 'read_source_replacements', 'check_draft_grounding', 'review_writing_impact'];
  const retiredNames = [...retiredChatNames, ...retiredStageNames];
  const stageNames = ['discovery', 'retrieval', 'reading', 'ideation', 'planning', 'experiment', 'figure', 'writing', 'review', 'revision', 'export']
    .flatMap(stage => api.stageRoleToolNames(api.getResearchStageRoleProfile(stage)));
  for (const name of retiredNames) {
    assert.ok(!current.capabilityManifest.tools.some(tool => tool.modelVisibleName === name), name);
    assert.ok(!stageNames.includes(name), name);
  }
  const mcpServer = {id: 'namespace-fixture', name: '隔离 MCP', enabled: true, riskLevel: 'medium', transport: 'http', status: 'ready',
    tools: retiredChatNames.length, url: 'https://example.test/mcp', allowedTools: retiredChatNames};
  const mcpManifest = api.compileRunCapabilityManifest({mode: 'chat', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [mcpServer], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [mcpServer.id], skills: []}}).manifest;
  for (const tool of mcpManifest.tools.filter(tool => tool.provenance.kind === 'mcp')) {
    assert.match(tool.modelVisibleName, /^mcp_[a-f0-9]{24}$/u);
    assert.ok(!retiredNames.includes(tool.modelVisibleName));
  }
  const contracts = retiredChatNames.map(remoteToolName => api.createMcpToolContract({serverId: mcpServer.id,
    remoteToolName, runtimeToolName: `${mcpServer.id}_${remoteToolName}`, transport: 'http', inputSchema: {type: 'object'}, description: '独立远端工具'}));
  const boundMcp = api.bindMcpToolContracts(mcpManifest, contracts);
  assert.equal(boundMcp.tools.filter(tool => tool.provenance.kind === 'mcp').length, retiredChatNames.length);
  const mcpRuntimeTools = contracts.map(contract => ({name: boundMcp.tools.find(tool =>
    tool.canonicalIdentity === `mcp:${contract.serverId}:${contract.remoteToolName}`).modelVisibleName,
    description: '独立远端工具', schema: {type: 'object'}, metadata: {mcpContract: contract}}));
  const mcpPolicy = api.createEffectiveToolPolicy(boundMcp, 'main', 'chat');
  mcpPolicy.bindRuntimeTools(mcpRuntimeTools);
  assert.throws(() => api.bindMcpToolContracts(mcpManifest, contracts.map((contract, index) => index === 0 ? {...contract, serverId: 'foreign'} : contract)), {code: 'mcp_tool_contract_missing'});
  assert.throws(() => api.bindMcpToolContracts(mcpManifest, contracts.map((contract, index) => index === 0 ? {...contract, runtimeToolName: 'forged'} : contract)), /mcp_tool_contract_runtime_name_invalid/u);
  const guard = api.createToolProtocolMiddleware({policy: api.createEffectiveToolPolicy(boundMcp, 'main', 'chat'),
    boundToolNames: boundMcp.tools.map(tool => tool.modelVisibleName)});
  let retiredExecutions = 0;
  for (const name of retiredNames) {
    const call = {id: name, name, args: {}};
    const rejected = await guard.wrapToolCall({toolCall: call}, async () => {retiredExecutions++; throw new Error('retired_execution_reached');});
    assert.equal(rejected.status, 'error');
    assert.match(rejected.content, /is not an available tool/u);
    await assert.rejects(() => guard.wrapToolCall({tool: {name}, toolCall: call},
      async () => {retiredExecutions++; throw new Error('retired_execution_reached');}), /agent_capability_manifest_tool_not_authorized/u);
  }
  assert.equal(retiredExecutions, 0);
  const withoutVersion = structuredClone(current);
  delete withoutVersion.capabilityManifest.tools[0].toolVersion;
  assert.throws(() => api.parseRunExecutionSnapshot(withoutVersion));
  // 批次 0 的合成 fixture 写了 {}；真实历史 mapper 要求两个数组。
  // 只补全恢复副本的非执行显示字段，快照、审批、许可及效果原始数据均保持不变。
  const fixtureCapabilityRepairs = db.prepare(`UPDATE agent_runs SET enabled_capabilities_json=?
    WHERE enabled_capabilities_json='{}'`).run(JSON.stringify({mcpServers: [], skills: []})).changes;
  const sessions = new api.AgentSessionRepository(db);
  for (const row of legacyRows) {
    assert.equal(sessions.getRun(row.id).id, row.id);
    assert.throws(() => sessions.getRunExecutionSnapshot(row.id), /run_tool_protocol_unsupported/u);
  }
  assert.match(db.prepare('SELECT content FROM session_messages').pluck().get(), /历史记录/u);
  let streamsOpened = 0;
  await assert.rejects(() => sessions.dispatchResume({runId: 'legacy-run-interrupted', interruptId: 'legacy-approval',
    audit: {type: 'approval_decision', payload: {interruptId: 'legacy-approval', decisions: [{type: 'approve'}]}},
    openStream: async () => {streamsOpened++;}}), /run_tool_protocol_unsupported/u);
  assert.equal(streamsOpened, 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM agent_pending_interrupts').pluck().get(), 1);
  const gateApproval = {actionRequests: [{name: 'research_approve_gate', args: {projectId: identities.projectId}}],
    reviewConfigs: [{actionName: 'research_approve_gate', allowedDecisions: ['approve', 'reject', 'revise']}]};
  const projected = api.projectDeepAgentInterrupts([{interruptId: 'v2-gate', payload: gateApproval}])[0];
  assert.equal(projected.payload.request.toolProtocolVersion, 2);
  assert.equal(projected.payload.request.operation, 'research.gate.review');
  assert.deepEqual(projected.payload.request.reviewConfigs[0].allowedDecisions, ['approve', 'reject', 'revise']);
  assert.equal(api.normalizeChatInterruptPayload(gateApproval).request.toolProtocolVersion, undefined);
  for (const [name, operation] of [['update_background_task', 'background.task.update'], ['cancel_background_task', 'background.task.cancel']]) {
    const result = api.projectDeepAgentInterrupts([{interruptId: name, payload: {actionRequests: [{name, args: {taskId: 'bound-task'}}],
      reviewConfigs: [{actionName: name, allowedDecisions: ['approve', 'reject']}]}}])[0];
    assert.equal(result.payload.request.toolProtocolVersion, 2);
    assert.equal(result.payload.request.operation, operation);
  }
  const taskDb = pool.getConnection('@roc/plugin-task');
  const backgroundTasks = new api.BackgroundTaskRepository(taskDb);
  const occurrences = new api.ScheduledOccurrenceRepository(taskDb, backgroundTasks, {findRunStatus: () => 'running'});
  const taskRequest = {goal: '检查当前工作区', trigger: {type: 'once', description: '指定时间', nextRunAt: '2026-12-17T00:00:00.000Z'},
    workspacePath: legacy.workspace.path, allowedActions: [], forbiddenActions: [], failurePolicy: 'pause', notificationPolicy: 'always'};
  const newSchedule = backgroundTasks.create(taskRequest);
  const claim = occurrences.claimDue({taskId: newSchedule.id, claimOwner: 'v2-fixture', now: '2026-12-17T00:00:00.000Z'});
  assert.equal(claim.request.toolProtocolVersion, 2);
  const oldOccurrenceRequests = [];
  for (const status of ['pending', 'claimed']) {
    const oldTask = backgroundTasks.create({...taskRequest, trigger: {...taskRequest.trigger, nextRunAt: '2026-12-18T00:00:00.000Z'}});
    const oldRequest = {...claim.request, threadId: oldTask.threadId};
    delete oldRequest.toolProtocolVersion;
    const occurrenceKey = `old-${status}`;
    taskDb.prepare(`INSERT INTO scheduled_occurrences
      (occurrence_key,background_task_id,task_revision,scheduled_at,status,dispatch_key,request_json,created_at,attempt)
      VALUES (?,?,1,?,?,?,?,'2026-12-17T00:00:00.000Z',0)`).run(occurrenceKey, oldTask.id,
        '2026-12-17T00:00:00.000Z', status, `old-dispatch-${status}`, JSON.stringify(oldRequest));
    oldOccurrenceRequests.push({occurrenceKey, request: JSON.stringify(oldRequest), task: oldTask, status});
  }
  assert.equal(occurrences.reconcile({now: '2026-12-17T00:00:00.000Z'}).length, 2);
  for (const old of oldOccurrenceRequests) {
    const row = taskDb.prepare('SELECT * FROM scheduled_occurrences WHERE occurrence_key=?').get(old.occurrenceKey);
    assert.equal(row.request_json, old.request);
    assert.equal(row.dispatch_key, `old-dispatch-${old.status}`);
    assert.equal(row.status, old.status === 'claimed' ? 'unknown' : 'skipped');
    assert.equal(row.reason, 'tool_protocol_upgrade_required');
    const task = backgroundTasks.require(old.task.id);
    assert.equal(task.status, 'paused');
    assert.equal(task.goal, old.task.goal);
    assert.equal(task.nextRunAt, old.task.nextRunAt);
    assert.equal(task.cronExpression, old.task.cronExpression);
    assert.equal(occurrences.claimDue({taskId: task.id, claimOwner: 'no-replay', now: '2026-12-17T00:00:00.000Z'}), null);
  }
  assert.equal(occurrences.reconcile({now: '2026-12-17T00:00:00.000Z'}).length, 0);
  const broker = new api.ExecutionGrantBroker(db, () => new Date('2026-12-17T00:00:00.000Z'));
  const binding = {runId: identities.runId, threadId: identities.threadId, toolCallId: 'legacy-host-call',
    toolName: 'run_trusted_host_command', profile: 'trusted_host', workspacePath: legacy.workspace.path,
    command: 'printf fixture', manifest: legacy.capabilityManifest, allowedCommands: undefined};
  assert.throws(() => broker.issue({...binding, approvalReference: identities.approvalReference}), /snapshot_invalid/u);
  assert.equal(db.prepare('SELECT status FROM agent_execution_grants WHERE id=?').pluck().get(identities.grantId), 'issued');
  assert.throws(() => broker.consumeResearchDispatch('legacy-stage-dispatch', stageRequest), /research_dispatch_grant_unavailable/u);
  assert.equal(db.prepare('SELECT state FROM agent_research_dispatch_grants WHERE id=?').pluck().get('legacy-stage-dispatch'), 'issued');
  assert.equal(db.prepare('SELECT COUNT(*) FROM agent_operation_grants').pluck().get(), 0);
  const template = db.prepare('SELECT * FROM agent_runs WHERE id=?').get(identities.runId);
  const threadTemplate = db.prepare('SELECT * FROM agent_threads WHERE id=?').get(identities.threadId);
  const newThread = {...threadTemplate, id: current.threadId, research_project_id: identities.projectId};
  const threadColumns = Object.keys(newThread);
  db.prepare(`INSERT INTO agent_threads (${threadColumns.join(',')}) VALUES (${threadColumns.map(() => '?').join(',')})`).run(...Object.values(newThread));
  const newRun = {...template, id: current.runId, thread_id: current.threadId, status: 'running', snapshot_json: JSON.stringify(current)};
  const columns = Object.keys(newRun);
  db.prepare(`INSERT INTO agent_runs (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(newRun));
  const dispatchInput = {runId: current.runId, threadId: current.threadId, manifest: current.capabilityManifest, request: stageRequest};
  assert.throws(() => broker.issueResearchDispatch({...dispatchInput, manifest: {...current.capabilityManifest, tools: []}}), /research_dispatch_capability_denied/u);
  const operationGrant = broker.issueResearchDispatch(dispatchInput);
  const operationRow = db.prepare('SELECT * FROM agent_operation_grants WHERE id=?').get(operationGrant);
  assert.equal(operationRow.operation, 'stage.start');
  assert.equal(operationRow.tool_protocol_version, 2);
  assert.equal(operationRow.actor_id, current.runId);
  assert.throws(() => broker.consumeResearchDispatch(operationGrant, {...stageRequest, projectId: 'different-project'}), /research_dispatch_request_mismatch/u);
  const consumed = broker.consumeResearchDispatch(operationGrant, stageRequest);
  assert.equal(consumed.runId, current.runId);
  assert.throws(() => broker.consumeResearchDispatch(operationGrant, stageRequest), /research_dispatch_grant_unavailable/u);
  const expiring = broker.issueResearchDispatch({...dispatchInput, request: {...stageRequest, requestId: 'expire-grant'}});
  const expiredBroker = new api.ExecutionGrantBroker(db, () => new Date('2026-12-17T00:01:00.000Z'));
  assert.throws(() => expiredBroker.consumeResearchDispatch(expiring, {...stageRequest, requestId: 'expire-grant'}), /research_dispatch_grant_expired/u);
  assert.equal(db.prepare('SELECT state FROM agent_operation_grants WHERE id=?').pluck().get(expiring), 'expired');
  const reviewRequest = {projectId: identities.projectId, requestId: 'review-grant', versionId: 'frozen-protocol',
    expectedFreezeHash: 'a'.repeat(64), databaseIndex: 0, queryIndex: 0, retryOf: null, expectedRetrySnapshotHash: null};
  const reviewGrant = broker.issueReviewSearchDispatch({...dispatchInput, request: reviewRequest});
  assert.equal(db.prepare('SELECT operation FROM agent_operation_grants WHERE id=?').pluck().get(reviewGrant), 'review.search.start');
  assert.throws(() => broker.consumeResearchDispatch(reviewGrant, stageRequest), /research_dispatch_request_mismatch/u);
  assert.equal(broker.consumeReviewSearchDispatch(reviewGrant, reviewRequest).operation, 'review.search.start');
  const ownerInput = {runId: current.runId, threadId: current.threadId, projectId: identities.projectId,
    manifest: current.capabilityManifest, operation: 'review.search.get'};
  const owner = broker.authorizeReviewSearchOwner(ownerInput);
  assert.equal(owner.toolProtocolVersion, 2);
  assert.equal(owner.operation, 'review.search.get');
  api.assertReviewSearchOwner(owner, 'review.search.get');
  assert.throws(() => api.assertReviewSearchOwner(owner, 'review.search.cancel'), /research_review_owner_operation_mismatch/u);
  assert.throws(() => api.assertReviewSearchOwner({...owner}), /research_review_owner_untrusted/u);
  assert.throws(() => broker.authorizeReviewSearchOwner({...ownerInput, projectId: 'different-project'}), /research_dispatch_parent_binding_invalid/u);
  const revokedGrant = broker.issueResearchDispatch({...dispatchInput, request: {...stageRequest, requestId: 'revoke-grant'}});
  broker.revokePendingRunGrants(current.runId);
  assert.equal(db.prepare('SELECT state FROM agent_operation_grants WHERE id=?').pluck().get(revokedGrant), 'revoked');
  assert.throws(() => broker.consumeResearchDispatch(revokedGrant, {...stageRequest, requestId: 'revoke-grant'}), /research_dispatch_grant_unavailable/u);
  const restartGrant = broker.issueResearchDispatch({...dispatchInput, request: {...stageRequest, requestId: 'restart-grant'}});
  broker.reconcileStartupState();
  assert.equal(db.prepare('SELECT state FROM agent_operation_grants WHERE id=?').pluck().get(restartGrant), 'revoked');
  assert.equal(db.prepare('SELECT state FROM agent_research_dispatch_grants WHERE id=?').pluck().get('legacy-stage-dispatch'), 'issued');
  assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
  assert.equal(db.prepare('SELECT status FROM agent_command_sessions').pluck().get(), 'unknown');
  assert.equal(pool.getConnection('@roc/plugin-task').prepare('SELECT cron_expression FROM background_tasks').pluck().get(), '0 9 * * *');

  researchApi = await loadResearchTestApi();
  const researchDb = pool.getConnection('@roc/plugin-research');
  const oldStageJson = researchDb.prepare('SELECT snapshot_json FROM research_stage_runs WHERE id=?').pluck().get(identities.stageRunId);
  research = new researchApi.ResearchRepository(researchDb, new researchApi.ResearchTaskRepository(db, () => '2026-12-17T00:00:00.000Z'), () => '2026-12-17T00:00:00.000Z');
  const historical = research.runs.get(identities.stageRunId, identities.projectId);
  assert.equal(historical.executionSnapshot, null);
  assert.equal(historical.instruction, JSON.parse(oldStageJson).instruction);
  assert.ok(research.tasks.recoveryIssues(historical.taskId, historical.projectId).includes('historical_execution_not_resumable'));
  assert.throws(() => research.runs.getContext(historical.id), /historical_execution_not_resumable/u);
  assert.throws(() => research.runs.bindTask(historical.id, historical.projectId), /snapshot_invalid/u);
  research.runs.reconcileTaskLinks();
  assert.equal(researchDb.prepare('SELECT snapshot_json FROM research_stage_runs WHERE id=?').pluck().get(historical.id), oldStageJson);
  const newWorkspace = join(outputDir, 'new-workspace');
  await mkdir(newWorkspace);
  const project = research.createProject({title: '协议 2 新项目', description: '隔离升级验证', workspacePath: newWorkspace});
  const stage = research.runs.begin({projectId: project.id, expectedStage: 'discovery', instruction: '新协议阶段', requestId: 'new-v2-stage'});
  assert.equal(stage.executionSnapshot.toolProtocolVersion, 2);
  assert.equal(research.tasks.requireExecution('stage', stage.id, project.id).toolProtocolVersion, 2);
  assert.equal(research.runs.getContext(stage.id).project.id, project.id);
  assert.deepEqual(db.prepare('SELECT id,snapshot_json FROM agent_runs WHERE id != ? ORDER BY id').all(current.runId), legacyRows);
  await json('result.json', {status: 'passed', restore, checks: ['new-run-protocol', 'wrong-protocol-rejected',
    'missing-tool-version-rejected', 'legacy-history-readable', 'legacy-resume-zero-streams', 'legacy-grants-rejected',
    'operation-grant-boundary', 'one-use-project-expiry-permission', 'legacy-grants-not-converted',
    'review-search-owner-operation', 'grant-cancellation-startup-revocation', 'legacy-approval-not-resumable',
    'new-approval-protocol-operation', 'legacy-schedule-pending-skipped-claimed-unknown', 'schedule-definition-dedupe-preserved',
    'retired-15-names-unregistered-and-zero-executions', 'mcp-namespace-server-remote-runtime-binding',
    'unknown-effects-preserved', 'schedule-preserved', 'legacy-stage-read-only', 'new-stage-protocol', 'snapshot-bytes-preserved'],
    legacyRuns: legacyRows.length, streamsOpened, fixtureCapabilityRepairs, retiredExecutions, retiredNames, liveCommands: 0, networkRequests: 0});
  process.stdout.write(JSON.stringify({status: 'passed', outputDir, legacyRuns: legacyRows.length, streamsOpened}) + '\n');
} finally {
  if (research) await Promise.all([research.knowledgeJobs.shutdown(), research.paperCards.shutdown(), research.wiki.shutdown()]);
  pool.closeAll();
  researchApi?.dispose();
}
