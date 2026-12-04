import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-attachment-continuity-'));
  await buildViteRenderer({directory, style: 'body{margin:0}#root{padding:24px}.assistant-composer{width:520px}', script: `
    import React, {useCallback,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {AssistantComposer} from './src/renderer/assistant/composer';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    const canvas=document.createElement('canvas');canvas.width=canvas.height=16;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#888';ctx.fillRect(0,0,16,16);
    const images=['a.png','A long attachment filename with spaces.png','c.png','d.png'].map((name,index)=>({
      kind:'image',source:'drop',name,mediaType:'image/png',sizeBytes:3,data:'cG5n',previewUrl:index===2?null:canvas.toDataURL()
    }));
    window.transitions=[];
    const native=Element.prototype.startViewTransition;
    Element.prototype.startViewTransition=function(update){const vt=native.call(this,update);window.transitions.push(vt);return vt;};
    function Harness(){
      const [scope,setScope]=useState(0),[draft,setDraft]=useState({text:'Keep this draft',attachments:images.slice(0,3)});
      const change=useCallback(update=>setDraft(update),[scope]);
      window.change=ids=>flushSync(()=>setDraft(d=>({...d,attachments:ids.map(id=>images[id])})));
      window.changeScope=()=>flushSync(()=>{setScope(s=>s+1);setDraft({text:'New scope',attachments:[]});});
      window.draft=draft;
      return <><button data-testid="outside">Outside</button><AssistantComposer mode="chat" onModeChange={()=>{}} draft={draft} onDraftChange={change}
        skills={[]} imageInputSupported sending={false} running={false} replyMode={false} onSend={async()=>true} onStop={()=>{}}
        model={{choices:[],currentKey:null,label:'Model',pending:false,error:null,onSelect:()=>{},onOpenSettings:()=>{}}}/></>;
    }
    createRoot(document.getElementById('root')).render(<MotionPreferenceProvider><Harness/></MotionPreferenceProvider>);
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page = await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5000);
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
const strip = () => page.locator('.assistant-attachment-strip');
async function fresh(){await page.reload();await page.getByRole('button',{name:'移除附件 a.png',exact:true}).waitFor();await page.emulateMedia({reducedMotion:'no-preference'});}
async function change(ids){
  const count=await page.evaluate(()=>window.transitions.length);
  await page.evaluate(ids=>window.change(ids),ids);
  await page.waitForFunction(count=>window.transitions.length>count,count);
  await page.evaluate(async()=>{await window.transitions.at(-1).ready;window.animations=document.querySelector('.assistant-attachment-strip').getAnimations({subtree:true});for(const a of window.animations){a.pause();a.currentTime=0;}});
}
async function finish(){await page.evaluate(async()=>{for(const a of window.animations??[])if(a.playState!=='idle')a.finish();await window.transitions.at(-1)?.finished;});}
const chip = name => page.locator('.assistant-attachment').filter({has:page.getByTitle(name,{exact:true})});
async function sample(name){return chip(name).evaluate(node=>{
  const root=node.closest('.assistant-attachment-strip'),bounds=root.getBoundingClientRect(),rect=node.getBoundingClientRect();
  const name=node.style.getPropertyValue('--list-frame-name'),s=getComputedStyle(root,'::view-transition-group('+name+')'),m=new DOMMatrixReadOnly(s.transform);
  return {x:bounds.x+m.e,y:bounds.y+m.f,width:parseFloat(s.width)*m.a,height:parseFloat(s.height)*m.d,hit:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
});}

test('attachment removal preserves first geometry, live native controls and focused deletion',async()=>{
  await fresh();const old=await chip('c.png').boundingBox();await change([1,2]);const first=await sample('c.png');
  for(const key of ['x','y','width','height'])assert.ok(Math.abs(first[key]-old[key])<1,JSON.stringify({first,old}));
  const button=page.getByRole('button',{name:'移除附件 c.png',exact:true});
  await button.evaluate(node=>node.addEventListener('click',e=>window.trusted=e.isTrusted));
  await button.click();await expect(button).toHaveCount(0);
  assert.equal(await page.evaluate(()=>window.trusted),true);
  await expect(page.getByTestId('assistant-composer-input')).toBeFocused();
  assert.deepEqual(await page.evaluate(()=>window.draft.attachments.map(a=>a.name)),['A long attachment filename with spaces.png']);
  await expect(page.getByTestId('assistant-composer-input')).toHaveValue('Keep this draft');
});
test('attachment reversal starts from its current frame and a scope change cancels outgoing state',async()=>{
  await fresh();await change([2,0,1]);await page.evaluate(()=>{for(const a of window.animations)a.currentTime=100;});
  const middle=await sample('c.png');await change([0,1,2]);const reverse=await sample('c.png');
  assert.ok(Math.abs(reverse.x-middle.x)<1,JSON.stringify({middle,reverse}));await finish();
  await change([1,2]);await page.getByTestId('outside').focus();await page.evaluate(()=>window.changeScope());
  await expect(page.getByTestId('assistant-composer-attachments')).toHaveCount(0);
  await expect(page.getByTestId('outside')).toBeFocused();await expect(page.getByTestId('assistant-composer-input')).toHaveValue('New scope');
  await expect(strip()).not.toHaveAttribute('data-list-motion','active');
});
test('attachment empty, insertion, scroll and reduced preference retain correct final state',async()=>{
  await fresh();await change([]);await finish();await expect(page.getByTestId('assistant-composer-attachments')).toHaveCount(0);
  await page.emulateMedia({reducedMotion:'reduce'});await expect(page.locator('html')).toHaveAttribute('data-motion-reduced','true');
  await change([0,1,2,3]);
  const frames=await strip().evaluate(root=>root.getAnimations({subtree:true}).map(a=>({duration:a.effect.getTiming().duration,frames:a.effect.getKeyframes()})));
  assert.ok(frames.length>0);assert.ok(frames.every(a=>a.duration===150&&a.frames.every(f=>f.transform===undefined)));await finish();
  await page.emulateMedia({reducedMotion:'no-preference'});await change([3,2,1,0]);
  await page.getByTestId('assistant-composer-attachments').evaluate(node=>node.scrollLeft=100);
  await expect(strip()).not.toHaveAttribute('data-list-motion','active');
  await expect(page.locator('.assistant-attachment')).toHaveCount(4);
});
test('attachment containment preserves static layout and external resize settles motion',async()=>{
  await fresh();
  const geometry=await page.evaluate(()=>{
    const strip=document.querySelector('.assistant-attachment-strip');
    const read=()=>[...document.querySelectorAll('.assistant-attachment,[data-testid=assistant-composer-input],[data-testid=assistant-composer-options]')].map(node=>node.getBoundingClientRect().toJSON());
    const current=read();strip.style.display='block';const baseline=read();strip.style.removeProperty('display');
    return {current,baseline};
  });
  assert.deepEqual(geometry.current,geometry.baseline);
  await change([1,2]);
  await page.getByTestId('assistant-composer').evaluate(node=>node.style.width='400px');
  await expect(strip()).not.toHaveAttribute('data-list-motion','active');
  await expect(page.locator('.assistant-attachment')).toHaveCount(2);
});
test('capture attachment light and dark endpoints',{skip:!process.env.ROC_ATTACHMENT_CAPTURE},async()=>{
  await mkdir(process.env.ROC_ATTACHMENT_CAPTURE,{recursive:true});
  for(const theme of ['light','dark']){await fresh();await page.emulateMedia({colorScheme:theme});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await change([1,2]);
    for(const p of [0,.5,1]){await page.evaluate(p=>{for(const a of window.animations)a.currentTime=p*280;},p);await page.screenshot({path:join(process.env.ROC_ATTACHMENT_CAPTURE,theme+'-'+p+'.png')});}await finish();}
});
