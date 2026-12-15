import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import { buildViteRenderer } from './fixtures/build-vite-renderer.mjs';
import {recordActivations} from './fixtures/ux-baseline.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-discovery-'));
  await buildViteRenderer({ directory, plugins: [tailwindcss()], script: `
    import './src/renderer/styles/index.css';
    import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import DiscoverySearch from './src/renderer/literature/DiscoverySearch';
    import {useLiteratureImportActions} from './src/renderer/literature/use-literature-import-actions';
    import {ViewActivity} from './src/renderer/shared/view-activity';
    import {ModalShell} from './src/renderer/shell/ModalShell';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    const record=id=>({id,title:'Paper '+id,authors:['Author'],publishedYear:2026,openAccessUrl:null,
      abstract:'Abstract for '+id+'. '.repeat(160),doi:'10.1234/'+id,url:'https://example.invalid/'+id});
    const candidate=id=>({candidateId:id,identity:id,record:record(id),archived:id==='archived',
      matchedLibraryItemId:id==='known'?'existing':id==='archived'?'saved':null,conflicts:[],identityConflicts:[],versionRelations:[],
      origins:[{source:'crossref',rank:1,externalId:id,record:record(id),review:{publicationType:null,copies:[],updates:[],retraction:{status:id==='second' && window.mixed?'retracted':'unknown'}}}]});
    window.restores=[]; window.searches=[]; window.imports=[]; window.pages=[];
    const progressListeners=new Set();
    window.progressListeners=()=>progressListeners.size;
    window.emitProgress=event=>{for(const listener of progressListeners)listener(event);};
    const client={api:{research:{
      getLibraryItem:async ({id})=>({ok:true,data:{id,revision:3,archived:!window.restores.length,projectIds:['other']}}),
      archiveLibraryItem:async input=>{window.restores.push(input);return {ok:true,data:{...input,projectIds:['other']}};},
      onLiteratureSearchProgress:listener=>{progressListeners.add(listener);return()=>progressListeners.delete(listener);},
      searchLiterature:async input=>{window.searches.push(input);if(window.holdSearch)await new Promise(resolve=>{window.finishSearch=resolve;});
        if(window.failSearch)return {ok:false,error:{message:'Synthetic search unavailable'}};
        const ids=window.mixed?['known','archived','first','second']:window.pagedResults?Array.from({length:30},(_,i)=>'paged-'+i):window.largeResults?['known','first','second',...Array.from({length:40},(_,i)=>'extra-'+i)]:['known','first','second'];
        const complete=window.mixed && window.acceptImport;
        return {ok:true,data:{searchId:'search-one',status:complete?'complete':'partial',total:window.pagedResults?65:ids.length,nextOffset:window.pagedResults?30:null,
        candidates:ids.map(candidate),warnings:[],truncated:false,
        sources:[{source:'crossref',status:'ok',returnedCount:ids.length,errorCode:null,retryAfterMs:null},
          complete?{source:'semantic_scholar',status:'empty',returnedCount:0,errorCode:null,retryAfterMs:null}:
            {source:'semantic_scholar',status:'rate_limited',returnedCount:0,errorCode:'rate_limit',retryAfterMs:30000}]}};},
      readLiteratureSearch:async input=>{window.pages.push(input);if(window.holdPage)await new Promise(resolve=>window.finishPage=resolve);
        if(window.failPage)return {ok:false,error:{message:'Page unavailable'}};
        return {ok:true,data:{searchId:input.searchId,status:'complete',total:65,nextOffset:input.offset===30?60:null,
          candidates:Array.from({length:Math.min(30,65-input.offset)},(_,i)=>candidate('paged-'+(input.offset+i))),sources:[],warnings:[],truncated:false}};},
      addLiterature:async input=>{window.imports.push(input);if(window.holdImport)await new Promise(resolve=>{window.finishImport=resolve;});
        if(window.linkFails){window.linkFails=false;return {ok:false,error:{message:'项目关联失败'}};}
        if(window.rearchived)return {ok:true,data:{operationId:'import-archived',status:'partial',
          counts:{created:0,linked:0,alreadyPresent:0,skippedArchived:1,failed:0,cancelled:0,notProcessed:0},
          items:[{entryKey:'archived',libraryItemId:'saved',inputPositions:[0],disposition:'skipped_archived',errorCode:null}]}};
        if(window.acceptImport)return {ok:true,data:{operationId:'import-'+window.imports.length,status:'completed',
          counts:{created:input.entries.length,linked:0,alreadyPresent:0,skippedArchived:0,failed:0,cancelled:0,notProcessed:0},
          items:input.entries.map(({candidateId},index)=>({entryKey:candidateId,libraryItemId:window.missingId?null:candidateId==='archived'?'saved':candidateId,inputPositions:[index],disposition:'created',errorCode:null}))}};
        return {ok:true,data:{operationId:'import-one',status:'partial',
        counts:{created:1,linked:0,alreadyPresent:0,skippedArchived:0,failed:1,cancelled:0,notProcessed:0},
        items:[{entryKey:'first',libraryItemId:'first',inputPositions:[0],disposition:'created',errorCode:null},
          {entryKey:'second',inputPositions:[1],disposition:'failed',errorCode:window.mixed?'fixture_unavailable':'source_expired'}]}};}
    }}};
    function Harness(){const [projectId,setProject]=useState('fixture');window.setProject=setProject;
      const [active,setActive]=useState(true);window.setActive=setActive;
      const [settingsOpen,setSettingsOpen]=useState(false);
      const store={client,projectId,items:[{id:'existing'}],reload(){}};const actions=useLiteratureImportActions({store});
      return <><button onClick={()=>setSettingsOpen(true)}>打开设置</button>
        <ViewActivity active={active}><DiscoverySearch store={store} actions={actions} writable onOpenLibrary={id=>{window.openedItem=id;window.openedLibrary=true;}}/></ViewActivity>
        <ModalShell open={settingsOpen} onClose={()=>setSettingsOpen(false)} title="设置" testId="discovery-settings">
          <input aria-label="设置草稿" />
        </ModalShell></>;}
    createRoot(document.getElementById('root')).render(<MotionConfig reducedMotion="always"><LazyMotion features={domAnimation} strict><Harness/></LazyMotion></MotionConfig>);
  `, style: 'html,body,#root{height:100%;margin:0}' });
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:900,height:900}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({ executablePath: electronPath, args: [join(directory, 'main.cjs')] });
  page = await app.firstWindow(); page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
});

