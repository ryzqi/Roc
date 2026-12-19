import assert from 'node:assert/strict';
import {after} from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {build} from 'esbuild';
import {fc, property, asyncProperty} from '../../property-support.mjs';
import {seedHistoricalResearch} from '../../fixtures/research-historical-database.mjs';
import {fingerprintTable} from '../../../scripts/database/research-migration-lib.mjs';

await mkdir(resolve('.runtime/tmp'), {recursive: true});
const directory = await mkdtemp(resolve('.runtime/tmp/core-storage-properties-'));
after(() => rm(directory, {recursive: true, force: true}));
await build({stdin: {contents: `
  export * from './src/main/services/deep-agent/tool-effect-store';
  export * from './src/main/infrastructure/database-schemas';
  export * from './src/main/infrastructure/database-migrations';
  export * from './src/main/kernel/kernel-runtime';
  export * from './src/main/infrastructure/database-pool';
  export * from './src/main/plugins/workspace';
  export * from './src/main/plugins/research/research-project-workspace-contract';
  export * from './src/main/services/terminal-owner-context';
  export * from './src/shared/schemas/research-experiments';
`, resolveDir: process.cwd(), loader: 'ts'}, outfile: join(directory, 'api.mjs'), platform: 'node', format: 'esm',
bundle: true, packages: 'external', logLevel: 'silent', plugins: [{name: 'property-terminal', setup(builder) {
  builder.onResolve({filter: /^node-pty$/}, () => ({path: 'node-pty', namespace: 'property-terminal'}));
  builder.onLoad({filter: /.*/, namespace: 'property-terminal'}, () => ({contents: 'export const spawn = () => globalThis.corePropertyTerminalPty;', loader: 'js'}));
}}]});
const api = await import(pathToFileURL(join(directory, 'api.mjs')).href);
const identifier = fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/);
const text = fc.string({maxLength: 180});

function operation(id, content, overrides = {}) {
  return {runId: `run:${id}`, threadId: `thread:${id}`, executionPath: 'main', checkpointId: 'checkpoint',
    toolCallId: 'write-call', toolName: 'write_file', canonicalToolIdentity: 'workspace.write_file', toolVersion: 'v1',
    args: {path: '/notes.md', content}, effectClass: 'workspace_mutation', reconcileStrategy: 'manual_confirmation', ...overrides};
}
function agentDatabase() {const db = new Database(':memory:'); api.applyAgentDatabaseSchema(db); return db;}

property(['7d94522'], 'unstarted reservations can be abandoned repeatedly while stale and dispatched leases stay fenced', [
  identifier, text, fc.integer({min: 1, max: 12}), fc.array(fc.boolean(), {minLength: 1, maxLength: 12})
], (id, content, count, restart) => {
  const db = agentDatabase(), store = new api.AgentToolEffectStore(db), input = operation(id, content), stale = [];
  try {
    for (let index = 0; index < count; index++) {
      const {kind, lease} = store.beginOperation(input); assert.equal(kind, 'execute');
      for (const old of stale) assert.equal(store.abandonReservation(old, new Error('late_cleanup')), false);
      assert.equal(store.abandonReservation(lease, new Error(`pre_dispatch:${index}`)), true);
      stale.push(lease);
      if (restart[index % restart.length]) store.markRestartedUnknown(input.runId);
      const state = store.readState(input);
      assert.equal(state.status, 'failed_retryable'); assert.equal(state.attemptId, null);
      assert.ok(state.leaseGeneration > lease.leaseGeneration);
    }
    const lease = store.beginOperation(input).lease;
    store.markStarted(lease);
    assert.equal(store.abandonReservation(lease, new Error('dispatch_ack_lost')), false);
    assert.equal(store.readState(input).status, 'in_progress');
    for (const old of stale) assert.throws(() => store.finishSuccess(old, {content: 'stale'}), /agent_tool_effect_lease_lost/);
    store.finishSuccess(lease, {content});
    assert.equal(store.abandonReservation(lease, new Error('late_cleanup')), false);
    assert.deepEqual(store.beginOperation(input).result, {content});
  } finally {db.close();}
});

