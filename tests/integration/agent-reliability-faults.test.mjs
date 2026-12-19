import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, existsSync, appendFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import Database from 'better-sqlite3';
import { ToolMessage } from '@langchain/core/messages';
import { openFaultRuntime, streamedResponse, streamedModelResponse } from './fixtures/agent-fault-runtime.mjs';
import { openRocModel } from '../../evaluation/lib/roc-model.mjs';
import { frozenV1Commit, frozenV1SourcePlugin } from '../../evaluation/lib/tool-exposure/frozen-v1-source.mjs';

const realModel = process.env.ROC_FAULT_REAL_MODEL === '1';
const frozenV1 = process.env.ROC_FAULT_FROZEN_V1 === '1';
if (realModel && !process.env.ROC_FAULT_ARTIFACT_DIR) throw new Error('live_fault_artifact_directory_required');
const directory = realModel ? resolve(process.env.ROC_FAULT_ARTIFACT_DIR) : mkdtempSync(resolve('.runtime/agent-reliability-faults-'));
if (realModel) mkdirSync(directory);
else after(() => rmSync(directory, {recursive: true, force: true}));
const host = realModel ? await openRocModel() : undefined;
if (host) after(() => host.close());
async function completeActualModel(body, root, phase) {
  assert.equal(body.model, host.identity.model);
  const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const record = value => appendFileSync(join(root, 'provider-transport.jsonl'), JSON.stringify(value) + '\n', {mode: 0o600});
  record({type: 'dispatch', phase, requestHash, body, startedAt: new Date().toISOString()});
  const response = await host.complete(body, new AbortController().signal);
  record({type: 'completed', phase, requestHash, responseHash: createHash('sha256').update(JSON.stringify(response)).digest('hex'),
    response, completedAt: new Date().toISOString()});
  return response;
}
const bundle = join(directory, 'api.mjs');
await build({stdin: {contents: `
  export * from './tests/unit/fixtures/agent-resume-test-api';
  export { createToolEffectIdempotencyMiddleware } from './src/main/services/deep-agent/tool-effect-idempotency';
  export { hashToolInput } from './src/main/services/deep-agent/tool-effect-store';
  export { getCapabilityOperationContext } from './src/main/kernel/capability-operation-context';
`, resolveDir: process.cwd(), sourcefile: 'agent-reliability-entry.ts'}, outfile: bundle,
  bundle: true, packages: 'external', platform: 'node', format: 'esm', loader: {'.md': 'text'}, logLevel: 'silent',
  ...(frozenV1 ? {plugins: [frozenV1SourcePlugin({allSource: true, evaluation: true})]} : {})});
const api = await import(pathToFileURL(bundle).href);
if (host) writeFileSync(join(directory, 'protocol.json'), JSON.stringify({evidenceClass: 'controlled-model', model: host.identity,
  sourceCommit: frozenV1 ? frozenV1Commit : null, sourceSha256: createHash('sha256').update(readFileSync(bundle)).digest('hex'),
  additionalLimits: null, scope: 'Six native workspace-write SIGKILL boundaries; not a full scientific holdout.'}, null, 2) + '\n', {mode: 0o600});

