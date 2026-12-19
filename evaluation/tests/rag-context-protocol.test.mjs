import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {build} from 'esbuild';
import {ChatOpenAI} from '@langchain/openai';
import {MemorySaver} from '@langchain/langgraph';
import {createAgent} from 'langchain';
import {hash, sha256} from '../lib/common.mjs';
import {openRagEnvironment, ragInput, retrievalConfigurationSchema} from '../adapters/rag/environment.mjs';
import {ragEngineeringCompletion, ragEngineeringCorpus} from '../adapters/rag/fixture.mjs';
import {verifyRagApplication} from '../adapters/rag/verification.mjs';
import {gradeRag} from '../graders/rag.mjs';
import {ragFixture, ragFixtureCompletion} from './rag-fixture.mjs';
import {testArtifacts} from './test-artifacts.mjs';

const root = testArtifacts('rag-context-protocol');
const currentName = 'read_evidence_context', historicalName = 'research_read_knowledge_context';
const apiPath = join(root, 'api.mjs');
await build({stdin: {contents: `
  export {createResearchTools} from './src/main/plugins/agent/research-tools';
  export {benchmarkManifest} from './evaluation/runtime/benchmark-runtime';
  export {createEffectiveToolPolicy,createRocToolExposureMiddleware} from './src/main/services/deep-agent/model-tool-exposure';
  export {createToolProtocolMiddleware} from './src/main/services/deep-agent/tool-protocol';
`, resolveDir: process.cwd()}, outfile: apiPath, bundle: true, packages: 'external',
  platform: 'node', format: 'esm', logLevel: 'silent'});
const {createResearchTools, benchmarkManifest, createEffectiveToolPolicy, createRocToolExposureMiddleware,
  createToolProtocolMiddleware} = await import(pathToFileURL(apiPath).href);
const wireTool = message => ({role: 'tool', tool_call_id: message.tool_call_id, content: message.content});
const frozenManifest = names => {
  const value = {schemaVersion: 1, tools: names.map(modelVisibleName => ({modelVisibleName, executionScopes: ['main']}))};
  return {...value, manifestHash: sha256(JSON.stringify(value))};
};

