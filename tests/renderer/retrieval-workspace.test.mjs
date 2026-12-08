import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-retrieval-workspace-'));
  await buildViteRenderer({directory, script: `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {RagStudio} from './src/renderer/literature/RagStudio';
    import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
    import {ViewActivity} from './src/renderer/shared/view-activity';
    import {researchKnowledgeSearchResultSchema} from './src/shared/schemas/research';
    const root=createRoot(document.getElementById('root'));
    let session=0;
    function Retained({children}) {
      const [active,setActive]=useState(true);
      window.setRetrievalActive=value=>flushSync(()=>setActive(value));
      return <><button data-testid="outside-retrieval" style={{position:'fixed',top:0,right:0}}>Other workspace</button>
        <ViewActivity active={active}><div hidden={!active} style={{height:'100%'}}>{children}</div></ViewActivity></>;
    }
    window.mount=(options={})=>{
      window.calls={files:0,jobs:0,sourceJobs:0,search:[],opened:[],selected:[],notes:[],evidence:[],controls:[],questions:[]};
      window.emptyResults=false; window.scientificResults=false;
      window.failSearch=false;
      window.deferSearch=false; window.pendingSearch={}; window.searchOutcomes={};
      window.releaseSearch=(id,outcome={})=>{
        window.searchOutcomes[id]=outcome;
        const release=window.pendingSearch[id];delete window.pendingSearch[id];release?.();
      };
      const status={phase:'idle',generation:2,workspacePath:'/tmp/synthetic-retrieval',error:null,lastScanAt:null,
        counts:{total:2,ready:2,queued:0,running:0,failed:0},
        settings:{projectId:'p1',revision:7,kinds:['markdown'],include:['**/*'],exclude:[],watch:true,paused:false,embeddingConfigId:null}};
      const client={api:{research:{
        getIndexStatus:async input=>({ok:true,data:{...status,settings:{...status.settings,projectId:input.projectId}}}),
        listIndexedFiles:async()=>{window.calls.files++;return {ok:true,data:[]};},
        listIndexJobs:async()=>{window.calls.jobs++;return {ok:true,data:[]};},
        knowledgeJobs:async()=>{window.calls.sourceJobs++;return {ok:true,data:[]};},
        controlIndex:async input=>{window.calls.controls.push(input);return {ok:true,data:status};},
        queryScientificKnowledge:async input=>{
          const id=window.calls.search.length,outcomes=window.searchOutcomes;
          window.calls.search.push(input);
          if(window.deferSearch)await new Promise(resolve=>{window.pendingSearch[id]=resolve;});
          if(outcomes[id]?.fail||window.failSearch)return {ok:false,error:{message:'Synthetic retrieval failure'}};
          return {ok:true,data:{version:"roc-scientific-query/1",query:input.query,projectId:input.projectId,rounds:[],hits:window.scientificResults?[{id:'scientific-hit',documentId:'original-document',paperId:'original-paper',objectId:'original-equation',
              title:'Original equation',content:'x = y',sourceLocator:{rawLocator:'page:3',parseId:'original-parse',knowledgeDocumentId:'document:original-parse'},
              signals:[{method:'exact',rank:1}],score:0.03}]:[],sourceRefs:[],degradation:[],elapsedMs:1,stopReason:"complete",retrievalReceiptId:"fixture",searchSnapshotId:"fixture",intent:[],legacy:researchKnowledgeSearchResultSchema.parse({
          query:input.query,hits:window.emptyResults?[]:[
            {chunkId:'paper-hit',documentId:'document:parse-one',sourceId:'paper-one',sourceType:'literature',
              title:'Attention methods: '+ 'A long scientific title '.repeat(5),
              content:'The energy relation is $E=mc^2$. '+ 'Evidence from the measured scientific experiment. '.repeat(28),
              locator:'page:2',semantic:null,rrfScore:0.035,keywordRank:1,vectorRank:2},
            {chunkId:'file-hit',documentId:'project-index:file-one',sourceId:'notes/experiment.md',sourceType:'file',
              title:'Experiment notes',content:'A concise observation.',locator:null,semantic:null,rrfScore:0.02,keywordRank:2,vectorRank:null},
            {chunkId:'note-hit',documentId:'note:note-one',sourceId:'note-one',sourceType:'note',
              title:'Knowledge note',content:'A recorded observation.',locator:null,semantic:null,rrfScore:0.01,keywordRank:3,vectorRank:null}
          ],keywordCount:2,vectorCount:1,embeddingModel:null,generatedAt:'2026-11-20T12:00:00.000Z',
          ranking:{schemaVersion:3,ranker:'rrf-v1-k60',candidateLimit:80,route:{intent:'general',documentId:null,diversify:false},
            reranker:{status:'not_requested',model:null,configHash:null,elapsedMs:0},degradation:null,inputHash:'0'.repeat(64),
            projectId:input.projectId,limit:20,embedding:null,coverage:{keyword:'results',vector:'not_searched'},candidates:[]}
        })}};}
      }}};
      const literature={client,projectId:'p1',status:'ready',items:[],assistant:{pending:false,error:null,threadId:null,...options.assistant},action:{error:null,pending:false},
        select:id=>window.calls.selected.push(id),clearActionError:()=>{},
        askAssistant:async prompt=>{window.calls.questions.push(prompt);},
        captureChunkEvidence:async id=>{window.calls.evidence.push(id);return true;},
        saveKnowledgeNote:async input=>{window.calls.notes.push(input);return true;}};
      const scope={client,projectId:'p1',writable:true,workspacePath:'/tmp/synthetic-retrieval',openSettings:()=>{}};
      session++;
      const render=projectId=>{
        const content=<Retained key={session}><WorkspaceScopeProvider value={{...scope,projectId}}><RagStudio literature={{...literature,projectId}}
          openInFilesView={path=>window.calls.opened.push({path})} onOpenInReader={target=>window.calls.opened.push(target)}/></WorkspaceScopeProvider></Retained>;
        flushSync(()=>root.render(options.strict?<React.StrictMode>{content}</React.StrictMode>:content));
      };
      window.switchRetrievalProject=render;
      window.setRetrievalWritable=value=>{scope.writable=value;render('p1');};
      window.unmountRetrieval=()=>flushSync(()=>root.render(null));
      render('p1');
    };
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedText=text;}}});
    window.mount();
  `, style:'html,body,#root{height:100%;margin:0}body{background:var(--bg);color:var(--ink)}'});
  await writeFile(join(directory,'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1100,height:760}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.getByTestId('rag-query').waitFor();
});
after(async()=>{
  try {await app?.close();} finally {if(directory)await rm(directory,{recursive:true,force:true});}
});

