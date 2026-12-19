import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';
import { buildViteRenderer } from './fixtures/build-vite-renderer.mjs';
import { choiceByLabel, chooseOption } from './fixtures/choose-option.mjs';

let directory, workspace, artifactDirectory, app, page;
const errors = [];
const receipts = [];
const clipSource = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-file-tree-delete-'));
  workspace = join(directory, 'workspace');
  artifactDirectory = process.env.ROC_UI_AUDIT_DIR ?? join(directory, 'screenshots');
  await mkdir(join(workspace, 'nested'), { recursive: true });
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(join(workspace, 'notes.md'), 'Research notes to preserve in the recovery snapshot.');
  await writeFile(join(workspace, 'nested', 'result.txt'), 'Nested result');
  await build({ stdin: { contents: `
    export {FileService} from './src/main/services/file-service';
    export {WorkspaceService} from './src/main/services/workspace-service';
    export {executeIpcRequest} from './src/main/ipc/ipc-common';
    export {pluginCapabilityMappings} from './src/shared/ipc-generated';
    export {bindNativeContextMenu} from './src/main/native-context-menu';
  `, resolveDir: process.cwd() }, outfile: join(directory, 'services.cjs'), bundle: true,
  platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent' });
  await buildViteRenderer({ directory, style: 'html,body,#root{height:100%;margin:0}body{background:var(--bg);color:var(--ink);font-family:-apple-system,sans-serif}', script: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion, domMax, MotionConfig} from 'motion/react';
    import {FileSidebarPanel} from './src/renderer/canvas/files/FileSidebarPanel';
    import {LatexPanel} from './src/renderer/latex/LatexPanel';
    import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
    import {WindowChrome} from './src/renderer/shell/WindowChrome';
    const client = {api: window.roc};
    const workspace = ${JSON.stringify(workspace)};
    window.deleted = [];
    window.gitOpened = 0;
    function Harness({writable, writing, initialFile}) {
      const [selected, setSelected] = useState(writing ? initialFile : 'notes.md');
      window.selected = selected;
      return <main style={{display:'flex',flexDirection:'column',height:'100%'}}>
        <WindowChrome projectName="文件删除验证" projectId="delete-test" projects={[]}
          onOpenProject={()=>{}} onBackToPortal={()=>{}} onOpenSearch={()=>{}}
          sidebarCollapsed={false} onToggleSidebar={()=>{}} assistantOpen={false}
          onToggleAssistant={()=>{}} assistantRunning={false} onOpenGit={()=>window.gitOpened++}
          onOpenManagement={()=>{}} branchLabel="main" gitChangeCount={2}
          layoutPreset="research" onChangePreset={()=>{}} />
        <div style={{display:'flex',flex:1,minHeight:0}}>
          <div style={{width:260,flexShrink:0}}>
            <FileSidebarPanel client={client} workspacePathKey={workspace} projectId="delete-test"
              writable={writable} openFile={selected} onOpenFile={setSelected}
              onFileDeleted={path=>{window.deleted.push(path);if(selected===path||selected?.startsWith(path+'/'))setSelected(null);}} />
          </div>
          {writing ? <WorkspaceScopeProvider value={{client,projectId:'delete-test',workspacePath:workspace,
            writable,workspaceStatus:'bound',workspaceError:null,openFile:selected,rebindWorkspace:()=>{}}}>
            <div style={{flex:1,minWidth:0}}><LatexPanel /></div>
          </WorkspaceScopeProvider> : null}
        </div>
      </main>;
    }
    const root = createRoot(document.getElementById('root'));
    let key = 0;
    window.mount = (writable = true, writing = false, initialFile = 'main.tex') => flushSync(() => root.render(
      <MotionConfig reducedMotion="always"><LazyMotion features={domMax} strict>
        <Harness key={++key} writable={writable} writing={writing} initialFile={initialFile} />
      </LazyMotion></MotionConfig>
    ));
    window.mount();
  ` });
  await writeFile(join(directory, 'main.cjs'), `
    const {app, BrowserWindow, ipcMain} = require('electron');
    const {FileService, WorkspaceService, executeIpcRequest, pluginCapabilityMappings, bindNativeContextMenu} = require('./services.cjs');
    const workspacePath = ${JSON.stringify(workspace)};
    const workspace = Object.create(WorkspaceService.prototype);
    workspace.requireWorkspace = () => ({path: workspacePath, id: 'delete-test'});
    global.menuCalls = [];
    ipcMain.handle('roc:window:show-context-menu', (event, ...args) => executeIpcRequest('roc:window:show-context-menu', event, args,
      async (_event, request) => {
        global.menuCalls.push(request);
        return {ok: true, data: await new Promise(resolve => global.finishMenu = choice => { global.finishMenu = null; resolve(choice); })};
      }));
    global.deleteCalls = [];
    global.snapshots = [];
    const service = new FileService({tasksDir: ${JSON.stringify(join(directory, 'tasks'))}},
      {db: {prepare: () => ({run: (...args) => global.snapshots.push(args)})}}, workspace);
    global.fileService = service;
    const handlers = {
      'files.listTree': request => service.listTree(request),
      'files.preview': request => service.readPreview(request),
      'files.delete': async request => {
        global.deleteCalls.push(request);
        if (global.failDelete) throw new Error('Simulated delete failure');
        if (global.deferDelete) await new Promise(resolve => {global.finishDelete = resolve;});
        if (request.trashDirectoryInWorkspace) {
          return service.trashDirectory(request.relativePath, request.trashDirectoryInWorkspace, path => {
            if (global.failTrash) throw new Error('Trash unavailable');
            return require('node:fs/promises').rename(path, global.writingTrash ?? workspacePath + '-trash');
          });
        }
        return service.deleteFile(request.relativePath);
      }
    };
    for (const mapping of pluginCapabilityMappings) {
      if (!handlers[mapping.capabilityName]) continue;
      ipcMain.handle(mapping.channel, (event, ...args) => executeIpcRequest(mapping.channel, event, args,
        async (_event, request) => ({ok: true, data: await handlers[mapping.capabilityName](request)})));
    }
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => {
      const window = new BrowserWindow({show: false, width: 1100, height: 800,
        webPreferences: {preload: ${JSON.stringify(resolve('dist/preload/index.cjs'))}, contextIsolation: true}});
      bindNativeContextMenu(window.webContents);
      window.loadFile(${JSON.stringify(join(directory, 'index.html'))});
    });
  `);
  app = await _electron.launch({ executablePath: electronPath, args: [join(directory, 'main.cjs')] });
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('file-tree-row-notes.md').waitFor();
});

after(async () => {
  if (artifactDirectory) await writeFile(join(artifactDirectory, 'file-delete-clip-receipts.json'), JSON.stringify(receipts, null, 2));
  try { await app?.close(); } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  assert.deepEqual(errors, []);
});

async function chooseFileMenu(id, label = '删除文件…') {
  await expect.poll(() => app.evaluate(() => typeof global.finishMenu)).toBe('function');
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  const menu = await app.evaluate(() => global.menuCalls.at(-1));
  assert.deepEqual(menu.items, [{id: 'delete', label}]);
  assert.ok(Number.isInteger(menu.x) && Number.isInteger(menu.y), 'the menu has a window-relative anchor');
  await app.evaluate((_electron, value) => global.finishMenu(value), id);
}

test('native file menu cancellation preserves focus and does not open a preview or delete', async () => {
  await page.getByTestId('file-tree-row-notes.md').click({button: 'right'});
  await chooseFileMenu(null);
  await expect(page.getByTestId('file-tree-scroll')).toBeFocused();
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  assert.deepEqual(await app.evaluate(() => global.deleteCalls), []);
});

test('context action opens confirmation without preview or deletion and cancel restores tree focus', async () => {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await page.getByTestId('file-tree-row-notes.md').click({ button: 'right' });
    await chooseFileMenu('delete');
    await expect(page.getByTestId('file-delete-confirm-panel')).toBeVisible();
    await expect(page.getByTestId('file-delete-confirm-message')).toContainText('notes.md');
    await expect(page.getByTestId('file-delete-confirm-cancel')).toBeFocused();
    assert.equal(await page.getByTestId('file-preview-modal-panel').count(), 0);
    assert.deepEqual(await app.evaluate(() => global.deleteCalls), []);
    const audit = await page.evaluate(source => new Function(`return (${source})`)()({viewport: true}), clipSource);
    receipts.push({theme, audit});
    assert.equal(audit.cut, 0);
    await page.screenshot({ path: join(artifactDirectory, `file-delete-${theme}.png`) });
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('file-delete-confirm-confirm')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
    await expect(page.getByTestId('file-tree-scroll')).toBeFocused();
  }
});

test('keyboard deletion reports failure, blocks repeat submission, saves recovery and refreshes tree', async () => {
  await app.evaluate(() => { global.failDelete = true; });
  await page.keyboard.press('Shift+F10');
  await chooseFileMenu('delete');
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByRole('alert')).toContainText('Roc 内部错误，已记录到本地日志。');
  await access(join(workspace, 'notes.md'));
  await app.evaluate(() => { global.failDelete = false; global.deferDelete = true; });
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByTestId('file-delete-confirm-confirm')).toBeDisabled();
  await expect(page.getByTestId('file-delete-confirm-cancel')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('file-delete-confirm-panel')).toBeVisible();
  await expect.poll(() => app.evaluate(() => typeof global.finishDelete)).toBe('function');
  await app.evaluate(() => { global.deferDelete = false; global.finishDelete(); });
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  await expect(page.getByTestId('file-tree-row-notes.md')).toHaveCount(0);
  await assert.rejects(access(join(workspace, 'notes.md')), {code: 'ENOENT'});
  const snapshots = await app.evaluate(() => global.snapshots);
  assert.equal(snapshots.length, 1);
  assert.equal(await readFile(snapshots[0][2], 'utf8'), 'Research notes to preserve in the recovery snapshot.');
  assert.deepEqual(await page.evaluate(() => ({deleted: window.deleted, selected: window.selected})),
    {deleted: ['notes.md'], selected: null});
  assert.equal((await app.evaluate(() => global.deleteCalls)).length, 2);
});

test('nested file deletes refresh expanded directories; read-only files and directories have no deletion action', async () => {
  const before = await app.evaluate(() => global.menuCalls.length);
  await page.evaluate(() => window.mount(false));
  await page.getByTestId('file-tree-row-nested').click();
  await page.getByTestId('file-tree-row-nested/result.txt').click({button: 'right'});
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  await page.getByTestId('file-tree-scroll').focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Meta+Backspace');
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  await page.getByTestId('file-tree-row-nested').click({button: 'right'});
  assert.equal(await app.evaluate(() => global.menuCalls.length), before);
  await page.evaluate(() => window.mount());
  await page.getByTestId('file-tree-row-nested').click({button: 'right'});
  await chooseFileMenu('delete', '删除目录…');
  await expect(page.getByTestId('file-delete-confirm-panel')).toContainText('所有文件和子目录');
  await page.keyboard.press('Escape');
  await access(join(workspace, 'nested', 'result.txt'));
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  await page.getByTestId('file-tree-row-nested/result.txt').click({button: 'right'});
  await chooseFileMenu('delete');
  assert.equal(await app.evaluate(() => global.menuCalls.length), before + 2);
  await expect(page.getByTestId('file-delete-confirm-message')).toContainText('nested/result.txt');
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByTestId('file-tree-row-nested/result.txt')).toHaveCount(0);
  await expect(page.getByTestId('file-tree-row-nested')).toBeVisible();
  await assert.rejects(access(join(workspace, 'nested', 'result.txt')), {code: 'ENOENT'});
});

test('manual deletion rejects the root, changed workspaces and directory aliases', async () => {
  await symlink(workspace, join(workspace, 'alias'), 'dir');
  const result = await app.evaluate(async (_electron, root) => {
    const moved = [];
    const move = async path => { moved.push(path); };
    const requests = [['.', root], ['nested/..', root], ['nested', 'stale'], ['alias', root], ['alias/nested', root]];
    const outcomes = await Promise.allSettled(requests.map(([path, workspacePath]) =>
      global.fileService.trashDirectory(path, workspacePath, move)));
    return { moved, statuses: outcomes.map(outcome => outcome.status) };
  }, workspace);
  assert.deepEqual(result, { moved: [], statuses: Array(5).fill('rejected') });
  await rm(join(workspace, 'alias'));
});

test('directory shortcut moves the entire subtree to trash only after confirmation and allows retry', async () => {
  await mkdir(join(workspace, 'nested', 'child'));
  await writeFile(join(workspace, 'nested', 'child', 'draft.md'), 'draft');
  await page.getByTestId('file-tree-row-nested').click();
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('file-delete-confirm-message')).toContainText('「nested」');
  await app.evaluate(() => { global.failTrash = true; });
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByRole('alert')).toContainText('无法将目录移到系统废纸篓');
  await access(join(workspace, 'nested', 'child', 'draft.md'));
  await app.evaluate(() => { global.failTrash = false; });
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByTestId('file-tree-row-nested')).toHaveCount(0);
  await assert.rejects(access(join(workspace, 'nested')), {code: 'ENOENT'});
  assert.equal(await readFile(join(`${workspace}-trash`, 'child', 'draft.md'), 'utf8'), 'draft');
  assert.equal(await page.evaluate(() => window.deleted.at(-1)), 'nested');
});

test('deleting the open manuscript refreshes the writing editor and compile candidates', async () => {
  await writeFile(join(workspace, 'main.tex'), 'Manuscript that will be deleted.');
  await page.evaluate(() => window.mount(true, true));
  await expect(page.getByTestId('production-latex-content')).toHaveText('Manuscript that will be deleted.');
  await page.getByTestId('file-tree-row-main.tex').click({button: 'right'});
  await chooseFileMenu('delete');
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByTestId('file-tree-row-main.tex')).toHaveCount(0);
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  await assert.rejects(access(join(workspace, 'main.tex')), {code: 'ENOENT'});
  await expect(page.getByTestId('production-latex-file-main.tex')).toHaveCount(0);
  await expect(page.getByTestId('production-latex-editor')).toHaveCount(0);
  await expect(page.getByTestId('production-latex-content')).toHaveCount(0);
  await expect(page.getByTestId('writing-compile')).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.screenshot({path: join(artifactDirectory, 'deleted-main-tex.png')});
  await page.evaluate(() => window.mount());
});

test('deleting a dirty manuscript preserves its draft until the user discards it', async () => {
  await writeFile(join(workspace, 'main.tex'), 'Saved manuscript.');
  await page.evaluate(() => window.mount(true, true));
  const editor = page.getByTestId('production-latex-content');
  await expect(editor).toHaveText('Saved manuscript.');
  await editor.fill('Unsaved manuscript to preserve.');
  await page.getByTestId('file-tree-row-main.tex').click({button: 'right'});
  await chooseFileMenu('delete');
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByTestId('file-tree-row-main.tex')).toHaveCount(0);
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  const guard = page.getByTestId('latex-unsaved');
  await expect(guard).toBeVisible();
  await expect(editor).toHaveText('Unsaved manuscript to preserve.');
  await expect(page.getByTestId('production-latex-file-main.tex')).toHaveCount(0);
  await expect(page.getByTestId('writing-compile')).toBeDisabled();
  await page.screenshot({path: join(artifactDirectory, 'deleted-dirty-main-tex.png')});
  await guard.getByRole('button', {name: '放弃修改', exact: true}).click();
  await expect(page.getByTestId('production-latex-editor')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await assert.rejects(access(join(workspace, 'main.tex')), {code: 'ENOENT'});
  await page.evaluate(() => window.mount());
});

test('deleting a manuscript directory removes remembered compile files but keeps unrelated drafts', async () => {
  await mkdir(join(workspace, 'draft'), {recursive: true});
  await writeFile(join(workspace, 'draft', 'main.tex'), 'Nested manuscript.');
  await writeFile(join(workspace, 'references.bib'), 'Saved references.');
  await app.evaluate((_electron, path) => {global.writingTrash = path;}, join(directory, 'writing-trash'));
  await page.evaluate(() => window.mount(true, true, 'draft/main.tex'));
  const editor = page.getByTestId('production-latex-content');
  await expect(editor).toHaveText('Nested manuscript.');
  await chooseOption(choiceByLabel(page, '选择文稿文件'), 'references.bib');
  await expect(editor).toHaveText('Saved references.');
  await editor.fill('Unsaved references to keep.');
  await page.getByTestId('file-tree-row-draft').click({button: 'right'});
  await chooseFileMenu('delete', '删除目录…');
  await page.getByTestId('file-delete-confirm-confirm').click();
  await expect(page.getByTestId('file-tree-row-draft')).toHaveCount(0);
  await expect(page.getByTestId('file-delete-confirm-panel')).toHaveCount(0);
  await expect(page.getByTestId('production-latex-file-draft/main.tex')).toHaveCount(0);
  await expect(page.getByTestId('writing-compile')).toBeDisabled();
  await expect(editor).toHaveText('Unsaved references to keep.');
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('未保存');
  await expect(page.getByTestId('latex-unsaved')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  assert.equal(await readFile(join(directory, 'writing-trash', 'main.tex'), 'utf8'), 'Nested manuscript.');
  await page.screenshot({path: join(artifactDirectory, 'deleted-manuscript-directory.png')});
  await app.evaluate(() => {global.writingTrash = null;});
  await page.evaluate(() => window.mount());
});

test('Git button stays borderless, keyboard accessible and functional in both themes', async () => {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    const button = page.getByTestId('titlebar-git');
    await button.focus();
    assert.equal(await button.evaluate(element => getComputedStyle(element).borderTopWidth), '0px');
    await page.keyboard.press('Enter');
    await button.hover();
    await page.screenshot({path: join(artifactDirectory, `git-borderless-${theme}.png`)});
  }
  assert.equal(await page.evaluate(() => window.gitOpened), 2);
});