// Portable contract test, not a claim of agent/sandbox execution. Invoke the
// real tools against real production indexing, retain their actual ToolMessages,
// and exercise the independent verifier over those bytes and source receipts.
async function recordedProductionTools() {
  const directory = join(root, 'production'); mkdirSync(directory);
  const corpus = ragFixture(), [task] = corpus.tasks, signal = new AbortController().signal;
  const research = await openRagEnvironment({dataset: {manifest: {suite: 'rag-paper-qa'}}, corpus,
    task, directory, config: retrievalConfigurationSchema.parse({}), signal});
  let activeToolCallId, hostCalls = 0;
  const tools = createResearchTools({projectId: research.projectId, threadId: 'test-thread', runId: 'test-run', signal,
    capabilities: {invoke: (name, request, callSignal) => {
      hostCalls++;
      return research.invoke(name, request, activeToolCallId, callSignal);
    }}, dispatchStage: () => assert.fail('unexpected stage'), dispatchReviewQuery: () => assert.fail('unexpected review')});
  const getTool = name => {
    const found = tools.find(tool => tool.name === name); assert.ok(found, `missing production tool: ${name}`); return found;
  };
  assert.equal(tools.some(tool => tool.name === historicalName), false);
  const body = {model: 'fixture', messages: [{role: 'user', content: ragInput(task).prompt}]};
  const requests = [], replies = [], messages = [];
  try {
    for (let round = 0; round < 4; round++) {
      requests.push({type: 'request', body: structuredClone(body)});
      const response = ragFixtureCompletion(body); replies.push({body: response});
      const message = response.choices[0].message;
      if (!message.tool_calls) break;
      body.messages.push(message);
      for (const call of message.tool_calls) {
        activeToolCallId = call.id;
        const actual = await getTool(call.function.name).invoke({type: 'tool_call', id: call.id,
          name: call.function.name, args: JSON.parse(call.function.arguments)});
        messages.push(actual.toJSON()); body.messages.push(wireTool(actual));
      }
    }
    const contextCall = replies.flatMap(reply => reply.body.choices[0].message.tool_calls ?? [])
      .find(call => call.function.name === currentName);
    assert.ok(contextCall);
    const valid = JSON.parse(contextCall.function.arguments), before = hostCalls;
    for (const invalid of [
      {...valid, view: 'scientific'}, {...valid, searchId: 'other-branch'}, {...valid, projectId: 'foreign'},
      {...valid, neighbors: null}, {...valid, maxChars: 199}
    ]) await assert.rejects(getTool(currentName).invoke(invalid));
    assert.equal(hostCalls, before, 'invalid branch/schema must not invoke a host capability');
  } finally { await research.close(); }
  mkdirSync(join(directory, 'worker'));
  const db = new Database(join(directory, 'worker/agent.sqlite'));
  try { db.exec('CREATE TABLE langgraph_checkpoints(checkpoint_id TEXT, checkpoint_ns TEXT, checkpoint_blob BLOB)'); }
  finally { db.close(); }
  const checkpoint = {channel_values: {messages}};
  const write = ({requests: nextRequests = requests, replies: nextReplies = replies, checkpoint: nextCheckpoint = checkpoint} = {}) => {
    for (const [name, values] of [['transcript.jsonl', nextRequests], ['responses.jsonl', nextReplies]]) {
      writeFileSync(join(directory, name), values.map(value => JSON.stringify(value)).join('\n') + '\n');
    }
    const db = new Database(join(directory, 'worker/agent.sqlite'));
    try {
      db.exec('DELETE FROM langgraph_checkpoints');
      db.prepare('INSERT INTO langgraph_checkpoints VALUES (?, ?, ?)').run('checkpoint', '', Buffer.from(JSON.stringify(nextCheckpoint)));
    } finally { db.close(); }
  };
  write();
  const output = replies.at(-1).body.choices[0].message.content;
  return {directory, research, task, output, requests, replies, checkpoint, write};
}

