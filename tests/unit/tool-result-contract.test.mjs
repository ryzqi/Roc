import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createAgent, createMiddleware} from 'langchain';
import {ChatOpenAI} from '@langchain/openai';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
import {tool} from '@langchain/core/tools';
import {z} from 'zod';
import Database from 'better-sqlite3';

let directory, api;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/tool-result-contract-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './src/main/services/deep-agent/tools/definitions/result-contract';
    export {createWritingTools} from './src/main/plugins/agent/writing-tools';
    export {createLiteratureTools} from './src/main/plugins/agent/literature-tools';
    export {createScientificTools} from './src/main/plugins/agent/scientific-tools';
    export {createResearchTools, RESEARCH_TOOL_DESCRIPTORS} from './src/main/plugins/agent/research-tools';
    export {CapabilityRegistry} from './src/main/kernel/capability-registry';
    export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
    export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
    export {createToolEffectIdempotencyMiddleware} from './src/main/services/deep-agent/tool-effect-idempotency';
    export {createToolRuntimeErrorMiddleware} from './src/main/services/forge-guardrails/middleware/tool-runtime-errors';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

test('result contracts require a locally bound instance and reject copied metadata or malformed results', async () => {
  const definition = api.defineToolResult(z.object({recordId: z.string().min(1)}).strict(), {
    discovery: {domain: 'records', produces: ['record.id']}, handles: () => ['record.id']
  });
  const runtime = definition.bind(tool(async ({recordId}) => definition.parse({recordId}), {
    name: 'read_record', description: 'Read a record', schema: z.object({recordId: z.string()})
  }));
  const contract = api.readToolResultContract(runtime);
  assert.equal(contract, definition.contract);
  assert.equal(api.readToolResultContract({metadata: runtime.metadata}), contract);
  assert.equal(api.readToolResultContract({metadata: structuredClone(runtime.metadata)}), undefined);
  assert.equal(api.readToolResultContract({name: runtime.name}), undefined);
  assert.deepEqual(api.observeToolResult(undefined, '{"recordId":"one"}'), []);
  for (const value of ['not-json', '{"recordId":""}', '{"recordId":"one","error":"failed"}', {recordId: 'one'}]) {
    assert.deepEqual(api.observeToolResult(contract, value), []);
  }
  const result = await runtime.invoke({type: 'tool_call', id: 'read-call', name: runtime.name, args: {recordId: 'one'}});
  assert.ok(ToolMessage.isInstance(result));
  assert.deepEqual(api.observeToolResult(contract, result.content), ['record.id']);
  assert.throws(() => definition.parse({recordId: 1}));
  assert.deepEqual(runtime.metadata.toolCatalog.produces, ['record.id']);
  assert.equal(runtime.metadata.outputSchema.additionalProperties, false);
});

const writingContext = () => ({contextId: 'context', basisDigest: 'a'.repeat(64), projectId: 'project', artifactId: 'draft',
  sourcePapers: [], relevantFacts: [], originalEvidenceIds: [], supportingClaims: [], counterEvidence: [],
  knowledgeGaps: [], limitations: [], status: 'ready'});

