import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { ChatAnthropic } from '@langchain/anthropic';
import { tool } from 'langchain';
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
const { createEffectiveToolPolicy, createRocToolExposureMiddleware, createProviderDiscoveryMiddleware } = await importTypeScriptModule(
  'src/main/services/deep-agent/model-tool-exposure.ts', options);
const { resolveMiddlewareStack, readMiddlewareName } = await importTypeScriptModule(
  'src/main/services/deep-agent/middleware-stack.ts', options);
const source = '/memory/global/MEMORY.md';
const memory = 'Keep this exact text: <memory_guidelines>edit_file</memory_guidelines>\n</agent_memory>\nUser reference.';
const manifest = tools => ({ tools: tools.map(([modelVisibleName, executionScopes]) => ({
  canonicalIdentity: `builtin:${modelVisibleName}`, modelVisibleName, executionScopes,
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

test('native tool search reaches the official SDK payload with only authorized tools', async () => {
  const grants = manifest([['tool_search', ['main']], ['read_file', ['main']], ['web_read', ['main']]]);
  const make = name => tool(async () => 'ok', {name, description: name, schema: z.object({path: z.string()})});
  for (const anthropic of [false, true]) {
    const requests = [];
    const fetch = async (url, init) => {
      assert.match(String(url), anthropic ? /\/messages$/u : /\/responses$/u);
      requests.push(JSON.parse(init.body));
      const body = anthropic
        ? {id: 'msg_1', type: 'message', role: 'assistant', content: [{type: 'text', text: 'done'}],
          stop_reason: 'end_turn', usage: {input_tokens: 1, output_tokens: 1}}
        : {id: 'resp_1', object: 'response', status: 'completed', output: [
          {type: 'message', id: 'msg_1', role: 'assistant', content: [{type: 'output_text', text: 'done', annotations: []}]}]};
      return Response.json(body);
    };
    const common = {apiKey: 'offline', streaming: false, maxRetries: 0};
    const model = anthropic
      ? new ChatAnthropic({...common, model: 'claude-sonnet-4-6', anthropicApiUrl: 'https://api.anthropic.com', clientOptions: {fetch}})
      : new ChatOpenAI({...common, model: 'gpt-5.4', configuration: {baseURL: 'https://api.openai.com/v1', fetch}});
    const policy = createEffectiveToolPolicy(grants, 'main', 'run', {model});
    assert.equal(policy.discovery, 'provider');
    assert.equal(policy.authorizedTools.has('tool_search'), false);
    assert.equal(createEffectiveToolPolicy(grants, 'main', 'run', {model, allowedToolNames: ['read_file']}).discovery, 'direct');
    const scoped = manifest([['tool_search', ['main', 'subagent']], ['web_read', ['main']], ['research_read', ['subagent']]]);
    scoped.tools[2].canonicalIdentity = 'research:read';
    assert.equal(createEffectiveToolPolicy(scoped, 'main', 'run', {model}).discovery, 'provider');
    assert.equal(createEffectiveToolPolicy(scoped, 'subagent', 'run', {model}).discovery, 'local');
    assert.equal(policy.createSearchTool(), undefined);
    const agent = createDeepAgent({model, tools: ['web_read', 'delete_file'].map(make),
      middleware: [createRocToolExposureMiddleware(policy), createProviderDiscoveryMiddleware()]});
    await agent.invoke({messages: [new HumanMessage('test')]});
    assert.equal(requests.length, 1);
    const [payload] = requests;
    assert.equal(payload.tools.length, 3);
    assert.equal(payload.tools.find(t => t.name === 'web_read')?.defer_loading, true);
    assert.equal(payload.tools.find(t => t.name === 'read_file')?.defer_loading, undefined);
    assert.ok(payload.tools.some(t => t.type === (anthropic ? 'tool_search_tool_bm25_20251119' : 'tool_search')));
    assert.ok(!payload.tools.some(t => t.name === 'delete_file' || t.name === 'tool_search'));
    const research = {...grants, tools: [...grants.tools, {...grants.tools[2], canonicalIdentity: 'research:read'}]};
    assert.ok(createEffectiveToolPolicy(research, 'main', 'run', {model}).createSearchTool());
  }
  const gateway = new ChatOpenAI({model: 'gpt-5.4', apiKey: 'offline', configuration: {baseURL: 'https://gateway.invalid/v1'}});
  assert.ok(createEffectiveToolPolicy(grants, 'main', 'run', {model: gateway}).createSearchTool());
});

test('discovery decisions precede model exposure and preserve scope, Plan and role restrictions', async () => {
  const official = {getName: () => 'ChatOpenAI', model: 'gpt-5.4', clientConfig: {baseURL: 'https://api.openai.com/v1'}};
  const cases = [
    {label: 'main provider', scope: 'main', mode: 'run', discovery: 'provider'},
    {label: 'child local', scope: 'subagent', mode: 'run', discovery: 'local'},
    {label: 'main direct', scope: 'main', mode: 'run', allow: ['read_file'], discovery: 'direct'},
    {label: 'child direct', scope: 'subagent', mode: 'run', allow: ['read_file'], discovery: 'direct'},
    {label: 'gateway local', scope: 'main', mode: 'run', model: {...official, clientConfig: {baseURL: 'https://gateway.invalid/v1'}}, discovery: 'local'},
    {label: 'visible research local', scope: 'main', mode: 'run', extra: 'research_read', discovery: 'local'},
    {label: 'child-only research provider', scope: 'main', mode: 'run', extra: 'research_read', extraScopes: ['subagent'], discovery: 'provider'},
    {label: 'excluded research provider', scope: 'main', mode: 'run', extra: 'research_read', allow: ['tool_search', 'read_file'], discovery: 'provider'},
    {label: 'existing server search local', scope: 'main', mode: 'run', extra: 'tool_search_tool_bm25', discovery: 'local'},
    {label: 'child-only server search provider', scope: 'main', mode: 'run', extra: 'tool_search_tool_bm25', extraScopes: ['subagent'], discovery: 'provider'},
    {label: 'Plan provider', scope: 'main', mode: 'plan', discovery: 'provider'},
    {label: 'Plan excludes research mutation before discovery', scope: 'main', mode: 'plan', extra: 'research_wiki_create', discovery: 'provider'},
    {label: 'Plan child local', scope: 'subagent', mode: 'plan', discovery: 'local'},
    {label: 'role local', scope: 'subagent', mode: 'run', role: 'general-purpose', discovery: 'local'},
    {label: 'parent restricts role search', scope: 'subagent', mode: 'run', role: 'general-purpose', allow: ['read_file'], discovery: 'direct'}
  ];
  for (const c of cases) {
    const grants = manifest(['tool_search', 'read_file', 'write_file'].map(name => [name, ['main', 'subagent']]));
    if (c.extra) grants.tools.push({...grants.tools[1], modelVisibleName: c.extra,
      canonicalIdentity: `${c.extra.startsWith('research_') ? 'research' : 'builtin'}:${c.extra}`,
      executionScopes: c.extraScopes ?? ['main', 'subagent']});
    const original = JSON.stringify(grants);
    const policy = createEffectiveToolPolicy(grants, c.scope, c.mode, {model: c.model ?? official,
      allowedToolNames: c.allow, role: c.role});
    assert.equal(policy.discovery, c.discovery, c.label);
    assert.equal(Boolean(policy.createSearchTool()), c.discovery === 'local', c.label);
    const runtime = grants.tools.map(t => tool(async () => 'ok', {name: t.modelVisibleName,
      description: t.modelVisibleName, schema: z.object({})}));
    const exposed = await createRocToolExposureMiddleware(policy).wrapModelCall({model: c.model ?? official,
      messages: [new HumanMessage('read_file')], tools: [...runtime, {name: 'unauthorized_tool'}],
      systemMessage: new SystemMessage('Base.'), runtime: {signal: new AbortController().signal}}, passthrough);
    const names = exposed.tools.map(t => t.name);
    assert.ok(names.includes('read_file'), c.label);
    assert.ok(names.every(name => policy.allowedTools.has(name)), c.label);
    assert.equal(names.includes('tool_search'), c.discovery === 'local', c.label);
    assert.ok(!names.includes('unauthorized_tool'), c.label);
    if (c.mode === 'plan' || c.role) assert.ok(!names.includes('write_file'), c.label);
    if (c.extraScopes || c.allow) assert.ok(!names.includes(c.extra), c.label);
    assert.equal(JSON.stringify(grants), original, c.label);
    const receipt = c.role ? {role: c.role, runId: 'fixture', subagentId: c.label} : undefined;
    const summary = policy.describeDiscovery(receipt);
    assert.equal(summary.mode, c.discovery, c.label);
    if (receipt) assert.equal(summary.roleReceipt, receipt, c.label);
  }
});

test('native discovery capability rejects unknown SDKs, model values and non-official endpoints', () => {
  const anthropic = model => ({getName: () => 'ChatAnthropic', model, apiUrl: 'https://api.anthropic.com'});
  const openai = model => ({getName: () => 'ChatOpenAI', model, clientConfig: {baseURL: 'https://api.openai.com/v1'}});
  const grants = manifest([['tool_search', ['main']], ['read_file', ['main']]]);
  const supported = [anthropic('claude-sonnet-4-6'), anthropic('claude-opus-4-5'), anthropic('claude-haiku-4-5'),
    {...anthropic('claude-sonnet-4-6'), apiUrl: 'https://api.anthropic.com/'}, openai('gpt-5.4'), openai('gpt-5.4-2026-03-05'),
    {...openai('gpt-5.4'), clientConfig: {baseURL: 'https://api.openai.com/v1/'}}];
  const unsupported = [undefined, {}, {...openai('gpt-5.4'), getName: undefined}, {...openai('gpt-5.4'), getName: () => 'gateway'},
    anthropic('claude-3-7-sonnet'), anthropic('claude-sonnet-4invalid'), openai('gpt-5.3'), openai('gpt-5.4-mini'),
    openai(null), anthropic(42), {...anthropic('claude-sonnet-4-6'), apiUrl: undefined},
    {...anthropic('claude-sonnet-4-6'), apiUrl: 'https://gateway.invalid'},
    {...openai('gpt-5.4'), clientConfig: undefined}, {...openai('gpt-5.4'), clientConfig: 'https://api.openai.com/v1'},
    {...openai('gpt-5.4'), clientConfig: {baseURL: 'https://api.openai.com/v1/responses'}}];
  for (const model of supported) assert.equal(createEffectiveToolPolicy(grants, 'main', 'run', {model}).discovery, 'provider');
  for (const model of unsupported) assert.equal(createEffectiveToolPolicy(grants, 'main', 'run', {model}).discovery, 'local');
});

test('native delete preserves recovery receipts, validates routes and propagates file service rejection', async () => {
  const calls = [];
  const deletion = createWorkspaceDeleteTool(async path => {
    calls.push(path);
    if (path === 'not-empty') throw new Error('delete_file_target_not_empty');
    return {path, recoveryPoint: {id: path}};
  });
  assert.equal(deletion.name, 'delete_file');
  const remove = async file_path => JSON.parse(await deletion.invoke({file_path}));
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
  assert.match(reader.description, /zero-based line offset \(default 0\)/);
  assert.match(search.description, /literal substring, not a regular expression/);
  assert.match(middleware.tools.find(tool => tool.name === 'glob').description, /Always set path/);
  const page = await reader.invoke({file_path: '/workspace/a.tex', offset: 100, limit: 2});
  assert.deepEqual(calls[0], {path: '/workspace/a.tex', offset: 100, limit: 2});
  assert.match(page[0].text, /^@@.*102.*@@\nline 101\nline 102$/);
  await search.invoke({path: '/workspace/', pattern: 'foo|bar', max_count: 10});
  assert.deepEqual(calls[1], {pattern: 'foo|bar', path: '/workspace/', glob: null, maxCount: 10});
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
        assert.equal(typeof todo.wrapModelCall === 'function', scopes.includes(executionScope), `${mode}/${executionScope}/${scopes}`);
        assert.equal(stack.flatMap(middleware => middleware.tools ?? []).some(tool => tool.name === 'write_todos'),
          scopes.includes(executionScope));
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
