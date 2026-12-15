import {rendererStyleLayers} from './fixtures/renderer-style-layers.mjs';
import {chooseOption, choiceValue, choiceOptions} from './fixtures/choose-option.mjs';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';

let directory, app, page;
const errors = [];
const artifacts = process.env.ROC_UI_AUDIT_DIR;

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-provider-settings-ui-'));
  if (artifacts) mkdirSync(artifacts, { recursive: true });
  await esbuild.build({
    stdin: {
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { LazyMotion, MotionConfig, domMax } from 'motion/react';
        import { ModelsSection } from './src/renderer/settings/sections/ModelsSection';
        import { validateDraft } from './src/renderer/settings/settings-validation';
        import { SettingsEditorGuardContext, useSettingsEditorGuards } from './src/renderer/settings/settings-editor-guard';
        import { ConfirmDialog } from './src/renderer/shell/ConfirmDialog';
        const root = createRoot(document.getElementById('root'));
        let generation = 0;
        function Harness({ seed }) {
          const [draft, setDraft] = useState(seed);
          const guard = useSettingsEditorGuards();
          window.currentDraft = draft;
          window.replaceDraft = next => flushSync(() => setDraft(next));
          // Production receives one client from SettingsScope. Keep that identity
          // stable while this fixture replaces the shared provider draft.
          const [client] = useState(() => ({ api: { settings: {
            setProviderSecret: input => new Promise(resolve => {
              window.secretProvider = input.providerId;
              window.finishSecret = () => resolve({ok: true, data: {providerId: input.providerId, stored: true}});
            }),
            testProvider: input => new Promise(resolve => {
              window.finishTest = () => resolve({ok: true, data: {status: 'ready', latencyMs: 12, checked: [], error: null}});
            })
          }}}));
          const store = {
            draft, base: seed, snapshot: { providerSecretStatus: [] },
            issues: validateDraft(draft === null ? null : { ...draft, index: null }),
            client, reload() {},
            update(mutator) {
              setDraft(previous => {
                const next = structuredClone(previous);
                mutator(next);
                return next;
              });
            }
          };
          return <SettingsEditorGuardContext.Provider value={guard.context}>
            <ModelsSection store={store} />
            <ConfirmDialog open={guard.transition !== null} title="放弃未保存的编辑？"
              message="供应商密钥尚未保存。" confirmLabel="放弃修改并继续" tone="destructive"
              testId="settings-editor-discard" confirmDisabled={guard.busy()}
              onCancel={guard.cancel} onConfirm={guard.confirm} />
          </SettingsEditorGuardContext.Provider>;
        }
        window.mount = seed => flushSync(() => root.render(
          <MotionConfig reducedMotion="user"><LazyMotion features={domMax} strict>
            <Harness key={++generation} seed={seed} />
          </LazyMotion></MotionConfig>
        ));
        window.unmount = () => flushSync(() => root.render(null));
      `,
      resolveDir: process.cwd(), loader: 'tsx'
    },
    outfile: join(directory, 'app.js'), bundle: true, platform: 'browser', format: 'iife', logLevel: 'silent'
  });
  const assets = join(process.cwd(), 'dist/renderer/assets');
  writeFileSync(join(directory, 'app.css'), readdirSync(assets).filter(file => file.endsWith('.css'))
    .map(file => readFileSync(join(assets, file), 'utf8')).join('\n'));
  writeFileSync(join(directory, 'index.html'), `<html data-theme="light">${rendererStyleLayers()}<link rel="stylesheet" href="app.css">
    <style>body{margin:0;padding:16px;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,sans-serif}</style>
    <div id="root"></div><script src="app.js"></script></html>`);
  writeFileSync(join(directory, 'main.cjs'), `
    const {app,BrowserWindow} = require('electron');
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => new BrowserWindow({show:false,width:1100,height:720})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));
  `);
  app = await _electron.launch({ executablePath: electronPath, args: [join(directory, 'main.cjs')] });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});

after(async () => {
  if (page !== undefined && !page.isClosed()) await page.evaluate(() => window.unmount?.());
  try { await app?.close(); } finally {
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
  assert.deepEqual(errors, []);
});

test('empty settings distinguish loading and support adding the first provider by keyboard', async () => {
  await page.evaluate(() => window.mount(null));
  await page.getByTestId('settings-models-unavailable').waitFor();
  await page.evaluate(() => window.mount({ providers: [], defaultModelId: null }));
  await page.getByTestId('settings-models-empty').waitFor();
  assert.equal(await page.getByTestId('settings-models-unavailable').count(), 0);
  await page.getByTestId('settings-provider-add').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('settings-provider-name').waitFor();
  assert.equal(await page.evaluate(() => window.currentDraft.providers.length), 1);
  await page.getByRole('button', {name: '高级选项', exact: true}).click();
  assert.equal((await choiceOptions(page.getByTestId('settings-provider-type'))).length, 7);
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-provider-name').fill('My provider');
  await page.getByTestId('settings-provider-endpoint').fill('https://private.example/v1');
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].name), 'My provider');
});

test('former built-ins allow edits, cancel removal and remove their default-model reference', async () => {
  for (const type of ['nvidia', 'openrouter', 'llama_cpp']) {
    await page.evaluate(type => window.mount({
      providers: [{ id: type, type, name: type, endpoint: 'https://original.example/v1',
        credentialRef: null, enabled: true, models: [] }],
      defaultModelId: type + ':model'
    }), type);
    assert.equal(await page.getByTestId('settings-provider-builtin').count(), 0);
    assert.equal(await page.getByTestId('settings-provider-name').isEnabled(), true);
    await page.getByRole('button', {name: '高级选项', exact: true}).click();
    assert.equal(await page.getByTestId('settings-provider-type').isEnabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByTestId('settings-provider-endpoint').isEnabled(), true);
    await page.getByTestId('settings-provider-name').fill('Edited ' + type);
    await page.getByTestId('settings-provider-endpoint').fill('https://edited.example/v1');
    await page.getByTestId('settings-provider-remove').click();
    await page.getByTestId('settings-provider-remove-confirm-cancel').click();
    assert.equal(await page.evaluate(() => window.currentDraft.providers.length), 1);
    await page.getByTestId('settings-provider-remove').click();
    await page.getByTestId('settings-provider-remove-confirm-confirm').click();
    await page.getByTestId('settings-models-empty').waitFor();
    assert.deepEqual(await page.evaluate(() => window.currentDraft), { providers: [], defaultModelId: null });
    assert.equal(await page.getByTestId('settings-provider-add').isVisible(), true);
  }
});

test('provider protocol follows recognized URLs and respects an explicit override', async () => {
  await page.evaluate(() => window.mount({providers: [], defaultModelId: null}));
  await page.getByTestId('settings-provider-add').click();
  await page.getByTestId('settings-provider-endpoint').fill('https://api.anthropic.com');
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].type), 'anthropic_compatible');
  assert.match(await page.getByTestId('settings-provider-protocol-status').textContent(), /已自动识别协议/u);
  await page.getByRole('button', {name: '高级选项', exact: true}).click();
  await chooseOption(page.getByTestId('settings-provider-type'), 'custom');
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-provider-endpoint').fill('https://api.openai.com/v1');
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].type), 'custom');
  await page.getByRole('button', {name: '高级选项', exact: true}).click();
  await page.getByRole('button', {name: '恢复自动识别'}).click();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].type), 'openai_compatible');
  await page.getByTestId('settings-provider-secret-input').fill('sk-ant-synthetic');
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].type), 'anthropic_compatible');
  assert.equal(await page.evaluate(() => JSON.stringify(window.currentDraft).includes('sk-ant-synthetic')), false);
});

test('empty state fits light and dark desktop layouts', async () => {
  await page.evaluate(() => window.mount({ providers: [], defaultModelId: null }));
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    for (const width of [1100, 800]) {
      await page.setViewportSize({ width, height: 720 });
      assert.equal(await page.getByTestId('settings-section-models-body')
        .evaluate(element => element.scrollWidth > element.clientWidth), false);
    }
    if (artifacts) await page.screenshot({ path: join(artifacts, `models-empty-${theme}.png`) });
  }
});

function seededProviders() {
  const model = { id: 'm1', displayName: 'Model One', enabled: true,
    supportsStreaming: true, supportsToolCalls: true, supportsImages: false };
  return { providers: ['first', 'second'].map(id => ({ id, type: 'custom', name: id,
    endpoint: 'https://models.example/v1', credentialRef: null, enabled: true,
    models: [model, {...model, id: 'm2', displayName: 'Model Two'}] })), defaultModelId: 'first:m1' };
}

test('provider switches confirm sensitive draft loss and pending replies follow provider identity after a shared list replacement', async () => {
  await page.evaluate(seed => window.mount(seed), seededProviders());
  await page.getByTestId('settings-provider-secret-input').fill('temporary-key');
  await chooseOption(page.getByTestId('settings-provider-select'), 'second');
  await page.getByTestId('settings-editor-discard-panel').waitFor();
  await page.getByTestId('settings-editor-discard-cancel').click();
  await page.getByTestId('settings-editor-discard-panel').waitFor({state:'detached'});
  assert.equal(await page.getByTestId('settings-provider-secret-input').inputValue(), 'temporary-key');
  await chooseOption(page.getByTestId('settings-provider-select'), 'second');
  await page.getByTestId('settings-editor-discard-confirm').click();
  await page.getByTestId('settings-editor-discard-panel').waitFor({state:'detached'});
  assert.equal(await page.getByTestId('settings-provider-secret-input').inputValue(), '');
  await page.getByTestId('settings-provider-secret-input').fill('second-temporary-key');
  await page.getByTestId('settings-provider-secret-save').click();
  await page.waitForFunction(() => window.secretProvider === 'second');
  assert.equal(await page.getByTestId('settings-provider-select').isDisabled(), true);
  assert.equal(await page.getByTestId('settings-provider-secret-input').isDisabled(), true);
  await page.evaluate(() => window.replaceDraft({...window.currentDraft,
    providers: window.currentDraft.providers.filter(provider => provider.id !== 'first'), defaultModelId: null}));
  await page.evaluate(() => window.finishSecret());
  await page.waitForFunction(() => window.currentDraft.providers[0]?.credentialRef === 'secret:second');
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].id), 'second');
  assert.equal(await page.getByTestId('settings-provider-secret-input').inputValue(), '');
});

test('advanced options remain keyboard accessible and removing a model confirms and clears the default', async () => {
  await page.evaluate(seed => window.mount(seed), seededProviders());
  const summary = page.getByTestId('settings-model-advanced-0').locator('summary');
  assert.equal(await page.getByTestId('settings-model-temperature-0').isVisible(), false);
  await summary.focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('settings-model-temperature-0').fill('0.7');
  await page.getByTestId('settings-model-temperature-0').blur();
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].models[0].options.temperature), 0.7);
  await page.getByTestId('settings-model-remove-0').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-model-remove-confirm-panel').waitFor({state: 'detached'});
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].models.length), 2);
  await page.getByTestId('settings-model-remove-0').click();
  await page.getByTestId('settings-model-remove-confirm-confirm').click();
  assert.equal(await page.evaluate(() => window.currentDraft.providers[0].models.length), 1);
  assert.equal(await page.evaluate(() => window.currentDraft.defaultModelId), null);
});

test('connectivity never reports a previous provider or tests an unsaved endpoint', async () => {
  await page.evaluate(seed => window.mount(seed), seededProviders());
  assert.equal(await page.getByTestId('settings-test-provider').isEnabled(), true);
  await page.getByTestId('settings-test-provider').click();
  await page.waitForFunction(() => typeof window.finishTest === 'function');
  assert.equal(await page.getByTestId('settings-test-provider').isDisabled(), true);
  assert.equal(await page.getByTestId('settings-test-provider').getAttribute('aria-busy'), 'true');
  assert.equal(await page.getByTestId('settings-test-provider').textContent(), '测试中…');
  assert.equal(await page.getByTestId('settings-test-provider').locator('svg[aria-hidden="true"]').isVisible(), true);
  await chooseOption(page.getByTestId('settings-provider-select'), 'second');
  await page.evaluate(() => window.finishTest());
  assert.equal(await page.getByTestId('settings-test-result').count(), 0);
  await page.getByTestId('settings-provider-endpoint').fill('https://edited.example/v1');
  assert.equal(await page.getByTestId('settings-test-provider').isEnabled(), false);
});

test('schema errors describe the exact field and clear after editing', async () => {
  await page.evaluate(seed => window.mount(seed), seededProviders());
  const name = page.getByTestId('settings-provider-name');
  const endpoint = page.getByTestId('settings-provider-endpoint');
  const modelId = page.getByTestId('settings-model-id-1');
  const modelName = page.getByTestId('settings-model-name-1');
  await name.fill(' ');
  await endpoint.fill('');
  await modelId.fill('m1');
  await modelName.fill(' ');
  for (const [field, label, message] of [
    [name, '名称', '供应商名称不能为空。'],
    [endpoint, '接入地址', '接入地址不能为空。'],
    [modelId, '模型标识', '同一供应商下模型标识重复：m1'],
    [modelName, '显示名称', '模型显示名不能为空。']
  ]) {
    await expect(field).toHaveAccessibleName(label);
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(message);
  }
  await expect(page.getByTestId('settings-model-id-0')).not.toHaveAttribute('aria-invalid', 'true');
  await name.fill('Fixed');
  await endpoint.fill('https://fixed.example/v1');
  await modelId.fill('m2');
  await modelName.fill('Fixed model');
  for (const field of [name, endpoint, modelId, modelName]) {
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    await expect(field).not.toHaveAttribute('aria-describedby');
  }
});

test('advanced validation opens hidden parameters and preserves the editor while correcting them', async () => {
  const seed = seededProviders();
  seed.providers[0].models[0].options = {maxTokens: 0};
  await page.evaluate(seed => window.mount(seed), seed);
  const maxTokens = page.getByTestId('settings-model-maxtokens-0');
  await expect(maxTokens).toBeVisible();
  await expect(maxTokens).toHaveAttribute('aria-invalid', 'true');
  await expect(maxTokens).toHaveAccessibleDescription(/>0/);
  await maxTokens.fill('1.5');
  await maxTokens.press('Enter');
  await expect(maxTokens).toHaveAccessibleDescription(/int/);
  await maxTokens.fill('2048');
  await maxTokens.press('Enter');
  await expect(maxTokens).not.toHaveAttribute('aria-invalid', 'true');
  await expect(maxTokens).toBeVisible();
  await page.getByTestId('settings-model-advanced-0').locator('summary').click();
  await expect(maxTokens).toBeHidden();
  // A later imported/shared draft can invalidate a previously collapsed group.
  await page.evaluate(() => {
    const next = structuredClone(window.currentDraft);
    next.providers[0].models[0].options.maxTokens = 0;
    window.replaceDraft(next);
  });
  await expect(maxTokens).toBeVisible();
  await expect(maxTokens).toHaveAttribute('aria-invalid', 'true');
});

test('field feedback follows provider identity after selection and array reordering', async () => {
  const seed = seededProviders();
  seed.providers[1].endpoint = '';
  await page.evaluate(seed => window.mount(seed), seed);
  const endpoint = page.getByTestId('settings-provider-endpoint');
  await expect(endpoint).not.toHaveAttribute('aria-invalid', 'true');
  await chooseOption(page.getByTestId('settings-provider-select'), 'second');
  await expect(endpoint).toHaveAccessibleDescription('接入地址不能为空。');
  await page.evaluate(() => window.replaceDraft({...window.currentDraft, providers: [...window.currentDraft.providers].reverse()}));
  await expect.poll(() => choiceValue(page.getByTestId('settings-provider-select'))).toBe('second');
  await expect(endpoint).toHaveAccessibleDescription('接入地址不能为空。');
  await chooseOption(page.getByTestId('settings-provider-select'), 'first');
  await expect(endpoint).not.toHaveAttribute('aria-invalid', 'true');
  await chooseOption(page.getByTestId('settings-provider-select'), 'second');
  await endpoint.fill('https://second.example/v1');
  await expect(endpoint).not.toHaveAttribute('aria-invalid', 'true');
});

test('UX-13 the only enabled model is an explicit reversible draft choice', async () => {
  const {providers} = seededProviders();
  providers[0].models[1].enabled = false;
  providers[1].enabled = false;
  const seed = {providers, defaultModelId: null};
  await page.evaluate(seed => window.mount(seed), seed);
  const shortcut = page.getByTestId('settings-only-model');
  await shortcut.waitFor();
  assert.equal(await page.evaluate(() => window.currentDraft.defaultModelId), null);
  await shortcut.press('Space');
  assert.equal(await page.evaluate(() => window.currentDraft.defaultModelId), 'first:m1');
  await shortcut.click();
  assert.equal(await page.evaluate(() => window.currentDraft.defaultModelId), null);
  for (const next of [seededProviders(), {...seed, providers: [providers[1]]}, {...seed, defaultModelId: 'other:model'}]) {
    await page.evaluate(next => window.replaceDraft(next), next);
    assert.equal(await shortcut.count(), 0);
    assert.equal(await page.evaluate(() => window.currentDraft.defaultModelId), next.defaultModelId);
  }
});
