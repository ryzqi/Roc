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
  directory = await mkdtemp(join(tmpdir(), 'roc-popover-close-lifetime-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-app)}main{padding:48px}',
    script: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion,domAnimation} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {SelectMenu} from './src/renderer/shared/SelectMenu';
      import {WindowChrome} from './src/renderer/shell/WindowChrome';
      import {ScientificPaperSourceReference} from './src/renderer/literature/WikiRevisionInspector';
      import './src/renderer/styles/index.css';
      const options=Array.from({length:14},(_,index)=>({value:String(index),label:'项目 '+index}));
      const projects=options.map(option=>({id:option.value,title:option.label}));
      const client={api:{research:{readWikiPaperKnowledge:input=>new Promise(resolve=>{
        window.sourceRequests.push({input,resolve});
      })}}};
      function Harness({mode}){
        const [value,setValue]=useState('0');
        const [reference,setReference]=useState({documentId:'source-a',generationId:'generation-a'});
        window.patchSource=next=>flushSync(()=>setReference(next));
        if(mode==='chrome')return <WindowChrome projectId={value} projectName={'项目 '+value} projects={projects}
          onOpenProject={id=>{window.chosen.push(id);setValue(id);}} onBackToPortal={()=>{}} onOpenSearch={()=>{}}
          sidebarCollapsed={false} onToggleSidebar={()=>{}} assistantOpen={false} onToggleAssistant={()=>{}}
          assistantRunning={false} onOpenGit={()=>{}} onOpenManagement={()=>{}} layoutPreset="research" onChangePreset={()=>{}}/>;
        return <main>{mode==='source'
          ? <ScientificPaperSourceReference client={client} projectId="project" source={reference}/>
          : <SelectMenu label="项目" value={value} options={options} onChange={next=>{window.chosen.push(next);setValue(next);}} testId="lifetime-select"/>}
          <button data-testid="lifetime-outside" style={{position:'absolute',left:700,top:500}}>外部操作</button>
        </main>;
      }
      const root=createRoot(document.getElementById('root'));let epoch=0;
      window.flushAction=action=>flushSync(action);
      window.popoverSnapshot=(root,trigger)=>{
        const frame=root.querySelector('.anchored-popover-frame'),surface=root.querySelector('.anchored-popover-surface');
        return {time:performance.now(),position:root.style.transform,root:root.getBoundingClientRect().toJSON(),
          trigger:trigger.getBoundingClientRect().toJSON(),surface:surface.getBoundingClientRect().toJSON(),
          frame:frame.getBoundingClientRect().toJSON(),transform:getComputedStyle(frame).transform,
          opacity:getComputedStyle(frame).opacity,animations:frame.getAnimations().map(a=>({time:a.currentTime,state:a.playState}))};
      };
      window.mountLifetime=mode=>{
        window.chosen=[];window.sourceRequests=[];
        flushSync(()=>root.render(<LazyMotion features={domAnimation}><MotionPreferenceProvider>
          <Harness key={++epoch} mode={mode}/>
        </MotionPreferenceProvider></LazyMotion>));
      };
      window.mountLifetime('select');
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640,titleBarStyle:'hiddenInset',
      webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mountLifetime === 'function');
});
after(async () => {
  try { await app?.close(); } finally { if (directory) await rm(directory, {recursive: true, force: true}); }
  assert.deepEqual(errors, []);
});
const settlePopover = async () => {
  await page.waitForFunction(() => {
    const root = document.querySelector('.anchored-popover-position');
    const surface = root?.querySelector('.anchored-popover-surface');
    const frame = root?.querySelector('.anchored-popover-frame');
    return root?.dataset.state === 'open' && surface && frame &&
      getComputedStyle(surface).opacity === '1' && frame.getAnimations().length === 0;
  });
  // Filtering and loaded content also reposition through ResizeObserver and
  // Floating UI. Begin this exit assertion from their settled presentation.
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
};

test('searchable SelectMenu keeps its filtered rows during exit and resets on rapid reopen', async () => {
  await page.evaluate(() => window.mountLifetime('select'));
  const trigger = page.getByTestId('lifetime-select');
  await trigger.click();
  await page.getByRole('textbox', {name: '搜索项目'}).fill('项目 13');
  await expect(page.getByRole('option')).toHaveCount(1);
  await settlePopover();
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[data-testid="lifetime-select-menu"]');
    const surface = root.querySelector('.anchored-popover-surface');
    const before = surface.getBoundingClientRect().toJSON();
    const option = root.querySelector('[role="option"]');
    const trigger = document.querySelector('[data-testid="lifetime-select"]');
    const timeline = [window.popoverSnapshot(root, trigger)];
    window.flushAction(() => option.click());
    timeline.push(window.popoverSnapshot(root, trigger));
    await new Promise(requestAnimationFrame);
    timeline.push(window.popoverSnapshot(root, trigger));
    await new Promise(requestAnimationFrame);
    timeline.push(window.popoverSnapshot(root, trigger));
    return {same: surface === root.querySelector('.anchored-popover-surface'), before, timeline,
      after: surface.getBoundingClientRect().toJSON(), query: root.querySelector('input').value,
      sameOption: option === root.querySelector('[role="option"]'), options: root.querySelectorAll('[role="option"]').length,
      inert: root.inert, state: root.dataset.state, chosen: window.chosen,
      exiting: root.querySelector('.anchored-popover-frame').getAnimations().length > 0};
  });
  assert.equal(result.same, true); assert.equal(result.sameOption, true); assert.equal(result.options, 1);
  assert.equal(result.query, '项目 13'); assert.equal(result.inert, true); assert.equal(result.state, 'close');
  assert.deepEqual(result.after, result.before); assert.deepEqual(result.chosen, ['13']); assert.equal(result.exiting, true, JSON.stringify(result));
  await trigger.click();
  await expect(page.getByRole('textbox', {name: '搜索项目'})).toHaveValue('');
  await expect(page.getByRole('option')).toHaveCount(14);
  await expect(page.getByRole('option', {name: '项目 13', exact: true})).toHaveAttribute('aria-selected', 'true');
});