test('writing preparation only emits locally observed handles for actual knowledge leads and durable evidence', () => {
  const runtime=api.createWritingTools({projectId:'project',signal:new AbortController().signal,
    capabilities:{invoke:async()=>assert.fail('decoder must not call backend')}}).find(tool=>tool.name==='research_prepare_writing_context');
  const contract=api.readToolResultContract(runtime);
  assert.deepEqual(api.observeToolResult(contract,JSON.stringify(writingContext())),['writing.contextId']);
  const lead={chunkId:'chunk',documentId:'file',indexedVersion:'b'.repeat(64),title:'Method log',sourceType:'file',
    locator:'line 1',locatorTruncated:false,preview:'original method',contentChars:15,usage:'navigation_only',
    evidenceCapture:'requires_source_check',routes:['section_search']};
  assert.deepEqual(api.observeToolResult(contract,JSON.stringify({...writingContext(),
    knowledgeLeads:[lead],originalEvidenceIds:['evidence_durable']})),
  ['writing.contextId','knowledge.chunkId','knowledge.indexedVersion','knowledge.documentId','evidence.evidenceId']);
  assert.deepEqual(api.observeToolResult(contract,JSON.stringify({...writingContext(),knowledgeLeads:[{...lead,indexedVersion:'fake'}]})),[]);
});
test('real createAgent retains factory result contracts through model and ToolNode middleware boundaries', async () => {
  const calls = [], seen = [], observations = [];
  const runtime = api.createWritingTools({projectId: 'project', signal: new AbortController().signal,
    capabilities: {invoke: async (name, args) => {calls.push({name, args}); return writingContext();}}
  }).find(candidate => candidate.name === 'research_prepare_writing_context');
  const expected = api.readToolResultContract(runtime);
  let modelCalls = 0;
  const model = new ChatOpenAI({model: 'fixture-result-model', apiKey: 'fixture-only', streaming: false,
    maxRetries: 0, configuration: {baseURL: 'http://tool-result-fixture.invalid/v1', fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      const message = modelCalls++ === 0 ? {role: 'assistant', content: null, tool_calls: [{id: 'prepare-context', type: 'function',
        function: {name: runtime.name, arguments: JSON.stringify({artifactId: 'draft', sectionTitle: 'Results', sectionGoal: 'Report measured results'})}}]}
        : {role: 'assistant', content: 'done'};
      return new Response(JSON.stringify({id: `result-${modelCalls}`, object: 'chat.completion', created: 0,
        model: body.model, choices: [{index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message}],
        usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}}), {headers: {'content-type': 'application/json'}});
    }}});
  const middleware = createMiddleware({name: 'ObserveResultContract',
    wrapModelCall: async (request, handler) => {
      seen.push(api.readToolResultContract(request.tools.find(candidate => candidate.name === runtime.name)));
      return handler(request);
    },
    wrapToolCall: async (request, handler) => {
      const contract = api.readToolResultContract(request.tool);
      assert.equal(contract, expected);
      const result = await handler(request);
      assert.ok(ToolMessage.isInstance(result));
      assert.notEqual(result.status, 'error');
      observations.push(api.observeToolResult(contract, result.content));
      return result;
    }
  });
  const graph = createAgent({model, tools: [runtime], middleware: [middleware]});
  const response = await graph.invoke({messages: [new HumanMessage('Prepare writing context')]});
  assert.equal(response.messages.at(-1).content, 'done');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.projectId, 'project');
  assert.ok(seen.length > 0 && seen.every(contract => contract === expected));
  assert.deepEqual(observations, [['writing.contextId']]);
});

test('literature and scientific factories publish result schemas and locally bound contracts without executing capabilities', () => {
  const invoke = () => assert.fail('contract creation must not invoke capabilities');
  const capabilities = {invoke}, signal = new AbortController().signal;
  const literature = api.createLiteratureTools(capabilities, {owner: 'thread:test', projectId: 'project', signal}, {
    search: 'research_search_literature', read: 'research_read_literature_search', add: 'research_add_literature',
    get: 'research_get_literature_import', cancel: 'research_cancel_literature_import'
  });
  const scientific = api.createScientificTools({capabilities, signal, projectId: 'project'});
  for (const runtime of [...literature.filter(candidate => !candidate.name.endsWith('_plan')), ...scientific]) {
    assert.ok(api.readToolResultContract(runtime), runtime.name);
    assert.ok(runtime.metadata.outputSchema, runtime.name);
    assert.equal(runtime.metadata.modelMetadataSource, 'roc');
    assert.equal(runtime.metadata.toolCatalog.domain, runtime.name.includes('literature') ? 'literature' : 'evidence');
  }
});

