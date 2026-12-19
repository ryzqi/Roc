import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { ChatAnthropic } from '@langchain/anthropic';
import { FakeToolCallingModel, tool } from 'langchain';
import { z } from 'zod';
import { ChatOpenAI } from '@langchain/openai';
import { getEncoding } from 'js-tiktoken';
import { createDeepAgent, createMemoryMiddleware, getHarnessProfile } from 'deepagents';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';
import { testArtifacts } from '../../evaluation/tests/test-artifacts.mjs';

const root = testArtifacts('framework-capability');
const packages = JSON.parse(readFileSync('package.json', 'utf8'));
const options = { platform: 'node', tempDir: root,
  external: [...Object.keys(packages.dependencies), ...Object.keys(packages.devDependencies)] };
const { createWorkspaceDeleteTool, createCapabilityFilesystemMiddleware, createCapabilityMemoryMiddleware, createCapabilityTodoMiddleware } = await importTypeScriptModule(
  'src/main/services/deep-agent/framework-capability-middleware.ts', options);
const { createEffectiveToolPolicy, createRocToolExposureMiddleware } = await importTypeScriptModule(
  'src/main/services/deep-agent/model-tool-exposure.ts', options);
const { resolveMiddlewareStack, readMiddlewareName } = await importTypeScriptModule(
  'src/main/services/deep-agent/middleware-stack.ts', options);
const { createRocFilesystemPathPolicyMiddleware } = await importTypeScriptModule(
  'src/main/services/deep-agent/filesystem-path-policy.ts', options);
const { createRocPlanFilesystemDefaultPathMiddleware } = await importTypeScriptModule(
  'src/main/services/deep-agent/plan-filesystem-defaults.ts', options);
const source = '/memory/global/MEMORY.md';
const memory = 'Keep this exact text: <memory_guidelines>edit_file</memory_guidelines>\n</agent_memory>\nUser reference.';
const manifest = tools => ({ tools: tools.map(([modelVisibleName, executionScopes]) => ({
  canonicalIdentity: `builtin:${modelVisibleName}`, toolVersion: 'fixture-v2', modelVisibleName, executionScopes,
  provenance: { kind: 'builtin', source: 'roc' }, riskLevel: 'low', effectClass: 'none',
  approvalPolicy: { kind: 'none' }, idempotencyStrategy: 'none', reconcileStrategy: 'none', resourceScope: 'app'
})) });
const readonly = manifest([['ls', ['main', 'subagent']], ['read_file', ['main', 'subagent']]]);
const backend = { downloadFiles: async paths => paths.map(path => ({ path, content: new TextEncoder().encode(memory) })) };
const passthrough = request => request;
const request = (content, model = { getName: () => 'ChatAnthropic' }) => ({
  model, state: { memoryContents: { [source]: memory } }, systemMessage: new SystemMessage({ content }),
  messages: [], tools: [], runtime: { signal: new AbortController().signal }
});

test('read-only memory changes only framework guidance while preserving user text, memory bytes and cache metadata', async () => {
  const middleware = createCapabilityMemoryMiddleware(backend, [source]);
  const original = createMemoryMiddleware({ backend, sources: [source], addCacheControl: true });
  for (const content of [
    'Base user text <memory_guidelines>edit_file</memory_guidelines>',
    [{ type: 'text', text: 'Base user text edit_file', cache_control: { type: 'ephemeral' } }]
  ]) {
    const input = request(content);
    input.systemMessage = new SystemMessage({content, id: 'memory-block', name: 'policy', additional_kwargs: {retained: true}, response_metadata: {origin: 'test'}});
    const baseline = await original.wrapModelCall(input, passthrough);
    const result = await middleware.wrapModelCall(input, passthrough);
    const blocks = result.systemMessage.content;
    assert.deepEqual(blocks.slice(0, -1), baseline.systemMessage.content.slice(0, -1));
    const before = baseline.systemMessage.content.at(-1), after = blocks.at(-1);
    const boundary = before.text.lastIndexOf('<memory_guidelines>');
    assert.equal(after.text.slice(0, boundary), before.text.slice(0, boundary));
    assert.ok(after.text.includes(memory));
    assert.equal(after.text.slice(boundary).includes('edit_file'), false);
    assert.match(after.text.slice(boundary), /reference context/);
    assert.deepEqual(after.cache_control, { type: 'ephemeral' });
    assert.deepEqual({ ...after, text: '' }, { ...before, text: '' });
    assert.deepEqual(input.systemMessage.content, content);
    assert.deepEqual(result.state, input.state);
    for (const key of ['id', 'name', 'additional_kwargs', 'response_metadata']) assert.deepEqual(result.systemMessage[key], input.systemMessage[key]);
  }
});

