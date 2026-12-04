import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-project-navigation-motion-'));
  await buildViteRenderer({directory, style:'body{margin:0}#root{height:100vh}', script:`
    import React,{Activity,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {useAppRoute} from './src/renderer/app/use-app-route';
    import {ProjectRow} from './src/renderer/project/ProjectRow';
    import {PageHeader} from './src/renderer/shared/page-ui';
    import './src/renderer/project/project-workspace.css';
    history.replaceState(null,'','?view=overview');
    const title='Continuous project navigation keeps a long title and the original selected row';
    const project={id:'a',title,description:'Local project context',workspacePath:null,currentStage:'intake',status:'active',updatedAt:'2026-12-01T00:00:00Z'};
    function Portal({open}){
      const [query,setQuery]=useState('');
      return <main data-testid="portal-column" style={{height:560,overflow:'auto',padding:24}}>
        <input aria-label="Project filter" value={query} onChange={e=>setQuery(e.target.value)}/>
        <div style={{height:160}}/>
        {['recent','main'].map(instance=><section key={instance} data-testid={instance}>
          <ProjectRow project={project} pinned={false} archived={false} focused showStatus
            onFocus={()=>{}} onOpen={()=>open('a')} onTogglePin={()=>{}} onEdit={()=>{}} onToggleArchive={()=>{}} onDelete={()=>{}}/>
        </section>)}<div style={{height:800}}/>
      </main>;
    }
    function Harness(){
      const {route,navigate}=useAppRoute();
      const open=id=>navigate({...route,projectId:id,view:'overview'},{mode:'push'});
      window.go=open;
      return <><Activity mode={route.projectId===null?'visible':'hidden'}><Portal open={open}/></Activity>
        {route.projectId!==null&&<main data-testid="overview" style={{padding:'48px 160px',width:700}}>
          <PageHeader testId="overview-header" title={route.projectId==='a'?title:'Second project'}/>
          <button data-testid="back" onClick={()=>open(null)}>返回</button>
        </main>}
        <output data-testid="route">{route.projectId??'portal'}</output>
      </>;
    }
    createRoot(document.getElementById('root')).render(<Harness/>);
    window.transitions=[];
    const native=document.startViewTransition.bind(document);
    document.startViewTransition=update=>{const transition=native(update);window.transitions.push(transition);return transition;};
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1100,height:720}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4000);
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});

async function fresh(){await page.reload();await page.getByTestId('main').waitFor();await page.emulateMedia({reducedMotion:'no-preference'});}
async function pause(){
  await page.waitForFunction(()=>window.transitions.length>0);
  await page.evaluate(async()=>{await window.transitions.at(-1).ready;window.animations=document.getAnimations().filter(a=>a.animationName?.startsWith('roc-navigation-'));for(const a of window.animations){a.pause();a.currentTime=0;}});
}
async function finish(){await page.evaluate(async()=>{for(const a of window.animations??[])a.finish();await window.transitions.at(-1)?.finished;});}

test('project title starts at the clicked duplicate and returns with filter, scroll and focus intact',async()=>{
  await fresh();
  await page.getByLabel('Project filter').fill('kept filter');
  await page.getByTestId('portal-column').evaluate(el=>el.scrollTop=80);
  const opener=page.getByTestId('main').getByTestId('portal-card-open-a');
  const source=await opener.locator('[data-project-title] [data-navigation-word="0"]').boundingBox();
  await opener.click();await pause();
  const sample=await page.evaluate(()=>{
    const title=document.querySelector('[data-testid="overview-header"] h1');
    const word=title.querySelector('[data-navigation-word="0"]');
    const matrix=new DOMMatrixReadOnly(getComputedStyle(document.documentElement,'::view-transition-group(roc-navigation-word-0)').transform);
    return {x:matrix.m41,y:matrix.m42,width:word.getBoundingClientRect().width*matrix.m11,
      focused:document.activeElement===title,duration:window.animations[0].effect.getTiming().duration};
  });
  assert.ok(Math.abs(sample.x-source.x)<1&&Math.abs(sample.y-source.y)<1,JSON.stringify({sample,source}));
  assert.ok(Math.abs(sample.width-source.width)<1);assert.equal(sample.focused,true);assert.equal(sample.duration,360);
  const outgoing=await page.evaluate(()=>getComputedStyle(document.documentElement,'::view-transition-old(roc-navigation-outgoing)').opacity);
  assert.equal(outgoing,'1','the rest of the portal is still painted on the first frame');
  await finish();
  await page.getByTestId('back').click();await expect(opener).toBeFocused();
  await expect(page.getByLabel('Project filter')).toHaveValue('kept filter');
  assert.equal(await page.getByTestId('portal-column').evaluate(el=>el.scrollTop),80);
});

test('accepted latest navigation wins, vetoed navigation leaves title and URL untouched',async()=>{
  await fresh();
  await page.getByTestId('main').getByTestId('portal-card-open-a').focus();
  await page.evaluate(()=>{window.go('a');window.go('b');});
  await expect(page.getByTestId('route')).toHaveText('b');
  await page.evaluate(async()=>{await new Promise(r=>setTimeout(r,450));});
  await expect(page.getByTestId('route')).toHaveText('b');
  await page.evaluate(()=>{window.addEventListener('roc:before-navigate',e=>e.preventDefault(),{once:true});window.go(null);});
  await expect(page.getByTestId('route')).toHaveText('b');
  assert.equal(new URL(page.url()).searchParams.get('project'),'b');
});

test('keyboard, reduced motion and resizing preserve immediate input',async()=>{
  await fresh();
  await page.getByTestId('main').getByTestId('portal-card-open-a').press('Enter');await pause();
  assert.equal(await page.evaluate(()=>window.animations[0].effect.getTiming().duration),288);
  await page.evaluate(()=>window.dispatchEvent(new Event('resize')));
  await expect(page.locator('html')).not.toHaveAttribute('data-shared-navigation');
  await page.getByTestId('back').click();await expect(page.getByTestId('main')).toBeVisible();
  await page.evaluate(async()=>{await window.transitions.at(-1)?.finished;window.transitions=[];});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.getByTestId('main').getByTestId('portal-card-open-a').click();await pause();
  const reduced=await page.evaluate(()=>({mode:document.documentElement.dataset.sharedNavigation,
    animations:window.animations.map(a=>({duration:a.effect.getTiming().duration,frames:a.effect.getKeyframes()}))}));
  assert.equal(reduced.mode,'reduced');assert.ok(reduced.animations.length>0);
  assert.ok(reduced.animations.every(a=>a.duration===150&&a.frames.every(f=>!f.transform)));
  await finish();
});

test('returning to the current route invalidates a deferred navigation before its guard resumes',async()=>{
  await fresh();
  await page.evaluate(()=>{
    window.addEventListener('roc:before-navigate',e=>{window.resumeOldNavigation=e.detail.defer();},{once:true});
    window.go('a');window.go(null);window.resumeOldNavigation();
  });
  await expect(page.getByTestId('route')).toHaveText('portal');
  await page.evaluate(()=>new Promise(r=>setTimeout(r,450)));
  await expect(page.getByTestId('route')).toHaveText('portal');
  assert.equal(new URL(page.url()).searchParams.get('project'),null);
});

test('native project navigation light and dark pixels', {skip:!process.env.ROC_PROJECT_CAPTURE},async()=>{
  await mkdir(process.env.ROC_PROJECT_CAPTURE,{recursive:true});
  for(const [theme,width] of [['light',1440],['dark',880]]){
    await fresh();await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setSize(width,720),width);
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await page.getByTestId('main').getByTestId('portal-card-open-a').click();await pause();
    for(const progress of [0,.35,1]){
      await page.evaluate(p=>{for(const a of window.animations)a.currentTime=Number(a.effect.getTiming().duration)*p;},progress);
      await page.screenshot({path:join(process.env.ROC_PROJECT_CAPTURE,`project-${theme}-${progress}.png`)});
    }
    await finish();
  }
});
