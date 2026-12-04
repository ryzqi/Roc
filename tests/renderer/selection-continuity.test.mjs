import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {selectionContinuityScript, selectionContinuityStyle} from './fixtures/selection-continuity.mjs';

let directory, app, page;
const artifacts = process.env.ROC_UI_CAPTURE_DIR ?? join(process.cwd(), '.artifacts/selection-continuity');
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-selection-continuity-'));
  await mkdir(artifacts, {recursive:true});
  await buildViteRenderer({directory, script:selectionContinuityScript, style:selectionContinuityStyle});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1100,height:720,minWidth:880,minHeight:640,
      titleBarStyle:'hiddenInset',webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mountSelection === 'function');
  page.setDefaultTimeout(5000);
});
after(async () => {try {await app?.close();} finally {if (directory) await rm(directory, {recursive:true,force:true});}});
const indicator = () => page.getByTestId('continuity-indicator');
const fresh = async () => {
  await page.emulateMedia({reducedMotion:'no-preference',colorScheme:'light'});
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100,720));
  await page.evaluate(() => window.mountSelection());
  await expect(indicator()).toBeVisible();
};
const near = (actual, expected, tolerance=.6) => {
  for (const key of ['left','top','width','height']) assert.ok(Math.abs(actual[key]-expected[key])<tolerance,
    `${key}: ${actual[key]} != ${expected[key]}`);
};

test('one real capsule stretches its leading edge, compresses 15 percent and lands without moving targets', async () => {
  await fresh();
  const before = await indicator().evaluate(element => {
    window.originalIndicator=element;
    return {rect:window.rect(element),radius:getComputedStyle(element).borderRadius,
      controls:[...document.querySelectorAll('[role=radio]')].map(window.rect)};
  });
  await page.getByRole('radio',{name:'研究资料与执行记录'}).click();
  const motion = await indicator().evaluate(element => {
    const animation=window.selectionAnimations.at(-1);
    const first=window.rect(element);
    const duration=Number(animation.effect.getTiming().duration);
    const frames=animation.effect.getKeyframes();
    const samples=frames.map(frame=>{animation.currentTime=duration*frame.offset;return window.rect(element);});
    animation.currentTime=duration;
    const last=window.rect(element);
    animation.currentTime=duration/6;
    return {same:element===window.originalIndicator,first,last,samples,duration,
      frames:frames.map(frame=>Object.keys(frame)),radius:getComputedStyle(element).borderRadius,
      controls:[...document.querySelectorAll('[role=radio]')].map(window.rect)};
  });
  assert.equal(motion.same,true);
  near(motion.first,before.rect);
  assert.equal(motion.duration,280);
  assert.equal(motion.radius,before.radius);
  assert.notEqual(motion.radius,'0px');
  for(let index=0;index<before.controls.length;index++)near(motion.controls[index],before.controls[index]);
  assert.ok(motion.frames.every(keys=>keys.every(key=>['offset','computedOffset','easing','composite','transform'].includes(key))));
  const minimumHeight=Math.min(...motion.samples.map(rect=>rect.height));
  assert.ok(Math.abs(minimumHeight/motion.last.height-.85)<.005);
  assert.ok(Math.max(...motion.samples.map(rect=>rect.width))>Math.max(before.rect.width,motion.last.width)+4);
  await page.screenshot({path:join(artifacts,'selection-midpoint-2x.png')});
  await page.evaluate(() => window.finishSelection());
  await expect(indicator()).toHaveCSS('transform','none');
  near(await indicator().evaluate(windowRect=>window.rect(windowRect)),motion.last);
  await expect(page.getByRole('radio',{name:'研究资料与执行记录'})).toBeFocused();
  assert.equal(await indicator().evaluate(element=>element.parentElement.parentElement.style.zIndex),'');
});

test('rapid reversal takes over the current stretched frame and keyboard selection is shorter', async () => {
  await fresh();
  await page.getByRole('radio',{name:'研究资料与执行记录'}).click();
  const reversal = await page.evaluate(() => {
    const element=document.querySelector('[data-testid=continuity-indicator]');
    const old=window.selectionAnimations.at(-1);
    old.currentTime=91;
    const before=window.rect(element);
    window.selectNow('overview');
    const next=document.querySelector('[data-testid=continuity-indicator]');
    return {before,after:window.rect(next),same:next===element,oldState:old.playState};
  });
  assert.equal(reversal.same,true);assert.equal(reversal.oldState,'idle');near(reversal.after,reversal.before);
  await page.evaluate(() => window.finishSelection());
  await page.getByRole('radio',{name:'概览',exact:true}).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.selectionAnimations.at(-1).effect.getTiming().duration),224);
  await expect(page.getByRole('radio',{name:'研究资料与执行记录'})).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  await expect(page.getByRole('radio',{name:'设置',exact:true})).toBeFocused();
  await expect(indicator()).toHaveCount(1);
});

