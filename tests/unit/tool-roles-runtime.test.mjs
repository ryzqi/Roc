import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {ChatOpenAI} from '@langchain/openai';
import {HumanMessage, ToolMessage} from '@langchain/core/messages';
import {tool} from '@langchain/core/tools';
import {Command, MemorySaver, InMemoryStore} from '@langchain/langgraph';
import {z} from 'zod';

let api, directory;
before(async () => {
  mkdirSync('.runtime/tmp', {recursive: true});
  directory = mkdtempSync(join(process.cwd(), '.runtime/tmp/roles-runtime-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export {buildDeepAgent} from './src/main/services/deep-agent/agent-builder';
    export {adaptDeepAgentRun} from './src/main/services/deep-agent/deep-agent-stream-adapter';
    export {consumeDeepAgentEventStream,createStreamConsumerState,createUsageAccumulator} from './src/main/services/deep-agent/stream-consumers';
    export * from './src/main/services/deep-agent/tools/roles';
    export * from './src/main/services/deep-agent/tools/role-execution';
    export {defineToolResult} from './src/main/services/deep-agent/tools/definitions/result-contract';
    export {createEffectiveToolPolicy} from './src/main/services/deep-agent/model-tool-exposure';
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
  api = await import(outfile);
});
after(() => {if (directory) rmSync(directory, {recursive: true, force: true});});

async function waitFor(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('parallel role fixture barrier timed out')), 5000);
    })]);
  } finally {clearTimeout(timer);}
}

const roleNames = {
  research: 'web_search', literature: 'research_search_literature', evidence: 'research_wiki_search_science',
  writing: 'research_lint_tex', review: 'research_review_read', experiment: 'research_derive_results',
  'general-purpose': 'read_file'
};
const basic = ['ls', 'read_file', 'glob', 'grep', 'read_context_artifact', 'tool_search'];
const frozen = value => {
  if (value && typeof value === 'object') {Object.values(value).forEach(frozen); Object.freeze(value);}
  return value;
};
function contract(name, patch = {}) {
  return {canonicalIdentity: `${name.startsWith('research_') ? 'research' : name.startsWith('web_') ? 'web' : 'builtin'}:${name}`,
    modelVisibleName: name, toolVersion: 'role-runtime-fixture-v1', provenance: {kind: 'builtin', source: 'roc'},
    executionScopes: ['main', 'subagent'], effectClass: name.startsWith('web_') || name === 'research_search_literature' ? 'network_read' : 'none',
    riskLevel: 'low', approvalPolicy: {kind: 'none'}, resourceScope: 'app', idempotencyStrategy: 'none', reconcileStrategy: 'none', ...patch};
}
function manifest(extra = []) {
  const compiled = api.compileRunCapabilityManifest({mode: 'run', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []}}).manifest;
  const contracts = new Map([...basic, 'task', 'write_todos', ...Object.values(roleNames)].map(name => [name, contract(name)]));
  contracts.set('task', contract('task', {executionScopes: ['main']}));
  for (const value of extra) contracts.set(value.modelVisibleName, value);
  const {manifestHash, ...data} = {...compiled, tools: [...contracts.values()]};
  return frozen({...data, manifestHash: api.createRunCapabilityManifestHash(data)});
}
function call(name, args, id) {return {id, type: 'function', function: {name, arguments: JSON.stringify(args)}};}
const messagesText = body => body.messages.filter(m => m.role === 'user').map(m => m.content).join('\n');
const toolResults = body => body.messages.filter(m => m.role === 'tool');

