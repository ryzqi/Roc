import {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import tailwindcss from '@tailwindcss/vite';
import {_electron, expect} from '../fixtures/electron.mjs';
import {buildViteRenderer} from '../fixtures/build-vite-renderer.mjs';
import {asyncProperty, fc} from '../../property-support.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-popover-consumer-properties-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}', script: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {ModelPicker} from './src/renderer/assistant/model-picker';
      import {InlineCommandBar} from './src/renderer/canvas/InlineCommandBar';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import './src/renderer/styles/index.css';
      const selection={filePath:'generated.tex',selectionText:'Generated selected paragraph',
        lineRange:{start:1,end:1},source:'workspace-file'};
      function Fixture({mode,choices,variant}){
        const [state,setState]=useState({paneWidth:280,left:0,anchor:{x:120,y:160}});
        window.patchConsumer=patch=>flushSync(()=>setState(current=>({...current,...patch})));
        return mode==='model'?<div className="assistant-composer" data-testid="consumer-pane"
          style={{position:'fixed',left:state.left,bottom:20,width:state.paneWidth,display:'flex'}}>
          <ModelPicker choices={choices} currentKey={choices[0].key} label={choices[0].label}
            pending={false} error={null} onOpenSettings={()=>{}} onSelect={()=>{}}/>
        </div>:<InlineCommandBar selection={selection} anchor={state.anchor} busy={false}
          proposal={variant==='proposal'?{original:selection.selectionText,
            replacement:'Generated replacement\\n'.repeat(8),requestId:'generated'}:null}
          onAction={()=>{}} onDismiss={()=>{}} onApplyReplacement={()=>true}
          onAcceptProposal={()=>{}} onRejectProposal={()=>{}}/>;
      }
      const root=createRoot(document.getElementById('root'));let epoch=0;
      window.mountConsumer=props=>flushSync(()=>root.render(<MotionPreferenceProvider>
        <Fixture key={++epoch} {...props}/></MotionPreferenceProvider>));
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1200,height:800,
      webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mountConsumer === 'function');
  await page.emulateMedia({reducedMotion: 'reduce'});
});
after(async () => {
  try { await app?.close(); }
  finally { if (directory) await rm(directory, {recursive: true, force: true}); }
  assert.deepEqual(errors, []);
});

const viewport = fc.record({width: fc.integer({min: 480, max: 1500}),
  height: fc.integer({min: 360, max: 950}), theme: fc.constantFrom('light', 'dark')});
const mount = props => page.evaluate(props => window.mountConsumer(props), props);
async function withinGutter(testId, inline = false) {
  await expect(page.getByTestId(testId)).toBeVisible();
  await expect.poll(() => page.getByTestId(testId).evaluate((element, inline) => {
    const rect = element.getBoundingClientRect();
    const gutter = parseFloat(getComputedStyle(element).getPropertyValue('--shadow-popover-gutter'));
    const pane = document.querySelector('[data-testid="consumer-pane"]')?.getBoundingClientRect();
    const left = inline ? Math.max(0, pane.left) : 0;
    const right = inline ? Math.min(innerWidth, pane.right) : innerWidth;
    return Number.isFinite(gutter) && rect.width > 0 && rect.height > 0 &&
      rect.left >= left + gutter - 1 && rect.right <= right - gutter + 1 &&
      rect.top >= gutter - 1 && rect.bottom <= innerHeight - gutter + 1 &&
      document.documentElement.scrollWidth <= innerWidth;
  }, inline)).toBe(true);
}

asyncProperty(['1d6865c', '06f0339'], 'the real model picker stays within its assistant pane and theme shadow gutter through generated live resizes', [
  fc.array(fc.record({viewport, paneWidth: fc.integer({min: 260, max: 440}),
    percentX: fc.integer({min: 0, max: 100})}), {minLength: 2, maxLength: 5}),
  fc.array(fc.string({minLength: 1, maxLength: 70}), {minLength: 1, maxLength: 12})
], async (operations, labels) => {
  await page.setViewportSize({width: 1200, height: 800});
  await mount({mode: 'model', choices: labels.map((label, index) => ({key: 'provider:model-' + index,
    label: 'Model ' + label, providerId: 'provider', providerLabel: 'Generated provider ' + labels[0], enabled: true}))});
  await page.getByTestId('assistant-model-settings').click();
  for (const {viewport: size, paneWidth, percentX} of operations) {
    await page.setViewportSize({width: size.width, height: size.height});
    await page.evaluate(({paneWidth, percentX}) => window.patchConsumer({paneWidth,
      left: Math.round((innerWidth - paneWidth) * percentX / 100)}), {paneWidth, percentX});
    for (const theme of [size.theme, size.theme === 'light' ? 'dark' : 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await withinGutter('assistant-model-picker', true);
    }
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('assistant-model-settings')).toBeFocused();
}, {numRuns: 12});

asyncProperty(['1d6865c', '06f0339'], 'the real inline toolbar and edit previews remain inside generated viewport and theme gutters at arbitrary selection anchors', [
  fc.constantFrom('toolbar', 'manual', 'proposal'),
  fc.array(fc.record({viewport, percentX: fc.integer({min: -20, max: 120}),
    percentY: fc.integer({min: -20, max: 120})}), {minLength: 2, maxLength: 5})
], async (variant, operations) => {
  await page.setViewportSize({width: 1200, height: 800});
  await mount({mode: 'inline', variant});
  if (variant === 'manual') await page.getByTestId('inline-command-edit-selection').click();
  for (const {viewport: size, percentX, percentY} of operations) {
    await page.setViewportSize({width: size.width, height: size.height});
    await page.evaluate(({percentX, percentY}) => window.patchConsumer({anchor: {
      x: Math.round(innerWidth * percentX / 100), y: Math.round(innerHeight * percentY / 100)}}), {percentX, percentY});
    for (const theme of [size.theme, size.theme === 'light' ? 'dark' : 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await withinGutter('inline-command-bar');
    }
  }
}, {numRuns: 12});
