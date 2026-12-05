import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {createMcpPlugin} = await importTypeScriptModule('src/main/plugins/mcp/index.ts', {
  platform: 'node', external: ['@langchain/*', '@modelcontextprotocol/*', 'zod'], tempDir: '.runtime/tmp'
});

async function initialize(servers) {
  let config = {schemaVersion: 1, approvalMode: 'default', servers};
  const writes = [], handlers = new Map();
  const plugin = createMcpPlugin({configService: {
    getMcpConfig: () => structuredClone(config),
    saveMcpConfig: next => {writes.push(structuredClone(next)); config = structuredClone(next);}
  }, clientAdapter: {loadTools: async () => [], release: async () => {}, close: async () => {}}});
  await plugin.initialize({capabilities: {register: (_owner, descriptor, handler) => handlers.set(descriptor.name, handler)}});
  return {plugin, writes, handlers, config: () => config};
}

test('MCP initialization does not create a hosted search preset or write an empty profile', async () => {
  const f = await initialize([]);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(await f.handlers.get('mcp.listServers')(), []);
  assert.equal(f.handlers.has('mcp.ensureExaPreset'), false);
  assert.equal(f.plugin.manifest.capabilities.some(item => item.name === 'mcp.ensureExaPreset'), false);
  await f.plugin.shutdown();
});

test('stored Exa servers remain ordinary editable MCP configurations with their tool allowlist intact', async () => {
  const stored = {id: 'exa-hosted', name: 'Saved search service', transport: 'http', enabled: true,
    url: 'https://mcp.exa.ai/mcp', preset: true, riskLevel: 'medium', allowedTools: ['web_search_exa', 'query']};
  const f = await initialize([stored]);
  assert.deepEqual(f.writes, []);
  assert.deepEqual((await f.handlers.get('mcp.getConfig')()).servers, [stored]);
  await f.handlers.get('mcp.upsertServer')({...stored, name: 'Edited saved service'});
  await f.handlers.get('mcp.setServerEnabled')({id: stored.id, enabled: false});
  assert.deepEqual(f.config().servers, [{...stored, name: 'Edited saved service', enabled: false}]);
  const custom = {...stored, id: 'custom', name: 'Custom service', preset: false, url: 'https://mcp.example.org'};
  await f.handlers.get('mcp.upsertServer')(custom);
  assert.equal(f.config().servers.length, 2);
  assert.equal(f.writes.length, 3);
  await f.plugin.shutdown();
});
