import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

let directory;
let api;
before(async () => {
  directory = mkdtempSync(join(process.cwd(), '.runtime/base-tool-declarations-'));
  const outfile = join(directory, 'api.mjs');
  await build({
    stdin: { contents: `
      export * from './src/main/services/deep-agent/base-tool-declarations';
      export { DEEP_AGENT_BUILT_IN_TOOLS as legacyBuiltins } from './src/main/services/deep-agent/types';
      export { PLAN_MODE_BLOCKED_TOOL_NAMES, filterPlanModeModelTools,
        createRocPlanRuntimeToolGuardMiddleware, createEffectiveToolPolicy }
        from './src/main/services/deep-agent/model-tool-exposure';
      export { selectToolCards } from './src/main/plugins/agent/tool-selection-policy';
      export { compileRunCapabilityManifest } from './src/main/plugins/agent/run-capability-manifest';
      export { RESEARCH_TOOL_DESCRIPTORS } from './src/main/plugins/agent/research-tools';
    `, resolveDir: process.cwd() },
    outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'
  });
  api = await import(pathToFileURL(outfile).href);
});
after(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

const builtins = ['write_todos', 'task', 'ls', 'read_file', 'write_file', 'edit_file', 'glob', 'grep'];
const reserved = [
  ...builtins, 'ask_user', 'session_search', 'memory_search', 'remember', 'read_context_artifact', 'read_command', 'cancel_command',
  'resolve_background_task_time', 'propose_background_task', 'schedule_background_task',
  'read_background_task', 'update_background_task', 'cancel_background_task',
  'run_shell_command', 'run_isolated_read_command', 'run_trusted_host_command',
  'web_search', 'web_read', 'delete_file', 'roc_self_config', 'execute'
];
const input = (overrides = {}) => ({
  mode: 'chat', workflowHint: null, mcpServers: [], skills: [],
  deleteFileApprovalMode: 'default', mcpApprovalMode: 'default',
  requestedCapabilities: { mcpServers: [], skills: [] }, ...overrides
});
const runtimeTools = manifest => manifest.tools.filter(tool => api.BASE_TOOL_DECLARATIONS.some(declaration =>
  ['runtime', 'framework'].includes(declaration.registration) && declaration.name === tool.modelVisibleName));

test('base declarations preserve framework identity, legacy imports and forbidden execute registration', () => {
  const names = api.BASE_TOOL_DECLARATIONS.map(tool => tool.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(new Set(names), new Set([...reserved, 'tool_search']));
  assert.deepEqual(api.DEEP_AGENT_BUILT_IN_TOOLS, builtins);
  assert.equal(api.legacyBuiltins, api.DEEP_AGENT_BUILT_IN_TOOLS);
  assert.deepEqual(api.DEEP_AGENT_RESERVED_TOOL_NAMES, new Set([...builtins, 'execute']));
  assert.deepEqual(api.RESERVED_MCP_TOOL_NAMES, new Set([...reserved, 'tool_search']));
  assert.equal(names.some(name => name.startsWith('research_')), false);
});

test('every base name rejects MCP shadowing even when its local tool is unavailable', () => {
  const server = { id: 'fixture', name: 'Fixture', enabled: true, transport: 'http', status: 'ready' };
  for (const mode of ['chat', 'plan']) for (const approval of ['default', 'fully_automatic']) {
    const context = { mode, deleteFileApprovalMode: approval, mcpApprovalMode: approval,
      selfConfigAvailable: false, shellAllowedCommands: [], trustedHostAvailable: false };
    for (const name of reserved) {
      assert.throws(() => api.selectToolCards({ ...context, mcpServers: [{ ...server, allowedTools: [name] }] }),
        { message: `run_capability_model_visible_name_reserved:${name}` });
    }
    const cards = api.selectToolCards({ ...context,
      mcpServers: [{ ...server, allowedTools: ['fixture_lookup'] }] });
    assert.equal(cards.find(card => card.name === 'fixture_lookup').requiresApproval, approval === 'default');
    assert.throws(() => api.selectToolCards({ ...context,
      reservedToolNames: api.RESEARCH_TOOL_DESCRIPTORS.map(tool => tool.name),
      mcpServers: [{ ...server, allowedTools: ['research_review_read'] }] }),
    { message: 'run_capability_model_visible_name_reserved:research_review_read' });
  }
});

test('Plan Mode preserves blocked names and rejects execution before dispatch while retaining reads', async () => {
  const blocked = [
    'write_file', 'edit_file', 'delete_file', 'remember',
    'research_wiki_create', 'research_wiki_draft', 'research_wiki_resynthesize', 'research_wiki_update_sources',
    'research_wiki_retry_paper', 'research_request_paper_deep_knowledge', 'research_prepare_writing_context',
    'run_shell_command', 'run_isolated_read_command', 'run_trusted_host_command', 'read_command', 'cancel_command', 'execute',
    'propose_background_task', 'schedule_background_task', 'update_background_task', 'cancel_background_task'
  ];
  assert.deepEqual(new Set(api.PLAN_MODE_BLOCKED_TOOL_NAMES), new Set(blocked));
  const reads = ['read_file', 'ls', 'glob', 'grep', 'write_todos', 'task', 'ask_user', 'memory_search',
    'session_search', 'read_context_artifact', 'read_background_task', 'resolve_background_task_time',
    'web_search', 'web_read', 'research_wiki_read', 'research_read_paper_deep_knowledge',
    'research_check_draft_grounding', 'research_review_writing_impact', 'fixture_lookup'];
  const tools = [...blocked, ...reads].map(name => ({ name }));
  assert.deepEqual(api.filterPlanModeModelTools(tools).map(tool => tool.name), reads);
  const guard = api.createRocPlanRuntimeToolGuardMiddleware();
  for (const name of blocked) {
    const result = await guard.wrapToolCall({ toolCall: { id: name, name, args: {} } },
      async () => assert.fail(`${name} must not dispatch`));
    assert.equal(result.status, 'error');
    assert.equal(result.tool_call_id, name);
  }
  for (const name of reads) {
    assert.equal(await guard.wrapToolCall({ toolCall: { id: name, name, args: {} } }, async () => 'dispatched'),
      'dispatched');
  }
});

test('runtime manifests preserve base order, scopes and effects across modes and conditional workflows', () => {
  const facts = [
    ['tool_search', ['main', 'subagent'], 'app', 'none'],
    ['write_todos', ['main', 'subagent'], 'app', 'none'],
    ['task', ['main'], 'app', 'none'],
    ['ls', ['main', 'subagent'], 'workspace', 'none'],
    ['read_file', ['main', 'subagent'], 'workspace', 'none'],
    ['write_file', ['main', 'subagent'], 'workspace', 'workspace_mutation'],
    ['edit_file', ['main', 'subagent'], 'workspace', 'workspace_mutation'],
    ['glob', ['main', 'subagent'], 'workspace', 'none'],
    ['grep', ['main', 'subagent'], 'workspace', 'none'],
    ['ask_user', ['main'], 'app', 'none'],
    ['session_search', ['main'], 'memory', 'none'],
    ['memory_search', ['main'], 'memory', 'none'],
    ['remember', ['main'], 'memory', 'external_call'],
    ['read_context_artifact', ['main', 'subagent'], 'memory', 'none'],
    ['read_command', ['main', 'subagent'], 'app', 'none'],
    ['cancel_command', ['main', 'subagent'], 'app', 'external_call']
  ];
  for (const mode of ['chat', 'plan']) for (const workflowHint of [null, 'propose_background_task', 'background_task_change']) {
    const { manifest } = api.compileRunCapabilityManifest(input({ mode, workflowHint }));
    const tools = runtimeTools(manifest);
    assert.deepEqual(tools.slice(0, facts.length).map(tool =>
      [tool.modelVisibleName, tool.executionScopes, tool.resourceScope, tool.effectClass]), facts);
    const extra = mode === 'plan' || workflowHint === null ? [] : workflowHint === 'propose_background_task'
      ? ['resolve_background_task_time', 'propose_background_task', 'schedule_background_task', 'read_background_task']
      : ['read_background_task', 'update_background_task', 'cancel_background_task'];
    assert.deepEqual(tools.slice(facts.length).map(tool => tool.modelVisibleName), extra);
    for (const tool of tools) {
      assert.equal(tool.canonicalIdentity, `builtin:${tool.modelVisibleName}`);
      assert.deepEqual(tool.approvalPolicy, { kind: 'none' });
      assert.equal(tool.riskLevel, tool.effectClass === 'none' ? 'low' : 'medium');
      assert.equal(tool.idempotencyStrategy, tool.effectClass === 'none' || tool.modelVisibleName === 'cancel_command' ? 'none' : 'tool_call');
      assert.equal(tool.reconcileStrategy, tool.effectClass === 'none' ? 'none'
        : tool.modelVisibleName === 'cancel_command' ? 'retry_safe' : 'manual_confirmation');
      assert.equal(tool.toolVersion, tool.modelVisibleName === 'edit_file' ? 'roc-file-edit-v2'
        : ['read_command', 'cancel_command'].includes(tool.modelVisibleName) ? 'roc-command-session-v2' : 'roc-runtime-tool-v1');
    }
    assert.equal(manifest.tools.some(tool => tool.modelVisibleName === 'execute'), false);
    const child = api.createEffectiveToolPolicy(manifest, 'subagent', mode === 'plan' ? 'plan' : 'run');
    assert.deepEqual([...child.allowedTools].filter(name => tools.some(tool => tool.modelVisibleName === name)),
      mode === 'plan'
        ? ['tool_search', 'write_todos', 'ls', 'read_file', 'glob', 'grep', 'read_context_artifact']
        : ['tool_search', 'write_todos', 'ls', 'read_file', 'write_file', 'edit_file', 'glob', 'grep', 'read_context_artifact', 'read_command', 'cancel_command']);
  }
});

test('compiled execution scopes cannot mutate shared declarations or later manifests', () => {
  const first = api.compileRunCapabilityManifest(input()).manifest;
  first.tools.find(tool => tool.modelVisibleName === 'ask_user').executionScopes.push('subagent');
  first.tools.find(tool => tool.modelVisibleName === 'read_file').executionScopes.length = 0;
  const second = api.compileRunCapabilityManifest(input()).manifest;
  assert.deepEqual(second.tools.find(tool => tool.modelVisibleName === 'ask_user').executionScopes, ['main']);
  assert.deepEqual(second.tools.find(tool => tool.modelVisibleName === 'read_file').executionScopes, ['main', 'subagent']);
  assert.deepEqual(api.BASE_TOOL_DECLARATIONS.find(tool => tool.name === 'ask_user').executionScopes, ['main']);
});
