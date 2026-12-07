import assert from 'node:assert/strict';
import {test} from 'node:test';
import {access, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const options = {platform: 'node', external: ['better-sqlite3', 'pino'], tempDir: resolve('.runtime/tmp')};
const [{KernelRuntime}, {PluginLoader}, {CapabilityRegistry}, {DatabasePool}, {acquireDatabaseMaintenanceLease}] = await Promise.all([
  importTypeScriptModule('src/main/kernel/kernel-runtime.ts', options),
  importTypeScriptModule('src/main/kernel/plugin-loader.ts', options),
  importTypeScriptModule('src/main/kernel/capability-registry.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-pool.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-maintenance-lease.ts', options)
]);

function plugin(name, order, initialize, shutdown, healthCheck = async () => ({status: 'healthy'})) {
  return {manifest: {id: `@roc/plugin-${name}`, version: '1', order, required: true, dependencies: [], capabilities: []},
    initialize, shutdown, healthCheck};
}

function causes(error) {
  return [error, ...(error instanceof AggregateError ? error.errors.flatMap(causes) : []),
    ...(error?.cause instanceof Error ? causes(error.cause) : [])];
}

for (const failureStage of ['initialize', 'healthCheck']) {
  test(`kernel rolls back initialized plugins before closing storage on ${failureStage} failure`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'roc-kernel-rollback-'));
    const order = [];
    const startupError = new Error('plugin_c_failed');
    const shutdownError = new Error('plugin_b_shutdown_failed');
    const closeError = new Error('pool_close_failed');
    let pool, bus, subscriptions = 0, fail = true;
    const runtime = new KernelRuntime({rootDir: root, safeStorage: {},
      logService: {createPluginLogger: () => ({info() {}, warn() {}, error() {}})},
      createPlugins(databasePool) {
        pool = databasePool;
        if (!fail) return [];
        const close = pool.closeAll.bind(pool);
        pool.closeAll = () => { order.push('database'); if (fail) throw closeError; close(); };
        const stop = runtime.infrastructure.maintenanceService.stopAndWait.bind(runtime.infrastructure.maintenanceService);
        runtime.infrastructure.maintenanceService.stopAndWait = async () => { order.push('maintenance'); await stop(); };
        return ['a', 'b', 'c'].map((name, index) => plugin(name, index, async context => {
          bus = context.eventBus;
          context.database.getConnection();
          context.eventBus.subscribe('test', () => { subscriptions++; });
          if (name === 'c' && failureStage === 'initialize') throw startupError;
        }, async () => {
          order.push(name);
          assert.equal(pool.getConnection(`@roc/plugin-${name}`).open, true, 'plugin shutdown must precede pool close');
          if (name === 'b') throw shutdownError;
        }, async () => {
          if (name === 'c' && failureStage === 'healthCheck') throw startupError;
          return {status: 'healthy'};
        }));
      }});
    try {
      const failure = await runtime.start().then(() => assert.fail('startup must fail'), error => error);
      assert.deepEqual(order, ['c', 'b', 'a', 'maintenance', 'database']);
      for (const cause of [startupError, shutdownError, closeError]) assert.ok(causes(failure).includes(cause));
      await bus.publish({type: 'test', source: 'test', payload: {}, createdAt: new Date().toISOString()});
      assert.equal(subscriptions, 0);
      assert.deepEqual(runtime.getStatus(), {started: false, plugins: {}});
      assert.throws(() => acquireDatabaseMaintenanceLease({rootDir: root, owner: {kind: 'cli', pid: process.pid}}),
        /database_maintenance_locked/u, 'an incomplete pool close cannot let another owner in');
      await assert.rejects(runtime.start(), /kernel_runtime_cleanup_pending/u);
      fail = false;
      await runtime.shutdown();
      assert.deepEqual(order, ['c', 'b', 'a', 'maintenance', 'database', 'database']);
      await runtime.start();
      assert.equal(runtime.getStatus().started, true);
    } finally { await runtime.shutdown().catch(() => {}); await rm(root, {recursive: true, force: true}); }
  });
}

test('plugin shutdown attempts every subscription and plugin even when disposal throws', async () => {
  const order = [], unsubscribed = [], capabilities = new CapabilityRegistry();
  const bus = {publish: async () => {}, subscribe(type) {
    return () => { unsubscribed.push(type); if (type === 'b-1') throw new Error('unsubscribe_failed'); };
  }};
  const loader = new PluginLoader({eventBus: bus, capabilities,
    createContext: (_plugin, scoped) => ({eventBus: bus, capabilities: scoped})});
  await loader.load(['a', 'b'].map((name, index) => plugin(name, index, async context => {
    context.eventBus.subscribe(`${name}-1`, () => {});
    context.eventBus.subscribe(`${name}-2`, () => {});
  }, async () => { order.push(name); })));
  await assert.rejects(loader.shutdown(), error => {
    const evidence = causes(error);
    assert.ok(evidence.some(item => item.message === 'unsubscribe_failed'));
    assert.ok(evidence.some(item => item.code === 'plugin_dispose_failed' && item.resource === '@roc/plugin-b'));
    return true;
  });
  assert.deepEqual(order, ['b', 'a']);
  assert.deepEqual(unsubscribed, ['b-1', 'b-2', 'a-1', 'a-2']);
  await loader.shutdown();
  assert.deepEqual(order, ['b', 'a'], 'disposed plugins must not shut down twice');
});

test('database pool attempts remaining closes and retains a failed connection for explicit retry', () => {
  const pool = new DatabasePool('unused');
  const order = [];
  let fail = true;
  pool.connections.set('first', {open: true, close() { order.push('first'); if (fail) throw new Error('close_failed'); }});
  pool.connections.set('second', {open: true, close() { order.push('second'); }});
  assert.throws(() => pool.closeAll(), /database_pool_close_failed/);
  assert.deepEqual(order, ['first', 'second']);
  fail = false;
  pool.closeAll();
  assert.deepEqual(order, ['first', 'second', 'first']);
});

test('a failed maintenance stop retains the database and the lease until an explicit retry succeeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'roc-kernel-stop-retry-'));
  const order = [];
  let pool;
  const runtime = new KernelRuntime({rootDir: root, safeStorage: {},
    logService: {createPluginLogger: () => ({info() {}, warn() {}, error() {}})},
    createPlugins(db) {pool = db; return [];}
  });
  try {
    await runtime.start();
    const core = pool.getCoreConnection();
    const service = runtime.infrastructure.maintenanceService, stop = service.stopAndWait.bind(service);
    service.stopAndWait = async () => {
      order.push('maintenance');
      if (order.length === 1) throw new Error('fixture_stop_rejected');
      await stop();
    };
    const close = pool.closeAll.bind(pool);
    pool.closeAll = () => {order.push('database'); close();};
    await assert.rejects(runtime.shutdown(), error => causes(error).some(reason => reason.message === 'fixture_stop_rejected'));
    assert.equal(core.open, true);
    await access(join(root, '.database-maintenance.lock'));
    await runtime.shutdown();
    assert.equal(core.open, false);
    assert.deepEqual(order, ['maintenance','maintenance','database']);
    const exclusive = acquireDatabaseMaintenanceLease({rootDir: root, owner: {kind: 'cli', pid: process.pid}});
    exclusive.release();
  } finally { await runtime.shutdown().catch(() => {}); await rm(root,{recursive:true,force:true}); }
});
