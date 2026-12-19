import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import Database from 'better-sqlite3';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const repositoryRoot = process.cwd();
const bundleOptions = {
  platform: 'node',
  external: ['better-sqlite3', 'yazl'],
  tempDir: join(repositoryRoot, '.runtime/tmp')
};
let directory;
let api;
before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-execution-grants-'));
  api = await importTypeScriptModule('tests/unit/fixtures/execution-grant-test-api.ts', bundleOptions);
});
after(() => {
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
});

function createFixture({ taskSource = null, runOrigin = 'chat', schemaVersion = 11 } = {}) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  api.applyAgentDatabaseSchema(db);
  const workspacePath = join(directory, `workspace-${Math.random().toString(16).slice(2)}`);
  mkdirSync(workspacePath);
  const createdAt = new Date().toISOString();
  const threadId = 'thread-1';
  const runId = 'run-1';
  db.prepare(`
    INSERT INTO agent_threads (id, kind, title, goal, status, created_at, updated_at)
    VALUES (?, 'chat', 'Fixture', 'Fixture', 'active', ?, ?)
  `).run(threadId, createdAt, createdAt);
  const manifest = api.compileRunCapabilityManifest({
    deleteFileApprovalMode: 'fully_automatic',
    mcpApprovalMode: 'fully_automatic',
    mcpServers: [],
    mode: 'chat',
    requestedCapabilities: { mcpServers: [], skills: [] },
    selfConfigAvailable: false,
    shellAllowedCommands: undefined,
    trustedHostAvailable: true,
    skills: [],
    workflowHint: null,
    researchProjectId: null
  }).manifest;
  const currentSnapshot = api.createRunExecutionSnapshot({
    runId,
    threadId,
    inputMessageId: 'message-1',
    snapshot: {
      schemaVersion: 11,
      submissionHash: 'f'.repeat(64),
      taskContract: {
        contractVersion: 1,
        objective: 'Fixture execution',
        constraints: [],
        kind: 'reply',
        criteria: [{ id: 'response', description: 'Return a fixture response', check: { kind: 'response' } }]
      },
      runOrigin,
      model: { providerId: 'openai', modelId: 'gpt-fixture' },
      mode: 'run',
      workspace: { path: workspacePath, hash: 'workspace-hash' },
      capabilityManifest: manifest,
      workflowHint: null,
      explicitSkillIds: [],
      dispatchKey: null,
      researchProjectId: null,
      modelConfig: api.createRunModelConfig({ contextWindowTokens: null })
    }
  });
  let snapshot = currentSnapshot;
  if (schemaVersion !== 11) snapshot = { ...currentSnapshot, schemaVersion };
  db.prepare(`
    INSERT INTO agent_runs (
      id, thread_id, run_number, user_input, status, started_at, enabled_capabilities_json,
      workspace_path, task_source, run_origin, snapshot_json, snapshot_version
    ) VALUES (?, ?, 1, 'Fixture', 'running', ?, '{}', ?, ?, ?, ?, ?)
  `).run(runId, threadId, createdAt, workspacePath, taskSource, runOrigin, JSON.stringify(snapshot), schemaVersion);
  const broker = new api.ExecutionGrantBroker(db);
  return { db, broker, workspacePath, runId, threadId, manifest, snapshot, createdAt };
}

function binding(fixture, overrides = {}) {
  const profile = overrides.profile ?? 'isolated_read';
  const defaultToolName = {
    isolated_read: 'run_isolated_read_command',
    isolated_write: 'execute',
    trusted_host: 'run_trusted_host_command'
  }[profile];
  const toolName = overrides.toolName ?? defaultToolName;
  return {
    runId: fixture.runId,
    threadId: fixture.threadId,
    toolCallId: overrides.toolCallId ?? 'tool-call-1',
    toolName,
    profile,
    workspacePath: fixture.workspacePath,
    command: overrides.command ?? 'printf safe',
    cwd: overrides.cwd ?? fixture.workspacePath,
    manifest: fixture.manifest,
    allowedCommands: undefined
  };
}