test('wide search has a separate candidate preview and narrow return keeps query, selection and scroll', async () => {
  await page.reload();
  await page.setViewportSize({width: 1200, height: 900});
  await page.evaluate(() => {window.largeResults = true;});
  await page.getByLabel('研究主题或关键词').fill('retained search');
  await page.getByTestId('discovery-submit').click();
  await expect(page.getByTestId('discovery-preview')).toContainText('Abstract for known');
  const geometry = await page.locator('.discovery-result-workspace').evaluate(element => {
    const list = element.querySelector('.discovery-result-list').getBoundingClientRect();
    const preview = element.querySelector('.discovery-preview').getBoundingClientRect();
    return {ratio: list.width / (list.width + preview.width), beside: preview.left >= list.right - 1};
  });
  assert.ok(geometry.beside && Math.abs(geometry.ratio - .65) < .02, JSON.stringify(geometry));
  await page.getByLabel('选择 Paper first', {exact: true}).check();
  await page.getByTestId('discovery-preview-first').focus(); await page.keyboard.press('Enter');
  await expect(page.getByTestId('discovery-preview')).toContainText('Abstract for first');
  await expect(page.getByTestId('discovery-preview')).toContainText('10.1234/first');

  const audit = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
  for (const theme of ['light', 'dark']) {
    if (process.env.ROC_LITERATURE_CAPTURE) {
      await page.setViewportSize({width: 1200, height: 900});
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await page.screenshot({path: join(process.env.ROC_LITERATURE_CAPTURE, `discovery-results-${theme}-1200.png`)});
    }
    await page.setViewportSize({width: 420, height: 900});
    await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
    await page.getByRole('button', {name: '返回搜索结果'}).click();
    await expect(page.getByTestId('discovery-preview-first')).toBeFocused();
    await page.getByTestId('discovery-preview-extra-30').click();
    const scroll = await page.locator('.discovery-result-list').evaluate(element => element.scrollTop);
    assert.ok(scroll > 0);
    await expect(page.getByTestId('discovery-preview')).toContainText('Abstract for extra-30');
    const clipping = await page.evaluate(source => (0,eval)(source)({root:'#root', viewport:true}), audit);
    assert.equal(clipping.cut, 0, JSON.stringify(clipping.issues));
    if (process.env.ROC_LITERATURE_CAPTURE) await page.screenshot({path: join(process.env.ROC_LITERATURE_CAPTURE, `discovery-preview-${theme}-420.png`)});
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('discovery-preview-extra-30')).toBeFocused();
    assert.equal(await page.locator('.discovery-result-list').evaluate(element => element.scrollTop), scroll);
    await expect(page.getByLabel('研究主题或关键词')).toHaveValue('retained search');
    await expect(page.getByLabel('选择 Paper first', {exact: true})).toBeChecked();
    // Reopen before the next viewport/theme iteration.
    await page.getByTestId('discovery-preview-first').click();
  }
  await page.getByRole('button', {name: '返回搜索结果'}).click();
  await page.evaluate(() => {window.failSearch = true;});
  await page.getByTestId('discovery-submit').click();
  await expect(page.getByRole('alert')).toContainText('Synthetic search unavailable');
  await expect(page.getByTestId('discovery-preview-first')).toBeVisible();
  await expect(page.getByLabel('选择 Paper first', {exact: true})).toBeChecked();
});

