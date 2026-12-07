import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const bundleDirectory = await mkdtemp(join(repositoryRoot, '.roc-logging-bundle-'));
const { LogService, captureLogContext, withLogContext, setLogService, PerformanceObserverService, logAgentRunEvent } =
  await importTypeScriptModule('tests/unit/fixtures/logging-test-api.ts', {
    platform: 'node',
    external: ['pino'],
    tempDir: bundleDirectory
  });
const { PinoJsonlBackend } = await importTypeScriptModule('src/main/infrastructure/pino-backend.ts', {
  platform: 'node',
  external: ['pino'],
  tempDir: bundleDirectory
});
await rm(bundleDirectory, { recursive: true, force: true });

async function temporaryRoot() {
  return await mkdtemp(join(tmpdir(), 'roc-logging-'));
}

async function readEvents(directory) {
  const names = await readdir(directory);
  const files = names.filter((name) => name === 'app.jsonl' || /^app\..+\.jsonl(?:\.gz)?$/u.test(name));
  const events = [];
  for (const name of files) {
    const bytes = await readFile(join(directory, name));
    const content = name.endsWith('.gz') ? gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
    for (const line of content.split('\n').filter(Boolean)) events.push(JSON.parse(line));
  }
  return events;
}

test('application and plugins write one versioned, redacted JSONL file', async () => {
  const root = await temporaryRoot();
  const logsDir = join(root, 'logs');
  try {
    const app = new LogService({ logsDir });
    app.initialize();
    app.info('app started', {
      service: 'logging-test',
      component: 'fixture',
      eventName: 'app.started',
      metadata: { credentials: { apiKey: 'fixture-api-key' }, inputTokens: 12 }
    });
    const plugin = app.createPluginLogger('@roc/plugin-logging-test');
    plugin.info('plugin started', { nested: [{ authorization: 'Basic fixture-auth', accessToken: 'fixture-token' }] });
    const cyclic = { secret: 'fixture-object-secret' };
    cyclic.self = cyclic;
    plugin.event({
      level: 'error', eventName: 'plugin.operation.failed', message: 'failed at https://alice:fixture-url@host',
      runId: 'run-7', error: { code: 'failed', message: 'Bearer fixture-bearer', stack: 'Authorization: Basic fixture-stack' },
      metadata: { cyclic, error: new Error('password="fixture-error value"'), privateKey: 'fixture-pem' }
    });
    await app.close();
    const serialized = await readFile(join(logsDir, 'app.jsonl'), 'utf8');
    assert.doesNotMatch(serialized, /fixture-(?:api-key|auth|token|object-secret|url|bearer|stack|error|pem)/u);
    const events = await readEvents(logsDir);
    assert.deepEqual(events.map(event => event.eventName), ['app.started', 'plugin.log', 'plugin.operation.failed']);
    assert.equal(events[0].metadata.inputTokens, 12);
    assert.equal(events[2].metadata.cyclic.self, '[CIRCULAR]');
    assert.deepEqual(events[1].metadata.nested, [{ authorization: '[REDACTED]', accessToken: '[REDACTED]' }]);
    assert.equal(events[2].pluginId, '@roc/plugin-logging-test');
    assert.equal(events[2].runId, 'run-7');
    for (const event of events) {
      assert.equal(event.schemaVersion, 1);
      assert.equal(new Date(event.timestamp).toISOString(), event.timestamp);
      assert.equal(Object.hasOwn(event, 'createdAt'), false);
      assert.equal(event.source, 'main');
    }
    assert.deepEqual(await readdir(root), ['logs']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('query reads current records and archives from the unified directory only', async () => {
  const root = await temporaryRoot();
  const logs = join(root, 'logs');
  const legacyLogs = join(root, 'plugin-data', 'logs');
  try {
    await mkdir(logs, { recursive: true });
    await mkdir(legacyLogs, { recursive: true });
    const timestamp = '2026-12-04T01:00:00.000Z';
    const line = (message, fields = {}) => JSON.stringify({
      schemaVersion: 1, eventName: 'app.log', source: 'main', level: 'error', message, timestamp, ...fields
    }) + '\n';
    await writeFile(join(legacyLogs, 'app.jsonl'), line('other directory', { runId: 'run-7' }));
    await writeFile(join(logs, 'app.2026-12-04T01-00-00-000Z.jsonl'), line('archive', { runId: 'run-7' }));
    await writeFile(join(logs, 'app.2026-12-04T01-00-00-000Z-1.jsonl.gz'), gzipSync(line('compressed', { runId: 'run-7' })));
    const outdated = JSON.stringify({ level: 'error', message: 'outdated record', createdAt: timestamp, runId: 'run-7' });
    await writeFile(join(logs, 'app.jsonl'), line('active', { runId: 'run-7' }) + '{partial\n' +
      outdated + '\n' + line('metadata only', { metadata: { runId: 'run-7' } }) + line('irrelevant'));
    const query = spawnSync(process.execPath, [join(repositoryRoot, 'scripts/query-logs.mjs'),
      '--level', 'error', '--runId', 'run-7', '--since', '2026-12-04'], {
      env: { ...process.env, ROC_DATA_ROOT: root },
      encoding: 'utf8'
    });
    assert.equal(query.status, 0, query.stderr);
    assert.deepEqual([...query.stdout.matchAll(/ERROR (.*)$/gmu)].map(match => match[1]), ['archive', 'compressed', 'active']);
    assert.match(query.stdout, /Found 3 matching logs/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent runs, detached work and SQLite diagnostics use their originating correlation', async () => {
  const root = await temporaryRoot();
  const logsDir = join(root, 'logs');
  const app = new LogService({ logsDir });
  app.initialize();
  setLogService(app);
  try {
    const agent = app.createPluginLogger('@roc/plugin-agent');
    const perf = new PerformanceObserverService();
    let delayed;
    await Promise.all(['run-a', 'run-b'].map((runId, index) =>
      withLogContext({ traceId: `trace-${index}`, requestId: `ipc-${index}`, runId, threadId: `thread-${index}` }, async () => {
        if (index === 0) delayed = captureLogContext();
        await new Promise(resolve => setImmediate(resolve));
        assert.throws(() => perf.observeSql('agent', 'hash-only', () => { throw new Error('fixture-query-contents'); }));
        logAgentRunEvent(agent, { type: 'assistant_block', runId, block: {
          kind: 'tool_call', phase: 'start', name: 'fixture_tool', callId: runId, input: { privateText: 'fixture-tool-input' }
        } });
        if (index === 1) delayed(() => app.debug('detached worker', { source: 'worker' }));
      })
    ));
    await app.close();
    const events = await readEvents(logsDir);
    for (const [index, runId] of ['run-a', 'run-b'].entries()) {
      const runEvents = events.filter(event => event.runId === runId);
      assert.deepEqual(runEvents.map(event => event.eventName), index === 0
        ? ['sqlite.query.failed', 'agent.tool.start', 'app.log'] : ['sqlite.query.failed', 'agent.tool.start']);
      assert.ok(runEvents.every(event => event.traceId === `trace-${index}` && event.requestId === `ipc-${index}` &&
        event.threadId === `thread-${index}`));
    }
    assert.doesNotMatch(JSON.stringify(events), /fixture-(?:query-contents|tool-input)/u);
  } finally {
    setLogService(null);
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('first record after a partial write is still independently readable', async () => {
  const root = await temporaryRoot();
  try {
    const active = join(root, 'app.jsonl');
    await writeFile(active, '{"incomplete":');
    const app = new LogService({ logsDir: root });
    app.initialize();
    app.info('first after restart');
    await app.close();
    const lines = (await readFile(active, 'utf8')).split('\n');
    assert.equal(lines[0], '{"incomplete":');
    assert.equal(JSON.parse(lines[1]).message, 'first after restart');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('application log rotation compresses archives and retains the configured count', async () => {
  const root = await temporaryRoot();
  const logsDir = join(root, 'logs');
  try {
    await mkdir(logsDir, { recursive: true });
    const logger = new LogService({ logsDir }, { maxFileSizeMb: 0.0001, maxFiles: 2, compress: true });
    logger.initialize();
    for (let index = 0; index < 8; index += 1) {
      logger.info(`rotation-${index}`, { metadata: { payload: 'x'.repeat(256) } });
    }
    await logger.close();

    const files = (await readdir(logsDir)).filter((name) => /^app\..+\.jsonl(?:\.gz)?$/u.test(name));
    assert.equal(files.length, 2);
    assert.ok(files.every((name) => name.endsWith('.gz')));
    const archivedEvents = await readEvents(logsDir);
    assert.ok(archivedEvents.length >= 2);
    assert.ok(archivedEvents.every((event) => event.level === 'info' && event.message.startsWith('rotation-')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('application logger retains concurrent writes during rotation and close flush', async () => {
  const root = await temporaryRoot();
  const logsDir = join(root, 'logs');
  try {
    await mkdir(logsDir, { recursive: true });
    const logger = new LogService({ logsDir }, { maxFileSizeMb: 0.0001, maxFiles: 100, compress: true });
    logger.initialize();
    logger.info('rotation-trigger', { metadata: { payload: 'x'.repeat(1024 * 1024) } });
    const flushing = logger.flush();
    await new Promise((resolve) => setImmediate(resolve));
    for (let index = 0; index < 50; index += 1) logger.info(`concurrent-${index}`);
    await Promise.all([flushing, logger.close()]);

    const events = await readEvents(logsDir);
    assert.equal(events.length, 51);
    assert.equal(new Set(events.map((event) => event.message)).size, 51);
    assert.ok(events.some((event) => event.message === 'rotation-trigger'));
    for (let index = 0; index < 50; index += 1) assert.ok(events.some((event) => event.message === `concurrent-${index}`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('flush persists records appended while an earlier drain is settling', async () => {
  const root = await temporaryRoot();
  const logger = new LogService({ logsDir: root });
  logger.initialize();
  // Control the I/O completion boundary without replacing the public append/flush path.
  const backend = logger.backend;
  const flush = backend.flush.bind(backend);
  let injected = false;
  let lateFlush;
  backend.flush = async () => {
    await flush();
    if (!injected) {
      injected = true;
      // Cross flushBatch and flushQueued continuations, before drain.finally.
      queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => {
        logger.info('late record');
        lateFlush = Promise.all([logger.flush(), logger.flush()]);
      })));
    }
  };
  try {
    logger.info('first record');
    await logger.flush();
    assert.ok(lateFlush, 'the record must be appended before the earlier drain settles');
    await lateFlush;
    // Read synchronously so the scheduled background flush cannot hide a missing barrier.
    const events = readFileSync(join(root, 'app.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.map(event => event.message), ['first record', 'late record']);
    assert.equal(logger.getHealth().queued, 0);
    assert.equal(logger.getHealth().written, 2);
  } finally {
    await logger.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('application logger bounds its event queue and flushes retained events at shutdown', async () => {
  const root = await temporaryRoot();
  const logsDir = join(root, 'logs');
  const warnings = [];
  const warn = console.warn;
  try {
    await mkdir(logsDir, { recursive: true });
    console.warn = (...args) => warnings.push(args);
    const logger = new LogService({ logsDir });
    logger.initialize();
    logger.error('important', new Error('failure'));
    for (let index = 0; index < 1100; index += 1) logger.info(`queued-${index}`);
    assert.equal(logger.getHealth().status, 'degraded');
    assert.equal(logger.getHealth().dropped, 101);
    await Promise.all([logger.close(), logger.close()]);

    const events = await readEvents(logsDir);
    assert.equal(events.length, 1000);
    assert.equal(events[0].message, 'important');
    assert.equal(events[1].message, 'queued-101');
    assert.equal(events.at(-1).message, 'queued-1099');
    assert.equal(logger.getHealth().written, 1000);
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = warn;
    await rm(root, { recursive: true, force: true });
  }
});

test('Pino destination drops and failures are reported to the owning log service', async () => {
  const root = await temporaryRoot();
  let drops = 0;
  let failures = 0;
  const callbacks = { onDrop: () => { drops += 1; }, onError: () => { failures += 1; } };
  try {
    const dropping = new PinoJsonlBackend(join(root, 'drop.jsonl'), { ...callbacks, maxBufferedBytes: 64 });
    dropping.write('info', {}, 'oversized-record'.repeat(64));
    await dropping.flush();
    await dropping.close();
    assert.equal(drops, 1);

    class FailingDestination extends EventEmitter {
      destroyed = false;
      fd = 1;

      write() {
        queueMicrotask(() => {
          this.destroyed = true;
          this.emit('error', new Error('fixture destination failure'));
        });
      }

      flush(callback) {
        callback?.();
      }

      reopen() {}
      end() {}
    }

    const failing = new PinoJsonlBackend(join(root, 'failure.jsonl'), { ...callbacks, destination: new FailingDestination() });
    failing.write('error', {}, 'destination failure');
    await new Promise(resolve => setImmediate(resolve));
    await failing.close();
    assert.equal(failures, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('flush covers the captured byte watermark, not just the first drain or later writes', async () => {
  class ShortDrain extends EventEmitter {
    pending = [];
    written = [];
    fd = 1;
    destroyed = false;
    write(line) { this.pending.push(line); return true; }
    flush(done) {
      const line = this.pending.shift(); // In-flight batch drained; a shorter tail can remain.
      if (line !== undefined) { this.written.push(JSON.parse(line).message); this.emit('write', Buffer.byteLength(line)); }
      queueMicrotask(() => done());
    }
    end() { this.destroyed = true; this.emit('close'); }
  }
  const destination = new ShortDrain();
  const backend = new PinoJsonlBackend('unused', { destination, onDrop:assert.fail, onError:assert.fail });
  try {
    backend.write('info', {}, 'first');
    backend.write('info', {}, '短尾');
    const pending = backend.flush();
    backend.write('info', {}, 'after the barrier');
    await pending;
    assert.deepEqual(destination.written, ['first', '短尾']);
    assert.equal(destination.pending.length, 1);
  } finally { await backend.close(); }
});

test('a real in-flight SonicBoom write does not hide a shorter final record after flush', async () => {
  const root = await temporaryRoot();
  const path = join(root, 'tail.jsonl');
  const backend = new PinoJsonlBackend(path, { onDrop: assert.fail, onError: assert.fail });
  try {
    await backend.flush();
    backend.write('info', { large: 'X'.repeat(4096) }, 'in flight'); // cross the real batching threshold
    backend.write('info', {}, '短尾');
    await backend.flush();
    assert.deepEqual(readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line).message),
      ['in flight', '短尾']);
  } finally { await backend.close(); await rm(root, {recursive:true, force:true}); }
});