test('every research tool factory binds a concrete output contract before any capability executes', () => {
  const invoke = () => assert.fail('contract creation must not invoke capabilities');
  const runtimes = api.createResearchTools({capabilities: {invoke}, projectId: 'project', threadId: 'thread', runId: 'run',
    signal: new AbortController().signal, dispatchStage: invoke, dispatchReviewQuery: invoke});
  assert.deepEqual(runtimes.map(runtime => runtime.name).sort(), api.RESEARCH_TOOL_DESCRIPTORS.map(entry => entry.name).sort());
  for (const runtime of runtimes) {
    const contract = api.readToolResultContract(runtime);
    assert.ok(contract, runtime.name);
    assert.ok(runtime.metadata.outputSchema, runtime.name);
    assert.equal(api.readToolResultContract({metadata: runtime.metadata}), contract, runtime.name);
    assert.equal(api.readToolResultContract({metadata: structuredClone(runtime.metadata)}), undefined, runtime.name);
    assert.deepEqual(api.observeToolResult(contract, '{"error":"malformed result"}'), [], runtime.name);
  }
});

test('malformed output after a real capability write retains its receipt and blocks same and fresh call IDs', async () => {
  const db = new Database(':memory:');
  try {
    api.applyAgentDatabaseSchema(db);
    db.exec('CREATE TABLE output_contract_writes (id INTEGER PRIMARY KEY, artifact_id TEXT NOT NULL)');
    const store = new api.AgentToolEffectStore(db), registry = new api.CapabilityRegistry();
    const capability = {name: 'research.writing.prepareContext', version: '1.0.0',
      inputSchema: z.object({projectId: z.string(), artifactId: z.string(), sectionTitle: z.string(), sectionGoal: z.string()}),
      // Exercise the tool-owned parser after a provider returns; the real registry
      // still records the request receipt and binds the effect operation context.
      outputSchema: z.unknown()};
    registry.declare('research', capability);
    registry.register('research', capability, request => {
      db.prepare('INSERT INTO output_contract_writes(artifact_id) VALUES (?)').run(request.artifactId);
      return {...writingContext(), contextId: 123};
    });
    const runtime = api.createWritingTools({projectId: 'project', signal: new AbortController().signal,
      capabilities: registry}).find(candidate => candidate.name === 'research_prepare_writing_context');
    const effects = api.createToolEffectIdempotencyMiddleware({runId: 'contract-run', threadId: 'contract-thread', store,
      capabilityManifest: {tools: [{modelVisibleName: runtime.name, canonicalIdentity: `research:${runtime.name}`,
        toolVersion: 'v1', idempotencyStrategy: 'tool_call', effectClass: 'external_call', reconcileStrategy: 'retry_safe'}]}});
    const errors = api.createToolRuntimeErrorMiddleware();
    const invoke = id => {
      const request = {tool: runtime, toolCall: {id, name: runtime.name, type: 'tool_call',
        args: {artifactId: 'draft', sectionTitle: 'Results', sectionGoal: 'Report measured results'}},
        runtime: {configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
      return errors.wrapToolCall(request, outer => effects.wrapToolCall(outer, inner => runtime.invoke(inner.toolCall)));
    };
    await assert.rejects(invoke('first'), /agent_tool_effect_reconciliation_required/);
    const record = db.prepare('SELECT status, receipt_json, result_json, attempt_count FROM agent_tool_effects').get();
    assert.equal(record.status, 'unknown');
    assert.equal(record.result_json, null);
    assert.equal(record.attempt_count, 1);
    const receipt = JSON.parse(record.receipt_json);
    assert.equal(receipt.phase, 'request_sent');
    assert.equal(receipt.capabilityName, capability.name);
    assert.ok(receipt.idempotencyKey);
    await assert.rejects(invoke('first'), /agent_tool_effect_reconciliation_required/);
    await assert.rejects(invoke('fresh'), /agent_tool_effect_reconciliation_required/);
    assert.equal(db.prepare('SELECT COUNT(*) FROM output_contract_writes').pluck().get(), 1);
    assert.equal(db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 1);
  } finally { db.close(); }
});