test('discovery keeps a real loading state and accepts one request during same-turn repeat submits', async () => {
  await page.reload();
  await page.getByLabel('研究主题或关键词').fill('evidence retrieval');
  await page.evaluate(() => {
    window.holdSearch = true;
    const form = document.querySelector('[data-testid="discovery-search"] form');
    form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
    form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
  });
  await expect(page.getByTestId('discovery-submit')).toBeDisabled();
  await expect(page.getByTestId('discovery-submit')).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('status')).toContainText('正在检索论文…');
  assert.equal(await page.evaluate(() => window.searches.length), 1);
  await page.evaluate(() => window.finishSearch());
  await expect(page.getByTestId('discovery-submit')).toBeEnabled();
  await expect(page.getByTestId('discovery-source-report')).toContainText('部分来源未完成');
});

test('late discovery receipts and errors keep focus and keyboard input in an open modal', async () => {
  for (const reply of ['receipt', 'error']) {
    await page.reload();
    await page.getByLabel('研究主题或关键词').fill('modal background request');
    if (reply === 'receipt') {
      await page.getByTestId('discovery-submit').click();
      await page.getByLabel('选择可添加文献').check();
      await page.evaluate(() => {window.holdImport = true;});
      await page.getByTestId('discovery-add-selected').click();
    } else {
      await page.evaluate(() => {window.holdSearch = true; window.failSearch = true;});
      await page.getByTestId('discovery-submit').click();
    }
    const opener = page.getByRole('button', {name: '打开设置', exact: true});
    await opener.click();
    const draft = page.getByRole('textbox', {name: '设置草稿', exact: true});
    await draft.fill('保留');
    await page.evaluate(reply => reply === 'receipt' ? window.finishImport() : window.finishSearch(), reply);
    if (reply === 'receipt') await expect(page.getByTestId('discovery-receipt')).toContainText('已收录 1 篇');
    else await expect(page.locator('[data-testid="discovery-search"] [role="alert"]')).toContainText('Synthetic search unavailable');
    await expect(draft).toBeFocused();
    await page.keyboard.type('草稿');
    await expect(draft).toHaveValue('保留草稿');
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  }
});

test('discovery renders actual early source records and ignores unrelated or late progress', async()=>{
  await page.reload();
  await page.evaluate(()=>{window.holdSearch=true;});
  await page.getByLabel('研究主题或关键词').fill('progress query');
  await page.getByTestId('discovery-submit').click();
  await page.evaluate(()=>{
    const request=window.searches[0];
    const event={requestId:request.requestId,projectId:request.projectId,completedSources:1,totalSources:6,
      source:{source:'crossref',status:'ok',returnedCount:1,errorCode:null,retryAfterMs:null},records:[{title:'Early source record'}]};
    window.emitProgress({...event,requestId:'another-request',records:[{title:'Wrong record'}]});
    window.emitProgress(event);
  });
  const crossref = page.getByTestId('discovery-source-progress').getByRole('listitem').filter({hasText: 'Crossref：'});
  await expect(crossref.getByText('已返回', {exact: true})).toBeVisible();
  await expect(crossref.getByText('1 篇', {exact: true})).toBeVisible();
  await expect(page.getByTestId('discovery-source-progress')).toContainText('Early source record');
  await expect(page.getByTestId('discovery-source-progress')).not.toContainText('Wrong record');
  assert.equal(await page.getByTestId('discovery-add-selected').count(),0);
  await page.evaluate(()=>window.finishSearch());
  await expect(page.getByTestId('discovery-source-progress')).toHaveCount(0);
  assert.equal(await page.evaluate(()=>window.progressListeners()),0);
});

