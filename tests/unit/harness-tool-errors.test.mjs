import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { tool, ToolInputParsingException } from '@langchain/core/tools';
import { Command, GraphBubbleUp, GraphInterrupt } from '@langchain/langgraph';
import { createAgent, MiddlewareError, ToolInvocationError } from 'langchain';
import { z } from 'zod';
import Database from 'better-sqlite3';
import { testArtifacts } from '../../evaluation/tests/test-artifacts.mjs';

// One bundle preserves class identity between the middleware and its errors.
const root = testArtifacts('harness-tool-errors');
const outfile = join(root, 'api.mjs');
await build({
  stdin: { contents: `
    export * from './src/main/services/forge-guardrails/middleware/tool-resolution';
    export * from './src/main/services/forge-guardrails/middleware/tool-runtime-errors';
    export * from './src/main/services/forge-guardrails/middleware/forge-tiered-compaction';
    export * from './src/main/services/forge-guardrails/errors';
    export * from './src/main/services/forge-guardrails/message-tags';
    export * from './src/main/services/forge-guardrails/state-schema';
    export { RocDomainError } from './src/main/services/errors';
    export { createRocContextCompactionMiddleware } from './src/main/services/deep-agent/context/context-compaction-pipeline';
    export { createRunUsageMiddleware } from './src/main/services/deep-agent/run-usage-middleware';
    export { createToolEffectIdempotencyMiddleware } from './src/main/services/deep-agent/tool-effect-idempotency';
    export { drainToolEffectExecutions } from './src/main/services/deep-agent/tool-effect-execution-scope';
    export { AgentToolEffectStore } from './src/main/services/deep-agent/tool-effect-store';
    export { applyAgentDatabaseSchema } from './src/main/infrastructure/database-schemas';
    export { getCapabilityOperationContext } from './src/main/kernel/capability-operation-context';
  `, resolveDir: process.cwd(), sourcefile: 'harness-tool-errors-entry.ts' },
  outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent'
});
const api = await import(outfile);
const runtime = api.createToolRuntimeErrorMiddleware();
const resolution = api.createToolResolutionMiddleware();
const request = (name = 'read_record', id = 'call-1') => ({
  toolCall: { name, id, args: {}, type: 'tool_call' },
  runtime: { signal: new AbortController().signal }
});
const rejectWith = error => async () => { throw error; };
const wrapped = error => MiddlewareError.wrap(MiddlewareError.wrap(error, 'inner'), 'outer');

test('uncertain effects escape tool feedback and block a fresh call with the same intent', async () => {
  for (const reportedError of [false, true]) {
    const db = new Database(':memory:');
    api.applyAgentDatabaseSchema(db);
    const store = new api.AgentToolEffectStore(db);
    const effects = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
      capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
        idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
    let calls = 0;
    const invoke = id => {
      const input = request('publish', id);
      input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
      return runtime.wrapToolCall(input, a => effects.wrapToolCall(a, async () => {
        calls++;
        api.getCapabilityOperationContext().markSideEffectPublished();
        if (reportedError) return new ToolMessage({name: 'publish', content: 'response lost', tool_call_id: id, status: 'error'});
        throw wrapped(new Error('response lost'));
      }));
    };
    try {
      await assert.rejects(invoke('first'), /agent_tool_effect_reconciliation_required/);
      await assert.rejects(invoke('fresh-id'), /agent_tool_effect_reconciliation_required/);
      assert.equal(calls, 1);
      assert.deepEqual(db.prepare('SELECT status FROM agent_tool_effects').all(), [{status: 'unknown'}]);
    } finally { db.close(); }
  }
});

