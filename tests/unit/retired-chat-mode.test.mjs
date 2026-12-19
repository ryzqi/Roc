import assert from 'node:assert/strict';
import {test} from 'node:test';
import {HumanMessage} from '@langchain/core/messages';
import {ChatOpenAI} from '@langchain/openai';
import {tool} from 'langchain';
import Database from 'better-sqlite3';
import {z} from 'zod';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {readFileSync} from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const options = {platform: 'node', external: [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)],
  tempDir: '.runtime/tmp/retired-chat-mode'};
const [chat, agentSchema, manifestApi, builder, promptApi, polish, database, usage, artifacts] = await Promise.all([
  importTypeScriptModule('src/shared/schemas/chat.ts', options),
  importTypeScriptModule('src/shared/schemas/agent.ts', options),
  importTypeScriptModule('src/main/plugins/agent/run-capability-manifest.ts', options),
  importTypeScriptModule('src/main/services/deep-agent/agent-builder.ts', options),
  importTypeScriptModule('src/main/services/deep-agent/context/prompt-blocks.ts', options),
  importTypeScriptModule('src/renderer/latex/inline-polish.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-schemas.ts', options),
  importTypeScriptModule('src/main/services/deep-agent/run-usage-ledger.ts', options),
  importTypeScriptModule('src/main/services/deep-agent/context/context-artifact-store.ts', options)
]);
const request = polish.polishRequest({requestId: 'polish-1', projectId: 'not-for-model',
  workspacePath: '/host', filePath: 'private.tex', original: 'Original selected text.'});
const empty = {mcpServers: [], skills: []};
const base = {mode: 'chat', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
  mcpServers: [], skills: [], requestedCapabilities: empty, workflowHint: 'inline_text_polish'};

test('retired mode is rejected on start, preview, and event replay', () => {
  for (const mode of ['chat', 'task']) {
    assert.ok(chat.chatStartRunRequestSchema.safeParse({input: 'fixture', mode, enabledCapabilities: empty}).success);
    assert.ok(agentSchema.agentCapabilityPreviewRequestSchema.safeParse({...empty, mode}).success);
  }
  for (const schema of [chat.chatStartRunRequestSchema, chat.chatStartRunIpcRequestSchema]) {
    assert.equal(schema.safeParse({input: 'historical', mode: 'plan', enabledCapabilities: empty}).success, false);
  }
  assert.equal(agentSchema.agentCapabilityPreviewRequestSchema.safeParse({...empty, mode: 'plan'}).success, false);
  assert.equal(agentSchema.runExecutionModeSchema.safeParse('plan').success, false);
  assert.equal(chat.chatRunEventSchema.safeParse({type: 'run_started', runId: 'fixture', threadId: 'thread',
    mode: 'plan', providerId: 'fixture', modelId: 'fixture', createdAt: '2026-12-19T00:00:00.000Z'}).success, false);
});

test('inline polish submits only a fresh bounded JSON reply and gets an empty frozen manifest', () => {
  assert.ok(chat.chatStartRunIpcRequestSchema.safeParse(request).success);
  assert.doesNotMatch(request.input, /private\.tex|not-for-model|\/host/u);
  for (const patch of [{threadId: 'existing'}, {researchProjectId: 'project'}, {explicitSkillIds: ['file']},
    {enabledCapabilities: {mcpServers: ['connected'], skills: []}}, {responseContract: undefined},
    {workspacePath: '/host'}, {dispatchKey: 'wrong-id'}, {mode: 'task'}]) {
    assert.equal(chat.chatStartRunRequestSchema.safeParse({...request, ...patch}).success, false);
  }
  const compiled = manifestApi.compileRunCapabilityManifest(base);
  assert.deepEqual(compiled.manifest.tools, []);
  assert.deepEqual(compiled.manifest.resolvedCapabilities, empty);
  assert.deepEqual(compiled.subagents, []);
  assert.ok(manifestApi.isRunCapabilityManifestIntegrityValid(compiled.manifest));
  assert.throws(() => manifestApi.compileRunCapabilityManifest({...base, researchProjectId: 'project'}));
  const normal = manifestApi.compileRunCapabilityManifest({...base, workflowHint: null});
  assert.ok(normal.manifest.tools.some(tool => tool.modelVisibleName === 'write_file'));
  assert.ok(normal.manifest.tools.some(tool => tool.modelVisibleName === 'task'));
});