test('current RAG tool projection is source-bound and rejects stale/mixed protocol evidence', async t => {
  const fixture = await recordedProductionTools();
  const {directory, research} = fixture;
  const verify = options => verifyRagApplication({directory, research, ...options});
  const mutate = (update, options) => {
    const evidence = structuredClone({requests: fixture.requests, replies: fixture.replies, checkpoint: fixture.checkpoint});
    update(evidence); fixture.write(evidence);
    try { return verify(options).report; } finally { fixture.write(); }
  };
  const contextCall = evidence => evidence.replies.flatMap(reply => reply.body.choices[0].message.tool_calls ?? [])
    .find(call => call.function.name === currentName);
  const rewriteContext = (evidence, project) => {
    const id = contextCall(evidence).id;
    const checkpoint = evidence.checkpoint.channel_values.messages.find(message => message.kwargs.tool_call_id === id);
    checkpoint.kwargs.content = JSON.stringify(project(JSON.parse(checkpoint.kwargs.content)));
    for (const request of evidence.requests) for (const message of request.body.messages) {
      if (message.role === 'tool' && message.tool_call_id === id) message.content = checkpoint.kwargs.content;
    }
  };
  const makeHistorical = evidence => {
    rewriteContext(evidence, value => value.data);
    const call = contextCall(evidence), args = JSON.parse(call.function.arguments); delete args.view;
    call.function.name = historicalName; call.function.arguments = JSON.stringify(args);
    const message = evidence.checkpoint.channel_values.messages.find(message => message.kwargs.tool_call_id === call.id);
    message.kwargs.name = historicalName;
    // Assistant proposals are also carried forward on subsequent requests.
    for (const request of evidence.requests) for (const message of request.body.messages) {
      for (const proposal of message.tool_calls ?? []) if (proposal.id === call.id) Object.assign(proposal.function, call.function);
    }
  };

  await t.test('actual current tool messages retain full source/evidence read coverage', () => {
    const checked = verify(); assert.equal(checked.report.status, 'verified', checked.report.reason);
    const grade = gradeRag(fixture.task, fixture.output, checked.evidence);
    assert.equal(grade.success, true); assert.equal(grade.metrics.contextCoverage, 1);
    assert.equal(grade.metrics.evidenceReadCoverage, 1); assert.equal(grade.metrics.staleHitRate, 0);
    assert.equal(grade.metrics.wrongSourceRate, 0);
    const content = JSON.parse(fixture.checkpoint.channel_values.messages.find(message => message.kwargs.name === currentName).kwargs.content);
    assert.deepEqual(Object.keys(content).sort(), ['data', 'view']); assert.equal(content.view, 'text');
  });
  for (const [name, update] of [
    ['missing view', args => {delete args.view;}], ['wrong view', args => {args.view = 'scientific';}],
    ['mixed scientific fields', args => {args.searchId = 'scientific-search:foreign';}],
    ['forged scope', args => {args.projectId = research.projectId;}],
    ['unknown fields', args => {args.extra = true;}], ['null default', args => {args.maxChars = null;}]
  ]) await t.test(`rejects ${name} before projecting a host request`, () => {
    const report = mutate(evidence => {
      const call = contextCall(evidence), args = JSON.parse(call.function.arguments); update(args);
      call.function.arguments = JSON.stringify(args);
    });
    assert.equal(report.status, 'invalid'); assert.equal(report.reason, 'rag_tool_arguments_invalid');
  });
  for (const [name, project] of [
    ['raw retired envelope', value => value.data], ['wrong output view', value => ({...value, view: 'scientific'})],
    ['mixed output fields', value => ({...value, context: value.data.context})],
    ['rewritten source text', value => ({...value, data: {...value.data, context: {...value.data.context, content: 'Invented finding.'}}})]
  ]) await t.test(`rejects ${name} even when wire and checkpoint agree`, () => {
    const report = mutate(evidence => rewriteContext(evidence, project));
    assert.equal(report.status, 'invalid'); assert.equal(report.reason, 'rag_tool_checkpoint_transport_mismatch');
  });
  await t.test('rejects an unsupported context name rather than counting only old tools', () => {
    const report = mutate(makeHistorical);
    assert.equal(report.status, 'invalid'); assert.equal(report.reason, 'rag_context_tool_contract_invalid');
  });
  await t.test('historical regrading requires the exact externally bound frozen manifest', () => {
    const options = {contextToolName: historicalName};
    assert.equal(mutate(makeHistorical, options).reason, 'rag_context_tool_manifest_invalid');
    const manifest = frozenManifest(['research_search_knowledge', historicalName]);
    assert.equal(mutate(makeHistorical, {...options, toolManifest: {...manifest, manifestHash: '0'.repeat(64)}}).status, 'invalid');
    assert.equal(mutate(makeHistorical, {...options, toolManifest: frozenManifest(['research_search_knowledge', currentName, historicalName])}).status, 'invalid');
    assert.equal(mutate(makeHistorical, {...options, toolManifest: frozenManifest(['research_search_knowledge', currentName])}).status, 'invalid');
    const exact = mutate(makeHistorical, {...options, toolManifest: manifest});
    assert.equal(exact.status, 'verified', exact.reason);
  });
  await t.test('search-only ablation verifies its actual evidence without inventing a context read', () => {
    const toolManifest = frozenManifest(['research_search_knowledge']);
    assert.equal(verify({toolManifest}).report.reason, 'rag_context_tool_manifest_invalid');
    const path = join(directory, 'rag-receipts.json'), saved = readFileSync(path), receipts = JSON.parse(saved);
    writeFileSync(path, JSON.stringify(receipts.filter(receipt => receipt.name === 'research.knowledge.search')));
    try {
      const report = mutate(evidence => {
        const id = contextCall(evidence).id;
        evidence.checkpoint.channel_values.messages = evidence.checkpoint.channel_values.messages
          .filter(message => message.kwargs.tool_call_id !== id);
        for (const reply of evidence.replies) {
          const message = reply.body.choices[0].message;
          if (message.tool_calls) message.tool_calls = message.tool_calls.filter(call => call.id !== id);
        }
        for (const request of evidence.requests) {
          request.body.messages = request.body.messages.filter(message => message.tool_call_id !== id);
          for (const message of request.body.messages) {
            if (message.tool_calls) message.tool_calls = message.tool_calls.filter(call => call.id !== id);
          }
        }
      }, {toolManifest});
      assert.equal(report.status, 'verified', report.reason);
    } finally {writeFileSync(path, saved);}
  });
  await t.test('a forged final index or unknown capability cannot preserve verified status', () => {
    const path = join(directory, 'rag-final-index.json'), before = readFileSync(path);
    writeFileSync(path, JSON.stringify({...JSON.parse(before), indexHash: '0'.repeat(64)}));
    try { assert.equal(verify().report.status, 'invalid'); } finally {writeFileSync(path, before);}
    const receiptPath = join(directory, 'rag-receipts.json'), saved = readFileSync(receiptPath), receipts = JSON.parse(saved);
    receipts[1].name = 'research.knowledge.scientificContext';
    receipts[1].requestHash = hash({name: receipts[1].name, request: receipts[1].request, toolCallId: receipts[1].toolCallId});
    writeFileSync(receiptPath, JSON.stringify(receipts));
    try { assert.equal(verify().report.reason, 'rag_receipt_capability_invalid'); } finally {writeFileSync(receiptPath, saved);}
  });
});

