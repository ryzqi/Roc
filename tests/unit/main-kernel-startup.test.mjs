import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';

let root, entry;
before(async () => {
  await mkdir(join(process.cwd(), '.runtime'), { recursive: true });
  root = await mkdtemp(join(process.cwd(), '.runtime/startup-regression-'));
  entry = join(root, 'startup.mjs');
  await build({
    stdin: {
      contents: `
        import assert from 'node:assert/strict';
        import { readFile } from 'node:fs/promises';
        import { join } from 'node:path';
        import { createMainKernelBootstrap } from './src/main/main-kernel-bootstrap';
        const [dataRoot, mode] = process.argv.slice(2);
        const kernel = createMainKernelBootstrap({ dataRoot, safeStorage: {}, plugins: [],
          shutdownTimeoutMs: mode.startsWith('prepare-timeout') ? 30 : undefined });
        if (mode === 'startup-failure') {
          kernel.runtime.start = async () => { throw new Error('fixture_startup_failure'); };
          try {
            await kernel.start();
            process.exit(0);
          } catch (error) {
            console.error(error.message);
            process.exit(42);
          }
        } else if (mode === 'shutdown-failure') {
          const order = [];
          const first = new Error('fixture_runtime_stop_failed');
          const second = new Error('fixture_search_flush_failed');
          const deadline = Object.assign(new Error('shutdown_deadline_exceeded:@roc/plugin-research'),
            {code:'shutdown_deadline_exceeded',resource:'@roc/plugin-research'});
          const failed = new AggregateError([deadline], 'fixture_plugin_stop_failed', {cause: deadline});
          const runtimeFailure = new AggregateError([first, failed], 'fixture_kernel_stop_failed');
          kernel.runtime.shutdown = async () => { order.push('runtime'); throw runtimeFailure; };
          kernel.searchPlatform.shutdown = async () => { order.push('search'); throw second; };
          const shutdown = kernel.shutdown();
          assert.strictEqual(kernel.shutdown(), shutdown);
          await assert.rejects(shutdown, error => {
            assert.deepEqual(error.errors, [runtimeFailure, second]);
            return true;
          });
          assert.deepEqual(order, ['runtime', 'search']);
          process.exit(0);
        } else if (mode === 'shutdown-recovers-owned-work' || mode === 'shutdown-retains-owned-work') {
          const order = [];
          const timeout = new Error('fixture_drain_timed_out');
          let owned = true, attempts = 0;
          kernel.runtime.hasOutstandingResources = () => owned;
          kernel.runtime.shutdown = async () => {
            order.push('runtime');
            attempts++;
            if (attempts === 1 || (attempts === 2 && mode === 'shutdown-retains-owned-work')) throw timeout;
            owned = false;
          };
          kernel.searchPlatform.shutdown = async () => { order.push('search'); };
          if (mode === 'shutdown-retains-owned-work') {
            await assert.rejects(kernel.shutdown(), error =>
              error.message === 'main_kernel_shutdown_failed' && error.errors.includes(timeout));
            assert.deepEqual(order, ['runtime', 'runtime']);
            await assert.rejects(kernel.start(), /main_kernel_startup_cancelled/);
          }
          await kernel.shutdown();
          assert.deepEqual(order, mode === 'shutdown-retains-owned-work'
            ? ['runtime', 'runtime', 'runtime', 'search'] : ['runtime', 'runtime', 'search']);
          assert.equal(owned, false);
          await kernel.shutdown();
          assert.equal(order.filter(item => item === 'search').length, 1);
          process.exit(0);
        } else if (mode === 'quit-before-preparation') {
          let credentialStarts = 0;
          kernel.searchPlatform.credentials.initialize = async () => { credentialStarts++; };
          const startup = assert.rejects(kernel.start(), /main_kernel_startup_cancelled/);
          await Promise.all([startup, kernel.shutdown()]);
          assert.equal(credentialStarts, 0);
          process.exit(0);
        } else if (mode === 'prepare-timeout' || mode === 'prepare-timeout-reject') {
          const entered = Promise.withResolvers(), gate = Promise.withResolvers();
          const failure = new Error('fixture_search_prepare_failed');
          const fail = mode === 'prepare-timeout-reject';
          const order = [];
          kernel.searchPlatform.credentials.initialize = () => {
            order.push('credentials');
            entered.resolve();
            return gate.promise;
          };
          kernel.searchPlatform.quota.initialize = () => { order.push('quota'); };
          kernel.runtime.start = async () => { order.push('started'); };
          kernel.runtime.shutdown = async () => { order.push('runtime'); };
          const stopSearch = kernel.searchPlatform.shutdown.bind(kernel.searchPlatform);
          kernel.searchPlatform.shutdown = () => { order.push('search'); return stopSearch(); };
          const closeLog = kernel.logService.close.bind(kernel.logService);
          kernel.logService.close = () => { order.push('log'); return closeLog(); };
          const startup = assert.rejects(kernel.start(), error =>
            fail ? error === failure : error.message === 'main_kernel_startup_cancelled');
          await entered.promise;
          const watchdog = setTimeout(() => { throw new Error('search_prepare_not_bounded'); }, 2000);
          const shutdown = kernel.shutdown();
          assert.strictEqual(kernel.shutdown(), shutdown);
          await assert.rejects(shutdown, error => error.message === 'main_kernel_shutdown_failed' &&
            error.errors.length === 1 && error.errors[0].code === 'shutdown_deadline_exceeded' &&
            error.errors[0].resource === 'search_preparation');
          clearTimeout(watchdog);
          assert.deepEqual(order, ['credentials']);
          const log = await readFile(join(dataRoot, 'logs/app.jsonl'), 'utf8');
          assert.match(log, /app.shutdown.failed/);
          assert.doesNotMatch(log, /app.shutdown.completed/);
          await assert.rejects(kernel.start(), /main_kernel_startup_cancelled/);
          const retry = kernel.shutdown();
          assert.notStrictEqual(retry, shutdown);
          assert.strictEqual(kernel.shutdown(), retry);
          if (fail) gate.reject(failure); else gate.resolve();
          await Promise.all([startup, fail ? assert.rejects(retry, error =>
            error.errors.length === 1 && error.errors[0] === failure) : retry]);
          assert.strictEqual(kernel.shutdown(), retry);
          assert.deepEqual(order, ['credentials', 'runtime', 'search', 'log']);
          process.exit(0);
        } else if (mode === 'quit-during-preparation') {
          let release;
          let runtimeStarts = 0, runtimeStops = 0, searchStops = 0;
          kernel.searchPlatform.initialize = () => new Promise(resolve => { release = resolve; });
          kernel.runtime.start = async () => { runtimeStarts++; };
          kernel.runtime.shutdown = async () => { runtimeStops++; };
          kernel.searchPlatform.shutdown = async () => { searchStops++; };
          const accepted = kernel.start();
          assert.strictEqual(kernel.start(), accepted);
          const rejected = assert.rejects(accepted, /main_kernel_startup_cancelled/);
          const shutdown = kernel.shutdown();
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(runtimeStarts + runtimeStops + searchStops, 0);
          release();
          await Promise.all([shutdown, rejected]);
          assert.equal(runtimeStarts, 0);
          assert.equal(runtimeStops, 1);
          assert.equal(searchStops, 1);
          await assert.rejects(kernel.start(), /main_kernel_startup_cancelled/);
          process.exit(0);
        }
        throw new Error('unknown fixture mode');
      `,
      resolveDir: process.cwd()
    },
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    loader: { '.c': 'text' },
    plugins: [{
      name: 'unused-electron-dialog',
      setup(build) {
        build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export const dialog = { showOpenDialog() { throw new Error("unexpected_dialog"); } };'
        }));
      }
    }],
    logLevel: 'silent'
  });
});
after(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function run(mode, status) {
  const dataRoot = join(root, mode);
  const result = spawnSync(process.execPath, [entry, dataRoot, mode], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.error, undefined);
  assert.doesNotMatch(result.stderr, /sonic boom is not ready yet/u);
  assert.equal(result.status, status, result.stderr);
  const events = (await readFile(join(dataRoot, 'logs/app.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  return {result, events};
}

test('failed kernel startup flushes application logs before immediate process exit', async () => {
  const {result, events} = await run('startup-failure', 42);
  assert.match(result.stderr, /fixture_startup_failure/u);
  assert.ok(events.some(event => event.level === 'error' && event.error?.message === 'fixture_startup_failure'));
});

test('runtime shutdown failure still flushes search and preserves both failures in the durable log', async () => {
  const {events} = await run('shutdown-failure', 0);
  assert.deepEqual(events.filter(event => event.eventName === 'app.shutdown.failed')
    .map(event => [event.metadata.phase, event.error.message]), [
    ['runtime', 'fixture_kernel_stop_failed'], ['search_health', 'fixture_search_flush_failed']
  ]);
  const runtime = events.find(event => event.eventName === 'app.shutdown.failed' && event.metadata.phase === 'runtime');
  assert.deepEqual(runtime.metadata.causes.filter(cause => cause.code === 'shutdown_deadline_exceeded'),
    [{message:'shutdown_deadline_exceeded:@roc/plugin-research', code:'shutdown_deadline_exceeded', resource:'@roc/plugin-research'}]);
  assert.ok(runtime.metadata.causes.some(cause => cause.message === 'fixture_runtime_stop_failed'));
  assert.ok(events.every(event => event.eventName !== 'app.shutdown.completed'));
});

test('quit during search preparation joins it without starting a late kernel', async () => {
  const {events} = await run('quit-during-preparation', 0);
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.completed').length, 1);
  assert.ok(events.every(event => event.eventName !== 'app.shutdown.failed'));
});

test('immediate quit skips queued search work without flushing an unopened health store', async () => {
  const {events} = await run('quit-before-preparation', 0);
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.completed').length, 1);
  assert.ok(events.every(event => event.eventName !== 'app.shutdown.failed'));
});

test('a search startup deadline retains owners and a later shutdown joins the same preparation', async () => {
  const {events} = await run('prepare-timeout', 0);
  const failed = events.filter(event => event.eventName === 'app.shutdown.failed');
  assert.deepEqual(failed.map(event => event.metadata.phase), ['prepare_search']);
  assert.deepEqual(failed[0].metadata.causes, [{message: 'shutdown_deadline_exceeded:search_preparation',
    code: 'shutdown_deadline_exceeded', resource: 'search_preparation'}]);
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.completed').length, 1);
});

test('a genuine late search preparation failure survives cancellation and a shutdown retry', async () => {
  const {events} = await run('prepare-timeout-reject', 0);
  assert.deepEqual(events.filter(event => event.eventName === 'app.shutdown.failed')
    .map(event => [event.metadata.phase, event.error.message]), [
    ['prepare_search', 'shutdown_deadline_exceeded:search_preparation'],
    ['prepare_search', 'fixture_search_prepare_failed']
  ]);
  assert.ok(events.every(event => event.eventName !== 'app.shutdown.completed'));
});

test('application retries a pending kernel drain once and flushes search only after recovery', async () => {
  const {events} = await run('shutdown-recovers-owned-work', 0);
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.retry').length, 1);
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.completed').length, 1);
});

test('a terminal timeout preserves shared owners and admits no restart; an explicit retry joins cleanup', async () => {
  const {events} = await run('shutdown-retains-owned-work', 0);
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.retry').length, 1);
  assert.ok(events.some(event => event.eventName === 'app.shutdown.failed' && event.metadata.phase === 'runtime_retry'));
  assert.equal(events.filter(event => event.eventName === 'app.shutdown.completed').length, 1);
});