test('effect finalization failures escape model feedback without a second state transition', async () => {
  for (const method of ['finishSuccess', 'finishUnknown']) {
    const db = new Database(':memory:');
    api.applyAgentDatabaseSchema(db);
    const store = new api.AgentToolEffectStore(db);
    const storageError = new Error('SQLITE_IOERR');
    let transitions = 0;
    store[method] = () => { transitions++; throw storageError; };
    const effects = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
      capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
        idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
    const input = request('publish');
    input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
    try {
      await assert.rejects(runtime.wrapToolCall(input, a => effects.wrapToolCall(a, async () => {
        api.getCapabilityOperationContext().markSideEffectPublished();
        return new ToolMessage({name: 'publish', tool_call_id: 'call-1', content: 'result',
          status: method === 'finishSuccess' ? 'success' : 'error'});
      })), error => error.message.includes('agent_tool_effect_reconciliation_required') && error.cause === storageError);
      assert.equal(transitions, 1);
      assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'in_progress');
    } finally { db.close(); }
  }
});

test('failed start releases only a reservation that never entered execution', async () => {
  for (const committed of [false, true]) {
    const db = new Database(':memory:');
    api.applyAgentDatabaseSchema(db);
    const store = new api.AgentToolEffectStore(db);
    const markStarted = store.markStarted.bind(store);
    const failure = new Error('SQLITE_BUSY');
    store.markStarted = lease => { if (committed) markStarted(lease); throw failure; };
    const effects = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
      capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
        idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
    const input = request('publish');
    input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
    let calls = 0;
    const invoke = () => effects.wrapToolCall(input, async () => {
      calls++;
      return new ToolMessage({name: 'publish', tool_call_id: 'call-1', content: 'published'});
    });
    try {
      await assert.rejects(invoke(), committed ? /agent_tool_effect_reconciliation_required/ : error => error === failure);
      assert.equal(calls, 0);
      assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), committed ? 'in_progress' : 'failed_retryable');
      store.markStarted = markStarted;
      if (!committed) {
        await invoke();
        assert.equal(calls, 1);
        assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'succeeded');
      }
    } finally { db.close(); }
  }
});

test('SQLite lock before dispatch releases the reservation and permits exactly one later execution', async () => {
  const path = join(root, 'reservation-lock.db');
  const db = new Database(path, {timeout: 0});
  api.applyAgentDatabaseSchema(db);
  const competing = new Database(path, {timeout: 0});
  const store = new api.AgentToolEffectStore(db);
  const markStarted = store.markStarted.bind(store);
  store.markStarted = lease => {
    competing.exec('BEGIN IMMEDIATE');
    try { markStarted(lease); } finally { competing.exec('ROLLBACK'); }
  };
  const effects = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
    capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
      idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}});
  const input = request('publish');
  input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
  let calls = 0;
  const invoke = () => effects.wrapToolCall(input, async () => {
    calls++;
    return new ToolMessage({name: 'publish', tool_call_id: 'call-1', content: 'published'});
  });
  try {
    await assert.rejects(invoke(), error => error.code === 'SQLITE_BUSY');
    assert.equal(calls, 0);
    assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'failed_retryable');
    store.markStarted = markStarted;
    await invoke();
    await invoke();
    assert.equal(calls, 1);
  } finally { competing.close(); db.close(); }
});

