import {chooseOption,choiceOptions} from './fixtures/choose-option.mjs';
import {recordActivations} from './fixtures/ux-baseline.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';
import { buildViteRenderer } from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const pageErrors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-reading-note-guards-'));
  await buildViteRenderer({ directory, script: `
    import React,{useState} from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { LazyMotion, domAnimation, MotionConfig } from 'motion/react';
    import ReadingNotesPanel from './src/renderer/literature/ReadingNotesPanel';
    import {requestNavigation, cancelNavigation} from './src/renderer/app/navigation-guard';
    window.cancelNavigation = cancelNavigation;
    window.navigate = target => requestNavigation({page:'research', projectId:target}, () => window.destinations.push(target));
    import {routeForView} from './src/renderer/app/routes';
    import {ViewActivity} from './src/renderer/shared/view-activity';
    import { readingNoteSaveSchema, readingNoteExportSchema, readingNoteDeleteSchema } from './src/shared/schemas/research-reading';
    const root = createRoot(document.getElementById('root'));
    let session = 0, stored, related = [];
    const notes = () => [...(stored?[stored]:[]),...related];
    const client = {api:{research:{
      listReadingNotes: () => {
        window.listCalls++;
        if (window.listMode === 'throw') throw new Error('Synthetic reread transport failure');
        if (window.listMode === 'refuse') return Promise.resolve({ok:false,error:{message:'Synthetic reread refused'}});
        if (window.listMode === 'pending') return new Promise(resolve => {window.resolveList = () => resolve({ok:true,data:notes()});});
        return Promise.resolve({ok:true,data:notes()});
      },
      saveReadingNote: raw => {
        const {expectedRevision,...input} = readingNoteSaveSchema.parse(raw);
        window.saveCalls++;
        window.saveInput = input;
        window.expectedRevision = expectedRevision;
        const refusal = {ok:false,error:{message:'Synthetic note revision conflict'}};
        if (window.saveMode === 'refuse') return Promise.resolve(refusal);
        const finish = () => {
          stored = {...input,revision:expectedRevision+1,links:[],createdAt:'2026-11-10',updatedAt:'2026-11-12'};
          return {ok:true,data:stored};
        };
        if (window.saveMode === 'pending') return new Promise(resolve => {window.resolveSave = () => resolve(finish());});
        if (window.saveMode === 'late-success' || window.saveMode === 'late-failure') {
          // Settle against the original project now. Only delivery crosses the remount.
          const reply = window.saveMode === 'late-success' ? finish() : refusal;
          return new Promise(resolve => {window.deliverReply = (patch) => resolve(
            patch ? {ok:true,data:{...reply.data,...patch}} : reply);});
        }
        return Promise.resolve(finish());
      },
      deleteReadingNote: raw => {
        readingNoteDeleteSchema.parse(raw);
        window.deleteCalls++;
        window.deleteInput = raw;
        if (window.deleteMode === 'throw') throw new Error('Synthetic delete transport failure');
        if (window.deleteMode === 'refuse') return Promise.resolve({ok:false,error:{message:'Synthetic delete revision conflict'}});
        const finish = () => {stored = null;return {ok:true,data:{}};};
        if (window.deleteMode === 'pending') return new Promise(resolve => {window.resolveDelete = () => resolve(finish());});
        return Promise.resolve(finish());
      },
      exportReadingNote: raw => {
        readingNoteExportSchema.parse(raw);
        window.exportCalls++;
        if (window.exportMode === 'throw') throw new Error('Synthetic export transport failure');
        if (window.exportMode === 'refuse') return Promise.resolve({ok:false,error:{message:'Synthetic export refused'}});
        if (window.exportMode === 'pending') return new Promise(resolve => {window.resolveExport = () => resolve({ok:true,data:{path:null}});});
        return Promise.resolve({ok:true,data:{path:'/tmp/synthetic-note.md'}});
      }
    }}};
    function RetainedNotes({writable:initialWritable, projectId}) {
      const [active,setActive]=useState(true);
      const [writable,setWritable]=useState(initialWritable),[seed,setSeed]=useState(null);
      window.setNotesActive=value=>flushSync(()=>setActive(value));
      window.setNotesWritable=value=>flushSync(()=>setWritable(value));
      window.setNotesSeed=value=>flushSync(()=>setSeed(value));
      return <div style={{height:620,width:620}}><button data-testid="outside-notes" style={{position:'fixed',top:0,right:0}}>Other workspace</button><ViewActivity active={active}>
        <div hidden={!active} style={{height:'100%'}}><ReadingNotesPanel client={client} projectId={projectId} items={[]} writable={writable}
          seed={seed} onSeedConsumed={()=>{window.seedConsumed++;setSeed(null);}}/></div>
      </ViewActivity></div>;
    }
    function PairedNotes({writable}) {
      const [active,setActive]=useState('notes');
      window.selectNotesPanel=value=>flushSync(()=>setActive(value));
      const navigate=()=>{
        if (!window.navigationAttempts) window.savesBeforeLeaving = window.saveCalls;
        window.navigationAttempts++;
        requestNavigation({page:'research',projectId:'fixture',...routeForView('knowledge')},()=>{
          window.navigationCalls++;setActive('notes');
        });
      };
      return <div style={{height:620,width:620}}>
        <button onClick={navigate} data-testid="knowledge-target">知识检索</button>
        {['reader','notes'].map(panel=><ViewActivity key={panel} active={active===panel}>
        <div data-testid={panel+'-fixture'} hidden={active!==panel} style={{height:'100%'}}>
          <ReadingNotesPanel client={client} projectId="fixture" items={[]} writable={writable}
            itemId={panel==='reader'?'paper':null}/>
        </div>
      </ViewActivity>)}</div>;
    }
    window.mountNotes = (writable = true, withLinks = false, empty = false, paired = false, projectId = 'fixture') => {
      window.listMode = window.saveMode = window.exportMode = window.deleteMode = 'ready';
      window.navigationAttempts = window.navigationCalls = 0;
      window.destinations = [];
      window.listCalls = window.saveCalls = window.exportCalls = window.deleteCalls = window.seedConsumed = 0;
      stored = {id:'note',projectId,itemId:null,title:'Stored note',markdown:'Stored body',
        archived:false,revision:1,links:[],createdAt:'2026-11-10',updatedAt:'2026-11-10'};
      related = withLinks ? [{...stored,id:'linked',title:'Linked note',markdown:'Linked body'}] : [];
      if (withLinks) stored.markdown = '[[Missing note]]\\n\\n[[Linked note]]';
      if (empty) stored = null;
      flushSync(() => root.render(<LazyMotion features={domAnimation}><MotionConfig reducedMotion="user">
        {paired?<PairedNotes key={++session} writable={writable}/>:<RetainedNotes key={++session} writable={writable} projectId={projectId}/>}
      </MotionConfig></LazyMotion>));
    };
    window.closeNotes = () => flushSync(() => root.render(null));
  `, style: 'html,body{margin:0}' });
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:720,height:780}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({ executablePath: electronPath, args: [join(directory, 'main.cjs')] });
  page = await app.firstWindow();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.waitForFunction(() => typeof window.mountNotes === 'function');
});
after(async () => {
  if (page && !page.isClosed()) await page.evaluate(() => window.closeNotes?.());
  try { await app?.close(); } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
});

