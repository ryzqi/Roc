import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {_electron, chromium, expect} from './fixtures/electron.mjs';

let directory, browser, app, page;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-import-progress-'));
  await build({stdin: {contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {MotionConfig, LazyMotion, domAnimation} from 'motion/react';
    import {DocumentImportBatches} from './src/renderer/literature/DocumentImportBatches';
    const root = createRoot(document.getElementById('root'));
    window.setup = (mode) => {
      const state = window.state = {changed:0, lists:0, reads:0, requests:0};
      const createdAt = '2026-11-01T00:00:00.000Z';
      const batch = (id, status, documentId = null) => ({id, createdAt, entries:[
        {id: id + '-1', filename: mode === 'narrow' ? 'Supplementary-Data-' + 'x'.repeat(180) + '.pdf' : id + '.pdf', status, documentId, error: status === 'failed' ? 'ENOENT' : null}
      ]});
      const summary = (id, total) => ({id, createdAt, total, pending:0, failed:Number(id==='older')});
      const ok = data => ({ok:true,data});
      const broken = {ok:false,error:{message:'进度连接暂不可用'}};
      const client = {api:{research:{
        listDocumentImportBatches: async () => {
          const attempt = ++state.lists;
          if ((mode === 'out-of-page' && attempt === 2) || (mode === 'manual' && attempt === 1)) return broken;
          return ok(mode === 'selection' ? [summary('older', 11), summary('newer', 22)] : [summary('newer', 22)]);
        },
        readDocumentImportBatch: async ({batchId}) => {
          state.reads++;
          if (mode === 'out-of-page') return ok(batch(batchId, state.reads === 1 ? 'waiting_parse' : 'parsed', 'paper'));
          return ok(batch(batchId, batchId === 'older' ? 'failed' : 'parsed', batchId === 'newer' ? 'new-paper' : null));
        },
        retryDocumentImportBatch: async () => {
          state.requests++;
          return new Promise(resolve => {state.resolveRetry = () => resolve(broken);});
        }
      }}};
      root.render(React.createElement(MotionConfig, {reducedMotion:'always'},
        React.createElement(LazyMotion, {features:domAnimation,strict:true}, React.createElement(DocumentImportBatches,
          {key:mode, client, projectId:'project', initialBatchId:mode === 'manual' || mode === 'narrow' ? null : 'older',
            writable:true, onDocumentsChanged:()=>{state.changed++;}}))));
    };
  `, resolveDir:process.cwd(), loader:'js'}, outfile:join(directory, 'app.js'), bundle:true, platform:'browser', logLevel:'silent'});
  const index = join(directory, 'index.html');
  const assets = resolve('dist/renderer/assets');
  const styles = (await readdir(assets)).filter(name => name.endsWith('.css'))
    .map(name => `<link rel="stylesheet" href="${pathToFileURL(join(assets,name)).href}">`).join('');
  await writeFile(index, `<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8">${styles}<div id="root"></div><script src="app.js"></script></html>`);
  // Standard CI takes the Electron path. Linux development may supply a
  // Chromium binary to exercise the same rendered component without a display.
  if (process.env.ROC_TEST_CHROMIUM_PATH) {
    browser = await chromium.launch({executablePath:process.env.ROC_TEST_CHROMIUM_PATH, args:['--no-sandbox']});
    page = await browser.newPage();
    await page.goto(pathToFileURL(index).href);
  } else {
    const {default: electronPath} = await import('electron');
    const main = join(directory, 'main.cjs');
    await writeFile(main, `const {app,BrowserWindow}=require('electron');
      app.setPath('userData',${JSON.stringify(join(directory,'data'))});
      app.whenReady().then(()=>new BrowserWindow({width:940,height:640}).loadFile(${JSON.stringify(index)}));`);
    app = await _electron.launch({executablePath:electronPath,args:[main]});
    page = await app.firstWindow();
  }
  await page.waitForFunction(() => typeof window.setup === 'function');
});
after(async () => {
  try {await app?.close(); await browser?.close();}
  finally {if (directory) await rm(directory,{recursive:true,force:true});}
});

test('a selected batch outside the history page resumes polling after a brief IPC failure and refreshes both milestones', async () => {
  await page.evaluate(() => window.setup('out-of-page'));
  const panel = page.getByRole('region',{name:'文档导入批次'});
  await expect(panel.getByText('处理中 1',{exact:true})).toBeVisible();
  await expect(panel.getByText('当前批次（1 份）',{exact:true})).toBeVisible();
  await expect(panel.getByText('进度连接暂不可用',{exact:true})).toBeVisible();
  await expect(panel.getByText('解析完成 1',{exact:true})).toBeVisible();
  await expect(panel.getByText('进度连接暂不可用',{exact:true})).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.state.changed),2);
});

test('a failed initial progress read can be refreshed without closing the import dialog', async () => {
  await page.evaluate(() => window.setup('manual'));
  const panel = page.getByRole('region',{name:'文档导入批次'});
  await panel.getByRole('button',{name:'刷新导入进度'}).click();
  await expect(panel.getByText('解析完成 1',{exact:true})).toBeVisible();
  await expect(panel.getByText('进度连接暂不可用',{exact:true})).toHaveCount(0);
});

test('a late retry result cannot overwrite the selected batch or show its error in the new view', async () => {
  await page.evaluate(() => window.setup('selection'));
  const panel = page.getByRole('region',{name:'文档导入批次'});
  await panel.getByRole('button',{name:'重试失败文档'}).click();
  await page.waitForFunction(() => window.state.requests === 1);
  const select = panel.getByRole('button',{name:/导入记录/});
  if (await select.count()) {
    await select.click();
    await page.getByRole('option',{name:/22 份/}).click();
  } else {
    await panel.getByRole('radio',{name:/22 份/}).click();
  }
  await expect(panel.getByText('解析完成 1',{exact:true})).toBeVisible();
  await page.evaluate(async () => {window.state.resolveRetry(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));});
  await expect(panel.getByText('进度连接暂不可用',{exact:true})).toHaveCount(0);
  await expect(panel.getByText('解析完成 1',{exact:true})).toBeVisible();
});

test('long filenames wrap inside a narrow import panel and remain keyboard discoverable', async () => {
  await page.evaluate(() => {
    document.getElementById('root').style.width = '340px';
    window.setup('narrow');
  });
  const panel = page.getByRole('region',{name:'文档导入批次'});
  const detail = panel.getByText('逐文件状态',{exact:true});
  await detail.focus();
  await detail.press('Enter');
  const filename = panel.getByText(/^Supplementary-Data-/);
  await expect(filename).toBeVisible();
  const fits = await filename.evaluate(element => {
    const list = element.closest('ul');
    return list.clientWidth >= list.scrollWidth && element.getBoundingClientRect().width <= list.clientWidth;
  });
  assert.equal(fits,true, 'the filename must not force horizontal scrolling');
});
