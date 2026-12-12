import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import electronPath from 'electron';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {_electron, expect} from './fixtures/electron.mjs';
import {chooseOption} from './fixtures/choose-option.mjs';

let directory, app, page;
const errors = [];
const artifacts = process.env.ROC_UI_AUDIT_DIR;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-search-settings-'));
  if (artifacts) await mkdir(artifacts, {recursive: true});
  await buildViteRenderer({directory, style: '', script: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {LazyMotion, MotionConfig, domMax} from 'motion/react';
    import {SettingsModal} from './src/renderer/settings/SettingsModal';
    import {writeSettingsSection} from './src/renderer/app/ui-state';
    import {defaultSettings, defaultPermissions} from './src/main/services/config/defaults';
    const ok = data => ({ok: true, data});
    const snapshot = {settings: defaultSettings, providers: [], defaultModelId: null,
      permissions: defaultPermissions, providerSecretStatus: [],
      hostIntegration: {startup: {effectiveOpenAtLogin: false, syncError: null},
        globalHotkey: {registered: false, accelerator: null, registrationError: null}},
      hooks: {config: {schemaVersion: 1, hooks: {}}, handlers: [], validationErrors: [], configPath: '/unused', exists: false}};
    const client = {api: {...window.roc,
      settings: {...window.roc.settings, get: async () => ok(structuredClone(snapshot))},
      app: {...window.roc.app, getStatus: async () => ok({appName: 'Roc', version: '0.1.0', defaultModelConfigured: false})}}};
    const appearance = matchMedia('(prefers-color-scheme: dark)');
    const syncAppearance = () => document.documentElement.dataset.theme = appearance.matches ? 'dark' : 'light';
    appearance.addEventListener('change', syncAppearance); syncAppearance();
    window.addEventListener('focus', () => document.documentElement.dataset.windowFocused = 'true');
    window.addEventListener('blur', () => document.documentElement.dataset.windowFocused = 'false');
    writeSettingsSection('search');
    function Harness() {
      const [open, setOpen] = useState(true);
      return <><div style={{height:40, WebkitAppRegion:'drag'}}><div style={{width:76,height:40}} /></div>
        <button data-testid="open-settings" onClick={() => setOpen(true)}>设置</button>
        <SettingsModal open={open} client={client} projectId={null} workspacePath={null} themeOverride="system"
          onThemeOverrideChange={() => {}} onResetUiPreferences={() => {}} onClose={() => setOpen(false)} /></>;
    }
    const root = createRoot(document.getElementById('root'));
    window.unmount = () => root.unmount();
    root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domMax} strict><Harness /></LazyMotion></MotionConfig>);
  `});
  await build({stdin: {contents: `import {contextBridge} from 'electron';
    import {rocApi} from './src/preload/ipc-api-generated'; contextBridge.exposeInMainWorld('roc', rocApi);`,
    resolveDir: process.cwd(), loader: 'ts'}, outfile: join(directory, 'preload.cjs'), bundle: true,
    platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent'});
  await build({stdin: {contents: `
    import {app, BrowserWindow, ipcMain} from 'electron';
    import {mkdirSync} from 'node:fs';
    import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
    import {SearchPlatform} from './src/main/services/search';
    import {SecretService} from './src/main/services/secret-service';
    import {registerSearchIpc} from './src/main/ipc/search-ipc';
    import {executeIpcRequest} from './src/main/ipc/ipc-common';
    app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))});
    app.whenReady().then(async () => {
      const paths = {configDir:${JSON.stringify(join(directory, 'config'))}, secretsDir:${JSON.stringify(join(directory, 'secrets'))}};
      mkdirSync(paths.secretsDir, {recursive: true});
      const fixture = globalThis.fixture = {requests:0, opened:[], failAdd:false, holdAdd:false, release:null, platform:null};
      // Exercise real encrypted persistence without an interactive system Keychain grant.
      // The ephemeral fixture key never reaches the renderer or disk.
      const key = randomBytes(32);
      const secrets = new SecretService(paths, {
        isEncryptionAvailable: async () => true,
        encryptString: async plaintext => {
          const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
          const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
          return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
        },
        decryptString: async bytes => {
          const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
          decipher.setAuthTag(bytes.subarray(12, 28));
          return {plaintext: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'),
            shouldReEncrypt: false};
        }
      });
      const platform = fixture.platform = new SearchPlatform(paths, secrets, {fetchImpl: async () => {
        fixture.requests++;
        return new Response(JSON.stringify({results:[{title:'Fixture',url:'https://example.com',content:'Fixture search result'}],usage:{credits:1}}),
          {headers:{'content-type':'application/json'}});
      }});
      await platform.initialize();
      registerSearchIpc((channel, handler) => ipcMain.handle(channel, async (event, ...args) => {
        if (channel === 'roc:search:credentials:add') {
          if (fixture.holdAdd) await new Promise(resolve => {fixture.release = resolve;});
          if (fixture.failAdd) {fixture.failAdd = false; return {ok:false,error:{code:'fixture_save_failed',message:'保存失败，请重试。'}};}
        }
        return executeIpcRequest(channel, event, args, handler);
      }), platform, async url => {fixture.opened.push(url);});
      const window = new BrowserWindow({show:true,width:1100,height:760,minWidth:880,minHeight:640,titleBarStyle:'hiddenInset',
        webPreferences:{preload:${JSON.stringify(join(directory, 'preload.cjs'))},contextIsolation:true,nodeIntegration:false,sandbox:true}});
      await window.loadFile(${JSON.stringify(join(directory, 'index.html'))});
    });`, resolveDir: process.cwd(), loader: 'ts'}, outfile: join(directory, 'main.cjs'),
    bundle: true, platform: 'node', format: 'cjs', external: ['electron', 'pdfjs-dist/*', '@napi-rs/canvas'], logLevel: 'silent'});
  app = await _electron.launch({executablePath:electronPath, args:[join(directory,'main.cjs'),'--force-device-scale-factor=2']});
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({colorScheme:null});
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('search-tavily-summary').waitFor();
});

after(async () => {
  try {
    await page?.evaluate(() => window.unmount?.());
    await app?.close();
  } finally {if (directory) await rm(directory,{recursive:true,force:true});}
  assert.deepEqual(errors, []);
});

async function openProvider(id) {
  const details = page.getByTestId(`search-${id}`);
  if (!await details.evaluate(element => element.open)) await page.getByTestId(`search-${id}-summary`).click();
  await details.locator('.search-provider-body').first().waitFor();
}
async function addKey(provider, label, plaintext) {
  await openProvider(provider);
  await page.getByTestId(`search-${provider}-add`).click();
  await page.getByTestId('search-key-label').fill(label);
  await page.getByTestId('search-key-plaintext').fill(plaintext);
  await page.getByTestId('search-key-save').click();
  await page.getByTestId('search-key-editor-panel').waitFor({state:'detached'});
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
}
const rows = () => page.getByTestId('search-tavily-credential');

test('native empty page fits minimum and drawer boundaries in system light/dark at DPR 2', async () => {
  assert.equal(await page.evaluate(() => devicePixelRatio), 2);
  assert.equal(await app.evaluate(() => globalThis.fixture.requests), 0);
  for (const theme of ['light','dark']) {
    await app.evaluate(({nativeTheme}, theme) => {nativeTheme.themeSource = theme;}, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
    for (const width of [880,1099,1100,1440]) {
      await app.evaluate(({BrowserWindow}, width) => BrowserWindow.getAllWindows()[0].setSize(width,640), width);
      await page.waitForFunction(width => innerWidth === width, width);
      await openProvider('tavily');
      const overflow = await page.getByTestId('settings-section-search-body').evaluate(el => el.scrollWidth > el.clientWidth + 1);
      assert.equal(overflow,false, `${theme}/${width}`);
      assert.equal(await page.getByTestId('search-tavily-empty').isVisible(),true);
      await settleMotion();
      if (artifacts) await page.screenshot({path:join(artifacts,`search-empty-${theme}-${width}.png`)});
    }
  }
  await app.evaluate(({nativeTheme,BrowserWindow}) => {nativeTheme.themeSource='light';BrowserWindow.getAllWindows()[0].setSize(1100,760);});
});

test('adding two encrypted keys never tests automatically; explicit test charges only the selected key', async () => {
  await addKey('tavily','Key A','fixture-key-alpha-1234');
  await addKey('tavily','Key B','fixture-key-bravo-5678');
  await expect(rows()).toHaveCount(2);
  assert.equal(await app.evaluate(() => globalThis.fixture.requests),0);
  assert(!await page.evaluate(() => document.body.innerText.includes('fixture-key-alpha')));
  const config = await readFile(join(directory,'config/search-config.json'),'utf8');
  assert(!config.includes('fixture-key-'));
  for (const file of await readdir(join(directory,'secrets/search'))) {
    const bytes = await readFile(join(directory,'secrets/search',file));
    assert(!bytes.includes(Buffer.from('fixture-key-')));
  }
  await rows().first().getByRole('button',{name:'验证',exact:true}).click();
  await expect(page.getByTestId('search-tavily-confirm-panel')).toContainText('1 credits');
  assert.equal(await app.evaluate(() => globalThis.fixture.requests),0);
  await page.getByTestId('search-tavily-confirm-confirm').click();
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  assert.equal(await app.evaluate(() => globalThis.fixture.requests),1);
  await expect(rows().first()).toContainText('正常');
  await expect(rows().last()).toContainText('未验证');
  await expect(page.getByTestId('search-tavily-usage')).toContainText('1 / 800');
  await expect(page.getByTestId('search-tavily-usage')).toContainText('尚未查询');
});

test('rename, pause, priority and delete operate on one credential; official link stays catalog-owned', async () => {
  await rows().last().getByRole('button',{name:'修改名称'}).click();
  assert.equal(await page.getByTestId('search-key-plaintext').count(),0);
  await page.getByTestId('search-key-label').fill('Backup');
  await page.getByTestId('search-key-save').click();
  await page.getByTestId('search-key-editor-panel').waitFor({state:'detached'});
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  await rows().last().getByRole('button',{name:'停用',exact:true}).click();
  await expect(rows().last()).toContainText('已停用');
  await expect(rows().first()).toContainText('正常');
  await rows().last().getByRole('button',{name:'启用',exact:true}).click();
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  await chooseOption(page.getByTestId('search-tavily-rotation'),'priority');
  await page.getByTestId('search-tavily-save').click();
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  await rows().last().getByRole('spinbutton').fill('0');
  await rows().last().getByRole('spinbutton').press('Tab');
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  await rows().first().getByRole('button',{name:'删除',exact:true}).click();
  await page.getByTestId('search-tavily-confirm-cancel').click();
  await expect(rows()).toHaveCount(2);
  await rows().first().getByRole('button',{name:'删除',exact:true}).click();
  await page.getByTestId('search-tavily-confirm-confirm').click();
  await expect(rows()).toHaveCount(1);
  await expect(rows().first()).toContainText('Backup');
  assert.equal((await readdir(join(directory,'secrets/search'))).length,1);
  await page.getByTestId('search-tavily-key-page').click();
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  assert.deepEqual(await app.evaluate(() => globalThis.fixture.opened),['https://app.tavily.com/home']);
});

test('failed save retains the secret draft, pending save blocks escape, success clears it', async () => {
  await app.evaluate(() => {globalThis.fixture.failAdd=true;});
  await page.getByTestId('search-tavily-add').click();
  await page.getByTestId('search-key-label').fill('Retry');
  await page.getByTestId('search-key-plaintext').fill('fixture-retry-secret');
  assert.equal(await page.getByTestId('search-key-plaintext').getAttribute('type'),'password');
  await page.getByTestId('search-key-save').click();
  await expect(page.getByTestId('search-key-editor-panel')).toContainText('保存失败');
  assert.equal(await page.getByTestId('search-key-editor-panel').evaluate(panel => panel.contains(document.activeElement)),true);
  assert.equal(await page.getByTestId('search-key-plaintext').inputValue(),'fixture-retry-secret');
  await app.evaluate(() => {globalThis.fixture.holdAdd=true;});
  await page.getByTestId('search-key-save').click();
  await expect.poll(() => app.evaluate(() => globalThis.fixture.release !== null)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('search-key-editor-panel')).toBeVisible();
  assert.equal(await page.getByTestId('search-key-save').isDisabled(),true);
  await app.evaluate(() => {globalThis.fixture.holdAdd=false;globalThis.fixture.release();globalThis.fixture.release=null;});
  await page.getByTestId('search-key-editor-panel').waitFor({state:'detached'});
  await expect(rows()).toHaveCount(2);
  await page.getByTestId('search-tavily-add').click();
  assert.equal(await page.getByTestId('search-key-plaintext').inputValue(),'');
  await page.keyboard.press('Escape');
  await page.getByTestId('search-key-editor-panel').waitFor({state:'detached'});
});

test('single-key providers store disabled replacements and policy conflicts preserve unsaved values', async () => {
  await addKey('openalex','Application','fixture-openalex-one');
  await addKey('openalex','Replacement','fixture-openalex-two');
  const academic = page.getByTestId('search-openalex-credential');
  await expect(academic).toHaveCount(2);
  await expect(academic.last()).toContainText('已停用');
  await academic.last().getByRole('button',{name:'启用',exact:true}).click();
  await expect(page.getByTestId('search-feedback')).toHaveAttribute('role','alert');
  const settings = await page.evaluate(async () => (await window.roc.search.getSettings()).data.config);
  assert.equal(settings.providers.openalex.credentials.filter(key=>key.enabled).length,1);
  await page.getByTestId('search-tavily-budget').fill('700');
  await page.getByTestId('search-tavily-budget').blur();
  await page.evaluate(async () => {
    const {data} = await window.roc.search.getSettings();
    await window.roc.search.saveSettings({revision:data.config.revision,providers:{firecrawl:{priority:21}}});
  });
  await page.getByTestId('search-tavily-save').click();
  await expect(page.getByTestId('search-feedback')).toHaveAttribute('role','alert');
  assert.equal(await page.getByTestId('search-tavily-budget').inputValue(),'700');
  await page.getByTestId('settings-section-rag').click();
  await page.getByTestId('settings-editor-discard-panel').waitFor();
  await page.getByTestId('settings-editor-discard-cancel').click();
  assert.equal(await page.getByTestId('search-tavily-budget').inputValue(),'700');
  await page.getByTestId('search-tavily-discard').click();
  await page.getByTestId('search-refresh').click();
  await expect(page.getByTestId('search-refresh')).toBeEnabled();
  assert.equal(await page.getByTestId('search-tavily-budget').inputValue(),'800');
});

test('populated native window supports disclosure keyboard reversals, focus and reduced motion without overflow', async () => {
  for (const theme of ['light','dark']) {
    await app.evaluate(({nativeTheme},theme)=>{nativeTheme.themeSource=theme;},theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
    for (const width of [880,1100]) {
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setSize(width,640),width);
      await page.waitForFunction(width=>innerWidth===width,width);
      await page.emulateMedia({reducedMotion:'reduce'});
      const summary=page.getByTestId('search-tavily-summary');
      await summary.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await openProvider('tavily');
      assert.equal(await page.getByTestId('settings-section-search-body').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      await page.getByTestId('search-tavily-add').click();
      await page.getByTestId('search-key-label').fill('键盘输入');
      await page.keyboard.press('Escape');
      await page.getByTestId('search-key-discard-cancel').click();
      await page.getByTestId('search-key-discard-panel').waitFor({state:'detached'});
      assert.equal(await page.getByTestId('search-key-label').inputValue(),'键盘输入');
      await settleMotion();
      if(artifacts) await page.screenshot({path:join(artifacts,`search-key-${theme}-${width}.png`)});
      await page.keyboard.press('Escape');
      await page.getByTestId('search-key-discard-confirm').click();
      await page.getByTestId('search-key-editor-panel').waitFor({state:'detached'});
      await settleMotion();
      if(artifacts) await page.screenshot({path:join(artifacts,`search-populated-${theme}-${width}.png`)});
    }
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].blur());
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].focus());
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-modal-panel').waitFor({state:'detached'});
  await page.getByTestId('open-settings').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('search-tavily-summary').waitFor();
  await openProvider('tavily');
  await expect(rows()).toHaveCount(2);
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('fixture-')),false);
});

async function settleMotion() {
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}
