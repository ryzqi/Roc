import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, existsSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import Database from 'better-sqlite3';
import { ToolMessage } from '@langchain/core/messages';
import { openFaultRuntime, streamedResponse } from './fixtures/agent-fault-runtime.mjs';

const directory = mkdtempSync(resolve('.runtime/agent-reliability-faults-'));
after(() => rmSync(directory, {recursive: true, force: true}));
const bundle = join(directory, 'api.mjs');
await build({stdin: {contents: `
  export * from './tests/unit/fixtures/agent-resume-test-api';
  export { createToolEffectIdempotencyMiddleware } from './src/main/services/deep-agent/tool-effect-idempotency';
  export { hashToolInput } from './src/main/services/deep-agent/tool-effect-store';
  export { getCapabilityOperationContext } from './src/main/kernel/capability-operation-context';
`, resolveDir: process.cwd(), sourcefile: 'agent-reliability-entry.ts'}, outfile: bundle,
  bundle: true, packages: 'external', platform: 'node', format: 'esm', loader: {'.md': 'text'}, logLevel: 'silent'});
const api = await import(pathToFileURL(bundle).href);

async function killAtBoundary(root, boundary) {
  const worker = spawn(process.execPath, [resolve('tests/integration/fixtures/agent-effect-crash-worker.mjs'), bundle, root, boundary],
    {stdio: ['ignore', 'pipe', 'pipe']});
  let output = '', errors = '', marker;
  const exited = new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', (code, signal) => resolve({code, signal}));
  });
  const deadline = setTimeout(() => worker.kill('SIGKILL'), 10_000);
  worker.stderr.on('data', chunk => { errors = (errors + chunk).slice(-16_384); });
  worker.stdout.on('data', chunk => {
    output += chunk;
    for (let end; (end = output.indexOf('\n')) !== -1;) {
      const line = output.slice(0, end); output = output.slice(end + 1);
      try {
        const value = JSON.parse(line);
        if (value.boundary === boundary) { marker = value; worker.kill('SIGKILL'); }
      } catch { /* Runtime log lines are not boundary markers. */ }
    }
  });
  try {
    const exit = await exited;
    assert.ok(marker, `worker failed to reach ${boundary}: ${errors || output}`);
    assert.deepEqual(exit, {code: null, signal: 'SIGKILL'});
    return marker;
  } finally {
    clearTimeout(deadline);
    if (worker.exitCode === null && worker.signalCode === null) { worker.kill('SIGKILL'); await exited; }
  }
}

function fileIdentity(path) {
  const {ino, size, mtimeMs, ctimeMs} = statSync(path);
  return {ino, size, mtimeMs, ctimeMs};
}

for (const boundary of ['reserved', 'in_progress', 'receipt_prepared', 'published_before_receipt', 'receipt_durable', 'succeeded']) {
  test(`SIGKILL at ${boundary} recovers the same WAL database without duplicating the write`, {timeout: 20_000}, async () => {
    const root = mkdtempSync(join(directory, `${boundary}-`));
    mkdirSync(join(root, 'workspace'));
    const path = join(root, 'workspace/result.txt');
    const {lease} = await killAtBoundary(root, boundary);
    const published = existsSync(path) ? fileIdentity(path) : null;
    const requests = [];
    const fixture = openFaultRuntime(api, root, async (_url, init) => {
      const request = JSON.parse(init.body); requests.push(request);
      assert.equal(requests.length, 1, 'checkpoint replay needs only the final provider answer');
      assert.ok(request.messages.some(message => message.role === 'tool' && message.tool_call_id === 'write-once'));
      return streamedResponse();
    });
    try {
      const run = fixture.db.prepare('SELECT id, thread_id, status FROM agent_runs').get();
      const started = {runId: run.id, threadId: run.thread_id};
      assert.equal(run.status, 'running', 'SIGKILL must bypass terminal lifecycle writes');
      assert.equal(fixture.db.pragma('integrity_check', {simple: true}), 'ok');
      const checkpoint = await fixture.checkpointer.getTuple({configurable: {thread_id: started.threadId}});
      assert.ok(checkpoint);
      assert.ok(checkpoint.checkpoint.channel_values.messages.some(message => message.tool_calls?.some(call => call.id === 'write-once')));
      assert.equal(checkpoint.checkpoint.channel_values.messages.some(message => message.tool_call_id === 'write-once'), false);
      assert.equal((checkpoint.pendingWrites ?? []).some(([, channel, value]) => channel === 'messages' &&
        (Array.isArray(value) ? value : [value]).some(message => message?.tool_call_id === 'write-once')), false,
      'the crash must precede both checkpoint and pending writes for the tool result');
      const status = () => fixture.db.prepare('SELECT status FROM agent_tool_effects').pluck().get();
      assert.equal(status(), boundary === 'reserved' ? 'reserved' : boundary === 'succeeded' ? 'succeeded' : 'in_progress');
      fixture.repository.reconcileStartupRuns(); fixture.ledger.reconcileStartup();
      assert.equal(fixture.repository.getRun(started.runId).status, 'interrupted');
      assert.equal(status(), boundary === 'reserved' ? 'failed_retryable' : boundary === 'succeeded' ? 'succeeded' : 'unknown');
      assert.throws(() => fixture.effectStore.finishSuccess(lease, {stale: true}), /lease_lost/);
      if (status() === 'unknown') await assert.rejects(fixture.runtime.resumeRun({kind: 'checkpoint', ...started}), /checkpoint_resume_unavailable/);
      const result = await fixture.runtime.reconcileRunEffects(started);
      if (boundary === 'in_progress') {
        assert.equal(result.canResume, false);
        assert.equal(result.unresolved.length, 1, 'dispatch without a receipt must remain uncertain');
        await assert.rejects(fixture.runtime.resumeRun({kind: 'checkpoint', ...started}), /checkpoint_resume_unavailable/);
        assert.equal(requests.length, 0);
        assert.equal(status(), 'unknown');
        assert.deepEqual(readdirSync(join(root, 'workspace')), []);
        return;
      }
      assert.equal(result.canResume, true);
      assert.deepEqual(result.unresolved, []);
      if (boundary === 'receipt_prepared') assert.equal(result.resolved[0].outcome, 'not_applied');
      if (['published_before_receipt', 'receipt_durable'].includes(boundary)) assert.equal(result.resolved[0].outcome, 'applied');
      const starts = [];
      const begin = fixture.effectStore.beginOperation.bind(fixture.effectStore);
      fixture.effectStore.beginOperation = input => { const result = begin(input); starts.push(result.kind); return result; };
      const done = Promise.withResolvers();
      fixture.eventBus.subscribe('agent.run.completed', event => done.resolve(event.payload));
      fixture.eventBus.subscribe('agent.run.failed', event => done.reject(new Error(JSON.stringify(event.payload))));
      await fixture.runtime.resumeRun({kind: 'checkpoint', ...started});
      await done.promise;
      await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
      assert.deepEqual(starts, [published === null ? 'execute' : 'replay']);
      assert.equal(readFileSync(path, 'utf8'), 'written once');
      if (published !== null) assert.deepEqual(fileIdentity(path), published, 'completed writes retain their inode and timestamps');
      assert.deepEqual(readdirSync(join(root, 'workspace')), ['result.txt'], 'no abandoned staging or duplicate artifact remains');
      assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM agent_runs').pluck().get(), 1);
      assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 1);
      assert.equal(status(), 'succeeded');
      assert.equal(fixture.repository.getRun(started.runId).status, 'completed');
    } finally { await fixture.close(); }
  });
}