test('search field uses one focus ring around the full control, not an inner input outline', async()=>{
  const query=page.getByTestId('rag-query');
  await query.click();
  await expect(query).toBeFocused();
  const focusStyle=await query.evaluate(input=>{
    const field=input.closest('.rag-query-field');
    const inputStyle=getComputedStyle(input);
    const fieldStyle=getComputedStyle(field);
    return {
      inputOutline:inputStyle.outlineStyle,
      fieldOutline:fieldStyle.outlineStyle,
      fieldOutlineWidth:fieldStyle.outlineWidth,
      fieldOutlineOffset:fieldStyle.outlineOffset,
    };
  });
  assert.deepEqual(focusStyle,{
    inputOutline:'none',fieldOutline:'solid',fieldOutlineWidth:'2px',fieldOutlineOffset:'-2px',
  });
});

test('query is primary, management loads on demand and returning keeps search results and focus',async()=>{
  assert.deepEqual(await page.evaluate(()=>[window.calls.files,window.calls.jobs,window.calls.sourceJobs]),[0,0,0]);
  await expect(page.getByTestId('rag-index-panel')).toHaveCount(0);
  await page.getByTestId('rag-search-options').click();
  await page.getByRole('radio',{name:'关键词与语义融合'}).check();
  await page.getByTestId('rag-search-options').click();
  await page.getByTestId('rag-query').fill('attention energy');
  await page.getByTestId('rag-query').press('Enter');
  await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
  await expect(page.getByTestId('rag-hit-paper-hit').locator('.katex').first()).toBeVisible();
  assert.equal(await page.evaluate(()=>window.calls.search[0].rerank),'none');
  assert.equal(await page.evaluate(()=>window.calls.search[0].planning),'rules');
  assert.deepEqual(await page.evaluate(()=>window.calls.questions),[]);
  await expect(page.getByTestId('rag-availability')).toContainText('工作区文件可检索 2 个');
  await page.getByTestId('rag-index-toggle').click();
  await expect(page.getByRole('button',{name:'返回检索'})).toBeFocused();
  await page.waitForFunction(()=>window.calls.files===1&&window.calls.jobs===1&&window.calls.sourceJobs===1);
  await expect(page.getByTestId('rag-counts')).toContainText('2 个工作区文件，已索引 2');
  const diagnostics=page.getByTestId('rag-index-diagnostics');
  const diagnosticsPanel=page.getByTestId('rag-index-diagnostics-popover');
  await expect(diagnostics).toHaveAttribute('aria-expanded','false');
  await expect(diagnosticsPanel).toBeHidden();
  await diagnostics.focus();await page.keyboard.press('Enter');
  await expect(diagnosticsPanel.locator('dd').first()).toBeVisible();
  await expect(diagnosticsPanel.locator('dd')).toHaveText(['idle','7','2']);
  await page.keyboard.press('Escape');
  await expect(diagnostics).toBeFocused();
  await page.getByTestId('rag-scan').click();
  assert.deepEqual(await page.evaluate(()=>window.calls.controls),[{projectId:'p1',action:'scan',expectedRevision:7}]);
  await page.getByRole('button',{name:'返回检索'}).click();
  await expect(page.getByTestId('rag-query')).toHaveValue('attention energy');
  await expect(page.getByTestId('rag-query')).toBeFocused();
  await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
  assert.equal(await page.evaluate(()=>window.calls.search.length),1);
});

