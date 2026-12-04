import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {chooseOption} from './fixtures/choose-option.mjs';

let directory, app, page;
const errors = [];
const clipSource = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-choice-undo-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()], script: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {ChoiceField} from './src/renderer/shared/ChoiceField';
    import {useDraftUndo, useUndoAction} from './src/renderer/shared/use-draft-undo';
    import './src/renderer/styles/index.css';
    const root = createRoot(document.getElementById('root'));
    function App({locked, fieldsetDisabled}) {
      const [value, setValue] = useState(''), [many, setMany] = useState('0');
      const [rows, setRows] = useState([{id:'a',name:'Alice'},{id:'b',name:'Bob'}]);
      const undo = useDraftUndo(rows, setRows, locked);
      const remote = useUndoAction(locked);
      return <main style={{padding:24}}>
        <form onSubmit={event=>{event.preventDefault();window.submitted++;}}>
          <fieldset disabled={fieldsetDisabled}>
            <label>协议<ChoiceField required value={value} onChange={setValue} data-testid="required-choice">
              <option value="">请选择</option><option value="one">协议一</option><option value="two">协议二</option>
            </ChoiceField></label>
            <label>数据源<ChoiceField value={many} onChange={setMany} disabled={locked} data-testid="many-choice">
              <optgroup label="服务">{Array.from({length:10},(_,i)=><option key={i} value={i}>Source {i}</option>)}</optgroup>
            </ChoiceField></label>
          </fieldset>
          <label htmlFor="external-choice">外置标签</label>
          <ChoiceField id="external-choice" value={value} onChange={setValue}>
            <option value="one">第一项</option><option value="two">第二项</option>
          </ChoiceField>
          <button type="submit">提交表单</button>
        </form>
        <section aria-label="作者">
          {rows.map(row=><div key={row.id}>
            <input aria-label={'姓名 '+row.id} value={row.name} onChange={event=>setRows(rows.map(value=>value.id===row.id?{...value,name:event.target.value}:value))}/>
            <button type="button" disabled={locked} onClick={()=>undo.remove(rows.filter(value=>value.id!==row.id),'已移除 '+row.name)}>移除 {row.id}</button>
          </div>)}
          <button type="button" onClick={()=>setRows([...rows,{id:'c',name:'Chris'}])}>添加作者</button>
          <button type="button" onClick={()=>remote.offer('已归档',async()=>{window.remoteCalls++;if(window.failUndo)throw new Error('服务暂时不可用');})}>远端归档</button>
        </section>
        {undo.notice}{remote.notice}
      </main>;
    }
    let generation=0;
    window.submitted=0;window.remoteCalls=0;window.failUndo=false;
    window.renderFixture=(state={},fresh=false)=>{if(fresh)generation++;flushSync(()=>root.render(<App key={generation} {...state}/>));};
    window.renderFixture();
  `, style: 'body {overflow:auto}'});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1184,height:800}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow(); page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('required-choice').waitFor();
});
after(async () => {try {await app?.close();} finally {if (directory) await rm(directory,{recursive:true,force:true});} assert.deepEqual(errors, []);});

test('required selection prevents submit and focuses the visible control', async () => {
  await page.getByRole('button',{name:'提交表单'}).click();
  assert.equal(await page.evaluate(()=>window.submitted), 0);
  await expect(page.getByRole('alert')).toHaveText('请选择协议');
  await expect(page.getByTestId('required-choice').getByRole('radio').first()).toBeFocused();
  await expect(page.getByLabel('协议',{exact:true})).toHaveCount(1);
  await expect(page.getByRole('radiogroup', {name:'外置标签'})).toHaveCount(1);
  await page.getByText('外置标签', {exact:true}).click();
  await expect(page.getByRole('radio', {name:'第一项'})).toBeFocused();
  await chooseOption(page.getByTestId('required-choice'), 'two');
  await page.getByRole('button',{name:'提交表单'}).click();
  assert.equal(await page.evaluate(()=>window.submitted), 1);
});

test('portal choices search and close when the owning fieldset becomes disabled', async () => {
  await page.getByTestId('many-choice').click();
  await page.getByRole('textbox',{name:'搜索数据源'}).fill('Source 8');
  await page.getByRole('textbox',{name:'搜索数据源'}).press('Enter');
  await expect(page.getByTestId('many-choice')).toHaveAttribute('data-value','8');
  await page.getByTestId('many-choice').click();
  await page.evaluate(()=>window.renderFixture({fieldsetDisabled:true}));
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByTestId('many-choice')).toBeDisabled();
  await expect(page.getByTestId('required-choice').getByRole('radio').first()).toBeDisabled();
});

test('clicking a wrapping field label focuses the selected choice without changing its value', async () => {
  await page.evaluate(()=>window.renderFixture({},true));
  await chooseOption(page.getByTestId('required-choice'), 'two');
  const label = page.locator('label').filter({has: page.getByTestId('required-choice')});
  // The label text sits before the inline group; use the real pointer activation.
  await label.click({position: {x: 2, y: 2}});
  await expect(page.getByTestId('required-choice').getByRole('radio', {name: '协议二', exact: true})).toBeChecked();
  await expect(page.getByTestId('required-choice').getByRole('radio', {name: '协议二', exact: true})).toBeFocused();
});

test('draft undo preserves later edits and additions and restores focus', async () => {
  await page.evaluate(()=>window.renderFixture({},true));
  await page.getByRole('button',{name:'移除 a'}).click();
  await page.getByLabel('姓名 b').fill('Robert');
  await page.getByRole('button',{name:'添加作者'}).click();
  await page.getByTestId('draft-undo').click();
  await expect(page.getByLabel('姓名 a')).toHaveValue('Alice');
  await expect(page.getByLabel('姓名 b')).toHaveValue('Robert');
  await expect(page.getByLabel('姓名 c')).toHaveValue('Chris');
  await expect(page.getByLabel('姓名 a')).toBeFocused();
});

test('a control explicitly disabled during a read becomes editable when the read completes', async () => {
  await page.evaluate(()=>window.renderFixture({locked:true}));
  await expect(page.getByTestId('many-choice')).toBeDisabled();
  await page.evaluate(()=>window.renderFixture({}));
  await expect(page.getByTestId('many-choice')).toBeEnabled();
  await chooseOption(page.getByTestId('many-choice'), '2');
  await expect(page.getByTestId('many-choice')).toHaveAttribute('data-value', '2');
});

test('undo observes readonly changes and displays a real asynchronous failure', async () => {
  await page.getByRole('button',{name:'移除 a'}).click();
  await page.evaluate(()=>window.renderFixture({locked:true}));
  await expect(page.getByTestId('draft-undo')).toBeDisabled();
  await page.evaluate(()=>{window.renderFixture({});window.failUndo=true;});
  await page.getByRole('button',{name:'远端归档'}).click();
  await page.getByTestId('draft-undo').click();
  await expect(page.getByRole('alert')).toHaveText('服务暂时不可用');
  assert.equal(await page.evaluate(()=>window.remoteCalls),1);
  await page.evaluate(()=>window.failUndo=false);
  await page.getByTestId('draft-undo').click();
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
});

test('undo receipt expires in six seconds and remains inside the desktop viewport', async () => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.getByRole('button',{name:'远端归档'}).click();
  for (const theme of ['light','dark']) {
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    const audit=await page.evaluate(source=>(0,eval)(source)({viewport:true}),clipSource);
    assert.equal(audit.cut,0,JSON.stringify(audit.issues));
    if(process.env.ROC_UI_AUDIT_DIR)await page.screenshot({path:join(process.env.ROC_UI_AUDIT_DIR,'choice-undo-'+theme+'.png')});
  }
  await page.clock.fastForward(5999);
  await expect(page.getByTestId('draft-undo-toast')).toBeVisible();
  await page.clock.fastForward(1);
  await expect(page.getByTestId('draft-undo-toast')).toHaveAttribute('data-open','false');
  await expect(page.getByTestId('draft-undo-toast')).toHaveAttribute('inert','');
  await expect(page.getByTestId('draft-undo')).toBeDisabled();
  await page.clock.fastForward(130);
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
});
