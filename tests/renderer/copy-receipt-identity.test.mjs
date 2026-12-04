import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-copy-receipts-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--bg);color:var(--ink)}', script: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion, domMax} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {LibraryList} from './src/renderer/literature/LibraryList';
      import {LiteratureScopeProvider} from './src/renderer/literature/literature-scope';
      import PdfReadingTools from './src/renderer/literature/PdfReadingTools';
      import {ImportDialog} from './src/renderer/literature/ImportDialog';
      import './src/renderer/styles/index.css';
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
        writeText: text => new Promise(resolve => window.copyRequests.push({text, resolve}))
      }});
      window.resolveCopy = index => {
        const request = window.copyRequests[index];
        window.clipboardText = request.text;
        request.resolve();
      };
      window.resolveExport = (index, ok = true) => window.exportRequests[index].resolve(ok
        ? {ok: true, data: {content: '@article{fixture, title={Exported paper}}'}}
        : {ok: false, error: {code: 'fixture_export_failed', message: 'Export unavailable'}});
      const client = {api: {research: {
        exportBibliography: request => new Promise(resolve => window.exportRequests.push({request, resolve})),
        listReadingHighlights: async () => ({ok: true, data: []}),
        listDocumentImportBatches: async () => ({ok: true, data: window.batch ? [{
          id: window.batch.id, createdAt: window.batch.createdAt, total: 2,
          pending: window.batchStatus === 'queued' ? 2 : 0, failed: window.batchStatus === 'failed' ? 2 : 0
        }] : []}),
        readDocumentImportBatch: async () => ({ok: true, data: window.batch}),
        startDocumentImportBatch: async request => {
          window.batchRequests.push(request);
          window.batch = {id: request.requestId, createdAt: '2026-11-01T00:00:00.000Z',
            entries: ['one', 'two'].map(id => ({id, filename: id + '.pdf', status: window.batchStatus,
              documentId: null, error: window.batchStatus === 'failed' ? 'ENOENT' : null}))};
          return {ok: true, data: window.batch};
        }
      }}};
      const record = index => ({id: 'paper-' + index, revision: 1,
        metadata: {title: 'Paper ' + index, authors: ['Fixture Author'], publishedYear: 2026, source: 'doi', citationCount: null},
        bibliography: {citationKey: 'cite' + index, entryType: 'article', fields: {}},
        sources: [], projectIds: ['fixture'], archived: false, updatedAt: '2026-11-01T00:00:00.000Z'});
      function Library() {
        const [items, setItems] = useState(() => [record(1), record(2)]);
        const [query, setQuery] = useState(''), [selectedId, select] = useState(null);
        const [includeArchived, setIncludeArchived] = useState(false);
        window.reviseLibrary = () => flushSync(() => setItems(current => current.map(item => ({...item,
          updatedAt: '2026-11-02T00:00:00.000Z', bibliography: {...item.bibliography, citationKey: item.bibliography.citationKey + 'v2'}}))));
        const store = {items, status: 'ready', error: null, query, selectedId, projectId: 'fixture', includeArchived,
          writable: true, total: items.length, hasMore: false, loadingMore: false, loadMoreError: null,
          loadMore: () => {}, requestImport: () => {}, documentsStatus: 'ready', documents: [], action: {error: null},
          assistant: {pending: false, error: null}, setQuery, reload: () => {}, setIncludeArchived, select,
          askAssistantAboutItem: async () => true, client};
        return <LiteratureScopeProvider value={store}><div style={{width: 650, height: 600}}>
          <LibraryList onRequestImport={() => {}}/>
        </div></LiteratureScopeProvider>;
      }
      const pdf = {numPages: 1, getOutline: async () => null,
        getPage: async () => ({getTextContent: async () => ({items: []})})};
      const selection = text => ({text, rects: [[0.1, 0.1, 0.3, 0.05]]});
      function PdfTools() {
        const [selected, setSelected] = useState(() => selection('Selection A'));
        const [highlights, onHighlights] = useState([]);
        window.selectPdf = text => flushSync(() => setSelected(selection(text)));
        return <div style={{width: 650}}><PdfReadingTools client={client} projectId="fixture" documentId="pdf"
          sourceHash={'a'.repeat(64)} pdf={pdf} page={1} navigate={() => {}} selection={selected} writable={false}
          highlights={highlights} onHighlights={onHighlights} onQuery={() => {}} onNote={() => {}} onTranslate={() => {}}/>
        </div>;
      }
      function Import() {
        return <ImportDialog open onClose={() => {}} projectId="fixture" writable client={client}
          onZoteroImported={() => {}} selectedItem={null} canAttachToSelection={false}
          pickFile={async () => null} pickFiles={async () => ['/fixture/one.pdf', '/fixture/two.pdf']}
          addDocumentToNewItem={async () => ({ok: true, createdCount: 1, duplicateCount: 0})}
          addDocumentToItem={async () => ({ok: true, createdCount: 1, duplicateCount: 0})}/>;
      }
      const root = createRoot(document.getElementById('root'));
      let generation = 0;
      window.mountReceiptFixture = (kind, status = 'queued') => {
        window.copyRequests = []; window.exportRequests = []; window.clipboardText = '';
        window.batchRequests = []; window.batch = null; window.batchStatus = status;
        flushSync(() => root.render(<MotionPreferenceProvider><LazyMotion features={domMax} strict>
          <div key={++generation}>{kind === 'library' ? <Library/> : kind === 'pdf' ? <PdfTools/> : <Import/>}</div>
        </LazyMotion></MotionPreferenceProvider>));
      };
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app, BrowserWindow} = require('electron');
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => new BrowserWindow({show:false, width:900, height:780})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.waitForFunction(() => typeof window.mountReceiptFixture === 'function');
});
after(async () => {
  try {await app?.close();} finally {if (directory) await rm(directory, {recursive: true, force: true});}
  assert.deepEqual(errors, []);
});

