import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import electronPath from 'electron';
import {_electron, expect} from '@playwright/test';
import {buildViteRenderer} from '../../../tests/renderer/fixtures/build-vite-renderer.mjs';

const source = resolve(process.argv[2]);
const directory = resolve(process.argv[3]);
assert.equal(JSON.parse(readFileSync(join(source, 'result.json'), 'utf8')).status, 'passed');
assert.ok(!existsSync(join(directory, 'result.json')));
mkdirSync(directory, {recursive: true});
const api = await import(pathToFileURL(join(source, 'api.mjs')).href);
const workspace = join(directory, 'workspace'); mkdirSync(workspace, {recursive: true});
const paths = new api.RocPaths(join(directory, 'settings')); paths.ensureTree();
const configService = new api.ConfigService(paths); configService.initialize();
const hookTrustService = new api.HookTrustService(paths);
const hookConfigService = new api.HookConfigService(paths, hookTrustService);
const selfConfigService = new api.SelfConfigService({paths, configService, hookConfigService, hookTrustService,
  commandRunner: new api.HookCommandRunner()});
const confirmations = [], calls = [], errors = [], checks = [];
let approve = false;
const confirm = async request => {confirmations.push(request); return {confirmed: approve, response: approve ? 0 : 1};};
const handlers = new Map();
api.registerSettingsIpc((channel, handler) => handlers.set(channel, handler), configService, {}, {}, {}, {},
  {hookConfigService, hookTrustService}, {selfConfigService, confirm});
const plugin = api.createRuntimeToolsPlugin({rootDir: join(directory, 'runtime'), workspacePath: workspace,
  confirmShellRequest: confirm, searchPlatform: {registerAcademicSearch() {}}});
await plugin.initialize({capabilities: {register(_id, descriptor, handler) {
  if (['shell.executeConfirmed', 'shell.cancelConfirmed'].includes(descriptor.name)) handlers.set(api.ipcChannels[descriptor.name === 'shell.executeConfirmed' ? 'shellExecuteConfirmed' : 'shellCancelConfirmed'],
    async (_event, input) => ({ok: true, data: descriptor.outputSchema.parse(await handler(descriptor.inputSchema.parse(input)))}));
}}});
const hookTarget = join(paths.root, 'ui-hook-result.txt');
await hookConfigService.saveConfig({schemaVersion: 1, hooks: {SessionStart: [{hooks: [{type: 'command',
  command: `printf ui-hook-approved > '${hookTarget}'; printf '{"action":"continue"}'`, timeoutSeconds: 2, enabled: true, failureMode: 'continue'}]}]}});