test('parallel calls cannot reserve the same external intent before the first call settles', async () => {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  const store = new api.AgentToolEffectStore(db);
  const operation = {runId: 'run', threadId: 'thread', executionPath: 'main', checkpointId: 'checkpoint',
    toolCallId: 'first', toolName: 'publish', canonicalToolIdentity: 'external.publish', toolVersion: 'v1',
    args: {body: 'once'}, effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'};
  try {
    const {lease} = store.beginOperation(operation);
    assert.throws(() => store.beginOperation({...operation, toolCallId: 'second'}), /reconciliation_required/);
    store.markStarted(lease);
    assert.throws(() => store.beginOperation({...operation, toolCallId: 'second'}), /reconciliation_required/);
    store.finishSuccess(lease, {ok: true});
    assert.equal(store.beginOperation({...operation, toolCallId: 'second'}).kind, 'execute');
  } finally { db.close(); }
});

test('draining an execution waits for parallel effects and closes old middleware before recovery', async () => {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  const store = new api.AgentToolEffectStore(db);
  const options = {runId: 'run', threadId: 'thread', store,
    capabilityManifest: {tools: [{modelVisibleName: 'publish', canonicalIdentity: 'external.publish', toolVersion: 'v1',
      idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'manual_confirmation'}]}};
  const effects = api.createToolEffectIdempotencyMiddleware(options);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const input = request('publish');
  input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
  const pending = effects.wrapToolCall(input, async () => {
    api.getCapabilityOperationContext().markSideEffectPublished();
    entered.resolve();
    await release.promise;
    return new ToolMessage({name: 'publish', tool_call_id: 'call-1', content: 'published'});
  });
  try {
    await entered.promise;
    let drained = false;
    const drain = api.drainToolEffectExecutions(store, 'run').then(() => { drained = true; });
    await Promise.resolve();
    assert.equal(drained, false);
    await assert.rejects(effects.wrapToolCall(input, () => assert.fail('closed scope dispatched')), /execution_stopped/);
    assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'in_progress');
    release.resolve(); await pending; await drain;
    assert.equal(db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'succeeded');
    await assert.rejects(effects.wrapToolCall(input, () => assert.fail('old scope reopened')), /execution_stopped/);
    const resumed = api.createToolEffectIdempotencyMiddleware(options);
    assert.equal((await resumed.wrapToolCall(input, () => assert.fail('replay dispatched'))).content, 'published');
  } finally { release.resolve(); await pending; db.close(); }
});

test('resolution failures preserve call identity and recovery guidance with truthful status and redaction', async () => {
  const error = new api.RocToolResolutionError('Unknown previewId token=fixture-secret. Call propose_background_task first.');
  for (const failure of [error, wrapped(error)]) {
    const result = await runtime.wrapToolCall(request('schedule_background_task'), input =>
      resolution.wrapToolCall(input, rejectWith(failure)));
    assert.equal(result.status, 'error');
    assert.equal(result.tool_call_id, 'call-1');
    assert.equal(result.name, 'schedule_background_task');
    assert.equal(api.readForgeMessageTag(result), 'forge:tool_resolution');
    assert.match(result.content, /^\[ToolResolutionError\].*\[REDACTED\]/);
    assert.match(result.content, /Call propose_background_task first/);
    assert.doesNotMatch(result.content, /fixture-secret/);
  }
});

test('resolution error tags still protect feedback from tiered compaction', async () => {
  const result = await resolution.wrapToolCall(request(), rejectWith(new api.RocToolResolutionError('Correct the record id. '.repeat(30))));
  api.markIterationOnMessage(result, 0);
  const ordinary = api.markIterationOnMessage(new ToolMessage({ content: 'old output'.repeat(40), tool_call_id: 'old' }), 0);
  const paired = new ToolMessage({content: 'paired'.repeat(1000), tool_call_id: 'bound'});
  const parent = new AIMessage({content: '', tool_calls: [{name: 'read_file', id: 'bound', args: {}}]});
  const messages = [new HumanMessage('Read a record.'), ordinary, result, parent, paired,
    api.markIterationOnMessage(new AIMessage('Continue.'), 3)];
  const original = result.content;
  for (const edit of api.createForgeTieredCompactionEdits({ capacityTokens: 1, keepRecent: 0 })) {
    await edit.apply({ messages, countTokens: async () => 100 });
  }
  assert.ok(messages.includes(result));
  assert.equal(result.content, original);
  assert.equal(result.status, 'error');
  assert.equal(messages.some(message => message.tool_call_id === 'old'), false);
  assert.ok(messages.includes(paired));
});

