import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
const captures = '.artifacts/continuity-item-3-timeline';
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-timeline-motion-'));
  await mkdir(captures, {recursive: true});
  await buildViteRenderer({directory, style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-app)}', script: `
    import React,{useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {StatusPillHeader} from './src/renderer/assistant/StatusPillHeader';
    import {ExecutionTimelineDrawer} from './src/renderer/assistant/ExecutionTimelineDrawer';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import './src/renderer/assistant/assistant-workspace.css';
    function Fixture(){
      const [state,setState]=useState({open:false,focus:false,count:8});
      const triggerRef=useRef(null);
      window.patchTimeline=patch=>flushSync(()=>setState(value=>({...value,...patch})));
      return <div data-testid="column" style={{position:'relative',margin:40,width:400,height:520,background:'var(--surface-rail)'}}>
        <div style={{position:'relative'}}>
          <StatusPillHeader projectName="项目" conversationTitle={null} runStatus="idle" statusLabel={null}
            messageCount={state.count} timelineOpen={state.open} timelineTriggerRef={triggerRef}
            onToggleTimeline={()=>setState(value=>({...value,open:!value.open,focus:true}))}/>
          <ExecutionTimelineDrawer open={state.open} triggerRef={triggerRef} focusOnOpen={state.focus}
            onClose={()=>setState(value=>({...value,open:false}))}>
            {state.count===0?null:<><button data-testid="first-action">重新检查</button><details data-testid="receipt"><summary>运行记录</summary>
              <input data-testid="retained-input" defaultValue="尚未提交"/></details>
              {Array.from({length:state.count},(_,index)=><p key={index} style={{margin:'12px 0'}}>第 {index+1} 条记录：长标题与详情应保留原有排版和滚动。</p>)}
              <button data-testid="last-action">打开最后一项</button></>}
          </ExecutionTimelineDrawer>
        </div>
        <textarea data-testid="composer" style={{position:'absolute',bottom:24,left:24}} defaultValue="未发送的草稿"/>
        <button data-testid="external" style={{position:'absolute',bottom:24,right:24}}>其他操作</button>
      </div>;
    }
    const root=createRoot(document.getElementById('root'));let epoch=0;
    window.mountTimeline=()=>flushSync(()=>root.render(<MotionPreferenceProvider><Fixture key={++epoch}/></MotionPreferenceProvider>));
    window.mountTimeline();
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640,titleBarStyle:'hiddenInset',
      webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.waitForFunction(()=>typeof window.mountTimeline==='function');
});
after(async()=>{
  try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}
  assert.deepEqual(errors,[]);
});
const panel=()=>page.getByTestId('assistant-execution-timeline');
const position=()=>page.locator('.assistant-timeline-position');
const settle=()=>page.evaluate(async()=>{
  await Promise.allSettled([...document.querySelectorAll('.assistant-timeline-frame,.assistant-execution-timeline')]
    .flatMap(element=>element.getAnimations()).map(animation=>animation.finished));
});
const fresh=async()=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{document.documentElement.dataset.theme='light';window.mountTimeline();});
};

