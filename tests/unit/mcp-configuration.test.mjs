import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {createMcpPlugin} = await importTypeScriptModule('src/main/plugins/mcp/index.ts', {
  platform: 'node', external: ['@langchain/*', '@modelcontextprotocol/*', 'zod'], tempDir: '.runtime/tmp'
});
const {ConfigService} = await importTypeScriptModule('src/main/services/config-service.ts', {platform: 'node'});
const {parseIpcRequestArgs} = await importTypeScriptModule('src/shared/ipc-registry.ts', {platform: 'node'});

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

test('custom MCP configurations retain their explicit tool allowlist when edited', async () => {
  const stored = {id: 'search-fixture', name: 'Saved search service', transport: 'http', enabled: true,
    url: 'https://mcp.example.test/search', riskLevel: 'medium', allowedTools: ['web_search_basic', 'query']};
  const f = await initialize([stored]);
  assert.deepEqual(f.writes, []);
  assert.deepEqual((await f.handlers.get('mcp.getConfig')()).servers, [stored]);
  await f.handlers.get('mcp.upsertServer')({...stored, name: 'Edited saved service'});
  await f.handlers.get('mcp.setServerEnabled')({id: stored.id, enabled: false});
  assert.deepEqual(f.config().servers, [{...stored, name: 'Edited saved service', enabled: false}]);
  const custom = {...stored, id: 'custom', name: 'Custom service', url: 'https://mcp.example.org'};
  await f.handlers.get('mcp.upsertServer')(custom);
  assert.equal(f.config().servers.length, 2);
  assert.equal(f.writes.length, 3);
  await f.plugin.shutdown();
});

test('removed MCP preset fields are rejected by IPC and capability schemas', () => {
  const obsolete = {id: 'obsolete', name: 'Old preset', transport: 'http', enabled: true,
    url: 'https://mcp.example.test/search', riskLevel: 'medium', allowedTools: [], preset: 'exa-search'};
  assert.throws(() => parseIpcRequestArgs('roc:mcp:upsert-server', [obsolete]));
  const descriptor = createMcpPlugin().manifest.capabilities.find(item => item.name === 'mcp.upsertServer');
  assert.equal(descriptor.inputSchema.safeParse(obsolete).success, false);
});

test('persisted MCP preset fields fail validation without migrating or rewriting the settings document', () => {
  const root = mkdtempSync(join(tmpdir(), 'roc-obsolete-mcp-'));
  try {
    const paths = {configDir: join(root, 'config'), rtkDir: join(root, 'rtk')};
    mkdirSync(paths.configDir); mkdirSync(paths.rtkDir);
    const config = new ConfigService(paths); config.initialize();
    const file = join(paths.configDir, 'settings.json');
    const document = config.reloadSettingsDocument();
    document.mcp.servers.push({id: 'obsolete', name: 'Old preset', transport: 'http', enabled: true,
      url: 'https://mcp.example.test/search', riskLevel: 'medium', allowedTools: [], preset: null});
    const original = JSON.stringify(document);
    writeFileSync(file, original);
    assert.throws(() => config.reloadSettingsDocument());
    assert.throws(() => new ConfigService(paths).initialize());
    assert.equal(readFileSync(file, 'utf8'), original);
  } finally {rmSync(root, {recursive: true, force: true});}
});