async function openStoredNote(projectId = 'fixture') {
  pageErrors.length = 0;
  await page.evaluate(id => window.mountNotes(true, false, false, false, id), projectId);
  await chooseOption(page.getByLabel('选择笔记', { exact: true }), 'note');
  await expect(page.getByLabel('笔记标题', { exact: true })).toHaveValue('Stored note');
  await page.getByTestId('notes-options').click();
}

async function makeConflict() {
  await openStoredNote();
  await page.evaluate(() => { window.saveMode = 'refuse'; });
  await page.getByLabel('笔记标题', { exact: true }).fill('Local unsaved note');
  await page.getByTestId('notes-save').click();
  await expect(page.getByRole('alert')).toContainText('Synthetic note revision conflict');
}

test('notes saved in the paper reader appear when returning to the retained project notes view', async () => {
  pageErrors.length = 0;
  await page.evaluate(() => window.mountNotes(true, false, true, true));
  const notes = page.getByTestId('notes-fixture');
  const reader = page.getByTestId('reader-fixture');
  await expect(notes.locator('.reading-notes-no-results')).toHaveText('尚无笔记');
  await expect(reader.getByTestId('notes-create')).toBeEnabled();

  await page.evaluate(() => window.selectNotesPanel('reader'));
  await reader.getByTestId('notes-create').click();
  await reader.getByLabel('笔记标题', { exact: true }).fill('文献笔记同步回归');
  await reader.getByTestId('notes-save').click();
  await expect(reader.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.equal(await page.evaluate(() => window.saveInput.itemId), 'paper');
  await expect(reader.locator('.reading-notes-list strong')).toHaveText('文献笔记同步回归');

  await page.evaluate(() => window.selectNotesPanel('notes'));
  await expect(notes.locator('.reading-notes-list strong')).toHaveText('文献笔记同步回归');
  await expect(notes.locator('.reading-notes-list small')).toHaveText('文献笔记');
  await chooseOption(notes.getByLabel('选择笔记', { exact: true }), {label:'文献笔记同步回归'});
  await expect(notes.getByLabel('笔记标题', { exact: true })).toHaveValue('文献笔记同步回归');
  assert.deepEqual(pageErrors, []);
});

for (const mode of ['late-success', 'late-failure']) {
  test(`UX-05 ${mode} after new input preserves the latest note and its navigation guard`, async () => {
    await openStoredNote();
    await page.evaluate(mode => {window.saveMode = mode;}, mode);
    const title = page.getByLabel('笔记标题', {exact: true});
    const save = page.getByTestId('notes-save');
    await title.fill('Submitted A');
    await save.evaluate(button => {button.click(); button.click();});
    await expect(save).toBeDisabled();
    await title.fill('Still editing B');
    await page.evaluate(() => {window.saveMode = 'ready'; window.deliverReply();});
    await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('未保存');
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('Still editing B');
    await expect(page.getByRole('alert')).toHaveCount(0);
    assert.equal(await page.evaluate(() => window.saveCalls), 1);
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', {cancelable:true}))), false);
    await save.click();
    await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
    assert.deepEqual(await page.evaluate(() => [window.saveCalls, window.saveInput.title, window.expectedRevision]),
      [2, 'Still editing B', mode === 'late-success' ? 2 : 1]);
    assert.deepEqual(pageErrors, []);
  });

  test(`UX-05 ${mode} cannot change a same-ID note in the next project`, async () => {
    await openStoredNote();
    const title = page.getByLabel('笔记标题', {exact: true});
    const save = page.getByTestId('notes-save');
    await page.evaluate(mode => {window.saveMode = mode;}, mode);
    await title.fill('Project A');
    await save.click();
    await expect(save).toBeDisabled();
    const first = await page.evaluate(() => window.saveInput);
    assert.equal(first.projectId, 'fixture');
    assert.deepEqual(pageErrors, []);

    await openStoredNote('other-project');
    await title.fill('Project B');
    await page.evaluate(async () => {
      window.deliverReply();
      await new Promise(resolve => requestAnimationFrame(resolve));
    });
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('Project B');
    await expect(page.getByRole('alert')).toHaveCount(0);
    const status = page.getByTestId('notes-panel').getByRole('status');
    await expect(status).toHaveText('未保存');
    assert.equal(await page.evaluate(() => window.saveCalls), 0);
    await save.click();
    await expect(status).toHaveText('已保存');
    const second = await page.evaluate(() => window.saveInput);
    assert.deepEqual(second, {...first, projectId: 'other-project', title: 'Project B'});
    assert.deepEqual(pageErrors, []);
  });
}

test('UX-05 an unrelated note receipt cannot advance the revision or mark local edits saved', async () => {
  for (const patch of [{projectId: 'other-project'}, {id: 'other-note'}, {revision: 99}]) {
    await openStoredNote();
    await page.evaluate(() => {window.saveMode = 'late-success';});
    await page.getByLabel('笔记标题', {exact: true}).fill('Local edits');
    await page.getByTestId('notes-save').click();
    await page.evaluate(patch => window.deliverReply(patch), patch);
    await expect(page.getByRole('alert')).toContainText('回执');
    await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('保存未完成');
    await expect(page.getByLabel('笔记标题', {exact: true})).toHaveValue('Local edits');
    assert.equal(await page.evaluate(() => window.saveCalls), 1);
  }
});

test('UX-05 returning to the original title during a save still guards navigation until the reply', async () => {
  await openStoredNote();
  await page.evaluate(() => {window.saveMode = 'pending';});
  const title = page.getByLabel('笔记标题', {exact: true});
  await title.fill('Submitted A');
  await page.getByTestId('notes-save').click();
  await title.fill('Stored note');
  const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('roc:before-navigate', {cancelable:true})));
  assert.equal(await canLeave(), false);
  await page.evaluate(() => window.resolveSave());
  await expect(title).toHaveValue('Stored note');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('未保存');
  assert.equal(await canLeave(), false);
  await page.evaluate(() => {window.saveMode = 'ready';});
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.equal(await canLeave(), true);
});

