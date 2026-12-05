import Database from 'better-sqlite3';
import { ChatOpenAI } from '@langchain/openai';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function workspaceManifest(api) {
  const {manifestHash: _hash, ...compiled} = api.compileRunCapabilityManifest({
    mode: 'chat', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []}
  }).manifest;
  const base = {...compiled, tools: compiled.tools.filter(tool => ['write_file', 'read_file'].includes(tool.modelVisibleName))};
  return {...base, manifestHash: api.createRunCapabilityManifestHash(base)};
}

export function streamedResponse({write = false, text = 'Recovered the write.'} = {}) {
  const chunk = {id: randomUUID(), object: 'chat.completion.chunk', created: 0, model: 'fault-fixture', choices: [{
    index: 0, delta: write ? {role: 'assistant', tool_calls: [{index: 0, id: 'write-once', type: 'function',
      function: {name: 'write_file', arguments: JSON.stringify({file_path: '/workspace/result.txt', content: 'written once'})}}]} :
      {role: 'assistant', content: text}, finish_reason: write ? 'tool_calls' : 'stop'
  }]};
  const usage = {...chunk, choices: [], usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15}};
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
    {headers: {'content-type': 'text/event-stream'}});
}

export function openFaultRuntime(api, root, fetch, {file = join(root, 'agent.sqlite'), timeout} = {}) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  api.applyAgentDatabaseSchema(db);
  const memory = new Database(':memory:');
  api.applyMemoryDatabaseSchema(memory);
  const paths = new api.RocPaths(join(root, 'state'));
  paths.ensureTree();
  const model = new ChatOpenAI({model: 'fault-fixture', apiKey: 'fixture', maxRetries: 0, maxTokens: 512,
    ...(timeout === undefined ? {} : {timeout}), configuration: {baseURL: 'http://fixture.invalid/v1', fetch}});
  const handle = {model, modelId: 'fault-fixture',
    provider: {id: 'fixture', name: 'Fixture', type: 'openai_compatible', enabled: true, models: [],
      endpoint: 'http://fixture.invalid/v1', credentialRef: null},
    runtime: {providerType: 'openai_compatible', baseUrl: null, streaming: false, modelKwargs: {},
      contextWindowTokens: 65536, maxOutputTokens: 512}};
  const eventBus = new api.EventBus({error: () => {}});
  const runEventLog = new api.AgentRunEventLog(db);
  const repository = new api.AgentSessionRepository(db, {runEventLog});
  const ledger = new api.RunUsageLedger(db);
  const effectStore = new api.AgentToolEffectStore(db);
  const checkpointer = new api.RocSqliteCheckpointer(db);
  const manifest = workspaceManifest(api);
  const runtime = new api.AgentPluginRuntime({repository, eventBus, runEventLog,
    executionGrantBroker: api.openExecutionGrantBroker(db),
    effectReconciliationService: new api.EffectReconciliationService(effectStore),
    deepAgentExecutor: api.createAgentDeepAgentExecutor({executionGrantBroker: api.openExecutionGrantBroker(db),
      usageLedger: ledger, capabilities: new api.CapabilityRegistry(), checkpointer,
      contextArtifactStore: new api.ContextArtifactStore(db), paths, sessionHistory: repository,
      store: new api.RocSqliteStore(memory), toolEffectStore: effectStore}),
    modelFactory: {createDefaultModelHandle: async () => ({providerId: 'fixture', modelId: handle.modelId, langChainHandle: handle}),
      createModelHandleByProviderAndModel: async () => ({providerId: 'fixture', modelId: handle.modelId, langChainHandle: handle})},
    capabilityPreviewProvider: async () => ({runnable: false, modelId: handle.modelId, builtInTools: [], toolCards: [], skillCards: [],
      subagents: [], interruptOn: {}, manifest, reason: 'Local fault fixture'})});
  return {db, runtime, repository, ledger, effectStore, checkpointer, eventBus, async close() {
    try {
      for (const {id} of db.prepare("SELECT id FROM agent_runs WHERE status='running'").all()) await runtime.cancelRun({runId: id});
      await runtime.shutdown();
    } finally { db.close(); memory.close(); }
  }};
}
