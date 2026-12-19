import Database from 'better-sqlite3';
import { ChatOpenAI } from '@langchain/openai';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function workspaceManifest(api) {
  const {manifestHash: _hash, ...compiled} = api.compileRunCapabilityManifest({
    mode: 'chat', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
    mcpServers: [], skills: [], workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []}
  }).manifest;
  const base = {...compiled, tools: compiled.tools.filter(tool => ['write_file', 'read_file', 'select_tools'].includes(tool.modelVisibleName))};
  return {...base, manifestHash: api.createRunCapabilityManifestHash(base)};
}

export function streamedResponse({write = false, select = false, text = 'Recovered the write.'} = {}) {
  const chunk = {id: randomUUID(), object: 'chat.completion.chunk', created: 0, model: 'fault-fixture', choices: [{
    index: 0, delta: write || select ? {role: 'assistant', tool_calls: [{index: 0, id: select ? 'select-authoring' : 'write-once', type: 'function',
      function: {name: select ? 'select_tools' : 'write_file', arguments: JSON.stringify(select ? {group: 'authoring'} :
        {file_path: '/workspace/result.txt', content: 'written once'})}}]} :
      {role: 'assistant', content: text}, finish_reason: write || select ? 'tool_calls' : 'stop'
  }]};
  const usage = {...chunk, choices: [], usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15}};
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
    {headers: {'content-type': 'text/event-stream'}});
}

// 只转换真实 Roc 模型回执的传输格式；保留原始内容、工具 ID、参数和真实用量。
export function streamedModelResponse(response) {
  const choice = response.choices[0];
  const delta = {...choice.message, ...(choice.message.tool_calls ? {
    tool_calls: choice.message.tool_calls.map((call, index) => ({...call, index}))} : {})};
  const chunk = {id: response.id, object: 'chat.completion.chunk', created: response.created, model: response.model,
    choices: [{index: 0, delta, finish_reason: choice.finish_reason}]};
  const usage = response.usage ? `data: ${JSON.stringify({...chunk, choices: [], usage: response.usage})}\n\n` : '';
  return new Response(`data: ${JSON.stringify(chunk)}\n\n${usage}data: [DONE]\n\n`,
    {headers: {'content-type': 'text/event-stream'}});
}

export function openFaultRuntime(api, root, fetch, {file = join(root, 'agent.sqlite'), timeout, modelIdentity} = {}) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  api.applyAgentDatabaseSchema(db);
  const memory = new Database(':memory:');
  api.applyMemoryDatabaseSchema(memory);
  const paths = new api.RocPaths(join(root, 'state'));
  paths.ensureTree();
  const modelId = modelIdentity?.model ?? 'fault-fixture';
  const providerId = modelIdentity?.providerId ?? 'fixture';
  const maxOutputTokens = modelIdentity?.maxOutputTokens ?? 512;
  const model = new ChatOpenAI({model: modelId, apiKey: 'fixture', maxRetries: 0, maxTokens: maxOutputTokens,
    ...(timeout === undefined ? {} : {timeout}), configuration: {baseURL: 'http://fixture.invalid/v1', fetch}});
  const handle = {model, modelId,
    provider: {id: providerId, name: 'Fixture', type: 'openai_compatible', enabled: true, models: [],
      endpoint: 'http://fixture.invalid/v1', credentialRef: null},
    runtime: {providerType: 'openai_compatible', baseUrl: null, streaming: false, modelKwargs: {},
      contextWindowTokens: modelIdentity?.contextWindowTokens ?? 65536, maxOutputTokens}};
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
    modelFactory: {createDefaultModelHandle: async () => ({providerId, modelId: handle.modelId, langChainHandle: handle}),
      createModelHandleByProviderAndModel: async () => ({providerId, modelId: handle.modelId, langChainHandle: handle})},
    capabilityPreviewProvider: async () => ({runnable: false, modelId: handle.modelId, builtInTools: [], toolCards: [], skillCards: [],
      subagents: [], interruptOn: {}, manifest, reason: 'Local fault fixture'})});
  return {db, runtime, repository, ledger, effectStore, checkpointer, eventBus, async close() {
    try {
      for (const {id} of db.prepare("SELECT id FROM agent_runs WHERE status='running'").all()) await runtime.cancelRun({runId: id});
      await runtime.shutdown();
    } finally { db.close(); memory.close(); }
  }};
}