test('UX-05 a closed editor cannot change a reopened note at the same revision or another window', async () => {
  await openStoredNote();
  const opened = app.waitForEvent('window');
  await app.evaluate(({BrowserWindow}, url) => new BrowserWindow({show: false, width: 720, height: 780}).loadURL(url), page.url());
  const second = await opened;
  const title = view => view.getByLabel('笔记标题', {exact: true});
  try {
    await second.evaluate(() => window.mountNotes());
    await chooseOption(second.getByLabel('选择笔记', {exact: true}), 'note');
    await page.evaluate(() => {window.saveMode = 'late-failure';});
    await title(page).fill('Old session');
    await page.getByTestId('notes-save').click();
    await expect(page.getByTestId('notes-save')).toBeDisabled();
    await page.evaluate(() => window.closeNotes());
    await openStoredNote();
    await title(page).fill('Reopened');
    await second.bringToFront();
    await title(second).fill('Other window');
    await page.evaluate(async () => {window.deliverReply(); await new Promise(resolve => requestAnimationFrame(resolve));});
    for (const [view, text] of [[page, 'Reopened'], [second, 'Other window']]) {
      await expect(title(view)).toHaveValue(text);
      await expect(view.getByRole('alert')).toHaveCount(0);
      await expect(view.getByTestId('notes-panel').getByRole('status')).toHaveText('未保存');
      assert.equal(await view.evaluate(() => window.saveCalls), 0);
    }
    await expect(title(second)).toBeFocused();
  } finally {
    await second.evaluate(() => window.closeNotes());
    await second.close();
    await page.bringToFront();
  }
});