test('active RAG fixtures request only the current text view and consume its data envelope', () => {
  const fixtures = [[ragFixture(), ragFixtureCompletion], [ragEngineeringCorpus(), ragEngineeringCompletion]];
  for (const [corpus, complete] of fixtures) {
    const [task] = corpus.tasks, prompt = ragInput(task).prompt;
    assert.match(prompt, /read_evidence_context with view="text"/u); assert.doesNotMatch(prompt, /research_read_knowledge_context/u);
    const messages = [{role: 'user', content: prompt}, {role: 'tool', content: JSON.stringify({hits: [{
      documentId: corpus.documents[0].id, chunkId: 'chunk-one', indexedVersion: 'a'.repeat(64)
    }]})}];
    const response = complete({model: 'fixture', messages}), call = response.choices[0].message.tool_calls[0];
    assert.equal(call.function.name, currentName); assert.equal(JSON.parse(call.function.arguments).view, 'text');
    messages.push({role: 'tool', content: JSON.stringify({view: 'text', data: {context: {
      chunkId: 'chunk-one', content: 'The measured Orion yield was 42 units.'
    }, neighbors: []}})});
    const answer = complete({model: 'fixture', messages}).choices[0].message;
    assert.equal(answer.tool_calls, undefined); assert.deepEqual(JSON.parse(answer.content).evidence, ['chunk-one']);
  }
});

