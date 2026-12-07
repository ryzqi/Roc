import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-icon-text-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()], style: 'body{overflow:auto}', script: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {LazyMotion,domAnimation,MotionConfig} from 'motion/react';
    import {FormNote,Field,TextField,NumberField,SelectField} from './src/renderer/shared/form-ui';
    import {ActionStatus} from './src/renderer/shared/action-status';
    import {PageListRow} from './src/renderer/shared/page-ui';
    import {ErrorBar} from './src/renderer/shell/ErrorBar';
    import {DesktopIcon} from './src/renderer/shared/DesktopIcon';
    import {TaskCenterOverview} from './src/renderer/management/TaskCenterOverview';
    import {ZoteroSourceStatePanel} from './src/renderer/literature/ZoteroSourceStatePanel';
    import {BookOpen} from 'reicon-react/icons/BookOpen';
    import {AlertCircle} from 'reicon-react/icons/AlertCircle';
    import {ArrowRight} from 'reicon-react/icons/ArrowRight';
    import './src/renderer/styles/index.css';
    import './src/renderer/management/management-layout.css';
    import './src/renderer/literature/rag-studio.css';
    import './src/renderer/project/overview.css';
    const note = '完整解析直接下载无需账号授权的 OvisOCR3 4-bit 模型及运行依赖。';
    const issue = '请检查当前服务配置，修正地址后重试。';
    const fail = async () => ({ok:false,error:{message:issue}});
    const client = {api:{research:{readZoteroSourceState:fail,observeZoteroSource:fail}}};
    const center = {rows:[{key:'research:alignment',id:'alignment',source:'research',title:note,
      status:'处理中',group:'current',updatedAt:'2026-12-07T00:00:00.000Z',pendingApproval:false,libraryItemId:null}],
      sources:[],counts:{current:1,pending:0,completed:0,failed:0},pendingApprovalCount:0,
      partial:false,loading:false,label:'当前任务',summary:'',reload:()=>{}};
    createRoot(document.getElementById('root')).render(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><main style={{padding:24}}>
      <div data-testid="alignment-gallery" style={{display:'grid',gap:16,width:720,maxWidth:'100%'}}>
        <FormNote testId="alignment-note">{note}</FormNote>
        <FormNote tone="warn" testId="alignment-warning">{issue}</FormNote>
        <Field label="字段" issue={issue} testId="alignment-field"><input aria-label="字段" /></Field>
        <TextField label="地址" value="" onChange={()=>{}} issue={issue} testId="alignment-text" />
        <NumberField label="数量" value={1} onChange={()=>{}} issue={issue} testId="alignment-number" />
        <SelectField label="协议" value="a" onChange={()=>{}} options={[{value:'a',label:'协议'}]}
          issue={issue} testId="alignment-select" />
        {['pending','success','error'].map(state=><ActionStatus key={state} state={state}
          testId={'alignment-status-'+state}>{note}</ActionStatus>)}
        <ErrorBar error={{level:'blocked',message:note}} />
        <ErrorBar error={{level:'page',message:note}} />
        <PageListRow title={note} description="保留第二行说明。" leading={<DesktopIcon glyph={BookOpen}/>}
          data-testid="alignment-list-row" />
        <PageListRow title={note} description="保留第二行说明。" trailing={<DesktopIcon glyph={ArrowRight}/>}
          data-testid="alignment-list-trailing" />
        <PageListRow className="overview-current-task" title={<span className="overview-task-title">{note}</span>}
          description="保留第二行说明。" trailing={<DesktopIcon glyph={ArrowRight}/>} data-testid="alignment-overview-task" />
        {['pending','success','error'].map(state=><ActionStatus key={'rag-'+state} state={state}
          className="rag-feedback" testId={'alignment-rag-'+state}>{note}</ActionStatus>)}
        <ActionStatus state="idle" className="rag-feedback" testId="alignment-rag-degraded"
          icon={<DesktopIcon glyph={AlertCircle} className="ui-icon-first-line" />}>{note}</ActionStatus>
        <div className="management-surface" style={{padding:0,height:'auto'}}>
          <FormNote testId="alignment-management-note">{issue}</FormNote>
          <TaskCenterOverview center={center} onOpen={()=>{}} />
        </div>
        <ZoteroSourceStatePanel client={client} projectId="alignment" collectionKey={null}
          original={{scope:{libraryType:'user',libraryId:'1'},operationId:'alignment',itemKey:'item',version:1}} />
      </div>
    </main></LazyMotion></MotionConfig>);
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:880,height:640})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  await page.emulateMedia({reducedMotion: 'reduce'});
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('alignment-note').waitFor();
  await page.locator('[data-testid="literature-zotero-source-state"] [role="alert"]').waitFor();
  await page.getByTestId('literature-zotero-source-check').click();
  await page.locator('[data-testid="literature-zotero-source-state"] [role="alert"]').nth(1).waitFor();
  await page.getByTestId('mgmt-task-open-research:alignment').focus();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="alignment-gallery"] svg')].every(icon => {
    for (let element = icon; element; element = element.parentElement) {
      if (Number(getComputedStyle(element).opacity) < 1) return false;
    }
    return true;
  }));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(animation => animation.effect.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => {})));
  });
});
after(async () => {
  try { await app?.close(); } finally { if (directory) await rm(directory, {recursive: true, force: true}); }
  assert.deepEqual(errors, []);
});

