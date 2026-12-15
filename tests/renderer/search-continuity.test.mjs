import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-search-continuity-'));
  await buildViteRenderer({directory,style:'body{margin:0;background:var(--surface-app)}',script:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,domMax} from 'motion/react';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import {SearchPaletteModal} from './src/renderer/shell/SearchPaletteModal';
    import {useSearchGroups} from './src/renderer/shell/use-search-groups';
    window.transitions=[];
    const native=Element.prototype.startViewTransition;
    Element.prototype.startViewTransition=function(update){const vt=native.call(this,update);window.transitions.push(vt);return vt;};
    const ok=data=>({ok:true,data});
    const client={api:{
      research:{listProjects:async()=>ok([{id:'study',title:'项目甲',description:'研究目标样例',workspacePath:'/sample/folder'}])},
      skills:{list:async()=>ok([])},
      sessions:{search:async({query})=>query==='next'?new Promise(resolve=>{window.finishSessions=resolve;}):
        ok({items:[{id:query,threadId:query,threadTitle:query,role:'user',snippet:query}]})},
      files:{
        searchByName:async({query})=>query==='next'?new Promise(resolve=>{window.finishFiles=resolve;}):
          ok({query,matches:[{name:query,relativePath:query+'.tex'}]}),
        search:async({query})=>ok({query,matches:query==='next'?[]:[{relativePath:query+'.tex',line:1,column:1,preview:query}]})
      }
    }};
    function LiveSearch(){
      const [query,setQuery]=useState('old');
      window.changeQuery=value=>flushSync(()=>setQuery(value));
      const open=id=>{window.selected=id;};
      const groups=useSearchGroups({client,query,workspacePath:'/sample',projectId:'study',searchToken:0,
        concepts:[],conceptsLoaded:true,libraryItems:[],openFile:open,onOpenSession:open,onOpenProject:open});
      return <SearchPaletteModal open query={query} onQueryChange={setQuery} onClose={()=>{}} groups={groups}/>;
    }
    function Harness(){
      const [open,setOpen]=useState(false),[query,setQuery]=useState('paper'),[ids,setIds]=useState(['a','b','c','d']),[status,setStatus]=useState('ready');
      const [live,setLive]=useState(false);
      window.liveSearch=()=>flushSync(()=>setLive(true));
      if(live)return <LiveSearch/>;
      window.open=value=>flushSync(()=>setOpen(value));
      window.results=(next,state='ready')=>flushSync(()=>{setIds(next);setStatus(state);});
      return <><button data-testid="titlebar-search" style={{position:'absolute',left:180,top:8,width:28,height:28,borderRadius:8}} onClick={()=>setOpen(true)}>⌕</button>
        <SearchPaletteModal open={open} query={query} onQueryChange={setQuery} onClose={()=>setOpen(false)} groups={[{id:'papers',label:'文献',status,
          items:ids.map(id=>({id,title:id==='a'?'A long paper title remains readable across filtering and different widths':id,subtitle:'Original metadata',onOpen:()=>window.selected=id}))}]}/></>;
    }
    createRoot(document.getElementById('root')).render(<LazyMotion features={domMax}><MotionPreferenceProvider><Harness/></MotionPreferenceProvider></LazyMotion>);
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
async function fresh(){await page.reload();await page.getByTestId('titlebar-search').waitFor();await page.emulateMedia({reducedMotion:'no-preference'});}
async function settle(){await page.evaluate(async()=>{for(const a of document.getAnimations())if(a.playState!=='idle')a.finish();await Promise.allSettled(window.transitions.map(v=>v.finished));});}

test('search grows from its titlebar control and reverses at the visible frame',async()=>{
  await fresh();
  const result=await page.evaluate(()=>{
    const read=()=>{const r=document.querySelector('.overlay-motion-frame').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const trigger=document.querySelector('[data-testid="titlebar-search"]').getBoundingClientRect();
    window.open(true);
    for(const a of document.getAnimations()){a.pause();a.currentTime=0;}
    const first=read(),frame=document.querySelector('.overlay-motion-frame');
    const duration=frame.getAnimations()[0].effect.getTiming().duration;
    for(const a of document.getAnimations())a.currentTime=100;
    const middle=read();window.open(false);
    for(const a of document.getAnimations()){a.pause();a.currentTime=0;}
    const reverse=read();window.open(true);
    return {first,trigger:{x:trigger.x,y:trigger.y,width:trigger.width,height:trigger.height},middle,reverse,duration,same:frame===document.querySelector('.overlay-motion-frame')};
  });
  for(const key of ['x','y','width','height']){assert.ok(Math.abs(result.first[key]-result.trigger[key])<1,JSON.stringify(result));assert.ok(Math.abs(result.middle[key]-result.reverse[key])<1,JSON.stringify(result));}
  assert.equal(result.same,true);assert.equal(result.duration,280);await settle();
  await expect(page.getByTestId('search-palette-input')).toBeFocused();
  await page.keyboard.press('Escape');await expect(page.getByTestId('titlebar-search')).toBeFocused();await settle();
});

test('search results keep identity, trusted actions and stable active descendants through async filtering',async()=>{
  await fresh();await page.getByTestId('titlebar-search').click();await settle();
  const input=page.getByTestId('search-palette-input');await input.press('ArrowDown');await input.press('ArrowDown');
  const originalId=await page.getByTestId('search-item-c').getAttribute('id');
  await page.evaluate(()=>window.results(['c','b','a']));
  await page.waitForFunction(()=>window.transitions.length>0);
  await page.evaluate(async()=>{await window.transitions.at(-1).ready;for(const a of document.querySelector('[role=listbox]').getAnimations({subtree:true})){a.pause();a.currentTime=80;}});
  assert.equal(await page.getByTestId('search-item-c').getAttribute('id'),originalId);
  await expect(input).toBeFocused();
  const active=page.getByRole('option',{selected:true});await expect(input).toHaveAttribute('aria-activedescendant',await active.getAttribute('id'));
  await page.getByTestId('search-item-c').click({force:true});assert.equal(await page.evaluate(()=>window.selected),'c');await settle();
  await page.evaluate(()=>window.open(true));await settle();
  await page.evaluate(()=>window.results([],'loading'));await expect(page.getByRole('listbox')).toHaveAttribute('aria-busy','true');await settle();
  await page.evaluate(()=>window.results([],'unavailable'));await expect(page.getByText('该分组不可用')).toBeVisible();
  await input.fill('');await expect(page.getByTestId('search-palette-idle')).toBeVisible();await settle();
});

test('changing a query retires previous file and session matches before Enter and during slow reads',async()=>{
  await fresh();
  await page.evaluate(()=>window.liveSearch());
  const input=page.getByTestId('search-palette-input');
  await expect(page.getByTestId('search-item-session:old')).toBeVisible();
  await expect(page.getByTestId('search-item-name:old.tex')).toBeVisible();
  await expect(page.getByTestId('search-item-content:old.tex:1:1')).toBeVisible();
  await settle();
  const immediate=await input.evaluate(element=>{
    window.changeQuery('next');
    element.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    return {selected:window.selected??null,active:element.getAttribute('aria-activedescendant')};
  });
  assert.deepEqual(immediate,{selected:null,active:null});
  await page.waitForFunction(()=>window.finishSessions && window.finishFiles);
  await expect(page.getByRole('listbox')).toHaveAttribute('aria-busy','true');
  await expect(page.getByRole('option')).toHaveCount(0);
  await input.press('Enter');
  assert.equal(await page.evaluate(()=>window.selected),undefined);
  await page.evaluate(()=>window.finishFiles({ok:true,data:{query:'next',matches:[
    {name:'first',relativePath:'first.tex'},{name:'second',relativePath:'second.tex'}]}}));
  const second=page.getByTestId('search-item-name:second.tex');
  await expect(second).toBeVisible();
  await input.press('ArrowDown');
  await expect(second).toHaveAttribute('aria-selected','true');
  await page.evaluate(()=>window.finishSessions({ok:true,data:{items:[{id:'next',threadId:'next',threadTitle:'Next',role:'user',snippet:'next'}]}}));
  await expect(page.getByTestId('search-item-session:next')).toBeVisible();
  await settle();
  await expect(second).toHaveAttribute('aria-selected','true');
  await expect(input).toHaveAttribute('aria-activedescendant',await second.getAttribute('id'));
  await input.press('Enter');
  assert.equal(await page.evaluate(()=>window.selected),'second.tex');
});

test('empty search results retire all actions and clearing returns focus to the input',async()=>{
  await fresh();
  await page.evaluate(()=>window.liveSearch());
  const input=page.getByTestId('search-palette-input');
  await expect(page.getByTestId('search-item-session:old')).toBeVisible();
  await input.fill('next');
  await page.waitForFunction(()=>window.finishSessions && window.finishFiles);
  await page.evaluate(()=>{
    window.finishFiles({ok:true,data:{query:'next',matches:[]}});
    window.finishSessions({ok:true,data:{items:[]}});
  });
  await expect(page.getByRole('listbox')).toHaveAttribute('aria-busy','false');
  await expect(page.getByRole('option')).toHaveCount(0);
  await input.press('Enter');
  assert.equal(await page.evaluate(()=>window.selected),undefined);
  await page.getByRole('button',{name:'清空',exact:true}).click();
  await expect(input).toBeFocused();
  await expect(page.getByTestId('search-palette-idle')).toBeVisible();
});

test('palette finds the same project by its goal or folder as the portal',async()=>{
  await fresh();
  await page.evaluate(()=>window.liveSearch());
  const input=page.getByTestId('search-palette-input');
  for(const keyword of ['研究目标样例','FOLDER']){
    await input.fill(keyword);
    await expect(page.getByTestId('search-item-project:study')).toBeVisible();
    await input.press('Enter');
    assert.equal(await page.evaluate(()=>window.selected),'study');
    await page.evaluate(()=>{window.selected=null;});
  }
});

test('reduced search uses opacity only and native resizing settles the opening',async()=>{
  await fresh();await page.emulateMedia({reducedMotion:'reduce'});
  const animations=await page.evaluate(()=>{window.open(true);return document.querySelector('.overlay-motion-frame').getAnimations().map(a=>({duration:a.effect.getTiming().duration,frames:a.effect.getKeyframes()}));});
  assert.ok(animations.length>0);assert.ok(animations.every(a=>a.duration===150&&a.frames.every(f=>f.transform===undefined)));await settle();
  await page.evaluate(()=>window.open(false));await settle();await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{window.open(true);for(const a of document.getAnimations()){a.pause();a.currentTime=60;}});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1100,700));
  await expect(page.locator('.overlay-motion-frame')).toHaveCSS('transform','none');await settle();
});

test('Enter activates the announced result while new membership awaits capture',async()=>{
  await fresh();await page.getByTestId('titlebar-search').click();await settle();
  const chosen=await page.evaluate(()=>{
    const input=document.querySelector('[data-testid="search-palette-input"]');
    window.results(['d','c','b']);
    const announced=document.getElementById(input.getAttribute('aria-activedescendant')).dataset.testid;
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    return {announced,selected:window.selected};
  });
  assert.equal(chosen.announced,'search-item-a');assert.equal(chosen.selected,'a');await settle();
});

test('capture search in light and dark',{skip:!process.env.ROC_SEARCH_CAPTURE},async()=>{
  await mkdir(process.env.ROC_SEARCH_CAPTURE,{recursive:true});
  for(const theme of ['light','dark']){await fresh();await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await page.emulateMedia({colorScheme:theme});
    await page.evaluate(()=>{window.open(true);for(const a of document.getAnimations()){a.pause();a.currentTime=0;}});
    for(const p of [0,.5,1]){await page.evaluate(p=>{for(const a of document.getAnimations())a.currentTime=280*p;},p);await page.screenshot({path:join(process.env.ROC_SEARCH_CAPTURE,theme+'-'+p+'.png')});}await settle();}
});