for (const [name, corpus, complete] of [
  ['unit', ragFixture(), ragFixtureCompletion], ['engineering', ragEngineeringCorpus(), ragEngineeringCompletion]
]) test(`${name} RAG fixture uses actual menu discovery and a separate selection turn before evidence tools run`, async () => {
  const directory = join(root, `menu-${name}`); mkdirSync(directory);
  const [task] = corpus.tasks, signal = new AbortController().signal;
  const research = await openRagEnvironment({dataset: {manifest: {suite: 'rag-paper-qa'}}, corpus,
    task, directory, config: retrievalConfigurationSchema.parse({}), signal});
  const manifest = benchmarkManifest('rag-paper-qa');
  assert.deepEqual(manifest.tools.map(tool => tool.modelVisibleName).sort(),
    ['read_evidence_context', 'research_search_knowledge', 'select_tools']);
  const policy = createEffectiveToolPolicy(manifest, 'main', 'chat', {runId: 'menu-run', initialGroup: 'project'});
  const requests = [], replies = [], hostCalls = [];
  let pending = [];
  const tools = createResearchTools({projectId: research.projectId, threadId: 'menu-thread', runId: 'menu-run', signal,
    capabilities: {invoke: (name, request, callSignal) => {
      const matches = pending.filter(proposal => {
        const args = JSON.parse(proposal.function.arguments);
        return name === 'research.knowledge.search'
          ? proposal.function.name === 'research_search_knowledge' && args.query.trim() === request.query
          : name === 'research.knowledge.context' && proposal.function.name === currentName && args.view === 'text'
            && args.chunkId === request.chunkId && args.expectedIndexedVersion === request.expectedIndexedVersion;
      });
      assert.equal(matches.length, 1, 'each real tool request must bind to one exact model proposal');
      const [proposal] = matches;
      hostCalls.push({name, request, toolCallId: proposal.id, modelTurn: requests.length});
      return research.invoke(name, request, proposal.id, callSignal);
    }}, dispatchStage: () => assert.fail('unexpected stage'), dispatchReviewQuery: () => assert.fail('unexpected review')})
    .filter(tool => manifest.tools.some(contract => contract.modelVisibleName === tool.name));
  tools.push(policy.createSelectToolsTool());
  const model = new ChatOpenAI({model: 'offline', apiKey: 'offline', streaming: false, maxRetries: 0,
    configuration: {baseURL: 'http://offline.invalid/v1', fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)); requests.push(body);
      assert.ok(requests.length <= 5, 'fixture must not retry unavailable tools or loop on selector statuses');
      const response = complete(body); replies.push(response);
      pending = response.choices[0].message.tool_calls ?? [];
      for (const proposal of pending) assert.ok(body.tools.some(tool => tool.function.name === proposal.function.name),
        `fixture proposed unexposed tool ${proposal.function.name}`);
      return new Response(JSON.stringify(response), {headers: {'content-type': 'application/json'}});
    }}});
  const graph = createAgent({model, tools, checkpointer: new MemorySaver(), middleware: [
    createToolProtocolMiddleware({policy, boundToolNames: tools.map(tool => tool.name)}), createRocToolExposureMiddleware(policy)
  ]});
  try {
    const result = await graph.invoke({messages: [{role: 'user', content: ragInput(task).prompt}]},
      {configurable: {thread_id: 'rag-menu-test'}, recursionLimit: 24});
    assert.deepEqual(requests[0].tools.map(tool => tool.function.name), ['select_tools']);
    const calls = replies.flatMap(reply => reply.choices[0].message.tool_calls ?? []);
    assert.deepEqual(calls.slice(0, 3).map(call => call.function.name),
      ['select_tools', 'select_tools', 'research_search_knowledge']);
    assert.ok(calls.length >= 4 && calls.slice(3).every(call => call.function.name === currentName));
    assert.deepEqual(JSON.parse(calls[0].function.arguments), {group: 'list', query: 'research_search_knowledge'});
    assert.deepEqual(JSON.parse(calls[1].function.arguments), {group: 'evidence'});
    assert.deepEqual(requests[1].tools, requests[0].tools, 'browsing does not switch the menu');
    assert.ok(requests[2].tools.some(tool => tool.function.name === 'research_search_knowledge'));
    assert.ok(hostCalls.every(call => call.modelTurn >= 3), 'navigation never invokes source capabilities');
    assert.equal(hostCalls.length, calls.length - 2);
    assert.equal(new Set(hostCalls.map(call => call.toolCallId)).size, hostCalls.length);
    assert.equal(result.messages.filter(message => message.getType() === 'tool').every(message => message.status === 'success'), true);
    const output = JSON.parse(result.messages.at(-1).content);
    assert.equal(output.answer, task.expected.answers[0]); assert.equal(output.abstain, false); assert.equal(output.evidence.length, 1);
  } finally { await research.close(); }
});
