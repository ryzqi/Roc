import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page, clip;
const errors = [];

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-choice-controls-'));
  clip = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-base);color:var(--ink-primary)}main{padding:32px;max-width:600px}section{margin-block:16px}#reading{height:180px;overflow:auto}',
    script: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion,domAnimation} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {SegmentedControl} from './src/renderer/shared/SegmentedControl';
      import {ChoiceField} from './src/renderer/shared/ChoiceField';
      import {formInputClass} from './src/renderer/shared/form-ui';
      import {SelectMenu} from './src/renderer/shared/SelectMenu';
      import {DisclosurePanel} from './src/renderer/shared/DisclosurePanel';
      import './src/renderer/styles/index.css';
      const options=[{value:'alpha',label:'Alpha'},{value:'beta',label:'Beta',disabled:true},{value:'gamma',label:'Gamma'}];
      const many=Array.from({length:12},(_,i)=>({value:String(i),label:'项目 '+i,group:i<6?'常用':'更多'}));
      function Harness(){
        const [value,setValue]=useState('alpha'),[manyValue,setManyValue]=useState('9');
        const [open,setOpen]=useState(false),[disabled,setDisabled]=useState(false);
        window.disable=()=>flushSync(()=>setDisabled(true));
        window.closeDisclosure=()=>flushSync(()=>setOpen(false));
        return <main>
          <SegmentedControl ariaLabel="阅读视图" value={value} options={options} onChange={setValue} testId="choice-segments"/>
          <section><ChoiceField aria-label="表单视图" value={value} onChange={setValue} className={formInputClass} data-testid="choice-form-segments">
            {options.map(option=><option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
          </ChoiceField></section>
          <section><SelectMenu label="文献类型" value={value} options={options} onChange={setValue} disabled={disabled} testId="choice-select"/></section>
          <section><SelectMenu label="项目" value={manyValue} options={many} onChange={setManyValue} testId="choice-search"/></section>
          <div id="reading" data-testid="choice-reading" className="ui-scroll-region"><div style={{height:600}}>正文滚动锚点</div></div>
          <DisclosurePanel summary="检索详情" open={open} onOpenChange={setOpen} testId="choice-disclosure"><input aria-label="备注" defaultValue="保留草稿"/></DisclosurePanel>
          <button data-testid="choice-after">后续操作</button>
        </main>;
      }
      const root=createRoot(document.getElementById('root'));let key=0;
      window.commitChoiceAction=action=>flushSync(action);
      window.mount=()=>flushSync(()=>root.render(<LazyMotion features={domAnimation}><MotionPreferenceProvider><Harness key={++key}/></MotionPreferenceProvider></LazyMotion>));
      window.mount();
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:780,height:700}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});

after(async () => {
  try { await app?.close(); } finally { if(directory) await rm(directory,{recursive:true,force:true}); }
  assert.deepEqual(errors, []);
});

async function mount(){await page.evaluate(()=>window.mount());}

test('segments rove focus, skip disabled choices, wrap and reverse in RTL',async()=>{
  await mount();
  const radios=page.getByRole('radiogroup',{name:'阅读视图'});
  await radios.getByRole('radio',{name:'Alpha'}).focus();
  await page.keyboard.press('ArrowRight');
  await expect(radios.getByRole('radio',{name:'Gamma'})).toBeFocused();
  await expect(radios.getByRole('radio',{name:'Gamma'})).toHaveAttribute('aria-checked','true');
  await page.keyboard.press('ArrowRight');
  await expect(radios.getByRole('radio',{name:'Alpha'})).toBeFocused();
  await page.keyboard.press('End');
  await expect(radios.getByRole('radio',{name:'Gamma'})).toBeFocused();
  await page.keyboard.press('Home');
  await expect(radios.getByRole('radio',{name:'Alpha'})).toBeFocused();
  await radios.evaluate(element=>element.dir='rtl');
  await page.keyboard.press('ArrowLeft');
  await expect(radios.getByRole('radio',{name:'Gamma'})).toBeFocused();
  assert.equal(await radios.locator('[tabindex="0"]').count(),1);
});

