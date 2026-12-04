import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-workspace-route-motion-'));
  await buildViteRenderer({directory,style:'body{margin:0}',script:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {useAppRoute} from './src/renderer/app/use-app-route';
    history.replaceState(null,'','?project=a&view=overview');
    window.accepted=[];
    function Harness(){
      const {route,navigate}=useAppRoute();
      window.go=(patch,label)=>navigate({...route,...patch},{onNavigated:()=>window.accepted.push(label)});
      return <main data-testid="canvas-column" style={{width:route.assistantOpen?480:800}}>
        <output data-testid="route">{JSON.stringify(route)}</output><input defaultValue="draft"/>
      </main>;
    }
    const root=createRoot(document.getElementById('root'));
    window.unmount=()=>flushSync(()=>root.render(null));
    root.render(<Harness/>);
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1100,height:720})
      .loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
  await page.getByTestId('route').waitFor();
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});

test('a pending pane capture cannot overwrite a newer accepted project or browser navigation',async()=>{
  await page.evaluate(()=>{window.go({assistantOpen:true},'pane');window.go({projectId:'b',view:'library'},'project');});
  await expect(page.getByTestId('route')).toContainText('"projectId":"b"');
  await page.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  assert.deepEqual(await page.evaluate(()=>window.accepted),['pane','project']);
  assert.equal(new URL(await page.url()).searchParams.get('project'),'b');
  await expect(page.getByTestId('route')).toContainText('"view":"library"');
  await page.evaluate(()=>{
    window.go({assistantOpen:true},'second pane');
    history.replaceState(null,'','?project=c&view=writing');window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByTestId('route')).toContainText('"projectId":"c"');
  await page.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  await expect(page.getByTestId('route')).toContainText('"view":"writing"');
  assert.deepEqual(await page.evaluate(()=>window.accepted),['pane','project','second pane']);
});

test('unmount discards the still-pending pane callback',async()=>{
  await page.evaluate(()=>{window.go({assistantOpen:true},'unmounted');window.unmount();});
  await page.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  assert.equal(await page.evaluate(()=>window.accepted.includes('unmounted')),false);
});
