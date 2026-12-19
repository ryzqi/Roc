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

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

const deadlineIn = (error, resource) => causes(error).some(item =>
  item.code === 'shutdown_deadline_exceeded' && item.resource === resource);

test('shutdown keeps a required dependency alive until a timed-out dependent actually drains', async () => {
  const order = [], entered = deferred(), finish = deferred();
  const capabilities = new CapabilityRegistry();
  const bus = {publish: async () => {}, subscribe: () => () => {}};
  let dependencyContext, consumerContext;
  const loader = new PluginLoader({eventBus: bus, capabilities, shutdownTimeoutMs: 25,
    createContext: (_plugin, scoped) => ({eventBus: bus, capabilities: scoped})});
  const schema = {parse: value => value};
  const descriptor = {name:'fixture.dependency.pending',version:'1.0.0',inputSchema:schema,outputSchema:schema};
  const dependency = plugin('dependency', 0, async context => {
    dependencyContext = context;
    context.capabilities.register('@roc/plugin-dependency', descriptor, async input => input);
  }, async () => { order.push('dependency'); });
  dependency.manifest.capabilities = [descriptor];
  const consumer = plugin('consumer', 2, async context => { consumerContext = context; }, async () => {
    order.push('consumer');
    entered.resolve();
    await finish.promise;
    assert.equal(await consumerContext.capabilities.invoke(descriptor.name, 'last write'), 'last write');
  });
  consumer.manifest.dependencies = [dependency.manifest.id];
  const unrelated = plugin('unrelated', 1, async () => {}, async () => { order.push('unrelated'); });
  await loader.load([consumer, unrelated, dependency]);
  try {
    const first = loader.shutdown();
    await entered.promise;
    await assert.rejects(first, error => {
      assert.equal(deadlineIn(error, consumer.manifest.id), true);
      assert.ok(causes(error).some(item => item.code === 'plugin_shutdown_dependency_pending' &&
        item.resource === dependency.manifest.id));
      return true;
    });
    assert.deepEqual(order, ['consumer', 'unrelated']);
    assert.equal(loader.hasOutstandingShutdown(), true);
    assert.equal(await dependencyContext.capabilities.invoke(descriptor.name, 'still ready'), 'still ready');
  } finally {
    finish.resolve();
    await loader.shutdown();
  }
  assert.deepEqual(order, ['consumer', 'unrelated', 'dependency']);
  assert.equal(loader.hasOutstandingShutdown(), false);
});

test('kernel retains SQLite and its lease until accepted capability and event work actually settles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'roc-kernel-owned-work-'));
  const enteredCapability = deferred(), enteredEvent = deferred(), finishCapability = deferred(), finishEvent = deferred();
  let db, eventBus, closes = 0;
  const schema = {parse: value => value};
  const descriptor = {name:'fixture.work.late', version:'1.0.0', inputSchema:schema, outputSchema:schema};
  const owner = plugin('work', 0, async context => {
    db = context.database.getConnection();
    db.exec('CREATE TABLE ownership_test (label TEXT)');
    context.capabilities.register('@roc/plugin-work', descriptor, async value => {
      enteredCapability.resolve();
      await finishCapability.promise;
      db.prepare('INSERT INTO ownership_test VALUES (?)').run(value);
      return value;
    });
    eventBus = context.eventBus;
    eventBus.subscribe('hold', async () => {
      enteredEvent.resolve();
      await finishEvent.promise;
      db.prepare('INSERT INTO ownership_test VALUES (?)').run('event');
    });
  }, async () => { closes++; });
  owner.manifest.capabilities = [descriptor];
  const runtime = new KernelRuntime({rootDir: root, safeStorage: {}, shutdownTimeoutMs: 30,
    logService: {createPluginLogger: () => ({info() {}, warn() {}, error() {}})},
    createPlugins: () => [owner]});
  try {
    await runtime.start();
    const invoke = runtime.invokeCapability(descriptor.name, 'capability');
    const event = eventBus.publish({type: 'hold', source: 'fixture', payload: {}, createdAt: new Date().toISOString()});
    const eventOutcome = event.catch(error => error);
    await Promise.all([enteredCapability.promise, enteredEvent.promise]);
    await assert.rejects(runtime.shutdown(), error => deadlineIn(error, owner.manifest.id));
    assert.equal(closes, 1);
    assert.equal(db.open, true);
    await access(join(root, '.database-maintenance.lock'));
    await assert.rejects(runtime.invokeCapability(descriptor.name, 'new'), /kernel_runtime_not_started/);
    finishCapability.resolve();
    assert.equal(await invoke, 'capability');
    await assert.rejects(runtime.shutdown(), error => deadlineIn(error, owner.manifest.id));
    assert.equal(db.open, true, 'rejecting the event publisher did not stop its active handler');
    assert.equal(await eventOutcome instanceof AggregateError, true);
    finishEvent.resolve();
    await runtime.shutdown();
    assert.equal(db.open, false);
    assert.equal(closes, 1);
    const lease = acquireDatabaseMaintenanceLease({rootDir: root, owner: {kind:'cli',pid:process.pid}});
    lease.release();
  } finally {
    finishCapability.resolve();
    finishEvent.resolve();
    await runtime.shutdown().catch(() => {});
    await rm(root, {recursive:true,force:true});
  }
});

test('slow maintenance does not postpone plugin cancellation, and the shared pool stays owned', async () => {
  const root = await mkdtemp(join(tmpdir(), 'roc-kernel-maintenance-fence-'));
  const maintenance = deferred();
  let pool, hooks = 0;
  const runtime = new KernelRuntime({rootDir: root, safeStorage: {}, shutdownTimeoutMs: 35,
    logService: {createPluginLogger: () => ({info() {}, warn() {}, error() {}})},
    createPlugins(db) {
      pool = db;
      return [plugin('independent', 0, async () => {}, async () => { hooks++; })];
    }});
  try {
    await runtime.start();
    const db = pool.getCoreConnection();
    runtime.infrastructure.maintenanceService.stopAndWait = () => maintenance.promise;
    const closing = assert.rejects(runtime.shutdown(), error => deadlineIn(error, 'database_maintenance'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(hooks, 1, 'plugin cancellation must not wait for the maintenance deadline');
    await closing;
    assert.equal(runtime.hasOutstandingResources(), true);
    assert.equal(db.open, true);
    maintenance.resolve();
    await runtime.shutdown();
    assert.equal(hooks, 1);
    assert.equal(db.open, false);
    assert.equal(runtime.hasOutstandingResources(), false);
  } finally {
    maintenance.resolve();
    await runtime.shutdown().catch(() => {});
    await rm(root, {recursive:true,force:true});
  }
});
