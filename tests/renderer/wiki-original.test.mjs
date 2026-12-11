import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory,app,page;
const errors=[],pending=[];
const source={documentId:'paper',knowledgeDocumentId:'knowledge',chunkId:'chunk',indexedVersion:'a'.repeat(64),
  sectionPath:['Results'],locator:'PDF page 2'};
const original=text=>({ok:true,data:{context:{content:text},neighbors:[]}});
before(async()=>{
  directory=mkdtempSync(join(tmpdir(),'roc-wiki-original-'));
  await buildViteRenderer({directory,script:`
    import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {PaperOriginal} from './src/renderer/literature/WikiRevisionInspector';
    const root=createRoot(document.getElementById('root'));
    const client={api:{research:{readKnowledgeContext:input=>window.readOriginal(input)}}};
    window.mountOriginal=(projectId,source)=>flushSync(()=>root.render(
      <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict>
        <PaperOriginal client={client} projectId={projectId} source={source}/>
      </LazyMotion></MotionConfig>));
  `,style:'body{margin:16px;background:var(--surface-base);color:var(--ink-primary)}'});
  writeFileSync(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:false,width:800,height:600}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:800,height:600});
  await page.exposeFunction('readOriginal',input=>new Promise(resolve=>pending.push({input,resolve})));
  await page.waitForFunction(()=>typeof window.mountOriginal==='function');
});
after(async()=>{
  for(const read of pending)read.resolve({ok:false,error:{code:'closed',message:'Closed'}});
  await app?.close();if(directory)rmSync(directory,{recursive:true,force:true});assert.deepEqual(errors,[]);
});
async function mount(projectId,value=source){
  await page.evaluate(({projectId,value})=>window.mountOriginal(projectId,value),{projectId,value});
  await page.getByRole('button',{name:'论文原文：Results',exact:true}).click();
  return page.getByRole('dialog',{name:'论文原文：Results',exact:true});
}
async function request(dialog){
  const count=pending.length;
  await dialog.getByRole('button',{name:'读取原文上下文',exact:true}).click();
  await expect.poll(()=>pending.length).toBe(count+1);return pending[count];
}
test('failed or pending original refresh never leaves a prior excerpt visible',async()=>{
  const dialog=await mount('project-a');
  const first=await request(dialog);
  assert.deepEqual(first.input,{projectId:'project-a',chunkId:'chunk',expectedIndexedVersion:'a'.repeat(64),maxChars:4000,neighbors:true});
  first.resolve(original('Previously verified original.'));
  await expect(dialog.locator('blockquote')).toHaveText('Previously verified original.');
  const next=await request(dialog);
  await expect(dialog.locator('blockquote')).toHaveCount(0);
  next.resolve({ok:false,error:{code:'research_knowledge_version_changed',message:'原文版本已改变，请重新检索。'}});
  await expect(dialog.getByRole('alert')).toContainText('原文版本已改变');
  await expect(dialog.locator('blockquote')).toHaveCount(0);
  const retry=await request(dialog);retry.resolve(original('Freshly verified original.'));
  await expect(dialog.locator('blockquote')).toHaveText('Freshly verified original.');
  await page.keyboard.press('Escape');
});
test('late original reads cannot cross source versions or project scope',async()=>{
  const dialog=await mount('project-b');
  const old=await request(dialog);
  const nextSource={...source,indexedVersion:'b'.repeat(64)};
  const current=await mount('project-b',nextSource);
  await expect(current.locator('blockquote')).toHaveCount(0);
  const fresh=await request(current);fresh.resolve(original('Current generation.'));
  await expect(current.locator('blockquote')).toHaveText('Current generation.');
  old.resolve(original('Late obsolete original.'));
  await expect(current.locator('blockquote')).toHaveText('Current generation.');
  const other=await mount('project-c',nextSource);
  await expect(other.locator('blockquote')).toHaveCount(0);
  const moved=await request(other);assert.equal(moved.input.projectId,'project-c');
  moved.resolve(original('Other project original.'));
  await expect(other.locator('blockquote')).toHaveText('Other project original.');
  assert.doesNotMatch(await page.locator('body').innerText(),/Late obsolete|Current generation/);
});
