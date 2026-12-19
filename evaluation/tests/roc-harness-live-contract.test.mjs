import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {ROOT} from '../lib/common.mjs';
import {prepareHarnessWorker} from '../lib/harness.mjs';
import {harnessCases, harnessCompletion, harnessProbeTool} from '../lib/harness-cases.mjs';

test('portable harness preflight binds every approved tool to current production identities and edits', async t => {
  mkdirSync(join(ROOT, ".runtime/tmp"), {recursive: true});
  const root = mkdtempSync(join(ROOT, '.runtime/tmp/harness-contract-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const outfile = join(root, 'contracts.mjs');
  const worker = await prepareHarnessWorker(root);
  assert.ok(worker.inputs.some(path => path.endsWith('/harness-tool-projection.ts')));
  assert.ok(!worker.inputs.some(path => /evaluation\/(lib|tests|graders)\//u.test(path)));
  await build({stdin: {resolveDir: ROOT, sourcefile: 'harness-contract-probe.ts', loader: 'ts', contents: `
    export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
    export {createFileEditTool} from './src/main/services/deep-agent/file-edit-tool';
    export {createWorkspaceDeleteTool} from './src/main/services/deep-agent/framework-capability-middleware';
    export {modelVisibleMcpToolName} from './src/main/plugins/mcp/mcp-tool-contract';
    export {createEffectiveToolPolicy as createHarnessToolPolicy} from './evaluation/runtime/harness-tool-projection';
  `}, absWorkingDir: ROOT, bundle: true, packages: 'external', platform: 'node', format: 'esm', outfile, logLevel: 'silent'});
  const api = await import(pathToFileURL(outfile).href);
  assert.equal(harnessProbeTool, api.modelVisibleMcpToolName('harness', 'probe'));
  const contracts = new Map([
    ['edit_file', api.createFileEditTool({editTransaction: async () => assert.fail('schema-only check must not edit')}, {canWrite: true}).schema],
    ['delete', api.createWorkspaceDeleteTool(async () => assert.fail('schema-only check must not delete')).schema]
  ]);
  for (const scenario of harnessCases) {
    const mcpServers = scenario.mcp ? [{id: 'harness', name: 'Controlled local transport', enabled: true,
      transport: 'stdio', riskLevel: 'medium', allowedTools: ['probe'], status: 'ready', tools: 1, command: 'fixture'}] : [];
    const {manifest} = api.compileRunCapabilityManifest({mode: 'task', deleteFileApprovalMode: 'default',
      mcpApprovalMode: 'fully_automatic', mcpServers, skills: [], workflowHint: null,
      requestedCapabilities: {mcpServers: mcpServers.map(server => server.id), skills: []}});
    const tools = new Map(manifest.tools.map(tool => [tool.modelVisibleName, tool]));
    for (const name of scenario.tools) assert.ok(tools.has(name), `${scenario.id} requires retired or unavailable tool ${name}`);
    if (scenario.decision) {
      assert.deepEqual(tools.get('delete').approvalPolicy, {kind: 'required', allowedDecisions: ['approve', 'edit', 'reject']});
      const narrowed = {...manifest, tools: [tools.get('delete')]};
      const projection = api.createHarnessToolPolicy(narrowed, 'main', 'task');
      const deletion = api.createWorkspaceDeleteTool(async () => assert.fail('schema-only check must not delete'));
      const unrelated = api.createFileEditTool({editTransaction: async () => assert.fail('schema-only check must not edit')}, {canWrite: true});
      assert.deepEqual([...projection.selectModelTools([])], []);
      projection.bindRuntimeTools([deletion, unrelated]);
      assert.deepEqual([...projection.selectModelTools([])], ['delete']);
      assert.equal(projection.isToolInCurrentGroup('edit_file'), false);
      projection.bindRuntimeTools([]);
      assert.equal(projection.isToolInCurrentGroup('delete'), false);
    }
    for (const call of harnessCompletion(scenario, {model: 'schema-preflight', messages: []}, 0).choices[0].message.tool_calls ?? []) {
      const schema = contracts.get(call.function.name);
      if (schema) assert.doesNotThrow(() => schema.parse(JSON.parse(call.function.arguments)), scenario.id);
    }
  }
});
