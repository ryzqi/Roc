import {chooseOption, choiceValue} from './fixtures/choose-option.mjs';
import {after, afterEach, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {unknownExperiment, createResearchFixture, loadResearchTestApi} from '../unit/fixtures/research-test-kit.mjs';
let directory,artifacts,captures,app,page,api,active,windowId;
const fixtures=[],errors=[],holds=[];
function deferred() {
  let release;
  const promise=new Promise(resolve=>{release=resolve;});
  const value={promise,release};holds.push(value);return value;
}
before(async()=>{
  api=await loadResearchTestApi();directory=mkdtempSync(join(tmpdir(),'roc-wiki-pages-'));
  artifacts=process.env.ROC_UI_AUDIT_DIR??join(directory,'audit');
  captures=process.env.ROC_UI_CAPTURE_DIR??join(directory,'captures');
  mkdirSync(artifacts,{recursive:true});mkdirSync(captures,{recursive:true});
  await buildViteRenderer({directory,script:`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {WikiWorkspace} from './src/renderer/literature/WikiWorkspace';
    import {requestNavigation} from './src/renderer/app/navigation-guard';
    const root=createRoot(document.getElementById('root'));
    const methods=['searchWiki','readWiki','createWiki','saveWiki','compileWiki','rollbackWiki','wikiHistory','wikiRevision',
      'listClaims','compareClaims','readWikiSection','resynthesizeWiki','retryWikiPaper','prepareWikiAssistant'];
    const client={api:{research:Object.fromEntries(methods.map(method=>[method,input=>{
      window.wikiCalls.push({method,input});return window.fromMain(method,input);
    }]))}};
    function Harness({projectId,snapshot,initialWritable}){
      const [writable,setWritable]=useState(initialWritable);
      window.setWikiWritable=value=>flushSync(()=>setWritable(value));
      return <WikiWorkspace client={client} projectId={projectId} snapshot={snapshot} writable={writable} claims={snapshot.claims}
        evidence={snapshot.sources.map(s=>s.evidence)} libraryItems={[]} onOpenClaim={()=>{}}
        onAskAssistant={prompt=>window.promptForAssistant=prompt}/>;
    }
    let generation=0;
    window.mount=(projectId,snapshot,writable=true)=>{window.wikiCalls=[];window.promptForAssistant=undefined;window.navigations=0;flushSync(()=>root.render(
      <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><Harness key={++generation}
      projectId={projectId} snapshot={snapshot} initialWritable={writable}/></LazyMotion></MotionConfig>));};
    window.navigateAway=()=>requestNavigation({page:'research',projectId:'another-project',view:'literature',
      tool:null,openFile:null,assistantOpen:false,newProject:false},()=>{window.navigations++;
        flushSync(()=>root.render(null));});
    window.hideWiki=hidden=>document.getElementById('root').hidden=hidden;
  `,style:'body{margin:0;background:var(--surface-base);color:var(--ink-primary)}#root{height:100vh;display:flex;flex-direction:column}'});
  writeFileSync(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1100,height:800}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});page=await app.firstWindow();page.setDefaultTimeout(7000);
  await page.setViewportSize({width:1100,height:800});
  page.on('pageerror',error=>errors.push(error.message));windowId=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.id);
  await page.exposeFunction('fromMain',async(method,input)=>{
    const f=active;
    if(f.holdMethod===method)await f.hold.promise;
    if(f.failMethod===method){f.failMethod=null;return {ok:false,error:{code:'synthetic_write_failure',message:'Wiki 写入失败注入'}};}
    return f.bridge.invoke(`research.${method}`,[input],windowId);
  });
  await page.waitForFunction(()=>typeof window.mount==='function');
});
afterEach(async context=>{
  for(const hold of holds)hold.release();
  if(page&&!page.isClosed()){
    await page.evaluate(()=>window.hideWiki(false));
    writeFileSync(join(artifacts,`${context.name.replace(/[^a-z0-9]+/gi,'-').slice(0,100)}.txt`),await page.locator('body').ariaSnapshot());
  }
});
after(async()=>{try{for(const hold of holds)hold.release();if(page&&!page.isClosed())await page.evaluate(()=>window.mount(null,{claims:[],sources:[],relations:[],papers:[]}));await app?.close();}finally{for(const f of fixtures){await f.repository.wiki.shutdown();f.close();}api?.dispose();if(directory)rmSync(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
async function scene() {
  const f=createResearchFixture(api,'reading');fixtures.push(f);active=f;
  f.repository.knowledge.upsertFromSource({id:'source',projectId:f.project.id,sourceType:'experiment',sourceId:'source',title:'Synthetic original source',
    content:'Original exact synthetic evidence.',chunks:[{content:'Original exact synthetic evidence.',locator:'results.csv:row:1'}],embeddingPolicy:'none'});
  f.evidence=f.repository.evidence.capture({projectId:f.project.id,chunkId:'source:chunk:0'});
  const registry=new api.CapabilityRegistry();for(const c of api.researchWikiCapabilities)registry.declare('research',c);
  for(const c of api.researchEvidenceCapabilities)registry.declare('research',c);
  api.registerResearchWikiCapabilities({pluginId:'research',capabilities:registry},f.repository.wiki,f.repository.paperCards);
  api.registerResearchEvidenceCapabilities({pluginId:'research',capabilities:registry},f.repository.evidence);
  f.bridge=api.createPluginCapabilityAdapter({invokeCapability:(...args)=>registry.invoke(...args)});
  f.repository.wiki.start();await f.repository.wiki.idle();
  await page.evaluate(({projectId,snapshot})=>window.mount(projectId,snapshot),{projectId:f.project.id,snapshot:f.repository.evidence.wikiSnapshot(f.project.id)});
  await page.getByTestId('wiki-page-row').waitFor();return f;
}
test('Wiki page actions align across button types, densities, wrapping and loading states',async()=>{
  const f=await scene();
  const roles=['problem','contribution','method','experimental_setup','results','limitations'];
  f.repository.paperCards.start(async(_title,blocks)=>({sections:roles.map(role=>({
    role,body:`Derived ${role}.`,chunkIds:[blocks[0].source.chunkId]
  }))}));
  try{
    const input={id:'alignment-paper',projectId:f.project.id,sourceType:'file',sourceId:'alignment.pdf',title:'Toolbar alignment paper',
      content:'Original alignment result.',chunks:[{content:'Original alignment result.',locator:'PDF page 1',
        semantic:{paperId:'alignment-paper',parseId:'alignment-parse',sourceHash:'a'.repeat(64),blockId:'original-page',
          sectionPath:['Results'],semanticRole:'results',blockKind:'paragraph',relatedBlockIds:[]}}],embeddingPolicy:'none'};
    f.repository.knowledge.upsertFromSource(input,{fileId:'alignment-file',parseId:'alignment-parse',sourceHash:'a'.repeat(64)});
    f.repository.queueKnowledgeFromSource(input);f.repository.flushKnowledgeFromSource();
    await f.repository.paperCards.idle();await f.repository.wiki.idle();
    await page.evaluate(({projectId,snapshot})=>window.mount(projectId,snapshot),
      {projectId:f.project.id,snapshot:f.repository.evidence.wikiSnapshot(f.project.id)});
    await page.getByTestId('wiki-page-row').filter({hasText:'Toolbar alignment paper'}).click();
    const actions=page.getByTestId('wiki-page-detail').locator('.knowledge-page-actions');
    const labels=['刷新页面','重新编译','重新生成论文卡片','修订历史','查看诊断信息','交给助手综合'];
    for(const label of labels)await actions.getByRole('button',{name:label,exact:true}).waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    const measure=()=>actions.evaluate(element=>{
      const bounds=element.getBoundingClientRect();
      return {left:bounds.left,right:bounds.right,top:bounds.top,
        expectedHeight:Number.parseFloat(getComputedStyle(element).getPropertyValue('--control-height-compact')),
        buttons:[...element.querySelectorAll('button')].map(button=>{
          const rect=button.getBoundingClientRect();
          return {label:button.getAttribute('aria-label')??button.textContent,
            left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,height:rect.height};
        })};
    });
    const assertAligned=async context=>{
      const layout=await measure();
      const message=JSON.stringify({context,...layout});
      for(const button of layout.buttons){
        assert.ok(Math.abs(button.height-layout.expectedHeight)<=1,message);
        assert.ok(button.left>=layout.left-1&&button.right<=layout.right+1,message);
        // Buttons sharing a visual row must share both edges, including nested controls.
        for(const peer of layout.buttons){
          if(Math.min(button.bottom,peer.bottom)-Math.max(button.top,peer.top)>1){
            assert.ok(Math.abs(button.top-peer.top)<=1,message);
            assert.ok(Math.abs(button.bottom-peer.bottom)<=1,message);
          }
        }
      }
      const tops=[...new Set(layout.buttons.map(button=>button.top))].sort((a,b)=>a-b);
      assert.ok(Math.abs(tops[0]-layout.top)<=1,message);
      for(let i=1;i<tops.length;i++)assert.ok(Math.abs(tops[i]-tops[i-1]-layout.expectedHeight-8)<=1,message);
      assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false,message);
      return layout;
    };
    for(const density of ['compact','comfortable'])for(const theme of ['light','dark']){
      await page.evaluate(({density,theme})=>{
        document.documentElement.dataset.density=density;document.documentElement.dataset.theme=theme;
      },{density,theme});
      for(const width of [1440,1100,800,560,380]){
        await page.setViewportSize({width,height:800});
        const layout=await assertAligned({density,theme,width});
        assert.deepEqual(layout.buttons.map(button=>button.label),labels);
        if(width===1440)assert.equal(new Set(layout.buttons.map(button=>button.top)).size,1,JSON.stringify({density,theme,width,layout}));
        if(width===380)assert.ok(new Set(layout.buttons.map(button=>button.top)).size>1);
        await actions.screenshot({path:join(captures,`actions-${theme}-${density}-${width}.png`)});
      }
    }
    for(const method of ['readWiki','compileWiki','retryWikiPaper']){
      f.holdMethod=method;f.hold=deferred();
      const label=labels[['readWiki','compileWiki','retryWikiPaper'].indexOf(method)];
      const button=actions.getByRole('button',{name:label,exact:true});
      await button.click();await expect(button).toHaveAttribute('aria-busy','true');
      await expect(button).toBeDisabled();
      await assertAligned({method,state:'loading'});
      f.holdMethod=null;f.hold.release();
      await expect(button).not.toHaveAttribute('aria-busy','true');
      await f.repository.paperCards.idle();await f.repository.wiki.idle();
    }
    await page.evaluate(()=>window.setWikiWritable(false));
    await assertAligned({state:'readonly'});
    assert.deepEqual((await measure()).buttons.map(button=>button.label),['刷新页面','修订历史','查看诊断信息']);
  }finally{
    for(const hold of holds)hold.release();
    await f.repository.paperCards.shutdown();
    await page.evaluate(()=>{document.documentElement.dataset.density='compact';document.documentElement.dataset.theme='light';});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:1100,height:800});
  }
});
test('real Electron/IPC: capture → create theme → edit human section → invalidate → compile → inspect history and rollback',async()=>{
  const f=await scene();
  await page.getByRole('button',{name:'新建主题页',exact:true}).focus();await page.keyboard.press('Enter');
  await page.getByLabel('页面标题',{exact:true}).fill('跨文献比较草稿');await page.getByRole('button',{name:'更改模板',exact:true}).click();await page.getByRole('radio',{name:'比较',exact:true}).click();await page.keyboard.press('Escape');
  await page.getByTestId('wiki-create').getByRole('checkbox').first().check();await page.getByRole('button',{name:'创建草稿',exact:true}).click();
  const detail=page.getByTestId('wiki-page-detail');await detail.getByText('跨文献比较草稿',{exact:true}).waitFor();
  await detail.getByRole('button',{name:'刷新页面',exact:true}).click();await detail.getByTestId('wiki-section-body').waitFor();
  await expect(detail.getByText(/原始证据：Synthetic original source/)).toBeVisible();
  await detail.getByRole('button',{name:'原文摘录与校验'}).click();
  const excerpt = page.getByRole('dialog',{name:'原文摘录与校验'}).locator('blockquote');
  await expect(excerpt).toBeVisible();
  assert.match(await excerpt.innerText(),/Original exact synthetic evidence/);
  await page.keyboard.press('Escape');
  await detail.getByRole('button',{name:'编辑章节',exact:true}).click();
  await page.getByLabel('章节正文',{exact:true}).fill('人工维护的比较，仍需科学审核。');
  assert.equal(await page.getByRole('button',{name:'主张与证据',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:'保存人工章节',exact:true}).click();await detail.getByText('人工维护',{exact:true}).waitFor();
  assert.equal(await detail.getByText('自动编译保留',{exact:true}).count(),0);
  const topic=(await f.repository.wiki.search(f.project.id)).pages.find(p=>p.kind==='comparison');
  assert.equal(f.repository.wiki.read(f.project.id,topic.id).current.reason,'human');
  await detail.getByRole('button',{name:'交给助手综合',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.promptForAssistant)).toMatch(/综合主题草稿/);
  assert.doesNotMatch(await page.evaluate(()=>window.promptForAssistant),/research_(?:wiki|search_scientific|read_scientific|validate_scientific)_[a-z_]+/);
  f.repository.evidence.invalidateEvidence(f.evidence.id,f.project.id);
  f.repository.wiki.wake();await f.repository.wiki.idle();await detail.getByRole('button',{name:'刷新页面',exact:true}).click();
  await detail.getByTestId('wiki-page-lint').getByText(/原始证据已失效/).waitFor();
  assert.match(await detail.getByTestId('wiki-section-body').innerText(),/人工维护的比较/);
  await detail.getByRole('button',{name:'修订历史',exact:true}).click();
  const revision = page.getByTestId('wiki-history').getByRole('button',{name:'r1 来源编译',exact:true});
  await revision.click();
  assert.equal(await revision.getAttribute('aria-pressed'),'true');
  await page.getByTestId('wiki-history-content').getByText('Original exact synthetic evidence.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'恢复 r1 为新修订',exact:true}).click();
  const status = detail.getByTestId('wiki-page-status');
  await status.getByText('历史恢复',{exact:true}).waitFor();
  assert.match(await status.innerText(),/比较\s+草稿\s+已编译\s+历史恢复/);
  assert.doesNotMatch(await status.innerText(),/r\d+/);
  const diagnostics=page.getByTestId('wiki-page-diagnostics');
  const revisionText=diagnostics.getByText(`草稿修订 r${f.repository.wiki.read(f.project.id,topic.id).page.revision}`,{exact:true});
  await expect(detail.getByTestId('wiki-page-diagnostics-toggle')).toHaveAttribute('aria-expanded','false');
  assert.equal(await revisionText.isVisible(),false);
  await detail.getByTestId('wiki-page-diagnostics-toggle').focus();await page.keyboard.press('Enter');
  await revisionText.waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await expect(detail.getByTestId('wiki-page-diagnostics-toggle')).toBeFocused();
  assert.match(await detail.getByTestId('wiki-page-lint').innerText(),/失效/);
  assert.equal(f.repository.wiki.read(f.project.id,topic.id).current.reason,'rollback');
  const search = page.getByLabel('搜索持久页面');
  await search.fill('跨文献比较');
  await page.waitForFunction(()=>window.wikiCalls.some(call=>call.method==='searchWiki'&&call.input.query==='跨文献比较'));
  await page.getByText('没有命中。可尝试原始文献检索。',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('wiki-page-row').count(),0,'Rolling back cannot make stale source prose searchable');
  await search.fill('');
  await page.getByTestId('wiki-page-row').filter({hasText:'跨文献比较草稿'}).waitFor();
  const artifact=f.repository.createArtifact({projectId:f.project.id,stage:'reading',kind:'reading_notes',title:'Conditions',path:null});
  const experiment={...unknownExperiment,method:'Method A',dataset:'Dataset X',metric:'F1',value:91.2,unit:'percent',
    baseline:'Baseline A',conditions:'Full training set',finding:'improves'};
  f.repository.knowledge.upsertFromSource({id:'comparison-original',projectId:f.project.id,sourceType:'experiment',sourceId:'comparison-original',
    title:'Comparison original',content:'Current original comparison.',chunks:[{content:'Current original comparison.',locator:'row:1'}],embeddingPolicy:'none'});
  const current=f.repository.evidence.capture({projectId:f.project.id,chunkId:'comparison-original:chunk:0'});
  const left=f.repository.evidence.createClaim({projectId:f.project.id,artifactId:artifact.id,subjectType:'claim',content:'Paper A',
    status:'hypothesis',evidenceIds:[current.id],experiment});
  const right=f.repository.evidence.createClaim({projectId:f.project.id,artifactId:artifact.id,subjectType:'claim',content:'Paper B',
    status:'hypothesis',evidenceIds:[current.id],experiment:{...experiment,dataset:'Dataset Y'}});
  const comparison=page.getByTestId('wiki-claim-comparison');
  await comparison.locator('summary').click();
  await chooseOption(comparison.getByLabel('主张 A',{exact:true}), left.id);
  await chooseOption(comparison.getByLabel('主张 B',{exact:true}), right.id);
  await comparison.getByRole('button',{name:'比较条件',exact:true}).click();
  await comparison.getByRole('status').getByText(/条件差异/).waitFor();
  assert.match(await comparison.innerText(),/Dataset X/);
  assert.match(await comparison.innerText(),/Dataset Y/);
  assert.equal(f.db.prepare("SELECT COUNT(*) FROM research_evidence_relations WHERE status='confirmed'").pluck().get(),0);
  await page.getByTestId('wiki-page-row').filter({hasText:'跨文献比较草稿'}).click();
  const auditSource=readFileSync('scripts/ui-audit/clip-audit.js','utf8');
  for(const theme of ['light','dark'])for(const width of [380,560,800,1100]){
    await page.setViewportSize({width,height:800});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    const audit=await page.evaluate(`(${auditSource})({root:'body',viewport:true})`);writeFileSync(join(artifacts,`pages-${theme}-${width}.json`),JSON.stringify(audit));
    assert.equal(audit.cut,0);assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
    await page.screenshot({path:join(captures,`pages-${theme}-${width}.png`)});
  }
});
test('routine audit notes stay out of reading while source problems remain accessible and deduplicated',async()=>{
  const f=await scene();
  let value=f.repository.wiki.read(f.project.id,(await f.repository.wiki.search(f.project.id)).pages[0].id);
  for(const [id,evidenceIds] of [['note-one',[]],['note-two',[]],['shared-source',[f.evidence.id]]]){
    value=api.withResearchHumanContext({capability:'research.wiki.save',projectId:f.project.id,windowId},()=>
      f.repository.wiki.save({projectId:f.project.id,pageId:value.page.id,expectedRevision:value.page.revision,
        expectedBasisDigest:value.basisDigest,section:{id,title:id,body:'Reading content stays visible.',evidenceIds,claimIds:[],links:[]}},'human'));
  }
  assert.equal(value.lint.filter(issue=>issue.code==='uncited').length,2);
  assert.equal(value.lint.some(issue=>issue.code==='isolated'),true);
  await page.getByTestId('wiki-page-row').click();
  const detail=page.getByTestId('wiki-page-detail');
  await detail.getByRole('heading',{name:'note-two',exact:true}).waitFor();
  assert.equal(await detail.getByTestId('wiki-page-lint').count(),0);
  assert.doesNotMatch(await detail.innerText(),/不能据此确认科学支持|此页尚无到其他 Wiki|不代表语义或科学支持审核|自动编译保留|待核查/);
  f.repository.evidence.invalidateEvidence(f.evidence.id,f.project.id);
  await detail.getByRole('button',{name:'刷新页面',exact:true}).click();
  const checks=detail.getByTestId('wiki-page-lint');
  await checks.getByRole('heading',{name:/来源待处理/}).waitFor();
  assert.equal(await checks.locator('li').first().isVisible(),true);
  await detail.getByText('依据已改变，待更新',{exact:true}).first().waitFor();
  await checks.getByText(/原始证据已失效/).waitFor();
  const messages=await checks.locator('li').allTextContents();
  assert.equal(messages.length,new Set(messages).size);
  assert.doesNotMatch(messages.join('\n'),/不能据此确认科学支持|此页尚无到其他 Wiki/);
  await detail.getByRole('button',{name:'刷新页面',exact:true}).click();
  await detail.getByRole('button',{name:'刷新页面',exact:true}).waitFor();
});
test('Wiki assistant handoff rejects stale revisions and foreign pages before seeding or writes',async()=>{
  const f=await scene();
  const value=f.repository.wiki.read(f.project.id,(await f.repository.wiki.search(f.project.id)).pages[0].id);
  const foreignWorkspace=join(directory,'foreign-workspace');mkdirSync(foreignWorkspace,{recursive:true});
  const foreign=f.repository.createProject({title:'其他有效项目',description:'跨项目拒绝验证',workspacePath:foreignWorkspace});
  for(const input of [{projectId:f.project.id,pageId:value.page.id,expectedRevision:value.page.revision+1,action:'read_evidence'},
    {projectId:foreign.id,pageId:value.page.id,expectedRevision:value.page.revision,action:'read_evidence'}]){
    const result=await f.bridge.invoke('research.prepareWikiAssistant',[input],windowId);
    assert.equal(result.ok,false);
    assert.match(result.error.code,/wiki_(revision_conflict|page_not_found)/);
  }
  await page.getByTestId('wiki-page-row').click();
  f.holdMethod='prepareWikiAssistant';f.hold=deferred();
  const button=page.getByRole('button',{name:'核对写作依据',exact:true});
  await button.click();await expect(button).toBeDisabled();
  assert.equal((await page.evaluate(()=>window.wikiCalls)).filter(call=>call.method==='prepareWikiAssistant').length,1);
  f.failMethod='prepareWikiAssistant';f.hold.release();
  await expect(page.getByRole('alert')).toContainText('Wiki 写入失败注入');
  assert.equal(await page.evaluate(()=>window.promptForAssistant),undefined);
  f.holdMethod=null;
  await button.click();await expect.poll(()=>page.evaluate(()=>window.promptForAssistant)).toMatch(/不修改 Wiki、稿件或审核状态/);
});

test('writing guide navigates incomplete sections across pagination and hands off original-evidence checks without writes',async()=>{
  const f=await scene();
  let value=f.repository.wiki.read(f.project.id,(await f.repository.wiki.search(f.project.id)).pages[0].id);
  for(let index=1;index<=11;index++){
    value=api.withResearchHumanContext({capability:'research.wiki.save',projectId:f.project.id,windowId},()=>
      f.repository.wiki.save({projectId:f.project.id,pageId:value.page.id,expectedRevision:value.page.revision,
        expectedBasisDigest:value.basisDigest,section:{id:`writing-note-${index}`,title:`写作笔记 ${index}`,
          body:`Uncited synthesis ${index}.`,evidenceIds:[],claimIds:[],links:[]}},'human'));
  }
  await page.getByTestId('wiki-page-row').click();
  const detail=page.getByTestId('wiki-page-detail'),guide=detail.getByTestId('wiki-writing-guide');
  await guide.getByText('待补全依据：11 节',{exact:true}).waitFor();
  assert.equal(await detail.getByRole('heading',{name:'写作笔记 11',exact:true}).count(),0);
  await guide.locator('summary').click();
  await guide.getByRole('button',{name:'写作笔记 11：未绑定原始证据',exact:true}).click();
  await expect(detail.getByRole('heading',{name:'写作笔记 11',exact:true})).toBeFocused();
  await expect(detail.getByRole('button',{name:'前 10 节',exact:true})).toBeEnabled();
  await page.evaluate(()=>window.setWikiWritable(false));
  await guide.getByRole('button',{name:'核对写作依据',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.promptForAssistant)).toMatch(/不修改 Wiki、稿件或审核状态/);
  const prompt=await page.evaluate(()=>window.promptForAssistant);
  assert.doesNotMatch(prompt,/research_(?:wiki|search_scientific|read_scientific|validate_scientific)_[a-z_]+/);
  const handoff=(await page.evaluate(()=>window.wikiCalls)).find(call=>call.method==='prepareWikiAssistant');
  assert.deepEqual(handoff.input,{projectId:f.project.id,pageId:value.page.id,expectedRevision:value.page.revision,action:'read_evidence'});
  assert.match(prompt,/不修改 Wiki、稿件或审核状态/);assert.match(prompt,/不作为可引用的原始证据/);
  assert.match(prompt,/不要只搜索 Wiki 已列出的论文/);
  for(const literal of [JSON.stringify(f.project.id),JSON.stringify(value.page.id),`"expectedRevision":${value.page.revision}`,
    `"expectedBasisDigest":${JSON.stringify(value.basisDigest)}`])assert.ok(prompt.includes(literal),literal);
  assert.equal((await page.evaluate(()=>window.wikiCalls)).filter(call=>
    ['saveWiki','compileWiki','rollbackWiki','resynthesizeWiki','retryWikiPaper'].includes(call.method)).length,0);
  for(const width of [380,1100]){
    await page.setViewportSize({width,height:800});
    assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
    if(process.env.ROC_UI_CAPTURE_DIR)await page.screenshot({path:join(captures,`writing-guide-${width}.png`)});
  }
  f.holdMethod='readWiki';f.hold=deferred();
  // The normal polling read also retires the handoff until the page is current again.
  await expect(guide.getByRole('button',{name:'核对写作依据',exact:true})).toBeDisabled();
  f.holdMethod=null;f.hold.release();
  await expect(guide.getByRole('button',{name:'核对写作依据',exact:true})).toBeEnabled();
});
test('layer and template filters query real persisted pages and template creation retains draft protection',async()=>{
  const f=await scene();
  await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:/^L1 /}).click();
  await page.waitForFunction(()=>window.wikiCalls.some(call=>call.method==='searchWiki'&&call.input.layers?.[0]==='L1'));
  await page.getByTestId('wiki-page-row').getByText('L1',{exact:true}).waitFor();
  await page.getByRole('button',{name:'新建主题页',exact:true}).click();
  await page.getByRole('button',{name:'更改模板',exact:true}).click();
  const template=page.getByLabel('页面模板',{exact:true});
  assert.equal(await template.getAttribute('data-value'),'research_synthesis');
  await template.click();
  assert.deepEqual(await page.getByRole('option').evaluateAll(options=>options.map(option=>option.dataset.value)),
    ['concept','method','equation','algorithm','dataset','metric','protocol','research_synthesis']);
  await page.getByRole('option',{name:'方法',exact:true}).click();
  await page.keyboard.press('Escape');
  assert.equal(await unloadPrevented(),true,'A template-only draft must be protected');
  assert.equal(await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio').evaluateAll(nodes=>nodes.every(node=>node.disabled)),true);
  assert.equal(await page.getByLabel('筛选页面模板',{exact:true}).isDisabled(),true);
  await page.getByLabel('页面标题',{exact:true}).fill('方法模板回归');
  await page.getByTestId('wiki-create').getByRole('checkbox').first().check();
  await page.getByRole('button',{name:'创建草稿',exact:true}).click();
  await page.getByTestId('wiki-page-detail').getByRole('heading',{name:'方法模板回归',exact:true}).waitFor();
  const created=(await f.repository.wiki.search(f.project.id,'',0,{templates:['method']})).pages[0];
  assert.equal(created.layer,'L2');assert.equal(created.template,'method');
  assert.equal(await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:'全部层级',exact:true}).getAttribute('aria-checked'),'true');
  const calls=await page.evaluate(()=>window.wikiCalls);
  assert.equal(calls.find(call=>call.method==='createWiki').input.template,'method');
  await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:/^L2 /}).click();
  await page.getByLabel('筛选页面模板',{exact:true}).click();await page.getByRole('option',{name:'方法',exact:true}).click();
  await page.getByLabel('搜索持久页面',{exact:true}).fill('方法模板');
  await page.waitForFunction(()=>window.wikiCalls.some(call=>call.method==='searchWiki'&&call.input.query==='方法模板'&&
    call.input.layers?.[0]==='L2'&&call.input.templates?.[0]==='method'&&call.input.offset===0));
  await page.getByTestId('wiki-page-row').filter({hasText:'方法模板回归'}).waitFor();
  assert.equal(await page.getByTestId('wiki-page-row').count(),1);
  await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:/^L3 /}).click();
  await page.getByText('没有符合筛选条件的页面。',{exact:true}).waitFor();
  await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:/^L2 /}).click();
  await page.getByTestId('wiki-page-row').filter({hasText:'方法模板回归'}).waitFor();
  const auditSource=readFileSync('scripts/ui-audit/clip-audit.js','utf8');
  for(const theme of ['light','dark']){
    await page.setViewportSize({width:380,height:800});
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await page.mouse.move(0, 0);
    for (const control of [page.getByRole('radiogroup',{name:'筛选知识层级'}).getByRole('radio',{checked:true}),
      page.getByLabel('筛选页面模板',{exact:true})]) {
      await expect(control).toBeVisible();
      await expect.poll(() => control.evaluate(node=>{
        const context=document.createElement('canvas').getContext('2d');
        const luminance=()=>{
          const [r,g,b]=Array.from(context.getImageData(0,0,1,1).data).slice(0,3).map(value=>{
            const srgb=value/255;return srgb<=0.04045?srgb/12.92:((srgb+0.055)/1.055)**2.4;
          });return .2126*r+.7152*g+.0722*b;
        };
        const stack=[];
        for(let element=node;element;element=element.parentElement)stack.unshift(element);
        for(const element of stack){
          context.fillStyle=getComputedStyle(element).backgroundColor;context.fillRect(0,0,1,1);
        }
        const backdrop=luminance();
        context.fillStyle=getComputedStyle(node).color;context.fillRect(0,0,1,1);
        const ink=luminance();
        return (Math.max(ink,backdrop)+.05)/(Math.min(ink,backdrop)+.05);
      }), {message: `${theme} filter text contrast on ${await control.getAttribute('aria-label') || await control.textContent()}`}).toBeGreaterThanOrEqual(4.5);
      await expect(control).toHaveCSS('background-image','none');
    }
    const audit=await page.evaluate(`(${auditSource})({root:'body',viewport:true})`);
    assert.equal(audit.cut,0);assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
    await page.keyboard.press('Tab');
    await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:/^L2 /}).focus();
    assert.equal(await page.getByRole('radiogroup',{name:'筛选知识层级',exact:true}).getByRole('radio',{name:/^L2 /}).evaluate(node=>getComputedStyle(node).outlineStyle),'solid');
    await page.screenshot({path:join(captures,`templates-${theme}-380.png`)});
  }
  await page.setViewportSize({width:1100,height:800});
  await page.evaluate(()=>document.documentElement.dataset.theme='light');
});
test('stale edits retain typed text and expose conflict; read-only and no-project views cannot mutate',async()=>{
  const f=await scene();await page.getByTestId('wiki-page-row').click();const detail=page.getByTestId('wiki-page-detail');
  await detail.getByRole('button',{name:'编辑章节',exact:true}).click();await page.getByLabel('章节正文',{exact:true}).fill('Unsaved human work');
  f.repository.evidence.invalidateEvidence(f.evidence.id,f.project.id);
  await page.getByRole('button',{name:'保存人工章节',exact:true}).click();
  await page.getByRole('alert').getByText(/依据已改变|页面已更新/).waitFor();assert.equal(await page.getByLabel('章节正文',{exact:true}).inputValue(),'Unsaved human work');
  await page.getByRole('button',{name:'取消编辑',exact:true}).click();
  await page.getByTestId('literature-editor-discard').getByRole('button',{name:'放弃录入并继续',exact:true}).click();
  await page.getByTestId('literature-editor-discard').waitFor({state:'detached'});
  await page.evaluate(({projectId,snapshot})=>window.mount(projectId,snapshot,false),{projectId:f.project.id,snapshot:f.repository.evidence.wikiSnapshot(f.project.id)});
  await expect(page.getByRole('button',{name:'新建主题页',exact:true})).toHaveCount(0);
  await expect(page.getByTestId('wiki-readonly')).toHaveCount(1);
  await page.getByTestId('wiki-page-row').click();await expect(page.getByRole('button',{name:'编辑章节',exact:true})).toHaveCount(0);
  for(const name of ['重新编译','重新生成论文卡片','交给助手综合','更新此助手章节','用新论文更新此节'])
    await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'修订历史',exact:true})).toBeEnabled();
  await expect(page.getByRole('button',{name:'刷新页面',exact:true})).toBeEnabled();
  await page.evaluate(()=>window.mount(null,{claims:[],sources:[],relations:[],papers:[]}));await page.getByText('选择研究项目以维护持久 Wiki 页面。',{exact:true}).waitFor();
});

