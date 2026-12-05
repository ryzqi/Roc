import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {after, before, test} from 'node:test';
import {build} from 'esbuild';
import {InMemoryStore} from '@langchain/langgraph';
import {SystemMessage} from '@langchain/core/messages';

let root, api;
before(async () => {
  await mkdir('.runtime', {recursive: true});
  root = await mkdtemp(join(process.cwd(), '.runtime/plan-readonly-memory-'));
  const outfile = join(root, 'fixture.mjs');
  await build({stdin: {contents: `
    export {createBackend} from './src/main/services/deep-agent/backend';
    export {createRocPlanReadOnlyMemoryMiddleware} from './src/main/services/deep-agent/plan-readonly-tools';
    export {RocPaths} from './src/main/services/paths';
    export {CapacityService} from './src/main/services/memory/capacity';
    export {SecurityScanService} from './src/main/services/memory/security-scan';
    export {defaultSettings} from './src/main/services/config/defaults';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external',
    format: 'esm', platform: 'node', logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (root !== undefined) await rm(root, {recursive: true, force: true});});

test('plan memory loads successful V2 downloads and excludes missing or denied sources from the real scoped backend', async () => {
  const paths = new api.RocPaths(join(root, 'profile'));
  paths.ensureTree();
  const {backend, memorySources} = api.createBackend({
    memoryApplicability: 'a'.repeat(64), workspaceService: {getCurrentWorkspace: () => null},
    paths, store: new InMemoryStore(), selectedSkills: [],
    securityScan: new api.SecurityScanService(api.defaultSettings.memory.securityScan),
    capacity: new api.CapacityService(api.defaultSettings.memory.charLimits)
  });
  const source = '/memory/global/USER.md';
  const text = 'Plan memory evidence';
  assert.equal((await backend.write(source, text)).error, undefined);
  const [download, missing, denied] = await backend.downloadFiles([
    source, '/memory/global/AGENTS.md', '/memory/workspaces/current/AGENTS.md'
  ]);
  assert.equal(download.error, null);
  assert.equal(new TextDecoder().decode(download.content), text);
  assert.equal(missing.error, 'file_not_found');
  assert.equal(denied.error, 'permission_denied');
  assert.equal('execute' in backend, false);

  const middleware = api.createRocPlanReadOnlyMemoryMiddleware({
    backend, memorySources: [...memorySources, denied.path, '/etc/passwd']
  });
  const loaded = await middleware.beforeAgent({}, {});
  assert.deepEqual(loaded, {roc_plan_memory_contents: {[source]: text}});
  assert.equal((await backend.write(source, 'Changed after loading')).error, undefined);
  assert.equal(await middleware.beforeAgent(loaded, {}), undefined);
  const forwarded = await middleware.wrapModelCall({
    state: loaded, systemMessage: new SystemMessage('Base context')
  }, async request => request);
  assert.match(forwarded.systemMessage.content, /Plan memory evidence/);
  assert.match(forwarded.systemMessage.content, /Plan Mode memory is read-only context/);
  assert.doesNotMatch(forwarded.systemMessage.content, /Changed after loading/);
  assert.equal(new TextDecoder().decode((await backend.downloadFiles([source]))[0].content), 'Changed after loading');
});