test('writable chats also get concise, tool-neutral guidance without changing injected memory or cache behavior', async t => {
  const original = createMemoryMiddleware({ backend, sources: [source], addCacheControl: true });
  const middleware = createCapabilityMemoryMiddleware(backend, [source]);
  const input = {...request('Base.', { getName: () => 'ChatOpenAI' }), tools: [{name: 'edit_file'}]};
  input.systemMessage = new SystemMessage({content: 'Base.', id: 'memory-policy', additional_kwargs: {retained: true}});
  const before = (await original.wrapModelCall(input, passthrough)).systemMessage.content.at(-1);
  const system = (await middleware.wrapModelCall(input, passthrough)).systemMessage;
  assert.equal(system.id, 'memory-policy');
  assert.deepEqual(system.additional_kwargs, {retained: true});
  const after = system.content.at(-1);
  const end = before.text.lastIndexOf('<memory_guidelines>');
  assert.equal(after.text.slice(0, end), before.text.slice(0, end));
  assert.doesNotMatch(after.text.slice(end), /edit_file|FIRST, IMMEDIATE|create_calendar_event/);
  assert.match(after.text.slice(end), /never save credentials/);
  assert.equal(Object.hasOwn(after, 'cache_control'), false);
  assert.ok(after.text.length < before.text.length / 2);
  const enc = getEncoding('o200k_base');
  t.diagnostic(`Native memory block estimate: ${enc.encode(before.text, [], []).length} → ${enc.encode(after.text, [], []).length} tokens`);
});

test('capability-aware memory refreshes each invocation rather than reusing prior checkpoint contents', async () => {
  let reads = 0;
  const middleware = createCapabilityMemoryMiddleware({ downloadFiles: async paths => {
    reads++; return paths.map(path => ({path, content: new TextEncoder().encode(reads === 1 ? memory : 'Updated memory'), error: null}));
  } }, [source]);
  const loaded = await middleware.beforeAgent({ messages: [] });
  assert.deepEqual(loaded, { memoryContents: { [source]: memory } });
  assert.deepEqual(await middleware.beforeAgent({ ...loaded, messages: [] }), {memoryContents: {[source]: 'Updated memory'}});
  assert.equal(reads, 2);
});