async function openEditor(kind) {
  const f=await scene();
  if(kind==='create'){
    await page.getByRole('button',{name:'新建主题页',exact:true}).click();
    await page.getByLabel('页面标题',{exact:true}).fill('尚未提交的主题');
    await page.getByTestId('wiki-create').getByRole('checkbox').first().check();
    return {fixture:f, form:'wiki-create',field:'页面标题',value:'尚未提交的主题',method:'createWiki',cancel:'取消'};
  }
  await page.getByTestId('wiki-page-row').click();
  await page.getByRole('button',{name:'编辑章节',exact:true}).click();
  await page.getByLabel('章节正文',{exact:true}).fill('尚未保存的人工章节');
  return {fixture:f,form:'wiki-section-editor',field:'章节正文',value:'尚未保存的人工章节',method:'saveWiki',cancel:'取消编辑'};
}
async function unloadPrevented() {
  return page.evaluate(()=>{
    const event=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(event);return event.defaultPrevented;
  });
}
const discard=()=>page.getByTestId('literature-editor-discard');
for(const kind of ['create','section']){
  test(`Wiki ${kind} retains its exact draft and hides submission when permission becomes readonly`,async()=>{
    const editor=await openEditor(kind);
    const submitName=kind==='create'?'创建草稿':'保存人工章节';
    const input=page.getByLabel(editor.field,{exact:true});
    await page.evaluate(()=>window.setWikiWritable(false));
    await expect(input).toHaveValue(editor.value);
    await expect(input).toHaveAttribute('readonly','');
    await expect(input).toBeEnabled();
    await expect(page.getByTestId('wiki-readonly')).toHaveCount(1);
    await expect(page.getByRole('button',{name:'新建主题页',exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:submitName,exact:true})).toHaveCount(0);
    await expect(page.getByRole('button',{name:editor.cancel,exact:true})).toBeEnabled();
    if(kind==='create'){
      await expect(page.getByRole('button',{name:'更改模板',exact:true})).toHaveCount(0);
      await expect(page.getByTestId(editor.form).getByRole('checkbox').first()).toBeChecked();
      await expect(page.getByRole('button',{name:'前 20 条',exact:true})).toHaveCount(1);
      await expect(page.getByRole('button',{name:'后 20 条',exact:true})).toHaveCount(1);
    }else await expect(page.getByTestId('wiki-section-preview')).toContainText(editor.value);
    await page.getByTestId(editor.form).evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    assert.equal(await page.evaluate(method=>window.wikiCalls.filter(call=>call.method===method).length,editor.method),0);
    assert.equal(await unloadPrevented(),true);
    await page.evaluate(()=>window.setWikiWritable(true));
    await expect(input).toHaveValue(editor.value);
    await expect(input).not.toHaveAttribute('readonly','');
    await expect(page.getByRole('button',{name:submitName,exact:true})).toBeEnabled();
    await page.getByRole('button',{name:editor.cancel,exact:true}).click();
    await discard().getByRole('button',{name:'放弃录入并继续',exact:true}).click();
    await page.getByTestId(editor.form).waitFor({state:'detached'});
  });
  test(`Wiki ${kind} draft protects explicit cancel, hidden canvas and native unload`,async()=>{
    const editor=await openEditor(kind);
    assert.equal(await unloadPrevented(),true);
    await page.evaluate(()=>window.hideWiki(true));
    assert.equal(await unloadPrevented(),true);
    await page.evaluate(()=>window.hideWiki(false));
    assert.equal(await page.getByLabel(editor.field,{exact:true}).inputValue(),editor.value);
    await page.getByRole('button',{name:editor.cancel,exact:true}).click();
    await discard().waitFor();
    await discard().getByRole('button',{name:'继续编辑',exact:true}).click();
    await discard().waitFor({state:'detached'});
    assert.equal(await page.getByLabel(editor.field,{exact:true}).inputValue(),editor.value);
    await page.getByRole('button',{name:editor.cancel,exact:true}).click();
    await discard().getByRole('button',{name:'放弃录入并继续',exact:true}).click();
    await page.getByTestId(editor.form).waitFor({state:'detached'});
    await discard().waitFor({state:'detached'});
    assert.equal(await unloadPrevented(),false);
    assert.equal(await page.evaluate(method=>window.wikiCalls.filter(call=>call.method===method).length,editor.method),0);
  });
  test(`Wiki ${kind} project navigation waits for a decision and composes with other vetoes`,async()=>{
    const editor=await openEditor(kind);
    await page.evaluate(()=>window.navigateAway());
    assert.equal(await page.evaluate(()=>window.navigations),0);
    await discard().getByRole('button',{name:'继续编辑',exact:true}).click();
    await discard().waitFor({state:'detached'});
    assert.equal(await page.getByLabel(editor.field,{exact:true}).inputValue(),editor.value);
    await page.evaluate(()=>{
      window.addEventListener('roc:before-navigate',event=>event.preventDefault(),{once:true});
      window.navigateAway();
    });
    await discard().waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.navigations),0);
    assert.equal(await page.getByLabel(editor.field,{exact:true}).inputValue(),editor.value);
    await page.evaluate(()=>window.navigateAway());
    await discard().getByRole('button',{name:'放弃录入并继续',exact:true}).click();
    await page.getByTestId('wiki-pages').waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.navigations),1);
  });
  test(`Wiki ${kind} same-event submissions run once and veto navigation until the receipt`,async()=>{
    const editor=await openEditor(kind), f=editor.fixture;
    f.holdMethod=editor.method;f.hold=deferred();
    const state=await page.evaluate(({form,method})=>{
      const element=document.querySelector('[data-testid="'+form+'"]');
      element.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
      element.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
      const unload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(unload);
      window.navigateAway();
      return {calls:window.wikiCalls.filter(call=>call.method===method).length,
        unload:unload.defaultPrevented,navigations:window.navigations};
    },{form:editor.form,method:editor.method});
    assert.deepEqual(state,{calls:1,unload:true,navigations:0});
    assert.equal(await page.getByLabel(editor.field,{exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:editor.cancel,exact:true}).isDisabled(),true);
    f.holdMethod=null;f.hold.release();
    await page.getByTestId(editor.form).waitFor({state:'detached'});
    assert.equal(await unloadPrevented(),false);
  });
  test(`Wiki ${kind} failure keeps the exact draft and supports retry`,async()=>{
    const editor=await openEditor(kind),f=editor.fixture;
    f.failMethod=editor.method;
    await page.getByTestId(editor.form).getByRole('button',{name:kind==='create'?'创建草稿':'保存人工章节',exact:true}).click();
    await page.getByRole('alert').getByText('Wiki 写入失败注入',{exact:true}).waitFor();
    assert.equal(await page.getByLabel(editor.field,{exact:true}).inputValue(),editor.value);
    assert.equal(await page.getByLabel(editor.field,{exact:true}).isDisabled(),false);
    assert.equal(await unloadPrevented(),true);
    await page.getByTestId(editor.form).getByRole('button',{name:kind==='create'?'创建草稿':'保存人工章节',exact:true}).click();
    await page.getByTestId(editor.form).waitFor({state:'detached'});
    assert.equal(await unloadPrevented(),false);
  });
}
test('Wiki readonly history keeps the inspected revision and paging while hiding restoration',async()=>{
  await openEditor('section');
  await page.getByRole('button',{name:'保存人工章节',exact:true}).click();
  await page.getByTestId('wiki-section-editor').waitFor({state:'detached'});
  await page.getByRole('button',{name:'修订历史',exact:true}).click();
  await page.getByRole('button',{name:'r1 来源编译',exact:true}).click();
  const content=page.getByTestId('wiki-history-content');
  await expect(content).toContainText('Original exact synthetic evidence.');
  await expect(page.getByRole('button',{name:'恢复 r1 为新修订',exact:true})).toBeEnabled();
  await page.evaluate(()=>window.setWikiWritable(false));
  await expect(content).toContainText('Original exact synthetic evidence.');
  await expect(page.getByRole('button',{name:'恢复 r1 为新修订',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'较新修订',exact:true})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'更早修订',exact:true})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'r1 来源编译',exact:true})).toBeEnabled();
  assert.equal(await page.evaluate(()=>window.wikiCalls.filter(call=>call.method==='rollbackWiki').length),0);
});
for(const kind of ['compile','history']){
  test(`Wiki ${kind} same-event actions run once and keep their receipt in the current project`,async()=>{
    let f;
    if(kind==='history'){
      const editor=await openEditor('section');f=editor.fixture;
      await page.getByRole('button',{name:'保存人工章节',exact:true}).click();
      await page.getByTestId(editor.form).waitFor({state:'detached'});
      await page.getByRole('button',{name:'修订历史',exact:true}).click();
      await page.getByRole('button',{name:'r1 来源编译',exact:true}).click();
      await page.getByTestId('wiki-history-content').waitFor();
    }else{
      f=await scene();await page.getByTestId('wiki-page-row').click();
      await page.getByRole('button',{name:'重新编译',exact:true}).waitFor();
    }
    const method=kind==='compile'?'compileWiki':'rollbackWiki';
    f.holdMethod=method;f.hold=deferred();
    const state=await page.evaluate(({kind,method})=>{
      const owner=kind==='compile'?'wiki-page-detail':'wiki-revision-inspector';
      const control=[...document.querySelectorAll(`[data-testid="${owner}"] button`)].find(button=>
        kind==='compile'?button.textContent==='重新编译':button.textContent==='恢复 r1 为新修订');
      control.click();control.click();
      const unload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(unload);
      window.navigateAway();
      return {calls:window.wikiCalls.filter(call=>call.method===method).length,
        unload:unload.defaultPrevented,navigations:window.navigations};
    },{kind,method});
    assert.deepEqual(state,{calls:1,unload:true,navigations:0});
    assert.equal(await page.getByRole('button',{name:'主张与证据',exact:true}).isDisabled(),true);
    f.holdMethod=null;f.hold.release();
    await page.waitForFunction(()=>document.querySelector('[data-testid="wiki-page-detail"]')?.getAttribute('aria-busy')==='false');
    assert.equal(await unloadPrevented(),false);
  });
}