test('a real SQLite writer lock after publication preserves uncertainty until receipt reconciliation', async () => {
  const root = mkdtempSync(join(directory, 'locked-publication-'));
  const file = join(root, 'agent.sqlite'), artifact = join(root, 'remote-effect.txt');
  const db = new Database(file, {timeout: 0});
  db.pragma('journal_mode = WAL');
  api.applyAgentDatabaseSchema(db);
  const competing = new Database(file, {timeout: 0});
  const store = new api.AgentToolEffectStore(db);
  const middleware = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
    capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
      idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
  const request = {toolCall: {name: 'publish', id: 'publish-once', args: {}, type: 'tool_call'}, runtime: {
    configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
  let calls = 0;
  const invoke = () => middleware.wrapToolCall(request, async () => {
    calls++;
    const context = api.getCapabilityOperationContext();
    appendFileSync(artifact, 'published\n');
    context.markSideEffectPublished();
    context.recordReceipt({schemaVersion: 1, kind: 'capability', phase: 'provider_confirmed', capabilityName: 'external.publish',
      capabilityVersion: 'v1', idempotencyKey: context.idempotencyKey, providerReceiptId: 'receipt-1', evidenceHash: null});
    competing.exec('BEGIN IMMEDIATE');
    return new ToolMessage({name: 'publish', tool_call_id: 'publish-once', content: 'published', status: 'success'});
  });
  try {
    await assert.rejects(invoke(), error => error.message.includes('agent_tool_effect_reconciliation_required') && error.cause.code === 'SQLITE_BUSY');
    competing.exec('ROLLBACK');
    await assert.rejects(invoke(), /agent_tool_effect_/);
    assert.equal(calls, 1);
    assert.equal(readFileSync(artifact, 'utf8'), 'published\n');
    store.markRestartedUnknown('run');
    const [record] = store.readUnresolvedOperations('run', 'thread');
    assert.equal(record.state.status, 'unknown');
    const reconciledResult = {kind: 'tool_message', name: 'publish', toolCallId: 'publish-once', content: 'verified published', status: 'success'};
    store.reconcilePersistedOperation({key: record, threadId: 'thread', expectedOperationId: record.state.operationId,
      expectedReceiptHash: record.state.receiptHash, expectedLeaseGeneration: record.state.leaseGeneration,
      receipt: {schemaVersion: 1, kind: 'resolution', source: 'operator', outcome: 'applied', operationId: record.state.operationId,
        reference: 'fixture-provider-receipt-1', evidenceHash: api.hashToolInput(reconciledResult),
        recordedAt: new Date().toISOString()},
      result: reconciledResult});
    assert.equal((await invoke()).content, 'verified published');
    assert.equal(calls, 1, 'unlocking SQLite must not repeat the external request');
    assert.equal(readFileSync(artifact, 'utf8'), 'published\n');
  } finally {
    if (competing.inTransaction) competing.exec('ROLLBACK');
    competing.close(); db.close();
  }
});
