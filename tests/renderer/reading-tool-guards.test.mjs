import {choiceByLabel, choiceOptions, chooseOption, choiceValue} from './fixtures/choose-option.mjs';
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const pageErrors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-reading-tool-guards-'));
  await buildViteRenderer({directory, script: `
    import React, {useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import PdfReadingTools from './src/renderer/literature/PdfReadingTools';
    import ReadingTranslationPanel from './src/renderer/literature/ReadingTranslationPanel';
    import {readingHighlightSaveSchema, readingTranslateSchema, translationSettingsSchema} from './src/shared/schemas/research-reading';
    const root = createRoot(document.getElementById('root'));
    let session = 0;
    let storedSettings;
    const client = {api:{research:{
      listReadingHighlights: () => Promise.resolve({ok:true,data:[]}),
      saveReadingHighlight: raw => {
        const {expectedRevision,...record} = readingHighlightSaveSchema.parse(raw);
        window.highlightCalls++;
        return new Promise(resolve => {window.resolveHighlight = () =>
          resolve({ok:true,data:{...record,revision:expectedRevision+1,createdAt:'2026-11-12'}});});
      },
      getReadingTranslationSettings: () => {
        if(window.loadMode==='throw') throw new Error('Synthetic settings load failure');
        return Promise.resolve({ok:true,data:storedSettings});
      },
      saveReadingTranslationSettings: raw => {
        const settings = translationSettingsSchema.parse(raw);
        window.settingsCalls++;
        if(window.saveMode==='throw') throw new Error('Synthetic settings save failure');
        return new Promise(resolve => {window.resolveSettings = () => {
          storedSettings = settings;
          resolve({ok:true,data:settings});
        };});
      },
      translateReading: raw => {
        window.translationRequests.push(readingTranslateSchema.parse(raw));
        return new Promise(resolve => {window.resolveTranslation = error =>
          resolve(error ? {ok:false,error:{message:error}} :
            {ok:true,data:{text:'Synthetic translated '+raw.text,provider:raw.provider,target:raw.target}});});
      }
    }}};
    const pdf = {numPages:1,getOutline:()=>Promise.resolve(null),
      getPage:()=>Promise.resolve({getTextContent:()=>Promise.resolve({items:[{str:'Synthetic PDF',hasEOL:false}]})})};
    function Highlights() {
      const [rows,setRows] = useState([]);
      const [writable,setWritable] = useState(true);
      window.setPdfWritable=value=>flushSync(()=>setWritable(value));
      return <PdfReadingTools client={client} projectId="fixture" documentId="document" sourceHash={'a'.repeat(64)}
        pdf={pdf} page={1} navigate={()=>{}} selection={{text:'Selected source',rects:[[0.1,0.1,0.3,0.05]]}}
        writable={writable} highlights={rows} onHighlights={setRows} onQuery={()=>{}} onNote={()=>{}} onTranslate={()=>{}}/>;
    }
    function Translation() {
      const guard = useRef(null),[source,setSource] = useState('First source');
      return <>
        <button type="button" onClick={() => {
          const replace = () => setSource('Second source');
          if(guard.current) guard.current.request(replace); else replace();
        }}>Replace translation source</button>
        <ReadingTranslationPanel key={source} transitionGuardRef={guard} client={client} projectId="fixture"
          segments={[{label:'first',text:'First segment'},{label:'second',text:'Second segment'}]}
          label={source} onNote={()=>{}} onClose={()=>{window.closeCalls++;}}/>
      </>;
    }
    window.mountTools = (kind,loadMode='ready') => {
      storedSettings = {provider:'model',target:'zh-CN'};
      window.highlightCalls = window.settingsCalls = window.closeCalls = 0;
      window.translationRequests = [];
      window.loadMode = loadMode;window.saveMode = 'pending';
      flushSync(() => root.render(<div key={++session} style={{height:620,width:600}}>
        {kind==='pdf'?<Highlights/>:<Translation/>}
      </div>));
    };
  `, style:'html,body{margin:0}'});
  await writeFile(join(directory,'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:720,height:780}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page = await app.firstWindow();
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.waitForFunction(()=>typeof window.mountTools==='function');
});
after(async () => {try {await app?.close();} finally {if(directory)await rm(directory,{recursive:true,force:true});}});