property(['932ebec'], 'uncertain effects preserve evidence and require a fenced reconciliation before replay or retry', [
  identifier, text, fc.constantFrom('applied', 'not_applied'), fc.boolean()
], (id, content, resolution, restarted) => {
  const db = agentDatabase(), store = new api.AgentToolEffectStore(db), input = operation(id, content);
  try {
    const lease = store.beginOperation(input).lease; store.markStarted(lease);
    if (restarted) store.markRestartedUnknown(input.runId); else store.finishUnknown(lease, new Error('response_lost'));
    const uncertain = store.readState(input);
    assert.equal(uncertain.status, 'unknown');
    assert.throws(() => store.deleteForRunIds([input.runId]), /agent_tool_effect_pending_reconciliation/);
    assert.throws(() => store.deleteForThread(input.threadId), /agent_tool_effect_pending_reconciliation/);
    const receipt = {schemaVersion: 1, kind: 'resolution', source: 'operator', outcome: resolution,
      operationId: uncertain.operationId, reference: `case:${id}`, evidenceHash: api.hashToolInput({content}), recordedAt: '2026-10-30T00:00:00.000Z'};
    const before = db.serialize();
    assert.throws(() => store.reconcile({operation: input, expectedLeaseGeneration: uncertain.leaseGeneration + 1, receipt, result: {content}}),
      /agent_tool_effect_reconcile_generation_drift/);
    assert.deepEqual(db.serialize(), before, 'failed resolution must not mutate evidence');
    store.reconcile({operation: input, expectedLeaseGeneration: uncertain.leaseGeneration, receipt,
      ...(resolution === 'applied' ? {result: {content}} : {})});
    if (resolution === 'applied') {
      const changes = db.prepare('SELECT total_changes()').pluck().get();
      assert.deepEqual(store.replayRecordedOperation(input).result, {content});
      assert.equal(db.prepare('SELECT total_changes()').pluck().get(), changes, 'replay must be read only');
      assert.deepEqual(store.beginOperation(input).result, {content});
    } else {
      assert.equal(store.readState(input).status, 'failed_retryable');
      const next = store.beginOperation(input); assert.equal(next.kind, 'execute');
      assert.ok(next.lease.leaseGeneration > uncertain.leaseGeneration);
      store.markStarted(next.lease); store.finishSuccess(next.lease, {content});
    }
    assert.equal(store.deleteForThread(input.threadId), 1);
  } finally {db.close();}
});

function plugin(name, order, initialize, shutdown, healthCheck) {
  return {manifest: {id: `@roc/plugin-${name}`, version: '1', order, required: true, dependencies: [], capabilities: []},
    initialize, shutdown, healthCheck: healthCheck ?? (async () => ({status: 'healthy'}))};
}
function causes(error) {
  return [error, ...(error instanceof AggregateError ? error.errors.flatMap(causes) : []), ...(error?.cause instanceof Error ? causes(error.cause) : [])];
}
asyncProperty(['b1d1a37'], 'kernel startup faults roll back all acquired resources in reverse order and allow retry', [
  fc.integer({min: 1, max: 6}), fc.nat(), fc.constantFrom('initialize', 'healthCheck'),
  fc.array(fc.boolean(), {minLength: 1, maxLength: 6}), fc.boolean()
], async (count, failureIndex, stage, cleanupFaults, closeFault) => {
  const root = await mkdtemp(join(directory, 'kernel-')), order = [], startupError = new Error('startup_fault');
  const expectedFaults = [startupError];
  let first = true, cleanupFailure = true, bus, received = 0;
  const failureAt = failureIndex % count;
  const runtime = new api.KernelRuntime({rootDir: root, safeStorage: {},
    logService: {createPluginLogger: () => ({info() {}, warn() {}, error() {}})},
    createPlugins(pool) {
      if (!first) return [];
      const close = pool.closeAll.bind(pool);
      pool.closeAll = () => {order.push('database'); close(); if (closeFault && cleanupFailure) {const error = new Error('close_fault'); expectedFaults.push(error); throw error;}};
      const stop = runtime.infrastructure.maintenanceService.stopAndWait.bind(runtime.infrastructure.maintenanceService);
      runtime.infrastructure.maintenanceService.stopAndWait = async () => {order.push('maintenance'); await stop();};
      return Array.from({length: count}, (_, index) => plugin(String(index), index, async context => {
        bus = context.eventBus; context.database.getConnection();
        context.eventBus.subscribe('property.event', () => {received++;});
        if (index === failureAt && stage === 'initialize') throw startupError;
      }, async () => {
        order.push(index);
        assert.equal(pool.getConnection(`@roc/plugin-${index}`).open, true);
        if (cleanupFailure && cleanupFaults[index % cleanupFaults.length]) {const error = new Error(`cleanup:${index}`); expectedFaults.push(error); throw error;}
      }, async () => {if (index === failureAt && stage === 'healthCheck') throw startupError; return {status: 'healthy'};}));
    }});
  try {
    const failure = await runtime.start().then(() => assert.fail('startup must fail'), error => error);
    assert.deepEqual(order, [...Array.from({length: failureAt + 1}, (_, index) => failureAt - index), 'maintenance', 'database']);
    for (const error of expectedFaults) assert.ok(causes(failure).includes(error), `lost cause: ${error.message}`);
    await bus.publish({type: 'property.event', source: 'property', payload: {}, createdAt: new Date().toISOString()});
    assert.equal(received, 0, 'failed plugin subscriptions must be removed');
    assert.deepEqual(runtime.getStatus(), {started: false, plugins: {}});
    if (closeFault) await assert.rejects(runtime.start(), /kernel_runtime_cleanup_pending/u);
    cleanupFailure = false;
    await runtime.shutdown();
    assert.equal(order.at(-1), 'database');
    first = false; await runtime.start(); assert.equal(runtime.getStatus().started, true);
  } finally {await runtime.shutdown().catch(() => {}); await rm(root, {recursive: true, force: true});}
}, {numRuns: 20});

