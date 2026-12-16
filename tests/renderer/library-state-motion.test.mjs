import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-library-state-motion-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()], style: 'body{margin:0}', script: `
    import React,{useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,domMax} from 'motion/react';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import {useCopyFeedback} from './src/renderer/shared/hooks/use-copy-feedback';
    import {CopyFeedbackIcon} from './src/renderer/shared/CopyFeedbackIcon';
    import {AnimatedCount} from './src/renderer/shared/AnimatedCount';
    import {LibraryLoading} from './src/renderer/literature/LibraryLoading';
    import {ListMotion} from './src/renderer/shared/ListMotion';
    import './src/renderer/styles/index.css';
    import './src/renderer/literature/library-list.css';
    window.transitions=[];const native=Element.prototype.startViewTransition;Element.prototype.startViewTransition=function(update){const vt=native.call(this,update);window.transitions.push(vt);return vt;};
    window.copyRequests=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:value=>new Promise((resolve,reject)=>{
      window.copyRequests.push({value,resolve,reject});
    })}});
    window.settleCopy=(index,success=true)=>{
      const request=window.copyRequests[index];
      if(success)request.resolve();else request.reject(new Error('clipboard fixture'));
    };
    function CopyFixture() {
      const copy=useCopyFeedback();
      window.copyValue=copy.copy;
      return <button data-testid="copy-feedback" aria-busy={copy.pending} onClick={()=>copy.copy('citation')}>
        <CopyFeedbackIcon copied={copy.copied}/><span data-testid="copy-label">{copy.copied?'已复制':'复制'}</span>
        {copy.error?<span role="alert">{copy.error}</span>:null}
      </button>;
    }
    function CountFixture() {
      const [value,setValue]=useState(128);
      window.setCount=value=>flushSync(()=>setValue(value));
      return <div data-testid="count"><AnimatedCount value={value}/></div>;
    }
    const makeRows=count=>Array.from({length:count},(_,index)=>({id:'row-'+index}));
    function RowFixture({count}) {
      const [items,setItems]=useState(()=>makeRows(count));
      const body=useRef(null),scope=useRef({});
      window.rowClicks=[];
      window.setRows=(ids,removedIds=[])=>flushSync(()=>{
        setItems(ids.map(id=>({id})));
      });
      return <div ref={body} className="library-list-body" data-testid="row-body"
        style={{width:500,height:256,flex:'none'}}>
        <ListMotion regionRef={body} scope={scope.current} ids={items.map(item=>item.id)} selector="[data-library-row]" attribute="data-library-row">
        <div data-testid="row-scroll" style={{height:'100%',overflowY:'auto'}}>
          {items.slice(0,40).map(item=><div key={item.id} className="library-row" data-library-row={item.id}
            id={item.id} data-testid={item.id} style={{height:64}}>
            <button style={{gridColumn:2}} id={item.id+'-action'} data-testid={item.id+'-action'}
              onClick={()=>window.rowClicks.push(item.id)}><span>{item.id}</span></button>
          </div>)}
        </div>
        </ListMotion>
      </div>;
    }
    const root=createRoot(document.getElementById('root'));let generation=0;
    window.mount=(mode='copy',count=1000)=>flushSync(()=>root.render(
      <LazyMotion features={domMax} strict><MotionPreferenceProvider>
        <main key={++generation} data-testid="state-fixture" style={{padding:24}}>
          {mode==='copy'?<CopyFixture/>:mode==='count'?<CountFixture/>:
            mode==='rows'?<RowFixture count={count}/>:mode==='loading'?<LibraryLoading/>:null}
        </main>
      </MotionPreferenceProvider></LazyMotion>));
    window.mount();
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:900,height:700})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('state-fixture').waitFor();
});

after(async () => {
  try {await app?.close();} finally {if (directory) await rm(directory, {recursive: true, force: true});}
  assert.deepEqual(errors, []);
});

async function mount(mode, count = 1000) {
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.evaluate(async ({mode, count}) => {
    for (const node of [document.documentElement, document.body, document.getElementById('root')]) {
      node.removeAttribute('data-reduce-motion');
      node.removeAttribute('data-reduced-motion');
    }
    window.mount(mode, count);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  }, {mode, count});
  await expect(page.locator('html')).toHaveAttribute('data-motion-reduced','false');
}

const rowIds = count => Array.from({length: count}, (_, index) => `row-${index}`);

test('copy feedback follows the latest clipboard receipt and ignores stale and unmounted completions', async () => {
  await mount('copy');
  const first = await page.evaluate(() => {
    const first = window.copyRequests.length;
    window.copyValue('old');window.copyValue('new');
    return first;
  });
  await expect(page.getByTestId('copy-label')).toHaveText('复制');
  await expect(page.getByTestId('copy-feedback')).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(first => window.settleCopy(first + 1), first);
  await expect(page.getByTestId('copy-label')).toHaveText('已复制');
  await expect(page.getByTestId('copy-feedback')).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(first => window.settleCopy(first, false), first);
  await expect(page.getByTestId('copy-label')).toHaveText('已复制');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.waitForTimeout(1750);
  await expect(page.getByTestId('copy-label')).toHaveText('已复制');
  await expect(page.getByTestId('copy-label')).toHaveText('复制');
  const pending = await page.evaluate(() => {
    const index = window.copyRequests.length;
    window.copyValue('unmounted');window.mount('empty');window.mount('copy');
    return index;
  });
  await page.evaluate(index => window.settleCopy(index), pending);
  await expect(page.getByTestId('copy-label')).toHaveText('复制');
  await page.waitForTimeout(1600);
  await expect(page.getByTestId('copy-label')).toHaveText('复制');
});

test('copy glyphs crossfade in a fixed slot and remove scale when reduced motion changes mid-flight', async () => {
  await mount('copy');
  const result = await page.evaluate(async () => {
    const icon = document.querySelector('.copy-feedback-icon');
    const initial = icon.getBoundingClientRect();
    const index = window.copyRequests.length;
    window.copyValue('citation');window.settleCopy(index);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const read = () => [...icon.children].map(node => ({opacity: Number(getComputedStyle(node).opacity),
      transform: getComputedStyle(node).transform, duration: getComputedStyle(node).transitionDuration}));
    const moving = read();
    document.body.dataset.reduceMotion = 'true';
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return {moving,reduced:read(),width:icon.getBoundingClientRect().width,height:icon.getBoundingClientRect().height,
      initial:{width:initial.width,height:initial.height}};
  });
  assert.equal(result.width, result.initial.width);
  assert.equal(result.height, result.initial.height);
  assert.ok(result.moving.some(value => value.opacity > 0 && value.opacity < 1), JSON.stringify(result));
  assert.ok(result.reduced.every(value => value.transform === 'none' && value.duration === '0.15s'), JSON.stringify(result));
  await expect(page.locator('.copy-feedback-icon__check')).toHaveCSS('opacity', '1');
  await page.evaluate(() => {delete document.body.dataset.reduceMotion;});
  await expect(page.locator('html')).toHaveAttribute('data-motion-reduced', 'false');
});

test('fast loading avoids a flash and delayed skeletons match eight real row tracks', async () => {
  const result = await page.evaluate(async () => {
    window.mount('loading');
    const started = performance.now();
    const immediate = document.querySelectorAll('.library-loading-rows > div').length;
    await new Promise(resolve => setTimeout(resolve, 70));
    const early = document.querySelectorAll('.library-loading-rows > div').length;
    await new Promise(resolve => setTimeout(resolve, 110));
    return {immediate,early,elapsed:performance.now()-started,
      heights:[...document.querySelectorAll('.library-loading-rows > div')].map(node=>node.getBoundingClientRect().height)};
  });
  assert.equal(result.immediate, 0);
  assert.equal(result.early, 0);
  assert.ok(result.elapsed >= 150);
  assert.deepEqual(result.heights, Array(8).fill(64));
  await page.evaluate(() => {window.mount('loading');window.mount('empty');});
  await page.waitForTimeout(180);
  await expect(page.locator('.library-loading-rows')).toHaveCount(0);
});

test('decrementing a count rolls down and leaves one current value in text and accessibility', async () => {
  await mount('count');
  const during = await page.evaluate(async () => {
    const count = document.querySelector('[data-testid="count"]');
    window.setCount(127);
    const slot = count.querySelector('[data-count-place="0"]');
    for (let i=0;i<12;i++) {
      await new Promise(requestAnimationFrame);
      const position = digit => {
        const glyph = slot.querySelector('[data-count-glyph="'+digit+'"]');
        return glyph ? new DOMMatrixReadOnly(getComputedStyle(glyph).transform).f : 0;
      };
      if (position('8') > 0 && position('7') < 0) return count.textContent;
    }
    return null;
  });
  assert.equal(during,'127');
  await page.evaluate(() => {window.setCount(128);window.setCount(125);});
  await expect(page.getByTestId('count')).toHaveText('125');
  await expect(page.locator('[data-count-place="0"] > span')).toHaveCount(1);
  await expect.poll(() => page.getByTestId('count').ariaSnapshot()).toBe('- text: "125"');
});

test('counts retain unchanged digit slots and stop immediately in reduced motion', async () => {
  await mount('count');
  const result = await page.evaluate(async () => {
    const count = document.querySelector('[data-testid="count"] > span');
    const visual = count.querySelector('[aria-hidden="true"]');
    const unchanged = [...visual.children].slice(0, -1).map(slot => slot.firstElementChild);
    const before = count.getBoundingClientRect();
    window.setCount(129);
    await new Promise(requestAnimationFrame);
    const during = {label:count.querySelector('.sr-only').textContent,
      unchangedSame:unchanged.every((glyph,index)=>glyph===visual.children[index].firstElementChild),
      glyphs:[...visual.children].map(slot=>slot.children.length)};
    document.getElementById('root').dataset.reducedMotion = 'true';
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return {during,transforms:[...visual.querySelectorAll('[data-count-place] > span')].map(node=>getComputedStyle(node).transform),
      reducedGlyphs:[...visual.children].map(slot=>slot.children.length),
      width:count.getBoundingClientRect().width,beforeWidth:before.width};
  });
  assert.deepEqual(result.during, {label:'129',unchangedSame:true,glyphs:[1,1,2]});
  assert.deepEqual(result.reducedGlyphs, [1,1,1]);
  assert.equal(result.width, result.beforeWidth);
  assert.ok(result.transforms.every(transform => transform === 'none'), JSON.stringify(result));
  await expect.poll(() => page.getByTestId('count').ariaSnapshot()).toBe('- text: "129"');
});

async function changeRows(ids) {
  await page.evaluate(async ids=>{
    const n=window.transitions.length;window.setRows(ids);
    while(window.transitions.length===n)await new Promise(requestAnimationFrame);
    await window.transitions.at(-1).ready;
    window.rowAnimations=document.querySelector('[data-testid="row-body"]').getAnimations({subtree:true}).filter(a=>a.effect.pseudoElement);
    if(!window.rowAnimations.length)throw new Error('The list did not animate');
    for(const a of window.rowAnimations){a.pause();a.currentTime=0;}
  },ids);
}

test('large collections capture only visible row identities with no cloned controls',async()=>{
  await mount('rows');await changeRows(rowIds(1000).slice(1));
  const result=await page.getByTestId('row-body').evaluate(body=>({
    mounted:body.querySelectorAll('[data-library-row]').length,
    named:[...body.querySelectorAll('[data-library-row]')].filter(n=>n.querySelector('[style*=view-transition-name]')).map(n=>n.dataset.libraryRow),
    ghosts:body.querySelectorAll('.library-row-ghost').length,
    geometry:window.rowAnimations.some(a=>a.effect.getKeyframes().some(f=>f.transform))
  }));
  assert.equal(result.ghosts,0);assert.ok(result.mounted<=40);assert.deepEqual(result.named,['row-1','row-2','row-3','row-4']);assert.ok(result.geometry);
  await expect(page.getByTestId('row-0')).toHaveCount(0);
  await page.getByTestId('row-1-action').click();assert.deepEqual(await page.evaluate(()=>window.rowClicks),['row-1']);
});

for(const cancelBy of ['preference','scroll','second-removal'])test(cancelBy+' interrupts visible rows without losing latest data',async()=>{
  await mount('rows');await changeRows(rowIds(1000).slice(1));
  await page.evaluate(()=>{window.previousRows=window.rowAnimations;});
  if(cancelBy==='preference')await page.emulateMedia({reducedMotion:'reduce'});
  else if(cancelBy==='scroll')await page.getByTestId('row-scroll').evaluate(n=>{n.scrollTop=64;});
  else await changeRows(rowIds(1000).slice(2));
  await expect.poll(()=>page.evaluate(()=>window.previousRows.every(a=>a.playState==='idle'))).toBe(true);
  await expect(page.getByTestId(cancelBy==='second-removal'?'row-2':'row-1')).toHaveCount(1);
  const result=await page.getByTestId('row-body').evaluate(body=>({ghosts:body.querySelectorAll('.library-row-ghost').length,
    transforms:[...body.querySelectorAll('[data-library-row]')].map(n=>getComputedStyle(n).transform)}));
  assert.equal(result.ghosts,0);assert.ok(result.transforms.every(t=>t==='none'));
  if(cancelBy==='scroll')assert.equal(await page.getByTestId('row-scroll').evaluate(n=>n.scrollTop),64);
});
