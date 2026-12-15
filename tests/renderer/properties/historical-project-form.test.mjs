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
  directory = await mkdtemp(join(tmpdir(), 'roc-project-form-properties-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}', script: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {ProjectFormDialog} from './src/renderer/project/ProjectFormDialog';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import './src/renderer/styles/index.css';
      const project={id:'generated-project',title:'Existing title',description:'Existing goal',
        language:'en',workspacePath:'/research/existing'};
      function Fixture({mode}){
        const [pending,setPending]=useState(false);
        return <ProjectFormDialog open mode={mode} project={mode==='edit'?project:null}
          pending={pending} submitError={null} onCancel={()=>{}}
          onPickWorkspace={async()=>({status:'picked',path:'/research/generated'})}
          onSubmit={values=>{window.submissions.push(values);setPending(true);}}/>;
      }
      const root=createRoot(document.getElementById('root'));let epoch=0;
      window.unmountProject=()=>root.unmount();
      window.mountProject=mode=>{window.submissions=[];flushSync(()=>root.render(
        <MotionPreferenceProvider><Fixture key={++epoch} mode={mode}/></MotionPreferenceProvider>));};
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1000,height:700,
      webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mountProject === 'function');
  await page.emulateMedia({reducedMotion: 'reduce'});
});
after(async () => {
  try {
    await page?.evaluate(() => window.unmountProject?.());
    await app?.close();
  }
  finally { if (directory) await rm(directory, {recursive: true, force: true}); }
  assert.deepEqual(errors, []);
});

async function mount(mode) {
  await page.evaluate(mode => window.mountProject(mode), mode);
  await expect(page.getByTestId('project-form-title')).toHaveValue(mode === 'edit' ? 'Existing title' : '');
}
const boundary = fc.oneof(
  fc.record({field: fc.constant('title'), length: fc.constantFrom(0, 1, 199, 200, 201)}),
  fc.record({field: fc.constant('description'), length: fc.constantFrom(0, 1, 4999, 5000, 5001)})
);

asyncProperty(['1d6865c'], 'project fields validate changed values on blur at generated trim boundaries and clear recovered errors', [
  fc.constantFrom('create', 'edit'), boundary, fc.constantFrom('a', '研', 'Z'),
  fc.constantFrom(' ', '\t', '\n  ')
], async (mode, {field, length}, character, whitespace) => {
  await page.setViewportSize({width: 900, height: 700});
  await mount(mode);
  const input = page.getByTestId('project-form-' + field);
  const other = page.getByTestId(field === 'title' ? 'project-form-description' : 'project-form-title');
  const error = page.getByTestId('project-form-' + field + '-error');
  await input.focus();
  await other.focus();
  await expect(error).toHaveCount(0);

  await input.fill('   ');
  await other.focus();
  await expect(error).toHaveCount(1);
  await expect(input).toHaveAttribute('aria-invalid', 'true');

  const value = whitespace + character.repeat(length) + whitespace;
  await input.fill(value);
  await other.focus();
  const invalid = length === 0 || length > (field === 'title' ? 200 : 5000);
  await expect(error).toHaveCount(invalid ? 1 : 0);
  await expect(input).toHaveAttribute('aria-invalid', String(invalid));
  if (invalid) assert.equal(await input.getAttribute('aria-describedby'), await error.getAttribute('id'));

  await input.fill(' Recovered value ');
  await other.focus();
  await expect(error).toHaveCount(0);
  await expect(input).toHaveAttribute('aria-invalid', 'false');
  assert.deepEqual(await page.evaluate(() => window.submissions), []);
}, {numRuns: 12, examples: [
  ['create', {field: 'title', length: 201}, 'a', ' '],
  ['edit', {field: 'description', length: 5001}, '研', '\n  ']
]});

asyncProperty(['1d6865c'], 'project footer remains visible outside the scrolling form in generated short windows and submits trimmed values through its native form owner', [
  fc.constantFrom('create', 'edit'),
  fc.record({width: fc.integer({min: 480, max: 1100}), height: fc.integer({min: 260, max: 440}),
    theme: fc.constantFrom('light', 'dark')}),
  fc.integer({min: 1, max: 180}), fc.integer({min: 1, max: 800})
], async (mode, size, titleLength, descriptionLength) => {
  await page.setViewportSize({width: size.width, height: size.height});
  await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, size.theme);
  await mount(mode);
  if (mode === 'create') await page.getByTestId('project-form-pick-workspace').click();
  await page.getByTestId('project-form-title').fill('  ' + 'T'.repeat(titleLength) + '  ');
  await page.getByTestId('project-form-description').fill(' \n' + '目'.repeat(descriptionLength) + '\n ');
  const submit = page.getByTestId('project-form-submit');
  for (const end of [false, true]) {
    const geometry = await submit.evaluate((button, end) => {
      const form = button.form;
      const scroller = form.parentElement;
      scroller.scrollTop = end ? scroller.scrollHeight : 0;
      const rect = button.getBoundingClientRect();
      const cancel = document.querySelector('[data-testid="project-form-cancel"]').getBoundingClientRect();
      return {nativeOwner: !!form && !form.contains(button), scrollable: scroller.scrollHeight > scroller.clientHeight,
        visible: [rect, cancel].every(r => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth),
        overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight};
    }, end);
    assert.deepEqual(geometry, {nativeOwner: true, scrollable: true, visible: true, overflow: false});
  }
  await submit.click();
  await expect(submit).toBeDisabled();
  assert.deepEqual(await page.evaluate(() => window.submissions), [{title: 'T'.repeat(titleLength),
    description: '目'.repeat(descriptionLength), language: mode === 'create' ? 'zh' : 'en',
    workspacePath: mode === 'create' ? '/research/generated' : '/research/existing'}]);
}, {numRuns: 12});