test('project selection keeps the filtered exit geometry and clears only when opened again', async () => {
  await page.evaluate(() => window.mountLifetime('chrome'));
  const trigger = page.getByTestId('titlebar-projects');
  await trigger.click();
  await page.getByTestId('titlebar-project-search').fill('项目 13');
  await expect(page.getByTestId('titlebar-project-13')).toBeVisible();
  await settlePopover();
  const result = await page.evaluate(async () => {
    const root = document.querySelector('[data-testid="titlebar-project-picker"]');
    const surface = root.querySelector('.anchored-popover-surface');
    const before = surface.getBoundingClientRect().toJSON();
    const trigger = document.querySelector('[data-testid="titlebar-projects"]');
    const timeline = [window.popoverSnapshot(root, trigger)];
    window.flushAction(() => root.querySelector('[data-testid="titlebar-project-13"]').click());
    timeline.push(window.popoverSnapshot(root, trigger));
    await new Promise(requestAnimationFrame);
    timeline.push(window.popoverSnapshot(root, trigger));
    await new Promise(requestAnimationFrame);
    timeline.push(window.popoverSnapshot(root, trigger));
    return {before, timeline, after: surface.getBoundingClientRect().toJSON(), query: root.querySelector('input').value,
      rows: root.querySelectorAll('button[title]').length, inert: root.inert, state: root.dataset.state,
      chosen: window.chosen, exiting: root.querySelector('.anchored-popover-frame').getAnimations().length > 0};
  });
  assert.equal(result.query, '项目 13'); assert.equal(result.rows, 1); assert.equal(result.inert, true);
  assert.equal(result.state, 'close'); assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.chosen, ['13']); assert.equal(result.exiting, true, JSON.stringify(result));
  await trigger.click();
  await expect(page.getByTestId('titlebar-project-search')).toHaveValue('');
  await expect(page.getByTestId('titlebar-project-picker').locator('button[title]')).toHaveCount(14);
  await expect(page.getByTestId('titlebar-project-13')).toHaveAttribute('aria-current', 'page');
});

test('scientific source content is lazy, survives exit and starts a fresh guarded read on reopen', async () => {
  await page.evaluate(() => window.mountLifetime('source'));
  assert.equal(await page.evaluate(() => window.sourceRequests.length), 0);
  const trigger = page.getByRole('button', {name: '科研知识来源状态', exact: true});
  await trigger.click();
  await expect.poll(() => page.evaluate(() => window.sourceRequests.length)).toBe(1);
  await page.evaluate(() => window.sourceRequests[0].resolve({ok: true, data: {state: 'missing', publishedJob: null}}));
  await expect(page.getByTestId('wiki-scientific-source-status')).toHaveText('科研知识尚未生成生成草稿');
  const result = await page.evaluate(async () => {
    const content = document.querySelector('[data-testid="wiki-paper-knowledge"]');
    const root = content.closest('.anchored-popover-position');
    const surface = root.querySelector('.anchored-popover-surface');
    const before = surface.getBoundingClientRect().toJSON(), text = content.textContent;
    const trigger = document.querySelector('button[aria-haspopup="dialog"]');
    const timeline = [window.popoverSnapshot(root, trigger)];
    window.flushAction(() => document.querySelector('button[aria-haspopup="dialog"]').click());
    window.patchSource({documentId: 'source-b', generationId: 'generation-b'});
    timeline.push(window.popoverSnapshot(root, trigger));
    await new Promise(requestAnimationFrame);
    timeline.push(window.popoverSnapshot(root, trigger));
    await new Promise(requestAnimationFrame);
    timeline.push(window.popoverSnapshot(root, trigger));
    return {same: content === document.querySelector('[data-testid="wiki-paper-knowledge"]'), text, timeline,
      afterText: content.textContent, before, after: surface.getBoundingClientRect().toJSON(), inert: root.inert,
      state: root.dataset.state, requests: window.sourceRequests.map(request => request.input),
      exiting: root.querySelector('.anchored-popover-frame').getAnimations().length > 0};
  });
  assert.equal(result.same, true); assert.equal(result.afterText, result.text); assert.deepEqual(result.after, result.before, JSON.stringify(result));
  assert.equal(result.inert, true); assert.equal(result.state, 'close'); assert.equal(result.exiting, true);
  assert.deepEqual(result.requests, [{projectId: 'project', documentId: 'source-a', generationId: 'generation-a'}]);
  await trigger.click();
  await expect.poll(() => page.evaluate(() => window.sourceRequests.length)).toBe(2);
  await expect(page.getByTestId('wiki-scientific-source-status')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.sourceRequests[1].input),
    {projectId: 'project', documentId: 'source-b', generationId: 'generation-b'});
  await trigger.click();
  await trigger.click();
  await expect.poll(() => page.evaluate(() => window.sourceRequests.length)).toBe(3);
  await page.evaluate(() => {
    window.sourceRequests[1].resolve({ok: true, data: {state: 'missing', publishedJob: null, configurationError: '旧读取不得显示'}});
    window.sourceRequests[2].resolve({ok: true, data: {state: 'missing', publishedJob: null, configurationError: '新读取有效'}});
  });
  await expect(page.getByRole('alert')).toHaveText('新读取有效');
  await expect(page.getByText('旧读取不得显示')).toHaveCount(0);
  await trigger.click();
  await expect(page.getByTestId('wiki-paper-knowledge')).toHaveCount(0);
});