test('source actions preserve parse and locator identity and support both paper and file hits',async()=>{
  await expect(page.getByTestId('rag-hit-open-note-hit')).toHaveCount(0);
  await expect(page.getByTestId('rag-hit-note-hit')).toContainText('此来源暂无可定位原文');
  await page.getByTestId('rag-hit-open-paper-hit').click();
  await page.getByTestId('rag-hit-open-file-hit').click();
  const opened=await page.evaluate(()=>window.calls.opened);
  assert.deepEqual(await page.evaluate(()=>window.calls.selected),[],'reader navigation owns selection atomically');
  assert.equal(opened[0].parseId,'parse-one');
  assert.equal(opened[0].libraryItemId,'paper-one');
  assert.equal(opened[0].locator,'page:2');
  assert.match(opened[0].text,/energy relation/u);
  assert.deepEqual(opened[1],{path:'notes/experiment.md'});
  await page.getByTestId('rag-hit-copy-file-hit').click();
  assert.equal(await page.evaluate(()=>window.copiedText),'A concise observation.');
  await page.getByTestId('rag-hit-capture-file-hit').click();
  await page.getByTestId('rag-hit-save-file-hit').click();
  assert.deepEqual(await page.evaluate(()=>window.calls.evidence),['file-hit']);
  assert.equal(await page.evaluate(()=>window.calls.notes[0].sourceId),'file-hit');
});

test('pending question retrieval locks submission once and preserves its evidence and query',async()=>{
  const before=await page.evaluate(()=>window.calls.search.length);
  await page.evaluate(()=>{window.deferSearch=true;});
  await page.getByTestId('rag-query').press('Enter');
  await page.waitForFunction(before=>window.calls.search.length===before+1,before);
  await expect(page.getByTestId('rag-ask')).toBeDisabled();
  await expect(page.getByTestId('rag-search')).toBeDisabled();
  await expect(page.getByTestId('rag-results')).toHaveAttribute('aria-busy','true');
  await expect(page.getByTestId('rag-ask-status')).toContainText('检索');
  await page.getByTestId('rag-query').press('Enter');
  await page.getByTestId('rag-query').press('Enter');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(()=>window.calls.search.length),before+1);
  assert.deepEqual(await page.evaluate(()=>window.calls.questions),[]);
  await expect(page.getByTestId('rag-query')).toHaveValue('attention energy');
  await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
  await page.evaluate(id=>{window.releaseSearch(id);window.deferSearch=false;},before);
  await expect(page.getByTestId('rag-ask')).toBeEnabled();
  await expect(page.getByTestId('rag-search')).toBeEnabled();
  await expect(page.getByTestId('rag-results')).toHaveAttribute('aria-busy','false');
  await expect(page.getByTestId('rag-query')).toHaveValue('attention energy');
  await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(()=>window.calls.search.length),before+1);
  assert.deepEqual(await page.evaluate(()=>window.calls.questions),[]);
});