for (const mode of ['pending', 'refuse']) {
  test(`T2 UX-06 immediate navigation from a reader note with ${mode} save`, async t => {
    await page.evaluate(mode => {
      window.mountNotes(true, false, true, true);
      window.selectNotesPanel('reader');
      window.saveMode = mode;
    }, mode);
    const reader = page.getByTestId('reader-fixture'), notes = page.getByTestId('notes-fixture');
    const destination = page.getByTestId('knowledge-target');
    const title = 'Timing study', text = 'Measured on page 3';
    const report = await recordActivations(page);
    await reader.getByTestId('notes-create').click();
    await reader.getByLabel('笔记标题', {exact: true}).fill(title);
    await reader.getByRole('button', {name: 'Markdown 源码', exact: true}).click();
    const source = reader.getByLabel('Markdown 源码', {exact: true});
    await source.fill(text);
    await destination.click();
    assert.equal(await page.evaluate(() => window.savesBeforeLeaving), 0);
    await page.waitForFunction(() => window.saveCalls === 1);
    assert.equal(await page.evaluate(() => window.navigationCalls), 0);
    await expect(source).toHaveValue(text);
    if (mode === 'refuse') {
      await expect(reader.getByRole('alert')).toContainText('Synthetic note revision conflict');
      await page.evaluate(() => {window.saveMode = 'ready';});
      await reader.getByTestId('notes-save').click();
    } else {
      await page.evaluate(() => window.resolveSave());
    }
    await page.waitForFunction(() => window.navigationCalls === 1 ||
      document.querySelector('[data-testid="reader-fixture"] [role="status"]')?.textContent === '已保存');
    if (mode === 'refuse') await destination.click();
    await expect(notes.locator('.reading-notes-list strong')).toHaveText(title);
    await chooseOption(notes.getByLabel('选择笔记', {exact: true}), {label: title});
    await expect(notes.getByTestId('notes-editor')).toContainText(text);
    const {navigationAttempts, navigationCalls, saveCalls, saveInput} = await page.evaluate(() =>
      ({navigationAttempts, navigationCalls, saveCalls, saveInput}));
    assert.equal(navigationCalls, 1);
    assert.equal(saveCalls, mode === 'refuse' ? 2 : 1);
    assert.equal(saveInput.projectId, 'fixture');
    assert.equal(saveInput.title, title);
    assert.equal(saveInput.itemId, 'paper');
    assert.equal(saveInput.markdown, text);
    await report(t);
    assert.equal(navigationAttempts, mode === 'pending' ? 1 : 2);
  });
}

test('UX-06 navigation flushes edits made during save and continues only to the last project', async () => {
  await openStoredNote();
  await page.getByRole('button', {name:'Markdown 源码', exact:true}).click();
  const source = page.getByLabel('Markdown 源码', {exact:true});
  await page.evaluate(() => {window.saveMode = 'pending';});
  await source.fill('A');
  assert.equal(await page.evaluate(() => {window.navigate('B'); return window.saveCalls;}), 1);
  await source.fill('A revised');
  await page.evaluate(() => {window.navigate('C'); window.resolveSave();});
  await page.waitForFunction(() => window.saveCalls === 2);
  assert.deepEqual(await page.evaluate(() => [window.expectedRevision, window.saveInput.markdown, window.destinations]), [2, 'A revised', []]);
  await page.evaluate(() => window.resolveSave());
  await expect.poll(() => page.evaluate(() => window.destinations)).toEqual(['C']);
  assert.equal(await page.evaluate(() => window.saveCalls), 2);
});

