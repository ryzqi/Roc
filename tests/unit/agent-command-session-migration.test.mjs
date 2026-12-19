import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
const options = {platform: 'node', external: ['better-sqlite3', 'yazl'], tempDir: resolve('.runtime/tmp')};
const [migration, schemas, helpers, {DatabasePool}] = await Promise.all([
  importTypeScriptModule('src/main/infrastructure/database-migrations.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-schemas.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-schema.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-pool.ts', options)
]);
const historical = {version: 25, sql: readFileSync('tests/fixtures/agent-v25-schema.sql', 'utf8')};
function fixture(schema = historical) {
  const root = mkdtempSync(join(tmpdir(), 'roc-agent-command-migrate-'));
  const path = new DatabasePool(root).getDatabasePath('agent');
  mkdirSync(join(path, '..'), {recursive: true});
  const db = new Database(path); db.pragma('foreign_keys = ON');
  helpers.initializeDatabaseSchema(db, {dbName: 'agent', schema});
  db.prepare("INSERT INTO agent_threads (id,kind,title,goal,status,created_at,updated_at) VALUES ('thread','chat','preserve','goal','active','now','now')").run();
  db.prepare("INSERT INTO agent_runs (id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json) VALUES ('run','thread',1,'preserve','running','now','{}')").run();
  db.prepare(`INSERT INTO agent_execution_grants (id,schema_version,run_id,thread_id,tool_call_id,tool_name,subject,profile,
    workspace_path,workspace_dev,workspace_ino,cwd,command_hash,resource_scope_hash,manifest_hash,network_policy,max_duration_ms,max_output_bytes,status,created_at,expires_at)
    VALUES ('grant',1,'run','thread','call','execute','roc-agent','isolated_write','/workspace','1','2','/workspace',?,?,?,'deny',120000,1024,'consumed','now','later')`)
    .run('a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64));
  return {root, path, db, dispose: () => {if (db.open) db.close(); rmSync(root, {recursive: true, force: true});}};
}
test('known v25 agent migration preserves history and grants, verifies backup, and enables sessions without deadlines', async () => {
  const f = fixture();
  try {
    assert.equal(helpers.checksumSchemaObjects('agent',25,helpers.readSchemaObjects(f.db)), migration.agentLegacyChecksums[25]);
    const grant = f.db.prepare('SELECT * FROM agent_execution_grants').get(); f.db.close();
    await migration.migrateDatabasesOnStartup(f.root);
    const current = new Database(f.path);
    try {
      helpers.initializeDatabaseSchema(current, {dbName: 'agent', schema: schemas.agentSchema});
      assert.deepEqual(current.prepare('SELECT * FROM agent_execution_grants').get(), grant);
      assert.equal(current.prepare('SELECT title FROM agent_threads').pluck().get(), 'preserve');
      current.prepare('UPDATE agent_execution_grants SET max_duration_ms=NULL').run();
      assert.equal(current.prepare('SELECT max_duration_ms FROM agent_execution_grants').pluck().get(), null);
      assert.equal(current.prepare("SELECT name FROM sqlite_master WHERE name='agent_command_sessions'").pluck().get(), 'agent_command_sessions');
      current.prepare(`INSERT INTO agent_command_sessions (id,run_id,thread_id,execution_path,tool_call_id,operation_id,input_hash,
        tool_name,profile,workspace_path,workspace_dev,workspace_ino,manifest_hash,status,created_at,updated_at)
        VALUES ('unstarted','run','thread','main','call','operation',?,'execute','isolated_write','/workspace','1','2',?,'not_started','now','now')`)
        .run('d'.repeat(64), 'c'.repeat(64));
      assert.equal(current.prepare('SELECT status FROM agent_command_sessions').pluck().get(), 'not_started');
      assert.deepEqual(current.pragma('foreign_key_check'), []);
      assert.equal(current.pragma('quick_check', {simple: true}), 'ok');
    } finally {current.close();}
    const backups = readdirSync(join(f.root, 'schema-backups'), {recursive: true});
    assert.ok(backups.some(path => path.endsWith('.db')));
    await migration.migrateDatabasesOnStartup(f.root);
    assert.deepEqual(readdirSync(join(f.root, 'schema-backups'), {recursive: true}), backups);
  } finally {f.dispose();}
});
test('unknown agent DDL refuses migration before any backup or source modification', async () => {
  const f = fixture();
  try {
    f.db.exec('CREATE TABLE unknown_extension (id TEXT)'); f.db.close(); const original = readFileSync(f.path);
    await assert.rejects(migration.migrateDatabasesOnStartup(f.root), /database_migration_source_changed/);
    assert.deepEqual(readFileSync(f.path), original);
    assert.throws(() => readdirSync(join(f.root, 'schema-backups')), /ENOENT/);
  } finally {f.dispose();}
});

test('UX-12 v26 inbox history survives verified upgrade without inventing claims or edit rights', async () => {
  const schema = {version: 26, sql: schemas.agentSchema.sql
    .replace(/CREATE TABLE agent_run_input_\w+ \([^;]+;\n/g, '')
    .replace(/CREATE TABLE agent_operation_grants \([^;]+;\n/, '')
    .replace(/CREATE INDEX agent_operation_grants_run[^;]+;\n/, '')};
  const f = fixture(schema);
  try {
    assert.equal(helpers.checksumSchemaObjects('agent', 26, helpers.readSchemaObjects(f.db)), migration.agentLegacyChecksums[26]);
    f.db.exec(`INSERT INTO agent_run_inbox(run_id,submission_id,content,created_at,consumed_at)
      VALUES('run','queued','retained','now',NULL),('run','prior','delivered','now','later')`);
    f.db.close();
    await migration.migrateDatabasesOnStartup(f.root);
    const current = new Database(f.path);
    try {
      helpers.initializeDatabaseSchema(current, {dbName:'agent',schema:schemas.agentSchema});
      assert.deepEqual(current.prepare('SELECT content,consumed_at FROM agent_run_inbox ORDER BY sequence').raw().all(),
        [['retained',null],['delivered','later']]);
      assert.equal(current.prepare('SELECT COUNT(*) FROM agent_run_input_state').pluck().get(),0);
    } finally {current.close();}
  } finally {f.dispose();}
});
