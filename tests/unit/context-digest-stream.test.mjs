import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Annotation, END, MemorySaver, MessagesAnnotation, START, StateGraph} from '@langchain/langgraph';
import {AIMessage, HumanMessage, ToolMessage} from '@langchain/core/messages';
import {FakeListChatModel} from '@langchain/core/utils/testing';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

import {adaptStream, streamAgent} from './fixtures/agent-stream.mjs';

const {createContextDigestMessage} = await importTypeScriptModule(
  'src/main/services/forge-guardrails/context-digest.ts', {platform:'node'});
const {consumeDeepAgentEventStream, createStreamConsumerState, createUsageAccumulator} =
  await importTypeScriptModule('src/main/services/deep-agent/stream-consumers.ts',
    {platform:'node',tempDir:'.runtime/tmp'});
const answer = '## 多智能体 LLM 系统（MAS）安全：四篇论文的综述';
const input = () => ({messages:[new HumanMessage('对已有论文，写一个综述')]});
function digestMessage() {
  return createContextDigestMessage({facts:['Current goal: 对已有论文，写一个综述'],
    decisions:[],filesTouched:[],verifications:[],openQuestions:[],nextActions:['枚举已有论文文件']});
}
function digestGraph(disableStreaming = false) {
  const digest = digestMessage();
  const model = new FakeListChatModel({responses:[answer],disableStreaming});
  const graph = new StateGraph(MessagesAnnotation)
    .addNode('context_compaction', () => ({messages:[digest]}))
    .addNode('model', async state => {
      assert.ok(state.messages.some(message => message.id === digest.id),
        'the model must retain access to its internal context');
      return {messages:[await model.invoke(state.messages)]};
    })
    .addEdge(START,'context_compaction').addEdge('context_compaction','model')
    .addEdge('model',END);
  return {graph,digest};
}

for (const disableStreaming of [false, true]) {
  test(`context digest stays internal through graph.stream and UI projection (disableStreaming=${disableStreaming})`, async () => {
    const {graph,digest} = digestGraph(disableStreaming);
    const agent = graph.compile({checkpointer:new MemorySaver()});
    const config = {configurable:{thread_id:'digest'}};
    const adapted = await streamAgent(agent, input(), config);
    const state = createStreamConsumerState({usageAccumulator:createUsageAccumulator()});
    const emitted = [];
    await consumeDeepAgentEventStream({events:adapted.events,state,runId:'digest-regression',
      callbacks:{emitRuntimeEvent(event){emitted.push(event);}}});
    assert.equal(emitted.filter(event=>event.type==='assistant_block' && event.block.kind==='text')
      .map(event=>event.block.text).join(''), answer);
    assert.equal(state.assistantText.characters,answer.length);
    assert.equal(await adapted.output,answer);
    const retained = (await agent.getState(config)).values.messages.find(message=>message.id===digest.id);
    assert.equal(retained.content,digest.content);
    assert.equal(retained.additional_kwargs.forge_message_type,'forge:context_digest');
  });
}

test('subagent context digests use the same visibility boundary', async () => {
  const child = digestGraph().graph.compile();
  const parent = new StateGraph(Annotation.Root({lg_tool_call:Annotation(),messages:Annotation()}))
    .addNode('tools', async ({lg_tool_call}) => {
      const result = await child.invoke(input(), {metadata:{
        lc_subagent_tool_call_id:lg_tool_call.id, lc_agent_name:'researcher'
      }});
      return {messages:[new ToolMessage({tool_call_id:lg_tool_call.id,content:result.messages.at(-1).content})]};
    })
    .addEdge(START,'tools').addEdge('tools',END).compile();
  const adapted = await streamAgent(parent, {lg_tool_call:{id:'delegate',name:'task',args:{}}});
  const events = [];
  for await (const event of adapted.events) { events.push(event); }
  const text = events.filter(event=>event.type==='assistant_delta');
  assert.equal(text.map(event=>event.text).join(''),answer);
  assert.ok(text.every(event=>event.scope?.name==='researcher'));
});

for (const identity of ['id','metadata']) {
  test(`final output cannot backfill a context digest identified by ${identity}`, async () => {
    const digest = digestMessage();
    const message = {type:'ai',id:identity==='id'?digest.id:'retained-digest-copy',
      content:digest.content,additional_kwargs:identity==='metadata'?digest.additional_kwargs:{}};
    const adapted = adaptStream((async function* () {
      yield [[], 'updates', {context_compaction:{messages:[message]}}];
      yield [[], 'tasks', {id:'compact', result:{messages:[message]}}];
    })());
    for await (const event of adapted.events) { assert.notEqual(event.type,'assistant_delta'); }
    assert.equal(await adapted.output,null);
  });
}

test('ordinary assistant answers can quote the internal digest syntax', async () => {
  const quoted = digestMessage().content;
  const graph = new StateGraph(MessagesAnnotation)
    .addNode('model',()=>({messages:[new AIMessage({id:'quoted-example',content:quoted})]}))
    .addEdge(START,'model').addEdge('model',END).compile();
  const adapted = await streamAgent(graph, {messages:[]});
  const text = [];
  for await (const event of adapted.events) {
    if (event.type==='assistant_delta') { text.push(event.text); }
  }
  assert.equal(text.join(''),quoted);
  assert.equal(await adapted.output,quoted);
});