test('UX-06 cancelled navigation cannot be resumed by a late save and invalid titles get focus', async () => {
  await openStoredNote();
  const title = page.getByLabel('笔记标题', {exact:true});
  await title.fill('  ');
  await page.getByTestId('outside-notes').focus();
  await page.evaluate(() => window.navigate('B'));
  await expect(title).toBeFocused();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toContainText('标题');
  assert.equal(await page.evaluate(() => window.saveCalls), 0);
  await page.evaluate(() => {window.saveMode = 'pending';});
  await title.fill('Corrected');
  await title.press('Meta+s');
  await page.evaluate(() => {window.navigate('C'); window.cancelNavigation(); window.resolveSave();});
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.deepEqual(await page.evaluate(() => [window.saveCalls, window.destinations]), [1, []]);
});

test('UX-06 switching directly to another note saves the current note once', async () => {
  await page.evaluate(() => window.mountNotes(true, true));
  await chooseOption(page.getByLabel('选择笔记', {exact:true}), 'note');
  const title = page.getByLabel('笔记标题', {exact:true});
  await title.fill('Changed');
  await chooseOption(page.getByLabel('选择笔记', {exact:true}), 'linked');
  await expect(title).toHaveValue('Linked note');
  assert.deepEqual(await page.evaluate(() => [window.saveCalls, window.saveInput.id, window.saveInput.title]), [1, 'note', 'Changed']);
});

test('native note export rejects duplicate invocation while the save dialog is open', async () => {
  await openStoredNote();
  await page.evaluate(() => {
    window.exportMode = 'pending';
    const button = [...document.querySelectorAll('button')].find(button => button.textContent === '导出 .md');
    button.click(); button.click();
  });
  assert.equal(await page.evaluate(() => window.exportCalls), 1);
  await expect(page.getByRole('button', { name: '导出 .md', exact: true })).toBeDisabled();
  await page.evaluate(() => window.resolveExport());
  await expect(page.getByRole('button', { name: '导出 .md', exact: true })).toBeEnabled();
  assert.deepEqual(pageErrors, []);
});