const selectors = [
  '[data-testid="alignment-note"]',
  '[data-testid="alignment-warning"]',
  '[data-testid="alignment-field"] [role="alert"]',
  ...['text', 'number', 'select'].map(kind => `[data-testid="alignment-${kind}-field"] [role="alert"]`),
  ...['pending', 'success', 'error'].map(state => `[data-testid="alignment-status-${state}"]`),
  '[data-testid="error-blocked"] .ui-action-status',
  '[data-testid="error-page"] .ui-action-status',
  '[data-testid="alignment-list-row"]',
  '[data-testid="alignment-list-trailing"]',
  '[data-testid="alignment-overview-task"]',
  ...['pending', 'success', 'error', 'degraded'].map(state => `[data-testid="alignment-rag-${state}"]`),
  '[data-testid="alignment-management-note"]',
  '[data-testid="mgmt-task-open-research:alignment"] .task-center-row-title',
  '[data-testid="literature-zotero-source-state"] [role="alert"]:nth-of-type(1)',
  '[data-testid="literature-zotero-source-state"] [role="alert"]:nth-of-type(2)'
];

test('notice, field, status and list icons share the first text line center at wide and wrapping widths', async () => {
  for (const theme of ['light', 'dark']) for (const density of ['compact', 'comfortable']) {
    for (const width of [720, 260]) {
      await page.evaluate(({theme, density, width}) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.density = density;
        document.querySelector('[data-testid="alignment-gallery"]').style.width = width + 'px';
      }, {theme, density, width});
      const measurements = await page.evaluate(selectors => selectors.map(selector => {
        const row = document.querySelector(selector);
        const icon = row.querySelector('svg');
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let text;
        while (walker.nextNode()) {
          if (walker.currentNode.textContent.trim() && !walker.currentNode.parentElement.closest('svg')) {
            text = walker.currentNode;
            break;
          }
        }
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const firstGlyph = range.getBoundingClientRect();
        const lineHeight = parseFloat(getComputedStyle(text.parentElement).lineHeight);
        const textBox = text.parentElement.getBoundingClientRect();
        const iconBox = icon.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        range.selectNodeContents(text);
        const textRects = [...range.getClientRects()];
        // Wrapped text starts at the first line, not the center of the paragraph.
        const firstLineCenter = firstGlyph.top + firstGlyph.height / 2;
        return {selector, delta: iconBox.top + iconBox.height / 2 - firstLineCenter,
          lineHeight, textHeight: textBox.height, iconWidth: iconBox.width, iconHeight: iconBox.height,
          // ErrorMotion reserves horizontal shake space outside its layout box.
          overflow: textRects.some(rect => rect.left < rowBox.left - 1 || rect.right > rowBox.right + 1),
          rowHeight: rowBox.height};
      }), selectors);
      if (process.env.ROC_UI_AUDIT_DIR) {
        await mkdir(process.env.ROC_UI_AUDIT_DIR, {recursive: true});
        await page.screenshot({path: join(process.env.ROC_UI_AUDIT_DIR, `icon-text-${theme}-${density}-${width}.png`), fullPage: true});
      }
      for (const result of measurements) {
        assert.ok(Math.abs(result.delta) <= 1, JSON.stringify({theme, density, width, ...result}));
        assert.equal(result.iconWidth, 24);
        assert.equal(result.iconHeight, 24);
        assert.equal(result.overflow, false, JSON.stringify({theme, density, width, ...result}));
      }
      const note = measurements[0];
      assert.equal(note.textHeight > note.lineHeight * 1.5, width === 260, 'exercise both one-line and wrapped text');
    }
  }
});