test('evidence directory follows keyboard selection, preserves the question and never assigns support', async () => {
  const sidebar = page.getByTestId('rag-evidence-sidebar');
  await expect(sidebar).toContainText('检索命中，支持关系待核验');
  const bounds = await sidebar.boundingBox();
  const results = await page.getByTestId('rag-results').boundingBox();
  assert.ok(bounds.x >= results.x + results.width - 1);
  assert.ok(bounds.width / (bounds.width + results.width) >= 0.29);
  await page.getByTestId('rag-evidence-file-hit').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rag-hit-file-hit')).toBeFocused();
  await expect(page.getByTestId('rag-evidence-file-hit')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('rag-query')).toHaveValue('attention energy');
  await page.setViewportSize({width: 420, height: 720});
  const toggle = sidebar.getByRole('button', {name: '证据目录（3 条）', exact: true});
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('rag-evidence-paper-hit')).toBeHidden();
  await toggle.click();
  await page.getByTestId('rag-evidence-paper-hit').click();
  await expect(page.getByTestId('rag-hit-paper-hit')).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({width: 1100, height: 760});
});

test('failed retrieval keeps the last evidence and its original query visible', async () => {
  await page.evaluate(() => {window.failSearch = true;});
  await page.getByTestId('rag-query').fill('a different question');
  await page.getByTestId('rag-ask').click();
  await expect(page.getByTestId('rag-search-error')).toContainText('Synthetic retrieval failure');
  await expect(page.getByTestId('rag-ask')).toBeEnabled();
  await expect(page.getByTestId('rag-query')).toHaveValue('a different question');
  await expect(page.getByTestId('rag-results')).toContainText('attention energy');
  await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
  await expect(page.getByTestId('rag-evidence-paper-hit')).toHaveAttribute('aria-current', 'true');
  assert.deepEqual(await page.evaluate(() => window.calls.questions), []);
  await page.evaluate(() => {window.failSearch = false;});
  await page.getByTestId('rag-query').fill('attention energy');
  await page.getByTestId('rag-search').click();
  await expect(page.getByTestId('rag-search-error')).toHaveCount(0);
});

test('hidden retrieval closes tool popovers while retaining query, selection, expansion, source details and scroll', async () => {
  await page.setViewportSize({width:1100,height:760});
  await page.getByTestId('rag-evidence-file-hit').click();
  await page.getByTestId('rag-hit-paper-hit').getByRole('button',{name:'展开原文',exact:true}).click();
  await page.getByTestId('rag-hit-paper-hit').locator('.rag-hit-ranking summary').click();
  await page.getByTestId('rag-result-details').click();
  await expect(page.getByTestId('rag-result-details-popover')).toBeVisible();
  const top=await page.getByTestId('rag-results').evaluate(node=>{node.scrollTop=160;return node.scrollTop;});
  assert.ok(top>0);
  const before=await page.evaluate(()=>window.calls.search.length);
  await page.evaluate(()=>window.setRetrievalActive(false));
  await expect(page.getByTestId('rag-hits')).toHaveCount(0);
  await expect(page.getByTestId('rag-evidence-file-hit')).toHaveCount(0);
  await page.getByTestId('outside-retrieval').focus();
  await page.evaluate(()=>window.setRetrievalActive(true));
  await expect(page.getByTestId('rag-hit-paper-hit').locator('.katex').first()).toBeVisible();
  await expect(page.getByTestId('rag-hit-paper-hit').getByRole('button',{name:'收起原文',exact:true})).toBeVisible();
  await expect(page.getByTestId('rag-evidence-file-hit')).toHaveAttribute('aria-current','true');
  await expect(page.getByTestId('rag-result-details')).toHaveAttribute('aria-expanded','false');
  await expect(page.getByTestId('rag-result-details-popover')).toBeHidden();
  await expect(page.getByTestId('rag-hit-paper-hit').locator('.rag-hit-ranking')).toHaveAttribute('open','');
  await expect.poll(()=>page.getByTestId('rag-results').evaluate(node=>node.scrollTop)).toBe(top);
  await expect(page.getByTestId('outside-retrieval')).toBeFocused();
  await expect(page.getByTestId('rag-query')).toHaveValue('attention energy');
  assert.equal(await page.evaluate(()=>window.calls.search.length),before);
  await page.getByTestId('rag-hit-paper-hit').getByRole('button',{name:'收起原文',exact:true}).click();
});

