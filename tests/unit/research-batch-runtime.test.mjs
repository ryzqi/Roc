import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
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
const CONTEXT = 'read_evidence_context';
const ARTIFACT = 'artifact_read';
const STATUS = 'research_literature_status';
const runtimeNames = [SEARCH, CONTEXT, ARTIFACT, STATUS];
const frameworkNames = ['ls', 'read_file', 'glob', 'grep', 'select_tools', 'task', 'ask_user'];
const snapshotId = 'a'.repeat(64), contextId = 'b'.repeat(64);
const candidateId = 'candidate:paragraph';
const freeze = value => {
  if (value && typeof value === 'object') {Object.values(value).forEach(freeze); Object.freeze(value);}
  return value;
};

// 只裁剪生产编译权限，不制造旧批次读取授权。
function manifest({mode = 'run', omitTargets = []} = {}) {
  const compiled = api.compileRunCapabilityManifest({mode, deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []},
    researchProjectId: 'project'}).manifest;
  const selected = new Set([...frameworkNames, ...runtimeNames]);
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
let fixtureSequence = 0;
async function fixture({script, mode = 'run', omitTargets = [], roles = []}) {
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
    const authority = manifest({mode, omitTargets});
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
          {configurable: {thread_id: 'thread'}, recursionLimit: 100});
        assert.deepEqual(scriptErrors, [], 'offline model assertions must not be hidden by child error handling');
        return result;
      }, close: () => {
        const artifacts = process.env.ROC_READ_RUNTIME_ARTIFACTS;
        if (artifacts) {
          mkdirSync(artifacts, {recursive: true});
          writeFileSync(join(artifacts, `read-runtime-${++fixtureSequence}.json`),
            JSON.stringify({requests, capabilityCalls, scriptErrors, rows: rows(), revision: revision()}, null, 2));
        }
        db.close();
      }};
  } catch (error) {db.close(); throw error;}
}

function assertReadLedger(f, names, role) {
  const rows = f.rows();
  const child = role ? rows.find(row => row.kind === 'child' && row.envelope.subagentType === role) : undefined;
  if (role) assert.equal(child?.state, 'settled');
  for (const name of names) {
    const calls = rows.filter(row => row.kind === 'tool' && row.envelope.name === name &&
      (role ? row.envelope.roleExecution?.subagentId === child.call_id : !row.envelope.roleExecution));
    assert.ok(calls.length > 0, `${role ?? "main"} ${name} reservation missing`);
    for (const row of calls) {
      assert.equal(row.state, 'settled');
      assert.equal(row.envelope.canonicalToolId, `${name === "select_tools" ? "builtin" : "research"}:${name}`);
      assert.match(row.envelope.schemaHash, /^[a-f0-9]{64}$/);
      assert.equal(row.envelope.exposureReason, name === 'select_tools' ? 'core' : 'fixed_group');
      assert.equal(row.envelope.parentTool, undefined, 'each read is an ordinary tool call, not a hidden batch child');
      assert.match(row.input_hash, /^[a-f0-9]{64}$/);
      if (role) {
        assert.equal(row.envelope.roleExecution.runId, 'run');
        assert.equal(row.envelope.roleExecution.role, role);
        assert.ok(row.envelope.roleExecution.policyVersion);
      }
    }
  }
  for (const model of rows.filter(row => row.kind === 'model' && row.envelope.toolDiscovery?.roleReceipt)) {
    const receipt = model.envelope.toolDiscovery.roleReceipt;
    assert.equal(receipt.runId, 'run');
    assert.ok(rows.some(row => row.kind === 'child' && row.call_id === receipt.subagentId));
    assert.deepEqual([...receipt.actualAllowedToolNames].sort(), model.envelope.visibleTools.map(tool => tool.name).sort());
    assert.ok(!receipt.actualAllowedToolNames.includes(BATCH));
    assert.ok(!receipt.actualAllowedToolNames.includes(STATUS));
  }
}

