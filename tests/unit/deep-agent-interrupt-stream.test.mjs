import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Annotation, Command, END, MemorySaver, START, StateGraph, interrupt} from '@langchain/langgraph';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

import {adaptStream, streamAgent} from './fixtures/agent-stream.mjs';

const {projectDeepAgentInterrupts} = await importTypeScriptModule(
  'src/main/plugins/agent/interrupt-projection.ts',
  {platform:'node',tempDir:'.runtime/tmp'}
);
const payload = {kind:'approval',request:{
  toolProtocolVersion:2,operation:'research.gate.review',
  actionRequests:[{name:'research_approve_gate',args:{stage:'discovery'}}],
  reviewConfigs:[{actionName:'research_approve_gate',allowedDecisions:['approve','reject']}]
}};

test('nested gate interrupt propagates once through graph.stream and resumes once', async () => {
  const state = Annotation.Root({approved:Annotation()});
  let effects = 0;
  const gate = new StateGraph(state).addNode('review', () => {
    const approved = interrupt(payload);
    effects++;
    return {approved};
  }).addEdge(START,'review').addEdge('review',END).compile();
  const parent = new StateGraph(state).addNode('tool', async value => await gate.invoke(value))
    .addEdge(START,'tool').addEdge('tool',END).compile({checkpointer:new MemorySaver()});
  const config = {configurable:{thread_id:'nested-gate'}};
  const adapted = await streamAgent(parent, {}, config);
  const events = [];
  for await (const event of adapted.events) events.push(event);
  assert.equal(effects,0);
  const interrupted = events.filter(event=>event.type==='run_interrupted');
  assert.equal(interrupted.length,1);
  const pending = projectDeepAgentInterrupts(interrupted[0].interrupts);
  assert.equal(pending.length,1);
  assert.deepEqual(pending[0].payload,payload);
  const resumed = await parent.invoke(new Command({resume:{[pending[0].interruptId]:true}}), config);
  assert.equal(resumed.approved,true);
  assert.equal(effects,1);
});

test('replaying an approval after a later network failure does not repeat the completed gate effect', async () => {
  const state = Annotation.Root({approved:Annotation(),done:Annotation()});
  let effects = 0;
  let modelAttempts = 0;
  const gate = new StateGraph(state).addNode('review', () => {
    const approved = interrupt(payload);
    effects++;
    return {approved};
  }).addEdge(START,'review').addEdge('review',END).compile();
  const parent = new StateGraph(state)
    .addNode('tool', async value => await gate.invoke(value))
    .addNode('model', () => {
      if (++modelAttempts === 1) throw new TypeError('fetch failed');
      return {done:true};
    })
    .addEdge(START,'tool').addEdge('tool','model').addEdge('model',END)
    .compile({checkpointer:new MemorySaver()});
  const config = {configurable:{thread_id:'approval-network-replay'}};
  const pending = await parent.invoke({},config);
  const resume = {[pending.__interrupt__[0].id]:{decisions:[{type:'reject'}]}};
  await assert.rejects(parent.invoke(new Command({resume}),config), /fetch failed/);
  assert.equal(effects,1);
  const result = await parent.invoke(new Command({resume}),config);
  assert.equal(result.done,true);
  assert.deepEqual(result.approved,resume[pending.__interrupt__[0].id]);
  assert.equal(effects,1,'a completed gate transition must not run twice');
  assert.equal(modelAttempts,2);
});

function interruptedRun(interrupts) {
  return adaptStream((async function* () {
    for (const {interruptId, payload} of interrupts) {
      yield [[], 'updates', {__interrupt__: [{id:interruptId, value:payload}]}];
    }
  })());
}

test('independent approvals keep their IDs and order', async () => {
  const run = interruptedRun([{interruptId:'first',payload},{interruptId:'second',payload},
    {interruptId:'first',payload:structuredClone(payload)}]);
  const events = [];
  for await (const event of run.events) events.push(event);
  assert.deepEqual(projectDeepAgentInterrupts(events[0].interrupts).map(value=>value.interruptId),
    ['first','second']);
});

test('conflicting payloads for the same interrupt fail before an approval is exposed', async () => {
  const run = interruptedRun([{interruptId:'same',payload},
    {interruptId:'same',payload:{...payload,request:{...payload.request,actionRequests:[]}}}]);
  const events = [];
  await assert.rejects(async()=>{for await (const event of run.events) events.push(event);},
    /agent_stream_interrupt_conflict/);
  assert.equal(events.length,0);
});
