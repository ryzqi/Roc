import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {contentHandoffScript} from './fixtures/content-handoff.mjs';

let directory, app, page;
const artifacts = process.env.ROC_UI_CAPTURE_DIR ?? join(process.cwd(), '.artifacts/content-handoff');
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-content-handoff-'));
  await mkdir(artifacts, {recursive:true});
  await buildViteRenderer({directory, script: contentHandoffScript, style:'html,body{margin:0}'});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:800,height:700,webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args:[join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mountHandoff === 'function');
  assert.equal(await page.evaluate(() => window.nativeAvailable), true, 'the target Electron must support real native view transitions');
  page.setDefaultTimeout(5000);
});
after(async () => {try {await app?.close();} finally {if (directory) await rm(directory, {recursive:true, force:true});}});
const tab = name => page.getByRole('tab', {name, exact:true});
const fresh = async (options={}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(options => {window.enableNative(true); window.mountHandoff(options);}, options);
  await expect(page.getByTestId('notes-draft')).toBeVisible();
  await page.evaluate(async () => {window.finishAnimations(); await new Promise(requestAnimationFrame);});
};
const resolve = async name => {
  await expect.poll(() => page.evaluate(name => typeof window.resolveModule[name], name)).toBe('function');
  await page.evaluate(name => window.resolveModule[name](), name);
};
const ready = async (count=1) => {
  await expect.poll(() => page.evaluate(() => window.transitions.length)).toBe(count);
  await expect.poll(() => page.evaluate(() => Boolean(window.transitions.at(-1)?.ready))).toBe(true);
  return page.evaluate(() => window.transitions.at(-1));
};

test('cold preparation leaves the old draft live, then real old/new pseudo-elements crossfade without a second business tree', async () => {
  await fresh();
  await page.evaluate(() => {window.notesInput=document.querySelector('[data-testid=notes-draft]');});
  await tab('Network').click();
  await expect.poll(() => page.evaluate(() => window.loads.network)).toBe(1);
  await page.getByTestId('notes-draft').fill('edited while preparing');
  assert.equal(await page.evaluate(() => window.transitions.length), 0);
  assert.equal(await page.getByTestId('network-content').count(), 0);
  await resolve('network');
  const receipt = await ready();
  assert.equal(receipt.asyncUpdate, false);
  assert.equal(receipt.ready.rootName, '');
  assert.match(receipt.ready.local, /reading-inspector-panel/u);
  assert.equal(receipt.ready.groupAnimation, 'none');
  assert.equal(receipt.ready.pointerEvents, 'none');
  assert.equal(receipt.ready.oldAnimation, 'roc-content-out');
  assert.equal(receipt.ready.newAnimation, 'roc-content-in');
  assert.equal(receipt.ready.oldOpacity, 0);
  assert.ok(receipt.ready.newOpacity > 0 && receipt.ready.newOpacity < 1);
  await writeFile(join(artifacts, 'native-handoff-normal.json'), JSON.stringify(receipt, null, 2)+'\n');
  await page.screenshot({path:join(artifacts, 'native-handoff-normal.png')});
  assert.deepEqual(receipt.ready.animations.map(animation => animation.name).sort(), ['roc-content-in','roc-content-out']);
  assert.ok(receipt.ready.animations.every(animation => animation.duration === 300));
  assert.ok(receipt.ready.animations.find(animation => animation.name === 'roc-content-in').frames.some(frame => /12px/u.test(frame.transform ?? '')));
  await expect(page.getByTestId('network-content')).toHaveCount(1);
  await expect(page.locator('#reader-inspector-panel-notes')).toHaveAttribute('inert', '');
  await expect(page.locator('#reader-inspector-panel-notes')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.getByTestId('notes-content')).toHaveAttribute('data-active', 'false');
  assert.equal(await page.evaluate(() => window.mounts.network), 1);
  await page.evaluate(() => window.finishAnimations());
  await tab('Notes').click();
  await ready(2);
  await expect(page.getByTestId('notes-draft')).toHaveValue('edited while preparing');
  assert.equal(await page.evaluate(() => window.notesInput === document.querySelector('[data-testid=notes-draft]')), true);
});

test('automatic nested modules prepare before commit and an unexpected fallback skips immediately', async () => {
  await fresh({nested:true});
  await tab('Network').click();
  await resolve('network');
  await expect.poll(() => page.evaluate(() => window.loads.child)).toBe(1);
  assert.equal(await page.evaluate(() => window.transitions.length), 0);
  assert.equal(await page.getByTestId('network-content').count(), 0);
  await resolve('child');
  await ready();
  await expect(page.getByTestId('child-content')).toBeVisible();
  await fresh({nested:true,omitNested:true});
  await tab('Network').click();
  await resolve('network');
  await expect(page.getByText('Nested pending', {exact:true})).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.transitions.at(-1)?.finished)).toBe(true);
  assert.equal(await page.evaluate(() => window.transitions.at(-1).asyncUpdate), false);
  assert.equal(await page.evaluate(() => window.transitions.at(-1).ready), undefined);
  await resolve('child');
  await expect(page.getByTestId('child-content')).toBeVisible();
});

