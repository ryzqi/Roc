// Opt-in desktop check using a synthetic PDF and the configured Roc default model.
import assert from 'node:assert/strict';
import {copyFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {_electron, expect} from '@playwright/test';
import electronPath from 'electron';
import {PDFDocument} from 'pdf-lib';
import {tsImport} from 'tsx/esm/api';
import {choiceByLabel, chooseOption} from '../tests/renderer/fixtures/choose-option.mjs';
import {navigate} from './lib/gate-harness.mjs';
import {projectRoot} from './lib/project-paths.mjs';

async function seedDefaultModel(dataRoot) {
  const {RocPaths} = await tsImport('../src/main/services/paths.ts', import.meta.url);
  const {ConfigService} = await tsImport('../src/main/services/config-service.ts', import.meta.url);
  const sourcePaths = new RocPaths(process.env.ROC_DATA_ROOT);
  const source = new ConfigService(sourcePaths);
  const {status, providerId, modelId} = source.getDefaultModelState();
  assert.equal(status, 'ready', 'The live model check requires an enabled default model in Roc settings.');
  const config = source.getProviders();
  const provider = config.providers.find(candidate => candidate.id === providerId);
  const paths = new RocPaths(dataRoot);
  paths.ensureTree();
  const settings = new ConfigService(paths);
  settings.initialize();
  settings.saveProviders({...config, providers: [{...provider, models: provider.models.filter(model => model.id === modelId)}]});
  if (provider.credentialRef !== null) {
    assert.ok(/^[A-Za-z0-9_-]+$/u.test(provider.id) && provider.credentialRef === 'secret:' + provider.id, 'Invalid credential reference');
    const file = provider.id + '.bin';
    await copyFile(join(sourcePaths.secretsDir, file), join(paths.secretsDir, file));
  }
}

export async function verifyReadingTranslation() {
  const directory = await mkdtemp(join(tmpdir(), 'roc-live-reading-'));
  const workspace = join(directory, 'project'), dataRoot = join(directory, 'data');
  const sourcePath = join(workspace, 'sample.pdf'), sample = 'The moon orbits the Earth.';
  let app;
  try {
    await seedDefaultModel(dataRoot);
    await mkdir(workspace);
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText(sample, {x: 60, y: 700, size: 18});
    await writeFile(sourcePath, await pdf.save());
    // Use Roc's macOS safe-storage namespace with a disposable Chromium profile.
    const entry = join(directory, 'main.cjs');
    await writeFile(entry, `const {app} = require('electron');
      app.setName('roc');
      app.commandLine.removeSwitch('use-mock-keychain');
      import(${JSON.stringify(pathToFileURL(join(projectRoot, 'dist/main/index.js')).href)});`);
    app = await _electron.launch({executablePath: electronPath, args: [entry, '--user-data-dir=' + join(directory, 'chromium')],
      env: {...process.env, ROC_SMOKE: '1', ROC_DATA_ROOT: dataRoot}});
    const page = await app.firstWindow();
    page.setDefaultTimeout(20_000);
    await page.getByTestId('roc-app').waitFor();
    const {projectId, itemId} = await page.evaluate(async ({workspace, sourcePath}) => {
      const project = await window.roc.research.createProject({title: 'Reading translation', description: 'Synthetic PDF translation check', workspacePath: workspace});
      if (!project.ok) throw new Error(project.error.message);
      const imported = await window.roc.research.importDocument({target: 'new-item', projectId: project.data.id,
        sourcePath, title: 'Translation sample', citationKey: 'translationSample'});
      if (!imported.ok) throw new Error(imported.error.message);
      return {projectId: project.data.id, itemId: imported.data.libraryItemId};
    }, {workspace, sourcePath});
    await navigate(page, 'page=research&project=' + projectId + '&view=library');
    const library = page.getByTestId('activity-nav-library');
    if (await library.getAttribute('aria-current') !== 'page') await library.click();
    const sidebar = page.getByTestId('context-drawer');
    if (!await sidebar.isVisible()) await page.getByTestId('titlebar-toggle-sidebar').click();
    await sidebar.getByTestId('literature-row-' + itemId).click();
    if (await page.getByTestId('sidebar-drawer').isVisible()) await page.getByTestId('sidebar-drawer-close').click();
    await page.getByTestId('reader-original-pdf').click();
    const tools = page.getByTestId('reader-pdf-tools');
    await tools.locator(':scope > summary').click();
    await tools.locator('details > summary').filter({hasText: /^翻译$/u}).click();
    const results = {};
    for (const provider of ['google', 'model']) {
      await tools.getByRole('button', {name: '翻译本页', exact: true}).click();
      const panel = page.getByTestId('reader-translation');
      if (provider === 'model') {
        await panel.getByRole('button', {name: '翻译设置', exact: true}).click();
        await chooseOption(choiceByLabel(panel, '翻译渠道'), provider);
        await panel.getByRole('button', {name: '保存翻译设置', exact: true}).click();
        await expect(panel.getByRole('status')).toContainText('内置模型翻译');
      }
      const saved = await page.evaluate(() => window.roc.research.getReadingTranslationSettings({}));
      assert.deepEqual(saved.data, {provider, target: 'zh-CN'});
      await panel.getByRole('button', {name: '开始翻译', exact: true}).click();
      const output = panel.getByText('译文', {exact: true}).locator('..').locator('p');
      const failure = panel.getByRole('alert');
      await output.or(failure).first().waitFor({timeout: 150_000});
      if (await failure.isVisible()) throw new Error(provider + ' translation failed: ' + await failure.innerText());
      await expect(panel.getByText(sample, {exact: true})).toBeVisible();
      const translated = await output.innerText();
      assert.match(translated, /月[球亮]/u);
      assert.match(translated, /绕.*地球/u);
      results[provider] = translated;
      await panel.getByRole('button', {name: '关闭', exact: true}).click();
    }
    return results;
  } finally {
    try { await app?.close(); } finally { await rm(directory, {recursive: true, force: true}); }
  }
}

if (import.meta.main) console.log(await verifyReadingTranslation());