test('search results retain usable space in narrow and wide canvases with both themes',async()=>{
  const auditSource=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  await page.emulateMedia({reducedMotion:'reduce'});
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    for(const width of [1100,420]){
      await page.setViewportSize({width,height:720});
      await page.getByTestId('rag-query').click();
      const geometry=await page.evaluate(()=>{
        const results=document.querySelector('[data-testid="rag-results"]');
        const query=document.querySelector('[data-testid="rag-query"]');
        return {resultsHeight:results.clientHeight,resultsWidth:results.clientWidth,scrollWidth:results.scrollWidth,
          queryWidth:query.getBoundingClientRect().width,viewportWidth:document.documentElement.scrollWidth};
      });
      assert.ok(geometry.resultsHeight>420,`${theme}/${width}: results need useful vertical space`);
      assert.ok(geometry.queryWidth>200,`${theme}/${width}: query remains usable`);
      assert.ok(geometry.scrollWidth<=geometry.resultsWidth+1);
      assert.ok(geometry.viewportWidth<=width);
      await page.getByTestId('rag-hit-open-paper-hit').hover();
      let audit=await page.evaluate(`(${auditSource})({root:'body',viewport:true})`);
      assert.equal(audit.cut,0,`${theme}/${width}: hover clipping`);
      const expand=page.getByTestId('rag-hit-paper-hit').getByRole('button',{name:'展开原文'});
      await expand.click();
      const content=page.getByTestId('rag-hit-content-paper-hit');
      assert.equal(await content.evaluate(el=>el.scrollHeight<=el.clientHeight+1),true);
      audit=await page.evaluate(`(${auditSource})({root:'body',viewport:true})`);
      assert.equal(audit.cut,0,`${theme}/${width}: expanded clipping`);
      await page.getByTestId('rag-hit-paper-hit').getByRole('button',{name:'收起原文'}).click();
      if(process.env.ROC_UI_CAPTURE_DIR)await page.screenshot({path:join(process.env.ROC_UI_CAPTURE_DIR,`retrieval-${theme}-${width}.png`)});
    }
  }
  assert.deepEqual(errors,[]);
});

test('readonly retrieval retains source inspection and copy while hiding evidence, note and index writes',async()=>{
  await page.evaluate(()=>window.setRetrievalWritable(false));
  await expect(page.getByTestId('rag-readonly')).toHaveText('只读');
  await expect(page.getByTestId('rag-hit-capture-paper-hit')).toHaveCount(0);
  await expect(page.getByTestId('rag-hit-save-paper-hit')).toHaveCount(0);
  await page.getByTestId('rag-hit-copy-paper-hit').click();
  await expect.poll(()=>page.evaluate(()=>window.copiedText)).toContain('energy');
  await expect(page.getByTestId('rag-hit-open-paper-hit')).toBeEnabled();
  await page.getByTestId('rag-index-toggle').click();
  for(const id of ['rag-scan','rag-rebuild','rag-toggle-pause'])await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId('rag-counts')).toBeVisible();
  await page.getByRole('button',{name:'返回检索',exact:true}).click();
  await page.evaluate(()=>window.setRetrievalWritable(true));
});

test('empty results give a next step without exposing technical diagnostics by default',async()=>{
  await page.evaluate(()=>{window.emptyResults=true;});
  await page.getByTestId('rag-query').fill('no matching result');
  await page.getByTestId('rag-search').click();
  const empty = page.getByTestId('rag-no-hits');
  await expect(empty).toContainText('没有找到相关内容');
  await expect(page.getByTestId('rag-search-meta')).toBeHidden();
  await empty.getByRole('button',{name:'修改查询'}).click();
  await expect(page.getByTestId('rag-query')).toBeFocused();
  await page.getByTestId('rag-index-toggle').click();
  await expect(page.getByTestId('rag-index-panel')).toBeVisible();
  assert.deepEqual(errors,[]);
});