test('a rejected preparation uses the local error surface and retry gets a fresh attempt', async () => {
  await fresh();
  await tab('Network').click();
  await expect.poll(() => page.evaluate(() => window.loads.network)).toBe(1);
  await page.evaluate(() => window.rejectModule.network());
  await expect(page.getByTestId('content-load-error')).toContainText('Synthetic network load failure');
  assert.equal(await page.evaluate(() => window.transitions.length), 0);
  await page.getByTestId('content-load-error').getByRole('button', {name:'重试',exact:true}).click();
  await expect.poll(() => page.evaluate(() => window.loads.network)).toBe(2);
  await resolve('network');
  await expect(page.getByTestId('network-content')).toBeVisible();
  assert.equal(await page.evaluate(() => window.mounts.network), 1);
});

test('rapid requests, hidden/unmounted owners and changed guard or identity reject stale preparation', async () => {
  await fresh();
  await tab('Network').click();
  await tab('Resources').click();
  await resolve('network');
  assert.equal(await page.evaluate(() => window.selectedTab), 'notes');
  await resolve('resources');
  await ready();
  assert.equal(await page.evaluate(() => window.selectedTab), 'resources');
  assert.equal(await page.evaluate(() => window.mounts.network ?? 0), 0);
  for (const action of ['hide','unmount','lock','scope']) {
    await fresh();
    await tab('Network').click();
    await expect.poll(() => page.evaluate(() => window.loads.network)).toBe(1);
    await page.evaluate(action => {
      if (action === 'hide') window.setOpen(false);
      if (action === 'unmount') window.unmountHandoff();
      if (action === 'lock') window.setLocked(true);
      if (action === 'scope') window.setScope('replacement');
      window.resolveModule.network();
    }, action);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => window.selectedTab), 'notes', action);
    assert.equal(await page.evaluate(() => window.transitions.length), 0, action);
    assert.equal(await page.evaluate(() => window.mounts.network ?? 0), 0, action);
  }
});

test('live reduced motion ends an in-flight handoff and the next one uses only 150 ms opacity', async () => {
  await fresh();
  await tab('Evidence').click();
  await ready();
  await page.evaluate(() => document.documentElement.setAttribute('data-reduced-motion','true'));
  await expect.poll(() => page.evaluate(() => window.transitions[0].finished)).toBe(true);
  assert.equal(await page.evaluate(() => window.transitions.length), 1);
  assert.equal(await page.evaluate(() => document.querySelector('[data-content-handoff]') !== null), false);
  await tab('Notes').click();
  const receipt = await ready(2);
  assert.equal(receipt.ready.newAnimation, 'roc-content-fade-in');
  await writeFile(join(artifacts, 'native-handoff-reduced.json'), JSON.stringify(receipt, null, 2)+'\n');
  await page.screenshot({path:join(artifacts, 'native-handoff-reduced.png')});
  assert.ok(receipt.ready.animations.every(animation => animation.duration === 150));
  assert.ok(receipt.ready.animations.every(animation => animation.frames.every(frame => frame.transform === undefined || frame.transform === 'none')));
  await page.evaluate(() => window.finishAnimations());
});

test('absence of the native API keeps selection and lazy readiness functional', async () => {
  await fresh();
  await page.evaluate(() => window.enableNative(false));
  await tab('Network').click();
  await resolve('network');
  await expect(page.getByTestId('network-content')).toBeVisible();
  assert.equal(await page.evaluate(() => window.transitions.length), 0);
  assert.deepEqual(errors, []);
});