test('segments paint one capsule through hover, press, switching and reversal', async () => {
  await page.evaluate(() => {
    window.originalSelectionAnimate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = window.originalSelectionAnimate.call(this, frames, options);
      if (this instanceof HTMLElement && this.dataset.selectionId) {
        animation.pause();
        animation.currentTime = 0;
      }
      return animation;
    };
  });
  const singleCapsule = async (group, progress = 0) => {
    const painted = await group.evaluate((element, progress) => {
      for (const animation of element.getAnimations({subtree: true})) {
        if (animation.effect.target?.dataset.selectionId) {
          animation.currentTime = Number(animation.effect.getTiming().duration) * progress;
        } else animation.finish();
      }
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      return Array.from(element.querySelectorAll('*'), node => {
        const style = getComputedStyle(node);
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return {label: node.getAttribute('aria-label'), className: node.className,
          alpha: context.getImageData(0, 0, 1, 1).data[3], background: style.backgroundColor, shadow: style.boxShadow};
      }).filter(node => node.alpha > 0 || node.shadow !== 'none');
    }, progress);
    assert.equal(painted.length, 1,
      `only the moving selection may paint a capsule: ${JSON.stringify(painted)}`);
  };
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
      for (const reducedMotion of ['no-preference', 'reduce']) {
        await page.emulateMedia({reducedMotion});
        for (const testId of ['choice-segments', 'choice-form-segments']) {
          await mount();
          const group = page.getByTestId(testId);
          const first = group.getByRole('radio', {name: 'Alpha'}), last = group.getByRole('radio', {name: 'Gamma'});
          await last.hover();
          await singleCapsule(group);
          await page.mouse.down();
          await singleCapsule(group);
          await page.mouse.up();
          await expect(last).toHaveAttribute('aria-checked', 'true');
          for (const progress of [0, .5, .65, .75]) await singleCapsule(group, progress);
          if (process.env.ROC_UI_AUDIT_DIR) await page.screenshot({path:
            join(process.env.ROC_UI_AUDIT_DIR, `${testId}-${theme}-${reducedMotion}.png`)});
          await first.click();
          await expect(first).toHaveAttribute('aria-checked', 'true');
          await singleCapsule(group, .5);
          await page.keyboard.press('End');
          await expect(last).toBeFocused();
          await expect(last).toHaveAttribute('aria-checked', 'true');
          await singleCapsule(group, 1);
          await expect(last).toHaveCSS('outline-style', 'solid');
        }
      }
    }
  } finally {
    await page.mouse.up();
    await page.evaluate(() => {
      Element.prototype.animate = window.originalSelectionAnimate;
      for (const animation of document.getAnimations()) animation.finish();
      delete window.originalSelectionAnimate;
    });
    await page.emulateMedia({reducedMotion: 'no-preference'});
  }
});

test('segmented targets retain their height when a narrow group needs a horizontal scrollbar',async()=>{
  for (const theme of ['light','dark']) {
    for (const size of ['compact','default']) {
      for (const testId of ['choice-segments','choice-form-segments']) {
        await mount();
        await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
        const group=page.getByTestId(testId);
        await group.evaluate((element,size)=>{element.dataset.size=size;},size);
        const before=await group.getByRole('radio').first().evaluate(element=>element.getBoundingClientRect().height);
        await group.evaluate(element=>{element.style.inlineSize='100px';});
        const geometry=await group.evaluate(element=>({
          scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,clientHeight:element.clientHeight,
          heights:Array.from(element.querySelectorAll('button'),button=>button.getBoundingClientRect().height)
        }));
        assert.ok(geometry.scrollWidth>geometry.clientWidth,'fixture has horizontal overflow');
        assert.ok(geometry.heights.every(height=>height>=24&&height>=before),
          `${theme}/${size}: scrollbar must not consume the button target ${JSON.stringify({before,...geometry})}`);
        assert.ok(geometry.heights.every(height=>height<=geometry.clientHeight),
          `${testId}: the full target fits above the horizontal scrollbar ${JSON.stringify(geometry)}`);
        for (const direction of ['ltr','rtl']) {
          await group.evaluate((element,direction)=>{element.dir=direction;element.scrollLeft=0;},direction);
          const first=group.getByRole('radio',{name:'Alpha'}),last=group.getByRole('radio',{name:'Gamma'});
          await first.focus();
          await page.keyboard.press('End');
          await expect(last).toBeFocused();
          await expect(last).toHaveAttribute('aria-checked','true');
          const visible=await last.evaluate(button=>{
            const group=button.closest('[role="radiogroup"]'),bounds=group.getBoundingClientRect(),rect=button.getBoundingClientRect();
            const left=bounds.left+group.clientLeft;
            return {left:rect.left,right:rect.right,visibleLeft:left,visibleRight:left+group.clientWidth};
          });
          assert.ok(visible.left>=visible.visibleLeft-1&&visible.right<=visible.visibleRight+1,
            `${direction}: keyboard selection must be visible ${JSON.stringify(visible)}`);
        }
      }
    }
  }
});