async function mount(kind,loadMode='ready') {
  pageErrors.length = 0;
  await page.evaluate(({kind,loadMode})=>window.mountTools(kind,loadMode),{kind,loadMode});
  if(kind==='translation'&&loadMode==='ready') {
    await expect(page.getByRole('status')).toContainText('内置模型翻译');
  }
}

test('highlight writes are single flight and freeze the submitted note and color',async()=>{
  await mount('pdf');
  await page.getByLabel('高亮备注',{exact:true}).fill('Submitted remark');
  await page.evaluate(()=>{
    const button=[...document.querySelectorAll('button')].find(button=>button.textContent==='保存高亮');
    button.click();button.click();
  });
  assert.equal(await page.evaluate(()=>window.highlightCalls),1);
  await expect(page.getByLabel('高亮备注',{exact:true})).toBeDisabled();
  const colors = page.getByRole('radiogroup',{name:'高亮颜色',exact:true}).getByRole('radio');
  await expect(colors).toHaveCount(4);
  for (const color of await colors.all()) await expect(color).toBeDisabled();
  await page.evaluate(()=>window.resolveHighlight());
  await expect(page.getByLabel('高亮备注',{exact:true})).toHaveValue('');
  await page.getByRole('button',{name:'高亮 1',exact:true}).click();
  await expect(page.getByLabel('第 1 页高亮备注',{exact:true})).toHaveValue('Submitted remark');
  assert.deepEqual(pageErrors,[]);
});