async function fixture({script, extraContracts = [], roles = Object.keys(roleNames).filter(r => r !== 'general-purpose'), middleware,
  handlers = {}} = {}) {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  db.exec(`INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
    VALUES ('thread','chat','Roles','Roles','active','2026-12-08','2026-12-08');
    INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
    VALUES ('run','thread',1,'Roles','running','2026-12-08','{}','chat');`);
  const taskContract = {contractVersion: 1, objective: 'Role scope test', constraints: [], kind: 'reply',
    criteria: [{id: 'response', description: 'Return findings', check: {kind: 'response'}}]};
  db.prepare('INSERT INTO agent_task_contracts (run_id,contract_json) VALUES (?,?)').run('run', JSON.stringify(taskContract));
  const ledger = new api.RunUsageLedger(db);
  const modelConfig = {policyVersion: 1, contextWindowTokens: 128000, maxOutputTokens: 1000};
  const observer = new api.RunUsageObserver(ledger, 'run', modelConfig, 'pending');
  const requests = [], dispatched = [], scriptErrors = [];
  const model = new ChatOpenAI({model: 'role-fixture', apiKey: 'fixture-only', streaming: false, maxRetries: 0,
    configuration: {baseURL: 'http://role-fixture.invalid/v1', fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      let message;
      try { message = await script(body, requests, init.signal); }
      catch (error) {scriptErrors.push(error.message); throw error;}
      return new Response(JSON.stringify({id: `fixture-${requests.length}`, object: 'chat.completion', created: 0, model: body.model,
        choices: [{index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: {role: 'assistant', content: null, ...message}}],
        usage: {prompt_tokens: 20, completion_tokens: 5, total_tokens: 25}}), {headers: {'content-type': 'application/json'}});
    }}});
  const authority = manifest(extraContracts);
  const custom = [...new Set([...Object.values(roleNames).filter(name => name !== 'read_file'), 'read_context_artifact',
    ...extraContracts.map(t => t.modelVisibleName).filter(name => !['write_file', 'edit_file', 'delete', 'execute'].includes(name))])]
    .map(name => tool(async args => {dispatched.push({name, args}); return JSON.stringify(await (handlers[name]?.(args) ?? {ok: true, name}));},
      {name, description: `Inspect ${name}.`, schema: z.object({query: z.string().optional()}).strict()}));
  for (const runtime of custom) {
    if (runtime.name === 'research_search_literature') api.defineToolResult(z.object({searchId: z.string().min(1),
      candidates: z.array(z.object({candidateId: z.string().min(1)}).strict())}).strict(), {
      discovery: {domain: 'literature', produces: ['literature.searchId', 'literature.candidateId']},
      handles: result => ['literature.searchId', ...(result.candidates.length ? ['literature.candidateId'] : [])]
    }).bind(runtime);
    if (runtime.name === 'research_read_literature_search') runtime.metadata = {modelMetadataSource: 'roc',
      toolCatalog: {domain: 'literature', prerequisites: ['research:research_search_literature'], consumes: ['literature.searchId']}};
  }
  const backend = {
    lsInfo: async () => [], downloadFiles: async () => [],
    read: async path => {dispatched.push({name: 'read_file', path}); return {content: 'bounded source', startLine: 1, endLine: 1, totalLines: 1};},
    write: async () => assert.fail('child filesystem must stay readonly'), edit: async () => assert.fail('child filesystem must stay readonly')
  };
  const counter = api.createContextTokenCounter({modelId: 'role-fixture', providerType: 'openai_compatible', baseUrl: 'http://role-fixture.invalid'});
  const profile = await api.deriveContextCapacityProfile({contextWindowTokens: 128000, counter, systemPrompt: 'Root', tools: []});
  const subagents = api.createRoleSubagents({manifest: authority, roles, tools: custom});
  if (middleware) for (const spec of subagents) spec.middleware = [middleware(spec.name)];
  const input = {snapshot: {runId: 'run', threadId: 'thread', mode: 'run', model: 'role-fixture', modelConfig,
    capabilityManifest: authority, workspace: null, workspaceIdentity: null, researchProjectId: null,
    taskContract, runOrigin: 'chat'},
    usageLedger: ledger, usageObserver: observer, model, systemPrompt: 'Root delegate using task.', backend,
    store: new InMemoryStore(), memorySources: [], skillSources: [], subagents, tools: custom, checkpointer: new MemorySaver(),
    toolEffectStore: new api.AgentToolEffectStore(db),
    contextCompaction: {artifactStore: new api.ContextArtifactStore(db), capacityProfile: profile, usageObserver: observer,
      tokenCounter: counter, emitEvent() {}, sessionHistory: {recordPreCompactionFlush() {assert.fail('unexpected fixture compaction');}}}};
  const rebuild = () => {const built = api.buildDeepAgent(input); observer.setRevision(built.revision); return built.agent;};
  const agent = rebuild();
  const config = {configurable: {thread_id: 'thread'}, recursionLimit: 60};
  const rows = () => db.prepare('SELECT * FROM agent_calls ORDER BY created_at,call_id').all().map(row => ({...row,
    envelope: JSON.parse(row.envelope_json), outcome: row.outcome_json ? JSON.parse(row.outcome_json) : undefined}));
  return {db, input, agent, config, requests, dispatched, scriptErrors, rows, rebuild, close: () => db.close()};
}

