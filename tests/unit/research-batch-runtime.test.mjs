import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {ChatOpenAI} from '@langchain/openai';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
import {MemorySaver, InMemoryStore} from '@langchain/langgraph';

let api, directory;
before(async () => {
  mkdirSync('.runtime/tmp', {recursive: true});
  directory = mkdtempSync(join(process.cwd(), '.runtime/tmp/research-batch-runtime-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export {buildDeepAgent} from './src/main/services/deep-agent/agent-builder';
    export {createResearchTools} from './src/main/plugins/agent/research-tools';
    export {researchBatchReadOutputSchema} from './src/main/plugins/agent/research-batch-tools';
    export {createRoleSubagents} from './src/main/services/deep-agent/subagents';
    export {compileRunCapabilityManifest,createRunCapabilityManifestHash} from './src/main/plugins/agent/run-capability-manifest';
    export {RunUsageLedger} from './src/main/services/deep-agent/run-usage-ledger';
    export {RunUsageObserver} from './src/main/services/deep-agent/run-usage-observer';
    export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
    export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
    export {ContextArtifactStore} from './src/main/services/deep-agent/context/context-artifact-store';
    export {createContextTokenCounter,deriveContextCapacityProfile} from './src/main/services/deep-agent/context/context-capacity';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node',
    format: 'esm', loader: {'.md': 'text'}, logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(() => {if (directory) rmSync(directory, {recursive: true, force: true});});

const BATCH = 'research_batch_read';
const SEARCH = 'research_search_scientific_knowledge';
const CONTEXT = 'research_read_scientific_context';
const ARTIFACT = 'research_read_artifact';
const STATUS = 'research_literature_status';
const runtimeNames = [SEARCH, CONTEXT, ARTIFACT, STATUS];
const frameworkNames = ['ls', 'read_file', 'glob', 'grep', 'tool_search', 'task', 'write_todos'];
const snapshotId = 'a'.repeat(64), contextId = 'b'.repeat(64);
const candidateId = 'candidate:paragraph';
const freeze = value => {
  if (value && typeof value === 'object') {Object.values(value).forEach(freeze); Object.freeze(value);}
  return value;
};

// Take a bounded subset of actual compiled authority; never manufacture a batch grant.
function manifest({mode = 'run', legacy = false, omitTargets = []} = {}) {
  const compiled = api.compileRunCapabilityManifest({mode, deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []},
    researchProjectId: 'project'}).manifest;
  const selected = new Set([...frameworkNames, ...runtimeNames, ...(legacy ? [] : [BATCH])]);
  const {manifestHash: _oldHash, ...data} = {...compiled,
    tools: compiled.tools.filter(tool => selected.has(tool.modelVisibleName) && !omitTargets.includes(tool.modelVisibleName))};
  return freeze({...data, manifestHash: api.createRunCapabilityManifestHash(data)});
}

function scientificQuery(query) {
  const candidate = {id: candidateId, generationId: 'generation', documentId: 'document', paperId: 'paper',
    objectId: 'paragraph', chunkId: 'chunk', objectType: 'paragraph', selection: null, title: 'Measured observations',
    sectionPath: ['Results'], semanticRoles: [], content: 'One measured observation; comparison remains unverified.',
    contentHash: snapshotId, sourceLocator: null, sources: [], relationIds: [], object: {kind: 'text'},
    signals: [{channel: 'text', method: 'fts', rank: 1, score: 1}], score: 1};
  const plan = {version: 'roc-scientific-query-plan/1', query, intents: ['overview'],
    scope: {projectId: 'project', selection: 'none', documentIds: [], paperIds: []},
    filters: {dois: [], datasets: [], metrics: [], years: [], sectionRoles: []},
    objects: {tableNumbers: [], figureNumbers: [], equationNumbers: []}, retrievalChannels: ['text'],
    requiresEvidenceChain: true, observation: {ruleIntents: ['overview'], unresolvedIdentifiers: [],
      supplement: 'not_needed', calls: 0, providerId: null, modelId: null}};
  const round = {version: 'roc-scientific-search/1', plan, snapshot: {id: snapshotId, generations: []},
    channels: [{channel: 'text', limit: 1, returned: 1, status: 'ok', degradation: [], elapsedMs: 0}],
    candidates: [candidate], hits: [candidate], ranking: {method: 'rrf', k: 60}};
  return {version: 'roc-scientific-query/1', query, projectId: 'project', intent: ['overview'],
    searchSnapshotId: snapshotId, retrievalReceiptId: 'retrieval-receipt', hits: [candidate], sourceRefs: [],
    rounds: [round], legacy: null, degradation: [], stopReason: 'complete', elapsedMs: 0};
}

function scientificContext(request) {
  const candidate = request.search.candidates[0];
  assert.equal(request.search.plan.scope.projectId, 'project');
  assert.equal(request.search.snapshot.id, snapshotId);
  assert.deepEqual(request.candidateIds, [candidateId]);
  return {version: 'roc-scientific-context/1', id: contextId, snapshotId, projectId: 'project',
    query: request.search.plan.query, selectedCandidateIds: request.candidateIds, budget: request.budget,
    evidence: [{id: 'evidence', candidateIds: request.candidateIds, generationId: candidate.generationId,
      documentId: candidate.documentId, paperId: candidate.paperId, objectId: candidate.objectId,
      objectType: candidate.objectType, title: candidate.title, sectionPath: candidate.sectionPath,
      hits: [{chunkId: candidate.chunkId, selection: {objectId: candidate.objectId, type: 'paragraph'},
        content: candidate.content, sources: []}], object: candidate.object, passages: [], image: null}],
    usage: {objects: 1, paragraphs: 1, tokens: 12, images: 0}, omissions: [],
    requestedConditions: {datasets: [], metrics: [], splits: []}, comparisonStatus: 'requires_validation'};
}

function call(name, args, id) {return {id, type: 'function', function: {name, arguments: JSON.stringify(args)}};}
const toolResults = body => body.messages.filter(message => message.role === 'tool');
const visible = body => (body.tools ?? []).map(tool => tool.function.name);
const childRole = body => body.messages.filter(message => message.role === 'user').map(message => message.content)
  .join('\n').match(/^child:(\S+)/)?.[1];
function payload(body, id) {
  const message = toolResults(body).find(result => result.tool_call_id === id);
  assert.ok(message, `missing result ${id}`);
  return JSON.parse(message.content);
}
function discovered(body, id, name) {
  const result = payload(body, id);
  assert.ok(result.selectedIds.includes(`research:${name}`), `${name} not selected`);
  assert.ok(result.cards.some(card => card.name === name && card.id === `research:${name}`));
  assert.ok(visible(body).includes(name), `${name} schema missing after tool_search`);
  return result;
}

async function fixture({script, mode = 'run', legacy = false, omitTargets = [], roles = []}) {
  const db = new Database(':memory:');
  try {
    api.applyAgentDatabaseSchema(db);
    db.exec(`INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
      VALUES ('thread','chat','Batch','Read','active','2026-12-08','2026-12-08');
      INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
      VALUES ('run','thread',1,'Read','running','2026-12-08','{}','chat');`);
    const taskContract = {contractVersion: 1, objective: 'Read supplied research context', constraints: [], kind: 'reply',
      criteria: [{id: 'response', description: 'Return findings and unresolved gaps', check: {kind: 'response'}}]};
    db.prepare('INSERT INTO agent_task_contracts (run_id,contract_json) VALUES (?,?)').run('run', JSON.stringify(taskContract));
    const ledger = new api.RunUsageLedger(db);
    const modelConfig = {policyVersion: 1, contextWindowTokens: 128000, maxOutputTokens: 1000};
    const observer = new api.RunUsageObserver(ledger, 'run', modelConfig, 'pending');
    const controller = new AbortController(), requests = [], capabilityCalls = [], scriptErrors = [];
    const model = new ChatOpenAI({model: 'batch-fixture', apiKey: 'fixture-only', streaming: false, maxRetries: 0,
      configuration: {baseURL: 'http://batch-fixture.invalid/v1', fetch: async (url, init) => {
        assert.match(String(url), /\/chat\/completions$/);
        const body = JSON.parse(String(init.body));
        requests.push(body);
        let message;
        try {message = await script(body);}
        catch (error) {scriptErrors.push(error.message); throw error;}
        return new Response(JSON.stringify({id: `fixture-${requests.length}`, object: 'chat.completion', created: 0,
          model: body.model, choices: [{index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop',
            message: {role: 'assistant', content: null, ...message}}],
          usage: {prompt_tokens: 20, completion_tokens: 5, total_tokens: 25}}),
        {headers: {'content-type': 'application/json'}});
      }}});
    const capabilities = {invoke: async (name, request, signal) => {
      capabilityCalls.push({name, request, signal});
      switch (name) {
        case 'research.knowledge.scientificQuery':
          assert.equal(request.projectId, 'project');
          return scientificQuery(request.query);
        case 'research.knowledge.scientificContext': return scientificContext(request);
        case 'research.artifacts.get': return {id: request.id, projectId: 'project', stage: 'reading', kind: 'reading_notes',
          title: 'Reading notes', status: 'draft', path: 'notes.md', updatedAt: '2026-12-08T00:00:00.000Z'};
        case 'research.artifacts.content':
          assert.equal(request.projectId, 'project');
          return {output: {title: 'Reading notes', verdict: 'uncertain',
            markdown: 'Observed notes; conclusions still need validation.', claims: [], sections: []}};
        case 'research.library.listAcquisition':
          assert.equal(request.projectId, 'project');
          return {jobs: [], total: 0, nextOffset: null};
        default: assert.fail(`unexpected capability ${name}`);
      }
    }};
    // Keep the actual closures and registration from createResearchTools. No test binder or manual registration.
    const realTools = api.createResearchTools({capabilities, projectId: 'project', runId: 'run', threadId: 'thread',
      signal: controller.signal, dispatchStage: () => assert.fail('unexpected stage dispatch'),
      dispatchReviewQuery: () => assert.fail('unexpected review dispatch')}).filter(tool => runtimeNames.includes(tool.name));
    assert.deepEqual(realTools.map(tool => tool.name).sort(), [...runtimeNames].sort());
    const authority = manifest({mode, legacy, omitTargets});
    const backend = {lsInfo: async () => [], downloadFiles: async () => [],
      read: async () => ({content: 'supplied source', startLine: 1, endLine: 1, totalLines: 1}),
      write: async () => assert.fail('unexpected write'), edit: async () => assert.fail('unexpected edit')};
    const counter = api.createContextTokenCounter({modelId: 'batch-fixture', providerType: 'openai_compatible',
      baseUrl: 'http://batch-fixture.invalid'});
    const profile = await api.deriveContextCapacityProfile({contextWindowTokens: 128000, counter, systemPrompt: 'Root', tools: []});
    const input = {snapshot: {runId: 'run', threadId: 'thread', mode, model: 'batch-fixture', modelConfig,
      capabilityManifest: authority, workspace: null, workspaceIdentity: null, researchProjectId: 'project',
      taskContract, runOrigin: 'chat'}, usageLedger: ledger, usageObserver: observer, model,
      systemPrompt: 'Read supplied research context. Delegate only when requested. Preserve uncertainty.', backend,
      store: new InMemoryStore(), memorySources: [], skillSources: [],
      subagents: api.createRoleSubagents({manifest: authority, roles, tools: realTools}), tools: realTools,
      checkpointer: new MemorySaver(), toolEffectStore: new api.AgentToolEffectStore(db),
      toolDiscovery: {signal: controller.signal}, contextCompaction: {artifactStore: new api.ContextArtifactStore(db),
        capacityProfile: profile, usageObserver: observer, tokenCounter: counter, emitEvent() {},
        sessionHistory: {recordPreCompactionFlush() {assert.fail('unexpected compaction');}}}};
    const built = api.buildDeepAgent(input);
    observer.setRevision(built.revision);
    const rows = () => db.prepare('SELECT * FROM agent_calls ORDER BY created_at,call_id').all()
      .map(row => ({...row, envelope: JSON.parse(row.envelope_json)}));
    const revision = () => JSON.parse(db.prepare('SELECT revision_json FROM agent_harness_revisions WHERE run_id = ?')
      .get('run').revision_json);
    return {db, input, authority, controller, realTools, requests, capabilityCalls, scriptErrors, rows, revision,
      invoke: async () => {
        const result = await built.agent.invoke({messages: [new HumanMessage('Read supplied notes. Delegate with task when needed.')]},
          {configurable: {thread_id: 'thread'}, recursionLimit: 50});
        assert.deepEqual(scriptErrors, [], 'offline model assertions must not be hidden by child error handling');
        return result;
      }, close: () => db.close()};
  } catch (error) {db.close(); throw error;}
}

function assertCatalog(envelope, name) {
  assert.equal(envelope.canonicalToolId, `${name === 'tool_search' ? 'builtin' : 'research'}:${name}`);
  assert.ok(envelope.catalogVersion);
  assert.match(envelope.schemaHash, /^[a-f0-9]{64}$/);
  assert.ok(envelope.exposureReason);
}

function assertBatchLedger(f, output, {role, parentCallId, searchCatalogVersion}) {
  const rows = f.rows();
  const child = role ? rows.find(row => row.kind === 'child' && row.envelope.subagentType === role) : undefined;
  if (role) assert.equal(child?.state, 'settled');
  const matchingRole = envelope => role ? envelope.roleExecution?.subagentId === child.call_id : !envelope.roleExecution;
  for (const name of ['tool_search', BATCH]) {
    const calls = rows.filter(row => row.kind === 'tool' && !row.envelope.parentTool && row.envelope.name === name && matchingRole(row.envelope));
    assert.ok(calls.length > 0, `${role ?? 'main'} ${name} reservation missing`);
    for (const row of calls) {
      assert.equal(row.state, 'settled');
      assertCatalog(row.envelope, name);
      assert.equal(row.envelope.catalogVersion, searchCatalogVersion);
      if (role) {
        assert.equal(row.envelope.roleExecution.runId, 'run');
        assert.equal(row.envelope.roleExecution.role, role);
        assert.ok(row.envelope.roleExecution.policyVersion);
      }
    }
  }
  const batchRow = rows.find(row => row.kind === 'tool' && row.envelope.name === BATCH && matchingRole(row.envelope));
  assert.match(batchRow.envelope.outputSchemaHash, /^[a-f0-9]{64}$/);
  const recordedBatch = f.revision().toolCatalog.descriptors.find(descriptor => descriptor.name === BATCH);
  assert.ok(recordedBatch, 'batch is part of the frozen harness catalog');
  assert.equal(recordedBatch.outputContractStatus, 'declared');
  assert.equal(batchRow.envelope.schemaHash, recordedBatch.inputSchemaHash);
  assert.equal(batchRow.envelope.outputSchemaHash, recordedBatch.outputSchemaHash);
  for (const result of output.results) {
    const row = rows.find(value => value.call_id === result.receipt.callId);
    assert.ok(row, `missing child receipt ${result.receipt.callId}`);
    const envelope = row.envelope;
    assert.equal(row.kind, 'tool');
    assert.equal(row.state, 'settled');
    assert.equal(row.input_hash, result.receipt.inputHash);
    assert.equal(envelope.parentTool, BATCH);
    assert.equal(envelope.parentToolCallId, parentCallId);
    assert.equal(envelope.operationIndex, result.index);
    assert.equal(envelope.name, result.receipt.toolName);
    assert.equal(envelope.scope, role ? 'subagent' : 'main');
    assert.deepEqual(envelope.context, {projectId: 'project', runId: 'run', threadId: 'thread'});
    assert.deepEqual(envelope.batchReadReceipt, result.receipt);
    assert.equal(envelope.outcomeStatus, result.status);
    assert.equal(envelope.exposureReason, 'batch_read_child');
    if (result.status !== 'denied') {
      assertCatalog(envelope, result.receipt.toolName);
      assert.equal(envelope.catalogVersion, searchCatalogVersion);
      assert.ok(envelope.catalogExposureReason);
      if (role) {
        const receipt = envelope.roleReceipt;
        assert.equal(receipt.runId, 'run');
        assert.equal(receipt.subagentId, child.call_id);
        assert.equal(receipt.role, role);
        assert.equal(receipt.executionScope, 'subagent');
        assert.equal(receipt.source, 'runtime_tool_exposure');
        const model = rows.find(value => value.kind === 'model' &&
          value.envelope.toolDiscovery?.roleReceipt?.subagentId === child.call_id &&
          value.envelope.toolDiscovery.roleReceipt.receiptVersion === receipt.receiptVersion);
        assert.ok(model, 'batch child receipt joins an actual role model exposure');
        assert.deepEqual([...receipt.actualAllowedToolNames].sort(), model.envelope.visibleTools.map(tool => tool.name).sort());
        assert.ok(receipt.actualAllowedToolNames.includes(BATCH));
        assert.ok(!receipt.actualAllowedToolNames.includes(STATUS));
      } else assert.equal(envelope.roleReceipt, undefined);
    }
  }
  assert.equal(rows.filter(row => row.envelope.parentTool === BATCH && row.envelope.parentToolCallId === parentCallId).length,
    output.results.length, 'each child operation has exactly one existing-ledger reservation');
}

test('compiled project authority declares batch read in both scopes without widening literature status', () => {
  const authority = manifest();
  const batch = authority.tools.find(tool => tool.modelVisibleName === BATCH);
  assert.ok(batch, 'batch must be declared by the production manifest compiler');
  assert.deepEqual(batch.executionScopes, ['main', 'subagent']);
  assert.equal(batch.canonicalIdentity, `research:${BATCH}`);
  assert.equal(batch.effectClass, 'none');
  assert.equal(batch.resourceScope, 'memory');
  assert.equal(batch.approvalPolicy.kind, 'none');
  assert.deepEqual(authority.tools.find(tool => tool.modelVisibleName === STATUS).executionScopes, ['main']);
});

for (const role of [undefined, 'evidence']) {
  test(`${role ?? 'main'} real builder reads scientific search handles through batch and records catalog provenance`, async () => {
    let searchResult, output, searchCatalogVersion;
    const label = role ?? 'main', parentCallId = `${label}-batch`;
    const f = await fixture({roles: role ? [role] : [], script: body => {
      const results = toolResults(body);
      if (role && !childRole(body)) return results.length ? {content: 'Delegated findings received.'} : {
        tool_calls: [call('task', {subagent_type: role, description: `child:${role} Read supplied notes and inspect scientific context.`}, `${label}-task`)]};
      if (results.length === 0) return {tool_calls: [call('tool_search', {query: SEARCH, topK: 1}, `${label}-find-search`)]};
      if (results.length === 1) {
        discovered(body, `${label}-find-search`, SEARCH);
        return {tool_calls: [call(SEARCH, {query: `${label} measured observations`, rerank: 'none'}, `${label}-scientific-search`)]};
      }
      if (results.length === 2) {
        searchResult = payload(body, `${label}-scientific-search`);
        assert.match(searchResult.searchId, /^scientific-search:/);
        assert.equal(searchResult.candidates[0].id, candidateId);
        assert.equal(searchResult.supportStatus, 'requires_validation');
        return {tool_calls: [call('tool_search', {query: BATCH, topK: 1}, `${label}-find-batch`)]};
      }
      if (results.length === 3) {
        searchCatalogVersion = discovered(body, `${label}-find-batch`, BATCH).catalogVersion;
        return {tool_calls: [call(BATCH, {operations: [
          {kind: 'scientific_context', searchId: searchResult.searchId, candidateIds: [candidateId], budget: {maxTokens: 64}},
          {kind: 'artifact_read', artifactId: 'notes', markdownLimit: 80},
          {kind: 'literature_status'}
        ]}, parentCallId)]};
      }
      assert.equal(results.length, 4);
      output = api.researchBatchReadOutputSchema.parse(payload(body, parentCallId));
      return {content: 'Read observations; scientific conclusions still require validation.'};
    }});
    try {
      const originalManifest = JSON.stringify(f.authority), originalTools = [...f.realTools];
      await f.invoke();
      assert.ok(output, 'batch returned an actual graph tool result');
      assert.equal(output.status, role ? 'partial' : 'completed', JSON.stringify(output.results));
      assert.equal(output.results[0].status, 'completed');
      assert.equal(output.results[0].data.contextId, contextId);
      assert.equal(output.results[0].data.supportStatus, 'requires_validation');
      assert.equal(output.results[0].data.comparisonStatus, 'requires_validation');
      assert.deepEqual(output.results[0].data.selectedCandidateIds, [candidateId]);
      assert.equal(output.results[0].data.budget.maxTokens, 64);
      assert.equal(output.results[1].status, 'completed');
      assert.equal(output.results[1].data.artifact.id, 'notes');
      assert.equal(output.results[2].status, role ? 'denied' : 'completed');
      if (role) assert.equal(output.results[2].receipt.execution, 'not_started');
      else assert.equal(output.results[2].data.metadataImport.status, 'unknown');
      const queries = f.capabilityCalls.filter(value => value.name === 'research.knowledge.scientificQuery');
      const contexts = f.capabilityCalls.filter(value => value.name === 'research.knowledge.scientificContext');
      assert.equal(queries.length, 1);
      assert.equal(contexts.length, 1, 'batch must retain the original scientific handle cache');
      assert.equal(contexts[0].request.search.plan.query, queries[0].request.query);
      assert.equal(contexts[0].signal, f.controller.signal, 'original factory retains the host root signal');
      assert.equal(f.capabilityCalls.filter(value => value.name === 'research.library.listAcquisition').length, role ? 0 : 1);
      assertBatchLedger(f, output, {role, parentCallId, searchCatalogVersion});
      const effects = f.db.prepare('SELECT tool_name,status FROM agent_tool_effects').all();
      assert.deepEqual(effects, [{tool_name: SEARCH, status: 'succeeded'}], 'only scientific search uses the existing effect path');
      assert.equal(JSON.stringify(f.authority), originalManifest);
      f.input.tools.forEach((tool, index) => assert.equal(tool, originalTools[index]));
    } finally {f.close();}
  });
}

test('specialist batches intersect role targets with original manifest scopes', async () => {
  const roles = ['literature', 'writing', 'review', 'experiment'], outputs = new Map(), catalogs = new Map();
  const f = await fixture({roles, script: body => {
    const role = childRole(body), results = toolResults(body);
    if (!role) return results.length ? {content: 'Scoped findings received.'} : {tool_calls: roles.map(name => call('task',
      {subagent_type: name, description: `child:${name} Inspect supplied notes.`}, `task-${name}`))};
    // Identical searches across four child executions must not trip the cross-role loop guard.
    if (results.length === 0) return {tool_calls: [call('tool_search', {query: BATCH, topK: 1}, `find-${role}`)]};
    if (results.length === 1) {
      catalogs.set(role, discovered(body, `find-${role}`, BATCH).catalogVersion);
      assert.ok(!visible(body).includes(CONTEXT));
      assert.ok(!visible(body).includes(STATUS));
      return {tool_calls: [call(BATCH, {operations: [
        {kind: 'artifact_read', artifactId: `notes-${role}`},
        {kind: 'scientific_context', searchId: 'unavailable-handle'}, {kind: 'literature_status'}
      ]}, `batch-${role}`)]};
    }
    outputs.set(role, api.researchBatchReadOutputSchema.parse(payload(body, `batch-${role}`)));
    return {content: 'Notes read; other operations did not return data.'};
  }});
  try {
    const result = await f.invoke();
    assert.equal(outputs.size, roles.length, JSON.stringify({completedRoles: [...outputs.keys()],
      tasks: result.messages.filter(message => ToolMessage.isInstance(message) && message.name === 'task')
        .map(message => ({id: message.tool_call_id, status: message.status, content: message.content}))}));
    for (const role of roles) {
      const output = outputs.get(role);
      assert.equal(output.status, 'partial', JSON.stringify(output.results));
      const writing = role === 'writing';
      // Writing may read original evidence, but a fabricated run-local handle
      // must fail before any scientific capability sees it. Other roles lack scope.
      assert.deepEqual(output.results.map(result => result.status), ['completed', writing ? 'failed' : 'denied', 'denied']);
      assert.deepEqual(output.results.slice(1).map(result => result.receipt.execution),
        [writing ? 'settled' : 'not_started', 'not_started']);
      assert.ok(output.results.slice(1).every(result => result.data === null));
      if (writing) assert.equal(output.results[1].receipt.errorCode, 'research_batch_read_child_failed');
      assertBatchLedger(f, output, {role, parentCallId: `batch-${role}`, searchCatalogVersion: catalogs.get(role)});
    }
    assert.equal(f.capabilityCalls.length, roles.length * 2);
    assert.ok(f.capabilityCalls.every(value => ['research.artifacts.get', 'research.artifacts.content'].includes(value.name)));
  } finally {f.close();}
});

test('one child repeating the same tool search still triggers the loop guard', async () => {
  let attempts = 0;
  const successfulSearches = [];
  const f = await fixture({roles: ['evidence'], script: body => {
    const results = toolResults(body);
    if (!childRole(body)) return results.length ? {content: 'Stopped the repeated child search.'} : {
      tool_calls: [call('task', {subagent_type: 'evidence', description: 'child:evidence Inspect supplied notes.'}, 'loop-task')]};
    assert.ok(results.length < 3, 'the third identical search must stop the child');
    if (results.length > 0) successfulSearches.push(discovered(body, `repeat-${results.length}`, BATCH));
    attempts++;
    return {tool_calls: [call('tool_search', {query: BATCH, topK: 1}, `repeat-${attempts}`)]};
  }});
  try {
    const result = await f.invoke();
    assert.equal(attempts, 3);
    assert.equal(successfulSearches.length, 2);
    assert.deepEqual(successfulSearches[0], successfulSearches[1]);
    const stopped = result.messages.find(message => ToolMessage.isInstance(message) && message.tool_call_id === 'loop-task');
    assert.equal(stopped?.status, 'error');
    assert.match(stopped.content, /tool_call_loop_detected/);
    const rows = f.rows(), children = rows.filter(row => row.kind === 'child');
    assert.equal(children.length, 1);
    const searches = rows.filter(row => row.kind === 'tool' && row.envelope.name === 'tool_search');
    assert.equal(searches.length, 3);
    assert.ok(searches.every(row => row.envelope.roleExecution.subagentId === children[0].call_id));
    assert.equal(new Set(searches.map(row => row.input_hash)).size, 1);
    assert.deepEqual(f.capabilityCalls, []);
  } finally {f.close();}
});

test('General and Research cannot discover or execute an inherited main batch', async () => {
  const denied = new Set();
  const f = await fixture({roles: ['research'], script: body => {
    const role = childRole(body), results = toolResults(body);
    if (!role) return results.length ? {content: 'No research batch delegated.'} : {tool_calls: ['general-purpose', 'research'].map(name =>
      call('task', {subagent_type: name, description: `child:${name} Inspect only supplied context.`}, `task-${name}`))};
    assert.ok(!visible(body).includes(BATCH));
    if (results.length === 0) return {tool_calls: [call('tool_search', {query: BATCH, topK: 1}, `find-${role}`)]};
    const search = payload(body, `find-${role}`);
    assert.ok(search.cards.every(card => card.name !== BATCH));
    assert.ok(!search.selectedIds.includes(`research:${BATCH}`));
    if (results.length === 1) return {tool_calls: [call(BATCH, {operations: [{kind: 'artifact_read', artifactId: 'notes'}]}, `forged-${role}`)]};
    assert.ok(results.some(message => message.tool_call_id === `forged-${role}`));
    denied.add(role);
    return {content: 'Batch capability unavailable in this role.'};
  }});
  try {
    await f.invoke();
    assert.deepEqual([...denied].sort(), ['general-purpose', 'research']);
    assert.deepEqual(f.capabilityCalls, []);
    assert.equal(f.rows().filter(row => row.envelope.parentTool === BATCH).length, 0);
    const children = f.rows().filter(row => row.kind === 'child');
    assert.equal(children.length, 2);
    for (const model of f.rows().filter(row => row.envelope.toolDiscovery?.roleReceipt)) {
      assert.ok(!model.envelope.visibleTools.some(tool => tool.name === BATCH));
      assert.ok(!model.envelope.toolDiscovery.roleReceipt.actualAllowedToolNames.includes(BATCH));
    }
    for (const spec of f.revision().subagents) assert.ok(!spec.tools.includes(BATCH));
  } finally {f.close();}
});

test('batch does not grant a target removed from the frozen main manifest even when its real instance exists', async () => {
  let output;
  const f = await fixture({omitTargets: [ARTIFACT], script: body => {
    const count = toolResults(body).length;
    if (count === 0) return {tool_calls: [call('tool_search', {query: BATCH, topK: 1}, 'find-batch')]};
    if (count === 1) {
      discovered(body, 'find-batch', BATCH);
      return {tool_calls: [call(BATCH, {operations: [{kind: 'artifact_read', artifactId: 'notes'}]}, 'denied-batch')]};
    }
    output = api.researchBatchReadOutputSchema.parse(payload(body, 'denied-batch'));
    return {content: 'Artifact read not authorized.'};
  }});
  try {
    assert.ok(f.realTools.some(tool => tool.name === ARTIFACT));
    assert.ok(!f.authority.tools.some(tool => tool.modelVisibleName === ARTIFACT));
    await f.invoke();
    assert.equal(output.status, 'failed');
    assert.equal(output.results[0].status, 'denied');
    assert.equal(output.results[0].receipt.execution, 'not_started');
    assert.deepEqual(f.capabilityCalls, []);
    const child = f.rows().find(row => row.call_id === output.results[0].receipt.callId);
    assert.equal(child.envelope.canonicalToolId, null);
    assert.equal(child.envelope.catalogVersion, undefined);
    assert.deepEqual(child.envelope.batchReadReceipt, output.results[0].receipt);
  } finally {f.close();}
});

for (const scenario of [{mode: 'plan', legacy: false}, {mode: 'run', legacy: true}]) {
  test(`${scenario.mode === 'plan' ? 'Plan' : 'legacy frozen manifest'} never acquires batch from the builder`, async () => {
    const f = await fixture({...scenario, roles: ['evidence'], script: body => {
      assert.ok(!visible(body).includes(BATCH));
      const count = toolResults(body).length;
      if (count === 0) return {tool_calls: [call('tool_search', {query: BATCH, topK: 1}, 'find-unavailable')]};
      const search = payload(body, 'find-unavailable');
      assert.ok(search.cards.every(card => card.name !== BATCH));
      assert.ok(!search.selectedIds.includes(`research:${BATCH}`));
      if (count === 1) return {tool_calls: [call(BATCH, {operations: [{kind: 'artifact_read', artifactId: 'notes'}]}, 'forged-batch')]};
      return {content: 'Batch unavailable under this manifest.'};
    }});
    try {
      const original = JSON.stringify(f.authority);
      assert.ok(!f.authority.tools.some(tool => tool.modelVisibleName === BATCH));
      const result = await f.invoke();
      const forged = result.messages.find(message => ToolMessage.isInstance(message) && message.tool_call_id === 'forged-batch');
      assert.ok(forged, 'graph must return a result for the attempted unauthorized batch');
      assert.equal(forged.status, 'error');
      assert.deepEqual(f.capabilityCalls, []);
      assert.equal(f.rows().filter(row => row.envelope.parentTool === BATCH).length, 0);
      const revision = f.revision();
      assert.ok(!revision.toolCatalog.descriptors.some(tool => tool.name === BATCH));
      assert.ok(revision.subagents.every(spec => !spec.tools.includes(BATCH)));
      assert.equal(JSON.stringify(f.authority), original);
    } finally {f.close();}
  });
}