test('note export reports thrown failures without losing the note', async () => {
  await openStoredNote();
  await page.evaluate(() => { window.exportMode = 'throw'; });
  await page.getByRole('button', { name: '导出 .md', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic export transport failure');
  await expect(page.getByLabel('笔记标题', { exact: true })).toHaveValue('Stored note');
  assert.deepEqual(pageErrors, []);
});

test('note deletion requires confirmation, blocks duplicate requests and removes the selected note', async () => {
  await openStoredNote();
  await page.getByTestId('notes-options').click();
  await expect(page.getByTestId('notes-delete')).toBeVisible();
  await page.getByTestId('notes-delete').focus();
  await expect(page.getByTestId('notes-delete')).toBeFocused();
  await page.getByTestId('notes-delete').press('Enter');
  const dialog=page.getByTestId('notes-delete-dialog');
  await expect(dialog).toContainText('Stored note');
  await expect(dialog.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  assert.equal(await page.evaluate(()=>window.deleteCalls),0);
  await expect(page.getByTestId('notes-delete')).toBeFocused();
  await page.evaluate(()=>{window.deleteMode='pending';});
  await page.getByTestId('notes-delete').click();
  await page.getByTestId('notes-delete-dialog-confirm').evaluate(button=>{button.click();button.click();});
  assert.equal(await page.evaluate(()=>window.deleteCalls),1);
  assert.deepEqual(await page.evaluate(()=>window.deleteInput),{projectId:'fixture',noteId:'note',expectedRevision:1});
  await expect(page.getByTestId('notes-delete-dialog-confirm')).toBeDisabled();
  await expect(page.getByTestId('notes-delete-dialog-cancel')).toBeDisabled();
  await expect(page.getByLabel('笔记标题',{exact:true})).toBeDisabled();
  await page.evaluate(()=>window.resolveDelete());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveCount(0);
  await expect(page.getByTestId('notes-create')).toBeFocused();
  await expect.poll(async()=> (await choiceOptions(page.getByLabel('选择笔记',{exact:true}))).some(option=>option.value==='note')).toBe(false);
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('笔记已删除');
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  assert.deepEqual(pageErrors,[]);
});

test('empty notes create from the keyboard, focus the title and clear an unmatched search', async () => {
  await page.evaluate(()=>window.mountNotes(true,false,true));
  await page.getByLabel('搜索笔记',{exact:true}).fill('missing');
  await expect(page.getByRole('heading',{name:'没有匹配的笔记',exact:true})).toBeVisible();
  await page.getByTestId('notes-empty-create').focus();
  await page.keyboard.press('Enter');
  const title=page.getByLabel('笔记标题',{exact:true});
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('未命名笔记');
  assert.deepEqual(await title.evaluate(node=>[node.selectionStart,node.selectionEnd]),[0,5]);
  await expect(page.getByLabel('搜索笔记',{exact:true})).toHaveValue('');
  await title.fill('New note');
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.equal(await page.evaluate(()=>window.saveInput.title),'New note');
  await expect.poll(async()=> (await choiceOptions(page.getByLabel('选择笔记',{exact:true}))).some(option=>option.label==='New note')).toBe(true);
});

test('a new unsaved note can be deleted directly without writing or deleting a stored note', async () => {
  await page.evaluate(()=>window.mountNotes(true,false,true));
  await page.getByTestId('notes-create').click();
  await page.getByTestId('notes-delete').click();
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  await page.getByTestId('notes-delete-dialog-confirm').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('笔记已删除');
  await expect(page.getByTestId('notes-empty-create')).toBeVisible();
  await expect(page.getByTestId('notes-create')).toBeFocused();
  assert.equal(await page.evaluate(()=>window.deleteCalls),0);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
});

test('failed note deletion preserves unsaved drafts and never resumes stale autosave', async () => {
  await openStoredNote();
  await page.evaluate(()=>{window.deleteMode='refuse';});
  await page.getByLabel('笔记标题',{exact:true}).fill('Unsaved draft');
  await page.getByTestId('notes-delete').click();
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  await page.getByTestId('notes-delete-dialog-confirm').click();
  await expect(page.getByRole('alert')).toContainText('Synthetic delete revision conflict');
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Unsaved draft');
  await page.evaluate(()=>{window.deleteMode='throw';});
  await page.getByTestId('notes-delete').click();
  await page.getByTestId('notes-delete-dialog-confirm').click();
  await expect(page.getByRole('alert')).toContainText('Synthetic delete transport failure');
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Unsaved draft');
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  assert.deepEqual(pageErrors,[]);
});

test('read-only notes hide writes and retain source reading and export', async () => {
  pageErrors.length = 0;
  await page.evaluate(()=>window.mountNotes(false));
  await chooseOption(page.getByLabel('选择笔记',{exact:true}), 'note');
  await page.getByTestId('notes-options').click();
  await expect(page.getByTestId('notes-delete')).toHaveCount(0);
  await expect(page.getByTestId('notes-save')).toHaveCount(0);
  await expect(page.getByTestId('notes-create')).toHaveCount(0);
  for (const name of ['粗体','斜体','/ 插入','公式','撤销','重做','归档笔记']) {
    await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
  }
  await expect(page.getByLabel('插入笔记链接',{exact:true})).toHaveCount(0);
  await expect(page.getByTestId('notes-editor')).toHaveAttribute('contenteditable','false');
  await expect(page.getByRole('button',{name:'导出 .md',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
  await expect(page.getByLabel('Markdown 源码',{exact:true})).toHaveValue('Stored body');
  await expect(page.getByLabel('Markdown 源码',{exact:true})).toHaveAttribute('readonly','');
  assert.deepEqual(pageErrors,[]);
});

test('revoking note write access retains the draft until a confirmed successful reread', async () => {
  await openStoredNote();
  await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
  const source=page.getByLabel('Markdown 源码',{exact:true});
  await source.fill('Unsaved local evidence');
  await page.evaluate(()=>window.setNotesWritable(false));
  await expect(source).toHaveValue('Unsaved local evidence');
  await expect(source).toHaveAttribute('readonly','');
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveAttribute('readonly','');
  await expect(page.getByTestId('notes-save')).toHaveCount(0);
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('roc:before-navigate',{cancelable:true}))),false);
  await page.getByRole('button',{name:'放弃草稿并重读',exact:true}).click();
  const confirmation=page.getByTestId('notes-discard-dialog');
  await expect(confirmation.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await confirmation.getByRole('button',{name:'取消',exact:true}).click();
  await expect(source).toHaveValue('Unsaved local evidence');
  await page.evaluate(()=>{window.listMode='refuse';});
  await page.getByRole('button',{name:'放弃草稿并重读',exact:true}).click();
  await confirmation.getByRole('button',{name:'放弃草稿并重读',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic reread refused');
  await expect(source).toHaveValue('Unsaved local evidence');
  await page.evaluate(()=>{window.listMode='ready';});
  await page.getByRole('button',{name:'放弃草稿并重读',exact:true}).click();
  await confirmation.getByRole('button',{name:'放弃草稿并重读',exact:true}).click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
  await expect(page.getByLabel('Markdown 源码',{exact:true})).toHaveValue('Stored body');
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('roc:before-navigate',{cancelable:true}))),true);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  assert.deepEqual(pageErrors,[]);
});

test('read-only wiki links open existing notes without creating missing targets', async () => {
  pageErrors.length = 0;
  await page.evaluate(()=>window.mountNotes(false,true));
  await chooseOption(page.getByLabel('选择笔记',{exact:true}), 'note');
  await page.getByRole('link',{name:'[[Missing note]]',exact:true}).click();
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Stored note');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  await expect(page.getByRole('alert')).toContainText('只读');
  assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('roc:before-navigate',{cancelable:true}))),true);
  await page.getByRole('link',{name:'[[Linked note]]',exact:true}).press('Enter');
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Linked note');
  await expect(page.getByTestId('notes-editor')).toContainText('Linked body');
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  assert.deepEqual(pageErrors,[]);
});