test('repeat guidance is metered for one batch without rewriting evidence or the saved system prompt', async () => {
  const ledger = {reserve() {}, settle() {}, recordProgress() {return 'repeated_result';}};
  const usage = api.createRunUsageMiddleware(ledger, 'run', {}, {});
  const original = new ToolMessage({id: 'message', name: 'read_file', tool_call_id: 'call-1',
    content: [{type: 'text', text: 'observed evidence'}], artifact: {path: 'file'}, status: 'success',
    response_metadata: {source: 'local'}});
  const repeated = await usage.wrapToolCall(request('read_file'), async () => original);
  assert.deepEqual(repeated.content, original.content);
  assert.deepEqual(repeated.artifact, original.artifact);
  assert.equal(repeated.status, original.status);
  assert.equal(repeated.response_metadata.source, 'local');
  assert.equal(original.response_metadata.roc_repeated_result, undefined);
  const sizes = [];
  const pipeline = api.createRocContextCompactionMiddleware({capacityProfile: {contextWindowTokens: 10000},
    tokenCounter: {countText: async text => {sizes.push(text); return {tokens: text.length};},
      countMessages: async () => ({tokens: 20})}});
  const systemMessage = new SystemMessage('System policy');
  const forward = messages => pipeline.wrapModelCall({messages, tools: [], systemMessage}, value => value);
  const current = await forward([repeated, original]);
  assert.match(current.systemMessage.content, /report what was delivered/);
  assert.ok(sizes.some(value => value.includes('report what was delivered')));
  assert.equal(systemMessage.content, 'System policy');
  assert.equal((await forward([repeated, new AIMessage('New work'), original])).systemMessage, systemMessage);
});

test('resolution middleware passes unrelated failures and successful results through unchanged', async () => {
  const error = wrapped(new Error('unexpected'));
  await assert.rejects(resolution.wrapToolCall(request(), rejectWith(error)), actual => actual === error);
  const success = new ToolMessage({ content: 'record found', tool_call_id: 'call-1', status: 'success' });
  for (const middleware of [runtime, resolution]) {
    assert.equal(await middleware.wrapToolCall(request(), async () => success), success);
  }
});

test('both error boundaries keep deterministic fallback ids', async () => {
  for (const [middleware, error] of [[resolution, new api.RocToolResolutionError('missing record')], [runtime, new Error('failed')]]) {
    const input = request();
    delete input.toolCall.id;
    assert.equal((await middleware.wrapToolCall(input, rejectWith(error))).tool_call_id, 'unknown_read_record');
  }
});

test('resolution failure settles usage as failed and keeps idempotency failure non-retryable', async () => {
  const settlements = [], progress = [], effectFailures = [], reservedCalls = [];
  let reservations = 0, starts = 0;
  const ledger = {
    reserve: (...args) => { reservations++; reservedCalls.push(args[2]); }, settle: (...args) => settlements.push(args),
    recordProgress: (...args) => progress.push(args)
  };
  const usage = api.createRunUsageMiddleware(ledger, 'run', {}, {});
  const effects = api.createToolEffectIdempotencyMiddleware({ runId: 'run', threadId: 'thread',
    capabilityManifest: { tools: [{ modelVisibleName: 'task', canonicalIdentity: 'agent.task', toolVersion: 'v1',
      idempotencyStrategy: 'tool_call', effectClass: 'workspace_mutation', reconcileStrategy: 'retry_safe' }] },
    store: {
      beginOperation: () => ({ kind: 'execute', lease: { operationId: 'operation', idempotencyKey: 'key',
        toolCallId: 'call-1', toolName: 'task', canonicalToolIdentity: 'agent.task', toolVersion: 'v1',
        attemptId: 'attempt', leaseGeneration: 1 } }),
      markStarted: () => starts++, finishError: (...args) => effectFailures.push(args),
      finishSuccess: () => assert.fail('resolution failure must never record success')
    }
  });
  const input = request('task');
  input.toolCall.args = { description: 'Read the record.', subagent_type: 'research' };
  input.runtime.configurable = { checkpoint_ns: 'tools:fixture', checkpoint_map: { '': 'checkpoint' }, ls_agent_type: 'root' };
  const error = new api.RocToolResolutionError('Missing record id.');
  // Match the production nesting: usage > runtime > resolution > idempotency.
  const result = await usage.wrapToolCall(input, a => runtime.wrapToolCall(a, b =>
    resolution.wrapToolCall(b, c => effects.wrapToolCall(c, rejectWith(error)))));
  assert.equal(result.status, 'error');
  assert.equal(reservations, 1);
  // No configured child policy means no permissions can be inferred from its name.
  assert.deepEqual(reservedCalls[0].envelope.permissions, []);
  assert.equal(reservedCalls[0].envelope.parentRunId, 'run');
  assert.equal(starts, 1);
  assert.equal(settlements.length, 1);
  assert.deepEqual(settlements[0][5], { outcomeStatus: 'failed', failureCode: 'child_task_reported_error' });
  assert.equal(progress[0][3].status, 'error');
  assert.equal(effectFailures.length, 1);
  assert.equal(effectFailures[0][1], error);
  assert.equal(effectFailures[0][2], false);
});

