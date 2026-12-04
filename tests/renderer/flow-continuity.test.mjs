import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron,expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
let directory,app,page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-flow-continuity-'));
  await buildViteRenderer({directory,style:'body{margin:0}#root{padding:24px}.flow{width:400px}.flow p{margin:0;line-height:24px}',script:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,domMax} from 'motion/react';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import {DisclosurePanel} from './src/renderer/shared/DisclosurePanel';
    import {ActivityBlockShell} from './src/renderer/assistant/blocks/activity-shell';
    import {ActionStatus,FeedbackMotion} from './src/renderer/shared/action-status';
    import {DetailsMotion} from './src/renderer/shared/DetailsMotion';
    import {TextField} from './src/renderer/shared/form-ui';
    import {ChevronDown} from 'reicon-react/icons/ChevronDown';
    window.transitions=[];
    const native=Element.prototype.startViewTransition;
    Element.prototype.startViewTransition=function(update){const controls=[...this.querySelectorAll('input,summary')].map(node=>({node,name:node.style.viewTransitionName,before:node.getBoundingClientRect().toJSON()}));const vt=native.call(this,window.holdCapture?()=>new Promise(resolve=>{window.releaseCapture=()=>resolve(update());}):update);window.transitions.push({vt,root:this,controls});return vt;};
    function Fixture(){
      const [open,setOpen]=useState(false),[second,setSecond]=useState(false),[error,setError]=useState(null);
      const [multi,setMulti]=useState([null,null]),[issues,setIssues]=useState([null,null]),[draft,setDraft]=useState('草稿');
      window.change=(a,b=false)=>flushSync(()=>{setOpen(a);setSecond(b);});
      window.fail=value=>flushSync(()=>setError(value));
      window.multi=value=>flushSync(()=>setMulti(value));
      window.issues=value=>flushSync(()=>setIssues(value));
      window.calls=0;
      return <main className="flow" data-testid="flow">
        <DisclosurePanel summary="检索详情" testId="disclosure" open={open} onOpenChange={setOpen}>
          <p>完整长文本保留原始排版与宽度。Complete source text retains its wrapping and content.</p>
          <input aria-label="备注" defaultValue="保留草稿"/>
        </DisclosurePanel>
        <div data-item-index="0"><ActivityBlockShell testId="activity" icon={ChevronDown} title="工具详情" open={second} onToggle={setSecond}>
          <p>工具结果</p><input aria-label="工具草稿" defaultValue="结果草稿"/>
        </ActivityBlockShell></div>
        <FeedbackMotion>{error===null?null:<ActionStatus state="error" errorId={error} testId="error">{error}<button onClick={()=>window.calls++}><span>重试</span></button></ActionStatus>}</FeedbackMotion>
        <FeedbackMotion>{multi[0]===null?null:<ActionStatus state="error">{multi[0]}</ActionStatus>}</FeedbackMotion>
        <FeedbackMotion>{multi[1]===null?null:<ActionStatus state="error">{multi[1]}</ActionStatus>}</FeedbackMotion>
        <div>
          <TextField label="字段一" testId="field-one" value={draft} onChange={setDraft} issue={issues[0]}/>
          <TextField label="字段二" testId="field-two" value="" onChange={()=>{}} issue={issues[1]}/>
          <p data-testid="field-neighbor">后续字段</p>
        </div>
        <DetailsMotion data-testid="native" ref={node=>{window.details=node;}} onToggle={e=>{window.lastToggle=e.currentTarget.open;}}>
          <summary>原生记录<button onClick={()=>window.calls++}>摘要操作</button></summary>
          <input aria-label="记录草稿" defaultValue="原文"/>
          {Array.from({length:500},(_,i)=><p key={i} data-history-row={i}>历史记录 {i}</p>)}
        </DetailsMotion>
        <p data-testid="neighbor">相邻内容保留同一个元素</p>
        <button data-testid="action" onClick={e=>{window.calls++;window.trusted=e.isTrusted;}}><span>继续</span></button>
      </main>;
    }
    createRoot(document.getElementById('root')).render(<LazyMotion features={domMax} strict><MotionPreferenceProvider><Fixture/></MotionPreferenceProvider></LazyMotion>);
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
async function fresh(){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(880,640));await page.reload();await page.getByTestId('neighbor').waitFor();await page.emulateMedia({reducedMotion:'no-preference'});}
async function capture(update,arg){
  const n=await page.evaluate(()=>window.transitions.length);
  await page.evaluate(update,arg);
  await page.waitForFunction(n=>window.transitions.length>n,n);
  await page.evaluate(async n=>{
    await Promise.allSettled(window.transitions.slice(n).map(({vt})=>vt.ready));
    window.animations=document.getAnimations();for(const a of window.animations){a.pause();a.currentTime=0;}
  },n);
}
async function change(a,b=false){await capture(({a,b})=>window.change(a,b),{a,b});}
async function finish(){await page.evaluate(async()=>{for(const a of window.animations??[])if(a.playState!=='idle')a.finish();await Promise.allSettled(window.transitions.map(({vt})=>vt.finished));});}
const sample=(testId='neighbor')=>page.getByTestId(testId).evaluate(node=>{
  const root=node.closest('[data-list-motion]'),rect=node.getBoundingClientRect();
  if(!root)return {active:false,hit:rect.y};
  const style=getComputedStyle(root,'::view-transition-group('+node.style.viewTransitionName+')'),m=new DOMMatrixReadOnly(style.transform);
  return {active:true,visual:root.getBoundingClientRect().y+m.f,hit:rect.y,name:node.style.viewTransitionName};
});
test('disclosure shares sibling pixels with fixed final layout and supports a current-frame reversal',async()=>{
  await fresh();const before=await page.getByTestId('neighbor').boundingBox();
  await change(true);const first=await sample();assert.equal(first.active,true);assert.ok(first.name);assert.ok(Math.abs(first.visual-before.y)<1,JSON.stringify({first,before}));assert.ok(first.hit>before.y+50);
  const heights=await page.getByTestId('disclosure').evaluate(node=>{const h=[];for(const time of [0,70,140,210,280]){for(const a of window.animations)a.currentTime=time;h.push(node.getBoundingClientRect().height);}return h;});
  assert.ok(Math.max(...heights)-Math.min(...heights)<.1);
  await page.evaluate(()=>{for(const a of window.animations)a.currentTime=100;});const middle=await sample();
  await change(false);const reversed=await sample();assert.ok(Math.abs(reversed.visual-middle.visual)<1,JSON.stringify({middle,reversed}));await finish();
  assert.deepEqual(await page.getByTestId('neighbor').boundingBox(),before);
});
test('simultaneous native details and disclosure settle latest state, draft and trusted controls',async()=>{
  await fresh();await change(true,true);await finish();
  await expect(page.getByTestId('activity')).toHaveAttribute('open','');await page.getByLabel('工具草稿').fill('保留修改');
  await change(false,false);const hit=await page.getByTestId('action').boundingBox();await page.mouse.click(hit.x+hit.width/2,hit.y+hit.height/2);assert.equal(await page.evaluate(()=>window.trusted),true);await finish();
  await page.evaluate(()=>{window.change(true,true);window.change(false,false);window.change(true,true);});
  await expect(page.getByLabel('工具草稿')).toHaveValue('保留修改');await expect(page.getByTestId('disclosure').locator('button')).toHaveAttribute('aria-expanded','true');
});
test('reduced motion is 150ms opacity and resize never starts a transition',async()=>{
  await fresh();await page.emulateMedia({reducedMotion:'reduce'});await change(true);
  const animations=await page.evaluate(()=>window.animations.filter(a=>a.effect.pseudoElement).map(a=>({duration:a.effect.getTiming().duration,frames:a.effect.getKeyframes()})));
  assert.ok(animations.length>0);assert.ok(animations.every(a=>a.duration===150&&a.frames.every(f=>f.transform===undefined)));await finish();
  const n=await page.evaluate(()=>window.transitions.length);await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1100,720));await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>window.transitions.length),n);
});
test('error insertion and removal preserve sibling endpoints, live retry and input focus',async()=>{
  await fresh();const before=await page.getByTestId('neighbor').boundingBox();
  await capture(()=>window.fail('请检查输入'));const first=await sample();
  assert.equal(first.active,true);assert.ok(Math.abs(first.visual-before.y)<1,JSON.stringify({first,before}));
  const retry=page.getByRole('button',{name:'重试'});await expect(retry).toBeVisible();
  const hit=await retry.boundingBox();await page.mouse.click(hit.x+hit.width/2,hit.y+hit.height/2);
  assert.equal(await page.evaluate(()=>window.calls),1);await finish();
  const expanded=await page.getByTestId('neighbor').boundingBox();
  await capture(()=>window.fail(null));const removed=await sample();
  assert.ok(Math.abs(removed.visual-expanded.y)<1,JSON.stringify({removed,expanded}));await finish();
  assert.deepEqual(await page.getByTestId('neighbor').boundingBox(),before);await expect(page.getByRole('alert')).toHaveCount(0);
});
test('same-parent feedback captures hand off current pixels and settle rapid changes',async()=>{
  await fresh();const before=await page.getByTestId('neighbor').boundingBox();
  await capture(()=>window.multi(['第一处错误','第二处错误']));const first=await sample();
  assert.equal(first.active,true);assert.ok(Math.abs(first.visual-before.y)<1,JSON.stringify({first,before}));
  await page.evaluate(()=>{for(const a of window.animations)a.currentTime=110;});const middle=await sample();
  await capture(()=>window.multi([null,null]));const reversed=await sample();
  assert.ok(Math.abs(reversed.visual-middle.visual)<1,JSON.stringify({middle,reversed}));await finish();
  assert.deepEqual(await page.getByTestId('neighbor').boundingBox(),before);
  await page.evaluate(()=>{window.multi(['旧错误',null]);requestAnimationFrame(()=>{window.multi([null,'新错误']);requestAnimationFrame(()=>window.multi([null,null]));});});
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect.poll(()=>page.locator('[data-list-motion]').count()).toBe(0);
  assert.deepEqual(await page.getByTestId('neighbor').boundingBox(),before);
});
test('simultaneous field validation preserves focus, draft, live regions and neighboring pixels',async()=>{
  await fresh();await page.getByTestId('field-one').fill('正在编辑');
  const before=await page.getByTestId('field-neighbor').boundingBox();
  await capture(()=>window.issues(['输入不完整','请检查范围']));const first=await sample('field-neighbor');
  assert.ok(Math.abs(first.visual-before.y)<1,JSON.stringify({first,before}));
  await expect(page.getByTestId('field-one')).toBeFocused();await expect(page.getByTestId('field-one')).toHaveValue('正在编辑');
  await expect(page.getByRole('alert')).toHaveCount(2);await finish();
  await capture(()=>window.issues([null,null]));await finish();
  assert.deepEqual(await page.getByTestId('field-neighbor').boundingBox(),before);
  await expect(page.getByTestId('field-one')).toBeFocused();
});
test('native input and summary paint travel together while trusted editing remains available',async()=>{
  await fresh();await change(true);
  const result=await page.evaluate(()=>{
    const flight=window.transitions.at(-1),root=flight.root.getBoundingClientRect();
    const frames=[];
    for(const progress of [0,.5,1]){
      for(const a of window.animations)a.currentTime=280*progress;
      frames.push(flight.controls.filter(c=>c.name).map(({node,name,before})=>{
        const css=getComputedStyle(flight.root,'::view-transition-group('+name+')'),matrix=new DOMMatrixReadOnly(css.transform);
        const hit=node.getBoundingClientRect();
        return {before:before.y,final:hit.y,visual:root.y+matrix.f,hidden:getComputedStyle(node).opacity==='0',
          live:document.elementFromPoint(hit.x+hit.width/2,hit.y+hit.height/2)===node};
      }));
    }
    return frames;
  });
  assert.ok(result[0].length>=3);
  for(let i=0;i<result[0].length;i++){
    assert.ok(Math.abs(result[0][i].visual-result[0][i].before)<1,JSON.stringify(result));
    assert.ok(Math.abs(result[2][i].visual-result[2][i].final)<1,JSON.stringify(result));
    assert.ok(result[1][i].hidden); // Only one paint of every native control.
  }
  await page.evaluate(()=>{for(const a of window.animations)a.currentTime=100;document.querySelector('[data-testid="field-one"]').addEventListener('pointerdown',event=>window.nativeTrusted=event.isTrusted,{once:true});});
  const input=page.getByTestId('field-one'),hit=await input.boundingBox();await page.mouse.click(hit.x+20,hit.y+hit.height/2);
  assert.equal(await page.evaluate(()=>window.nativeTrusted),true);await expect(input).toBeFocused();
  await page.keyboard.insertText('继续');await expect(input).toHaveValue(/继续/u);
  await expect.poll(()=>page.locator('[data-list-motion]').count()).toBe(0);
});
test('native details keep keyboard, external restoration and large-history capture bounded',async()=>{
  await fresh();const summary=page.getByTestId('native').locator('summary');
  await page.getByRole('button',{name:'摘要操作'}).click();assert.equal(await page.getByTestId('native').evaluate(e=>e.open),false);
  await summary.focus();await summary.press('Space');await expect(page.getByLabel('记录草稿')).toBeVisible();
  await page.evaluate(async()=>{await Promise.allSettled(window.transitions.map(({vt})=>vt.ready));window.animations=document.getAnimations();for(const a of window.animations)a.pause();});
  const size=await page.evaluate(()=>({rows:document.querySelectorAll('[data-history-row]').length,captured:document.querySelectorAll('[style*="view-transition-name: list-"]').length}));
  assert.equal(size.rows,500);assert.ok(size.captured>0&&size.captured<150,JSON.stringify(size));await finish();
  await page.getByLabel('记录草稿').fill('已编辑');await summary.press('Enter');await expect(page.getByTestId('native')).not.toHaveAttribute('open');
  await expect.poll(()=>page.evaluate(()=>window.lastToggle)).toBe(false);
  await page.evaluate(()=>{window.details.open=true;});await expect(page.getByLabel('记录草稿')).toHaveValue('已编辑');
  await expect.poll(()=>page.evaluate(()=>window.lastToggle)).toBe(true);
  await summary.press('Space');await expect(page.getByTestId('native')).not.toHaveAttribute('open');
});
test('Tab reaches newly requested controls before an unfinished paint capture',async()=>{
  await fresh();
  const details=page.getByTestId('native'),summary=details.locator('summary');
  await page.evaluate(()=>{window.holdCapture=true;});
  await summary.focus();await page.keyboard.press('Enter');
  await page.waitForFunction(()=>typeof window.releaseCapture==='function');
  assert.equal(await details.evaluate(node=>node.open),false,'old paint is deliberately still pending');
  // The summary contains its own button before the newly opened input.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button',{name:'摘要操作'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('记录草稿')).toBeFocused();
  await page.keyboard.insertText('继续编辑');
  await page.evaluate(()=>{window.holdCapture=false;window.releaseCapture();});
  await expect(page.getByLabel('记录草稿')).toHaveValue(/继续编辑/u);
  await expect(details).toHaveAttribute('open','');
});
test('native disclosure light and dark capture',{skip:!process.env.ROC_FLOW_CAPTURE},async()=>{
  await mkdir(process.env.ROC_FLOW_CAPTURE,{recursive:true});
  for(const scheme of ['light','dark']){await fresh();await page.emulateMedia({colorScheme:scheme});await page.evaluate(s=>document.documentElement.dataset.theme=s,scheme);await change(true);
    for(const progress of [0,.5,.65,.75,1]){await page.evaluate(p=>{for(const a of window.animations)a.currentTime=280*p;},progress);await page.screenshot({path:join(process.env.ROC_FLOW_CAPTURE,scheme+'-'+progress+'.png')});}await finish();}
});
