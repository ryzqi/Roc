import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, HumanMessage } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from '@langchain/core/tools';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import { Command, END, MemorySaver, MessagesAnnotation, START, StateGraph, interrupt } from '@langchain/langgraph';
import { createDeepAgent } from 'deepagents';
import { z } from 'zod';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const { adaptDeepAgentStream } = await importTypeScriptModule('src/main/services/deep-agent/stable-agent-stream.ts', { platform: 'node', tempDir: '.runtime/tmp' });
const modes = { streamMode: ['messages', 'updates', 'tasks'], subgraphs: true };
const projectToolOutput = ({ output }) => output;
async function consume(source) {
  const run = adaptDeepAgentStream(source, { projectToolOutput });
  const events = [];
  for await (const event of run.events) events.push(event);
  return { events, output: await run.output };
}

class ToolModel extends BaseChatModel {
  constructor(name) { super({}); this.name = name; }
  _llmType() { return 'stable-stream-test'; }
  bindTools() { return this; }
  async _generate(messages) {
    const message = messages.at(-1).type === 'tool' ? new AIMessage({ content: `${this.name} done` })
      : new AIMessage({ content: '', tool_calls: [this.name === 'parent'
        ? { name: 'task', args: { description: 'verify child', subagent_type: 'child' }, id: 'task-call', type: 'tool_call' }
        : { name: 'probe', args: { value: 'abc' }, id: 'probe-call', type: 'tool_call' }] });
    return { generations: [{ message, text: message.content }], llmOutput: {} };
  }
  async *_streamResponseChunks(messages) {
    const { generations: [{ message }] } = await this._generate(messages);
    yield new ChatGenerationChunk({ message: new AIMessageChunk({ content: message.content, tool_call_chunks: message.tool_calls.map((call, index) =>
      ({ name: call.name, args: JSON.stringify(call.args), id: call.id, index, type: 'tool_call_chunk' })),
      usage_metadata: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } }), text: message.content });
  }
}

test('stable modes retain main/child text, real Tool Call IDs, receipts and usage without duplicate tool events', async () => {
  let effects = 0;
  const probe = tool(({ value }) => { effects++; return `receipt:${value}`; }, { name: 'probe', description: 'probe', schema: z.object({ value: z.string() }) });
  const agent = createDeepAgent({ model: new ToolModel('parent'), tools: [], checkpointer: new MemorySaver(),
    subagents: [{ name: 'child', description: 'child', systemPrompt: 'child', model: new ToolModel('child'), tools: [probe] }] });
  const { events, output } = await consume(await agent.stream({ messages: [new HumanMessage('verify')] }, { ...modes, configurable: { thread_id: 'stable-child' } }));
  assert.equal(output, 'parent done');
  assert.equal(effects, 1);
  assert.equal(events.filter(e => e.type === 'assistant_delta' && e.scope === null).map(e => e.text).join(''), 'parent done');
  assert.equal(events.filter(e => e.type === 'assistant_delta' && e.scope?.name === 'child').map(e => e.text).join(''), 'child done');
  assert.deepEqual(events.filter(e => e.type === 'tool_call_started').map(e => e.callId), ['task-call', 'probe-call']);
  assert.deepEqual(events.filter(e => e.type === 'tool_call_completed').map(e => e.callId).sort(), ['probe-call', 'task-call']);
  assert.equal(events.find(e => e.type === 'tool_call_completed' && e.callId === 'probe-call').output.content, 'receipt:abc');
  assert.deepEqual(events.filter(e => e.type.startsWith('subagent_')).map(e => e.type), ['subagent_started', 'subagent_completed']);
  assert.ok(events.some(e => e.type === 'usage' && e.usage.totalTokens === 12));
});

for (const disableStreaming of [false, true]) test(`real graph hides internal context and preserves streaming fallback (${disableStreaming})`, async () => {
  const model = new FakeListChatModel({ responses: ['actual answer'], disableStreaming });
  const graph = new StateGraph(MessagesAnnotation).addNode('context', () => ({ messages: [new AIMessage({ id: 'context-digest', content: 'internal', additional_kwargs: { forge_message_type: 'forge:context_digest' } })] }))
    .addNode('model', async state => ({ messages: [await model.invoke(state.messages)] }))
    .addEdge(START, 'context').addEdge('context', 'model').addEdge('model', END).compile();
  const { events, output } = await consume(await graph.stream({ messages: [new HumanMessage('user')] }, modes));
  assert.equal(events.filter(e => e.type === 'assistant_delta').map(e => e.text).join(''), 'actual answer');
  assert.equal(output, 'actual answer');
});

test('stable interrupt projection resumes its saved node once without repeating a completed effect', async () => {
  let effects = 0;
  const graph = new StateGraph(MessagesAnnotation)
    .addNode('effect', () => { effects++; return { messages: [new AIMessage('effect complete')] }; })
    .addNode('review', () => { interrupt({ kind: 'approval' }); return { messages: [new AIMessage('approved')] }; })
    .addEdge(START, 'effect').addEdge('effect', 'review').addEdge('review', END).compile({ checkpointer: new MemorySaver() });
  const config = { ...modes, configurable: { thread_id: 'stable-interrupt' } };
  const paused = await consume(await graph.stream({ messages: [new HumanMessage('verify')] }, config));
  const pending = paused.events.filter(e => e.type === 'run_interrupted');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].interrupts.length, 1);
  const resumed = await consume(await graph.stream(new Command({ resume: true }), config));
  assert.equal(resumed.output, 'approved');
  assert.equal(effects, 1);
});

test('source errors and consumer cancellation settle output and close the source', async () => {
  const failure = new Error('source failed');
  const bad = adaptDeepAgentStream((async function* () { throw failure; })(), { projectToolOutput });
  await assert.rejects(async () => { for await (const event of bad.events) void event; }, error => error === failure);
  await assert.rejects(bad.output, error => error === failure);
  let closed = false;
  const message = new AIMessageChunk({ id: 'one', content: 'one token' });
  const run = adaptDeepAgentStream((async function* () { try { yield [[], 'messages', [message, {}]]; } finally { closed = true; } })(), { projectToolOutput });
  for await (const event of run.events) { assert.equal(event.text, 'one token'); break; }
  await assert.rejects(run.output, /agent_stream_consumer_closed/);
  assert.equal(closed, true);
});
