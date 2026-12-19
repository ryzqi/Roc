import {choiceByLabel, chooseOption} from './fixtures/choose-option.mjs';
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {build} from 'esbuild';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {recordActivations} from './fixtures/ux-baseline.mjs';

let directory, app, page;
const errors = [];
const clipSource = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
const markdown = '# Research notes\n\nEnergy is $E=mc^2$.\n\n## Findings\n\nA readable document with a live equation.';
const formula = String.raw`\[\frac{a}{b}=c^2\]`;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-authoring-tools-'));
  await buildViteRenderer({directory, style: 'html,body,#root{height:100%;margin:0}#root{overflow:hidden}', script: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {EditorView} from '@codemirror/view';
    import {LazyMotion, domMax, MotionConfig} from 'motion/react';
    import {LatexPanel} from './src/renderer/latex/LatexPanel';
    import {FilePreview} from './src/renderer/canvas/files/FilePreview';
    import {GitPanel} from './src/renderer/canvas/git/GitPanel';
    import {TerminalSessionView} from './src/renderer/canvas/terminal/TerminalView';
    import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
    import {requestNavigation} from './src/renderer/app/navigation-guard';
    import {installWindowLeaveGuard} from './src/renderer/app/window-leave';
    import {useFileTree} from './src/renderer/workspace/use-file-tree';
    import {ViewActivity} from './src/renderer/shared/view-activity';
    const ok = data => ({ok: true, data});
    window.readManuscript=()=>EditorView.findFromDOM(document.querySelector('.authoring-source .cm-content'))?.state.doc.toString();
    const contents = {'main.tex': ${JSON.stringify(formula)}, 'notes.md': ${JSON.stringify(markdown)}, 'chapters/intro.tex':'Introduction',
      'papers/draft/main.tex':'Deep manuscript', 'papers/draft/refs.bib':'Deep references'};
    window.setWorkspaceFile=(path,content)=>{if(content===null)delete contents[path];else contents[path]=content;};
    window.replaceWorkspaceFiles=files=>{const previous={...contents};for(const path of Object.keys(contents))delete contents[path];Object.assign(contents,files);return previous;};
    const snapshot = {id: 'terminal-fixture', cwd: '/synthetic', shell: '/bin/zsh', status: 'ready', exitCode: null};
    window.writes = []; window.inlineCommands = []; window.terminalCreates = []; window.terminalInputs = []; window.terminalCloses = []; window.terminalDetaches = []; window.terminalAttaches = [];
    let terminalOutput='', terminalSequence=0, terminalLease=0, outputListener=null, exitListener=null;
    window.emitOutput=event=>{const startSequence=terminalSequence;terminalOutput+=event.data;terminalSequence+=event.data.length;outputListener?.({...event,attachmentId:String(terminalLease),startSequence,sequence:terminalSequence});};
    window.emitExit=event=>exitListener?.({...event,attachmentId:String(terminalLease)});
    window.addEventListener('roc:inline-selection-command', event => window.inlineCommands.push(event.detail));
    window.compiles = []; window.exports = []; window.pdfRequests = []; window.compileMode = 'ready'; window.exportPath = null;
    window.fileListMode = 'ready'; window.fileScans = 0; window.fileReads=[]; window.includeNested=false;
    window.deepOnly=false;window.initialOpenFile=null;window.writingWritable=true;window.navigationCalls=[];
    const workspaceListeners=new Set();
    const polishListeners=new Set();window.polishStarts=[];window.polishMode='pending';window.polishAccepted=[];
    window.emitPolish=(message,kind='run_completed',runId=window.polishReceipt?.runId)=>{
      const event={type:kind,runId,threadId:window.polishReceipt.threadId,
        assistantMessage:'Read-only reference checked. '+message,validatedResponse:message,message:'Provider unavailable'};
      for(const listener of polishListeners)listener(event);
    };
    window.polishListenerCount=()=>polishListeners.size;
    window.emitWorkspace=relativePath=>{for(const listener of workspaceListeners)listener({workspacePath:'/synthetic',relativePath,eventType:'change'});};
    const client = {api: {
      workspace: {getCurrent:async()=>ok({path:'/synthetic'}),onChanged: listener => {workspaceListeners.add(listener);return()=>workspaceListeners.delete(listener);}},
      chat:{
        onRunEvent:listener=>{polishListeners.add(listener);return()=>polishListeners.delete(listener);},
        startRun:async request=>{window.polishStarts.push(request);
          if(window.polishMode==='error')return {ok:false,error:{message:'Model not configured'}};
          window.polishReceipt={runId:'polish-'+window.polishStarts.length,threadId:'polish-thread-'+window.polishStarts.length,mode:request.mode};
          return ok(window.polishReceipt);},
        replayRunEvents:async request=>ok({kind:'events',runId:request.runId,events:[]})
      },
      files: {
        listTree: async ({relativePath}) => {window.fileScans++;window.fileReads.push(relativePath);
          const paths=Object.keys(contents).filter(name=>window.deepOnly?name.startsWith('papers/'):
            !name.includes('/')||(window.includeNested&&name.startsWith('chapters/')));
          const prefix=relativePath?relativePath+'/':'';
          const children=new Map();
          for(const path of paths){
            if(!path.startsWith(prefix))continue;
            const tail=path.slice(prefix.length),name=tail.split('/')[0],nested=tail.includes('/');
            children.set(name,{name,relativePath:prefix+name,type:nested?'directory':'file',size:nested?0:contents[path].length,updatedAt:'2026-11-12T00:00:00.000Z'});
          }
          return window.fileListMode === 'error' ? {ok:false,error:{message:'Scan unavailable'}} :
            ok({workspacePath:'/synthetic',relativePath, truncated: window.fileListMode === 'partial', entries: window.fileListMode === 'empty' ? [] : [...children.values()]});},
        preview: async ({relativePath}) => ok({relativePath, kind: 'text', content: contents[relativePath],
          sizeBytes: contents[relativePath].length, truncated: false, mediaType: 'text/plain'}),
        previewPdf: async request => {window.pdfRequests.push(request); return ok({relativePath: request.relativePath, resourceUrl: 'about:blank', sizeBytes: 1024});},
        writeText: async request => {window.writes.push(request);
          sessionStorage.setItem('lastWrite',request.content);
          if(window.deferWritingCreate&&request.source==='renderer:file-tree-new')await new Promise(resolve=>{window.finishWritingCreate=resolve;});
          contents[request.relativePath] = request.content;
          return ok({relativePath: request.relativePath, bytesWritten: request.content.length,
            recoveryPoint: {createdAt: '2026-11-12T00:00:00.000Z'}});}
      },
      research: {
        compileWorkspaceLatex: async request => {
          window.compiles.push({...request, content: contents[request.entryPath]});
          const result = {requestId: request.requestId, entryPath: request.entryPath, status: window.compileMode,
            outputPath: '.roc-build/latex/' + request.requestId + '.pdf', pdfHash: 'a'.repeat(64), diagnostics: []};
          if (window.compileMode === 'pending') return await new Promise(resolve => {window.finishCompile = () => resolve(ok({...result, status: 'cancelled', outputPath: null, pdfHash: null}));});
          if (window.compileMode === 'failed') return ok({...result, outputPath: null, pdfHash: null,
            diagnostics: [{severity: 'error', file: 'main.tex', line: 3, message: 'Undefined control sequence'}]});
          return ok(result);
        },
        cancelWorkspaceLatex: async () => ok({requested: true}),
        exportWorkspaceLatex: async request => {window.exports.push(request); return ok({path: window.exportPath});}
      },
      git: {
        status: async () => ok({branch: 'main', changedFiles: 1, changes: [{relativePath: 'notes.md', index: ' ', worktree: 'M'}]}),
        diffStat: async () => ok({stat: 'notes.md | 2 +-' }),
        listBranches: async () => ok({currentBranch: 'main', branches: [{name: 'main', current: true}]}),
        push: async () => ({ok: false, error: {message: 'Remote is unavailable'}}),
        fileDiff: async ({relativePath}) => ok({relativePath, patch: 'diff --git a/notes.md b/notes.md\\nindex 3367afd..3e75765 100644\\n--- a/notes.md\\n+++ b/notes.md\\n@@ -1 +1 @@\\n-old result\\n+new result\\n'})
      },
      rtk: {status: async () => ok({binaryPath: '/rtk', configPath: '/config', teeDir: '', resourceState: 'ready', enabledForAgentCommands: true})},
      terminal: {
        onOutput: callback => {outputListener = callback; return () => {outputListener = null;};},
        onExit: callback => {exitListener = callback; return () => {exitListener = null;};},
        createSession: async request => {window.terminalCreates.push(request); return ok({...snapshot, ...request});},
        attachSession: async request => {window.terminalAttaches.push(request);if(terminalLease===0)window.terminalCreates.push(request);
          return ok({session:{...snapshot,...request},attachmentId:String(++terminalLease),
            replay:{startSequence:0,sequence:terminalSequence,data:terminalOutput,truncated:!!window.replayTruncated}});},
        detachSession: async request => {window.terminalDetaches.push(request);return ok({closed:true});},
        resize: async request => ok({...snapshot, ...request}),
        writeInput: async request => {window.terminalInputs.push(request); return ok(true);},
        closeSession: async request => {window.terminalCloses.push(request);
          window.emitExit({sessionId:request.sessionId,exitCode:0}); await Promise.resolve(); return ok(true);}
      }
    }};
    const scope = {client, projectId: 'fixture', workspacePath: '/synthetic', writable: true,
      workspaceStatus: 'bound', workspaceError: null, openFileInCanvas: () => {}, rebindWorkspace: () => {},
      adoptAcceptedRun:({receipt})=>window.polishAccepted.push(receipt)};
    const root = createRoot(document.getElementById('root'));
    function WritingFixture(){
      const tree=useFileTree(client,{workspacePathKey:'/synthetic',projectId:'fixture'});
      const [writerEpoch,setWriterEpoch]=useState(0);
      const [writingActive,setWritingActive]=useState(true);
      const [openFile,setOpenFile]=useState(window.initialOpenFile);
      const [writable,setWritable]=useState(window.writingWritable);
      window.setWritingWritable=value=>flushSync(()=>setWritable(value));
      window.setWritingOpenFile=path=>flushSync(()=>setOpenFile(path));
      window.navigateWriting=path=>requestNavigation({projectId:'fixture',view:'writing',openFile:path},()=>{
        window.navigationCalls.push(path);setOpenFile(path);
      });
      window.treeRows=tree.rows;window.expandDirectory=path=>tree.expandDirectories([path]);window.collapseDirectories=tree.collapseAll;
      window.remountWriting=()=>setWriterEpoch(value=>value+1);
      window.setWritingActive=setWritingActive;
      return <WorkspaceScopeProvider value={{...scope,openFile,writable}}><ViewActivity active={writingActive}>
        <div hidden={!writingActive} style={{height:'100%'}}><LatexPanel key={writerEpoch}/></div>
      </ViewActivity></WorkspaceScopeProvider>;
    }
    function TerminalFixture(){
      const [active,setActive]=useState(true);window.setTerminalActive=setActive;
      return <ViewActivity active={active}><div hidden={!active} style={{height:'100%'}}>
        <TerminalSessionView client={client} projectId="fixture" workspacePath="/synthetic" writable />
      </div></ViewActivity>;
    }
    function GitFixture(){
      const [writable,setWritable]=useState(true);
      window.setGitWritable=value=>flushSync(()=>setWritable(value));
      return <GitPanel client={client} workspacePath="/synthetic" writable={writable} layout="drawer" />;
    }
    let epoch = 0;
    window.unmount = () => flushSync(() => root.render(null));
    window.mount = mode => {
      window.unmount();
      const child = mode === 'latex' ? <WritingFixture /> : mode === 'file' ?
        <FilePreview client={client} projectId="fixture" workspacePath="/synthetic" relativePath="notes.md" writable /> :
        mode === 'git' ? <GitFixture /> :
        <TerminalFixture />;
      flushSync(() => root.render(<MotionConfig reducedMotion="always"><LazyMotion features={domMax} strict>
        <WorkspaceScopeProvider value={scope}><main key={++epoch} style={{height: '100%', minWidth: 0}}>{child}</main></WorkspaceScopeProvider>
      </LazyMotion></MotionConfig>));
    };
    window.mount('latex');
    if (window.roc) installWindowLeaveGuard(window.roc.window);
  `});
  await build({entryPoints:['src/main/window-leave.ts'], outfile:join(directory,'leave.cjs'),
    platform:'node',bundle:true,external:['electron'],format:'cjs',logLevel:'silent'});
  await writeFile(join(directory, 'main.cjs'), `
    const {app, BrowserWindow, ipcMain} = require('electron');
    const {WindowLeaveCoordinator} = require('./leave.cjs');
    const leave = new WindowLeaveCoordinator(app);
    ipcMain.handle('roc:window:leave-reply', (event,reply) => ({ok:true,data:leave.reply(BrowserWindow.fromWebContents(event.sender),reply)}));
    globalThis.openWriter = async () => {
      const writer = new BrowserWindow({show:false,width:1200,height:800,webPreferences:{preload:${JSON.stringify(join(process.cwd(),'dist/preload/index.cjs'))}}});
      leave.bind(writer);
      await writer.loadFile(${JSON.stringify(join(directory, 'index.html'))});
    };
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(globalThis.openWriter);
  `);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('production-latex-file-main.tex').waitFor();
});

after(async () => {
  try { await page?.evaluate(() => window.unmount()); await app?.close(); }
  finally { if (directory) await rm(directory, {recursive: true, force: true}); }
  assert.deepEqual(errors, []);
});

async function command(view, keyCode) {
  const window = await app.browserWindow(view);
  await window.evaluate(win => {win.show();win.focus();win.webContents.focus();});
  await window.evaluate((win,keyCode) => {
    for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({type,keyCode,modifiers:['meta']});
  }, keyCode);
}

async function audit() {
  const result = await page.evaluate(source => (0, eval)(source)({root: '#root', viewport: true}), clipSource);
  assert.equal(result.cut, 0, JSON.stringify(result.issues));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
}

async function selectFile(path) {
  const picker = choiceByLabel(page, '选择文稿文件');
  if (await picker.isVisible()) await chooseOption(picker, path);
  else await page.getByTestId('production-latex-file-' + path).click();
  await expect(page.getByTestId('production-latex-content')).toBeVisible();
}

test('partial empty and failed manuscript lists keep one scan action', async () => {
  try {
    for (const mode of ['partial', 'empty', 'error']) {
      await page.evaluate(mode => {window.fileListMode=mode;window.mount('latex');}, mode);
      if (mode === 'partial') await expect(page.getByText('部分文稿未列出',{exact:true}).first()).toBeVisible();
      else if (mode === 'empty') await expect(page.getByTestId('production-latex-empty').first()).toBeVisible();
      else await expect(page.getByRole('alert').first()).toContainText('Scan unavailable');
      const scan=page.getByRole('button',{name:/^(重新扫描|重试)$/});
      await expect(scan).toHaveCount(1);
      const before=await page.evaluate(()=>{window.fileListMode='ready';return window.fileScans;});
      await scan.focus();await page.keyboard.press('Enter');
      await expect(page.getByTestId('production-latex-file-main.tex')).toBeVisible();
      assert.equal(await page.evaluate(()=>window.fileScans),before+1);
    }
  } finally {
    await page.evaluate(()=>{window.fileListMode='ready';window.mount('latex');});
  }
});

test('empty writing creates through the focused file form at narrow widths without replacing existing files', async () => {
  await page.setViewportSize({width:620,height:640});
  const original=await page.evaluate(() => {const previous=window.replaceWorkspaceFiles({});window.mount('latex');return previous;});
  try {
    await page.getByTestId('production-latex-empty').getByRole('button',{name:'新建文稿'}).click();
    const browser=page.getByTestId('writing-file-browser');
    const name=browser.getByTestId('file-create-name');
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('main.tex');
    await audit();
    await page.evaluate(() => {window.deferWritingCreate=true;});
    await browser.getByTestId('file-create-submit').click();
    await expect(browser.getByTestId('writing-file-browser-close')).toBeDisabled();
    await expect(name).toBeDisabled();
    await page.waitForFunction(() => typeof window.finishWritingCreate==='function');
    await page.evaluate(() => {window.deferWritingCreate=false;window.finishWritingCreate();});
    await expect(browser).toBeHidden();
    await expect(page.getByTestId('file-preview-modal')).toHaveCount(0);
    const editor=page.getByTestId('production-latex-content');
    await expect(editor).toBeVisible();
    assert.deepEqual(await page.evaluate(() => {
      const write=window.writes.at(-1);return [write.relativePath,write.content,write.source];
    }), ['main.tex','','renderer:file-tree-new']);
    await expect(choiceByLabel(page,'选择文稿文件')).toHaveText('main.tex');
    await expect(page.getByTestId('writing-compile')).toBeEnabled();
    await editor.fill('Existing manuscript');
    await page.getByTestId('writing-new-file').click();
    await page.getByTestId('latex-unsaved').getByRole('button',{name: '继续编辑',exact:true}).click();
    await expect(editor).toHaveText('Existing manuscript');
    await expect(browser).toBeHidden();
    await page.getByTestId('production-latex-save').click();
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
    const writes=await page.evaluate(() => window.writes.length);
    await page.getByTestId('writing-new-file').click();
    await browser.getByTestId('file-create-submit').click();
    await expect(browser.getByTestId('file-create-error')).toContainText('已存在');
    assert.equal(await page.evaluate(() => window.writes.length),writes);
    await page.evaluate(() => window.setWritingWritable(false));
    await expect(browser.getByTestId('file-create-form')).toHaveCount(0);
    await expect(browser.getByTestId('file-create-open')).toHaveCount(0);
    await browser.getByTestId('writing-file-browser-close').click();
    await expect(page.getByTestId('writing-new-file')).toHaveCount(0);
    await expect(page.getByTestId('production-latex-save')).toHaveCount(0);
    await expect(editor).toHaveText('Existing manuscript');
    await expect(page.getByTestId('production-latex-readonly')).toBeVisible();
    await page.evaluate(() => {window.replaceWorkspaceFiles({});window.writingWritable=false;window.mount('latex');});
    await expect(page.getByTestId('production-latex-empty')).toBeVisible();
    await expect(page.getByRole('button',{name:'新建文稿',exact:true})).toHaveCount(0);
    await page.getByTestId('writing-browse-files').click();
    await expect(browser).toBeVisible();
    await expect(browser.getByTestId('file-create-open')).toHaveCount(0);
  } finally {
    await page.evaluate(original => {window.replaceWorkspaceFiles(original);window.deferWritingCreate=false;window.writingWritable=true;window.mount('latex');},original);
    await page.setViewportSize({width:1200,height:800});
  }
});

test('a deep-only manuscript is discovered lazily, opened, saved and compiled', async () => {
  await page.evaluate(() => {window.deepOnly=true;window.fileReads=[];window.mount('latex');});
  try {
    await expect(page.getByText('部分文稿未列出', {exact:true}).first()).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.fileReads), ['', 'papers']);
    await page.getByTestId('writing-browse-files').click();
    const browser=page.getByTestId('writing-file-browser');
    await browser.getByTestId('file-tree-row-papers').click();
    await browser.getByTestId('file-tree-row-papers/draft').click();
    await browser.getByTestId('file-tree-row-papers/draft/main.tex').click();
    await expect(browser).toBeHidden();
    await expect(page.getByTestId('file-preview-modal')).toHaveCount(0);
    const editor=page.getByTestId('production-latex-content');
    await expect(editor).toHaveText('Deep manuscript');
    await expect(choiceByLabel(page,'编译主文件')).toHaveText('papers/draft/main.tex');
    assert.deepEqual(await page.evaluate(() => window.fileReads), ['', 'papers', 'papers/draft']);
    await editor.fill('Saved deep manuscript');
    await page.getByTestId('writing-compile').click();
    await expect(page.getByTestId('writing-compile-result')).toContainText('papers/draft/main.tex');
    assert.deepEqual(await page.evaluate(() => {
      const write=window.writes.at(-1),compile=window.compiles.at(-1);
      return [write.relativePath,write.content,write.source,compile.entryPath,compile.content];
    }), ['papers/draft/main.tex','Saved deep manuscript','renderer/latex','papers/draft/main.tex','Saved deep manuscript']);
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
    await page.evaluate(() => window.navigateWriting('papers/draft/refs.bib'));
    await expect(editor).toHaveText('Deep references');
    await expect(choiceByLabel(page,'编译主文件')).toHaveText('papers/draft/main.tex');
    await expect(page.getByTestId('production-latex-file-papers/draft/main.tex')).toBeVisible();
    await editor.fill('Updated bibliography');
    await page.getByTestId('writing-compile').click();
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
    assert.deepEqual(await page.evaluate(() => {
      const write=window.writes.at(-1),compile=window.compiles.at(-1);
      return [write.relativePath,write.content,compile.entryPath,compile.content];
    }), ['papers/draft/refs.bib','Updated bibliography','papers/draft/main.tex','Saved deep manuscript']);
    await selectFile('papers/draft/main.tex');
    await expect(editor).toHaveText('Saved deep manuscript');
  } finally {
    await page.evaluate(() => {window.collapseDirectories();window.deepOnly=false;window.setWorkspaceFile('papers/draft/main.tex','Deep manuscript');window.setWorkspaceFile('papers/draft/refs.bib','Deep references');window.mount('latex');});
  }
});

test('explicit deep paths ignore empty scan results and later route changes protect the dirty draft', async () => {
  await page.evaluate(() => {
    window.fileListMode='empty';window.initialOpenFile='papers/draft/main.tex';window.navigationCalls=[];window.mount('latex');
  });
  try {
    const editor=page.getByTestId('production-latex-content');
    await expect(editor).toHaveText('Deep manuscript');
    await expect(choiceByLabel(page,'编译主文件')).toHaveText('papers/draft/main.tex');
    await editor.fill('Keep this draft');
    const guard=page.getByTestId('latex-unsaved');
    await page.evaluate(() => window.navigateWriting('papers/draft/refs.bib'));
    await expect(guard).toBeVisible();
    await guard.getByRole('button',{name: '继续编辑',exact:true}).click();
    await expect(editor).toHaveText('Keep this draft');
    assert.deepEqual(await page.evaluate(() => window.navigationCalls), []);
    await page.evaluate(() => window.navigateWriting('papers/draft/refs.bib'));
    await guard.getByRole('button',{name:'保存并继续'}).click();
    await expect(editor).toHaveText('Deep references');
    assert.deepEqual(await page.evaluate(() => window.navigationCalls), ['papers/draft/refs.bib']);
    assert.equal(await page.evaluate(() => window.writes.at(-1).relativePath),'papers/draft/main.tex');
    assert.equal(await page.evaluate(() => window.writes.at(-1).content),'Keep this draft');
    await page.evaluate(() => window.setWritingOpenFile('papers/draft/main.tex'));
    await expect(editor).toHaveText('Keep this draft');
    await editor.fill('Guard direct scope changes too');
    await page.evaluate(() => window.setWritingOpenFile('papers/draft/refs.bib'));
    await guard.getByRole('button',{name: '继续编辑',exact:true}).click();
    await expect(editor).toHaveText('Guard direct scope changes too');
    await expect(guard).toBeHidden();
  } finally {
    await page.evaluate(() => {window.initialOpenFile=null;window.fileListMode='ready';window.setWorkspaceFile('papers/draft/main.tex','Deep manuscript');window.mount('latex');});
  }
});

test('authoring uses real Markdown math previews and protects drafts when changing files', async () => {
  await page.evaluate(() => window.mount('latex'));
  await selectFile('notes.md');
  await page.getByTestId('latex-toggle-preview').click();
  const preview = page.getByRole('region', {name: 'Markdown 实时预览'});
  await expect(preview.locator('.katex')).toHaveCount(1);
  const source = page.getByTestId('production-latex-content');
  await source.fill('# Updated\n\n$F=ma$');
  await expect(preview.getByRole('heading', {name: 'Updated'})).toBeVisible();
  await expect(preview.locator('.katex')).toHaveCount(1);
  await page.getByTestId('production-latex-file-main.tex').click();
  const guard = page.getByTestId('latex-unsaved');
  await expect(guard).toBeVisible();
  await guard.getByRole('button', {name: '继续编辑', exact: true}).click();
  await expect(source).toHaveText('# Updated$F=ma$');
  await page.getByTestId('production-latex-save').click();
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
  assert.equal(await page.evaluate(() => window.writes.at(-1).content), '# Updated\n\n$F=ma$');
  await selectFile('main.tex');
  await expect(page.getByRole('region', {name: '所选公式预览'})).toContainText('选中源码中的公式以预览');
  await source.focus();
  await source.press('Meta+A');
  await expect(page.getByRole('region', {name: '所选公式预览'}).locator('.katex')).toHaveCount(1);
  assert.equal(await page.getByRole('region', {name: 'Markdown 实时预览'}).count(), 0);
});

test('closing a manuscript from its compact picker protects the draft and keeps the editor closed', async () => {
  await page.setViewportSize({width: 820, height: 720});
  try {
    await page.evaluate(() => window.mount('latex'));
    const picker = page.getByRole('button', {name: '选择文稿文件'});
    const editor = page.getByTestId('production-latex-content');
    const confirmation = page.getByTestId('latex-unsaved');
    await expect(picker).toHaveText('main.tex');
    await editor.fill('Unsaved selection');
    await chooseOption(picker, {label: '关闭文稿'});
    await confirmation.getByRole('button', {name: '继续编辑', exact: true}).click();
    await expect(editor).toHaveText('Unsaved selection');
    await expect(picker).toBeFocused();
    await chooseOption(picker, {label: '关闭文稿'});
    await confirmation.getByRole('button', {name: '放弃修改'}).click();
    await expect(page.getByTestId('production-latex-no-file')).toBeVisible();
    await expect(picker).toHaveText('选择文稿文件');
    await selectFile('main.tex');
    await expect(editor).not.toHaveText('Unsaved selection');
  } finally {
    await page.setViewportSize({width: 1200, height: 800});
  }
});

test('writing reuses sidebar directory reads across remounts and external changes preserve the draft', async () => {
  await page.evaluate(() => {window.includeNested=true;window.fileReads=[];window.mount('latex');});
  try {
    await expect(page.getByTestId('production-latex-file-chapters/intro.tex')).toBeVisible();
    assert.deepEqual(await page.evaluate(()=>window.fileReads),['','chapters']);
    await page.evaluate(()=>window.expandDirectory('chapters'));
    await page.waitForFunction(()=>window.treeRows.some(row=>row.entry.relativePath==='chapters/intro.tex'));
    assert.deepEqual(await page.evaluate(()=>window.fileReads),['','chapters']);
    await page.evaluate(()=>window.remountWriting());
    await expect(page.getByTestId('production-latex-file-chapters/intro.tex')).toBeVisible();
    assert.deepEqual(await page.evaluate(()=>window.fileReads),['','chapters']);
    await selectFile('notes.md');
    await page.getByTestId('production-latex-content').fill('Unsaved local draft');
    await page.evaluate(()=>{window.fileReads=[];window.emitWorkspace('chapters/intro.tex');});
    await expect.poll(()=>page.evaluate(()=>window.fileReads.length)).toBe(2);
    assert.deepEqual(await page.evaluate(()=>window.fileReads),['','chapters']);
    await expect(page.getByTestId('production-latex-content')).toHaveText('Unsaved local draft');
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('未保存');
  } finally {
    await page.evaluate(()=>{window.collapseDirectories();window.includeNested=false;window.mount('latex');});
  }
});

test('hidden writing pauses directory scans and save shortcuts while the sidebar and draft survive', async () => {
  await page.evaluate(()=>{window.includeNested=true;window.mount('latex');});
  try {
    await expect(page.getByTestId('production-latex-file-chapters/intro.tex')).toBeVisible();
    await selectFile('notes.md');
    const editor=page.getByTestId('production-latex-content');
    const draft='# Retained draft\n\n'+Array.from({length:80},(_,index)=>'Reading paragraph '+index+' with $F=ma$.').join('\n\n');
    await editor.fill(draft);
    await page.getByTestId('latex-toggle-preview').click();
    await expect(page.getByRole('heading',{name:'Retained draft'})).toBeVisible();
    const reading=page.locator('.authoring-preview-content');
    await expect(reading.locator('.katex')).toHaveCount(80);
    await reading.evaluate(node=>{node.scrollTop=720;});
    const readingTop=await reading.evaluate(node=>node.scrollTop);
    assert(readingTop>500);
    const writes=await page.evaluate(()=>window.writes.length);
    await page.evaluate(()=>window.setWritingActive(false));
    await expect(editor).toBeHidden();
    await expect(editor).toHaveCount(0);
    await expect(page.locator('.scientific-markdown,.authoring-preview-content .katex')).toHaveCount(0);
    await page.evaluate(()=>{
      window.fileReads=[];
      window.setWorkspaceFile('sidebar-new.md','Sidebar change');
      window.setWorkspaceFile('chapters/new.tex','New chapter');
      window.emitWorkspace('chapters/new.tex');
    });
    await page.waitForFunction(()=>window.treeRows.some(row=>row.entry.relativePath==='sidebar-new.md'));
    assert.deepEqual(await page.evaluate(()=>window.fileReads),[''],'the sidebar keeps watching without scanning the hidden writing directory');
    await page.keyboard.press('Meta+s');
    assert.equal(await page.evaluate(()=>window.writes.length),writes,'hidden writing does not receive the active surface save shortcut');
    await page.evaluate(()=>window.setWritingActive(true));
    await expect(page.getByTestId('production-latex-file-chapters/new.tex')).toBeVisible();
    assert.deepEqual(await page.evaluate(()=>window.fileReads),['','chapters'],'resuming reads only invalidated metadata');
    assert.equal(await page.evaluate(()=>window.readManuscript()),draft);
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('未保存');
    await expect(page.getByTestId('latex-toggle-preview')).toHaveAttribute('aria-pressed','true');
    await expect(reading.locator('.katex')).toHaveCount(80);
    await expect.poll(()=>reading.evaluate(node=>node.scrollTop)).toBe(readingTop);
  } finally {
    await page.evaluate(()=>{
      window.setWorkspaceFile('sidebar-new.md',null);window.setWorkspaceFile('chapters/new.tex',null);
      window.collapseDirectories();window.includeNested=false;window.mount('latex');
    });
  }
});

test('hidden writing releases formula rendering and restores the selected formula on return',async()=>{
  await page.evaluate(formula=>{window.setWorkspaceFile('main.tex',formula);window.mount('latex');},formula);
  await selectFile('main.tex');
  const toggle=page.getByTestId('latex-toggle-preview');
  if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
  const editor=page.getByTestId('production-latex-content');
  await editor.focus();await page.keyboard.press('Meta+a');
  const preview=page.getByRole('region',{name:'所选公式预览'});
  await expect(preview.locator('.katex')).toHaveCount(1);
  await page.evaluate(()=>window.setWritingActive(false));
  await expect(page.locator('.authoring-preview-content .katex')).toHaveCount(0);
  await page.evaluate(()=>window.setWritingActive(true));
  await expect(toggle).toHaveAttribute('aria-pressed','true');
  await expect(preview.locator('.katex')).toHaveCount(1);
});

test('selected LaTeX exposes scoped commands and applies a confirmed replacement to the saveable draft', async () => {
  await page.evaluate(() => window.mount('latex'));
  await selectFile('main.tex');
  const editor = page.getByTestId('production-latex-content');
  await editor.click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Meta+k');
  const commands = page.getByTestId('inline-command-bar');
  await expect(commands).toBeVisible();
  const writesBeforeCommand = await page.evaluate(() => window.writes.length);
  await page.getByTestId('inline-command-explain').click();
  const dispatched = await page.evaluate(() => window.inlineCommands.at(-1));
  assert.equal(dispatched.action, 'explain');
  assert.deepEqual(dispatched.context, {
    filePath: 'main.tex',
    selectionText: formula,
    lineRange: {start: 1, end: 1},
    source: 'workspace-file'
  });
  assert.equal(await page.evaluate(() => window.writes.length), writesBeforeCommand, 'an assistant request alone does not write the file');

  await page.getByTestId('inline-command-edit-selection').click();
  const replacement = String.raw`\section{Reviewed}`;
  await page.getByTestId('inline-command-replacement-input').fill(replacement);
  await expect(page.getByTestId('inline-command-replacement')).toHaveText(replacement);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.setViewportSize({width: 440, height: 540});
    const apply = page.getByTestId('inline-command-apply-edit');
    await apply.scrollIntoViewIfNeeded();
    await apply.focus();
    await expect.poll(() => commands.evaluate(node => {
      const {left, top, right, bottom} = node.getBoundingClientRect();
      const gutter = Number.parseFloat(getComputedStyle(node).getPropertyValue('--shadow-popover-gutter'));
      return left >= gutter && top >= gutter && right <= innerWidth - gutter && bottom <= innerHeight - gutter;
    })).toBe(true);
    await audit();
    const bounds = await commands.boundingBox();
    assert.ok(bounds.x >= 28 && bounds.y >= 28 && bounds.x + bounds.width <= 412 && bounds.y + bounds.height <= 512,
      `selection editor and shadow fit ${theme} short viewport`);
  }
  await page.setViewportSize({width: 1200, height: 800});
  await page.getByTestId('inline-command-apply-edit').click();
  await expect(editor).toHaveText(replacement);
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('未保存');
  assert.equal(await page.evaluate(() => window.writes.length), writesBeforeCommand, 'confirmed diff updates the draft; save stays explicit');

  await page.getByTestId('production-latex-save').click();
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
  assert.equal(await page.evaluate(() => window.writes.at(-1).content), replacement);
});

test('polish consumes a real run receipt and matching terminal result, previews the diff, then changes only the draft', async () => {
  await page.evaluate(() => {window.setWorkspaceFile('main.tex','Original paragraph');window.polishMode='pending';window.mount('latex');});
  await selectFile('main.tex');
  const editor=page.getByTestId('production-latex-content');
  await editor.click();await page.keyboard.press('Meta+a');
  const starts=await page.evaluate(()=>window.polishStarts.length);
  const writes=await page.evaluate(()=>window.writes.length);
  await page.getByTestId('inline-command-polish').click();
  await expect.poll(()=>page.evaluate(()=>window.polishStarts.length)).toBe(starts+1);
  await expect(page.getByTestId('inline-command-polish')).toBeDisabled();
  const request=await page.evaluate(()=>window.polishStarts.at(-1));
  assert.equal(request.mode,'chat');assert.equal(request.workflowHint,'inline_text_polish');
  assert.equal(request.threadId,null);assert.equal(Object.hasOwn(request,'researchProjectId'),false);
  assert.deepEqual(request.enabledCapabilities,{mcpServers:[],skills:[]});
  assert.ok(!request.input.includes('main.tex'),'local file identity stays out of the assistant request');
  assert.equal((await page.evaluate(()=>window.polishAccepted.at(-1))).runId,'polish-'+(starts+1));
  await page.evaluate(()=>window.emitPolish(JSON.stringify({requestId:window.polishStarts.at(-1).dispatchKey,replacement:'Reviewed paragraph'}),'run_completed','unrelated-run'));
  await expect(page.getByTestId('inline-command-proposal')).toHaveCount(0);
  await page.evaluate(()=>window.emitPolish(JSON.stringify({requestId:window.polishStarts.at(-1).dispatchKey,replacement:'Reviewed paragraph'})));
  await expect(page.getByTestId('inline-command-original')).toHaveText('- Original paragraph');
  await expect(page.getByTestId('inline-command-replacement')).toHaveText('+ Reviewed paragraph');
  await expect(editor).toHaveText('Original paragraph');
  assert.equal(await page.evaluate(()=>window.polishListenerCount()),0);
  await page.getByTestId('inline-command-accept').click();
  await expect(editor).toHaveText('Reviewed paragraph');
  assert.equal(await page.evaluate(()=>window.writes.length),writes);
  await page.getByTestId('production-latex-save').click();
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
  assert.equal(await page.evaluate(()=>window.writes.at(-1).content),'Reviewed paragraph');
});

test('polish rejects a changed disk version and invalidates requests after editing even if the draft is restored', async () => {
  await page.evaluate(() => {window.setWorkspaceFile('main.tex','Version one');window.mount('latex');});
  await selectFile('main.tex');
  const editor=page.getByTestId('production-latex-content');
  await editor.click();await page.keyboard.press('Meta+a');
  await page.getByTestId('inline-command-polish').click();
  await expect.poll(()=>page.evaluate(()=>window.polishListenerCount())).toBe(1);
  await page.evaluate(()=>window.emitPolish(JSON.stringify({requestId:window.polishStarts.at(-1).dispatchKey,replacement:'Version two'})));
  await expect(page.getByTestId('inline-command-proposal')).toBeVisible();
  await page.evaluate(()=>window.setWorkspaceFile('main.tex','External edit'));
  await page.getByTestId('inline-command-accept').click();
  await expect(page.getByTestId('production-latex-save-note')).toContainText('原文件已变化');
  await expect(editor).toHaveText('Version one');
  await expect(page.getByTestId('inline-command-proposal')).toHaveCount(0);
  await page.evaluate(()=>window.setWorkspaceFile('main.tex','Version one'));
  await page.getByTestId('inline-command-polish').click();
  await expect.poll(()=>page.evaluate(()=>window.polishListenerCount())).toBe(1);
  const requestId=await page.evaluate(()=>window.polishStarts.at(-1).dispatchKey);
  await editor.click();await page.keyboard.press('Meta+a');await page.keyboard.type('Changed locally');
  await expect.poll(()=>page.evaluate(()=>window.polishListenerCount())).toBe(0);
  await page.keyboard.press('Meta+z');await page.keyboard.press('Meta+a');
  await page.evaluate(requestId=>window.emitPolish(JSON.stringify({requestId,replacement:'Stale replacement'})),requestId);
  await expect(page.getByTestId('inline-command-proposal')).toHaveCount(0);
  await expect(editor).toHaveText('Version one');
  await page.evaluate(()=>window.mount('latex'));
});

test('polish dispatch errors and cancellation remain truthful and never change text', async () => {
  await page.evaluate(()=>{window.polishMode='error';window.mount('latex');});
  await selectFile('main.tex');
  const editor=page.getByTestId('production-latex-content');
  await editor.click();await page.keyboard.press('Meta+a');
  await page.getByTestId('inline-command-polish').click();
  await expect(page.getByTestId('production-latex-save-note')).toContainText('Model not configured');
  assert.equal(await page.evaluate(()=>window.polishListenerCount()),0);
  await page.evaluate(()=>{window.polishMode='pending';});
  await page.getByTestId('inline-command-polish').click();
  await expect.poll(()=>page.evaluate(()=>window.polishListenerCount())).toBe(1);
  await page.evaluate(()=>window.emitPolish('','run_cancelled'));
  await expect(page.getByTestId('production-latex-save-note')).toContainText('润色已取消');
  await expect(page.getByTestId('inline-command-proposal')).toHaveCount(0);
  await expect(editor).toHaveText('Version one');
  assert.equal(await page.evaluate(()=>window.polishListenerCount()),0);
});

test('file reading view retains unsaved Markdown drafts and line wrapping state', async () => {
  await page.evaluate(() => window.mount('file'));
  await page.getByTestId('file-preview-edit').click();
  const editor = page.getByTestId('file-preview-editor');
  await editor.fill('# Unsaved draft\n\n$y=x^2$');
  await page.getByTestId('file-preview-wrap').click();
  await expect(editor).toHaveAttribute('wrap', 'off');
  await page.getByTestId('file-preview-render').click();
  await expect(page.getByRole('heading', {name: 'Unsaved draft'})).toBeVisible();
  await expect(page.locator('.katex')).toHaveCount(1);
  await page.getByTestId('file-preview-render').click();
  await expect(editor).toHaveValue('# Unsaved draft\n\n$y=x^2$');
  await expect(editor).toHaveAttribute('wrap', 'off');
  await page.getByTestId('file-preview-save').click();
  await expect(page.getByTestId('file-preview-saved')).toBeVisible();
});

for (const retry of [false, true]) {
  test(`T3 writing exports the saved manuscript after ${retry ? 'a failed compile and retry' : 'one compile'}`, async t => {
    await page.reload();
    await page.getByTestId('production-latex-file-main.tex').waitFor();
    await page.evaluate(retry => {
      window.compileMode = retry ? 'failed' : 'ready';
      window.exportPath = '/synthetic/output.pdf';
    }, retry);
    const editor = page.getByTestId('production-latex-content');
    const draft = '\\documentclass{article}\n\\begin{document}\nBaseline\n\\end{document}';
    const report = await recordActivations(page);
    await editor.fill(draft);
    const compile = page.getByTestId('writing-compile');
    await compile.click();
    if (retry) {
      await expect(page.getByTestId('writing-compile-result')).toHaveText('编译失败');
      await page.getByRole('button', {name: 'main.tex:3', exact: true}).click();
      await expect(page.locator('.cm-activeLine')).toHaveText('Baseline');
      assert.equal(await page.evaluate(() => window.exports.length), 0);
      await page.evaluate(() => {window.compileMode = 'ready';});
      await compile.press('Enter');
    }
    await expect(page.getByTestId('writing-compile-result')).toContainText('上次编译成功');
    await page.getByTestId('writing-export').click();
    await expect(page.getByText('已导出至 /synthetic/output.pdf')).toBeVisible();
    const state = await page.evaluate(() => ({saved: window.writes.map(write => write.content),
      compiled: window.compiles.map(run => run.content), exports: window.exports.length}));
    assert.deepEqual(state, {saved: [draft], compiled: retry ? [draft, draft] : [draft], exports: 1});
    await page.evaluate(() => window.mount('latex'));
    await expect(editor).toContainText('Baseline');
    assert.equal(await page.evaluate(() => window.readManuscript()), draft);
    await report(t);
    t.diagnostic(JSON.stringify({saves: state.saved.length, compiles: state.compiled.length, exports: state.exports}));
  });
}

test('UX-08 two writing windows veto reload, close and quit without losing either draft', async () => {
  await page.reload();
  const opened = app.waitForEvent('window');
  await app.evaluate(() => globalThis.openWriter());
  const second = await opened;
  const drafts = [[page, 'Draft A'], [second, 'Draft B']];
  try {
    for (const [view, draft] of drafts) {
      await view.getByTestId('production-latex-content').fill(draft);
      await expect(view.getByTestId('latex-dirty-indicator')).toHaveText('未保存');
    }
    const secondWindow = await app.browserWindow(second);
    for (const action of ['reload', 'close']) {
      await secondWindow.evaluate((win, action) => win[action](), action);
      const prompt = second.getByTestId('latex-unsaved');
      await expect(prompt).toBeVisible();
      await expect(page.getByTestId('latex-unsaved')).toHaveCount(0);
      await second.keyboard.press('Escape');
      await expect(prompt).toHaveCount(0);
    }
    await command(page, 'Q');
    const prompt = page.getByTestId('latex-unsaved');
    await expect(prompt.getByRole('button',{name:'继续编辑'})).toBeFocused();
    await expect(second.getByTestId('latex-unsaved')).toHaveCount(0);
    await prompt.getByRole('button',{name:'保存并继续'}).click();
    await expect(second.getByTestId('latex-unsaved')).toBeVisible();
    await second.keyboard.press('Escape');
    await expect(second.getByTestId('latex-unsaved')).toHaveCount(0);
    assert.equal(app.windows().length, 2);
    for (const [view, draft] of drafts) {
      await expect(view.getByTestId('production-latex-content')).toHaveText(draft);
      assert.equal(await view.evaluate(() => window.writes.length), view === page ? 1 : 0);
    }
    await command(second, 'R');
    await expect(second.getByTestId('latex-unsaved')).toBeVisible();
    const loaded = second.waitForEvent('load');
    await second.getByRole('button',{name:'保存并继续'}).click();
    await loaded;
    assert.equal(await second.evaluate(()=>sessionStorage.getItem('lastWrite')), 'Draft B');
    await second.getByTestId('production-latex-content').fill('Close this window');
    await command(second, 'W');
    await expect(second.getByTestId('latex-unsaved')).toBeVisible();
    const closed = second.waitForEvent('close');
    await second.getByRole('button',{name:'保存并继续'}).click();
    await closed;
    assert.equal(app.windows().length, 1);
  } finally {
    for (const [view] of drafts) if (!view.isClosed()) await view.evaluate(() => window.unmount());
    if (!second.isClosed()) await second.close();
    await page.evaluate(() => window.mount('latex'));
  }
});

test('UX-08 window close waits for an explicit retry while compiling, and command-S saves once', async () => {
  await page.evaluate(() => {window.compileMode='pending';window.mount('latex');});
  const editor = page.getByTestId('production-latex-content');
  await editor.fill('Compile this');
  const count = await page.evaluate(() => window.writes.length);
  await editor.press('Meta+s');
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
  await page.getByTestId('writing-compile').click();
  await page.waitForFunction(()=>typeof window.finishCompile==='function');
  try {
    await command(page, 'W');
    await expect(page.getByTestId('production-latex-save-note')).toContainText('编译进行中');
    await expect(page.getByTestId('latex-unsaved')).toHaveCount(0);
    assert.equal(await page.evaluate(() => window.writes.length),count+1);
  } finally {await page.evaluate(()=>{window.finishCompile();window.compileMode='ready';});}
  await expect(page.getByTestId('writing-compile')).toBeEnabled();
});

test('writing saves before compiling, previews and exports the result, and waits for cancellation', async () => {
  await page.evaluate(() => window.mount('latex'));
  await selectFile('main.tex');
  const editor = page.getByTestId('production-latex-content');
  const draft = '\\documentclass{article}\n\\begin{document}\nCurrent saved draft\n\\end{document}';
  await editor.fill(draft);
  await page.getByTestId('writing-compile').click();
  await expect(page.getByTestId('writing-compile-result')).toContainText('上次编译成功');
  assert.equal(await page.evaluate(() => window.compiles.at(-1).content), draft);
  await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
  await page.getByRole('button', {name: '预览 PDF', exact: true}).click();
  await expect(page.getByRole('region', {name: '编译 PDF 预览'}).locator('iframe')).toHaveAttribute('src', 'about:blank');
  await expect(page.getByText('项目已归档，仅可阅读。')).toHaveCount(0);
  assert.match(await page.evaluate(() => window.pdfRequests.at(-1).relativePath), /^\.roc-build\/latex\/.+\.pdf$/);
  await expect(editor).toContainText('Current saved draft');
  await page.getByTestId('writing-export').click();
  await expect(page.getByTestId('writing-export')).toBeEnabled();
  await expect(page.getByText('已导出至', {exact: false})).toHaveCount(0);
  await page.evaluate(() => {window.exportPath = '/chosen/manuscript.pdf';});
  await page.getByTestId('writing-export').click();
  await expect(page.getByText('已导出至 /chosen/manuscript.pdf')).toBeVisible();
  await audit();
  if (process.env.ROC_AUTHORING_SCREENSHOTS) await page.screenshot({path: join(process.env.ROC_AUTHORING_SCREENSHOTS, 'writing-compiled.png')});
  await page.evaluate(() => {window.compileMode = 'failed';});
  await page.getByTestId('writing-compile').click();
  await expect(page.getByTestId('writing-compile-result')).toHaveText('编译失败');
  const problems=page.getByTestId('writing-problems');
  await expect(page.getByTestId('writing-problems-toggle')).toHaveAttribute('aria-expanded','true');
  const bounds=await problems.boundingBox();
  assert(bounds.height>=160&&bounds.height<=240);
  assert((await page.getByTestId('production-latex-editor').boundingBox()).y<bounds.y);
  await page.getByTestId('writing-problems-toggle').focus();await page.keyboard.press('Enter');
  await expect(page.getByTestId('writing-problems-toggle')).toHaveAttribute('aria-expanded','false');
  assert((await problems.boundingBox()).height<80);
  await page.keyboard.press('Enter');
  await page.getByRole('button', {name: 'main.tex:3', exact: true}).click();
  await expect(page.locator('.cm-activeLine')).toHaveText('Current saved draft');
  await page.evaluate(() => {window.compileMode = 'pending';});
  await page.getByTestId('writing-compile').click();
  await page.getByTestId('writing-compile-cancel').click();
  await expect(page.getByTestId('writing-compile-cancel')).toHaveText('正在取消…');
  await expect(page.getByTestId('writing-compile')).toBeDisabled();
  await expect(page.getByTestId('writing-compile-result')).toHaveCount(0);
  await page.evaluate(() => window.finishCompile());
  await expect(page.getByTestId('writing-compile-result')).toHaveText('编译已取消');
  await expect(page.getByTestId('writing-compile')).toBeEnabled();
  await page.evaluate(() => {window.compileMode = 'ready';});
});

test('bottom problems retain drafts and readable locations in both themes and densities', async () => {
  await page.evaluate(()=>{window.compileMode='failed';window.mount('latex');});
  try {
    await page.getByTestId('writing-compile').click();
    await expect(page.getByTestId('writing-problems')).toBeVisible();
    await selectFile('notes.md');
    const editor=page.getByTestId('production-latex-content');
    await editor.fill('Uncommitted notes');
    await page.getByRole('button',{name:'main.tex:3',exact:true}).click();
    await expect(page.getByTestId('latex-unsaved')).toBeVisible();
    await page.getByTestId('latex-unsaved').getByRole('button',{name: '继续编辑',exact:true}).click();
    await expect(editor).toHaveText('Uncommitted notes');
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('未保存');
    for(const theme of ['light','dark'])for(const density of ['compact','comfortable'])for(const width of [1184,1280,1440]){
      await page.setViewportSize({width,height:800});
      await page.evaluate(({theme,density})=>{document.documentElement.dataset.theme=theme;document.documentElement.dataset.density=density;},{theme,density});
      const panel=await page.getByTestId('writing-problems').boundingBox();
      assert(panel.height>=160&&panel.height<=240);
      await expect(page.getByRole('button',{name:'main.tex:3',exact:true})).toBeVisible();
      await audit();
    }
  } finally {await page.evaluate(()=>{window.compileMode='ready';window.mount('latex');});}
});

test('readonly Git preserves the commit draft and keeps branch and diff inspection', async () => {
  await page.evaluate(() => window.mount('git'));
  await expect(page.getByTestId('git-diff')).toContainText('new result');
  const draft = page.getByTestId('git-commit-message');
  await draft.fill('Retained commit message');
  await page.evaluate(() => window.setGitWritable(false));
  await expect(draft).toHaveValue('Retained commit message');
  await expect(draft).toHaveAttribute('readonly', '');
  for (const id of ['git-push', 'git-commit', 'git-stage-selected', 'git-stage-notes.md', 'git-discard-notes.md']) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await expect(page.getByTestId('git-readonly-note')).toBeVisible();
  await page.getByTestId('git-current-branch').click();
  await expect(page.getByTestId('git-branch-list')).toContainText('main');
  await expect(page.getByTestId('git-branch-create')).toHaveCount(0);
  await page.getByTestId('git-branch-close').click();
  await page.getByTestId('git-select-notes.md').click();
  await expect(page.getByTestId('git-diff')).toContainText('new result');
  await page.evaluate(() => window.setGitWritable(true));
  await expect(draft).toHaveValue('Retained commit message');
});

test('Git gives the diff more space without losing the commit draft or file selection', async () => {
  await page.evaluate(() => window.mount('git'));
  await expect(page.getByTestId('git-diff')).toContainText('new result');
  await expect(page.getByTestId('git-diff-stat')).not.toBeVisible();
  await page.getByTestId('git-commit-message').fill('Describe the research change');
  const before = await page.getByTestId('git-diff').boundingBox();
  await page.getByTestId('git-diff-focus').click();
  await expect(page.getByTestId('git-change-scroll')).not.toBeVisible();
  const after = await page.getByTestId('git-diff').boundingBox();
  assert(after.height > before.height + 100);
  await expect(page.getByTestId('git-commit-message')).toHaveValue('Describe the research change');
  await page.getByTestId('git-push').click();
  await expect(page.getByRole('alert')).toContainText('Remote is unavailable');
  await page.getByTestId('git-diff-focus').click();
  await expect(page.getByTestId('git-change-scroll')).toBeVisible();
  await page.getByText('变更统计', {exact: true}).click();
  await expect(page.getByTestId('git-diff-stat')).toBeVisible();
  await audit();
});

test('terminal appearance follows the live theme on the same PTY', async () => {
  await page.evaluate(() => window.mount('terminal'));
  const terminal = page.getByTestId('terminal-view');
  await expect(terminal).toHaveAttribute('data-phase', 'ready');
  const initialAttaches = await page.evaluate(() => window.terminalAttaches.length);
  await page.evaluate(() => window.emitOutput({sessionId: 'terminal-fixture', data: 'THEME CHECK\r\n'}));
  await expect(page.locator('.xterm-rows')).toContainText('THEME CHECK');
  const painted = [];
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const background = await terminal.evaluate(element => getComputedStyle(element).backgroundColor);
    const foreground = await terminal.locator('header').evaluate(element => getComputedStyle(element).color);
    await expect(page.locator('.xterm-scrollable-element')).toHaveCSS('background-color', background);
    await expect(page.locator('.xterm-rows')).toHaveCSS('color', foreground);
    painted.push({background, foreground});
  }
  assert.notEqual(painted[0].background, painted[1].background);
  assert.notEqual(painted[0].foreground, painted[1].foreground);
  assert.equal(await page.evaluate(() => window.terminalAttaches.length), initialAttaches);
  await expect(page.locator('.xterm-rows')).toContainText('THEME CHECK');
});

test('terminal clear preserves the connected PTY and still forwards subsequent input', async () => {
  await page.evaluate(() => window.mount('terminal'));
  await expect(page.getByTestId('terminal-view')).toHaveAttribute('data-phase', 'ready');
  await page.evaluate(() => window.emitOutput({sessionId: 'terminal-fixture', data: 'OLD OUTPUT\r\nready> '}));
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('OLD OUTPUT'));
  const before = await page.evaluate(() => ({creates: window.terminalCreates.length, writes: window.terminalInputs.length, closes: window.terminalCloses.length}));
  await page.getByTestId('terminal-clear').click();
  await page.waitForFunction(() => !document.querySelector('.xterm-rows')?.textContent.includes('OLD OUTPUT'));
  assert.deepEqual(await page.evaluate(() => ({creates: window.terminalCreates.length, writes: window.terminalInputs.length, closes: window.terminalCloses.length})), before);
  await page.keyboard.type('pwd');
  await page.waitForFunction(() => window.terminalInputs.map(item => item.data).join('').includes('pwd'));
  await page.evaluate(() => window.emitExit({sessionId: 'terminal-fixture', exitCode: 0}));
  await expect(page.getByTestId('terminal-clear')).toBeDisabled();
  await expect(page.getByTestId('terminal-view').locator('header').getByRole('status')).toHaveText('已退出');
});

test('hidden terminal releases xterm DOM and reconnects with retained output without closing its PTY', async () => {
  await page.evaluate(() => window.mount('terminal'));
  await expect(page.getByTestId('terminal-view')).toHaveAttribute('data-phase', 'ready');
  const before = await page.evaluate(() => ({creates:window.terminalCreates.length,closes:window.terminalCloses.length,attaches:window.terminalAttaches.length}));
  await page.evaluate(() => window.setTerminalActive(false));
  await expect(page.locator('.xterm')).toHaveCount(0);
  await page.evaluate(() => window.emitOutput({sessionId:'terminal-fixture',data:'RETAINED WHILE HIDDEN\r\n'}));
  await page.evaluate(() => window.setTerminalActive(true));
  await expect(page.getByTestId('terminal-view')).toHaveAttribute('data-phase', 'ready');
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('RETAINED WHILE HIDDEN'));
  assert.deepEqual(await page.evaluate(() => ({creates:window.terminalCreates.length,closes:window.terminalCloses.length})),{creates:before.creates,closes:before.closes});
  assert.equal(await page.evaluate(() => window.terminalAttaches.length),before.attaches+1);
  await page.getByTestId('terminal-end').click();
  await expect(page.getByTestId('terminal-end-confirm')).toBeVisible();
  await page.getByTestId('terminal-end-confirm').getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await page.evaluate(() => window.terminalCloses.length),before.closes);
  await page.getByTestId('terminal-end').click();
  await page.getByTestId('terminal-end-confirm').getByRole('button',{name:'结束会话',exact:true}).click();
  await expect(page.getByTestId('terminal-view')).toHaveAttribute('data-phase','exited');
  await expect(page.getByTestId('terminal-end-confirm')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.terminalCloses.length),before.closes+1);
});

test('truncated terminal replay is explicit in the interface', async () => {
  await page.evaluate(() => {window.replayTruncated=true;window.mount('terminal');});
  await expect(page.getByTestId('terminal-replay-truncated')).toContainText('更早内容超出回放容量');
  await page.evaluate(() => {window.replayTruncated=false;window.unmount();});
});

test('tool surfaces retain usable content space and unclipped controls in both themes', async () => {
  for (const theme of ['light', 'dark']) for (const width of [440, 820, 1200]) {
    await page.setViewportSize({width, height: width === 440 ? 560 : 760});
    await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
    for (const mode of ['latex', 'file', 'git', 'terminal']) {
      await page.evaluate(mode => window.mount(mode), mode);
      if (mode === 'latex') {
        await selectFile('notes.md');
        await page.getByTestId('latex-toggle-preview').click();
        await expect(page.locator('.authoring-live-preview .katex')).toHaveCount(1);
        const content = await page.getByTestId('latex-source-editor').boundingBox();
        assert(content.width > 180 && content.height >= 160);
      } else if (mode === 'file') {
        await page.getByTestId('file-preview-render').click();
        await expect(page.locator('.tools-markdown-preview .katex')).toHaveCount(1);
      } else if (mode === 'git') {
        await expect(page.getByTestId('git-diff')).toBeVisible();
      } else await expect(page.getByTestId('terminal-clear')).toBeEnabled();
      await audit();
      await page.getByRole('button').first().hover();
      await audit();
      if (process.env.ROC_AUTHORING_SCREENSHOTS) {
        await page.screenshot({path: join(process.env.ROC_AUTHORING_SCREENSHOTS, theme + '-' + width + '-' + mode + '.png')});
      }
    }
  }
});