test('real builder delegates to seven isolated roles, records actual exposures and rejects general write hallucinations', async () => {
  const f = await fixture({extraContracts: [contract('write_file', {effectClass: 'workspace_mutation'})], script: body => {
    const text = messagesText(body), resultCount = toolResults(body).length;
    if (!text.startsWith('child:')) return resultCount === 0 ? {tool_calls: Object.keys(roleNames).map(role =>
      call('task', {subagent_type: role, description: `child:${role} ${basic.join(' ')} ${roleNames[role]}`}, `task-${role}`))} : {content: 'Complete'};
    const role = text.match(/^child:(\S+)/)[1];
    const visible = body.tools.map(t => t.function.name);
    if (resultCount > 0) assert.ok(visible.includes(roleNames[role]), `${role} primary tool: ${visible}`);
    assert.ok(!visible.includes('write_todos'));
    assert.ok(!visible.includes('write_file'));
    const expected = api.createToolRolePolicy(f.input.snapshot.capabilityManifest, role).allowedToolNames;
    assert.ok(visible.every(name => expected.includes(name)), `${role}: ${visible}`);
    if (resultCount === 0) return {tool_calls: [call('tool_search', {query: `${roleNames[role]} research_review_execute_query write_file web_search`, topK: 32}, `search-${role}`)]};
    const discovered = JSON.parse(toolResults(body)[0].content);
    assert.ok(discovered.cards.every(card => expected.includes(card.name)));
    if (resultCount === 1) return {tool_calls: [call(roleNames[role], role === 'general-purpose' ? {file_path: '/workspace/source.txt'} : {query: 'bounded'}, `read-${role}`)]};
    if (resultCount === 2 && role === 'general-purpose') return {tool_calls: [call('write_file', {file_path: '/workspace/source.txt', content: 'forbidden'}, 'forged-write')]};
    return {content: `${role} findings`};
  }});
  try {
    const original = JSON.stringify(f.input.snapshot.capabilityManifest);
    const result = await f.agent.invoke({messages: [new HumanMessage('Delegate with task.')]}, f.config);
    assert.deepEqual(f.scriptErrors, []);
    const completedTasks = result.messages.filter(message => ToolMessage.isInstance(message) && message.name === 'task');
    assert.equal(completedTasks.length, 7);
    assert.ok(completedTasks.every(message => typeof message.artifact?.checkpoint_ns === 'string'));
    assert.equal(JSON.stringify(f.input.snapshot.capabilityManifest), original);
    assert.deepEqual(f.dispatched.map(d => d.name).sort(), Object.values(roleNames).sort());
    const rows = f.rows(), children = rows.filter(r => r.kind === 'child');
    assert.equal(children.length, 7);
    const receipts = rows.filter(r => r.kind === 'model').flatMap(r => r.envelope.toolDiscovery?.roleReceipt ?? []);
    assert.deepEqual([...new Set(receipts.map(r => r.role))].sort(), Object.keys(roleNames).sort());
    for (const row of rows.filter(r => r.envelope.toolDiscovery?.roleReceipt)) {
      const receipt = row.envelope.toolDiscovery.roleReceipt;
      assert.equal(receipt.runId, 'run');
      assert.ok(children.some(child => child.call_id === receipt.subagentId && child.envelope.subagentType === receipt.role));
      assert.deepEqual([...receipt.actualAllowedToolNames].sort(), row.envelope.visibleTools.map(t => t.name).sort());
      assert.equal(receipt.source, 'runtime_tool_exposure');
    }
    const general = children.find(r => r.envelope.subagentType === 'general-purpose');
    assert.deepEqual(general.envelope.permissions, ['workspace_read']);
    assert.ok(rows.filter(r => r.kind === 'tool').every(r => children.some(child => child.call_id === r.envelope.roleExecution.subagentId)));
  } finally {f.close();}
});

