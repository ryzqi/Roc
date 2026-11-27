import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from '@playwright/test';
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
  assert.equal(receipt.ready.rootName, 'none');
  assert.equal(receipt.ready.groupAnimation, 'none');
  assert.equal(receipt.ready.pointerEvents, 'none');
  assert.equal(receipt.ready.oldAnimation, 'roc-content-out');
  assert.equal(receipt.ready.newAnimation, 'roc-content-in');
  assert.ok(receipt.ready.oldOpacity > 0 && receipt.ready.oldOpacity < 1);
  assert.ok(receipt.ready.newOpacity > 0 && receipt.ready.newOpacity < 1);
  await writeFile(join(artifacts, 'native-handoff-normal.json'), JSON.stringify(receipt, null, 2)+'\n');
  await page.screenshot({path:join(artifacts, 'native-handoff-normal.png')});
  assert.deepEqual(receipt.ready.animations.map(animation => animation.name).sort(), ['roc-content-in','roc-content-out']);
  assert.ok(receipt.ready.animations.every(animation => animation.duration === 150));
  assert.ok(receipt.ready.animations.find(animation => animation.name === 'roc-content-in').frames.some(frame => /4px/u.test(frame.transform ?? '')));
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

test('live reduced motion ends an in-flight handoff and the next one uses only 100 ms opacity', async () => {
  await fresh();
  await tab('Evidence').click();
  await ready();
  await page.evaluate(() => document.documentElement.setAttribute('data-reduced-motion','true'));
  await expect.poll(() => page.evaluate(() => window.transitions[0].finished)).toBe(true);
  assert.equal(await page.evaluate(() => window.transitions.length), 1);
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-content-handoff')), false);
  await tab('Notes').click();
  const receipt = await ready(2);
  assert.equal(receipt.ready.newAnimation, 'roc-content-fade-in');
  await writeFile(join(artifacts, 'native-handoff-reduced.json'), JSON.stringify(receipt, null, 2)+'\n');
  await page.screenshot({path:join(artifacts, 'native-handoff-reduced.png')});
  assert.ok(receipt.ready.animations.every(animation => animation.duration === 100));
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