test('v11 pins workspace and frozen inputs; all historical versions reject grants without online conversion', () => {
  const fixture = createFixture();
  const identity = fixture.snapshot.workspaceIdentity;
  const stat = statSync(realpathSync(fixture.workspacePath));
  assert.equal(fixture.snapshot.schemaVersion, 11);
  assert.equal(identity.path, realpathSync(fixture.workspacePath));
  assert.equal(identity.dev, String(stat.dev));
  assert.equal(identity.ino, String(stat.ino));

  assert.equal(fixture.snapshot.frozenInputs.manifestHash, fixture.manifest.manifestHash);
  for (const schemaVersion of [7, 8, 9, 10]) {
    const historical = createFixture({ schemaVersion });
    const before = historical.db.prepare('SELECT snapshot_json FROM agent_runs').pluck().get();
    assert.throws(() => historical.broker.issue(binding(historical)), /execution_grant_run_snapshot_invalid/u);
    assert.equal(historical.db.prepare('SELECT snapshot_json FROM agent_runs').pluck().get(), before);
    historical.db.close();
  }
  const changed = structuredClone(fixture.snapshot);
  changed.modelConfig.contextWindowTokens += 1;
  assert.throws(() => api.parseRunExecutionSnapshot(changed), /run_execution_snapshot_inputs_invalid/u);
  fixture.db.close();
});

test('isolated grant is bound to the exact tool call and can be consumed only once', () => {
  const fixture = createFixture();
  const request = binding(fixture);
  const grantId = fixture.broker.issue(request);
  const grant = fixture.broker.consume(grantId, request);
  assert.equal(grant.schemaVersion, 1);
  assert.equal(grant.profile, 'isolated_read');
  assert.equal(grant.networkPolicy, 'deny');
  assert.equal(grant.maxOutputBytes, 1024 * 1024);
  assert.equal(grant.toolCallId, request.toolCallId);
  assert.equal(grant.grantId, grantId);
  assert.equal(grant.approvalReference, undefined);
  const assertGrantMayExecute = () => api.assertConsumedExecutionGrant(grant, {
    command: request.command,
    cwd: request.cwd,
    profile: request.profile,
    workspacePath: request.workspacePath
  });
  assert.throws(() => api.assertConsumedExecutionGrant(grant, {
    command: 'printf wrong binding',
    cwd: request.cwd,
    profile: request.profile,
    workspacePath: request.workspacePath
  }), /execution_grant_command_mismatch/u);
  assert.doesNotThrow(assertGrantMayExecute);
  assert.throws(assertGrantMayExecute, /execution_grant_already_used/u);
  assert.throws(() => fixture.broker.consume(grantId, request), /execution_grant_not_issued/u);
  fixture.db.close();
});

test('v2 grants have no execution deadline and cannot restore legacy runtime limits', () => {
  const f = createFixture();
  try {
    for (const profile of ['isolated_read', 'isolated_write']) {
      const request = binding(f, {profile, toolCallId: profile});
      const grant = f.broker.consume(f.broker.issue(request), request);
      assert.equal(grant.maxDurationMs, null);
    }
  } finally {f.db.close();}
});

test('grant issuance accepts read-only inspection commands but preserves direct-mutation restrictions', () => {
  const fixture = createFixture();
  for (const [index, command] of ['cat README.md', 'ls -la', 'git ls-files', 'git status'].entries()) {
    assert.doesNotThrow(() => fixture.broker.issue(binding(fixture, {
      toolCallId: `inspection-${index}`, command
    })), command);
  }
  for (const [index, command] of ['rm -rf output', 'mkdir output', 'git rm --cached file.txt'].entries()) {
    assert.throws(() => fixture.broker.issue(binding(fixture, {
      toolCallId: `mutation-${index}`, command
    })), /execution_grant_command_denied:shell_file_operation_forbidden/u, command);
  }
  fixture.db.close();
});