test('explicit question submissions retrieve reranked chunks without assistant handoff', async () => {
  await page.evaluate(() => window.mount());
  await page.setViewportSize({width:1100,height:760});
  const input = page.getByTestId('rag-query');
  const submit = page.getByTestId('rag-ask');
  await expect(submit).toHaveAttribute('aria-label', '提问');
  const queries = ['Compare attention methods and their energy measurements', 'Which experimental observations explain the energy relation?'];
  for (const [index, query] of queries.entries()) {
    await input.fill(query);
    if (index === 0) await input.press('Enter');
    else await submit.click();
    await expect(page.getByTestId('rag-results')).toContainText(query);
    await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
    await expect(submit).toBeEnabled();
    await expect(input).toHaveValue(query);
    assert.deepEqual(await page.evaluate(() => window.calls.questions), []);
    const calls = await page.evaluate(() => window.calls.search);
    assert.equal(calls.length, index + 1);
    assert.equal(calls[index].query, query);
    assert.equal(calls[index].rerank, 'semantic');
    assert.equal(calls[index].planning, 'rules');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.calls.search.length), index + 1);
    assert.deepEqual(await page.evaluate(() => window.calls.questions), []);
  }
});

test('unrelated assistant pending state and errors leave question and evidence retrieval usable', async () => {
  for (const assistant of [{pending:true,error:null}, {pending:false,error:'Synthetic assistant failure'}]) {
    await page.evaluate(assistant => {window.mount({assistant});window.deferSearch=true;}, assistant);
    const input = page.getByTestId('rag-query');
    const submit = page.getByTestId('rag-ask');
    const search = page.getByTestId('rag-search');
    const query = assistant.pending ? 'question during unrelated assistant activity' : 'question after unrelated assistant failure';
    await input.fill(query);
    await expect(submit).toBeEnabled();
    await expect(search).toBeEnabled();
    await expect(page.getByTestId('rag-ask-error')).toHaveCount(0);
    await expect(page.getByTestId('rag-ask-status')).not.toContainText('移交助手');
    if (assistant.pending) await submit.click();
    else await search.click();
    await page.waitForFunction(() => window.calls.search.length === 1);
    await expect(submit).toBeDisabled();
    await expect(search).toBeDisabled();
    await page.evaluate(() => window.releaseSearch(0));
    await expect(page.getByTestId('rag-results')).toContainText(query);
    await expect(page.getByTestId('rag-hit-paper-hit')).toBeVisible();
    await expect(input).toHaveValue(query);
    await expect(submit).toBeEnabled();
    await expect(search).toBeEnabled();
    await page.waitForTimeout(300);
    const calls = await page.evaluate(() => window.calls.search);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].rerank, 'semantic');
    assert.equal(calls[0].planning, 'rules');
    assert.deepEqual(await page.evaluate(() => window.calls.questions), []);
    await expect(page.getByTestId('rag-ask-error')).toHaveCount(0);
  }
});

test('scientific objects retain reader identity and never call legacy chunk capture',async()=>{
  await page.evaluate(()=>{window.mount();window.scientificResults=true;});
  await page.getByTestId('rag-query').fill('Equation 7');
  await page.getByTestId('rag-query').press('Enter');
  await expect(page.getByTestId('rag-hit-scientific-hit')).toBeVisible();
  await expect(page.getByTestId('rag-hit-capture-scientific-hit')).toBeDisabled();
  await page.getByTestId('rag-hit-open-scientific-hit').click();
  assert.deepEqual(await page.evaluate(()=>window.calls.opened[0]),{parseId:'original-parse',libraryItemId:null,locator:'page:3',text:'x = y'});
  assert.deepEqual(await page.evaluate(()=>window.calls.evidence),[]);
  assert.deepEqual(errors,[]);
});

test('typing debounces into one automatic retrieval without Enter or assistant handoff', async () => {
  await page.evaluate(() => window.mount());
  await page.setViewportSize({width:1100,height:760});
  const input = page.getByTestId('rag-query');
  await input.fill('first partial');
  await page.waitForTimeout(90);
  await input.fill('second partial');
  await page.waitForTimeout(90);
  await input.fill('final automatic query');
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => window.calls.search.length), 0);
  await page.waitForFunction(() => window.calls.search.length === 1);
  await expect(page.getByTestId('rag-results')).toContainText('final automatic query');
  assert.equal(await page.evaluate(() => window.calls.search[0].rerank), 'semantic');
  assert.equal(await page.evaluate(() => window.calls.search[0].planning), 'rules');
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.calls.search.length), 1);
});