test('readonly PDF tools retain highlight drafts and reading actions without blur writes',async()=>{
  await mount('pdf');
  await page.getByLabel('高亮备注',{exact:true}).fill('Saved note');
  await page.getByRole('button',{name:'保存高亮',exact:true}).click();
  await page.evaluate(()=>window.resolveHighlight());
  await page.getByRole('button',{name:'高亮 1',exact:true}).click();
  await page.getByLabel('高亮备注',{exact:true}).fill('Unsubmitted new note');
  await page.getByRole('radiogroup',{name:'高亮颜色',exact:true}).getByRole('radio',{name:'绿色',exact:true}).click();
  const existing=page.getByLabel('第 1 页高亮备注',{exact:true});
  await existing.fill('Unblurred existing note');
  await page.evaluate(()=>window.setPdfWritable(false));
  for(const name of ['摘录到笔记','保存高亮','归档高亮','恢复高亮'])
    await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
  await expect(existing).toHaveValue('Unblurred existing note');
  await expect(existing).toHaveAttribute('readonly','');
  await expect(existing).toBeEnabled();
  await expect(page.getByLabel('高亮备注',{exact:true})).toHaveValue('Unsubmitted new note');
  await expect(page.getByRole('radio',{name:'绿色',exact:true})).toHaveAttribute('aria-checked','true');
  await expect(page.getByRole('button',{name:'复制选区',exact:true})).toBeEnabled();
  await expect(page.getByRole('button',{name:'翻译选区',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'第 1 页，Selected source',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.highlightCalls),1);
  await page.getByLabel('查找 PDF 全文',{exact:true}).fill('Synthetic');
  await expect(page.getByText('1 处 / 1 页',{exact:true})).toBeVisible();
  await page.evaluate(()=>window.setPdfWritable(true));
  await expect(existing).toHaveValue('Unblurred existing note');
  await expect(existing).not.toHaveAttribute('readonly','');
  await expect(page.getByRole('button',{name:'保存高亮',exact:true})).toBeEnabled();
  assert.equal(await page.evaluate(()=>window.highlightCalls),1);
  assert.deepEqual(pageErrors,[]);
});

test('translation offers the two supported channels and guards a pending settings write',async()=>{
  await mount('translation');
  await page.getByRole('button',{name:'翻译设置',exact:true}).click();
  const channel = choiceByLabel(page, '翻译渠道', {exact:true});
  const target = choiceByLabel(page, '翻译目标语言', {exact:true});
  assert.deepEqual((await choiceOptions(channel)).map(option=>[option.value,option.label]), [
    ['google','免费谷歌翻译'], ['model','内置模型翻译']
  ]);
  await expect(page.getByText('使用 Roc 设置中的默认模型')).toBeVisible();
  await expect(page.getByTestId('reader-translation').locator('input:not([aria-hidden="true"])')).toHaveCount(0);
  await chooseOption(channel, 'google');
  await chooseOption(target, 'fr');
  await page.evaluate(()=>{
    const button=[...document.querySelectorAll('button')].find(button=>button.textContent==='保存翻译设置');
    button.click();button.click();
  });
  assert.equal(await page.evaluate(()=>window.settingsCalls),1);
  await expect(page.getByRole('button',{name:'停止后续翻译',exact:true})).toHaveCount(0);
  await expect(channel).toBeDisabled();
  await expect(target).toBeDisabled();
  await expect(page.getByRole('button',{name:'关闭',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Replace translation source',exact:true}).click();
  await expect(page.getByTestId('reader-translation')).toContainText('First source');
  assert.equal(await page.evaluate(()=>window.closeCalls),0);
  await expect(page.getByRole('status')).toContainText('保存翻译设置');
  await page.evaluate(()=>window.resolveSettings());
  await expect(channel).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('免费谷歌翻译');
  await page.getByRole('button',{name:'开始翻译',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.translationRequests), [
    {projectId:'fixture',provider:'google',target:'fr',text:'First segment'}
  ]);
  await page.evaluate(()=>window.resolveTranslation());
  await expect.poll(()=>page.evaluate(()=>window.translationRequests.length)).toBe(2);
  assert.deepEqual(await page.evaluate(()=>window.translationRequests[1]), {
    projectId:'fixture',provider:'google',target:'fr',text:'Second segment'
  });
  await page.evaluate(()=>window.resolveTranslation('Synthetic service error'));
  await expect(page.getByRole('alert')).toContainText('Synthetic service error');
  await expect(page.getByRole('status')).toContainText('已保留 1 / 2 段');
  await expect(page.getByText('Synthetic translated First segment',{exact:true})).toBeVisible();
  assert.deepEqual(pageErrors,[]);
});

test('translation channel and language drafts survive cancelled close and source replacement',async()=>{
  await mount('translation');
  await page.getByRole('button',{name:'翻译设置',exact:true}).click();
  const channel = choiceByLabel(page, '翻译渠道', {exact:true});
  const target = choiceByLabel(page, '翻译目标语言', {exact:true});
  await chooseOption(channel, 'google');
  await chooseOption(target, 'ja');
  const confirmation=page.getByTestId('translation-discard-dialog');
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button',{name:'取消',exact:true}).click();
  await expect(confirmation).toHaveCount(0);
  assert.equal(await page.evaluate(()=>window.closeCalls),0);
  await page.getByRole('button',{name:'Replace translation source',exact:true}).click();
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button',{name:'取消',exact:true}).click();
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByTestId('reader-translation')).toContainText('First source');
  assert.equal(await choiceValue(channel),'google');
  assert.equal(await choiceValue(target),'ja');
  assert.equal(await page.evaluate(()=>window.settingsCalls),0);
  await expect(page.getByRole('button',{name:'开始翻译',exact:true})).toBeDisabled();
  assert.deepEqual(pageErrors,[]);
});

test('stopping translation waits for the current segment and prevents the next request',async()=>{
  await mount('translation');
  await page.evaluate(()=>{
    const button=[...document.querySelectorAll('button')].find(button=>button.textContent==='开始翻译');
    button.click();button.click();
  });
  assert.equal(await page.evaluate(()=>window.translationRequests.length),1);
  await page.getByRole('button',{name:'停止后续翻译',exact:true}).click();
  await expect(page.getByRole('button',{name:'开始翻译',exact:true})).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('当前段');
  await page.evaluate(()=>window.resolveTranslation());
  await expect(page.getByRole('button',{name:'开始翻译',exact:true})).toBeEnabled();
  assert.equal(await page.evaluate(()=>window.translationRequests.length),1);
  await expect(page.getByTestId('reader-translation')).toContainText('Synthetic translated First segment');
  await expect(page.getByRole('status')).toContainText('已停止');
  assert.deepEqual(pageErrors,[]);
});

test('translation settings load catches a synchronous bridge failure and offers retry',async()=>{
  await mount('translation','throw');
  await expect(page.getByRole('alert')).toContainText('Synthetic settings load failure');
  await page.evaluate(()=>{window.loadMode='ready';});
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('内置模型翻译');
  await expect(page.getByRole('button',{name:'开始翻译',exact:true})).toBeEnabled();
  assert.deepEqual(pageErrors,[]);
});
