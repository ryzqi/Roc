import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, writeFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {build} from 'esbuild';
import electron from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const artifacts = resolve(process.env.ROC_HOST_CONTROLS_ARTIFACTS ?? '.planning/2026-12-17-roc-tools-v2/artifacts/continue-literature-diagram-ui1');
const main = resolve('dist/main/literature-diagram-host-test.mjs');
const errors = [], passed = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-literature-diagram-host-'));
  await mkdir(artifacts, {recursive: true});
  await mkdir(join(directory, 'workspace'));
  await writeFile(join(directory, 'workspace', 'diagram.mmd'), 'flowchart LR\n A[Evidence] --> B[Review]');
  await buildViteRenderer({directory, style: 'html,body,#root{height:100%;margin:0}', script: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {LazyMotion, MotionConfig, domMax} from 'motion/react';
    import {FilePreview} from './src/renderer/canvas/files/FilePreview';
    import DiscoverySearch from './src/renderer/literature/DiscoverySearch';
    const {ipcRenderer} = window.require('electron');
    const ok = data => ({ok:true,data});
    const root = createRoot(document.getElementById('root'));
    const client = {api:{research:{renderDiagram: input => ipcRenderer.invoke('fixture:render',input)},
      files:{preview: input => ipcRenderer.invoke('fixture:preview',input)}}};
    let nonce=0;
    window.calls=[];
    window.fixture={
      native: input => ipcRenderer.invoke('fixture:control',input),
      mount: (view, writable=true) => root.render(<MotionConfig reducedMotion="always"><LazyMotion features={domMax} strict>
        {view==='diagram' ? <FilePreview key={++nonce} client={client} projectId="p" relativePath="diagram.mmd" workspacePath="workspace"
          writable={writable} onSavingChange={pending=>{window.pending=pending;}}/> :
        <DiscoverySearch store={{projectId:'p',client,items:[]}} writable={writable} onOpenLibrary={()=>{}} actions={{
          searchLiterature:async(query,sources,limit,filters)=>{window.calls.push({query,sources,limit,filters});return {ok:false,message:'fixture_provider_unavailable'};},
          addCandidates:async()=>{throw new Error('unexpected import');}
        }}/>}</LazyMotion></MotionConfig>)
    };
    window.fixture.mount('literature');
  `});
  await build({stdin: {contents: `
    import {app,BrowserWindow,ipcMain} from 'electron';
    import {readFile,writeFile,readdir} from 'node:fs/promises';
    import {join} from 'node:path';
    import {ResearchDiagramService} from './src/main/plugins/research/diagram-service';
    import {registerResearchDiagramCapability} from './src/main/plugins/research/diagram-capabilities';
    import {createPluginCapabilityAdapter} from './src/main/ipc/plugin-capability-adapter';
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.on('window-all-closed',()=>{});
    const workspace=${JSON.stringify(join(directory, 'workspace'))};
    const handlers=new Map();
    let archived=false;
    const service=new ResearchDiagramService({getProject:id=>{
      if(id!=='p')throw new Error('research_project_not_found');
      return {id:'p',workspacePath:workspace,status:archived?'archived':'active'};
    }});
    registerResearchDiagramCapability({pluginId:'fixture',capabilities:{register(_owner,descriptor,handler){handlers.set(descriptor.name,handler);}}},service);
    const adapter=createPluginCapabilityAdapter({invokeCapability:(name,input)=>handlers.get(name)(input)});
    ipcMain.handle('fixture:render',(event,input)=>adapter.invoke('research.renderDiagram',[input],event.sender.id));
    ipcMain.handle('fixture:preview',async()=>{const content=await readFile(join(workspace,'diagram.mmd'),'utf8');
      return {ok:true,data:{relativePath:'diagram.mmd',kind:'text',content,sizeBytes:Buffer.byteLength(content),truncated:false,mediaType:'text/plain'}};});
    ipcMain.handle('fixture:control',async(_event,input)=>{
      if(input.kind==='source'){await writeFile(join(workspace,'diagram.mmd'),input.source);return true;}
      if(input.kind==='archived'){archived=input.value;return true;}
      if(input.kind==='missing')return adapter.invoke('research.renderDiagram',[input.request],0);
      if(input.kind==='foreign')return adapter.invoke('research.renderDiagram',[input.request],1);
      if(input.kind==='list'){try{return await readdir(join(workspace,'diagrams'));}catch(error){if(error.code==='ENOENT')return [];throw error;}}
    });
    app.on('before-quit',()=>{void service.shutdown();});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1000,height:800,webPreferences:{nodeIntegration:true,contextIsolation:false}})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));
  `, resolveDir: process.cwd(), loader:'js'}, outfile: main, bundle:true, platform:'node', format:'esm', packages:'external', logLevel:'silent'});
  app = await _electron.launch({executablePath:electron,args:[main]});
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.getByTestId('discovery-search').waitFor();
});
after(async () => {
  await writeFile(join(artifacts,'result.json'),JSON.stringify({passed,errors},null,2));
  try {await app?.close(); if(directory)await cp(join(directory,'workspace'),join(artifacts,'workspace'),{recursive:true});}
  finally {if(directory)await rm(directory,{recursive:true,force:true});await rm(main,{force:true});}
  assert.deepEqual(errors,[]);
});

test('query strategy preview is local, bounded, UTC-explicit and executes only the selected query without importing',async()=>{
  await page.locator('#discovery-query').fill('LLM evidence');
  await page.getByText('检索策略预览',{exact:true}).click();
  await page.getByRole('radio',{name:'互补术语展开'}).check();
  await page.getByRole('button',{name:'近 2 年',exact:true}).click();
  await page.getByTestId('discovery-plan-preview').click();
  assert.equal((await page.evaluate(()=>window.calls)).length,0);
  await expect(page.getByTestId('discovery-plan')).toContainText('large language model evidence');
  await expect(page.getByTestId('discovery-plan')).toContainText('至多 12 个来源页');
  await page.getByTestId('discovery-plan-execute-1').click();
  await expect(page.getByRole('alert')).toContainText('fixture_provider_unavailable');
  const calls=await page.evaluate(()=>window.calls);
  assert.equal(calls.length,1);
  assert.equal(calls[0].query,'large language model evidence');
  assert.equal(calls[0].limit,30);
  assert.match(calls[0].filters.dateFrom,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(calls[0].filters.dateTo,new Date().toISOString().slice(0,10));
  await page.screenshot({path:join(artifacts,'query-plan.png')});
  passed.push('query strategy preview and explicit failure');
});

test('native sender and project gates reject diagram writes before producing any output',async()=>{
  const request={projectId:'p',path:'diagram.mmd',expectedHash:'0'.repeat(64)};
  const missing=await page.evaluate(request=>window.fixture.native({kind:'missing',request}),request);
  assert.equal(missing.ok,false);
  assert.equal(missing.error.code,'research_sender_required');
  const foreign=await page.evaluate(request=>window.fixture.native({kind:'foreign',request:{...request,projectId:'foreign'}}),request);
  assert.equal(foreign.ok,false);
  assert.deepEqual(await page.evaluate(()=>window.fixture.native({kind:'list'})),[]);
  passed.push('native sender and project rejection');
});

test('saved exact diagram source renders real SVG PNG PDF; stale and archived sources reject, retry is explicit',async()=>{
  await page.evaluate(()=>window.fixture.mount('diagram'));
  await page.getByTestId('file-preview-diagram').click();
  await page.getByTestId('file-preview-diagram-receipt').waitFor();
  await expect(page.getByTestId('file-preview-diagram-receipt')).toContainText('diagram.svg');
  await expect(page.getByTestId('file-preview-diagram-receipt')).toContainText('diagram.png');
  await expect(page.getByTestId('file-preview-diagram-receipt')).toContainText('diagram.pdf');
  assert.equal((await page.evaluate(()=>window.fixture.native({kind:'list'}))).length,1);
  await page.screenshot({path:join(artifacts,'diagram-receipt.png')});
  await page.evaluate(()=>window.fixture.native({kind:'source',source:'flowchart LR\n A[Changed] --> B[Review]'}));
  await page.getByTestId('file-preview-diagram').click();
  await expect(page.getByRole('alert')).toContainText('图稿源码已变化');
  assert.equal((await page.evaluate(()=>window.fixture.native({kind:'list'}))).length,1);
  await page.evaluate(()=>window.fixture.mount('diagram'));
  await page.getByTestId('file-preview-diagram').click();
  await page.getByTestId('file-preview-diagram-receipt').waitFor();
  assert.equal((await page.evaluate(()=>window.fixture.native({kind:'list'}))).length,2);
  await page.evaluate(()=>window.fixture.native({kind:'archived',value:true}));
  await page.getByTestId('file-preview-diagram').click();
  await expect(page.getByRole('alert')).toContainText('项目已归档');
  assert.equal((await page.evaluate(()=>window.fixture.native({kind:'list'}))).length,2);
  await page.evaluate(()=>window.fixture.mount('diagram',false));
  await expect(page.getByTestId('file-preview-diagram')).toHaveCount(0);
  passed.push('real diagram conversion and stale/archived/readonly recovery');
});