property(['b1d1a37'], 'database pool retries only failed connections after attempting every close', [
  fc.array(fc.boolean(), {minLength: 1, maxLength: 16})
], faults => {
  const pool = new api.DatabasePool('unused'), closed = [];
  let failing = true;
  faults.forEach((fault, index) => pool.connections.set(String(index), {open: true,
    close() {closed.push(index); if (failing && fault) throw new Error(`close:${index}`);}}));
  if (faults.some(Boolean)) assert.throws(() => pool.closeAll(), /database_pool_close_failed/); else pool.closeAll();
  assert.deepEqual(closed, faults.map((_, index) => index));
  failing = false; pool.closeAll(); pool.closeAll();
  assert.deepEqual(closed, [...faults.map((_, index) => index), ...faults.flatMap((fault, index) => fault ? [index] : [])]);
});

asyncProperty(['8b7c8dc'], 'retained terminal sessions recheck research ownership after every generated project mutation', [
  identifier, fc.array(fc.constantFrom('active', 'archived', 'moved', 'missing'), {minLength: 1, maxLength: 15}), text
], async (projectId, states, inputText) => {
  const root = await mkdtemp(join(directory, 'terminal-')), workspacePath = join(root, 'workspace');
  const workspaceDb = new Database(':memory:'), researchDb = new Database(':memory:'), writes = [], allowed = [], handlers = new Map();
  researchDb.exec('CREATE TABLE research_projects(id TEXT PRIMARY KEY, workspace_path TEXT, status TEXT)');
  researchDb.prepare('INSERT INTO research_projects VALUES(?,?,?)').run(projectId, workspacePath, 'active');
  globalThis.corePropertyTerminalPty = {resize() {}, kill() { this.exit({exitCode: 0}); }, pause() {}, resume() {},
    onData() {}, onExit(callback) { this.exit = callback; }, write(data) {writes.push(data);}};
  const plugin = api.createWorkspacePlugin({rootDir: join(root, 'data'), projectWorkspace: new api.ResearchProjectWorkspaceContract(researchDb),
    workspaceService: {getCurrentWorkspace: () => null, requireWorkspace: () => ({path: workspacePath}), isPathInsideCurrentWorkspace: path => path === workspacePath}});
  try {
    await plugin.initialize({database: {getConnection: () => workspaceDb}, logger: {info() {},warn() {},error() {}},
      eventBus: {subscribe: () => () => {}, publish: async () => {}}, capabilities: {register: (_id, descriptor, handler) => handlers.set(descriptor.name, handler)}});
    const call = (name, input) => api.withTerminalOwner(31, () => handlers.get(name)(input));
    const request = {projectId, cwd: workspacePath, cols: 80, rows: 24}, attached = await call('terminal.attachSession', request);
    const identity = {projectId, sessionId: attached.session.id, attachmentId: attached.attachmentId};
    for (const [index, state] of states.entries()) {
      researchDb.prepare('DELETE FROM research_projects WHERE id=?').run(projectId);
      if (state !== 'missing') researchDb.prepare('INSERT INTO research_projects VALUES(?,?,?)')
        .run(projectId, state === 'moved' ? `${workspacePath}-moved` : workspacePath, state === 'archived' ? 'archived' : 'active');
      const data = `${index}:${inputText}`;
      if (state === 'active') {
        await call('terminal.writeInput', {...identity, data}); allowed.push(data);
        await call('terminal.resize', {...identity, cols: 80 + index, rows: 24});
      } else {
        for (const [name, input] of [['terminal.attachSession', request], ['terminal.writeInput', {...identity, data}],
          ['terminal.resize', {...identity, cols: 80 + index, rows: 24}]]) {
          await assert.rejects(() => call(name, input), error => error.code === 'terminal_project_workspace_mismatch');
        }
      }
    }
    assert.deepEqual(writes, allowed);
    assert.deepEqual(workspaceDb.prepare("SELECT name FROM sqlite_master WHERE name='research_projects'").all(), []);
    await call('terminal.detachSession', identity); await call('terminal.closeSession', identity);
  } finally {await plugin.shutdown(); workspaceDb.close(); researchDb.close(); delete globalThis.corePropertyTerminalPty; await rm(root, {recursive: true, force: true});}
}, {numRuns: 20});

