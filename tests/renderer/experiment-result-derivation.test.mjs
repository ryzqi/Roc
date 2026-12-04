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
const hash = 'a'.repeat(64), sourceHash = 'b'.repeat(64);
const base = {projectId: 'project', resultId: 'result', expectedHash: hash};

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-result-derivation-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body{margin:0}body{background:var(--bg);color:var(--ink)}main{width:400px;padding:16px;box-sizing:border-box}',
    script: `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {ExperimentResultDerivation} from './src/renderer/artifacts/production/ExperimentResultDerivation';
    import {ArtifactEditorBoundary} from './src/renderer/artifacts/artifact-editor-guard';
    import {requestNavigation} from './src/renderer/app/navigation-guard';
    import './src/renderer/styles/index.css';
    const ok=data=>({ok:true,data}), hash=${JSON.stringify(hash)}, sourceHash=${JSON.stringify(sourceHash)};
    const version=id=>(id==='manuscript-a'?'c':'d').repeat(64);
    const receipt={snapshotHash:hash,snapshot:{id:'result',request:{projectId:'project',definitions:[
      {id:'accuracy',label:'准确率',unit:'%',definition:'验证集准确率',direction:'higher'}
    ]},result:{metrics:[{id:'accuracy',value:92,unit:'%',sampleSize:100}]}}};
    const comments=id=>[
      {commentId:id+'-first',reviewer:'审稿人一',comment:'请核对样本量'},
      {commentId:id+'-second',reviewer:'审稿人二',comment:'请补充准确率的比较'}
    ];
    const record=(method,input)=>window.calls.push({method,input});
    const client={api:{research:{
      listArtifacts:async input=>{record('listArtifacts',input);return ok([
        {id:'manuscript-a',kind:'manuscript',status:'ready',title:'用于验证长标题不会改变控件高度的实验稿件'.repeat(5)},
        {id:'manuscript-b',kind:'manuscript',status:'ready',title:'短稿件'},
        {id:'obsolete',kind:'manuscript',status:'superseded',title:'过期稿件'},
        {id:'protocol',kind:'protocol',status:'ready',title:'研究方案'}
      ]);},
      inspectArtifact:async input=>{record('inspectArtifact',input);return ok({status:'current',snapshot:{version:version(input.artifactId)}});},
      inspectResponseMatrix:async input=>{record('inspectResponseMatrix',input);return ok({report:{
        artifactVersion:version(input.artifactId),review:{snapshot:{request:{rows:comments(input.artifactId)}}}
      }});},
      previewResultDerivation:async input=>{
        record('previewResultDerivation',input);
        if(window.failPreview){window.failPreview=false;return {ok:false,error:{message:'来源暂时不可用',code:'source_unavailable'}};}
        const row=input.commentId?comments(input.manuscript.artifactId).find(row=>row.commentId===input.commentId):null;
        return ok({methods:'方法：'+(input.manuscript?.artifactId??'无稿件')+'，'+(row?.commentId??'无审稿意见'),
          rows:[],previous:null,manuscript:null,
          figures:[{unit:'%',filename:'accuracy.tsv',source:'accuracy\\t92',sourceHash,metricIds:['accuracy']}],
          responseDraft:row?{row:{...row,response:'已核对准确率及样本量。'}}:null});
      },
      prepareResultFigureSource:input=>{
        record('prepareResultFigureSource',input);
        return new Promise(resolve=>{window.finishPrepare=resolve;});
      }
    }}};
    function Harness(){
      const [writable,setWritable]=useState(true);
      window.setDerivationWritable=value=>flushSync(()=>setWritable(value));
      return <main><ExperimentResultDerivation client={client} receipt={receipt} writable={writable}/></main>;
    }
    const root=createRoot(document.getElementById('root'));let generation=0;
    window.navigateAway=()=>requestNavigation({page:'research',projectId:'other-project'},()=>window.navigations++);
    window.mount=({failPreview=false}={})=>{
      window.calls=[];window.navigations=0;window.failPreview=failPreview;window.finishPrepare=null;
      flushSync(()=>root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict>
        <ArtifactEditorBoundary key={++generation} projectId="project"><Harness/></ArtifactEditorBoundary>
      </LazyMotion></MotionConfig>));
    };
    window.clear=()=>flushSync(()=>root.render(null));
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:640,height:850}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});

after(async () => {
  try {
    if (page && !page.isClosed()) await page.evaluate(() => window.clear?.());
    await app?.close();
  } finally {
    if (directory) await rm(directory, {recursive: true, force: true});
  }
  assert.deepEqual(errors, []);
});

async function scene(options = {}) {
  await page.evaluate(options => window.mount(options), options);
  await expect(page.getByTestId('artifact-experiment-derivation')).toBeVisible();
}

async function calls(method) {
  return page.evaluate(method => window.calls.filter(call => call.method === method).map(call => call.input), method);
}

test('manuscript and comment menus preserve keyboard focus, control height and exact preview scope', async () => {
  await scene();
  await expect(page.getByTestId('artifact-experiment-methods')).toHaveText('方法：无稿件，无审稿意见');
  await page.getByRole('button', {name: '核对正文与回复', exact: true}).click();
  const manuscript = page.getByRole('button', {name: '关联稿件', exact: true});
  await expect(manuscript).toBeEnabled();
  const height = await manuscript.evaluate(element => element.getBoundingClientRect().height);
  await manuscript.focus();
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox', {name: '关联稿件', exact: true});
  await expect(list).toBeVisible();
  await expect(list.getByRole('option')).toHaveCount(3);
  // Positioning makes the menu visible before Floating UI's next-frame autofocus.
  await expect(list.getByRole('option', {selected: true})).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(manuscript).toHaveAttribute('data-value', 'manuscript-a');
  await expect(manuscript).toBeFocused();
  await expect(list).toHaveCount(0);
  assert.ok(Math.abs(await manuscript.evaluate(element => element.getBoundingClientRect().height) - height) <= 1);
  await expect(page.getByTestId('artifact-experiment-methods')).toHaveText('方法：manuscript-a，无审稿意见');
  const comment = page.getByRole('button', {name: '审稿意见', exact: true});
  await comment.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('listbox', {name: '审稿意见', exact: true})).toBeVisible();
  await expect(page.getByRole('listbox', {name: '审稿意见', exact: true}).getByRole('option', {selected: true})).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(comment).toHaveAttribute('data-value', 'manuscript-a-second');
  await expect(comment).toBeFocused();
  await expect(page.getByRole('heading', {name: '回复草稿', exact: true})).toBeVisible();
  assert.deepEqual((await calls('previewResultDerivation')).at(-1), {...base, metricIds: ['accuracy'],
    manuscript: {artifactId: 'manuscript-a', expectedVersion: 'c'.repeat(64)}, commentId: 'manuscript-a-second'});
  await manuscript.click();
  await expect(list).toBeVisible();
  await expect(list.getByRole('option', {selected: true})).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(manuscript).toHaveAttribute('data-value', 'manuscript-b');
  await expect(page.getByTestId('artifact-experiment-methods')).toHaveText('方法：manuscript-b，无审稿意见');
  await expect(comment).toHaveAttribute('data-value', '');
  await expect(page.getByRole('heading', {name: '回复草稿', exact: true})).toHaveCount(0);
  assert.deepEqual((await calls('previewResultDerivation')).at(-1), {...base, metricIds: ['accuracy'],
    manuscript: {artifactId: 'manuscript-b', expectedVersion: 'd'.repeat(64)}});
  assert.ok(Math.abs(await manuscript.evaluate(element => element.getBoundingClientRect().height) - height) <= 1);
  await comment.click();
  await expect(page.getByRole('listbox', {name: '审稿意见', exact: true})).toBeVisible();
  await expect(page.getByRole('listbox', {name: '审稿意见', exact: true}).getByRole('option', {selected: true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(comment).toBeFocused();
  await expect(comment).toHaveAttribute('data-value', '');
  assert.deepEqual(await calls('prepareResultFigureSource'), []);
});

test('figure preparation blocks duplicate writes and navigation, exposes failure and permits a successful retry', async () => {
  await scene();
  const prepare = page.getByTestId('artifact-experiment-figure-prepare');
  await expect(prepare).toBeEnabled();
  await prepare.evaluate(element => {element.click(); element.click(); window.navigateAway();});
  await expect(prepare).toBeDisabled();
  await expect(prepare).toHaveAttribute('aria-busy', 'true');
  const input = {...base, metricIds: ['accuracy'], sourceHash};
  assert.deepEqual(await calls('prepareResultFigureSource'), [input]);
  assert.equal(await page.evaluate(() => window.navigations), 0);
  await expect(page.getByRole('button', {name: '核对正文与回复', exact: true})).toBeDisabled();
  await page.evaluate(() => window.finishPrepare({ok: false, error: {code: 'write_failed', message: '绘图源写入失败'}}));
  await expect(page.getByRole('alert')).toHaveText('绘图源写入失败');
  await expect(prepare).toBeEnabled();
  await expect(prepare).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.getByTestId('artifact-experiment-figure-source-path')).toHaveCount(0);
  await page.evaluate(() => window.navigateAway());
  assert.equal(await page.evaluate(() => window.navigations), 1);
  await prepare.focus();
  await page.keyboard.press('Enter');
  await expect(prepare).toBeDisabled();
  assert.deepEqual(await calls('prepareResultFigureSource'), [input, input]);
  await page.evaluate(() => window.finishPrepare({ok: true, data: {sourcePath: 'figures/accuracy.tsv'}}));
  await expect(page.getByTestId('artifact-experiment-figure-source-path')).toHaveText('figures/accuracy.tsv');
  await expect(page.getByRole('button', {name: '复制路径', exact: true})).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(prepare).toBeEnabled();
  await page.evaluate(() => window.setDerivationWritable(false));
  await expect(prepare).toHaveCount(0);
  await expect(page.getByTestId('artifact-experiment-figure-source-path')).toHaveText('figures/accuracy.tsv');
  await expect(page.getByRole('button', {name: '复制路径', exact: true})).toBeEnabled();
  await expect(page.getByRole('button', {name: '核对正文与回复', exact: true})).toBeEnabled();
  assert.deepEqual(await calls('prepareResultFigureSource'), [input, input]);
});

test('a failed source preview can be retried without writing a figure source', async () => {
  await scene({failPreview: true});
  await expect(page.getByRole('alert')).toHaveText('来源暂时不可用');
  await expect(page.getByTestId('artifact-experiment-methods')).toHaveCount(0);
  await expect(page.getByTestId('artifact-experiment-figure-prepare')).toHaveCount(0);
  await page.getByRole('button', {name: '重新核对来源', exact: true}).click();
  await expect(page.getByTestId('artifact-experiment-methods')).toHaveText('方法：无稿件，无审稿意见');
  await expect(page.getByRole('alert')).toHaveCount(0);
  assert.deepEqual(await calls('previewResultDerivation'), Array(2).fill({...base, metricIds: ['accuracy']}));
  assert.deepEqual(await calls('prepareResultFigureSource'), []);
});