test('menu is portaled, typeahead skips disabled values, Escape restores focus and geometry',async()=>{
  await mount();
  await page.getByTestId('choice-reading').evaluate(element=>element.scrollTop=80);
  const measure=()=>page.getByTestId('choice-reading').evaluate(element=>({rect:element.getBoundingClientRect().toJSON(),scroll:element.scrollTop}));
  const before=await measure();
  await page.getByTestId('choice-select').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option',{name:'Alpha',exact:true})).toBeFocused();
  await page.keyboard.press('g');
  await expect(page.getByRole('option',{name:'Gamma',exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('choice-select')).toHaveAttribute('data-value','gamma');
  await expect(page.getByTestId('choice-select')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option',{name:'Gamma',exact:true})).toBeFocused();
  assert.equal(await page.getByTestId('choice-select-menu').evaluate(element=>element.closest('#root')),null);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('choice-select')).toBeFocused();
  assert.deepEqual(await measure(),before);
});

test('search filters, preserves selection on empty results and protects IME Enter',async()=>{
  await mount();
  await page.getByTestId('choice-search').click();
  const input=page.getByRole('textbox',{name:'搜索项目'});
  await expect(input).toBeFocused();
  assert.equal(await page.getByRole('option',{name:'项目 9',exact:true}).evaluate(element=>{
    const option=element.getBoundingClientRect(),list=element.closest('[role="listbox"]').getBoundingClientRect();
    return option.top>=list.top&&option.bottom<=list.bottom;
  }),true,'opening a searchable menu reveals the current selection');
  await input.fill('不存在');
  await expect(page.getByRole('status')).toHaveText('无匹配选项');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('choice-search')).toHaveAttribute('data-value','9');
  await input.fill('项目 11');
  await input.dispatchEvent('compositionstart');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('choice-search-menu')).toBeVisible();
  await input.dispatchEvent('compositionend');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('choice-search-menu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option',{name:'项目 11'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('choice-search')).toHaveAttribute('data-value','11');
});

test('one menu highlight follows pointer and keyboard without moving options and takes over mid-flight', async () => {
  await mount();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.getByTestId('choice-select').click();
  const menu = page.getByTestId('choice-select-menu');
  await expect(menu.locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
  await page.getByRole('option', {name: 'Alpha', exact: true}).hover();
  const result = await menu.evaluate(async element => {
    const first = element.querySelector('[data-value="alpha"]'), last = element.querySelector('[data-value="gamma"]');
    const disabled = element.querySelector('[data-value="beta"]');
    const highlight = element.querySelector('.menu-highlight');
    const targets = () => [first, disabled, last].map(node => node.getBoundingClientRect().toJSON());
    const before = targets();
    last.dispatchEvent(new PointerEvent('pointermove', {bubbles: true}));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const moving = highlight.getBoundingClientRect().toJSON();
    const destination = last.getBoundingClientRect().toJSON();
    const old = highlight.getBoundingClientRect().toJSON();
    first.dispatchEvent(new PointerEvent('pointermove', {bubbles: true}));
    const interrupted = highlight.getBoundingClientRect().toJSON();
    disabled.dispatchEvent(new PointerEvent('pointermove', {bubbles: true}));
    const disabledHighlighted = disabled.hasAttribute('data-menu-highlight-target');
    first.dispatchEvent(new PointerEvent('pointermove', {bubbles: true}));
    first.focus();
    return {same: highlight === element.querySelector('.menu-highlight'), before, after: targets(),
      moving, destination, old, interrupted, disabledHighlighted};
  });
  assert.equal(result.same, true);
  assert.deepEqual(result.before, result.after);
  assert.ok(result.moving.top > result.before[0].top && result.moving.top < result.destination.top, JSON.stringify(result));
  assert.ok(Math.abs(result.old.top - result.interrupted.top) < 1, JSON.stringify(result));
  assert.equal(result.disabledHighlighted, false);
  await page.keyboard.press('End');
  await expect(page.getByRole('option', {name: 'Gamma', exact: true})).toBeFocused();
  await expect(page.getByRole('option', {name: 'Gamma', exact: true})).toHaveAttribute('data-menu-highlight-target', 'true');
  await expect.poll(() => menu.locator('.menu-highlight').evaluate(node => Math.abs(node.getBoundingClientRect().top - node.parentElement.getBoundingClientRect().top))).toBeLessThan(1);
  await expect.poll(() => menu.locator('.menu-highlight').evaluate(node => node.getAnimations().length)).toBe(0);
  const appearance = await menu.locator('.menu-highlight').evaluate(node => ({
    color: getComputedStyle(node).backgroundColor, rect: node.getBoundingClientRect().toJSON()
  }));
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await expect.poll(() => menu.locator('.menu-highlight').evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(appearance.color);
  assert.deepEqual(await menu.locator('.menu-highlight').evaluate(node => node.getBoundingClientRect().toJSON()), appearance.rect);
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.keyboard.press('Home');
  assert.equal(await menu.locator('.menu-highlight').evaluate(node => getComputedStyle(node).transform), 'none');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('choice-select')).toBeFocused();
  await page.emulateMedia({reducedMotion: 'no-preference'});
});

test('closing a menu retains the moving highlight throughout its outgoing pixels', async () => {
  await mount();
  await page.getByTestId('choice-select').click();
  const menu = page.getByTestId('choice-select-menu');
  await expect(menu.locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
  await page.getByRole('option', {name: 'Alpha', exact: true}).hover();
  const result = await menu.evaluate(async element => {
    const last = element.querySelector('[data-value="gamma"]');
    last.dispatchEvent(new PointerEvent('pointermove', {bubbles: true}));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const highlight = element.querySelector('.menu-highlight');
    const before = highlight.getBoundingClientRect().toJSON();
    window.commitChoiceAction(() => document.querySelector('[data-testid="choice-select"]').click());
    const immediate = highlight.getBoundingClientRect().toJSON();
    await new Promise(requestAnimationFrame);
    return {same: highlight === element.querySelector('.menu-highlight'), inert: element.inert,
      before, immediate, after: highlight.getBoundingClientRect().toJSON()};
  });
  assert.equal(result.same, true);
  assert.equal(result.inert, true);
  assert.deepEqual(result.immediate, result.before);
  assert.deepEqual(result.after, result.before);
  await expect(menu).toHaveCount(0);
});

test('disabling an open menu isolates retained exit pixels immediately',async()=>{
  await mount();
  await page.getByTestId('choice-select').click();
  await expect(page.getByRole('option',{name:'Alpha',exact:true})).toBeFocused();
  const inert=await page.evaluate(()=>{window.disable();return document.querySelector('[data-testid="choice-select-menu"]').inert;});
  assert.equal(inert,true);
  await expect(page.getByTestId('choice-select-menu')).toHaveCount(0);
  await expect(page.getByTestId('choice-select')).toBeDisabled();
});

test('disclosure retains drafts and returns focus when externally collapsed',async()=>{
  await mount();
  const trigger=page.getByRole('button',{name:'检索详情'});
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded','true');
  await page.getByRole('textbox',{name:'备注'}).fill('编辑后草稿');
  await page.evaluate(()=>window.closeDisclosure());
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('choice-disclosure-body')).toHaveAttribute('inert','');
  await trigger.click();
  await expect(page.getByRole('textbox',{name:'备注'})).toHaveValue('编辑后草稿');
  await page.emulateMedia({reducedMotion:'reduce'});
  const properties=await page.getByTestId('choice-disclosure-body').evaluate(element=>getComputedStyle(element).transitionProperty);
  assert.ok(!properties.includes('grid-template-rows'),properties);
  await page.emulateMedia({reducedMotion:'no-preference'});
});

test('menus keep shadows and focus rings inside narrow dark and light viewports',async()=>{
  await mount();
  await mkdir('.artifacts/ui-motion-wave1',{recursive:true});
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(380,650));
    await page.getByTestId('choice-search').click();
    await expect(page.getByTestId('choice-search-menu')).toHaveAttribute('data-state','open');
    await expect(page.getByTestId('choice-search-menu').locator('.anchored-popover-surface')).toHaveCSS('opacity','1');
    const result=await page.evaluate(source=>(0,eval)(source)({viewport:true}),clip);
    assert.equal(result.cut,0,JSON.stringify(result));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:'.artifacts/ui-motion-wave1/choices-'+theme+'.png'});
    await page.keyboard.press('Escape');
  }
});