test('discovery reads every retained candidate page, preserves selection on failure and caps imports at 30',async()=>{
  await page.reload();await page.evaluate(()=>{window.pagedResults=true;});
  await page.getByLabel('研究主题或关键词').fill('paged query');
  await page.getByTestId('discovery-submit').click();
  await page.getByLabel('选择 Paper paged-0',{exact:true}).check();
  await page.evaluate(()=>{window.failPage=true;});
  await page.getByTestId('discovery-load-more').click();
  await expect(page.getByRole('alert')).toHaveText('Page unavailable');
  await expect(page.getByLabel('选择 Paper paged-0',{exact:true})).toBeChecked();
  await page.evaluate(()=>{window.failPage=false;});
  await page.getByTestId('discovery-load-more').click();
  await expect(page.getByTestId('discovery-load-more')).toHaveText('加载更多（60 / 65）');
  await page.getByTestId('discovery-load-more').click();
  await expect(page.getByTestId('discovery-preview-paged-64')).toBeVisible();
  await expect(page.getByTestId('discovery-load-more')).toHaveCount(0);
  await page.getByLabel('选择可添加文献',{exact:true}).check();
  await expect(page.getByTestId('discovery-add-selected')).toHaveText('加入文献库（30 篇）');
  await page.getByLabel('选择 Paper paged-64',{exact:true}).click();
  await expect(page.getByLabel('选择 Paper paged-64',{exact:true})).not.toBeChecked();
  const requests=await page.evaluate(()=>({search:window.searches[0],pages:window.pages}));
  assert.equal(requests.search.pageSize,30);
  assert.deepEqual(requests.pages.map(item=>[item.offset,item.limit,item.projectId]),[[30,30,'fixture'],[30,30,'fixture'],[60,30,'fixture']]);
});

test('late search and candidate page responses cannot populate a different project',async()=>{
  await page.reload();await page.evaluate(()=>{window.pagedResults=true;});
  await page.getByLabel('研究主题或关键词').fill('old project');await page.getByTestId('discovery-submit').click();
  await page.evaluate(()=>{window.holdPage=true;});await page.getByTestId('discovery-load-more').click();
  await page.evaluate(()=>window.setProject('next-project'));
  await expect(page.getByLabel('研究主题或关键词')).toHaveValue('');
  await page.evaluate(()=>window.finishPage());
  await expect(page.getByTestId('discovery-preview-paged-30')).toHaveCount(0);
  await page.evaluate(()=>{window.holdSearch=true;});
  await page.getByLabel('研究主题或关键词').fill('held search');await page.getByTestId('discovery-submit').click();
  await page.evaluate(()=>window.setProject('third-project'));
  await page.evaluate(()=>window.finishSearch());
  await expect(page.getByTestId('discovery-source-report')).toHaveCount(0);
  await expect(page.getByTestId('discovery-submit')).toBeDisabled();
  await expect.poll(()=>page.evaluate(()=>window.progressListeners())).toBe(0);
});
after(async () => {
  try { await app?.close(); } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  assert.deepEqual(errors, []);
});

test('hidden discovery releases result DOM and restores selection, preview and scroll without another search', async () => {
  await page.reload();
  await page.setViewportSize({width: 1200, height: 900});
  await page.evaluate(() => {window.largeResults = true;});
  await page.getByLabel('研究主题或关键词').fill('retained discovery');
  await page.getByTestId('discovery-submit').click();
  await page.getByLabel('选择 Paper first', {exact: true}).check();
  await page.getByTestId('discovery-preview-extra-30').click();
  const before = await page.locator('.discovery-result-list').evaluate(node => node.scrollTop);
  assert.ok(before > 0);
  await page.evaluate(() => window.setActive(false));
  await expect(page.locator('.discovery-result-workspace')).toHaveCount(0);
  await expect(page.getByLabel('研究主题或关键词')).toHaveValue('retained discovery');
  await page.evaluate(() => window.setActive(true));
  await expect(page.getByTestId('discovery-preview')).toContainText('Abstract for extra-30');
  await expect(page.getByLabel('选择 Paper first', {exact: true})).toBeChecked();
  await expect.poll(() => page.locator('.discovery-result-list').evaluate(node => node.scrollTop)).toBe(before);
  assert.equal(await page.evaluate(() => window.searches.length), 1);
});