test('read-only notes defer an incoming excerpt until write access returns', async () => {
  pageErrors.length = 0;
  await page.evaluate(()=>window.mountNotes(false));
  await chooseOption(page.getByLabel('选择笔记',{exact:true}), 'note');
  await page.evaluate(()=>window.setNotesSeed({id:'pending-excerpt',text:'Retained excerpt'}));
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Stored note');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.equal(await page.evaluate(()=>window.seedConsumed),0);
  assert.equal(await page.evaluate(()=>window.saveCalls),0);
  await page.evaluate(()=>window.setNotesWritable(true));
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('阅读摘录');
  await expect(page.getByTestId('notes-editor')).toContainText('Retained excerpt');
  assert.equal(await page.evaluate(()=>window.seedConsumed),1);
  assert.deepEqual(pageErrors,[]);
});

test('rereading a conflicted note confirms discard, freezes replacement and retains the draft on failure', async () => {
  await makeConflict();
  await page.getByRole('button', { name: '放弃草稿并重读', exact: true }).click();
  const confirmation = page.getByTestId('notes-discard-dialog');
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByLabel('笔记标题', { exact: true })).toHaveValue('Local unsaved note');
  await page.evaluate(() => { window.listMode = 'throw'; });
  await page.getByRole('button', { name: '放弃草稿并重读', exact: true }).click();
  await confirmation.getByRole('button', { name: '放弃草稿并重读', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic reread transport failure');
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByLabel('笔记标题', { exact: true })).toHaveValue('Local unsaved note');
  await page.evaluate(() => { window.listMode = 'pending'; });
  await page.getByRole('button', { name: '放弃草稿并重读', exact: true }).click();
  await confirmation.getByRole('button', { name: '放弃草稿并重读', exact: true }).click();
  await expect(page.getByLabel('笔记标题', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '将草稿另存为副本', exact: true })).toBeDisabled();
  await page.evaluate(() => { window.listMode = 'ready'; window.resolveList(); });
  await expect(page.getByLabel('笔记标题', { exact: true })).toHaveValue('Stored note');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.deepEqual(pageErrors, []);
});

test('formula composition confirmation does not insert or erase unfinished LaTeX', async () => {
  await openStoredNote();
  await page.getByRole('button', {name: '公式', exact: true}).click();
  const input = page.getByLabel('LaTeX 公式', { exact: true });
  await input.fill('x^2');
  await input.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  await input.press('Enter');
  await expect(input).toHaveValue('x^2');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(page.getByTestId('notes-editor').locator('.katex')).toBeVisible();
  await page.getByRole('button', { name: 'Markdown 源码', exact: true }).click();
  await expect(page.getByLabel('Markdown 源码', { exact: true })).toHaveValue(/x\^2/u);
  assert.deepEqual(pageErrors, []);
});

test('note save preserves edits made after submission and writes the latest draft on retry', async () => {
  await openStoredNote();
  await page.evaluate(() => { window.saveMode = 'pending'; });
  await page.getByLabel('笔记标题', { exact: true }).fill('Submitted title');
  await page.getByTestId('notes-save').click();
  await page.getByLabel('笔记标题', { exact: true }).fill('Later title');
  await page.evaluate(() => window.resolveSave());
  await expect(page.getByLabel('笔记标题', { exact: true })).toHaveValue('Later title');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('未保存');
  await page.evaluate(() => { window.saveMode = 'ready'; });
  await page.getByTestId('notes-save').click();
  assert.equal(await page.evaluate(() => window.saveInput.title), 'Later title');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.deepEqual(pageErrors, []);
});