test('slow retrieval retains only the latest queued query and suppresses stale results and failures', async () => {
  await page.evaluate(() => {window.mount();window.deferSearch=true;});
  const input = page.getByTestId('rag-query');
  await input.fill('slow A');
  await page.waitForFunction(() => window.calls.search.length === 1);
  await input.fill('obsolete B');
  await page.waitForTimeout(300);
  await input.fill('latest C');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.calls.search.length), 1);
  await page.evaluate(() => window.releaseSearch(0,{fail:true}));
  await page.waitForFunction(() => window.calls.search.length === 2);
  assert.deepEqual(await page.evaluate(() => window.calls.search.map(call => call.query)), ['slow A','latest C']);
  await expect(page.getByTestId('rag-search-error')).toHaveCount(0);
  await expect(page.getByTestId('rag-results')).not.toContainText('slow A');
  await page.evaluate(() => window.releaseSearch(1));
  await expect(page.getByTestId('rag-results')).toContainText('latest C');
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
});

test('editing a pending explicit question preserves prior evidence until the latest query completes', async () => {
  await page.evaluate(() => window.mount());
  const input = page.getByTestId('rag-query');
  await input.fill('prior completed evidence');
  await expect(page.getByTestId('rag-results')).toContainText('prior completed evidence');
  await page.evaluate(() => {window.deferSearch=true;});
  await input.fill('old explicit question');
  await input.press('Enter');
  await page.waitForFunction(() => window.calls.search.length === 2);
  await input.fill('new automatic evidence');
  await page.waitForTimeout(300);
  await page.evaluate(() => window.releaseSearch(1));
  await page.waitForFunction(() => window.calls.search.length === 3);
  assert.deepEqual(await page.evaluate(() => window.calls.search.map(call => call.query)),
    ['prior completed evidence','old explicit question','new automatic evidence']);
  await expect(input).toHaveValue('new automatic evidence');
  await expect(page.getByTestId('rag-results')).toContainText('prior completed evidence');
  await expect(page.getByTestId('rag-results')).not.toContainText('old explicit question');
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await page.evaluate(() => window.releaseSearch(2));
  await expect(page.getByTestId('rag-results')).toContainText('new automatic evidence');
  await expect(page.getByTestId('rag-ask')).toBeEnabled();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.calls.search.length), 3);
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
});