test('compiled authority retires batch read and keeps consolidated readers without widening literature status', () => {
  const authority = manifest();
  assert.ok(!authority.tools.some(tool => tool.modelVisibleName === BATCH));
  for (const name of [CONTEXT, ARTIFACT]) {
    const contract = authority.tools.find(tool => tool.modelVisibleName === name);
    assert.deepEqual(contract.executionScopes, ['main', 'subagent']);
    assert.equal(contract.canonicalIdentity, `research:${name}`);
    assert.equal(contract.effectClass, 'none');
    assert.equal(contract.approvalPolicy.kind, 'none');
  }
  assert.deepEqual(authority.tools.find(tool => tool.modelVisibleName === STATUS).executionScopes, ['main']);
});

for (const role of [undefined, 'evidence']) {
  test(`${role ?? "main"} real builder reads consolidated context and artifacts with ordinary ledger provenance`, async () => {
    let searchResult, context, artifact, status;
    const label = role ?? 'main';
    const f = await fixture({roles: role ? [role] : [], script: body => {
      const results = toolResults(body);
      assert.ok(!visible(body).includes(BATCH));
      assert.ok(!visible(body).includes('tool_search'));
      if (role && !childRole(body)) {
        if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'delegate'}, 'root-select')]};
        return results.length === 1 ? {tool_calls: [call('task', {subagent_type: role,
          description: `child:${role} Read supplied notes and inspect scientific context.`}, 'root-task')]} : {content: 'Delegated findings received.'};
      }
      if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'evidence'}, 'select-evidence')]};
      if (results.length === 1) {
        assert.ok(visible(body).includes(SEARCH));
        assert.ok(visible(body).includes(CONTEXT));
        return {tool_calls: [call(SEARCH, {query: `${label} measured observations`, rerank: 'none'}, 'scientific-search')]};
      }
      if (results.length === 2) {
        searchResult = payload(body, 'scientific-search');
        assert.match(searchResult.searchId, /^scientific-search:/);
        assert.equal(searchResult.candidates[0].id, candidateId);
        assert.equal(searchResult.supportStatus, 'requires_validation');
        return {tool_calls: [call(CONTEXT, {view: 'scientific', searchId: searchResult.searchId,
          candidateIds: [candidateId], budget: {maxTokens: 64}}, 'scientific-context')]};
      }
      if (results.length === 3) {
        context = payload(body, 'scientific-context');
        return {tool_calls: [call('select_tools', {group: 'project'}, 'select-project')]};
      }
      if (results.length === 4) {
        assert.ok(visible(body).includes(ARTIFACT));
        assert.ok(!visible(body).includes(CONTEXT));
        return {tool_calls: [call(ARTIFACT, {view: 'get', artifactId: 'notes', markdownLimit: 80}, 'read-artifact')]};
      }
      if (results.length === 5) {
        artifact = payload(body, 'read-artifact');
        return {tool_calls: [call(role ? STATUS : 'select_tools', role ? {} : {group: 'literature_import'},
          role ? 'status-outside-group' : 'select-status')]};
      }
      if (results.length === 6 && !role) return {tool_calls: [call(STATUS, {}, 'read-status')]};
      if (!role) status = payload(body, 'read-status');
      if (role) assert.match(results.find(result => result.tool_call_id === 'status-outside-group').content, /not an available tool/);
      return {content: 'Read observations; scientific conclusions still require validation.'};
    }});
    try {
      const originalManifest = JSON.stringify(f.authority), originalTools = [...f.realTools];
      await f.invoke();
      assert.equal(context.view, 'scientific');
      assert.equal(context.data.contextId, contextId);
      assert.equal(context.data.supportStatus, 'requires_validation');
      assert.equal(context.data.comparisonStatus, 'requires_validation');
      assert.deepEqual(context.data.selectedCandidateIds, [candidateId]);
      assert.equal(context.data.budget.maxTokens, 64);
      assert.equal(artifact.artifact.id, 'notes');
      if (!role) assert.equal(status.metadataImport.status, 'unknown');
      const queries = f.capabilityCalls.filter(value => value.name === 'research.knowledge.scientificQuery');
      const contexts = f.capabilityCalls.filter(value => value.name === 'research.knowledge.scientificContext');
      assert.equal(queries.length, 1);
      assert.equal(contexts.length, 1, 'consolidated reader retains the original scientific handle cache');
      assert.equal(contexts[0].request.search.plan.query, queries[0].request.query);
      assert.equal(contexts[0].signal, f.controller.signal);
      assert.equal(f.capabilityCalls.filter(value => value.name === 'research.library.listAcquisition').length, role ? 0 : 1);
      assertReadLedger(f, ['select_tools', SEARCH, CONTEXT, ARTIFACT], role);
      assert.deepEqual(f.db.prepare('SELECT tool_name,status FROM agent_tool_effects').all(),
        [{tool_name: SEARCH, status: 'succeeded'}], 'scientific search retains the existing effect path');
      assert.equal(JSON.stringify(f.authority), originalManifest);
      f.input.tools.forEach((tool, index) => assert.equal(tool, originalTools[index]));
    } finally {f.close();}
  });
}

