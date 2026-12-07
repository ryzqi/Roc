import {chooseOption} from './fixtures/choose-option.mjs';
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
let artifacts;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-reading-layout-'));
  artifacts=process.env.ROC_UI_CAPTURE_DIR??join(directory,'captures');
  await mkdir(artifacts,{recursive:true});
  await buildViteRenderer({directory, script: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {PaperReader} from './src/renderer/literature/PaperReader';
    import {ViewActivity} from './src/renderer/shared/view-activity';
    import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
    import {TaskSummary} from './src/renderer/research/tasks/TaskSummary';
    let setReaderFocus;
    function ReaderHarness() {
      const [focus,setFocus]=React.useState(null);setReaderFocus=setFocus;
      const [active,setActive]=React.useState(true);
      const [writable,setWritable]=React.useState(true);
      window.setReaderWritable=value=>flushSync(()=>setWritable(value));
      window.setReaderActive=value=>flushSync(()=>setActive(value));
      return <><WorkspaceScopeProvider value={{...scope,writable}}><ViewActivity active={active}><div style={{height:'100%',display:active?'block':'none'}}>
        <PaperReader literature={store} onClearFocus={()=>{}} openInFilesView={()=>{}} focusParseId={focus?.parseId ?? null} focusLocator={focus?.locator ?? null} focusRequestId={focus?.requestId ?? 0}/>
      </div></ViewActivity></WorkspaceScopeProvider><button data-testid="outside-reader" style={{position:'fixed',bottom:0,left:0}}
        onKeyDown={event=>{if(event.key==='Escape')window.readerEscapeSeen=(window.readerEscapeSeen??0)+1;}}>另一个画布</button></>;
    }
    window.focusReader=()=>flushSync(()=>setReaderFocus(current=>({parseId:'parse',locator:'page:1',requestId:(current?.requestId??0)+1})));
    import {readingNoteSaveSchema} from './src/shared/schemas/research-reading';
    const root=createRoot(document.getElementById('root'));
    const notes=[];
    const acquisitionListeners=new Set();
    let acquisition={ok:true,data:{jobs:[],total:0,nextOffset:null}};
    window.updateAcquisition=value=>{
      acquisition=value.ok ? {ok:true,data:{...value.data,jobs:value.data.jobs.map(job=>({
        projectId:'fixture',libraryItemId:'paper',...job
      }))}} : value;
      for(const listener of acquisitionListeners) listener({affectedProjectIds:['fixture'],affectedItemIds:['paper'],changeKind:'import'});
    };
    const client={api:{research:{
      listAcquisition:async()=>acquisition,
      onLibraryChanged:listener=>{acquisitionListeners.add(listener);return()=>acquisitionListeners.delete(listener);},
      resolveDocumentParse:async({projectId,parseId})=>projectId==='fixture' && parseId==='parse'
        ? {ok:true,data:fixtureDocument} : {ok:false,error:{message:'Unknown fixture parse'}},
      getModelsStatus:async()=>({ok:true,data:{ready:false,error:null,models:[],downloading:false,selectedPack:'compact'}}),
      getReadingTranslationSettings:async()=>({ok:true,data:{provider:'google',target:'zh-CN'}}),
      translateReading:async({provider,target})=>({ok:true,data:{provider,target,text:'Explicit synthetic translation. '.repeat(500)}}),
      listReadingNotes:async()=>({ok:true,data:notes}),
      saveReadingNote:async raw=>{const {expectedRevision,...input}=readingNoteSaveSchema.parse(raw);const note={...input,revision:expectedRevision+1,links:[],createdAt:'2026-11-10',updatedAt:'2026-11-10'};const index=notes.findIndex(n=>n.id===note.id);if(index<0)notes.push(note);else notes[index]=note;window.savedNote=note;return {ok:true,data:note};}
    }}};
    const selected={id:'paper',revision:1,archived:false,
      metadata:{title:'Synthetic multi agent research paper with a long title',authors:['Fixture Author'],publishedYear:2026,citationCount:null,doi:null,url:null,openAccessUrl:null},
      bibliography:{title:'Synthetic paper',citationKey:'fixture2026',fields:{}}};
    const fixtureDocument={id:'document',libraryItemId:'paper',filename:'synthetic.pdf',mediaType:'application/pdf',status:'ready',sourceHash:'source',currentParseId:'parse',activeParseId:null};
    const content={sourceHash:'source',pageCount:1,parseMode:'native-text',warnings:[],assets:[],blocks:[{id:'block',kind:'paragraph',label:'Synthetic page',text:'Explicit synthetic source. '.repeat(400),locator:'page:1',locations:[],imageAssetId:null}]};
    const loadDocumentContent=async()=>({ok:true,data:{run:{id:'parse',documentId:'document'},content}});
    const store={client,projectId:'fixture',selected,items:[selected],documents:[fixtureDocument],loadDocumentContent,reloadDocuments(){},
      derivedStatus:'ready',derivedError:null,reloadDerived(){},wikiSnapshot:{papers:[],sources:[{
        evidence:{id:'captured-evidence',sourceId:'paper',title:'Captured source',locator:'page:1',excerpt:'Explicit synthetic source.'},
        referenceStatus:'superseded',sourceLocator:{parseId:'historical-parse',rawLocator:'page:1'}
      },{evidence:{id:'unrelated-evidence',sourceId:'another-paper',title:'Other source',locator:'page:9',excerpt:'Not this paper.'},
        referenceStatus:'recorded',sourceLocator:null}]},
      exportItem:async()=>({filename:'fixture.bib',content:'@article{fixture2026}'}),
      writeToWorkspace:async input=>{window.writtenBibtex=input;return input.relativePath;},
      action:{pending:false,error:null},assistant:{pending:false,error:null},parseInFlight:null};
    const scope={client,projectId:'fixture',workspacePath:'/tmp/synthetic-reader',writable:true,workspaceStatus:'ready',workspaceError:null,
      openFileInCanvas:()=>{},openLiterature:target=>{window.openedEvidence=target;}};
    window.mountTranslation=(width=420,height=598,metadata=null)=>{
      selected.metadata.title=metadata?.title??'Synthetic multi agent research paper with a long title';
      selected.metadata.authors=metadata?.authors??['Fixture Author'];
      flushSync(()=>root.render(
      <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><div style={{height,width}}><WorkspaceScopeProvider value={scope}>
        <ReaderHarness/>
      </WorkspaceScopeProvider></div></LazyMotion></MotionConfig>));
    };
    window.mountTask=(statusReason=null)=>flushSync(()=>root.render(<div style={{width:320}}><TaskSummary data={{
      task:{goal:'A long scientific research task with a detailed instruction. '.repeat(12),status:statusReason?'failed':'active',statusReason},
      executions:[],usage:{tokens:{settled:0,unknown:0,reserved:0},calls:{models:{total:0},tools:{total:0},children:{total:0}}}
    }}/></div>));
  `, style:'html,body{margin:0}'});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:600,height:812}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();
  page.on('pageerror',error=>console.error('fixture pageerror:',error.message));
  page.on('console',message=>{if(message.type()==='error')console.error(message.text());});
  page.setDefaultTimeout(5000);
  await page.waitForFunction(()=>typeof window.mountTranslation==='function');
});

test('reader inspector retains notes, reuses citation actions and opens the captured evidence parse',async()=>{
  await page.setViewportSize({width:1200,height:800});
  await page.evaluate(()=>window.mountTranslation(1200,740));
  await page.getByTestId('reader-block-paragraph').waitFor();
  await page.getByTestId('reader-inspector-toggle').click();
  await expect(page.getByTestId('notes-panel')).toBeVisible();
  await page.getByTestId('notes-create').click();
  await page.getByLabel('笔记标题',{exact:true}).fill('Inspector retained note');
  const notes=page.getByRole('tab',{name:'笔记',exact:true});
  await notes.focus();await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab',{name:'证据与引用',exact:true})).toBeFocused();
  await expect(page.getByTestId('reader-copy-bibtex')).toBeVisible();
  await page.getByTestId('reader-export-bibtex').click();
  await expect.poll(()=>page.evaluate(()=>window.writtenBibtex?.relativePath)).toBe('literature/fixture.bib');
  await page.getByRole('radio',{name:'证据',exact:true}).click();
  await expect(page.getByTestId('reader-evidence')).toContainText('来源已失效，保留历史摘录');
  await expect(page.getByTestId('reader-evidence')).not.toContainText('Not this paper.');
  await page.getByTestId('reader-evidence-open-captured-evidence').click();
  assert.deepEqual(await page.evaluate(()=>window.openedEvidence),{kind:'reader',libraryItemId:'paper',
    parseId:'historical-parse',locator:'page:1',text:'Explicit synthetic source.'});
  await notes.click();
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Inspector retained note');
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  await page.getByTestId('reader-inspector-toggle').click();
});

test('reader BibTeX feedback waits for clipboard completion and exposes failed retries',async()=>{
  await page.setViewportSize({width:1200,height:800});
  await page.evaluate(()=>{
    window.mountTask();
    const clipboard=Object.getOwnPropertyDescriptor(navigator,'clipboard');
    window.readerCopyRequests=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:text=>new Promise((resolve,reject)=>window.readerCopyRequests.push({text,resolve,reject}))
    }});
    window.restoreReaderClipboard=()=>{
      if(clipboard)Object.defineProperty(navigator,'clipboard',clipboard);
      else delete navigator.clipboard;
    };
    window.mountTranslation(1200,740);
  });
  try{
    await page.getByTestId('reader-inspector-toggle').click();
    await page.getByRole('tab',{name:'证据与引用',exact:true}).click();
    const copy=page.getByTestId('reader-copy-bibtex');
    const receipt=page.getByTestId('reader-action-note');
    const error=page.getByTestId('reader-copy-error');
    const copyCount=()=>page.evaluate(()=>window.readerCopyRequests.length);
    await copy.click();
    await expect.poll(copyCount).toBe(1);
    await expect(copy).toBeDisabled();
    await expect(receipt).toHaveCount(0);
    await page.evaluate(()=>window.readerCopyRequests[0].resolve());
    await expect(copy).toBeEnabled();
    await expect(receipt).toContainText('已复制 BibTeX');
    await expect(error).toHaveCount(0);
    assert.equal(await page.evaluate(()=>window.readerCopyRequests[0].text),'@article{fixture2026}');

    await copy.click();
    await expect.poll(copyCount).toBe(2);
    await expect(copy).toBeDisabled();
    await expect(receipt).toHaveCount(0);
    await page.evaluate(()=>window.readerCopyRequests[1].reject(new Error('Clipboard denied')));
    await expect(copy).toBeEnabled();
    await expect(copy).toHaveText('复制 BibTeX');
    await expect(error).toHaveAttribute('role','alert');
    await expect(error).toHaveText('剪贴板不可用，请手动复制。');
    await expect(receipt).toHaveCount(0);

    await page.getByTestId('reader-export-bibtex').click();
    await expect(receipt).toContainText('已写入工作区：/tmp/synthetic-reader/literature/fixture.bib');
    await expect(error).toBeVisible();
    await copy.click();
    await expect.poll(copyCount).toBe(3);
    await expect(copy).toBeDisabled();
    await expect(receipt).toHaveCount(0);
    await expect(error).toHaveCount(0);
    await page.evaluate(()=>window.readerCopyRequests[2].resolve());
    await expect(copy).toBeEnabled();
    await expect(receipt).toContainText('已复制 BibTeX');
    await expect(error).toHaveCount(0);
  }finally{
    await page.evaluate(()=>{window.mountTask();window.restoreReaderClipboard();});
  }
});

test('inspector long rich-text notes scroll once without a nested editor scrollbar',async()=>{
  await page.setViewportSize({width:820,height:800});
  await page.evaluate(()=>window.mountTranslation(420,598));
  await page.getByTestId('reader-inspector-toggle').click();
  await page.getByTestId('notes-create').click();
  await page.getByTestId('notes-editor').fill(Array.from({length:40},(_,index)=>`Long note paragraph ${index}: supporting evidence and analysis.`).join('\n'));
  const detail=page.locator('#reader-inspector .reading-note-detail');
  const geometry=await detail.evaluate(scroller=>{
    const rich=scroller.querySelector('.reading-rich-text');
    return {detailOverflow:getComputedStyle(scroller).overflowY,
      richOverflow:getComputedStyle(rich).overflowY,
      detailScrollable:scroller.scrollHeight>scroller.clientHeight,
      richScrollable:rich.scrollHeight>rich.clientHeight+1};
  });
  assert.deepEqual(geometry,{detailOverflow:'auto',richOverflow:'visible',detailScrollable:true,richScrollable:false});
  await detail.evaluate(scroller=>{scroller.scrollTop=scroller.scrollHeight;});
  assert.ok(await detail.evaluate(scroller=>scroller.scrollTop)>0,'the detail scrolls through the entire note');
  await detail.evaluate(scroller=>{scroller.scrollTop=0;});
  await page.getByRole('button',{name:'Markdown 源码',exact:true}).click();
  assert.equal(await page.getByLabel('Markdown 源码',{exact:true}).evaluate(element=>getComputedStyle(element).overflowY),'auto');
  await page.getByTestId('reader-inspector-toggle').click();
});
after(async () => {try {await app?.close();} finally {if(directory)await rm(directory,{recursive:true,force:true});}});

test('translation output leaves a usable sibling reader and note region in a constrained column',async()=>{
  await page.evaluate(()=>window.mountTranslation());
  await page.getByTestId('reader-block-paragraph').getByRole('button',{name:'翻译',exact:true}).click();
  await page.getByRole('button',{name:'开始翻译',exact:true}).click();
  await page.getByRole('button',{name:'译文存为笔记',exact:true}).waitFor();
  await page.getByTestId('reader-inspector-toggle').click();
  await page.getByTestId('notes-create').waitFor();
  const body=await page.getByTestId('notes-panel').boundingBox();
  assert.ok(body.height>=100,`reader notes collapsed to ${body.height}px`);
  await page.getByTestId('notes-create').click();
  await page.getByLabel('笔记标题',{exact:true}).fill('Synthetic layout regression');
  await page.getByTestId('notes-save').click();
  assert.equal(await page.evaluate(()=>window.savedNote?.title),'Synthetic layout regression');
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  await chooseOption(page.getByLabel('选择笔记',{exact:true}), {label:'Synthetic layout regression'});
  await page.getByLabel('笔记标题',{exact:true}).fill('Synthetic reopened note');
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  assert.equal(await page.evaluate(()=>window.savedNote?.title),'Synthetic reopened note');
  assert.equal(await page.evaluate(()=>window.savedNote?.revision),2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});

test('long task goals wrap inside the task column without expanding grid tracks',async()=>{
  await page.evaluate(()=>window.mountTask());
  const title=page.getByText('A long scientific research task with a detailed instruction. '.repeat(12).trim(),{exact:true});
  assert.ok((await title.boundingBox()).width<=320);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});

test('long paper metadata leaves at least three quarters of a short column for reading and tools stay keyboard accessible',async()=>{
  const title='Synthetic long title for a scientific paper about reproducible multi agent research and document understanding. '.repeat(3);
  const authors=Array.from({length:24},(_,index)=>`Fixture Author ${index+1}`);
  const rows=[];
  const auditSource=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  for(const [width,theme] of [[420,'light'],[420,'dark'],[820,'light'],[1100,'dark']]){
    await page.setViewportSize({width,height:700});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(({width,theme,title,authors})=>{
      document.documentElement.dataset.theme=theme;
      window.mountTranslation(width,640,{title,authors});
    },{width,theme,title,authors});
    await page.getByTestId('reader-block-paragraph').waitFor();
    const area=page.getByTestId('reader-content-area');
    await expect.poll(async()=>{const box=await area.boundingBox();return box!==null&&box.height>0&&box.height<=640;}).toBe(true);
    const geometry=await area.boundingBox();
    assert.ok(geometry.height>=640*.75,`only ${geometry.height}px of 640px available at ${width}px`);
    await expect(page.getByTestId('reader-pipeline-toggle')).toHaveAttribute('aria-expanded','false');
    await expect(page.getByTestId('pipeline-stage-metadata')).toBeHidden();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await expect(page.getByLabel('结构化阅读分类')).toBeHidden();
    const audit=await page.evaluate(source=>(0,eval)(source)({root:'#root',viewport:true}),auditSource);
    assert.equal(audit.cut,0);
    rows.push({width,theme,readerHeight:640,contentHeight:geometry.height,clipAudit:audit});
    await page.screenshot({path:join(artifacts,`parsed-${theme}-${width}.png`)});
    const tools=page.getByTestId('reader-reading-tools');
    await tools.focus();await page.keyboard.press('Enter');
    await expect(page.getByLabel('结构化阅读分类')).toBeVisible();
    assert.deepEqual(await area.boundingBox(), geometry, 'tools preserve the primary viewport');
    await tools.focus();await page.keyboard.press('Enter');
    const info=page.getByTestId('reader-tools-disclosure');
    await info.focus();await page.keyboard.press('Enter');
    await expect(page.locator('.reading-disclosure-body').getByText(authors.join('，'),{exact:true})).toBeVisible();
    assert.deepEqual(await area.boundingBox(), geometry, 'metadata preserves the primary viewport');
    await info.focus();await page.keyboard.press('Enter');
    assert.equal(await area.isVisible(),true);
  }
  await writeFile(join(artifacts,'parsed-geometry.json'),JSON.stringify(rows,null,2));
});

test('provider reply loops have an actionable reason within the task column',async()=>{
  await page.evaluate(()=>window.mountTask('research_provider_reply_loop'));
  await expect(page.getByTestId('task-reason')).toContainText('模型服务检测到循环回复并终止生成');
  await expect(page.getByTestId('task-reason')).toContainText('更换模型后继续');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.evaluate(()=>window.mountTask('research_stage_inputs_stale'));
  await expect(page.getByTestId('task-reason')).toContainText('阶段输入已变化');
  await expect(page.getByTestId('task-reason-code')).toBeHidden();
  const identifier=page.getByTestId('task-reason').getByText('错误标识',{exact:true});
  await identifier.focus();await page.keyboard.press('Enter');
  await expect(page.getByTestId('task-reason-code')).toBeVisible();
  await expect(page.getByTestId('task-reason-code')).toHaveText('research_stage_inputs_stale');
});

test('reading pipeline reports acquisition failures and exposes retry in its anchored surface',async()=>{
  const checkFeedback=async controls=>{
    for(const control of controls){
      await expect.poll(()=>control.evaluate(element=>{
        const rect=element.getBoundingClientRect();
        const header=element.closest('.anchored-popover-surface').getBoundingClientRect();
        // Check the full bounds and sample inside the controls' rounded corners.
        const insetX=Math.min(6,rect.width/4),insetY=Math.min(6,rect.height/4);
        const points=[[.5,.5],[0,0],[1,0],[0,1],[1,1]].map(([x,y])=>{
          const hit=document.elementFromPoint(rect.x+insetX+(rect.width-2*insetX)*x,rect.y+insetY+(rect.height-2*insetY)*y);
          return {x,y,visible:hit===element||element.contains(hit),hit:hit?.tagName};
        });
        return {inside:rect.left>=header.left&&rect.right<=header.right&&rect.top>=header.top&&rect.bottom<=header.bottom,
          points,rect:{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom},
          header:{left:header.left,right:header.right,top:header.top,bottom:header.bottom}};
      })).toMatchObject({inside:true,points:Array.from({length:5},()=>({visible:true}))});
    }
  };
  await page.evaluate(()=>window.mountTranslation(420,640));
  await page.getByTestId('reader-block-paragraph').waitFor();
  const resource=page.getByTestId('reader-resource-status');
  const toggle=page.getByTestId('reader-pipeline-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect(page.getByTestId('pipeline-stage-metadata')).toBeHidden();
  await page.evaluate(()=>window.updateAcquisition({ok:false,error:{message:'Synthetic receipt failure'}}));
  await expect(toggle).toContainText('读取失败');
  await toggle.click();
  await expect(page.getByRole('alert')).toContainText('Synthetic receipt failure');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded','true');
  await expect(page.getByRole('button',{name:'重试',exact:true})).toBeVisible();
  await checkFeedback([page.getByRole('alert'),page.getByRole('button',{name:'重试',exact:true})]);
  await page.evaluate(()=>window.updateAcquisition({ok:true,data:{jobs:[{documentId:'document',status:'failed',stage:'parse',errorCode:'synthetic_parse_failed'}]}}));
  await expect(page.getByRole('alert')).toHaveText('synthetic_parse_failed');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('reader-pipeline-retry')).toBeVisible();
  const auditSource=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  for(const [width,theme] of [[420,'light'],[420,'dark'],[820,'light'],[1100,'dark']]){
    await page.setViewportSize({width,height:700});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(({width,theme})=>{
      document.documentElement.dataset.theme=theme;window.mountTranslation(width,640);
    },{width,theme});
    await page.evaluate(()=>window.updateAcquisition({ok:true,data:{jobs:[],total:0,nextOffset:null}}));
    await expect(resource.locator('[role="alert"]')).toHaveCount(0);
    await page.evaluate(()=>window.updateAcquisition({ok:false,error:{message:'Synthetic receipt failure'}}));
    await expect(page.getByRole('alert')).toContainText('Synthetic receipt failure');
    const receiptRetry=page.getByRole('button',{name:'重试',exact:true});
    await checkFeedback([page.getByRole('alert'),receiptRetry]);
    await page.screenshot({path:join(artifacts,`receipt-failed-${theme}-${width}.png`)});
    await receiptRetry.focus();await expect(receiptRetry).toBeFocused();
    const receiptAudit=await page.evaluate(source=>(0,eval)(source)({root:'body',viewport:true}),auditSource);
    assert.equal(receiptAudit.cut,0);
    await page.evaluate(()=>window.updateAcquisition({ok:true,data:{jobs:[{documentId:'document',status:'failed',stage:'parse',errorCode:'synthetic_parse_failed'}]}}));
    await expect(page.getByRole('alert')).toHaveText('synthetic_parse_failed');
    await expect(page.getByTestId('reader-pipeline-retry')).toBeVisible();
    await checkFeedback([page.getByRole('alert'),page.getByTestId('reader-pipeline-retry')]);
    await page.screenshot({path:join(artifacts,`pipeline-failed-${theme}-${width}.png`)});
    const retry=page.getByTestId('reader-pipeline-retry');
    await retry.hover();
    const hoverAudit=await page.evaluate(source=>(0,eval)(source)({root:'body',viewport:true}),auditSource);
    assert.equal(hoverAudit.cut,0);
    await retry.focus();await expect(retry).toBeFocused();
    const audit=await page.evaluate(source=>(0,eval)(source)({root:'body',viewport:true}),auditSource);
    assert.equal(audit.cut,0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  await page.evaluate(()=>window.updateAcquisition({ok:true,data:{jobs:[{documentId:'document',status:'ready',stage:'wiki',errorCode:null}]}}));
  await expect(resource.locator('[role="alert"]')).toHaveCount(0);
  await toggle.focus();await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await expect(page.getByTestId('pipeline-stage-metadata')).toBeHidden();
});


test('reader tools and inspector preserve primary geometry in wide and narrow columns',async()=>{
  for(const [windowWidth,width] of [[420,420],[820,820],[1200,1200],[1440,816]]) {
    await page.setViewportSize({width:windowWidth,height:800});
    await page.evaluate(width=>window.mountTranslation(width,740),width);
    await page.getByTestId('reader-block-paragraph').waitFor();
    await expect(page.getByTestId('reader-tools-disclosure')).toHaveAttribute('aria-expanded','false');
    await expect(page.getByTestId('reader-parse-disclosure')).toHaveAttribute('aria-expanded','false');
    const reading=await page.getByTestId('reader-content-area').boundingBox();
    assert.ok(reading.height>=400,`reader content height ${reading.height}px at ${width}px`);
    await page.getByTestId('reader-pipeline-toggle').click();
    await page.getByTestId('pipeline-stage-index').click();
    await expect(page.getByTestId('reader-pipeline-details')).toBeVisible();
    assert.deepEqual(await page.getByTestId('reader-content-area').boundingBox(),reading,'pipeline preserves geometry at every reader width');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('reader-pipeline-toggle')).toBeFocused();
    await page.getByTestId('reader-inspector-toggle').click();
    assert.deepEqual(await page.getByTestId('reader-content-area').boundingBox(), reading);
    const notes=await page.getByTestId('notes-panel').boundingBox();
    assert.ok(notes.height>=400,`notes height ${notes.height}px at ${width}px`);
    assert.ok(notes.width>=300,`notes width ${notes.width}px at ${width}px`);
    if(windowWidth===1440) assert.equal((await page.getByTestId('reader-inspector').boundingBox()).width,320);
    await page.getByTestId('reader-inspector-toggle').click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
});

test('narrow inspector reverses an exit, preserves the draft and releases focus when logically closed',async()=>{
  await page.setViewportSize({width:820,height:800});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>window.mountTranslation(820,740));
  const toggle=page.getByTestId('reader-inspector-toggle'), inspector=page.getByTestId('reader-inspector');
  await toggle.click(); await page.getByTestId('notes-create').click();
  await page.getByLabel('笔记标题',{exact:true}).fill('Reversible inspector draft');
  await page.getByTestId('reader-inspector-close').click();
  await expect(inspector).toHaveJSProperty('inert',true);
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Reversible inspector draft');
  await expect(inspector).toHaveJSProperty('inert',false);
  const primary=await page.getByTestId('reader-content-area').boundingBox();
  await page.locator('.reading-inspector-scrim').click({position:{x:8,y:8}});
  await expect(inspector).toBeHidden(); await expect(toggle).toBeFocused();
  assert.deepEqual(await page.getByTestId('reader-content-area').boundingBox(),primary);
  await page.emulateMedia({reducedMotion:'reduce'}); await toggle.click();
  assert.equal(await inspector.evaluate(element=>getComputedStyle(element).transform),'none');
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
  await toggle.click();
});


test('incoming search focus reveals reading content without discarding the mounted note draft',async()=>{
  await page.setViewportSize({width:420,height:800});
  await page.evaluate(()=>window.mountTranslation(420,740));
  await page.getByTestId('reader-block-paragraph').waitFor();
  await page.getByTestId('reader-inspector-toggle').click();
  await page.getByTestId('notes-create').click();
  await page.getByLabel('笔记标题',{exact:true}).fill('Unfinished search note');
  await page.evaluate(()=>window.focusReader());
  await expect(page.getByTestId('reader-block-paragraph')).toBeVisible();
  await expect(page.getByTestId('notes-panel')).toBeHidden();
  await page.getByTestId('reader-inspector-toggle').click();
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Unfinished search note');
  await page.evaluate(()=>window.focusReader());
  await expect(page.getByTestId('reader-content-area')).toBeVisible();
  await page.getByTestId('reader-inspector-toggle').click();
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Unfinished search note');
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
});

test('hidden reader releases inspector and translation Escape ownership without moving focus or discarding drafts',async()=>{
  await page.setViewportSize({width:1440,height:800});
  await page.evaluate(()=>window.mountTask());
  await page.evaluate(()=>window.mountTranslation(1440,740));
  await page.getByTestId('reader-reading-tools').click();
  await page.getByRole('button',{name:'翻译解析全文',exact:true}).click();
  await page.getByRole('button',{name:'开始翻译',exact:true}).waitFor();
  await page.getByTestId('reader-inspector-toggle').click();
  await page.getByTestId('notes-create').click();
  await page.getByLabel('笔记标题',{exact:true}).fill('Draft on a hidden reader');
  await page.evaluate(()=>window.setReaderActive(false));
  const outside=page.getByTestId('outside-reader');
  await outside.focus();
  const before=await page.evaluate(()=>window.readerEscapeSeen??0);
  await page.keyboard.press('Escape');
  await expect.poll(()=>page.evaluate(()=>window.readerEscapeSeen??0)).toBe(before+1);
  await expect(outside).toBeFocused();
  await expect(page.getByTestId('reader-inspector')).toHaveJSProperty('inert',true);
  await expect(page.locator('.reading-translation-region')).toHaveJSProperty('inert',true);
  await page.evaluate(()=>window.setReaderActive(true));
  await expect(outside).toBeFocused();
  await expect(page.getByLabel('笔记标题',{exact:true})).toHaveValue('Draft on a hidden reader');
  await expect(page.getByRole('button',{name:'开始翻译',exact:true})).toBeVisible();
  await page.getByTestId('notes-save').click();
  await expect(page.getByTestId('notes-panel').getByRole('status')).toHaveText('已保存');
});

test('opening and closing wide translation preserves the visible source text after wrapping changes',async()=>{
  await page.setViewportSize({width:1440,height:800});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>window.mountTask());
  await page.evaluate(()=>window.mountTranslation(1440,740));
  const area=page.getByTestId('reader-content-area');
  await page.getByTestId('reader-block-paragraph').waitFor();
  await page.getByTestId('reader-reading-tools').click();
  const before=await area.evaluate(scroller=>{
    scroller.scrollTop=700;
    const top=scroller.getBoundingClientRect().top+16;
    const walker=document.createTreeWalker(scroller,NodeFilter.SHOW_TEXT);
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(!node.textContent?.trim())continue;
      for(let offset=0;offset<node.textContent.length;offset++){
        const range=document.createRange();range.setStart(node,offset);range.setEnd(node,offset+1);
        const rect=range.getBoundingClientRect();
        if(rect.bottom<top)continue;
        window.sourceAnchor=range;
        return {top:rect.top,width:scroller.clientWidth,scroll:scroller.scrollTop};
      }
    }
    throw new Error('visible source text is missing');
  });
  assert.ok(before.scroll>0);
  await page.getByRole('button',{name:'翻译解析全文',exact:true}).click();
  await page.getByRole('button',{name:'开始翻译',exact:true}).waitFor();
  assert.ok(await area.evaluate(scroller=>scroller.clientWidth)<before.width,'translation creates the comparison column');
  await expect.poll(()=>page.evaluate(()=>window.sourceAnchor.getBoundingClientRect().top)).toBe(before.top);
  await page.locator('.reading-translation-region').getByRole('button',{name:'关闭',exact:true}).click();
  await expect(page.locator('.reading-translation-region')).toHaveCount(0);
  await expect.poll(()=>area.evaluate(scroller=>scroller.clientWidth)).toBe(before.width);
  await expect.poll(()=>page.evaluate(()=>window.sourceAnchor.getBoundingClientRect().top)).toBe(before.top);
});

test('readonly reader keeps citation drafts and inspection while hiding project writes',async()=>{
  await page.evaluate(()=>window.mountTask());
  await page.evaluate(()=>window.mountTranslation(1440,740));
  await page.getByTestId('reader-inspector-toggle').click();
  await page.getByRole('tab',{name:'证据与引用',exact:true}).click();
  await page.getByTestId('reader-edit-key').click();
  await page.getByTestId('reader-key-input').fill('UnsubmittedCitationKey');
  await page.evaluate(()=>window.setReaderWritable(false));
  await expect(page.getByTestId('reader-readonly')).toHaveText('只读');
  await expect(page.getByTestId('reader-key-input')).toHaveValue('UnsubmittedCitationKey');
  await expect(page.getByTestId('reader-key-input')).toHaveJSProperty('readOnly',true);
  for(const id of ['reader-edit-key','reader-key-save','reader-key-derive','reader-export-bibtex'])
    await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId('reader-copy-bibtex')).toBeEnabled();
  await page.getByTestId('reader-key-cancel').click();
  await page.getByTestId('reader-inspector-toggle').click();
  await page.getByTestId('reader-parse-disclosure').click();
  await expect(page.getByTestId('reader-start-parse')).toHaveCount(0);
  await expect(page.getByTestId('reader-parse-tier')).toHaveCount(0);
  await page.getByTestId('reader-parse-disclosure').click();
  await expect(page.getByRole('button',{name:'摘录到笔记',exact:true})).toHaveCount(0);
  await page.getByTestId('reader-block-paragraph').evaluate(element => {
    const text = element.querySelector('.reading-block-text') ?? element;
    const range = document.createRange();range.selectNodeContents(text);
    const selection = window.getSelection();selection.removeAllRanges();selection.addRange(range);
    element.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await expect(page.getByRole('button',{name:'翻译选区',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'选区存为笔记',exact:true})).toHaveCount(0);
  await expect(page.getByTestId('reader-block-paragraph').getByRole('button',{name:'复制',exact:true})).toBeEnabled();
});