test('fixed authorized menus reach both official SDK payloads without native discovery', async () => {
  const grants = manifest([['select_tools', ['main']], ['read_file', ['main']], ['web_read', ['main']]]);
  const make = name => tool(async () => 'ok', {name, description: name, schema: z.object({path: z.string()})});
  for (const anthropic of [false, true]) {
    const requests = [];
    const fetch = async (url, init) => {
      assert.match(String(url), anthropic ? /\/messages$/u : /\/chat\/completions$/u);
      requests.push(JSON.parse(init.body));
      return Response.json(anthropic
        ? {id:'msg_1',type:'message',role:'assistant',content:[{type:'text',text:'done'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}
        : {id:'chat_1',object:'chat.completion',created:0,model:'gpt-5.4',choices:[{index:0,message:{role:'assistant',content:'done'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});
    };
    const common = {apiKey:'offline',streaming:false,maxRetries:0};
    const model = anthropic
      ? new ChatAnthropic({...common,model:'claude-sonnet-4-6',anthropicApiUrl:'https://api.anthropic.com',clientOptions:{fetch}})
      : new ChatOpenAI({...common,model:'gpt-5.4',configuration:{baseURL:'https://api.openai.com/v1',fetch}});
    const policy = createEffectiveToolPolicy(grants,'main','run',{initialGroup:'web'});
    assert.equal(policy.discovery,'groups');
    assert.equal(policy.authorizedTools.has('tool_search'),false);
    assert.equal(policy.createSearchTool,undefined);
    const agent = createDeepAgent({model,tools:[...['web_read','delete_file'].map(make),policy.createSelectToolsTool()],middleware:[createRocToolExposureMiddleware(policy)]});
    await agent.invoke({messages:[new HumanMessage('Read the public source.')]});
    assert.equal(requests.length,1);
    const names = requests[0].tools.map(item => item.name ?? item.function?.name);
    assert.deepEqual(names.sort(),['read_file','select_tools','web_read']);
    assert.ok(requests[0].tools.every(item => item.type !== 'tool_search' && item.defer_loading === undefined));
    assert.ok(!names.includes('delete_file') && !names.includes('tool_search'));
  }
});

test('group exposure preserves frozen scope, Plan, role and parent restrictions', async () => {
  const cases = [
    {scope:'main',mode:'run'}, {scope:'subagent',mode:'run'},
    {scope:'main',mode:'plan'}, {scope:'subagent',mode:'plan'},
    {scope:'main',mode:'run',allow:['read_file']},
    {scope:'subagent',mode:'run',role:'general-purpose'},
    {scope:'subagent',mode:'run',role:'general-purpose',allow:['read_file']}
  ];
  for (const c of cases) {
    const grants = manifest(['select_tools','read_file','write_file'].map(name => [name,['main','subagent']]));
    grants.tools.find(item => item.modelVisibleName === 'write_file').effectClass = 'workspace_mutation';
    grants.tools.push({...grants.tools[1],canonicalIdentity:'web:read',modelVisibleName:'web_read',executionScopes:['main']});
    const original = JSON.stringify(grants);
    const policy = createEffectiveToolPolicy(grants,c.scope,c.mode,{initialGroup:'workspace',allowedToolNames:c.allow,role:c.role});
    assert.equal(policy.discovery,'groups');
    assert.equal(policy.createSearchTool,undefined);
    const tools = grants.tools.map(item => tool(async () => 'ok',{name:item.modelVisibleName,description:item.modelVisibleName,schema:z.object({})}));
    const exposed = await createRocToolExposureMiddleware(policy).wrapModelCall({
      messages:[new HumanMessage('read_file')],tools:[...tools.filter(item => item.name !== 'select_tools'),...(policy.createSelectToolsTool() ? [policy.createSelectToolsTool()] : []),{name:'unauthorized_tool'}],systemMessage:new SystemMessage('Base.'),
      runtime:{signal:new AbortController().signal}},passthrough);
    const names = exposed.tools.map(item => item.name);
    assert.ok(names.includes('read_file'));
    assert.ok(names.every(name => policy.allowedTools.has(name)));
    assert.ok(!names.includes('unauthorized_tool') && !names.includes('tool_search'));
    if (c.mode === 'plan' || c.role) assert.ok(!policy.allowedTools.has('write_file'));
    if (c.scope === 'subagent' || c.allow) assert.ok(!policy.allowedTools.has('web_read'));
    assert.equal(JSON.stringify(grants),original);
  }
});

test('SDK identity and endpoint cannot enable native search or expand an authorized group', async () => {
  const models = [undefined,{}, {getName:()=> 'ChatAnthropic',model:'claude-sonnet-4-6',apiUrl:'https://api.anthropic.com'},
    {getName:()=> 'ChatOpenAI',model:'gpt-5.4',clientConfig:{baseURL:'https://api.openai.com/v1'}},
    {getName:()=> 'gateway',model:null,clientConfig:{baseURL:'https://gateway.invalid/v1'}}];
  const grants = manifest([['select_tools',['main']],['read_file',['main']]]);
  for (const model of models) {
    const policy = createEffectiveToolPolicy(grants,'main','run',{initialGroup:'known_file'});
    assert.equal(policy.discovery,'groups');
    assert.equal(policy.createSearchTool,undefined);
    const read = tool(async () => 'ok',{name:'read_file',description:'Read',schema:z.object({})});
    const exposed = await createRocToolExposureMiddleware(policy).wrapModelCall({model,tools:[read,policy.createSelectToolsTool(),{name:'tool_search'}],
      messages:[],systemMessage:new SystemMessage('Base.'),runtime:{signal:new AbortController().signal}},passthrough);
    assert.deepEqual(exposed.tools.map(item => item.name).sort(),['read_file','select_tools']);
  }
});

test('native delete preserves recovery receipts, validates routes and propagates file service rejection', async () => {
  const calls = [];
  const deletion = createWorkspaceDeleteTool(async path => {
    calls.push(path);
    if (path === 'not-empty') throw new Error('delete_file_target_not_empty');
    return {path, recoveryPoint: {id: path}};
  });
  assert.equal(deletion.name, 'delete');
  const remove = async file_path => {
    const result = await deletion.invoke({file_path});
    assert.ok(ToolMessage.isInstance(result));
    if (result.status === 'error') throw new Error(String(result.content));
    return result.metadata.receipt;
  };
  for (const path of ['/memory/private', '/skills/abc', '/workspace/', '/workspace/../outside', 'relative']) {
    await assert.rejects(remove(path));
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await Promise.all(['a', 'b'].map(path => remove(`/workspace/${path}`))),
    ['a', 'b'].map(path => ({path, recoveryPoint: {id: path}})));
  await assert.rejects(remove('/workspace/not-empty'), /delete_file_target_not_empty/);
  assert.deepEqual(calls, ['a', 'b', 'not-empty']);
});

test('filesystem registration follows execution scope and exact-file guidance preserves tool schemas', () => {
  const scoped = manifest([['ls', ['main']], ['read_file', ['main', 'subagent']],
    ['write_file', ['main']], ['edit_file', ['main']]]);
  const main = createCapabilityFilesystemMiddleware(backend, [], scoped, 'main');
  const child = createCapabilityFilesystemMiddleware(backend, [], scoped, 'subagent');
  assert.deepEqual(main.tools.map(tool => tool.name).sort(), ['edit_file', 'ls', 'read_file', 'write_file']);
  assert.deepEqual(child.tools.map(tool => tool.name), ['read_file']);
  assert.match(main.tools.find(tool => tool.name === 'ls').description, /read that file directly/);
  assert.deepEqual(createCapabilityFilesystemMiddleware(backend, [], readonly, 'main').tools.map(tool => tool.name).sort(),
    ['ls', 'read_file']);
});

test('filesystem guidance matches literal search, explicit paths and zero-based file pagination', async () => {
  const calls = [];
  const scoped = manifest(['read_file', 'grep', 'glob'].map(name => [name, ['main']]));
  const middleware = createCapabilityFilesystemMiddleware({
    read: async (path, offset, limit) => {
      calls.push({path, offset, limit});
      return {content: 'line 101\nline 102', startLine: 101, endLine: 102, totalLines: 300, nextOffset: 102};
    },
    grep: async (pattern, path, glob, maxCount) => {
      calls.push({pattern, path, glob, maxCount});
      return {matches: [{path: '/workspace/a.tex', line: 101, text: pattern}], truncated: false};
    }
  }, [], scoped, 'main');
  for (const tool of middleware.tools) assert.doesNotMatch(tool.description, /\/large_tool_results\/|\/conversation_history\//);
  const reader = middleware.tools.find(tool => tool.name === 'read_file');
  const search = middleware.tools.find(tool => tool.name === 'grep');
  assert.match(z.toJSONSchema(reader.schema).properties.offset.description, /Zero-based text line offset \(default 0\)/);
  assert.match(search.description, /literal substring, not a regular expression/);
  assert.match(z.toJSONSchema(middleware.tools.find(tool => tool.name === 'glob').schema).properties.path.description, /Required; set it explicitly/);
  const page = await reader.invoke({file_path: '/workspace/a.tex', offset: 100, limit: 2});
  assert.deepEqual(calls[0], {path: '/workspace/a.tex', offset: 100, limit: 2});
  assert.match(page[0].text, /^@@.*102.*@@\nline 101\nline 102$/);
  await search.invoke({path: '/workspace/', pattern: 'foo|bar', max_count: 10});
  assert.deepEqual(calls[1], {pattern: 'foo|bar', path: '/workspace/', glob: null, maxCount: 10});
});

test('filesystem parameters match the actual OpenAI and Anthropic tool definitions', async () => {
  const grants = manifest(['ls', 'glob', 'grep', 'read_file'].map(name => [name, ['main']]));
  for (const mode of ['run', 'plan']) for (const anthropic of [false, true]) {
    const requests = [];
    const fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return Response.json(anthropic
        ? {id:'msg_1',type:'message',role:'assistant',content:[{type:'text',text:'done'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}
        : {id:'chat_1',object:'chat.completion',created:0,model:'gpt-5.4',choices:[{index:0,message:{role:'assistant',content:'done'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});
    };
    const common = {apiKey:'offline',streaming:false,maxRetries:0};
    const model = anthropic
      ? new ChatAnthropic({...common,model:'claude-sonnet-4-6',anthropicApiUrl:'https://api.anthropic.com',clientOptions:{fetch}})
      : new ChatOpenAI({...common,model:'gpt-5.4',configuration:{baseURL:'https://api.openai.com/v1',fetch}});
    const agent = createDeepAgent({model, backend, middleware: [
      createCapabilityFilesystemMiddleware(backend, [], grants, 'main', {mode}),
      createRocToolExposureMiddleware(createEffectiveToolPolicy(grants, 'main', mode))
    ]});
    await agent.invoke({messages: [new HumanMessage('Inspect the workspace.')]});
    assert.equal(requests.length, 1);
    const schemas = new Map(requests[0].tools.map(definition => [
      definition.name ?? definition.function.name,
      definition.input_schema ?? definition.function.parameters
    ]));
    for (const name of ['ls', 'glob', 'grep']) {
      const schema = schemas.get(name);
      assert.equal((schema.required ?? []).includes('path'), mode !== 'plan', name);
      assert.equal(schema.properties.path.default, mode === 'plan' ? '/workspace/' : undefined, name);
      assert.doesNotMatch(schema.properties.path.description, /default: \/\)/u);
      assert.match(schema.properties.path.description, /Virtual directory/u, name);
    }
    const grep = schemas.get('grep');
    assert.deepEqual(grep.required, mode === 'plan' ? ['pattern'] : ['pattern', 'path']);
    assert.deepEqual(grep.properties.output_mode.enum, ['files_with_matches', 'content', 'count']);
    assert.match(grep.properties.max_count.description, /across all files/u);
    const read = schemas.get('read_file');
    assert.deepEqual(read.required, ['file_path']);
    assert.equal(read.properties.offset.default, 0);
    assert.equal(read.properties.limit.default, 1000);
    assert.match(read.properties.offset.description, /next offset/u);
    assert.match(read.properties.file_path.description, /not a host path/u);
  }
});

test('run and child require explicit paths; Plan omission and legacy root keep the workspace default', async () => {
  const grants = manifest(['ls', 'glob', 'grep', 'read_file'].map(name => [name, ['main', 'subagent']]));
  for (const [mode, scope] of [['run', 'main'], ['task', 'subagent'], ['plan', 'main'], ['plan', 'subagent']]) {
    const calls = [];
    const fixtureBackend = {
      ...backend,
      ls: async path => {calls.push(['ls', path]); return {files: []};},
      glob: async (pattern, path) => {calls.push(['glob', path, pattern]); return {files: []};},
      grep: async (pattern, path) => {calls.push(['grep', path, pattern]); return {matches: []};},
      read: async () => assert.fail('path alias should not dispatch a read')
    };
    const fs = createCapabilityFilesystemMiddleware(fixtureBackend, [], grants, scope, {mode});
    const schema = fs.tools.find(tool => tool.name === 'glob').schema;
    assert.equal(schema.safeParse({pattern: '*.md'}).success, mode === 'plan');
    assert.equal(schema.safeParse({pattern: '*.md', path: '/workspace/'}).success, true);
    const toolCalls = [[
      {id:'missing-path',name:'glob',args:{pattern:'*.md'}},
      {id:'legacy-root',name:'ls',args:{path:'/'}},
      {id:'explicit-path',name:'grep',args:{pattern:'needle',path:'/workspace/subdir/'}},
      {id:'wrong-field',name:'read_file',args:{path:'/workspace/notes.txt'}}
    ], []];
    const agent = createDeepAgent({model: new FakeToolCallingModel({toolCalls}), backend: fixtureBackend, middleware: [
      fs,
      ...(mode === 'plan' ? [createRocPlanFilesystemDefaultPathMiddleware()] : []),
      createRocFilesystemPathPolicyMiddleware(),
      createRocToolExposureMiddleware(createEffectiveToolPolicy(grants, scope, mode))
    ]});
    const state = await agent.invoke({messages: [new HumanMessage('Inspect the available directory.')]});
    const results = new Map(state.messages.filter(ToolMessage.isInstance).map(message => [message.tool_call_id, message]));
    assert.equal(results.get('wrong-field').status, 'error');
    assert.match(results.get('wrong-field').content, /file_path="\/workspace\/notes\.txt"/u);
    assert.notEqual(results.get('explicit-path').status, 'error');
    assert.ok(calls.some(row => row[0] === 'grep' && row[1] === '/workspace/subdir/' && row[2] === 'needle'));
    if (mode === 'plan') {
      assert.notEqual(results.get('missing-path').status, 'error');
      assert.notEqual(results.get('legacy-root').status, 'error');
      assert.ok(calls.some(row => row[0] === 'glob' && row[1] === '/workspace/' && row[2] === '*.md'));
      assert.ok(calls.some(row => row[0] === 'ls' && row[1] === '/workspace/'));
    } else {
      for (const id of ['missing-path', 'legacy-root']) {
        assert.equal(results.get(id).status, 'error');
        assert.match(results.get(id).content, /path="\/workspace\/"/u);
      }
      assert.equal(calls.length, 1, 'invalid paths cannot touch the backend');
    }
  }
});

test('filesystem rejects same-round mutations before dispatch and accepts separate paths or later rounds', async () => {
  const scoped = manifest(['read_file', 'write_file', 'edit_file', 'delete'].map(name => [name, ['main']]));
  const middleware = createCapabilityFilesystemMiddleware(backend, [], scoped, 'main');
  for (const file_path of ['/workspace/shared.txt', '/memory/global/MEMORY.md']) {
    for (const name of ['write_file', 'edit_file', 'delete']) {
      const first = { id: 'first', name: 'edit_file', args: { file_path, old_string: 'before', new_string: 'after' } };
      const second = { id: 'second', name, args: { file_path, content: 'later', old_string: 'after', new_string: 'later' } };
      const turn = new AIMessage({ content: '', tool_calls: [first, second] });
      const dispatched = [];
      const handler = async request => {
        dispatched.push(request.toolCall.id);
        return new ToolMessage({ content: 'saved', tool_call_id: request.toolCall.id });
      };
      const invoke = (toolCall, messages) => middleware.wrapToolCall({ toolCall, state: { messages }, runtime: {} }, handler);
      await invoke(first, [turn]);
      const rejection = await invoke(second, [turn]);
      assert.equal(rejection.status, 'error');
      assert.equal(rejection.tool_call_id, 'second');
      assert.match(rejection.content, /parallel file mutations to the same path are not allowed/);
      assert.deepEqual(dispatched, ['first']);
      const retry = { ...second, id: 'retry' };
      await invoke(retry, [turn, rejection, new AIMessage({ content: '', tool_calls: [retry] })]);
      assert.deepEqual(dispatched, ['first', 'retry']);
      const separate = { ...second, id: 'separate', args: { ...second.args, file_path: `${file_path}.other` } };
      await invoke(separate, [new AIMessage({ content: '', tool_calls: [first, separate] })]);
      assert.deepEqual(dispatched, ['first', 'retry', 'separate']);
    }
  }
});

test('Roc retains long human input and single-line reads for its own context compactor', async () => {
  const content = 'source evidence '.repeat(15000);
  const middleware = createCapabilityFilesystemMiddleware({
    write: async () => assert.fail('framework must not attempt an unscoped offload'),
    read: async () => ({content, startLine: 1, endLine: 1, totalLines: 1})
  }, [], readonly, 'main');
  const human = new HumanMessage(content);
  assert.equal(await middleware.beforeAgent({messages: [human]}), undefined);
  const result = await middleware.wrapModelCall({...request('Base'), messages: [human]}, passthrough);
  assert.equal(result.messages[0], human);
  const page = await middleware.tools.find(tool => tool.name === 'read_file').invoke({file_path: '/workspace/large.jsonl'});
  assert.ok(page[0].text.endsWith(content), 'line pagination must not silently clip source evidence');
});

test('both provider profiles disable the built-in summarizer', async () => {
  const {ensureRocHarnessProfilesRegistered} = await importTypeScriptModule(
    'src/main/services/deep-agent/harness-profiles.ts', options);
  ensureRocHarnessProfilesRegistered();
  for (const provider of ['anthropic', 'openai']) {
    assert.ok(getHarnessProfile(provider)?.excludedMiddleware.has('SummarizationMiddleware'), provider);
  }
});

test('production stacks use one compactor and scope todo guidance to authorized roles', () => {
  const base = {
    backend, usageLedger: {}, usageObserver: {}, modelConfig: {}, model: {},
    contextCompaction: { tokenCounter: {}, capacityProfile: {}, artifactStore: {}, sessionHistory: {}, emitEvent: () => {} },
    memorySources: [], knownToolCandidates: () => [],
    taskContract: { contractVersion: 1, objective: 'Return JSON.', constraints: [], kind: 'reply',
      criteria: [{ id: 'response', description: 'Visible response.', check: { kind: 'response' } }],
      responseContract: { format: 'json', schema: { type: 'string' } } },
    policy: { boundToolNames: [], runId: 'stack-run', threadId: 'stack-thread', filesystemPermissions: [],
      workspacePath: null, workspaceHash: null, workspaceIdentity: null, researchProjectId: null }
  };
  for (const mode of ['run', 'task', 'plan']) {
    for (const scopes of [[], ['main'], ['subagent'], ['main', 'subagent']]) {
      for (const executionScope of ['main', 'subagent']) {
        const capabilityManifest = manifest([['read_file', ['main', 'subagent']], ['write_todos', scopes], ['tool_search', scopes]]);
        const model = {getName: () => 'ChatOpenAI', model: 'gpt-5.4', clientConfig: {baseURL: 'https://api.openai.com/v1'}};
        const toolPolicy = createEffectiveToolPolicy(capabilityManifest, executionScope, mode, {model});
        const stack = resolveMiddlewareStack({ ...base, executionScope, model,
          toolPolicy, policy: { ...base.policy, mode, capabilityManifest } });
        const names = stack.map(readMiddlewareName);
        assert.deepEqual(names.filter(name => /compaction|summarization/iu.test(name)), ['RocContextCompactionPipeline']);
        const todo = stack.find(middleware => readMiddlewareName(middleware) === 'todoListMiddleware');
        assert.ok(todo, 'same-name entry must suppress framework profile additions even when disabled');
        assert.equal(typeof todo.wrapModelCall, 'undefined', `${mode}/${executionScope}/${scopes}`);
        assert.equal(stack.flatMap(middleware => middleware.tools ?? []).some(tool => tool.name === 'write_todos'), false);
        assert.equal(names.includes('ProviderToolSearch'), toolPolicy.discovery === 'provider');
        assert.equal(names.includes('RocResponseContractMiddleware'), executionScope === 'main');
        assert.ok(names.includes('RocModelOutputIntegrityMiddleware'), `${mode}/${executionScope} must reject truncated proposals`);
        if (executionScope === 'main') assert.ok(names.indexOf('RocModelOutputIntegrityMiddleware') < names.indexOf('ForgeRescueParsingMiddleware'));
      }
    }
  }
});

test('disabled todo overrides model-profile additions in the real graph with a fixed test transport', async () => {
  for (const override of [false, true]) {
    const requests = [];
    const model = new ChatOpenAI({
      model: 'fixture-chat-model', apiKey: 'fixture-only', streaming: false, maxRetries: 0, maxTokens: 32,
      configuration: { baseURL: 'http://profile-fixture.invalid/v1', fetch: async (_url, init) => {
        const body = JSON.parse(String(init.body));
        requests.push(body);
        return new Response(JSON.stringify({
          id: `profile-fixture-${requests.length}`, object: 'chat.completion', created: 0, model: body.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }],
          usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 }
        }), { headers: { 'content-type': 'application/json' } });
      } }
    });
    // Select the real built-in profile while the fixture keeps Chat Completions transport.
    Object.defineProperty(model, 'modelName', { value: 'gpt-5.3-codex' });
    const agent = createDeepAgent({
      model, backend, systemPrompt: 'Retain this user-provided system text.',
      middleware: [
        createCapabilityFilesystemMiddleware(backend, [], readonly, 'main'),
        ...(override ? [createCapabilityTodoMiddleware(new Set(readonly.tools.map(tool => tool.modelVisibleName)))] : []),
        createRocToolExposureMiddleware(createEffectiveToolPolicy(readonly, 'main', 'run'))
      ]
    });
    await agent.invoke({ messages: [new HumanMessage('Return done.')] });
    assert.equal(requests.length, 1);
    const system = requests[0].messages.filter(message => message.role === 'system').map(message =>
      typeof message.content === 'string' ? message.content : message.content.map(block => block.text).join('\n')).join('\n');
    assert.ok(system.includes('Retain this user-provided system text.'));
    assert.equal(system.includes('## `write_todos`'), !override);
    if (override) assert.deepEqual(requests[0].tools.map(tool => tool.function.name).sort(), ['ls', 'read_file']);
  }
});


test('framework read_file bootstrap never leaks into an unauthorized ToolNode registry', () => {
  const grants = manifest([['ls', ['main']]]);
  const middleware = createCapabilityFilesystemMiddleware(backend, [], grants, 'main');
  assert.deepEqual(middleware.tools.map(t => t.name), ['ls']);
  assert.deepEqual(createCapabilityFilesystemMiddleware(backend, [], grants, 'subagent').tools, []);
});