test('parallel specialists read permitted artifacts while forged scientific handles and main-only status remain denied', async () => {
  const roles = ['literature', 'writing', 'review', 'experiment'], completed = new Set();
  const f = await fixture({roles, script: body => {
    const role = childRole(body), results = toolResults(body);
    if (!role) {
      if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'delegate'}, 'root-select')]};
      return results.length === 1 ? {tool_calls: roles.map(name => call('task', {subagent_type: name,
        description: `child:${name} Inspect supplied notes.`}, `task-${name}`))} : {content: 'Scoped findings received.'};
    }
    if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'project'}, `select-${role}`)]};
    if (results.length === 1) {
      assert.ok(visible(body).includes(ARTIFACT));
      assert.ok(!visible(body).includes(STATUS));
      return {tool_calls: [call(ARTIFACT, {view: 'get', artifactId: `notes-${role}`}, `read-${role}`)]};
    }
    assert.equal(payload(body, `read-${role}`).artifact.id, `notes-${role}`);
    if (results.length === 2 && role === 'writing') return {tool_calls: [call('select_tools', {group: 'evidence'}, 'writing-evidence')]};
    if (results.length === (role === 'writing' ? 3 : 2)) return {tool_calls: [
      call(CONTEXT, {view: 'scientific', searchId: 'unavailable-handle'}, `context-${role}`), call(STATUS, {}, `status-${role}`)]};
    assert.match(results.find(result => result.tool_call_id === `context-${role}`).content,
      role === 'writing' ? /research_scientific_search_handle_missing/ : /Tool not found|select_tools/);
    assert.match(results.find(result => result.tool_call_id === `status-${role}`).content, /Tool not found|select_tools/);
    completed.add(role);
    return {content: 'Notes read; unauthorized operations returned no scientific data.'};
  }});
  try {
    await f.invoke();
    assert.deepEqual([...completed].sort(), [...roles].sort());
    for (const role of roles) assertReadLedger(f, ['select_tools', ARTIFACT], role);
    assert.equal(f.capabilityCalls.length, roles.length * 2);
    assert.ok(f.capabilityCalls.every(value => ['research.artifacts.get', 'research.artifacts.content'].includes(value.name)));
  } finally {f.close();}
});

test('one child repeating the same unchanged artifact read still triggers the loop guard', async () => {
  let attempts = 0;
  const f = await fixture({roles: ['evidence'], script: body => {
    const results = toolResults(body);
    if (!childRole(body)) {
      if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'delegate'}, 'root-select')]};
      return results.length === 1 ? {tool_calls: [call('task', {subagent_type: 'evidence',
        description: 'child:evidence Inspect supplied notes.'}, 'loop-task')]} : {content: 'Stopped repeated selection.'};
    }
    if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'project'}, 'loop-project')]};
    assert.ok(results.length < 4, 'the third unchanged read must stop the child');
    attempts++;
    return {tool_calls: [call(ARTIFACT, {view: 'get', artifactId: 'notes'}, `repeat-${attempts}`)]};
  }});
  try {
    const result = await f.invoke();
    assert.equal(attempts, 3);
    const stopped = result.messages.find(message => ToolMessage.isInstance(message) && message.tool_call_id === 'loop-task');
    assert.equal(stopped?.status, 'error');
    assert.match(stopped.content, /tool_call_loop_detected/);
    const rows = f.rows(), children = rows.filter(row => row.kind === 'child');
    assert.equal(children.length, 1);
    const reads = rows.filter(row => row.kind === 'tool' && row.envelope.name === ARTIFACT && row.envelope.roleExecution);
    assert.equal(reads.length, 3);
    assert.ok(reads.every(row => row.envelope.roleExecution.subagentId === children[0].call_id));
    assert.equal(new Set(reads.map(row => row.input_hash)).size, 1);
    assert.equal(f.capabilityCalls.length, 6);
    assert.ok(f.capabilityCalls.every(value => ['research.artifacts.get', 'research.artifacts.content'].includes(value.name)));
  } finally {f.close();}
});