const snapshot = await hookConfigService.loadConfigSnapshot();
await buildViteRenderer({directory, style: 'html,body,#root{height:100%;margin:0} body{background:var(--bg);color:var(--ink)}', script: `
  import React,{useState} from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
  import {MotionConfig,LazyMotion,domMax} from 'motion/react';
  import {HostCommandBar} from './src/renderer/canvas/terminal/HostCommandBar';
  import {HooksSection} from './src/renderer/settings/sections/HooksSection';
  const client={api:{shell:{executeConfirmed:input=>window.fromMain('shellExecuteConfirmed',input),cancelConfirmed:input=>window.fromMain('shellCancelConfirmed',input)},
    settings:{inspect:()=>window.fromMain('settingsInspect'),dryRunHook:input=>window.fromMain('settingsDryRunHook',input)}}};
  function Harness({mode,snapshot}) {
    const [draft,setDraft]=useState({hooks:snapshot.config}),[dirty,setDirty]=useState(false);
    window.setDirty=value=>flushSync(()=>setDirty(value));
    const store={client,draft,snapshot:{hooks:snapshot},dirtySections:new Set(dirty?['hooks']:[]),save:{pending:false},
      update:mutator=>setDraft(current=>{const next=structuredClone(current);mutator(next);setDirty(true);return next;}),reload:()=>{}};
    return <main style={{padding:24}}>{mode==='terminal'?<HostCommandBar client={client} workspacePath=${JSON.stringify(workspace)}/>:<HooksSection store={store}/>}</main>;
  }
  const root=createRoot(document.getElementById('root'));let generation=0;
  window.mount=(mode,snapshot)=>flushSync(()=>root.render(<MotionConfig reducedMotion="always"><LazyMotion features={domMax} strict>
    <Harness key={++generation} mode={mode} snapshot={snapshot}/></LazyMotion></MotionConfig>));
`});
writeFileSync(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
  app.setPath('userData',${JSON.stringify(join(directory, 'electron-data'))});
  app.whenReady().then(()=>new BrowserWindow({show:false,width:1000,height:800}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
let app;
try {
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  const page = await app.firstWindow(); page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.exposeFunction('fromMain', async (method, input) => {
    calls.push({method, input});
    const channel = api.ipcChannels[method];
    assert.ok(handlers.has(channel));
    return api.executeIpcRequest(channel, {}, input === undefined ? [] : [input], handlers.get(channel));
  });
  await page.waitForFunction(() => typeof window.mount === 'function');
  await page.evaluate(snapshot => window.mount('terminal', snapshot), snapshot);
  const command = "printf ui-approved > ui-command.txt; printf ui-output";
  const target = join(workspace, 'ui-command.txt');
  await page.getByTestId('host-command-input').fill(command);
  await page.getByTestId('host-command-run').click();
  await expect(page.getByTestId('host-command-status')).toContainText('已取消');
  assert.equal(existsSync(target), false);
  assert.equal(await page.getByTestId('host-command-input').inputValue(), command);
  await page.screenshot({path: join(directory, 'command-declined.png')});
  checks.push('terminal-decline-retains-draft-no-command');
  approve = true;
  await page.getByTestId('host-command-run').click();
  await expect(page.getByTestId('host-command-output')).toContainText('ui-output');
  assert.equal(readFileSync(target, 'utf8'), 'ui-approved');
  await expect(page.getByTestId('host-command-status')).toContainText('退出码：0');
  await page.screenshot({path: join(directory, 'command-completed.png')});
  checks.push('terminal-native-approval-real-output');
  await page.getByTestId('host-command-input').fill('printf ui-failure >&2; exit 7');
  await page.getByTestId('host-command-run').click();
  await expect(page.getByTestId('host-command-status')).toContainText('退出码：7');
  await expect(page.getByTestId('host-command-output')).toContainText('ui-failure');
  assert.equal(confirmations.length, 3);
  checks.push('terminal-failure-does-not-automatically-retry');
  await page.getByTestId('host-command-input').fill('printf ui-started > ui-running.txt; exec sleep 30');
  await page.getByTestId('host-command-run').click();
  await expect.poll(() => existsSync(join(workspace, 'ui-running.txt'))).toBe(true);
  await expect(page.getByTestId('host-command-input')).toBeDisabled();
  await page.getByTestId('host-command-stop').click();
  await expect(page.getByTestId('host-command-status')).toContainText('已请求停止');
  await expect(page.getByTestId('host-command-input')).toBeEnabled();
  assert.equal(confirmations.length, 4);
  await page.screenshot({path: join(directory, 'command-stopped.png')});
  checks.push('terminal-long-command-real-stop-no-retry');
  await page.evaluate(snapshot => window.mount('hooks', snapshot), snapshot);
  await page.getByTestId('settings-hooks-inspect').click();
  await expect(page.getByTestId('settings-hooks-report')).toContainText('describe');
  checks.push('settings-inspection-reachable');
  const hookButton = page.getByTestId(`settings-hook-dry-run-${snapshot.handlers[0].id}`);
  await page.evaluate(() => window.setDirty(true));
  await expect(hookButton).toBeDisabled();
  await page.evaluate(() => window.setDirty(false));
  approve = false;
  await hookButton.click();
  await expect(page.getByTestId('settings-hooks-report')).toContainText('declined');
  assert.equal(existsSync(hookTarget), false);
  approve = true;
  await hookButton.click();
  await expect(page.getByTestId('settings-hooks-report')).toContainText('completed');
  assert.equal(readFileSync(hookTarget, 'utf8'), 'ui-hook-approved');
  assert.equal((await hookConfigService.loadConfigSnapshot()).handlers[0].trustState, snapshot.handlers[0].trustState);
  await page.screenshot({path: join(directory, 'hooks-completed.png')});
  checks.push('saved-hook-dry-run-decline-approve-and-trust-retained');
  await page.setViewportSize({width: 420, height: 800});
  await page.evaluate(snapshot => {document.documentElement.dataset.theme='dark';window.mount('terminal',snapshot);}, snapshot);
  await page.getByTestId('host-command-input').fill('printf compact');
  await page.screenshot({path: join(directory, 'terminal-compact-dark.png')});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  checks.push('compact-dark-no-horizontal-overflow-and-no-renderer-errors');
  writeFileSync(join(directory, 'result.json'), JSON.stringify({status:'passed',checks,cwd:process.cwd(),
    command:`node evaluation/tasks/tool-exposure/check-v2-host-ui.mjs ${process.argv.slice(2).join(' ')}`,
    limitations:['真实 Electron 组件与生产 IPC schema/服务；系统对话框使用审批回调，未声称自动点击原生弹窗。']},null,2));
  console.log(JSON.stringify({status:'passed',checks:checks.length,directory}));
} finally {
  writeFileSync(join(directory, 'calls.json'),JSON.stringify(calls,null,2));
  writeFileSync(join(directory, 'confirmations.json'),JSON.stringify(confirmations,null,2));
  writeFileSync(join(directory, 'renderer-errors.json'),JSON.stringify(errors,null,2));
  await app?.close();
}