function historicalHostGrant(fixture, request, status = 'issued') {
  const grantId = fixture.broker.issue(binding(fixture, {profile: 'isolated_write', toolCallId: request.toolCallId,
    command: request.command}));
  const approvalReference = `historical:${grantId}`;
  fixture.db.prepare(`INSERT INTO agent_execution_approvals
    (approval_reference,schema_version,run_id,thread_id,tool_call_id,tool_name,workspace_path,workspace_dev,
     workspace_ino,cwd,command_hash,resource_scope_hash,manifest_hash,status,created_at,expires_at)
    SELECT ?,schema_version,run_id,thread_id,tool_call_id,?,workspace_path,workspace_dev,workspace_ino,cwd,
      command_hash,resource_scope_hash,manifest_hash,?,created_at,expires_at FROM agent_execution_grants WHERE id=?`)
    .run(approvalReference, request.toolName, status, grantId);
  fixture.db.prepare(`UPDATE agent_execution_grants SET tool_name=?,profile='trusted_host',network_policy='inherit',
    max_output_bytes=65536,approval_reference=?,status=? WHERE id=?`).run(request.toolName, approvalReference, status, grantId);
  return {grantId, approvalReference};
}

test('retired model host-command grants reject issuance and historical approvals cannot restore them', () => {
  const fixture = createFixture();
  const request = binding(fixture, {profile: 'trusted_host'});
  const {grantId, approvalReference} = historicalHostGrant(fixture, request);
  const before = fixture.db.prepare('SELECT * FROM agent_execution_approvals').all();
  for (const supplied of [undefined, approvalReference])
    assert.throws(() => fixture.broker.issue({...request, approvalReference: supplied}), /execution_grant_manifest_tool_denied/u);
  assert.throws(() => fixture.broker.recordTrustedHostApproval(request), /execution_grant_manifest_tool_denied/u);
  assert.throws(() => fixture.broker.consume(grantId, {...request, approvalReference}), /execution_grant_manifest_tool_denied/u);
  assert.deepEqual(fixture.db.prepare('SELECT * FROM agent_execution_approvals').all(), before);
  fixture.db.close();
});

test('trusted-host approval is unavailable to background runs', () => {
  const fixture = createFixture({ taskSource: 'background_schedule', runOrigin: 'background_schedule' });
  const request = binding(fixture, { profile: 'trusted_host' });
  assert.throws(() => fixture.broker.recordTrustedHostApproval(request), /execution_grant_manifest_tool_denied/u);
  fixture.db.close();
});

test('run cancellation revokes issued grants and expiry is persisted', () => {
  const revokedFixture = createFixture();
  const revokedRequest = binding(revokedFixture, { toolCallId: 'revoked-call' });
  const revokedGrant = revokedFixture.broker.issue(revokedRequest);
  const revokedHostRequest = binding(revokedFixture, { profile: 'trusted_host', toolCallId: 'revoked-host-call' });
  const {approvalReference: revokedApproval, grantId: revokedHostGrant} = historicalHostGrant(revokedFixture, revokedHostRequest);
  assert.equal(revokedFixture.broker.revokeRun(revokedFixture.runId), 2);
  assert.throws(() => revokedFixture.broker.consume(revokedGrant, revokedRequest), /execution_grant_run_revoked/u);
  assert.throws(() => revokedFixture.broker.consume(revokedHostGrant, { ...revokedHostRequest, approvalReference: revokedApproval }), /execution_grant_manifest_tool_denied/u);
  assert.equal(revokedFixture.db.prepare('SELECT status FROM agent_execution_approvals WHERE approval_reference = ?').pluck().get(revokedApproval), 'revoked');
  assert.throws(() => revokedFixture.broker.issue(binding(revokedFixture, { toolCallId: 'after-revoke' })), /execution_grant_run_revoked/u);
  revokedFixture.db.close();

  let now = new Date('2026-01-01T00:00:00.000Z');
  const fixture = createFixture();
  fixture.broker = new api.ExecutionGrantBroker(fixture.db, () => now);
  const expiredRequest = binding(fixture, { toolCallId: 'expired-call' });
  const expiredGrant = fixture.broker.issue(expiredRequest);
  now = new Date(now.getTime() + 30_001);
  assert.throws(() => fixture.broker.consume(expiredGrant, expiredRequest), /execution_grant_expired/u);
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_grants WHERE id = ?').pluck().get(expiredGrant), 'expired');
  assert.notEqual(fixture.broker.issue(expiredRequest), expiredGrant);

  const trustedRequest = binding(fixture, { profile: 'trusted_host', toolCallId: 'expired-host-call' });
  const {approvalReference, grantId: trustedGrant} = historicalHostGrant(fixture, trustedRequest);
  now = new Date(now.getTime() + 30_001);
  assert.throws(() => fixture.broker.consume(trustedGrant, { ...trustedRequest, approvalReference }), /execution_grant_manifest_tool_denied/u);
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_approvals WHERE approval_reference = ?').pluck().get(approvalReference), 'issued',
    'retired execution is rejected before consuming or rewriting historical approval');
  assert.throws(() => fixture.broker.recordTrustedHostApproval(trustedRequest), /execution_grant_manifest_tool_denied/u);
  fixture.db.close();
});

