import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import tailwindcss from '@tailwindcss/vite';
import {_electron, expect} from '../fixtures/electron.mjs';
import {buildViteRenderer} from '../fixtures/build-vite-renderer.mjs';
import {fc, asyncProperty} from '../../property-support.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-lifecycle-properties-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-base);color:var(--ink-primary)}',
    script: `
      import React,{useEffect,useMemo,useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion,domMax} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {useChatRun} from './src/renderer/assistant/use-chat-run';
      import {ChatTranscriptPanel} from './src/renderer/assistant/transcript-panel';
      import {LibraryList} from './src/renderer/literature/LibraryList';
      import {LiteratureScopeProvider} from './src/renderer/literature/literature-scope';
      import {useLiteratureStore} from './src/renderer/literature/use-literature-store';
      import {ViewActivity} from './src/renderer/shared/view-activity';
      import {SettingsModal} from './src/renderer/settings/SettingsModal';
      import {writeSettingsSection} from './src/renderer/app/ui-state';
      import * as composer from './src/renderer/assistant/composer-draft';
      import './src/renderer/styles/index.css';
      const root=createRoot(document.getElementById('root'));let serial=0;
      function Run(){
        const client=useMemo(()=>({api:{
          window:{onHidden:callback=>{window.hiddenListener=callback;return()=>{window.hiddenListener=null;};}},
          chat:{onRunEvent:callback=>{window.runListener=callback;return()=>{window.runListener=null;};},replayRunEvents:()=>new Promise(()=>{})}
        }}),[]);
        window.run=useChatRun(client,{threadId:'thread',acceptUnboundEvents:false});
        return <output>{window.run.state.status}</output>;
      }
      const noopClient={api:{research:{onLibraryChanged:()=>()=>{}}}};
      function ImportOwner(){
        const store=useLiteratureStore(noopClient,null);window.importStore=store;
        const [visible,setVisible]=useState(true),[generation,setGeneration]=useState(0);
        window.importChild=(shown,remount)=>flushSync(()=>{setVisible(shown);if(remount)setGeneration(value=>value+1);});
        return visible?<ImportConsumer key={generation} store={store}/>:null;
      }
      function ImportConsumer({store}){
        useEffect(()=>{
          if(store.importRequestId===0)return;
          window.importOpened.push({id:store.importRequestId,tab:store.importRequestTab});
          store.consumeImportRequest(store.importRequestId);
        },[store.importRequestId,store.importRequestTab,store.consumeImportRequest]);
        return <output data-testid="import-consumer">{store.importRequestId}</output>;
      }
      window.composer=composer;
      function Composer({project,thread}){
        const {draft,updateDraft}=composer.useAssistantComposerDraft(project,thread);window.composerDraft=draft;
        return <textarea data-testid="composer" value={draft.text} onChange={event=>updateDraft(current=>({...current,text:event.target.value}))}/>;
      }
      const record=index=>({id:'paper-'+index,metadata:{title:String(index).padStart(4,'0')+' Generated paper',authors:['Author'],publishedYear:2024,citationCount:null,source:'doi'},
        sources:[],bibliography:{citationKey:'key'+index,entryType:'article',fields:{}},projectIds:['library'],archived:false,updatedAt:new Date(Date.UTC(2026,0,1000-index)).toISOString()});
      function Library({count,width,entryType=null,sourceType='article'}){
        const [items,setItems]=useState(()=>Array.from({length:count},(_,index)=>{const item=record(index);return {...item,bibliography:{...item.bibliography,entryType:sourceType}};}));
        const [selected,setSelected]=useState('paper-1'),[query,setQuery]=useState('');
        window.librarySelect=id=>flushSync(()=>setSelected(id));
        window.libraryRemove=id=>flushSync(()=>{setItems(current=>current.filter(item=>item.id!==id));setQuery('Generated');});
        const store={items,status:'ready',error:null,query,selectedId:selected,projectId:'library',includeArchived:false,writable:true,
          total:items.length,hasMore:false,loadingMore:false,loadMoreError:null,loadMore:()=>{},requestImport:()=>{},documentsStatus:'ready',documents:[],
          action:{error:null},assistant:{pending:false,error:null},setQuery,reload:()=>{},setIncludeArchived:()=>{},select:id=>{window.opened.push(id);setSelected(id);},
          askAssistantAboutItem:async()=>true,client:{api:{window:{showContextMenu:async()=>({ok:true,data:null})},research:{exportBibliography:async()=>({ok:true,data:{content:'bibtex'}})}}}};
        return <LiteratureScopeProvider value={store}><aside style={{display:'flex',height:'100%',width}}><ViewActivity active><LibraryList compact entryType={entryType} onOpenItem={id=>store.select(id)} onRequestImport={()=>{window.libraryImports++;}}/></ViewActivity></aside></LiteratureScopeProvider>;
      }
      const baseMessage={source:'persisted',role:'user',reasoning:null,blocks:[],interrupts:[],isStreaming:false,attachments:[]};
      function Transcript({count,width,height,lines=0}){
        const [state,setState]=useState(()=>({request:0,messages:Array.from({length:count},(_,i)=>({...baseMessage,key:'history-'+i,content:lines&&i===count-1?Array.from({length:lines},(_,j)=>'Generated initial line '+j).join('\\n'):'History '+i+' with original reading position.'}))}));
        window.transcriptUpdate=update=>flushSync(()=>setState(update));window.transcriptState=state;
        return <div style={{display:'flex',flexDirection:'column',width,height}}><ChatTranscriptPanel threadId="generated" messages={state.messages}
          jumpToLatestRequest={state.request} prependRevision={0} trimRevision={0} windowEpoch={0} tailTrimmed={false} hasMoreBefore={false} loadingOlder={false}
          loadOlder={async()=>{}} onJumpToLatest={async()=>{}} onOpenArtifact={()=>{}} onReadGateContext={async()=>null}/></div>;
      }
      const ok=data=>({ok:true,data});
      function settingsClient(){
        const providers=[{id:'provider',type:'custom',name:'Provider',endpoint:'https://models.invalid/v1',credentialRef:'secret:provider',enabled:true,
          models:[{id:'model',displayName:'Model',enabled:true,supportsStreaming:true,supportsToolCalls:true,supportsImages:false,options:{temperature:.7,maxTokens:4096}}]}];
        const snapshot={settings:{schemaVersion:3,startup:{openAtLogin:false},globalHotkey:null,
          memory:{charLimits:{user:20000,agents:20000,memory:40000},sessionRetentionDays:30,securityScan:{promptInjection:true,credential:true,sshBackdoor:true,invisibleUnicode:true},autoMemory:{enabled:true,lowConfidenceTtlDays:7,auditRetentionDays:30,maxCandidatesPerRun:5}},
          tasks:{longRunningThresholds:{runningSeconds:120,toolCallCount:20,subagentCount:3},scheduler:{catchUpOnStartup:true,maxRegisteredTasks:100}}},
          providerSecretStatus:[{providerId:'provider',stored:true}],providers,defaultModelId:null,permissions:{schemaVersion:3,mode:'default',grants:[]},
          hostIntegration:{startup:{effectiveOpenAtLogin:false,syncError:null},globalHotkey:{registered:false,accelerator:null,registrationError:null}},
          hooks:{config:{schemaVersion:1,hooks:{}},handlers:[],validationErrors:[],configPath:'/tmp/hooks.json',exists:false}};
        return {api:{app:{getStatus:async()=>ok({appName:'Roc',version:'0.1.0',defaultModelConfigured:false})},settings:{get:async()=>ok(structuredClone(snapshot)),
          save:async request=>{Object.assign(snapshot,structuredClone(request));return ok(structuredClone(snapshot));},listRemoteModels:async()=>ok({models:[]}),
          setProviderSecret:request=>new Promise(resolve=>window.secretRequests.push({request,resolve})),clearProviderSecret:async()=>ok(null),
          saveHooks:async({config})=>{snapshot.hooks.config=structuredClone(config);return ok(snapshot.hooks);}},research:{}}};
      }
      function Settings(){
        const [open,setOpen]=useState(false),[theme,setTheme]=useState('system'),client=useMemo(settingsClient,[]);
        return <><button data-testid="settings-opener" onClick={()=>setOpen(true)}>Settings</button><SettingsModal open={open} client={client} projectId={null} workspacePath={null}
          themeOverride={theme} onThemeOverrideChange={setTheme} onResetUiPreferences={()=>{}} onClose={()=>setOpen(false)}/></>;
      }
      const modes={run:Run,import:ImportOwner,composer:Composer,library:Library,transcript:Transcript,settings:Settings};
      window.mount=(mode,props={})=>{
        if(mode==='settings'){writeSettingsSection(props.section??'models');window.secretRequests=[];}
        if(mode==='import')window.importOpened=[];
        if(mode==='library'){window.opened=[];window.libraryImports=0;}
        const Component=modes[mode];flushSync(()=>root.render(<LazyMotion features={domMax}><MotionPreferenceProvider><Component key={++serial} {...props}/></MotionPreferenceProvider></LazyMotion>));
      };
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:1000,height:800}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory,'main.cjs')]});
  page = await app.firstWindow(); page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});
after(async () => {try {
  // Release the settings beforeunload guard even when a generated assertion fails.
  await page?.evaluate(()=>window.mount('run')).catch(()=>{});
  await app?.close();
} finally {if (directory) await rm(directory,{recursive:true,force:true});} assert.deepEqual(errors, []);});
const mount = (mode, props = {}) => page.evaluate(({mode,props}) => window.mount(mode,props), {mode,props});
const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function settledTop(selector) {
  return page.locator(selector).evaluate(node => new Promise((resolve,reject) => {
    let previous=node.scrollTop,since=performance.now(),frame;
    const timeout=setTimeout(()=>{cancelAnimationFrame(frame);reject(new Error('Virtualized scroll did not settle'));},2500);
    const check=()=>{const current=node.scrollTop,now=performance.now();if(current!==previous){previous=current;since=now;}
      if(now-since>=220){clearTimeout(timeout);resolve(current);}else frame=requestAnimationFrame(check);};frame=requestAnimationFrame(check);
  }));
}

asyncProperty(['f7db984'], 'hidden runs flush buffered text at approval and retry transitions while rejecting duplicate wrappers', [
  fc.array(fc.stringMatching(/^[A-Za-z0-9 ]{1,20}$/),{minLength:3,maxLength:12}),
  fc.uniqueArray(fc.integer({min:0,max:10}),{minLength:1,maxLength:6})
], async (chunks,ids) => {
  await mount('run');
  const states=await page.evaluate(({chunks,ids})=>{
    let sequence=0;const emit=event=>window.runListener({runId:'run',sequence:++sequence,createdAt:'now',event:{...event,runId:'run'}});
    const snapshot=()=>{const s=window.run.getCurrentState();return {status:s.status,text:s.assistantMessage,ids:s.pendingInterrupts.map(item=>item.interruptId),error:s.errorMessage};};
    emit({type:'run_started',threadId:'thread',providerId:'p',modelId:'m',mode:'chat',createdAt:'now'});window.hiddenListener({hidden:true});
    const text=chunk=>emit({type:'assistant_block',block:{kind:'text',blockId:'text',phase:'delta',text:chunk}});
    const interrupt=id=>({type:'run_interrupted',threadId:'thread',interruptId:String(id),payload:{kind:'approval',request:{actionRequests:[{name:'write_file',args:{file_path:'draft.md'},description:'Write'}],reviewConfigs:[{actionName:'write_file',allowedDecisions:['approve','reject']}]}}});
    text(chunks[0]);const buffered=snapshot(),approvals=[],resumed=[];
    for(const id of ids){emit(interrupt(id));approvals.push(snapshot());}
    for(const id of [...ids].sort((a,b)=>a-b)){emit({type:'run_resumed',threadId:'thread',interruptId:String(id)});resumed.push(snapshot());}
    for(const chunk of chunks.slice(1,-1))text(chunk);
    emit({type:'run_failed',threadId:'thread',code:'provider_unavailable',message:'Retry required',retryable:true});const failed=snapshot();
    emit({type:'run_continued',threadId:'thread',continuedAt:'now'});const continued=snapshot();text(chunks.at(-1));
    window.runListener({runId:'run',sequence:2,createdAt:'now',event:{...interrupt(ids[0]),runId:'run'}});
    window.hiddenListener({hidden:false});return {buffered,approvals,resumed,failed,continued,visible:snapshot()};
  },{chunks,ids});
  assert.equal(states.buffered.text,'');
  for(const [index,state] of states.approvals.entries())assert.deepEqual(state,{status:'waiting_user',text:chunks[0],ids:ids.slice(0,index+1).map(String),error:null});
  const pending=new Set(ids.map(String));
  for(const [index,id] of [...ids].sort((a,b)=>a-b).entries()){
    pending.delete(String(id));assert.deepEqual(states.resumed[index],{status:pending.size?'waiting_user':'running',text:chunks[0],ids:[...pending],error:null});
  }
  assert.deepEqual(states.failed,{status:'failed',text:chunks.slice(0,-1).join(''),ids:[],error:'Retry required'});
  assert.deepEqual(states.continued,{...states.failed,status:'running',error:null});
  assert.deepEqual(states.visible,{status:'running',text:chunks.join(''),ids:[],error:null});
}, {numRuns:25});

asyncProperty(['42c3a78'], 'import intent is consumed once and stale acknowledgements cannot erase a newer request', [
  fc.array(fc.record({tab:fc.constantFrom('document','doi','bibliography','manual','search','zotero'),remounts:fc.integer({min:1,max:4}),stale:fc.boolean()}),{minLength:2,maxLength:15})
], async operations => {
  await mount('import');let id=0;const opened=[];
  for(const operation of operations){
    await page.evaluate(()=>window.importChild(false,false));
    await page.evaluate(tab=>window.importStore.requestImport(tab),operation.tab);id++;
    await page.waitForFunction(id=>window.importStore.importRequestId===id,id);
    if(operation.stale){
      await page.evaluate(id=>window.importStore.consumeImportRequest(id-1),id);
      await frame();assert.equal(await page.evaluate(()=>window.importStore.importRequestId),id);
    }
    await page.evaluate(()=>window.importChild(true,true));opened.push({id,tab:operation.tab});
    await page.waitForFunction(()=>window.importStore.importRequestId===0);
    for(let i=0;i<operation.remounts;i++)await page.evaluate(()=>window.importChild(true,true));
    assert.deepEqual(await page.evaluate(()=>window.importOpened),opened);
  }
}, {numRuns:20});

asyncProperty(['3b8acb7'], 'composer drafts retain scope identity through remounts migration and stale send acknowledgements', [
  fc.array(fc.record({project:fc.integer({min:0,max:3}),thread:fc.integer({min:0,max:4}),text:fc.stringMatching(/^[A-Za-z0-9 ]{1,40}$/),migrate:fc.boolean()}),{minLength:2,maxLength:25})
], async operations => {
  const expected=new Map(),projects=['draft-p0','draft-p1','draft-p2','draft-p3'];
  await mount('composer',{project:projects[0],thread:'t0'});
  await page.evaluate(projects=>projects.forEach(project=>window.composer.clearProjectAssistantComposerDrafts(project)),projects);
  for(const operation of operations){
    const project=projects[operation.project],thread='t'+operation.thread,key=JSON.stringify([project,thread]);
    await mount('composer',{project,thread});await expect(page.getByTestId('composer')).toHaveValue(expected.get(key)??'');
    await page.evaluate(()=>window.sentDraft=window.composerDraft);
    // A repeated generated value is still made into an actual edit before testing
    // a stale send acknowledgement; unchanged text legitimately keeps its identity.
    const nextText=expected.get(key)===operation.text?operation.text+'!':operation.text;
    await page.getByTestId('composer').fill(nextText);expected.set(key,nextText);
    await page.evaluate(({project,thread})=>window.composer.clearAssistantComposerDraft(project,thread,window.sentDraft),{project,thread});
    await mount('composer',{project,thread});await expect(page.getByTestId('composer')).toHaveValue(nextText);
    if(operation.migrate){
      const target='migrated-'+operation.thread,targetKey=JSON.stringify([project,target]);
      await page.evaluate(({project,thread,target})=>window.composer.migrateAssistantComposerDraft(project,thread,target),{project,thread,target});
      if(!expected.has(targetKey)){expected.set(targetKey,expected.get(key));expected.delete(key);}
      await mount('composer',{project,thread:target});await expect(page.getByTestId('composer')).toHaveValue(expected.get(targetKey));
      await mount('composer',{project,thread});await expect(page.getByTestId('composer')).toHaveValue(expected.get(key)??'');
    }
  }
  await page.evaluate(projects=>projects.forEach(project=>window.composer.clearProjectAssistantComposerDrafts(project)),projects);
}, {numRuns:20});

asyncProperty(['8862ac6'], 'native wheel takeover outlasts virtual-list positioning and replacement measurement retries', [
  fc.integer({min:100,max:400}),fc.integer({min:220,max:380}),fc.integer({min:320,max:700}),
  fc.array(fc.integer({min:-800,max:-100}),{minLength:1,maxLength:4}),fc.boolean()
], async (count,width,height,packets,remove) => {
  await page.setViewportSize({width:850,height});await mount('library',{count,width});
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  const target='paper-'+Math.floor(count*.75);await page.evaluate(target=>window.librarySelect(target),target);
  await expect(page.getByTestId('literature-row-'+target)).toBeVisible();
  const scroller=page.locator('.library-virtual-list');await scroller.hover({position:{x:20,y:80}});
  for(const packet of packets){await page.mouse.wheel(0,packet);await frame();}
  const top=await settledTop('.library-virtual-list');assert.ok(top>0);
  if(remove)await page.evaluate(target=>window.libraryRemove(target),target);
  const settled=await settledTop('.library-virtual-list');assert.ok(Math.abs(settled-top)<1,`${top} -> ${settled}`);
  assert.ok(await page.locator('[data-testid^="literature-row-"]').count()<40,'virtualization keeps bounded mounted rows');
}, {numRuns:18});

asyncProperty(['0a14048','8862ac6'], 'evicting a focused virtual row retains keyboard ownership and Home End navigation', [
  fc.integer({min:100,max:350}),fc.integer({min:240,max:380}),fc.integer({min:350,max:700}),fc.boolean()
], async (count,width,height,keyboardJump) => {
  await page.setViewportSize({width:850,height});await mount('library',{count,width});
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  if(keyboardJump){await page.getByTestId('literature-row-paper-1').focus();await page.keyboard.press('End');}
  else await page.evaluate(count=>window.librarySelect('paper-'+(count-1)),count);
  const last=page.getByTestId('literature-row-paper-'+(count-1));await expect(last).toBeVisible();await last.focus();
  await page.locator('.library-virtual-list').hover({position:{x:20,y:80}});await page.mouse.wheel(0,-count*100);
  await expect(last).toHaveCount(0);await expect(page.getByTestId('literature-list-body')).toBeFocused();
  assert.equal(await settledTop('.library-virtual-list'),0);
  await page.keyboard.press('Home');await expect(page.getByTestId('literature-row-paper-0')).toBeFocused();
  await page.keyboard.press('End');await expect(last).toBeFocused();await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>window.opened.at(-1)),'paper-'+(count-1));
}, {numRuns:18});

asyncProperty(['9d7c3d1','319f5c0'], 'accepted submissions align after asynchronous transcript measurement and later wheel input owns history', [
  fc.integer({min:60,max:100}),fc.integer({min:344,max:680}),fc.integer({min:320,max:600}),fc.integer({min:60,max:180}),fc.integer({min:250,max:600})
], async (count,width,height,repetitions,wheel) => {
  await page.setViewportSize({width:900,height:800});await mount('transcript',{count,width,height});
  const scroller=page.getByTestId('assistant-transcript');
  // Virtuoso's default bottom threshold and the panel's native-scroll recovery
  // allow four pixels of measurement remainder. Also require the real list.
  const bottom=()=>page.waitForFunction(()=>{const e=document.querySelector('[data-testid="assistant-transcript"]');return e.querySelector('[data-testid="virtuoso-item-list"]')?.checkVisibility({visibilityProperty:true})&&e.scrollTop>0&&e.scrollHeight-e.clientHeight-e.scrollTop<=4;});
  const tailVisible=marker=>page.waitForFunction(marker=>{
    const e=document.querySelector('[data-testid="assistant-transcript"]'),markdown=[...e.querySelectorAll('[data-testid="assistant-streaming-markdown"]')].at(-1);
    if(!markdown)return false;
    const walker=document.createTreeWalker(markdown,NodeFilter.SHOW_TEXT);let leaf,node;
    while((node=walker.nextNode()))if(node.textContent.includes(marker))leaf=node;
    if(!leaf)return false;
    const end=leaf.textContent.lastIndexOf(marker)+marker.length,range=document.createRange();range.setStart(leaf,end-marker.length);range.setEnd(leaf,end);
    const viewport=e.getBoundingClientRect(),cursor=markdown.closest('[data-testid="assistant-message-assistant"]')?.querySelector('[data-testid="assistant-typing-cursor"]');
    const within=rect=>rect.height>0&&rect.top>=viewport.top&&rect.bottom<=viewport.bottom&&rect.left>=viewport.left&&rect.right<=viewport.right;
    const rects=[...range.getClientRects()];
    return rects.length>0&&!!cursor&&cursor.checkVisibility({visibilityProperty:true})&&within(cursor.getBoundingClientRect())&&rects.every(within);
  },marker);
  const read=async()=>{await scroller.hover({position:{x:24,y:80}});await page.mouse.wheel(0,-wheel);await expect(page.getByTestId('assistant-scroll-bottom')).toBeVisible();return settledTop('[data-testid="assistant-transcript"]');};
  await bottom();await settledTop('[data-testid="assistant-transcript"]');const original=await read();
  await page.evaluate(()=>window.transcriptUpdate(state=>({...state,messages:[...state.messages,{...state.messages[0],key:'background',source:'live',role:'assistant',content:'Background output',isStreaming:true}]})));
  assert.ok(Math.abs(await settledTop('[data-testid="assistant-transcript"]')-original)<=2);
  await page.evaluate(repetitions=>new Promise(resolve=>{
    window.transcriptUpdate(state=>({...state,request:state.request+1}));
    requestAnimationFrame(()=>{window.transcriptUpdate(state=>({...state,messages:[...state.messages,{...state.messages[0],key:'prompt',source:'live',content:'Accepted prompt'},
      {...state.messages[0],key:'current',source:'live',role:'assistant',content:'CURRENT-OUTPUT '.repeat(repetitions),isStreaming:true}]}));resolve();});
  }),repetitions);
  await bottom();await expect(scroller).toContainText('CURRENT-OUTPUT');await settledTop('[data-testid="assistant-transcript"]');await tailVisible('CURRENT-OUTPUT');const history=await read();
  await page.evaluate(repetitions=>window.transcriptUpdate(state=>({...state,messages:state.messages.map(message=>message.key==='current'?{...message,content:message.content+'LATER-OUTPUT '.repeat(repetitions)}:message)})),repetitions);
  assert.ok(Math.abs(await settledTop('[data-testid="assistant-transcript"]')-history)<=2);
  await page.getByTestId('assistant-scroll-bottom').click();await bottom();await settledTop('[data-testid="assistant-transcript"]');await tailVisible('LATER-OUTPUT');
  await expect(page.getByTestId('assistant-scroll-bottom')).toBeHidden();
  await page.evaluate(repetitions=>window.transcriptUpdate(state=>({...state,messages:state.messages.map(message=>message.key==='current'?{...message,content:message.content+'FOLLOW-OUTPUT '.repeat(repetitions)}:message)})),repetitions);
  await expect(scroller).toContainText('FOLLOW-OUTPUT');await bottom();await settledTop('[data-testid="assistant-transcript"]');await tailVisible('FOLLOW-OUTPUT');
  await expect(page.getByTestId('assistant-scroll-bottom')).toBeHidden();
}, {numRuns:12,timeout:120_000,examples:[[60,344,521,60,539],[60,344,553,90,503]]});

const domainFirst={general:'app',models:'models',research:'literature',security:'guardrail',advanced:'backup'};
async function selectDomain(domain,width){
  if(width<720)await page.getByTestId('settings-section-'+domainFirst[domain]).click();
  else await page.getByTestId('settings-domain-'+domain).click();
}
asyncProperty(['969b039','022f2c4'], 'every settings domain route guards unsent editor text and pending writes keep the editor mounted', [
  fc.constantFrom(360,640,900,1100),fc.constantFrom('general','research','security','advanced'),
  fc.stringMatching(/^[A-Za-z0-9]{1,30}$/),fc.boolean()
], async (width,domain,text,confirm) => {
  await page.setViewportSize({width,height:800});await mount('settings');await page.getByTestId('settings-opener').click();
  const input=page.getByTestId('settings-provider-secret-input');await input.fill(text);await selectDomain(domain,width);
  await expect(page.getByTestId('settings-editor-discard-panel')).toBeVisible();
  await page.keyboard.press('Escape');await expect(page.getByTestId('settings-editor-discard-panel')).toHaveCount(0);
  await expect(page.getByTestId('settings-modal-panel')).toBeVisible();await expect(input).toHaveValue(text);
  if(confirm){
    await selectDomain(domain,width);await page.getByTestId('settings-editor-discard-confirm').click();
    await expect(page.getByTestId('settings-section-'+domainFirst[domain]+'-body')).toBeVisible();
    await selectDomain('models',width);await expect(input).toHaveValue('');await input.fill(text);
  }
  await page.getByTestId('settings-provider-secret-save').click();await page.waitForFunction(()=>window.secretRequests.length===1);
  if(width<720)await expect(page.getByTestId('settings-section-'+domainFirst[domain])).toBeDisabled();
  else await expect(page.getByTestId('settings-domain-'+domain)).toBeDisabled();
  await page.keyboard.press('Escape');await expect(page.getByTestId('settings-modal-panel')).toBeVisible();
  await expect(input).toHaveValue(text);await expect(page.getByTestId('settings-section-models-body')).toBeVisible();
  await page.evaluate(()=>window.secretRequests[0].resolve({ok:false,error:{message:'Refused'}}));
  await expect(page.getByTestId('settings-provider-secret-error')).toBeVisible();await expect(input).toHaveValue(text);
}, {numRuns:20});

async function visibleControl(locator){
  await page.waitForFunction(()=>document.querySelector('[data-content-handoff]')===null);
  await locator.scrollIntoViewIfNeeded();await locator.focus();
  const failures=await locator.evaluate(element=>{
    const b=element.getBoundingClientRect(),s=getComputedStyle(element),ring=s.outlineStyle==='none'?0:Math.max(0,parseFloat(s.outlineWidth)+parseFloat(s.outlineOffset)),failures=[];
    for(let p=element.parentElement;p;p=p.parentElement){const r=p.getBoundingClientRect(),c=getComputedStyle(p);
      if(/auto|scroll|hidden|clip/u.test(c.overflowY)&&(b.top-ring<r.top+p.clientTop-1||b.bottom+ring>r.top+p.clientTop+p.clientHeight+1))failures.push(p.className);}
    const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);if(!element.contains(hit))failures.push('covered');return failures;
  });assert.deepEqual(failures,[]);
}
asyncProperty(['135c68b'], 'short settings windows expose their fields save actions and nested confirmation controls', [
  fc.integer({min:225,max:390}),fc.integer({min:360,max:650}),fc.constantFrom('light','dark'),fc.boolean()
], async (height,width,appearance,discard) => {
  await page.setViewportSize({width,height});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,appearance);
  await mount('settings',{section:'app'});await page.getByTestId('settings-opener').click();
  await visibleControl(page.getByTestId('settings-global-hotkey'));
  await page.getByTestId('settings-open-at-login').check();
  await visibleControl(page.getByTestId('settings-save'));await visibleControl(page.getByTestId('settings-discard-draft'));
  await page.getByTestId(discard?'settings-discard-draft':'settings-save').press('Enter');
  const confirmation=discard?'settings-discard':'settings-impact-confirm';
  await expect(page.getByTestId(confirmation+'-panel')).toBeVisible();
  await visibleControl(page.getByTestId(confirmation+'-cancel'));await visibleControl(page.getByTestId(confirmation+'-confirm'));
  await page.keyboard.press('Escape');await expect(page.getByTestId(confirmation+'-panel')).toHaveCount(0);
  await expect(page.getByTestId('settings-modal-panel')).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight),true);
}, {numRuns:20});

asyncProperty(['1d6865c'], 'an empty generated entry-type filter explains the empty classification instead of leaving a blank list', [
  fc.integer({min:1,max:75}),fc.integer({min:240,max:700}),fc.integer({min:0,max:3}),fc.integer({min:1,max:3})
], async (count,width,category,offset) => {
  const types=['article','book','inproceedings','misc'];
  await page.setViewportSize({width:900,height:650});await mount('library',{count,width,sourceType:types[category],entryType:types[(category+offset)%types.length]});
  await expect(page.getByTestId('literature-empty')).toHaveText('当前分类没有文献');
  await expect(page.locator('[data-library-row]')).toHaveCount(0);
  await expect(page.getByTestId('literature-count')).toContainText(String(count));
}, {numRuns:15});

asyncProperty(['1d6865c'], 'tall initial transcript messages settle at their latest content after virtual measurement', [
  fc.integer({min:1,max:12}),fc.integer({min:30,max:100}),fc.integer({min:280,max:800}),fc.integer({min:160,max:400})
], async (count,lines,width,height) => {
  await page.setViewportSize({width:1000,height:700});await mount('transcript',{count,lines,width,height});
  await expect(page.getByTestId('assistant-transcript')).toContainText('Generated initial line '+(lines-1));
  await expect.poll(()=>page.getByTestId('assistant-transcript').evaluate(element=>
    element.scrollHeight-element.clientHeight-element.scrollTop)).toBeLessThanOrEqual(3);
  assert.ok(await page.getByTestId('assistant-transcript').evaluate(element=>element.scrollHeight>element.clientHeight));
}, {numRuns:15});

test('fractional transcript rows preserve end alignment after preceding rows are virtualized', async () => {
  await page.setViewportSize({width:1000,height:700});
  try {
    for (const zoom of [1, 0.8, 1.25]) {
      await page.evaluate(value => {document.getElementById('root').style.zoom=String(value);}, zoom);
      for (let mountIndex=0; mountIndex<3; mountIndex++) {
        await mount('transcript',{count:7,lines:30,width:280,height:325});
        const scroller=page.getByTestId('assistant-transcript');
        await expect(scroller).toContainText('Generated initial line 29');
        // The six preceding 93.5px rows must have become padding before checking
        // the bottom. An early assertion can pass before the rounding drift appears.
        await expect(scroller.locator('[data-index]')).toHaveCount(1);
        await settledTop('[data-testid="assistant-transcript"]');
        await expect.poll(()=>scroller.evaluate(element=>
          element.scrollHeight-element.clientHeight-element.scrollTop)).toBeLessThanOrEqual(3);
        const sizeError=await scroller.locator('[data-index]').evaluate(row=>
          Math.abs(Number(row.dataset.knownSize)-row.getBoundingClientRect().height/(row.parentElement.currentCSSZoom??1)));
        assert.ok(sizeError<=1/64, `Measured transcript row differs from its layout by ${sizeError}px at zoom ${zoom}`);
      }
    }
  } finally {
    await page.evaluate(()=>{document.getElementById('root').style.zoom='';});
  }
});