test('the same opaque frame expands from the pill to the original panel rectangle without moving hit targets',async()=>{
  await fresh();
  const result=await page.evaluate(()=>{
    document.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    const trigger=document.querySelector('[data-testid=assistant-status-pill]');
    const before=trigger.getBoundingClientRect().toJSON();
    trigger.click();
    window.patchTimeline({open:true,focus:true});
    const frame=document.querySelector('.assistant-timeline-frame'),panel=document.querySelector('.assistant-execution-timeline');
    window.timelineFrame=frame;
    const animation=frame.getAnimations()[0];animation.pause();animation.currentTime=0;
    const start=frame.getBoundingClientRect().toJSON();
    animation.currentTime=animation.effect.getTiming().duration;
    const end=frame.getBoundingClientRect().toJSON(),target=panel.getBoundingClientRect().toJSON();
    const result={before,start,end,target,duration:animation.effect.getTiming().duration,
      hit:trigger.getBoundingClientRect().toJSON(),background:getComputedStyle(frame).backgroundColor,
      transforms:panel.getAnimations().flatMap(a=>a.effect.getKeyframes()).filter(f=>'transform' in f)};
    animation.finish();return result;
  });
  for(const key of ['left','top','width','height']){
    assert.ok(Math.abs(result.before[key]-result.start[key])<.6,JSON.stringify(result));
    assert.ok(Math.abs(result.end[key]-result.target[key])<.1,JSON.stringify(result));
  }
  assert.equal(result.duration,280);assert.deepEqual(result.hit,result.before);
  assert.match(result.background,/^rgb\(/);assert.deepEqual(result.transforms,[]);
  await expect(page.getByTestId('first-action')).toBeFocused();await settle();
});

test('closing retains content, scroll and expanded state and rapid reversal starts at the current frame',async()=>{
  await fresh();await page.getByTestId('assistant-status-pill').click();await settle();
  await page.getByTestId('receipt').locator('summary').click();
  await page.getByTestId('retained-input').fill('保留修改');
  const result=await page.evaluate(()=>{
    const panel=document.querySelector('.assistant-execution-timeline'),frame=document.querySelector('.assistant-timeline-frame');
    const input=document.querySelector('[data-testid=retained-input]');
    panel.scrollTop=80;const scroll=panel.scrollTop;
    window.patchTimeline({open:false});
    const closing=frame.getAnimations()[0];closing.pause();closing.currentTime=100;
    const before=frame.getBoundingClientRect().toJSON();
    const inert=panel.parentElement.inert;
    window.patchTimeline({open:true,focus:false});
    const opening=frame.getAnimations()[0];opening.pause();opening.currentTime=0;
    const after=frame.getBoundingClientRect().toJSON();opening.finish();
    return {before,after,inert,same:frame===document.querySelector('.assistant-timeline-frame'),
      inputSame:input===document.querySelector('[data-testid=retained-input]'),value:input.value,
      scroll,afterScroll:panel.scrollTop,disclosed:document.querySelector('details').open};
  });
  for(const key of ['left','top','width','height'])assert.ok(Math.abs(result.before[key]-result.after[key])<.6,JSON.stringify(result));
  assert.equal(result.inert,true);assert.equal(result.same,true);assert.equal(result.inputSame,true);
  assert.equal(result.value,'保留修改');assert.equal(result.disclosed,true);assert.equal(result.afterScroll,result.scroll);
  await settle();await page.evaluate(()=>window.patchTimeline({open:false}));
  await expect(position()).toBeHidden();await expect(panel()).toHaveCount(1);
  await page.evaluate(()=>window.patchTimeline({open:true,focus:false}));await settle();
  await expect(page.getByTestId('retained-input')).toHaveValue('保留修改');
});

test('keyboard opening is shorter; automatic opening preserves editing focus and Tab dismisses without a focus trap',async()=>{
  await fresh();await page.getByTestId('assistant-status-pill').focus();await page.keyboard.press('Enter');
  const durations=await page.locator('.assistant-timeline-frame').evaluate(el=>el.getAnimations().map(a=>a.effect.getTiming().duration));
  assert.deepEqual(durations,[224]);await expect(page.getByTestId('first-action')).toBeFocused();await settle();
  await page.getByTestId('last-action').focus();await page.keyboard.press('Tab');
  await expect(page.getByTestId('composer')).toBeFocused();await expect(position()).toHaveAttribute('inert','');
  await expect(position()).toBeHidden();
  await page.evaluate(()=>window.patchTimeline({open:true,focus:false}));
  await expect(page.getByTestId('composer')).toBeFocused();await expect(page.getByTestId('composer')).toHaveValue('未发送的草稿');
  await settle();await page.getByTestId('external').click();await expect(page.getByTestId('external')).toBeFocused();
  await expect(position()).toBeHidden();
});

test('live reduced motion removes transforms and close remains a 150ms opacity-only transition',async()=>{
  await fresh();await page.getByTestId('assistant-status-pill').click();
  await page.emulateMedia({reducedMotion:'reduce'});await expect(position()).toHaveAttribute('data-motion-reduced','true');
  await expect(page.locator('.assistant-timeline-frame')).toHaveCSS('transform','none');await settle();
  const result=await page.evaluate(()=>{
    window.patchTimeline({open:false});
    return [...document.querySelectorAll('.assistant-timeline-frame,.assistant-execution-timeline')].flatMap(el=>el.getAnimations())
      .map(a=>({duration:a.effect.getTiming().duration,frames:a.effect.getKeyframes()}));
  });
  assert.ok(result.length>0);assert.ok(result.every(a=>a.duration===150&&a.frames.every(f=>!('transform' in f)&&!('maskSize' in f))),JSON.stringify(result));
  await expect(position()).toBeHidden();
});

test('empty and asynchronously populated panels keep static resize behavior and fit narrow light/dark columns',async t=>{
  const clipSource=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  for(const theme of ['light','dark'])for(const width of [320,400]){
    await fresh();await page.evaluate(({theme,width})=>{
      document.documentElement.dataset.theme=theme;document.querySelector('[data-testid=column]').style.width=width+'px';
      window.patchTimeline({open:true,focus:true,count:0});
    },{theme,width});
    await expect(panel()).toBeFocused();await settle();
    await page.evaluate(()=>window.patchTimeline({count:24}));
    await expect(page.getByTestId('last-action')).toBeAttached();await settle();
    const geometry=await panel().evaluate(el=>({width:el.offsetWidth,height:el.offsetHeight,scroll:el.scrollHeight,dpr:devicePixelRatio}));
    assert.ok(geometry.width<width&&geometry.scroll>geometry.height);assert.equal(geometry.dpr,2);
    const clip=await page.evaluate(source=>(0,eval)(source)({viewport:true}),clipSource);
    assert.equal(clip.cut,0,JSON.stringify(clip.issues));
    await page.screenshot({path:join(captures,`${theme}-${width}.png`)});
    t.diagnostic(`${theme} ${width}: cut=0`);
  }
  await page.evaluate(()=>{
    window.patchTimeline({open:false});window.patchTimeline({open:true});
    document.querySelector('[data-testid=column]').style.width='360px';
  });
  await expect.poll(()=>page.locator('.assistant-timeline-frame').evaluate(el=>el.getAnimations().length)).toBe(0);
  await expect(page.locator('.assistant-timeline-frame')).toHaveCSS('transform','none');
});