async function historicalFixture(version, content) {
  const root = await mkdtemp(join(directory, 'migration-')), pluginData = join(root, 'data-root');
  const path = join(pluginData, 'data/plugins/@roc/plugin-research.db');
  mkdirSync(join(pluginData, 'data/plugins/@roc'), {recursive: true});
  const db = seedHistoricalResearch(path, version);
  db.prepare('UPDATE research_projects SET description=? WHERE id=?').run(content, 'p');
  db.prepare('UPDATE research_artifacts SET title=? WHERE id=?').run(content, 'a');
  db.close();
  return {root, pluginData, path};
}
const preserved = ['research_projects', 'research_artifacts', 'research_wiki_pages', 'research_knowledge_chunks', 'research_knowledge_keywords', 'research_experiment_runs'];
asyncProperty(['23e56cd'], 'verified historical schemas migrate once while preserving generated research content and index matches', [
  fc.integer({min: 71, max: 78}), text
], async (version, content) => {
  const fixture = await historicalFixture(version, content);
  try {
    const source = new Database(fixture.path, {readonly: true});
    const fingerprints = Object.fromEntries(preserved.map(name => [name, fingerprintTable(source, name)]));
    const matches = source.prepare("SELECT count(*) FROM research_wiki_fts WHERE research_wiki_fts MATCH 'historicaltoken'").pluck().get(); source.close();
    await api.migrateDatabasesOnStartup(fixture.pluginData);
    const db = new Database(fixture.path, {readonly: true});
    try {
      assert.equal(db.prepare('SELECT current_version FROM schema_metadata').pluck().get(), 80);
      for (const name of preserved) assert.deepEqual(fingerprintTable(db, name), fingerprints[name]);
      assert.equal(db.prepare("SELECT count(*) FROM research_wiki_fts WHERE research_wiki_fts MATCH 'historicaltoken'").pluck().get(), matches);
      assert.deepEqual(db.pragma('foreign_key_check'), []); assert.equal(db.pragma('integrity_check', {simple: true}), 'ok');
    } finally {db.close();}
    const backupBase = join(fixture.pluginData, 'schema-backups'), entries = readdirSync(backupBase);
    assert.equal(entries.length, 1);
    const receipt = JSON.parse(readFileSync(join(backupBase, entries[0], 'manifest.json'), 'utf8'));
    assert.equal(receipt.status, 'complete'); assert.deepEqual(receipt.backups.map(item => [item.fromVersion, item.toVersion]), [[version, 80]]);
    await api.migrateDatabasesOnStartup(fixture.pluginData); assert.deepEqual(readdirSync(backupBase), entries);
  } finally {await rm(fixture.root, {recursive: true, force: true});}
}, {numRuns: 16});