test('pointer and keyboard handoffs keep content visible and enter from the chosen tab side', async () => {
  await fresh();
  const bounds = await page.locator('.reading-inspector-panel').first().boundingBox();
  await tab('Evidence').click();
  await ready();
  const frames = await page.evaluate(() => Array.from({length: 101}, (_, i) => window.seekHandoff(i / 100)));
  assert.ok(frames[10].oldOpacity > 0 && frames[10].oldOpacity < 1);
  assert.equal(frames[10].newOpacity, 0);
  assert.ok(frames[30].oldOpacity > 0 && frames[30].newOpacity > 0);
  assert.equal(frames[45].oldOpacity, 0);
  for (const frame of frames) {
    assert.ok(frame.newOpacity + (1 - frame.newOpacity) * frame.oldOpacity > .5, JSON.stringify(frame));
  }
  assert.match(frames[10].newTransform, /12, 0\)$/u);
  assert.equal(frames.at(-1).newOpacity, 1);
  assert.deepEqual(await page.locator('.reading-inspector-panel').first().boundingBox(), bounds);
  await page.evaluate(() => window.finishAnimations());
  await tab('Evidence').focus();
  await page.keyboard.press('ArrowLeft');
  const receipt = await ready(2);
  assert.ok(receipt.ready.animations.every(animation => animation.duration === 240));
  const start = await page.evaluate(() => window.seekHandoff(0));
  assert.match(start.newTransform, /-12, 0\)$/u);
  await expect(tab('Notes')).toBeFocused();
  assert.deepEqual(await page.locator('.reading-inspector-panel').first().boundingBox(), bounds);
});

test('early repeated choices retain the old pixels and late choices inherit the currently painted frame', async () => {
  await fresh();
  await tab('Evidence').click();
  await ready();
  const early = await page.evaluate(() => {
    const before = window.seekHandoff(.12);
    document.querySelector('#reader-inspector-tab-notes').click();
    return before;
  });
  await expect.poll(() => page.evaluate(() => window.selectedTab)).toBe('notes');
  const continued = await page.evaluate(() => window.seekHandoff(0));
  assert.equal(await page.evaluate(() => window.transitions.length), 1, 'the existing outgoing snapshot is retained before destination pixels appear');
  assert.ok(Math.abs(continued.oldOpacity - early.oldOpacity) < .001, JSON.stringify({early,continued}));
  assert.equal(continued.newOpacity, 0);
  await page.evaluate(() => window.seekHandoff(.72));
  const late = await page.evaluate(() => {
    const before = window.sampleHandoff();
    document.querySelector('#reader-inspector-tab-evidence').click();
    return before;
  });
  await ready(2);
  const inherited = await page.evaluate(() => window.seekHandoff(0));
  assert.ok(Math.abs(inherited.oldOpacity - late.newOpacity) < .001, JSON.stringify({late,inherited}));
  assert.equal(inherited.oldTransform, late.newTransform);
  await expect(tab('Evidence')).toHaveAttribute('aria-selected', 'true');
  assert.equal(await page.getByTestId('evidence-content').count(), 1);
});

test('actual scroll and window resize end only local visual work without changing the selected content', async () => {
  for (const action of ['scroll','resize']) {
    await fresh();
    await tab('Evidence').click();
    await ready();
    if (action === 'scroll') {
      await page.evaluate(() => document.querySelector('.reading-inspector-panel').dispatchEvent(new Event('scroll')));
    } else {
      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(900,720));
    }
    await expect.poll(() => page.evaluate(() => document.querySelector('[data-content-handoff]') === null)).toBe(true);
    await expect(tab('Evidence')).toHaveAttribute('aria-selected', 'true');
    assert.equal(await page.evaluate(() => window.handoffAnimations().length), 0);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(800,700));
  }
});

test('a superseded uncommitted capture releases visual work while a lazy choice prepares', async () => {
  await fresh();
  await page.evaluate(() => {window.delayNextCapture = true;});
  await tab('Evidence').click();
  await expect.poll(() => page.evaluate(() => typeof window.releaseCapture)).toBe('function');
  await page.evaluate(() => document.querySelector('#reader-inspector-tab-network').click());
  await expect.poll(() => page.evaluate(() => window.loads.network)).toBe(1);
  assert.equal(await page.evaluate(() => document.querySelector('[data-content-handoff]') === null), true);
  await page.evaluate(() => window.releaseCapture());
  assert.equal(await page.evaluate(() => window.selectedTab), 'notes');
  await resolve('network');
  await ready(2);
  await expect(tab('Network')).toHaveAttribute('aria-selected', 'true');
});

test('scroll before capture completion skips movement but still applies the valid selection', async () => {
  await fresh();
  await page.evaluate(() => {window.delayNextCapture = true;});
  await tab('Evidence').click();
  await expect.poll(() => page.evaluate(() => typeof window.releaseCapture)).toBe('function');
  await page.evaluate(() => {
    document.querySelector('.reading-inspector-panel').dispatchEvent(new Event('scroll'));
    window.releaseCapture();
  });
  await expect(tab('Evidence')).toHaveAttribute('aria-selected', 'true');
  assert.equal(await page.evaluate(() => document.querySelector('[data-content-handoff]') === null), true);
  assert.equal(await page.evaluate(() => window.handoffAnimations().length), 0);
});
