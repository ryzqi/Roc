import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm, readdir, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {SearchConfigService} = await importTypeScriptModule('src/main/services/search/config/search-config-service.ts', {platform: 'node'});
const {createDefaultSearchConfig} = await importTypeScriptModule('src/main/services/search/config/search-config-defaults.ts', {platform: 'node'});
const {parseSearchConfig} = await importTypeScriptModule('src/main/services/search/config/search-config-schema.ts', {platform: 'node'});
const {searchSettingsSaveRequestSchema, searchPublicConfigSchema, toPublicSearchConfig} = await importTypeScriptModule('src/shared/search.ts', {platform: 'node'});

function key(provider, enabled = true) {
  const id = randomUUID();
  return {id, label: 'Key A', secretRef: `search_${provider}_${id}`, enabled, priority: 0, masked: '••••1234', createdAt: new Date().toISOString()};
}
async function fixture(run) {
  const configDir = await mkdtemp(join(tmpdir(), 'roc-search-config-'));
  try { await run(new SearchConfigService({configDir}), configDir); }
  finally { await rm(configDir, {recursive: true, force: true}); }
}

test('independent config initializes once, persists metadata, isolates settings and secrets', async () => fixture(async (service, dir) => {
  await writeFile(join(dir, 'settings.json'), '{"existing":"untouched"}');
  await service.initialize();
  const config = await service.get();
  assert.equal(config.mode, 'free_only');
  assert.equal(config.providers.tavily.budget.localHardLimit, 800);
  assert.equal(config.providers.openalex.budget.period, 'utc_day');
  assert.equal(config.providers.jina.budget.period, 'lifetime');
  const a = key('tavily'), b = key('tavily');
  await service.update(current => {current.providers.tavily.credentials.push(a, b); return current;});
  const restarted = new SearchConfigService({configDir: dir});
  await restarted.initialize();
  const restored = await restarted.get();
  assert.deepEqual(restored.providers.tavily.credentials, [a, b]);
  assert.equal(await readFile(join(dir, 'settings.json'), 'utf8'), '{"existing":"untouched"}');
  assert.equal((await stat(join(dir, 'search-config.json'))).mode & 0o777, 0o600);
  assert.deepEqual((await readdir(dir)).sort(), ['search-config.json', 'settings.json']);
  const publicConfig = toPublicSearchConfig(restored);
  searchPublicConfigSchema.parse(publicConfig);
  assert.equal(JSON.stringify(publicConfig).includes('secretRef'), false);
}));

test('serialized updates preserve concurrent credentials and revision conflict protects stale settings', async () => fixture(async (service) => {
  await service.initialize();
  const keys = [key('tavily'), key('tavily')];
  await Promise.all(keys.map(credential => service.update(async current => {
    await new Promise(resolve => setTimeout(resolve, 5));
    current.providers.tavily.credentials.push(credential); return current;
  })));
  assert.deepEqual((await service.get()).providers.tavily.credentials, keys);
  await assert.rejects(service.saveSettings({revision: 0, providers: {tavily: {enabled: false}}}), {code: 'search_settings_conflict'});
  const current = await service.get();
  const saved = await service.saveSettings({revision: current.revision, providers: {tavily: {enabled: false}}});
  assert.equal(saved.providers.tavily.enabled, false);
  assert.deepEqual(saved.providers.tavily.credentials, keys);
  saved.providers.tavily.credentials.length = 0;
  assert.equal((await service.get()).providers.tavily.credentials.length, 2);
}));

test('policy IPC refuses secret references and direct credential ownership changes', () => {
  const request = {revision: 0, providers: {tavily: {credentials: [key('tavily')]}}};
  assert.equal(searchSettingsSaveRequestSchema.safeParse(request).success, false);
  for (const changes of [
    c => {c.schemaVersion = 9;},
    c => {c.mode = 'paid';},
    c => {c.providers.unknown = c.providers.tavily;},
    c => {c.providers.tavily.apiKey = 'must-not-be-present';},
    c => {c.providers.tavily.quotaGroup = 'tavily:another';},
    c => {c.providers.tavily.budget.period = 'utc_day';},
    c => {c.providers.tavily.budget.unit = 'usd';},
    c => {c.providers.tavily.budget.localHardLimit = 801;},
    c => {c.providers.tavily.credentials.push(key('firecrawl'));},
    c => {c.providers.crossref.credentials.push(key('crossref'));},
    c => {c.providers.tavily.endpoint = 'https://attacker.example';},
    c => {c.providers.searxng.endpoint = 'https://secret@example.com';}
  ]) {
    const c = createDefaultSearchConfig(); changes(c);
    assert.throws(() => parseSearchConfig(c), {code: 'search_config_invalid'});
  }
  for (const id of ['openalex', 'semantic_scholar', 'ncbi']) {
    const c = createDefaultSearchConfig(); c.providers[id].credentials = [key(id), key(id)];
    assert.throws(() => parseSearchConfig(c), {code: 'search_config_invalid'});
    c.providers[id].credentials[0].enabled = false;
    assert.equal(parseSearchConfig(c).providers[id].credentials.length, 2);
  }
});

test('corrupt or unsupported configs fail without rewriting bytes or echoing rejected content', async () => fixture(async (service, dir) => {
  for (const contents of ['{"private":"secret-value",', JSON.stringify({...createDefaultSearchConfig(), schemaVersion: 77})]) {
    await writeFile(join(dir, 'search-config.json'), contents);
    await assert.rejects(service.initialize(), error => error.code === 'search_config_invalid' && !String(error).includes('secret-value'));
    assert.equal(await readFile(join(dir, 'search-config.json'), 'utf8'), contents);
  }
}));

test('invalid mutation leaves previous document unchanged and does not poison update queue', async () => fixture(async (service, dir) => {
  await service.initialize();
  const before = await readFile(join(dir, 'search-config.json'), 'utf8');
  await assert.rejects(service.update(c => {c.providers.openalex.credentials = [key('openalex'), key('openalex')]; return c;}));
  assert.equal(await readFile(join(dir, 'search-config.json'), 'utf8'), before);
  const result = await service.saveSettings({revision: 0, providers: {crossref: {contactEmail: 'research@example.org'}}});
  assert.equal(result.providers.crossref.contactEmail, 'research@example.org');
}));