test('clearing invalidates late evidence and retyping the same completed query retrieves a fresh result', async () => {
  await page.evaluate(() => window.mount());
  const input = page.getByTestId('rag-query');
  await input.fill('same completed query');
  await expect(page.getByTestId('rag-results')).toContainText('same completed query');
  await input.fill('');
  await expect(page.getByTestId('rag-hit-paper-hit')).toHaveCount(0);
  await input.fill('same completed query');
  await page.waitForFunction(() => window.calls.search.length === 2);
  await expect(page.getByTestId('rag-results')).toContainText('same completed query');
  await page.evaluate(() => {window.deferSearch=true;});
  await input.fill('clear pending query');
  await page.waitForFunction(() => window.calls.search.length === 3);
  await input.fill('');
  await page.evaluate(() => window.releaseSearch(2));
  await page.waitForTimeout(300);
  await expect(page.getByTestId('rag-hit-paper-hit')).toHaveCount(0);
  await expect(page.getByTestId('rag-search-error')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
});

test('composition blocks auto retrieval and companion Enter, then searches the committed value once', async () => {
  await page.evaluate(() => window.mount());
  const input = page.getByTestId('rag-query');
  await input.dispatchEvent('compositionstart', {data:''});
  await input.fill('注意力');
  await page.waitForTimeout(320);
  assert.equal(await page.evaluate(() => window.calls.search.length), 0);
  await input.dispatchEvent('keydown', {key:'Enter',code:'Enter',keyCode:229,isComposing:true,bubbles:true,cancelable:true});
  await input.dispatchEvent('compositionend', {data:'注意力'});
  await input.press('Enter');
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await page.waitForFunction(() => window.calls.search.length === 1);
  await expect(page.getByTestId('rag-results')).toContainText('注意力');
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await page.evaluate(() => {window.deferSearch=true;});
  await input.fill('question before composition');
  await input.press('Enter');
  await page.waitForFunction(() => window.calls.search.length === 2);
  await input.dispatchEvent('compositionstart', {data:''});
  await input.fill('组合中的新查询');
  await page.waitForTimeout(320);
  await page.evaluate(() => window.releaseSearch(1,{fail:true}));
  await expect(page.getByTestId('rag-search-error')).toHaveCount(0);
  await expect(page.getByTestId('rag-results')).toContainText('注意力');
  assert.equal(await page.evaluate(() => window.calls.search.length), 2);
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await input.dispatchEvent('compositionend', {data:'组合中的新查询'});
  await input.press('Enter');
  await page.waitForFunction(() => window.calls.search.length === 3);
  await page.evaluate(() => window.releaseSearch(2));
  await expect(page.getByTestId('rag-results')).toContainText('组合中的新查询');
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
});

test('hidden and management views discard late explicit retrieval results, then resume the unfinished query', async () => {
  for (const mode of ['hidden','management']) {
    await page.evaluate(() => {window.mount();window.deferSearch=true;});
    await page.getByTestId('rag-query').fill('pending explicit question');
    await page.getByTestId('rag-query').press('Enter');
    await page.waitForFunction(() => window.calls.search.length === 1);
    if (mode === 'hidden') await page.evaluate(() => window.setRetrievalActive(false));
    else await page.getByTestId('rag-index-toggle').click();
    await page.evaluate(() => window.releaseSearch(0));
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.calls.questions.length), 0, mode);
    assert.equal(await page.evaluate(() => window.calls.search.length), 1, mode);
    if (mode === 'hidden') await page.evaluate(() => window.setRetrievalActive(true));
    else await page.getByRole('button',{name:'返回检索'}).click();
    await expect(page.getByTestId('rag-hit-paper-hit')).toHaveCount(0);
    await page.waitForFunction(() => window.calls.search.length === 2);
    await page.evaluate(() => window.releaseSearch(1));
    await expect(page.getByTestId('rag-results')).toContainText('pending explicit question');
    assert.equal(await page.evaluate(() => window.calls.questions.length), 0, mode);
  }
});

test('project changes and unmount discard pending retrieval and late search results', async () => {
  await page.evaluate(() => {window.mount();window.deferSearch=true;});
  await page.getByTestId('rag-query').fill('project one question');
  await page.getByTestId('rag-query').press('Enter');
  await page.waitForFunction(() => window.calls.search.length === 1);
  await page.evaluate(() => {window.switchRetrievalProject('p2');window.releaseSearch(0);});
  await expect(page.getByTestId('rag-query')).toHaveValue('');
  await page.waitForTimeout(300);
  await expect(page.getByTestId('rag-hit-paper-hit')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await page.getByTestId('rag-query').fill('project two question');
  await page.getByTestId('rag-query').press('Enter');
  await page.waitForFunction(() => window.calls.search.length === 2);
  assert.equal(await page.evaluate(() => window.calls.search[1].projectId), 'p2');
  await page.evaluate(() => {window.unmountRetrieval();window.releaseSearch(1);});
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.calls.questions.length), 0);
  await expect(page.getByTestId('rag-results')).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('StrictMode cleanup leaves one automatic search and explicit submission reuses its pending request', async () => {
  await page.evaluate(() => {window.mount({strict:true});window.deferSearch=true;});
  await page.getByTestId('rag-query').fill('strict query');
  await page.waitForFunction(() => window.calls.search.length === 1);
  await expect(page.getByTestId('rag-ask')).toBeDisabled();
  await page.getByTestId('rag-query').press('Enter');
  assert.equal(await page.evaluate(() => window.calls.search.length), 1);
  await page.evaluate(() => window.releaseSearch(0));
  await expect(page.getByTestId('rag-results')).toContainText('strict query');
  await expect(page.getByTestId('rag-ask')).toBeEnabled();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.calls.search.length), 1);
  assert.equal(await page.evaluate(() => window.calls.search[0].rerank), 'semantic');
  assert.equal(await page.evaluate(() => window.calls.search[0].planning), 'rules');
  assert.deepEqual(await page.evaluate(() => window.calls.questions), []);
  assert.deepEqual(errors, []);
});