async function mountLibrary() {
  await page.evaluate(() => window.mountReceiptFixture('library'));
  await page.getByTestId('literature-filter-toggle').click();
  await page.getByTestId('literature-multiselect').click();
  await page.getByTestId('literature-filter-toggle').click();
  await page.getByRole('checkbox', {name: '选择已加载结果', exact: true}).check();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('literature-bulk-actions')).toBeVisible();
  return {
    keys: page.getByRole('button', {name: '复制引用键', exact: true}),
    bib: page.getByRole('button', {name: '复制 BibTeX', exact: true})
  };
}

const check = button => button.locator('.copy-feedback-icon__check');
const copyCount = () => page.evaluate(() => window.copyRequests.length);

test('a row-menu receipt belongs to its document and citation key, including late clipboard completion', async () => {
  await page.evaluate(() => window.mountReceiptFixture('library'));
  const menuCopy = page.getByTestId('literature-row-menu-copy');
  const open = async id => {
    await page.getByTestId('literature-row-' + id).focus();
    await page.getByTestId('literature-more-' + id).click();
    await expect(menuCopy).toBeVisible();
  };
  await open('paper-1');
  await menuCopy.click();
  await expect.poll(copyCount).toBe(1);
  await open('paper-2');
  await page.evaluate(() => window.resolveCopy(0));
  await expect(page.getByText('已复制引用键', {exact: true})).toBeVisible();
  assert.equal(await check(menuCopy).count(), 0, 'A late receipt must not mark B as copied');
  assert.equal(await menuCopy.locator('.copy-feedback-icon__copy').count(), 1);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('literature-row-menu')).toBeHidden();
  await open('paper-1');
  assert.equal(await check(menuCopy).count(), 1, 'the original document still owns its successful receipt');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('literature-row-menu')).toBeHidden();
  await page.evaluate(() => window.reviseLibrary());
  await open('paper-1');
  assert.equal(await check(menuCopy).count(), 0, 'a new citation key cannot inherit the old receipt');
  await menuCopy.click();
  await expect.poll(copyCount).toBe(2);
  assert.equal(await page.evaluate(() => window.copyRequests[1].text), 'cite1v2');
});

test('citation-key success belongs only to the key action when BibTeX export fails', async () => {
  const {keys, bib} = await mountLibrary();
  await keys.click();
  await expect.poll(copyCount).toBe(1);
  await page.evaluate(() => window.resolveCopy(0));
  await expect(check(keys)).toHaveCount(1);
  await expect(check(bib)).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.clipboardText), 'cite1,cite2');
  await bib.click();
  await expect.poll(() => page.evaluate(() => window.exportRequests.length)).toBe(1);
  await page.evaluate(() => window.resolveExport(0, false));
  await expect(page.getByRole('alert')).toContainText('Export unavailable');
  await expect(check(bib)).toHaveCount(0);
  assert.equal(await copyCount(), 1);
});