test('approval interrupt and rebuilt checkpoint preserve the role subset and child identity', async () => {
  const f = await fixture({roles: ['review'], extraContracts: [contract('research_review_execute_query', {
    effectClass: 'external_call', approvalPolicy: {kind: 'required', allowedDecisions: ['approve', 'reject']},
    idempotencyStrategy: 'tool_call', reconcileStrategy: 'manual_confirmation'
  })], script: body => {
    const text = messagesText(body), results = toolResults(body);
    if (!text.startsWith('child:')) return results.length ? {content: 'Reviewed'} : {tool_calls: [call('task', {
      subagent_type: 'review', description: 'child:review research_review_execute_query'
    }, 'approval-task')]};
    return results.length ? {content: 'Query complete'} : {tool_calls: [call('research_review_execute_query', {query: 'bounded'}, 'review-query')]};
  }});
  try {
    const pending = await f.agent.invoke({messages: [new HumanMessage('Delegate with task.')]}, f.config);
    assert.equal(pending.__interrupt__.length, 1);
    assert.equal(f.dispatched.length, 0);
    const child = f.rows().find(r => r.kind === 'child');
    assert.equal(child.state, 'unknown');
    const original = child.envelope;
    const rebuilt = f.rebuild();
    await rebuilt.invoke(new Command({resume: {[pending.__interrupt__[0].id]: {decisions: [{type: 'approve'}]}}}), f.config);
    assert.deepEqual(f.dispatched.map(d => d.name), ['research_review_execute_query']);
    const settled = f.rows().filter(r => r.kind === 'child');
    assert.equal(settled.length, 1);
    assert.equal(settled[0].state, 'settled');
    for (const [key, value] of Object.entries(original)) assert.deepEqual(settled[0].envelope[key], value);
    const receipts = f.rows().filter(r => r.kind === 'model').flatMap(r => r.envelope.toolDiscovery?.roleReceipt ?? []);
    assert.ok(receipts.length >= 2);
    assert.ok(receipts.every(r => r.subagentId === child.call_id && r.role === 'review'));
    assert.ok(receipts.every(r => !r.actualAllowedToolNames.includes('write_file')));
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM agent_tool_effects WHERE status='succeeded'").get().n, 1);
    const spec = f.input.subagents[0];
    f.input.subagents = [{...spec, tools: []}];
    assert.throws(f.rebuild, /run_harness_revision_changed/);
  } finally {f.close();}
});

test('parallel calls of the same real role keep search choices, observed handles and receipts invocation scoped', async () => {
  const source = 'research_search_literature', reader = 'research_read_literature_search', status = 'research_literature_status';
  const aSearched = Promise.withResolvers(), bSearched = Promise.withResolvers();
  const aObserved = Promise.withResolvers(), bReaderSearched = Promise.withResolvers(), aReaderSearched = Promise.withResolvers();
  const executions = new Map(), summaries = new Map();
  const f = await fixture({roles: ['literature'], extraContracts: [contract(reader), contract(status)],
    handlers: {[source]: () => ({searchId: 'only-alpha-search', candidates: [{candidateId: 'only-alpha-candidate'}]})},
    script: async body => {
      const text = messagesText(body), results = toolResults(body);
      if (!text.startsWith('child:')) return results.length ? {content: 'Complete'} : {tool_calls: ['A', 'B'].map(label =>
        call('task', {subagent_type: 'literature', description: `child:${label} Perform the bounded assignment.`}, `parallel-${label}`))};
      const label = text.match(/^child:(\S+)/)[1], count = results.length;
      const identity = api.readToolRoleExecution();
      assert.equal(identity.role, 'literature');
      const prior = executions.get(label);
      if (prior) assert.equal(identity, prior, 'one host execution key spans all child model/tool calls');
      else executions.set(label, identity);
      const visible = body.tools.map(t => t.function.name);
      if (label === 'A') {
        if (count === 0) return {tool_calls: [call('tool_search', {query: source, topK: 1}, 'alpha-search')]};
        if (count === 1) {
          aSearched.resolve();
          await waitFor(bSearched.promise);
          assert.ok(visible.includes(source));
          assert.ok(!visible.includes(status));
          return {tool_calls: [call(source, {query: 'alpha'}, 'alpha-observation')]};
        }
        if (count === 2) {
          aObserved.resolve();
          await waitFor(bReaderSearched.promise);
          return {tool_calls: [call('tool_search', {query: reader, topK: 1}, 'alpha-reader-search')]};
        }
        aReaderSearched.resolve();
        assert.ok(!visible.includes(status), 'beta search selection must not enter alpha');
      } else {
        if (count === 0) {
          await waitFor(aSearched.promise);
          return {tool_calls: [call('tool_search', {query: status, topK: 1}, 'beta-search')]};
        }
        if (count === 1) {
          bSearched.resolve();
          assert.ok(visible.includes(status));
          assert.ok(!visible.includes(source), 'alpha search selection must not enter beta');
          await waitFor(aObserved.promise);
          return {tool_calls: [call('tool_search', {query: reader, topK: 1}, 'beta-reader-search')]};
        }
        bReaderSearched.resolve();
        await waitFor(aReaderSearched.promise);
        assert.ok(visible.includes(source), 'beta still needs its own source search');
        const card = JSON.parse(results.at(-1).content);
        assert.ok(card.selectedIds.includes(`research:${source}`), 'alpha result must not satisfy beta prerequisite');
      }
      const current = f.rows().find(row => row.kind === 'model' && row.state === 'reserved' &&
        row.envelope.toolDiscovery?.roleReceipt?.subagentId === identity.subagentId);
      assert.ok(current);
      summaries.set(label, current.envelope.toolDiscovery);
      return {content: `Findings ${label}`};
    }});
  try {
    await f.agent.invoke({messages: [new HumanMessage('Delegate with task.')]}, f.config);
    assert.deepEqual(f.scriptErrors, []);
    assert.equal(executions.size, 2);
    assert.notEqual(executions.get('A').subagentId, executions.get('B').subagentId);
    assert.notEqual(executions.get('A'), executions.get('B'));
    assert.deepEqual(f.dispatched, [{name: source, args: {query: 'alpha'}}]);
    const dependency = {toolId: `research:${reader}`, dependencyId: `research:${source}`};
    assert.ok(summaries.get('A').satisfiedDependencies.some(edge => edge.toolId === dependency.toolId && edge.dependencyId === dependency.dependencyId));
    assert.deepEqual(summaries.get('B').satisfiedDependencies, []);
    const children = f.rows().filter(row => row.kind === 'child');
    assert.equal(children.length, 2);
    assert.ok(children.every(row => row.state === 'settled'));
    assert.equal(api.readToolRoleExecution(), undefined);
    for (const row of f.rows().filter(row => row.kind === 'tool')) {
      assert.ok(children.some(child => child.call_id === row.envelope.roleExecution.subagentId));
    }
  } finally {f.close();}
});