test('live system reduced motion removes displacement immediately and keeps a 150ms fade', async () => {
  await fresh();
  await page.getByRole('radio',{name:'研究资料与执行记录'}).click();
  await page.evaluate(() => {window.selectionAnimations.at(-1).currentTime=70;});
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(indicator()).toHaveAttribute('data-motion-reduced','true');
  const reduced=await indicator().evaluate(element=>({transform:getComputedStyle(element).transform,
    duration:window.selectionAnimations.at(-1).effect.getTiming().duration,
    frames:window.selectionAnimations.at(-1).effect.getKeyframes().map(frame=>Object.keys(frame))}));
  assert.equal(reduced.transform,'none');assert.equal(reduced.duration,150);
  assert.ok(reduced.frames.every(keys=>!keys.includes('transform')));
  await page.keyboard.press('Home');
  assert.equal(await page.evaluate(() => window.selectionAnimations.at(-1).effect.getTiming().duration),150);
  await expect(page.getByRole('radio',{name:'概览',exact:true})).toBeFocused();
  await page.evaluate(() => window.finishSelection());
  await expect(indicator()).toHaveCSS('opacity','1');
});

test('window resize, split resize and scroll stay static and cancel only geometry in their scope', async () => {
  await fresh();
  await page.getByRole('radio',{name:'研究资料与执行记录'}).click();
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(880,640));
  await expect(indicator()).toHaveCSS('transform','none');
  assert.equal(await indicator().evaluate(element=>element.getAnimations().length),0);
  await page.getByRole('radio',{name:'概览',exact:true}).click();
  await page.getByTestId('selection-split').evaluate(element=>{element.style.width='1000px';});
  await expect(indicator()).toHaveCSS('transform','none');
  await page.getByRole('radio',{name:'研究资料与执行记录'}).click();
  await page.getByTestId('selection-scroll').evaluate(element=>{element.scrollLeft=30;});
  await expect(indicator()).toHaveCSS('transform','none');
  await page.screenshot({path:join(artifacts,'selection-minimum-2x.png')});
});

test('underlines and vertical rails retain their exact endpoints and repeated IDs stay isolated', async () => {
  await fresh();
  await page.getByTestId('canvas-view-discover').click();
  const line=page.getByTestId('canvas-view-selection');
  await page.evaluate(() => window.finishSelection());
  assert.equal(await line.evaluate(element=>element.offsetHeight),2);
  await page.getByTestId('activity-nav-runs').click();
  const rail=page.getByTestId('activity-nav-selection');
  await page.evaluate(() => window.finishSelection());
  assert.equal(await rail.evaluate(element=>element.offsetWidth),2);
  const right=page.getByTestId('right-indicator');
  await right.evaluate(element=>{window.rightSelection=element;});
  await page.getByRole('button',{name:'left 2',exact:true}).click();
  assert.equal(await right.evaluate(element=>element===window.rightSelection && element.getAnimations().length===0),true);
  await expect(right).toHaveCount(1);await expect(page.getByTestId('left-indicator')).toHaveCount(1);
  await page.evaluate(() => {window.finishSelection();document.documentElement.dataset.theme='dark';});
  await page.screenshot({path:join(artifacts,'selection-dark-2x.png')});
});

test('owner removal releases its real node and remount does not animate from stale geometry', async () => {
  await fresh();
  await page.getByRole('radio',{name:'研究资料与执行记录'}).click();
  const previous=await indicator().evaluateHandle(element=>element);
  await page.evaluate(async()=>{window.toggleSelection(false);await Promise.resolve();window.toggleSelection(true);});
  assert.equal(await previous.evaluate(element=>element.isConnected),false);
  assert.equal(await indicator().evaluate(element=>element.getAnimations().length),0);
  const environment=await page.evaluate(()=>({ratio:window.devicePixelRatio,width:window.innerWidth,height:window.innerHeight}));
  assert.equal(environment.ratio,2,'pixel inspection runs on the native Retina display');
  await writeFile(join(artifacts,'native-selection.json'),JSON.stringify(environment,null,2));
  assert.deepEqual(errors,[]);
});