test('actual Deep Agents polish request sends no tool schemas or private task context', async t => {
  const receipts = [];
  const db = new Database(':memory:');
  t.after(() => db.close());
  database.applyAgentDatabaseSchema(db);
  db.exec(`INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
    VALUES ('thread','chat','Polish','Polish','active','2026-12-19','2026-12-19');
    INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
    VALUES ('run','thread',1,'Fixture','running','2026-12-19','{"mcpServers":[],"skills":[]}','chat');`);
  const ledger = new usage.RunUsageLedger(db);
  const model = new ChatOpenAI({apiKey: 'fixture', model: 'fixture', streaming: false, maxRetries: 0,
    configuration: {baseURL: 'https://fixture.invalid', fetch: async (_url, init) => {
      receipts.push(JSON.parse(init.body));
      return Response.json({id: 'fixture', object: 'chat.completion', created: 0, model: 'fixture',
        choices: [{index: 0, finish_reason: 'stop', message: {role: 'assistant',
          content: '{"requestId":"polish-1","replacement":"Revised text."}'}}],
        usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}});
    }}});
  const manifest = manifestApi.compileRunCapabilityManifest(base).manifest;
  const taskContract = {contractVersion: 1, objective: 'Revise the selection.', constraints: [], kind: 'reply',
    criteria: [{id: 'response', description: 'Visible reply', check: {kind: 'response'}}],
    responseContract: request.responseContract};
  db.prepare('INSERT INTO agent_task_contracts(run_id,contract_json) VALUES (?,?)').run('run', JSON.stringify(taskContract));
  const prompt = promptApi.serializePromptBlocks(promptApi.buildPromptBlocks({workspacePath: null,
    workflowHint: request.workflowHint, tools: [], explicitSkillContexts: [], referencedFileContexts: [],
    researchProjectId: null, taskContract}));
  const denied = () => assert.fail('text-only workflow accessed a tool or backend');
  const observer = {invoke: input => input.invoke(), withContextCycle: (_id, run) => run()};
  const count = async () => ({tokens: 10, estimated: false});
  const counter = {countMessages: count, countText: count, wasEstimated: () => false};
  const {agent} = builder.buildDeepAgent({snapshot: {runId: 'run', threadId: 'thread', mode: 'run',
    workflowHint: request.workflowHint, model: {providerId: 'fixture', modelId: 'fixture'},
    modelConfig: {policyVersion: 1, contextWindowTokens: 128000, maxOutputTokens: 500},
    capabilityManifest: manifest, workspace: null, workspaceIdentity: null, researchProjectId: null,
    taskContract, runOrigin: 'chat'}, usageLedger: ledger, usageObserver: observer,
    model, systemPrompt: prompt, backend: {read: denied, write: denied, downloadFiles: denied},
    memorySources: [], skillSources: [], subagents: [],
    tools: [tool(async () => denied(), {name: 'not_authorized', description: 'Unavailable fixture.',
      schema: z.object({})})],
    contextCompaction: {artifactRecoveryEnabled: false, artifactStore: new artifacts.ContextArtifactStore(db), capacityProfile: {contextWindowTokens: 128000, modelInputTokens: 120000, reservedOutputTokens: 500,
      systemToolOverheadTokens: 400, summaryInputTokens: 1024, safetyMarginTokens: 250},
      tokenCounter: counter, usageObserver: observer, emitEvent: () => {}, sessionHistory: {}}});
  const result = await agent.invoke({messages: [new HumanMessage(request.input)]}, {recursionLimit: 60});
  assert.equal(JSON.parse(result.messages.at(-1).content).replacement, 'Revised text.');
  assert.equal(receipts.length, 1);
  assert.deepEqual(receipts[0].tools ?? [], []);
  assert.doesNotMatch(JSON.stringify(receipts[0].messages), /not-for-model|private\.tex|not_authorized|proposed_plan/u);
});
