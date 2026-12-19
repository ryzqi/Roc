import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {loadInventoryRuntime} from '../lib/tool-exposure/runtime.mjs';
import {generateStageToolInventory} from '../lib/tool-exposure/stage-inventory.mjs';

let runtime;
before(async () => { runtime = await loadInventoryRuntime(); });
after(async () => { await runtime?.dispose(); });

test('stage inventory binds every production role and capability to actual ToolNode schemas', () => {
  const {api} = runtime;
  const report = generateStageToolInventory(api);
  assert.deepEqual(report.roles.map(role => role.stage), api.researchStageSchema.options);
  assert.deepEqual(new Set(report.catalog.map(tool => tool.name)), new Set(Object.values(api.researchCapabilityToolNames)));
  for (const role of report.roles) {
    assert.deepEqual(role.allowedCapabilities, api.getResearchStageRoleProfile(role.stage).allowedCapabilities);
    for (const tool of role.tools) {
      assert.ok(tool.capabilities.length);
      assert.ok(tool.capabilities.every(id => api.researchCapabilityToolNames[id] === tool.name));
      const entry = report.catalog.find(entry => entry.name === tool.name && entry.schemaHash === tool.schemaHash);
      assert.ok(entry.registeredIn.includes(role.stage));
      assert.equal(entry.schemaHash, api.hashToolInput(entry.inputSchema));
      assert.equal(entry.scope, 'research-stage');
    }
  }
  // Count distinct registered implementations, not retired aliases from a
  // previous inventory. Exact role/schema parity is checked above.
  assert.equal(report.counts.implementations, new Set(report.catalog.map(tool => tool.name)).size);
  assert.equal(report.counts.schemaVariants, report.catalog.length);
  const writing = report.roles.find(role => role.stage === 'writing');
  assert.deepEqual(writing.tools.find(tool => tool.name === 'inspect_writing').capabilities,
    ['research.writing.checkGrounding', 'research.writing.reviewImpact']);
  assert.ok(report.roles.every(role => role.tools.some(tool => tool.name === 'read_source_lineage' && tool.capabilities.length === 2)));
  assert.equal(report.provenance.modelInvoked, false);
  assert.equal(report.provenance.toolsExecuted, false);
  assert.equal(report.provenance.databaseOpened, false);
});

test('stage inventory preserves frozen retrieval inputs and worker effect identity', () => {
  const report = generateStageToolInventory(runtime.api);
  const search = report.catalog.find(tool => tool.name === 'search_literature');
  assert.deepEqual(search.inputSchema.required, ['queryId']);
  assert.equal(search.effect.workerEffectClass, 'network_read');
  const read = report.catalog.find(tool => tool.name === 'read_artifact');
  assert.ok(read.inputSchema.properties.artifactId);
  assert.ok(read.inputSchema.properties.offset);
  assert.equal(report.contract.chatAliasesGrantAuthority, false);
  assert.ok(report.contract.effectIdentity.includes('node.id'));
  assert.ok(!report.contract.effectIdentity.includes('toolCallId'));
  assert.equal(report.catalog.find(tool => tool.name === 'start_experiment').effect.workerEffectClass, 'host_execution');
});

test('all stage tools retain factory output contracts through worker effect wrappers', () => {
  const api = runtime.api, observed = [];
  const report = generateStageToolInventory({...api, createResearchRoleTools: input => {
    const tools = api.createResearchRoleTools(input);
    for (const tool of tools) {
      const contract = api.readToolResultContract(tool);
      assert.ok(contract, `${input.run.stage}:${tool.name} must retain its trusted local result contract`);
      assert.deepEqual(contract.outputSchema, tool.metadata.outputSchema);
      assert.deepEqual(contract.decodeHandles('{"untrustedHandle":"foreign"}'), []);
      observed.push(tool.name);
    }
    return tools;
  }});
  assert.equal(new Set(observed).size, report.catalog.length);
  assert.ok(report.catalog.every(tool => tool.outputContract.status === 'declared'));
});

test('stage inventory rejects missing mappings and drifted registered names', () => {
  const api = runtime.api;
  assert.throws(() => generateStageToolInventory({...api,
    researchCapabilityToolNames: {...api.researchCapabilityToolNames, 'research.artifacts.get': undefined}}), /capability_unmapped/);
  assert.throws(() => generateStageToolInventory({...api,
    createResearchRoleTools: input => api.createResearchRoleTools(input).slice(1)}), /registration_mismatch/);
});