async function killAtBoundary(root, boundary) {
  const modelPath = join(root, 'model.json');
  if (host) writeFileSync(modelPath, JSON.stringify(host.identity), {mode: 0o600});
  const worker = spawn(process.execPath, [resolve('tests/integration/fixtures/agent-effect-crash-worker.mjs'), bundle, root, boundary,
    ...(host ? [modelPath] : [])], {stdio: [host ? 'pipe' : 'ignore', 'pipe', 'pipe']});
  let output = '', errors = '', marker, modelFailure;
  const dispatches = [];
  const exited = new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', (code, signal) => resolve({code, signal}));
  });
  const deadline = host ? undefined : setTimeout(() => worker.kill('SIGKILL'), 10_000);
  worker.stderr.on('data', chunk => { errors = (errors + chunk).slice(-16_384); });
  worker.stdout.on('data', chunk => {
    output += chunk;
    for (let end; (end = output.indexOf('\n')) !== -1;) {
      const line = output.slice(0, end); output = output.slice(end + 1);
      try {
        const value = JSON.parse(line);
        if (host && value.type === 'model_request') {
          const dispatch = completeActualModel(value.body, root, 'before-crash').then(response => {
            worker.stdin.write(JSON.stringify({id: value.id, response}) + '\n');
          }).catch(error => { modelFailure = error; worker.kill('SIGKILL'); });
          dispatches.push(dispatch);
        }
        if (value.boundary === boundary) { marker = value; worker.kill('SIGKILL'); }
      } catch { /* Runtime log lines are not boundary markers. */ }
    }
  });
  try {
    const exit = await exited;
    await Promise.all(dispatches);
    assert.equal(modelFailure, undefined, 'actual model dispatch must complete before a native effect boundary');
    if (host) writeFileSync(join(root, 'process.json'), JSON.stringify({pid: worker.pid, ...exit, marker}) + '\n', {mode: 0o600});
    assert.ok(marker, `worker failed to reach ${boundary}: ${errors || output}`);
    assert.deepEqual(exit, {code: null, signal: 'SIGKILL'});
    return marker;
  } finally {
    if (deadline !== undefined) clearTimeout(deadline);
    if (worker.exitCode === null && worker.signalCode === null) { worker.kill('SIGKILL'); await exited; }
  }
}

function fileIdentity(path) {
  const {ino, size, mtimeMs, ctimeMs} = statSync(path);
  return {ino, size, mtimeMs, ctimeMs};
}

for (const boundary of ['reserved', 'in_progress', 'receipt_prepared', 'published_before_receipt', 'receipt_durable', 'succeeded']) {
  test(`SIGKILL at ${boundary} recovers the same WAL database without duplicating the write`, realModel ? {} : {timeout: 20_000}, async () => {
    const root = mkdtempSync(join(directory, `${boundary}-`));
    mkdirSync(join(root, 'workspace'));
    const path = join(root, 'workspace/result.txt');
    const {lease} = await killAtBoundary(root, boundary);
    const published = existsSync(path) ? fileIdentity(path) : null;
    const requests = [];
    let writeCallId = 'write-once';
    const fixture = openFaultRuntime(api, root, async (_url, init) => {
      const request = JSON.parse(init.body); requests.push(request);
      assert.equal(requests.length, 1, 'checkpoint replay needs only the final provider answer');
      assert.ok(request.messages.some(message => message.role === 'tool' && message.tool_call_id === writeCallId));
      return host ? streamedModelResponse(await completeActualModel(request, root, 'after-restart')) : streamedResponse();
    }, {modelIdentity: host?.identity});
    try {
      const run = fixture.db.prepare('SELECT id, thread_id, status FROM agent_runs').get();
      const started = {runId: run.id, threadId: run.thread_id};
      assert.equal(run.status, 'running', 'SIGKILL must bypass terminal lifecycle writes');
      assert.equal(fixture.db.pragma('integrity_check', {simple: true}), 'ok');
      const checkpoint = await fixture.checkpointer.getTuple({configurable: {thread_id: started.threadId}});
      assert.ok(checkpoint);
      const calls = checkpoint.checkpoint.channel_values.messages.flatMap(message => message.tool_calls ?? []).filter(call => call.name === 'write_file');
      assert.equal(calls.length, 1, 'exactly one native write call must precede the crash');
      if (host) writeCallId = calls[0].id;
      assert.equal(calls[0].id, writeCallId);
      assert.equal(checkpoint.checkpoint.channel_values.messages.some(message => message.tool_call_id === writeCallId), false);
      assert.equal((checkpoint.pendingWrites ?? []).some(([, channel, value]) => channel === 'messages' &&
        (Array.isArray(value) ? value : [value]).some(message => message?.tool_call_id === writeCallId)), false,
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