test('a failed BibTeX retry clears its earlier successful receipt', async () => {
  const {keys, bib} = await mountLibrary();
  await bib.click();
  await page.evaluate(() => window.resolveExport(0));
  await expect.poll(copyCount).toBe(1);
  await expect(keys).toBeDisabled();
  await page.evaluate(() => window.resolveCopy(0));
  await expect(check(bib)).toHaveCount(1);
  await expect(check(keys)).toHaveCount(0);
  await bib.click();
  await page.evaluate(() => window.resolveExport(1, false));
  await expect(page.getByRole('alert')).toContainText('Export unavailable');
  await expect(check(bib)).toHaveCount(0);
  assert.equal(await copyCount(), 1);
});

test('updated selected records invalidate a queued BibTeX export before clipboard write', async () => {
  const {bib} = await mountLibrary();
  await bib.click();
  await page.evaluate(() => window.reviseLibrary());
  await page.evaluate(() => window.resolveExport(0));
  await expect(bib).toBeEnabled();
  await expect(check(bib)).toHaveCount(0);
  assert.equal(await copyCount(), 0);
});

test('PDF selection changes clear visible copy success without replacing the button', async () => {
  await page.evaluate(() => window.mountReceiptFixture('pdf'));
  const button = page.getByRole('button', {name: '复制选区', exact: true});
  await button.evaluate(element => {window.originalCopyButton = element;});
  await button.click();
  await page.evaluate(() => window.resolveCopy(0));
  await expect(button).toContainText('已复制选区');
  await expect(check(button)).toHaveCount(1);
  await page.evaluate(() => window.selectPdf('Selection B'));
  // Do not let Playwright wait out the old 2500ms success timer: changing the
  // selection must invalidate the receipt in this committed render.
  assert.equal((await button.textContent()).trim(), '复制选区');
  assert.equal(await button.locator('.copy-feedback-icon__copy').count(), 1);
  // The old decorative glyph may finish its 100ms reduced-motion fade. Keep
  // this bound well below the 2500ms receipt timer, after the immediate checks.
  await expect(check(button)).toHaveCount(0, {timeout: 500});
  assert.equal(await button.evaluate(element => element === window.originalCopyButton), true);
  assert.equal(await page.evaluate(() => window.clipboardText), 'Selection A');
});

test('late clipboard completion cannot mark a newer PDF selection as copied', async () => {
  await page.evaluate(() => window.mountReceiptFixture('pdf'));
  const button = page.getByRole('button', {name: '复制选区', exact: true});
  await button.click();
  await expect(button).toBeDisabled();
  await page.evaluate(() => window.selectPdf('Selection B'));
  await page.evaluate(() => window.resolveCopy(0));
  await expect(button).toBeEnabled();
  assert.equal((await button.textContent()).trim(), '复制选区');
  assert.equal(await check(button).count(), 0);
  assert.equal(await page.evaluate(() => window.clipboardText), 'Selection A');
  await button.click();
  await page.evaluate(() => window.resolveCopy(1));
  await expect(button).toContainText('已复制选区');
  await expect(check(button)).toHaveCount(1);
  assert.equal(await page.evaluate(() => window.clipboardText), 'Selection B');
});

for (const status of ['queued', 'failed']) {
  test('batch registration reports registration with initially ' + status + ' files', async () => {
    await page.evaluate(status => window.mountReceiptFixture('import', status), status);
    await page.getByTestId('literature-import-pick-document').click();
    await page.getByTestId('literature-import-document-submit').click();
    await expect(page.getByText('导入任务已登记', {exact: true})).toBeVisible();
    await expect(page.getByText('导入操作已完成', {exact: true})).toHaveCount(0);
    await expect(page.getByTestId('literature-import-message')).toHaveText('已登记 2 份文档，可关闭此窗口。请在文件保存后再移动原件。');
    const batches = page.getByRole('region', {name: '文档导入批次', exact: true});
    await expect(batches).toContainText(status === 'queued' ? '处理中 2' : '处理中 0');
    await expect(batches).toContainText(status === 'failed' ? '失败 2' : '失败 0');
    assert.equal(await page.evaluate(() => window.batchRequests.length), 1);
  });
}