function typescriptExecution() {
  return api.researchExperimentExecutionSchema.parse({id: 'legacy', projectId: 'p', request: {projectId: 'p', requestId: 'legacy-request',
    label: 'Historical TypeScript', engine: 'typescript', runtime: {kind: 'bundled-node'}, sourceVersion: 1, sourcePath: 'historical.mts',
    inputPaths: [], parameters: {}, timeoutMs: 1000, network: 'disabled'}, ownerRunId: null, workspacePath: '/historical/workspace',
    workspaceRoot: '/historical', status: 'failed', environment: null, files: [], inputHash: null, exitCode: null,
    error: 'historical failure', artifactId: null, createdAt: 'old', startedAt: null, endedAt: 'old'});
}
asyncProperty(['b1992ba'], 'invalid historical executions refuse migration before any backup or source-byte changes', [
  fc.constantFrom('engine', 'run', 'project', 'request', 'status', 'unknown'), identifier, text
], async (kind, suffix, content) => {
  const fixture = await historicalFixture(75, content);
  try {
    const value = typescriptExecution();
    if (kind === 'engine') value.request.engine = `unsupported_${suffix}`;
    if (kind === 'run') value.id = `other_${suffix}`;
    if (kind === 'project') value.projectId = `other_${suffix}`;
    if (kind === 'request') value.request.requestId = `other_${suffix}`;
    if (kind === 'status') value.status = 'cancelled';
    if (kind === 'unknown') value[`future_${suffix}`] = content;
    const db = new Database(fixture.path);
    db.prepare(`INSERT INTO research_experiment_runs(id,project_id,label,command,parameters_json,environment_json,status,outputs_json,started_at,ended_at)
      VALUES('legacy','p','Historical','["typescript-v1","historical.mts"]','{}','{}','failed','[]','old','old')`).run();
    db.prepare(`INSERT INTO research_experiment_executions(run_id,project_id,request_id,status,snapshot_json,root_path,created_at)
      VALUES('legacy','p','legacy-request','failed',?,'/historical','old')`).run(JSON.stringify(value)); db.close();
    const before = readFileSync(fixture.path);
    await assert.rejects(api.migrateDatabasesOnStartup(fixture.pluginData), /database_migration_legacy_execution_requires_review/);
    assert.deepEqual(readFileSync(fixture.path), before);
    assert.throws(() => readdirSync(join(fixture.pluginData, 'schema-backups')), /ENOENT/);
  } finally {await rm(fixture.root, {recursive: true, force: true});}
}, {numRuns: 18});

asyncProperty(['b1992ba'], 'backup and transactional migration faults preserve source bytes and unrelated complete backups', [
  fc.constantFrom('backup', 'transaction'), text
], async (stage, content) => {
  const fixture = await historicalFixture(75, content), before = readFileSync(fixture.path);
  const backupBase = join(fixture.pluginData, 'schema-backups'), retained = join(backupBase, 'retained');
  mkdirSync(retained, {recursive: true}); writeFileSync(join(retained, 'manifest.json'), '{"status":"complete"}');
  const originalBackup = Database.prototype.backup, originalExec = Database.prototype.exec;
  try {
    if (stage === 'backup') Database.prototype.backup = async function(destination) {
      if (this.name !== fixture.path) return originalBackup.call(this, destination);
      writeFileSync(destination, 'partial'); throw new Error('generated_backup_failure');
    };
    else Database.prototype.exec = function(sql) {
      const result = originalExec.call(this, sql);
      if (this.name === fixture.path && sql === 'DROP TABLE research_python_environment_selections') throw new Error('generated_transaction_failure');
      return result;
    };
    await assert.rejects(api.migrateDatabasesOnStartup(fixture.pluginData), /generated_(backup|transaction)_failure/);
    assert.deepEqual(readFileSync(fixture.path), before);
    assert.equal(readFileSync(join(retained, 'manifest.json'), 'utf8'), '{"status":"complete"}');
    if (stage === 'backup') assert.deepEqual(readdirSync(backupBase), ['retained']);
    const db = new Database(fixture.path, {readonly: true});
    try {assert.equal(db.pragma('journal_mode', {simple: true}), 'delete'); assert.equal(db.prepare('SELECT current_version FROM schema_metadata').pluck().get(), 75);}
    finally {db.close();}
  } finally {
    Database.prototype.backup = originalBackup; Database.prototype.exec = originalExec;
    await rm(fixture.root, {recursive: true, force: true});
  }
}, {numRuns: 10});