test('narrow knowledge pages devote the canvas to reading and preview LaTeX before saving',async()=>{
  await page.setViewportSize({width:440,height:820});
  await scene();
  const directory=page.getByRole('complementary',{name:'持久页面列表'});
  await page.getByTestId('wiki-page-row').click();
  await expect(directory).toBeHidden();
  const body=page.locator('.knowledge-detail-scroll');
  const bounds=await body.boundingBox();
  assert.ok(bounds.width>=400 && bounds.height>=560,JSON.stringify(bounds));
  await page.getByRole('button',{name:'编辑章节',exact:true}).click();
  const input=page.getByLabel('章节正文',{exact:true});
  await input.fill('行内 $E=mc^2$。\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$');
  const preview=page.getByTestId('wiki-section-preview');
  await preview.locator('.katex-display').waitFor();
  assert.equal(await preview.locator('.katex').count(),2);
  assert.equal(await page.evaluate(()=>window.wikiCalls.filter(call=>call.method==='saveWiki').length),0);
  await input.fill('继续编辑 $\\frac{1}{$');
  assert.equal(await input.inputValue(),'继续编辑 $\\frac{1}{$');
  assert.equal(await page.getByRole('button',{name:'主张与证据',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:'取消编辑',exact:true}).click();
  await discard().getByRole('button',{name:'放弃录入并继续',exact:true}).click();
  await page.getByTestId('wiki-section-editor').waitFor({state:'detached'});
  await page.getByRole('button',{name:'返回页面目录',exact:true}).click();
  assert.equal(await directory.isVisible(),true);
  assert.equal(await page.getByTestId('wiki-page-detail').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
  await page.setViewportSize({width:1100,height:800});
});