for (const retry of [false, true]) {
  test(`T1 UX-10 UX-16 mixed candidates, ${retry ? 'partial import and retry' : 'successful import'}`, async t => {
    await page.reload();
    await page.setViewportSize({width: 900, height: 900});
    await page.evaluate(retry => {window.mixed = true; window.acceptImport = !retry;}, retry);
    const query = page.getByLabel('研究主题或关键词'), add = page.getByTestId('discovery-add-selected');
    const report = await recordActivations(page);
    await query.fill('latency');
    await page.getByTestId('discovery-submit').click();
    await expect(page.getByTestId('discovery-source-report')).toContainText(retry ? '部分来源未完成' : '检索已返回');
    const rows = page.getByTestId('literature-candidate');
    await expect(rows).toHaveCount(4);
    const warning = rows.filter({hasText: 'Paper second'}).getByText('来源标记已撤稿，请核对来源。', {exact: true});
    await expect(warning).toBeVisible();
    const unavailable = rows.filter({hasText: /Paper (known|archived)/});
    await expect(unavailable).toHaveCount(2);
    const checkboxes = unavailable.getByRole('checkbox');
    await expect(checkboxes.and(page.locator(':enabled'))).toHaveCount(0);
    const count = await checkboxes.count();
    await page.getByLabel('选择可添加文献').press('Space');
    await expect(add).toHaveText('加入文献库（2 篇）');
    await add.click();
    const receipt = page.getByTestId('discovery-receipt');
    if (retry) {
      await expect(receipt).toContainText('失败 1 篇');
      await expect(add).toHaveText('加入文献库（1 篇）');
      await page.evaluate(() => {window.acceptImport = true;});
      await add.press('Enter');
    }
    await expect(receipt).toContainText(`已收录 ${retry ? 1 : 2} 篇`);
    await expect(query).toHaveValue('latency');
    assert.equal(await page.evaluate(() => window.searches.length), 1);
    assert.deepEqual(await page.evaluate(() => window.imports.map(input => [input.projectId, input.destination,
      input.entries.map(entry => entry.candidateId)])), (retry ? [['first', 'second'], ['second']] : [['first', 'second']])
      .map(ids => ['fixture', 'current_project', ids]));
    await expect(warning).toBeVisible();
    await page.getByRole('button', {name: '查看文献库', exact: true}).click();
    assert.equal(await page.evaluate(() => window.openedLibrary), true);
    await report(t);
    assert.equal(count, 0);
  });
}

test('explicit discovery search reports partial sources and excludes known project papers from bulk import', async () => {
  await page.reload();
  await page.getByLabel('研究主题或关键词').fill('agent safety');
  await page.getByRole('button', { name: '近 2 年', exact: true }).click();
  assert.equal(await page.evaluate(() => window.searches.length), 0);
  await page.getByTestId('discovery-submit').click();
  await expect(page.getByTestId('discovery-source-report')).toContainText('部分来源未完成');
  const report = page.getByTestId('discovery-source-report');
  const crossref = report.getByRole('listitem').filter({hasText: 'Crossref：'});
  await expect(crossref.getByText('已返回', {exact: true})).toBeVisible();
  await expect(crossref.getByText('3 篇', {exact: true})).toBeVisible();
  const limited = report.getByRole('listitem').filter({hasText: 'Semantic Scholar：'});
  await expect(limited.getByText('请求受限', {exact: true})).toBeVisible();
  await expect(limited.getByText('30 秒后可重试', {exact: true})).toBeVisible();
  await expect(limited.getByText('（rate_limit）', {exact: true})).toBeVisible();
  await page.getByTestId('literature-import-hit-known').click();
  assert.equal(await page.evaluate(() => window.openedItem), 'existing');
  await page.getByLabel('选择可添加文献').check();
  await expect(page.getByTestId('discovery-add-selected')).toHaveText('加入文献库（2 篇）');
  await page.getByTestId('discovery-add-selected').click();
  await expect(page.getByTestId('discovery-receipt')).toContainText('已收录 1 篇');
  await expect(page.getByTestId('discovery-receipt')).toContainText('失败 1 篇');
  const failed = page.getByTestId('discovery-receipt').getByRole('listitem').filter({hasText: 'Paper second：'});
  await expect(failed.getByText('添加失败', {exact: true})).toBeVisible();
  await expect(failed.getByText('（source_expired）', {exact: true})).toBeVisible();
  await expect(page.getByTestId('discovery-add-selected')).toHaveText('加入文献库（1 篇）');
  const captured = await page.evaluate(() => ({ search: window.searches[0], imported: window.imports[0] }));
  assert.equal(captured.search.projectId, 'fixture');
  assert.equal(captured.search.yearFrom, new Date().getFullYear() - 1);
  assert.deepEqual(captured.imported.entries.map(entry => entry.candidateId), ['first', 'second']);
  assert.equal(captured.imported.ingestionPolicy, 'fulltext_auto');
  await page.getByRole('button', { name: '查看文献库', exact: true }).click();
  assert.equal(await page.evaluate(() => window.openedLibrary), true);
});