test('General and Research cannot acquire or execute an inherited retired batch', async () => {
  const denied = new Set();
  const f = await fixture({roles: ['research'], script: body => {
    const role = childRole(body), results = toolResults(body);
    if (!role) {
      if (results.length === 0) return {tool_calls: [call('select_tools', {group: 'delegate'}, 'root-select')]};
      return results.length === 1 ? {tool_calls: ['general-purpose', 'research'].map(name => call('task',
        {subagent_type: name, description: `child:${name} Inspect only supplied context.`}, `task-${name}`))} : {content: 'No retired batch delegated.'};
    }
    assert.ok(!visible(body).includes(BATCH));
    if (results.length === 0) return {tool_calls: [call(BATCH, {operations: [{kind: 'artifact_read', artifactId: 'notes'}]}, `forged-${role}`)]};
    assert.match(results.find(message => message.tool_call_id === `forged-${role}`).content, /not an available tool/);
    denied.add(role);
    return {content: 'Batch unavailable in this role.'};
  }});
  try {
    await f.invoke();
    assert.deepEqual([...denied].sort(), ['general-purpose', 'research']);
    assert.deepEqual(f.capabilityCalls, []);
    assert.equal(f.rows().filter(row => row.envelope.parentTool === BATCH).length, 0);
    assert.equal(f.rows().filter(row => row.kind === 'child').length, 2);
    assertReadLedger(f, []);
    for (const spec of f.revision().subagents) assert.ok(!spec.tools.includes(BATCH));
  } finally {f.close();}
});

test('selection never grants a target absent from the frozen manifest even when its real instance exists', async () => {
  const f = await fixture({omitTargets: [ARTIFACT], script: body => {
    assert.ok(!visible(body).includes(ARTIFACT));
    if (toolResults(body).length === 0) return {tool_calls: [call(ARTIFACT, {view: 'get', artifactId: 'notes'}, 'denied-artifact')]};
    assert.fail('manifest drift must stop before another model request');
  }});
  try {
    assert.ok(f.realTools.some(tool => tool.name === ARTIFACT));
    assert.ok(!f.authority.tools.some(tool => tool.modelVisibleName === ARTIFACT));
    await assert.rejects(f.invoke(), /agent_capability_manifest_tool_not_authorized:artifact_read/);
    assert.deepEqual(f.capabilityCalls, []);
    assert.ok(!f.rows().some(row => row.envelope.name === ARTIFACT));
  } finally {f.close();}
});

for (const mode of ['plan', 'run']) {
  test(`${mode} never acquires retired batch from the builder`, async () => {
    const f = await fixture({mode, roles: ['evidence'], script: body => {
      assert.ok(!visible(body).includes(BATCH));
      if (toolResults(body).length === 0) return {tool_calls: [call(BATCH,
        {operations: [{kind: 'artifact_read', artifactId: 'notes'}]}, 'forged-batch')]};
      return {content: 'Batch unavailable.'};
    }});
    try {
      const original = JSON.stringify(f.authority);
      const result = await f.invoke();
      const forged = result.messages.find(message => ToolMessage.isInstance(message) && message.tool_call_id === 'forged-batch');
      assert.equal(forged.status, 'error');
      assert.match(forged.content, /not an available tool/);
      assert.deepEqual(f.capabilityCalls, []);
      assert.ok(!f.rows().some(row => row.envelope.parentTool === BATCH || row.envelope.name === BATCH));
      assert.ok(!f.revision().tools.some(tool => tool.name === BATCH));
      assert.ok(f.revision().subagents.every(spec => !spec.tools.includes(BATCH)));
      assert.equal(JSON.stringify(f.authority), original);
    } finally {f.close();}
  });
}