test('formula drafts and Markdown source render math live without saving or exposing raw HTML', async () => {
  await openStoredNote();
  await page.getByTestId('notes-options').click();
  await page.getByRole('button', {name:'公式',exact:true}).click();
  const input=page.getByLabel('LaTeX 公式', {exact:true});
  await input.fill('\\frac{a}{b}');
  await expect(page.getByTestId('notes-formula-preview').locator('.katex')).toBeVisible();
  assert.equal(await page.getByTestId('notes-editor').locator('.katex').count(),0);
  await input.fill('\\frac{');
  await expect(page.getByTestId('notes-formula-preview')).toContainText('公式尚未完整');
  await input.fill('x^2');
  await expect(page.getByTestId('notes-formula-preview').locator('.katex')).toBeVisible();
  await page.getByRole('button', {name:'Markdown 源码',exact:true}).click();
  const source=page.getByLabel('Markdown 源码',{exact:true});
  await source.fill('# Live preview\n\nInline $E=mc^2$\n\n$$\n\\frac{a}{b}\n$$\n\n<script>window.mathUnsafe=true</script>');
  const preview=page.getByTestId('notes-markdown-preview');
  await expect(preview.getByRole('heading',{name:'Live preview'})).toBeVisible();
  await expect(preview.locator('.katex')).toHaveCount(2);
  // KaTeX 0.18+ prefixes its layout classes. A nested 0.16 renderer paired
  // with the app's current CSS still emits math, but loses fraction layout.
  assert.equal(await preview.locator('.base, .strut').count(),0);
  assert.ok(await preview.locator('.katex-base').count()>0);
  const fraction=preview.locator('.katex-display .frac-line');
  await expect(fraction).toBeVisible();
  assert.equal(await fraction.evaluate(node=>getComputedStyle(node).borderBottomStyle),'solid');
  assert.equal(await page.evaluate(()=>window.mathUnsafe),undefined);
  assert.equal(await preview.locator('script').count(),0);
  await page.evaluate(()=>{document.getElementById('root').firstElementChild.style.width='420px';});
  const sourceBounds=await source.boundingBox();
  const previewBounds=await preview.boundingBox();
  assert.ok(sourceBounds.y+sourceBounds.height<=previewBounds.y+1,'source must not overlap its live preview');
  assert.ok(previewBounds.height>=140,'live preview retains a readable height');
  await source.fill('Unclosed $x +');
  await expect(preview).toContainText('Unclosed $x +');
  await source.fill('$$\n\\frac{\n$$');
  await expect(preview.locator('.katex-error')).toBeVisible();
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.deepEqual(pageErrors,[]);
});

test('hidden notes release only Markdown preview and retain the exact source editor and pending save', async () => {
  await openStoredNote();
  await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
  await page.evaluate(()=>{window.saveMode='pending';});
  const source=page.getByLabel('Markdown 源码',{exact:true});
  const markdown=Array.from({length:60},(_,index)=>`### Section ${index}\n\nEvidence with $E=mc^2$ and a retained source draft.`).join('\n\n');
  await source.fill(markdown);
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('保存中…');
  await expect(page.getByTestId('notes-markdown-preview').locator('.katex')).toHaveCount(60);
  const location=await page.evaluate(()=>{
    const source=document.querySelector('[aria-label="Markdown 源码"]');
    const preview=document.querySelector('[data-testid="notes-markdown-preview"] .scientific-markdown');
    window.retainedNoteSource=source;source.setSelectionRange(20,55);source.scrollTop=120;preview.scrollTop=180;
    return {source:source.scrollTop,preview:preview.scrollTop};
  });
  assert.ok(location.preview>0);
  await page.evaluate(()=>window.setNotesActive(false));
  await expect(page.locator('.reading-notes-list li')).toHaveCount(0);
  await expect(page.getByTestId('notes-markdown-preview').locator('.scientific-markdown')).toHaveCount(0);
  assert.equal(await source.evaluate(node=>node===window.retainedNoteSource),true);
  await expect(source).toHaveValue(markdown);
  await page.getByTestId('outside-notes').focus();
  await page.evaluate(()=>window.resolveSave());
  await expect(page.getByTestId('notes-panel').getByRole('status',{includeHidden:true})).toHaveText('已保存');
  await page.evaluate(()=>window.setNotesActive(true));
  await expect(page.getByTestId('notes-markdown-preview').locator('.katex')).toHaveCount(60);
  await expect.poll(()=>page.getByTestId('notes-markdown-preview').locator('.scientific-markdown').evaluate(node=>node.scrollTop)).toBe(location.preview);
  assert.deepEqual(await source.evaluate(node=>({same:node===window.retainedNoteSource,start:node.selectionStart,end:node.selectionEnd,scroll:node.scrollTop})),
    {same:true,start:20,end:55,scroll:location.source});
  await expect(page.getByTestId('outside-notes')).toBeFocused();
  assert.equal(await page.evaluate(()=>window.saveCalls),1);
  assert.deepEqual(pageErrors,[]);
});