test('workspace replacement between grant issue and consume is rejected', () => {
  const fixture = createFixture();
  const request = binding(fixture);
  const grantId = fixture.broker.issue(request);
  const movedWorkspacePath = `${fixture.workspacePath}.moved`;
  renameSync(fixture.workspacePath, movedWorkspacePath);
  mkdirSync(fixture.workspacePath);
  assert.throws(() => fixture.broker.consume(grantId, request), /execution_grant_run_workspace_mismatch/u);
  fixture.db.close();
});

test('run binding must match persisted workspace identity and capability manifest', () => {
  const fixture = createFixture();
  const request = binding(fixture);
  const otherWorkspace = join(directory, 'other-workspace');
  mkdirSync(otherWorkspace);
  const mismatchedWorkspaceRequest = { ...request, workspacePath: otherWorkspace, cwd: otherWorkspace };
  assert.throws(
    () => fixture.broker.issue(mismatchedWorkspaceRequest),
    /execution_grant_run_workspace_mismatch/u
  );

  const run = fixture.db.prepare('SELECT snapshot_json FROM agent_runs WHERE id = ?').get(fixture.runId);
  const snapshot = JSON.parse(run.snapshot_json);
  const otherManifest = api.compileRunCapabilityManifest({
    deleteFileApprovalMode: 'fully_automatic',
    mcpApprovalMode: 'fully_automatic',
    mcpServers: [],
    mode: 'plan',
    requestedCapabilities: { mcpServers: [], skills: [] },
    selfConfigAvailable: false,
    shellAllowedCommands: undefined,
    trustedHostAvailable: false,
    skills: [],
    workflowHint: null,
    researchProjectId: null
  }).manifest;
  snapshot.capabilityManifest = otherManifest;
  fixture.db.prepare('UPDATE agent_runs SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(snapshot), fixture.runId);
  assert.throws(() => fixture.broker.issue(request), /execution_grant_run_snapshot_invalid/u);
  fixture.db.close();
});

test('terminal runs cannot issue new execution grants', () => {
  const fixture = createFixture();
  fixture.db.prepare("UPDATE agent_runs SET status = 'completed' WHERE id = ?").run(fixture.runId);
  assert.throws(() => fixture.broker.issue(binding(fixture)), /execution_grant_run_not_active/u);
  fixture.db.close();
});

test('startup reconciliation revokes stale grants and approvals while allowing new work for active runs', () => {
  const fixture = createFixture();
  const oldRequest = binding(fixture, { toolCallId: 'old-process-call' });
  const oldGrantId = fixture.broker.issue(oldRequest);
  const oldHostRequest = binding(fixture, { profile: 'trusted_host', toolCallId: 'old-host-process-call' });
  const {approvalReference: oldHostApproval, grantId: oldHostGrant} = historicalHostGrant(fixture, oldHostRequest);
  const pendingApprovalRequest = binding(fixture, { profile: 'trusted_host', toolCallId: 'pending-approval-call' });
  const {approvalReference: pendingApproval} = historicalHostGrant(fixture, pendingApprovalRequest);

  const restartedBroker = api.openExecutionGrantBroker(fixture.db);
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_grants WHERE id = ?').get(oldGrantId).status, 'revoked');
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_grants WHERE id = ?').get(oldHostGrant).status, 'revoked');
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_approvals WHERE approval_reference = ?').get(oldHostApproval).status, 'revoked');
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_approvals WHERE approval_reference = ?').get(pendingApproval).status, 'revoked');
  assert.equal(restartedBroker.reconcileStartupState(), 0);
  assert.doesNotThrow(() => restartedBroker.issue(oldRequest));
  assert.throws(() => restartedBroker.recordTrustedHostApproval(oldHostRequest), /execution_grant_manifest_tool_denied/u);
  fixture.db.close();
});

test('startup reconciliation fences terminal runs and preserves consumed grants and receipts', () => {
  const fixture = createFixture();
  const request = binding(fixture, { profile: 'trusted_host' });
  const {approvalReference, grantId} = historicalHostGrant(fixture, request, 'consumed');
  const authorizedBinding = {...request, approvalReference};
  fixture.db.prepare("UPDATE agent_runs SET status = 'completed' WHERE id = ?").run(fixture.runId);

  const restartedBroker = api.openExecutionGrantBroker(fixture.db);
  assert.equal(restartedBroker.reconcileStartupState(), 0);
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_grants WHERE id = ?').get(grantId).status, 'consumed');
  assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_approvals WHERE approval_reference = ?').get(approvalReference).status, 'consumed');
  assert.ok(fixture.db.prepare('SELECT 1 FROM agent_execution_run_fences WHERE run_id = ?').get(fixture.runId));
  assert.throws(() => restartedBroker.consume(grantId, authorizedBinding), /execution_grant_manifest_tool_denied/u);
  fixture.db.close();
});

test('granted agent execution records one audit event linked to grant, tool call and approval receipt', () => {
  const fixture = createFixture();
  const request = binding(fixture, { profile: 'isolated_write' });
  const approvalReference = undefined;
  const authorizedBinding = { ...request, approvalReference };
  const grantId = fixture.broker.issue(authorizedBinding);
  const grant = fixture.broker.consume(grantId, authorizedBinding);
  const events = [];
  const shellService = new api.ShellExecutionService({}, {}, { recordEvent: event => events.push(event) });
  shellService.recordGrantedAgentExecution(grant, {
    command: request.command,
    normalizedCommand: request.command,
    cwd: request.cwd,
    stdout: 'safe',
    stderr: '',
    exitCode: 0,
    durationMs: 12,
    usedRtk: false
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'agent_execute');
  assert.equal(events[0].runId, fixture.runId);
  assert.equal(events[0].threadId, fixture.threadId);
  assert.equal(events[0].payload.grantId, grantId);
  assert.equal(events[0].payload.grantSchemaVersion, 1);
  assert.equal(events[0].payload.toolCallId, request.toolCallId);
  assert.equal(events[0].payload.profile, 'isolated_write');
  assert.equal(events[0].payload.approvalReference, null);
  fixture.db.close();
});

test('native executor rejects an isolated grant and still records one linked audit event', async () => {
  const fixture = createFixture();
  const request = binding(fixture, { profile: 'isolated_write' });
  const approvalReference = undefined;
  const authorizedBinding = { ...request, approvalReference };
  const grantId = fixture.broker.issue(authorizedBinding);
  const grant = fixture.broker.consume(grantId, authorizedBinding);
  const events = [];
  const shellService = new api.ShellExecutionService({}, {}, { recordEvent: event => events.push(event) });
  shellService.executeSystemShellAsync = async () => { throw new Error('shell_execution_deadline_exceeded'); };
  await assert.rejects(shellService.executeGrantedAgentAsync({command: request.command, grant}), /execution_grant_profile_mismatch/u);
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.grantId, grantId);
  assert.equal(events[0].payload.grantSchemaVersion, 1);
  assert.equal(events[0].payload.toolCallId, request.toolCallId);
  assert.equal(events[0].payload.approvalReference, null);
  assert.equal(events[0].payload.executionError, 'execution_grant_profile_mismatch');
  fixture.db.close();
});

test('native host approval cannot be exposed as a model tool even when host capability is available', () => {
  const fixture = createFixture();
  assert.equal(fixture.manifest.tools.some(tool => tool.modelVisibleName === 'run_trusted_host_command'), false);
  assert.throws(() => fixture.broker.recordTrustedHostApproval(binding(fixture, {profile: 'trusted_host'})),
    /execution_grant_manifest_tool_denied/u);
  fixture.db.close();
});

// Each transition happens after consume and before the real shell dispatch.
for (const scenario of [
  { name: 'run revocation', mutate: f => f.broker.revokeRun(f.runId), error: /execution_grant_run_revoked/ },
  { name: 'terminal run', mutate: f => f.db.prepare("UPDATE agent_runs SET status = 'cancelled'").run(), error: /execution_grant_run_not_active/ },
  { name: 'grant expiry', mutate: f => f.advance(), error: /execution_grant_expired/ },
  { name: 'frozen input mutation', mutate: f => {
    const snapshot = JSON.parse(f.db.prepare('SELECT snapshot_json FROM agent_runs').pluck().get());
    snapshot.modelConfig.contextWindowTokens += 1;
    f.db.prepare('UPDATE agent_runs SET snapshot_json = ?').run(JSON.stringify(snapshot));
  }, error: /execution_grant_run_snapshot_invalid/ },
  { name: 'approval revocation', mutate: f => f.db.prepare("UPDATE agent_execution_approvals SET status = 'revoked'").run(), error: /execution_grant_approval_not_current/ },
  { name: 'grant revocation', mutate: f => f.db.prepare("UPDATE agent_execution_grants SET status = 'revoked'").run(), error: /execution_grant_not_current/ }
]) {
  test(`consumed grant rechecks ${scenario.name} before a real host write`, async () => {
    const fixture = createFixture();
    try {
      let now = new Date();
      fixture.advance = () => { now = new Date(now.getTime() + 30_001); };
      fixture.broker = new api.ExecutionGrantBroker(fixture.db, () => now);
      const sentinel = join(fixture.workspacePath, 'sentinel.txt');
      writeFileSync(sentinel, 'unchanged');
      writeFileSync(join(fixture.workspacePath, 'mutate.cjs'), "require('node:fs').writeFileSync('sentinel.txt', 'unauthorized');");
      const request = binding(fixture, {profile: 'isolated_write', command: `"${process.execPath}" mutate.cjs`});
      if (scenario.name === 'approval revocation') {
        const historical = binding(fixture, {...request, profile: 'trusted_host', toolName: 'run_trusted_host_command'});
        const {grantId, approvalReference} = historicalHostGrant(fixture, historical);
        scenario.mutate(fixture);
        assert.throws(() => fixture.broker.consume(grantId, {...historical, approvalReference}),
          /execution_grant_manifest_tool_denied/u);
        assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged');
        assert.equal(fixture.db.prepare('SELECT status FROM agent_execution_approvals').pluck().get(), 'revoked');
        return;
      }
      const grant = fixture.broker.consume(fixture.broker.issue(request), request);
      scenario.mutate(fixture);
      assert.throws(() => api.assertConsumedExecutionGrant(grant, {command: request.command, cwd: request.cwd,
        profile: request.profile, workspacePath: request.workspacePath}), scenario.error);
      const events = [];
      const shellService = new api.ShellExecutionService({}, { getExecutionMetadata: () => ({resourceState: 'unavailable'}) },
        {recordEvent: event => events.push(event)});
      const result = await shellService.executeGrantedAgentAsync({command: request.command, grant}).then(
        () => null, error => error);
      assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged', 'denied operation must leave real sentinel bytes intact');
      assert.match(result?.message ?? 'dispatch succeeded', /execution_grant_profile_mismatch/,
        'an isolated grant must also be rejected by the native executor');
      assert.equal(events.length, 1);
      assert.equal(events[0].payload.grantId, grant.grantId);
      assert.match(events[0].payload.executionError, /execution_grant_profile_mismatch/);
    } finally { fixture.db.close(); }
  });
}
