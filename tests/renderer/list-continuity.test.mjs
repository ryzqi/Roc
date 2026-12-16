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
  directory=await mkdtemp(join(tmpdir(),'roc-list-continuity-'));
  await buildViteRenderer({directory,style:'body{margin:0}#root{height:100vh}',script:`
    import React,{useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {SharedTitle} from './src/renderer/shared/SharedTitle';
    import {ListMotion} from './src/renderer/shared/ListMotion';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    window.transitions=[];
    const native=Element.prototype.startViewTransition;
    Element.prototype.startViewTransition=function(update){const vt=native.call(this,update);window.transitions.push(vt);return vt;};
    function Harness(){
      const root=useRef(null); const [ids,setIds]=useState(['a','b','c','d','e','f']);const [layout,setLayout]=useState('list');
      window.change=(next,mode=layout)=>flushSync(()=>{setIds(next);setLayout(mode);});
      return <><input aria-label="Search"/><div ref={root} data-testid="list" style={{height:480,width:600,overflow:'auto',margin:24}}>
        <ListMotion regionRef={root} ids={ids} layout={layout} scope="fixture">
          <div style={{display:'grid',gridTemplateColumns:layout==='cards'?'repeat(2,1fr)':'1fr',gap:8}}>
            {ids.map(id=><button key={id} data-motion-row={id} data-testid={id} style={{height:64,textAlign:'left',background:'var(--surface-raised)',borderRadius:8,padding:12}}
              onClick={e=>{window.clicked=id;window.trusted=e.isTrusted;}} onDoubleClick={e=>window.double=e.isTrusted} onContextMenu={e=>{e.preventDefault();window.context=e.isTrusted;}}><span><SharedTitle>{id==='a'?'A long title retains its own identity through filtering':id}</SharedTitle></span></button>)}
          </div>
          {ids.length===0&&<p data-testid="empty">No results</p>}
        </ListMotion>
      </div></>;
    }
    createRoot(document.getElementById('root')).render(<MotionPreferenceProvider><Harness/></MotionPreferenceProvider>);
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5000);
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
async function fresh(){await page.reload();await page.getByTestId('a').waitFor();await page.emulateMedia({reducedMotion:'no-preference'});}
async function change(ids,layout='list'){
  const n=await page.evaluate(()=>window.transitions.length);
  await page.evaluate(({ids,layout})=>window.change(ids,layout),{ids,layout});
  await page.waitForFunction(n=>window.transitions.length>n,n);
  await page.evaluate(async()=>{await window.transitions.at(-1).ready;window.animations=document.querySelector('[data-testid="list"]').getAnimations({subtree:true});for(const a of window.animations){a.pause();a.currentTime=0;}});
}
async function finish(){await page.evaluate(async()=>{for(const a of window.animations??[])if(a.playState!=='idle')a.finish();await window.transitions.at(-1)?.finished;});}
const sample=id=>page.evaluate(id=>{
  const root=document.querySelector('[data-testid="list"]');const node=document.querySelector('[data-motion-row="'+id+'"]');
  const name=node.style.getPropertyValue('--list-frame-name');const r=root.getBoundingClientRect();const b=node.getBoundingClientRect();
  const style=getComputedStyle(root,'::view-transition-group('+name+')');
  const m=new DOMMatrixReadOnly(style.transform), origin=style.transformOrigin.split(' ').map(parseFloat);
  return {x:r.left+m.e+origin[0]*(1-m.a),y:r.top+m.f+origin[1]*(1-m.d),width:parseFloat(style.width)*m.a,height:parseFloat(style.height)*m.d,radius:parseFloat(style.borderTopLeftRadius)*m.a,hit:{x:b.x,y:b.y,width:b.width,height:b.height},animations:root.getAnimations({subtree:true}).length};
},id);

test('filtering keeps the first frame, moves retained identities and preserves committed hit areas',async()=>{
  await fresh();const old=await page.getByTestId('c').boundingBox();
  await change(['c','e']);const first=await sample('c');
  assert.ok(Math.abs(first.y-old.y)<1,JSON.stringify({first,old}));
  assert.equal(first.hit.y,old.y-144);assert.ok(first.animations>0);
  await page.mouse.click(first.hit.x+10,first.hit.y+10);assert.equal(await page.evaluate(()=>window.clicked),'c');
  assert.equal(await page.evaluate(()=>window.trusted),true);
  await page.mouse.dblclick(first.hit.x+24,first.hit.y+30);assert.equal(await page.evaluate(()=>window.double),true);
  await page.mouse.click(first.hit.x+24,first.hit.y+30,{button:'right'});assert.equal(await page.evaluate(()=>window.context),true);
  await finish();assert.deepEqual(await page.getByTestId('c').boundingBox(),first.hit);
  const replay=await page.getByTestId('c').evaluate(node=>node.getAnimations().filter(a=>
    a instanceof CSSTransition&&['background-color','opacity'].includes(a.transitionProperty)).map(a=>a.transitionProperty));
  assert.deepEqual(replay,[],'returning paint to the live row cannot start a second fade');
  await change([]);await expect(page.getByTestId('empty')).toBeVisible();await finish();
  await change(['a','b','c','d','e','f']);
  const restored=await page.evaluate(()=>window.animations.filter(a=>a.effect.pseudoElement?.startsWith('::view-transition-new'))
    .map(a=>({opacity:Number(a.effect.getKeyframes()[0].opacity),end:a.effect.getComputedTiming().endTime})));
  assert.ok(restored.length>=6);
  assert.ok(restored.every(frame=>frame.opacity>=.6&&frame.end<=150),JSON.stringify(restored));
  await finish();
});
test('a rapid reversal starts at the visible frame and stale changes cannot win',async()=>{
  await fresh();await change(['c','a','b','d','e','f']);
  await page.evaluate(()=>{for(const a of window.animations)a.currentTime=100;});const middle=await sample('c');
  await change(['a','b','c','d','e','f']);const reversed=await sample('c');
  assert.ok(Math.abs(reversed.y-middle.y)<1,JSON.stringify({middle,reversed}));await finish();
  await page.evaluate(()=>{window.change(['e']);window.change(['f']);});await expect(page.getByTestId('f')).toBeVisible();await expect(page.getByTestId('e')).toHaveCount(0);
});
test('grid cross-row paths leave and re-enter at row edges without crossing other cells',async()=>{
  await fresh();await change(['a','b','c','d','e','f'],'cards');await finish();
  await change(['d','a','b','c','e','f'],'cards');
  const frames=await page.getByTestId('list').evaluate(root=>root.getAnimations({subtree:true}).filter(a=>a.effect.pseudoElement?.startsWith('::view-transition-group')).map(a=>a.effect.getKeyframes()));
  assert.ok(frames.some(f=>f.length===6&&f[2].opacity==='0'&&f[3].opacity==='0'));await finish();
});
test('list to cards preserves endpoint rectangles and separates wrapped title baselines',async()=>{
  await fresh();const old=await page.getByTestId('a').boundingBox();
  await change(['a','b','c','d','e','f'],'cards');const first=await sample('a');
  for(const key of ['x','y','width','height'])assert.ok(Math.abs(first[key]-old[key])<1,JSON.stringify({first,old}));
  assert.ok(Math.abs(first.radius-8)<.1,JSON.stringify(first));
  for(let time=0;time<=280;time+=28){
    const overlaps=await page.evaluate(time=>{
      for(const a of window.animations)a.currentTime=time;
      const root=document.querySelector('[data-testid="list"]');
      const words=[...document.querySelectorAll('[data-testid="a"] [data-navigation-word]')].map(word=>{
        const s=getComputedStyle(root,'::view-transition-group('+word.style.viewTransitionName+')'),m=new DOMMatrixReadOnly(s.transform);
        return {x:m.e,y:m.f,w:parseFloat(s.width)*m.a,h:parseFloat(s.height)*m.d,text:word.textContent};
      });
      return words.flatMap((a,i)=>words.slice(i+1).filter(b=>Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)>1&&Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)>1).map(b=>[a.text,b.text]));
    },time);
    assert.deepEqual(overlaps,[],`title collision at ${time}ms`);
  }
  await finish();
});
test('live reduced motion, scroll and resize stop geometry without stale data or focus loss',async()=>{
  await fresh();await page.getByLabel('Search').focus();await change(['c','a','b']);
  await page.emulateMedia({reducedMotion:'reduce'});await expect(page.getByTestId('list')).not.toHaveAttribute('data-list-motion','active');
  await change(['b','c','a']);
  const timings=await page.getByTestId('list').evaluate(root=>root.getAnimations({subtree:true}).map(a=>({duration:a.effect.getTiming().duration,frames:a.effect.getKeyframes()})));
  assert.ok(timings.length>0);assert.ok(timings.every(a=>a.duration===150&&a.frames.every(f=>f.transform===undefined)));
  await finish();await expect(page.getByLabel('Search')).toBeFocused();
  await page.emulateMedia({reducedMotion:'no-preference'});await change(['a','b','c']);
  await page.getByTestId('list').evaluate(root=>root.dispatchEvent(new Event('scroll')));await expect(page.getByTestId('list')).not.toHaveAttribute('data-list-motion','active');
  await change(['c','a','b']);await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(960,700));
  await expect(page.getByTestId('list')).not.toHaveAttribute('data-list-motion','active');
});
test('native light and dark list captures',{skip:!process.env.ROC_LIST_CAPTURE},async()=>{
  await mkdir(process.env.ROC_LIST_CAPTURE,{recursive:true});
  for(const scheme of ['light','dark']){await fresh();await page.emulateMedia({colorScheme:scheme});await page.evaluate(s=>document.documentElement.dataset.theme=s,scheme);await change(['c','a','d','b'],'cards');
    for(const progress of [0,.5,1]){await page.evaluate(p=>{for(const a of window.animations)a.currentTime=280*p;},progress);await page.screenshot({path:join(process.env.ROC_LIST_CAPTURE,scheme+'-'+progress+'.png')});}await finish();}
});