test('runtime errors redact Error fields, non-Error strings and domain recovery actions', async () => {
  const failures = [
    new Error('Authorization: Bearer fixture-bearer'),
    Object.assign(new Error('api_key=fixture-key'), { name: 'Error password=fixture-name' }),
    'credential=fixture-string',
    { toString: () => 'token=fixture-object' },
    new api.RocDomainError({ code: 'record_unavailable', category: 'validation', retryable: false,
      message: 'token=fixture-domain', userAction: 'Update credential=fixture-action in settings.' }),
    new api.RocDomainError({ code: 'record_missing', category: 'validation', retryable: false, message: 'password=fixture-domain' })
  ];
  for (const error of failures) {
    const result = await runtime.wrapToolCall(request(), rejectWith(error instanceof Error ? wrapped(error) : error));
    assert.equal(result.status, 'error');
    assert.equal(result.name, 'read_record');
    assert.equal(result.tool_call_id, 'call-1');
    assert.match(result.content, /\[REDACTED\]/);
    assert.doesNotMatch(result.content, /fixture-/);
    if (error.userAction) {
      assert.match(result.content, /\[RocToolError\] record_unavailable/);
      assert.match(result.content, /Update credential=\[REDACTED\] in settings/);
    }
  }
});

test('schema feedback recognizes only parsing exceptions and omits raw invocation arguments and stacks', async () => {
  const parsing = new ToolInputParsingException('Expected integer at limit; token=fixture-schema', 'raw-private-output');
  const invocation = new ToolInvocationError(parsing, { name: 'read_record', args: { private: 'raw-private-argument' } });
  for (const error of [parsing, invocation, wrapped(invocation)]) {
    const result = await runtime.wrapToolCall(request(), rejectWith(error));
    assert.match(result.content, /Invalid tool arguments: Expected integer at limit/);
    assert.match(result.content, /Check the tool schema and correct required fields, value types, and allowed values/);
    assert.match(result.content, /\[REDACTED\]/);
    assert.doesNotMatch(result.content, /fixture-schema|raw-private|kwargs|\n\s+at /);
  }
  for (const error of [new Error('Received tool input did not match expected schema'),
    Object.assign(new Error('implementation failed'), { name: 'ToolInputParsingException' })]) {
    const result = await runtime.wrapToolCall(request(), rejectWith(error));
    assert.doesNotMatch(result.content, /Invalid tool arguments|Check the tool schema/);
  }
});