test('real child model failure remains failed in both settlement and stream lifecycle', async () => {
  const f = await fixture({roles: [], script: body => {
    const text = messagesText(body), results = toolResults(body);
    if (text.startsWith('child:')) throw new Error('fixture_child_model_unavailable');
    return results.length ? {content: 'Child failed, no result accepted.'} : {tool_calls: [call('task', {
      subagent_type: 'general-purpose', description: 'child:general-purpose Read the source.'
    }, 'failing-child')]};
  }});
  try {
    const raw = await f.agent.streamEvents({messages: [new HumanMessage('Delegate with task.')]}, {...f.config, version: 'v3'});
    const adapted = api.adaptDeepAgentRun(raw, {projectToolOutput: ({output}) => output});
    const events = [];
    for await (const event of adapted.events) events.push(event);
    await adapted.output;
    const child = f.rows().find(row => row.kind === 'child');
    assert.equal(child.envelope.outcomeStatus, 'failed', JSON.stringify(child));
    const lifecycle = events.filter(event => event.type.startsWith('subagent_'));
    assert.deepEqual(lifecycle.map(event => event.type), ['subagent_started', 'subagent_failed'],
      JSON.stringify(lifecycle));
  } finally {f.close();}
});

test('cancelling a real child leaves a failed settlement and no open projected lifecycle', async () => {
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const f = await fixture({roles: [], script: async (body, _requests, signal) => {
    const text = messagesText(body);
    if (text.startsWith('child:')) {
      started.resolve();
      await new Promise((_, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, {once: true});
      });
      assert.fail('aborted child must not produce a result');
    }
    return {tool_calls: [call('task', {
      subagent_type: 'general-purpose', description: 'child:general-purpose Read the source.'
    }, 'cancelled-child')]};
  }});
  try {
    const raw = await f.agent.streamEvents({messages: [new HumanMessage('Delegate with task.')]}, {
      ...f.config, version: 'v3', signal: controller.signal
    });
    const adapted = api.adaptDeepAgentRun(raw, {projectToolOutput: ({output}) => output});
    const output = Promise.allSettled([adapted.output]);
    const events = [];
    const consumed = api.consumeDeepAgentEventStream({events: adapted.events,
      state: api.createStreamConsumerState({usageAccumulator: api.createUsageAccumulator()}), runId: 'run',
      callbacks: {emitRuntimeEvent(event) {events.push(event);}}}).then(() => undefined, error => error);
    await waitFor(started.promise);
    controller.abort(new DOMException('fixture_cancelled', 'AbortError'));
    assert.ok(await waitFor(consumed), 'cancellation must not become a successful root result');
    assert.equal((await waitFor(output))[0].status, 'rejected');
    const child = f.rows().find(row => row.kind === 'child');
    assert.equal(child.envelope.outcomeStatus, 'failed', JSON.stringify(child));
    const lifecycle = events.filter(event => event.type === 'subagent_event').map(event => event.event.kind);
    assert.deepEqual(lifecycle, ['started', 'failed']);
    assert.equal(f.requests.length, 2, 'cancellation must not retry or resume the parent model');
  } finally {controller.abort(); f.close();}
});
