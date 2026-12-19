import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {BaseChatModel} from '@langchain/core/language_models/chat_models';
import {AIMessage, HumanMessage, ToolMessage} from '@langchain/core/messages';
import {tool, ToolInputParsingException} from '@langchain/core/tools';
import {GraphInterrupt, MemorySaver} from '@langchain/langgraph';
import {createAgent} from 'langchain';
import {z} from 'zod';
import {z as z3} from 'zod/v3';
import {testArtifacts} from '../../evaluation/tests/test-artifacts.mjs';

const root = testArtifacts('tool-input-preflight');
const outfile = join(root, 'api.mjs');
await build({stdin: {contents: `
  export {createToolEffectIdempotencyMiddleware} from './src/main/services/deep-agent/tool-effect-idempotency';
  export {createToolRuntimeErrorMiddleware} from './src/main/services/forge-guardrails/middleware/tool-runtime-errors';
  export {AgentToolEffectStore, hashToolInput} from './src/main/services/deep-agent/tool-effect-store';
  export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {getCapabilityOperationContext} from './src/main/kernel/capability-operation-context';
  export {createPreparedToolEffectMiddleware, createFinalToolGuardMiddleware} from './src/main/services/deep-agent/prepared-tool-effect';
  export {createToolProtocolMiddleware} from './src/main/services/deep-agent/tool-protocol';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', logLevel: 'silent'});
const api = await import(outfile);

function fixture(runtime) {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  const store = new api.AgentToolEffectStore(db);
  const effects = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
    capabilityManifest: {tools: [{modelVisibleName: runtime.name, canonicalIdentity: `builtin:${runtime.name}`,
      toolVersion: 'v1', idempotencyStrategy: 'tool_call', effectClass: 'workspace_mutation', reconcileStrategy: 'manual_confirmation'}]}});
  const errors = api.createToolRuntimeErrorMiddleware();
  const invoke = (args, id = 'edit') => {
    const request = {tool: runtime, toolCall: {name: runtime.name, args, id, type: 'tool_call'},
      runtime: {configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
    return errors.wrapToolCall(request, outer => effects.wrapToolCall(outer, inner => runtime.invoke(inner.toolCall)));
  };
  return {db, store, effects, errors, invoke};
}

for (const [name, schema] of [
  ['Zod 4', z.object({expected_version: z.string().regex(/^[a-f0-9]{64}$/u)})],
  ['Zod 3', z3.object({expected_version: z3.string().regex(/^[a-f0-9]{64}$/u)})],
  ['JSON Schema', {type: 'object', properties: {expected_version: {type: 'string', pattern: '^[a-f0-9]{64}$'}},
    required: ['expected_version'], additionalProperties: false}]
]) test(`${name} invalid arguments never reserve an effect and corrected arguments can reuse the call ID`, async () => {
  let writes = 0;
  const runtime = tool(() => {writes++; return 'written';}, {name: 'edit_file', description: 'Edit file.', schema});
  const f = fixture(runtime);
  try {
    const rejected = await f.invoke({expected_version: 'a'.repeat(16)});
    assert.equal(rejected.status, 'error');
    assert.match(rejected.content, /Invalid tool arguments/);
    assert.match(rejected.content, /expected_version/);
    assert.equal(writes, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 0);
    assert.equal((await f.invoke({expected_version: 'a'.repeat(64)})).content, 'written');
    assert.equal(writes, 1);
    assert.deepEqual(f.db.prepare('SELECT status, attempt_count FROM agent_tool_effects').all(), [{status: 'succeeded', attempt_count: 1}]);
  } finally {f.db.close();}
});

test('preflight preserves raw arguments and leaves defaulting and transformation to the invoked tool', async () => {
  let received;
  const runtime = tool(args => {received = args; return 'written';}, {name: 'publish', description: 'Publish.',
    schema: z.object({text: z.string().transform(text => `${text}!`), label: z.string().default('default')})});
  const f = fixture(runtime), args = {text: 'original'};
  try {
    await f.invoke(args);
    assert.deepEqual(args, {text: 'original'});
    assert.deepEqual(received, {text: 'original!', label: 'default'});
    const record = f.db.prepare('SELECT input_hash FROM agent_tool_effects').get();
    assert.equal(record.input_hash, api.hashToolInput({name: runtime.name, args}));
  } finally {f.db.close();}
});

test('a parsing exception raised after dispatch stays unknown and blocks another execution', async () => {
  let writes = 0;
  const runtime = tool(() => {
    writes++;
    api.getCapabilityOperationContext().markSideEffectPublished();
    throw new ToolInputParsingException('Provider output failed to parse', 'private-result');
  }, {name: 'publish', description: 'Publish.', schema: z.object({text: z.string()})});
  const f = fixture(runtime);
  try {
    await assert.rejects(f.invoke({text: 'once'}), /agent_tool_effect_reconciliation_required/);
    await assert.rejects(f.invoke({text: 'once'}, 'fresh'), /agent_tool_effect_reconciliation_required/);
    assert.equal(writes, 1);
    assert.deepEqual(f.db.prepare('SELECT status FROM agent_tool_effects').all(), [{status: 'unknown'}]);
  } finally {f.db.close();}
});

test('preflight propagates graph interruption and cancellation before any effect reservation', async () => {
  for (const error of [new GraphInterrupt([{value: 'approval', resumable: true, ns: []}]),
    Object.assign(new Error('cancelled'), {name: 'AbortError'})]) {
    const runtime = tool(() => assert.fail('interrupted validation must not dispatch'), {name: 'publish', description: 'Publish.',
      schema: z.object({text: z.string().transform(async () => {throw error;})})});
    const f = fixture(runtime);
    try {
      await assert.rejects(f.invoke({text: 'original'}), caught => caught === error);
      assert.equal(f.db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 0);
    } finally {f.db.close();}
  }
});

test('abort during asynchronous validation never reserves or dispatches an effect', async () => {
  const started = Promise.withResolvers(), release = Promise.withResolvers(), controller = new AbortController();
  const runtime = tool(() => assert.fail('aborted validation must not dispatch'), {name: 'publish', description: 'Publish.',
    schema: z.object({text: z.string().refine(async () => {started.resolve(); await release.promise; return true;})})});
  const f = fixture(runtime);
  try {
    const request = {tool: runtime, toolCall: {name: runtime.name, args: {text: 'value'}, id: 'cancelled', type: 'tool_call'},
      runtime: {signal: controller.signal,
        configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
    const pending = f.effects.wrapToolCall(request, () => assert.fail('aborted call must not dispatch'));
    await started.promise;
    controller.abort(); release.resolve();
    await assert.rejects(pending, error => error === controller.signal.reason);
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 0);
  } finally {f.db.close();}
});

test('protocol normalization and approved input retain the prepared binding through preflight', async () => {
  let received;
  const runtime = tool(args => {received = args; return 'scheduled';}, {name: 'propose_background_task', description: 'Schedule.',
    schema: z.object({trigger: z.object({text: z.string().transform(value => `${value}!`)})})});
  const f = fixture(runtime), prepared = api.createPreparedToolEffectMiddleware();
  const policy = {contracts: new Map([[runtime.name, {effectClass: 'workspace_mutation'}]]),
    authorizedTools: new Set([runtime.name]), allowedTools: new Set([runtime.name]), scope: 'main',
    isToolInCurrentGroup: () => true};
  const protocol = api.createToolProtocolMiddleware({policy, boundToolNames: [runtime.name]});
  const guard = api.createFinalToolGuardMiddleware(policy);
  const args = {trigger: JSON.stringify({text: 'approved'})};
  const request = {tool: runtime, toolCall: {name: runtime.name, args, id: 'approved', type: 'tool_call'}, runtime: {
    signal: new AbortController().signal,
    configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
  try {
    await prepared.wrapToolCall(request, a => protocol.wrapToolCall(a, b => f.effects.wrapToolCall(b,
      c => guard.wrapToolCall(c, d => runtime.invoke(d.toolCall)))));
    assert.deepEqual(args, {trigger: '{"text":"approved"}'});
    assert.deepEqual(received, {trigger: {text: 'approved!'}});
    assert.equal(f.db.prepare('SELECT input_hash FROM agent_tool_effects').pluck().get(),
      api.hashToolInput({name: runtime.name, args: {trigger: {text: 'approved'}}}));
  } finally {f.db.close();}
});

test('real agent corrects invalid write arguments without an uncertain effect or repeated write', async () => {
  let writes = 0, modelCalls = 0;
  const runtime = tool(() => {writes++; return 'written';}, {name: 'edit_file', description: 'Edit file.',
    schema: z.object({expected_version: z.string().regex(/^[a-f0-9]{64}$/u)})});
  const f = fixture(runtime);
  class Model extends BaseChatModel {
    _llmType() {return 'tool-input-preflight';}
    bindTools() {return this;}
    async _generate(messages) {
      modelCalls++;
      if (modelCalls === 2) {
        const error = messages.find(message => message.tool_call_id === 'invalid');
        assert.equal(error?.status, 'error');
        assert.match(error.content, /Invalid tool arguments/);
        assert.equal(writes, 0);
        assert.equal(f.db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 0);
      }
      if (modelCalls === 3) {
        assert.equal(messages.find(message => message.tool_call_id === 'corrected')?.content, 'written');
        return {generations: [{text: 'Done.', message: new AIMessage('Done.')}]};
      }
      assert.ok(modelCalls < 3);
      return {generations: [{text: '', message: new AIMessage({content: '', tool_calls: [{name: runtime.name,
        id: modelCalls === 1 ? 'invalid' : 'corrected', type: 'tool_call',
        args: {expected_version: 'a'.repeat(modelCalls === 1 ? 16 : 64)}}]})}]};
    }
  }
  try {
    const graph = createAgent({model: new Model({}), tools: [runtime], checkpointer: new MemorySaver(), middleware: [f.errors, f.effects]});
    await graph.invoke({messages: [new HumanMessage('Edit the file.')]}, {configurable: {thread_id: 'thread', ls_agent_type: 'root'}});
    assert.equal(modelCalls, 3);
    assert.equal(writes, 1);
    assert.deepEqual(f.db.prepare('SELECT tool_call_id, status FROM agent_tool_effects').all(), [{tool_call_id: 'corrected', status: 'succeeded'}]);
  } finally {f.db.close();}
});

for (const mismatch of ['call id', 'tool name']) test(`a mismatched ${mismatch} result is not persisted as a successful effect`, async () => {
  let writes = 0;
  const runtime = tool(() => {
    writes++;
    api.getCapabilityOperationContext().markSideEffectPublished();
    return new ToolMessage({name: mismatch === 'tool name' ? 'another_tool' : 'publish',
      tool_call_id: mismatch === 'call id' ? 'another-call' : 'edit', content: 'published'});
  }, {name: 'publish', description: 'Publish.', schema: z.object({text: z.string()})});
  const f = fixture(runtime);
  try {
    await assert.rejects(f.invoke({text: 'once'}), /agent_tool_effect_reconciliation_required/);
    await assert.rejects(f.invoke({text: 'once'}, 'fresh'), /agent_tool_effect_reconciliation_required/);
    assert.equal(writes, 1, 'unknown publication must not be dispatched again');
    assert.deepEqual(f.db.prepare('SELECT status FROM agent_tool_effects').all(), [{status: 'unknown'}]);
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM agent_tool_effect_results').pluck().get(), 0);
  } finally {f.db.close();}
});