test('installed agent feeds a redacted schema failure back to the model, then executes only corrected arguments', async () => {
  let modelCalls = 0, toolCalls = 0;
  const readRecord = tool(async ({ limit }) => { toolCalls++; return `read ${limit}`; }, {
    name: 'read_record', description: 'Read records.', schema: z.object({ limit: z.number().int() })
  });
  class Model extends BaseChatModel {
    _llmType() { return 'harness-tool-error-regression'; }
    bindTools() { return this; }
    async _generate(messages) {
      assert.ok(++modelCalls <= 3, 'model must recover in one corrected call');
      if (modelCalls === 2) {
        const result = messages.find(message => message.tool_call_id === 'invalid');
        assert.equal(result?.status, 'error');
        assert.match(result.content, /Invalid tool arguments/);
        assert.match(result.content, /limit/);
        assert.match(result.content, /Check the tool schema/);
        assert.doesNotMatch(result.content, /fixture-secret|raw-private-argument|kwargs|\n\s+at /);
        assert.equal(toolCalls, 0, 'invalid arguments must never reach the tool');
      }
      if (modelCalls === 3) {
        assert.equal(messages.find(message => message.tool_call_id === 'corrected')?.content, 'read 2');
      }
      const message = modelCalls === 3 ? new AIMessage('Done.') : new AIMessage({ content: '', tool_calls: [{
        id: modelCalls === 1 ? 'invalid' : 'corrected', name: 'read_record', type: 'tool_call',
        args: modelCalls === 1 ? { limit: 'token=fixture-secret', private: 'raw-private-argument' } : { limit: 2 }
      }] });
      return { generations: [{ text: '', message }] };
    }
  }
  const agent = createAgent({ model: new Model({ maxRetries: 0 }), tools: [readRecord], middleware: [runtime, resolution] });
  await agent.invoke({ messages: [new HumanMessage('Read two records.')] });
  assert.equal(modelCalls, 3);
  assert.equal(toolCalls, 1);
});

test('graph control flow and existing cancellation forms propagate unchanged', async () => {
  const failures = [new GraphBubbleUp('bubble'), new GraphInterrupt([{ value: 'approval needed', id: 'approval' }]),
    Object.assign(new Error('cancelled'), { name: 'AbortError' }), new Error('AbortError: cancelled'), new Error('Cancel requested')];
  for (const failure of failures) {
    for (const error of [failure, wrapped(failure)]) {
      for (const middleware of [runtime, resolution]) {
        await assert.rejects(middleware.wrapToolCall(request(), rejectWith(error)), actual => actual === error);
      }
    }
  }
});

for (const name of ['web_search', 'web_read']) {
  test(`${name} exceptions become redacted tool feedback without agent-level retries`, async () => {
    let attempts = 0;
    const result = await runtime.wrapToolCall(request(name), async () => {
      attempts++;
      throw wrapped(new TypeError('fetch failed Authorization: Bearer fixture-search-secret'));
    });
    assert.equal(attempts, 1);
    assert.equal(result.status, 'error');
    assert.equal(result.name, name);
    assert.match(result.content, /\[REDACTED\]/);
    assert.doesNotMatch(result.content, /fixture-search-secret/);
  });
}

test('a wrapped child error remains a failed settlement, not a completed Command', async () => {
  const settlements = [];
  const usage = api.createRunUsageMiddleware({reserve() {}, settle: (...args) => settlements.push(args), recordProgress() {}}, 'run', {}, {});
  const input = request('task');
  input.toolCall.args = {description: 'Read the source.', subagent_type: 'general-purpose'};
  input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
  const message = new ToolMessage({name: 'task', tool_call_id: 'call-1', content: 'Unavailable', status: 'error'});
  const command = new Command({update: {messages: [message]}});
  assert.equal(await usage.wrapToolCall(input, async () => command), command);
  assert.deepEqual(settlements[0][5], {outcomeStatus: 'failed', failureCode: 'child_task_reported_error'});
});

test('an unrelated wrapped task reply cannot complete the current child', async () => {
  const settlements = [];
  const usage = api.createRunUsageMiddleware({reserve() {}, settle: (...args) => settlements.push(args), recordProgress() {}}, 'run', {}, {});
  const input = request('task');
  input.toolCall.args = {description: 'Read the source.', subagent_type: 'general-purpose'};
  input.runtime.configurable = {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'};
  const message = new ToolMessage({name: 'task', tool_call_id: 'different-child', content: 'Done'});
  await assert.rejects(usage.wrapToolCall(input, async () => new Command({update: {messages: [message]}})),
    /run_child_task_result_invalid/);
  assert.equal(settlements[0][3], 'unknown');
  assert.equal(settlements[0][5].outcomeStatus, 'failed');
});