test('UX-16 keyboard import keeps the row available and does not steal focus after editing resumes', async () => {
  await page.reload();
  await page.evaluate(() => {window.mixed = window.acceptImport = true;});
  const query = page.getByLabel('研究主题或关键词');
  await query.fill('preserved');
  await page.getByTestId('discovery-submit').click();
  const row = page.getByTestId('literature-import-hit-first');
  await page.getByLabel('选择 Paper first').check();
  await row.press('Enter');
  await expect(row).toHaveText('打开');
  await expect(row).toBeFocused();
  await expect(page.getByLabel('选择 Paper first')).toHaveCount(0);
  await expect(page.getByTestId('discovery-add-selected')).toHaveCount(0);
  await page.evaluate(() => {window.holdImport = true;});
  const second = page.getByTestId('literature-import-hit-second');
  await second.press('Enter');
  await page.waitForFunction(() => !!window.finishImport);
  await query.focus();
  await page.evaluate(() => window.finishImport());
  await expect(second).toHaveText('打开');
  await expect(query).toBeFocused();
  await expect(page.getByLabel('选择可添加文献')).toHaveCount(0);
  await expect(page.getByText('来源标记已撤稿，请核对来源。',{exact:true}).first()).toBeVisible();
});

test('UX-10 restore once, retry the project link in place and open the accepted item', async () => {
  await page.reload();
  await page.evaluate(() => {window.mixed = window.acceptImport = window.linkFails = true;});
  await page.getByLabel('研究主题或关键词').fill('preserved');
  await page.getByTestId('discovery-submit').click();
  await page.getByLabel('选择 Paper first').check();
  const row = page.getByTestId('literature-import-hit-archived');
  await row.click();
  const dialog = page.getByTestId('discovery-restore');
  await expect(dialog).toContainText('全局');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.restores.length), 0);
  await row.click();
  await dialog.getByRole('button', {name:'恢复并加入', exact:true}).evaluate(button => {button.click();button.click();});
  await expect(row).toHaveText('重试关联');
  await row.click();
  await expect(row).toHaveText('打开');
  await expect(page.getByLabel('选择 Paper first')).toBeChecked();
  await expect(page.getByLabel('研究主题或关键词')).toHaveValue('preserved');
  await row.click();
  const captured = await page.evaluate(() => ({id:window.openedItem, restores:window.restores, imports:window.imports}));
  assert.equal(captured.id,'saved');
  assert.deepEqual(captured.restores,[{id:'saved',expectedRevision:3,archived:false}]);
  assert.equal(captured.imports.length,2);
  assert.deepEqual(captured.imports[0],captured.imports[1]);
});

test('UX-16 a confirmed import without a record id opens the library instead of resubmitting', async () => {
  await page.reload();
  await page.evaluate(() => {window.acceptImport = window.missingId = true;});
  await page.getByLabel('研究主题或关键词').fill('preserved');
  await page.getByTestId('discovery-submit').click();
  const row = page.getByTestId('literature-import-hit-first');
  await row.click();
  await expect(row).toHaveText('查看文献库');
  await expect(page.getByLabel('选择 Paper first')).toHaveCount(0);
  await row.click();
  assert.deepEqual(await page.evaluate(() => [window.openedLibrary, window.imports.length]), [true, 1]);
});

test('UX-16 a new archive receipt after restore requires fresh confirmation', async () => {
  await page.reload();
  await page.evaluate(() => {window.mixed = window.rearchived = true;});
  await page.getByLabel('研究主题或关键词').fill('preserved');
  await page.getByTestId('discovery-submit').click();
  const row = page.getByTestId('literature-import-hit-archived');
  const dialog = page.getByTestId('discovery-restore');
  await row.click();
  await dialog.getByRole('button', {name:'恢复并加入', exact:true}).click();
  await expect(page.getByTestId('discovery-receipt')).toContainText('已归档，未加入');
  await expect(row).toHaveText('恢复并加入');
  await row.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => [window.restores.length, window.imports.length]), [1, 1]);
});
