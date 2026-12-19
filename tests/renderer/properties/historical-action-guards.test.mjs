import {after, before} from 'node:test';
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
  directory = await mkdtemp(join(tmpdir(), 'roc-action-properties-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-base);color:var(--ink-primary)}',
    script: `
      import React,{useMemo,useRef,useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion,domMax,MotionConfig} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {ChatApprovalCard,TaskApprovalCard} from './src/renderer/assistant/blocks/approval-cards';
      import {HitlApprovalDock} from './src/renderer/assistant/HitlApprovalDock';
      import {AssistantPanel} from './src/renderer/assistant/AssistantPanel';
      import {ExecutionTimelineDrawer} from './src/renderer/assistant/ExecutionTimelineDrawer';
      import DiscoverySearch from './src/renderer/literature/DiscoverySearch';
      import {ReviewInspector} from './src/renderer/artifacts/ReviewInspector';
      import {StageArtifactInspector} from './src/renderer/artifacts/StageArtifactInspector';
      import {ArtifactEditorBoundary,useArtifactEditorActivity} from './src/renderer/artifacts/artifact-editor-guard';
      import {SettingsModal} from './src/renderer/settings/SettingsModal';
      import {writeSettingsSection} from './src/renderer/app/ui-state';
      import './src/renderer/styles/index.css';
      const ok=data=>({ok:true,data});
      const root=createRoot(document.getElementById('root'));let serial=0;
      function Policy({approval,pending,callback,task}){
        const Card=task?TaskApprovalCard:ChatApprovalCard;
        return <Card approval={approval} approvalPending={pending} onApprovalDecision={callback?(id,decisions)=>window.decisions.push({id,decisions}):undefined}/>;
      }
      function Dock({approval}){
        const [pending,setPending]=useState(false);
        return <HitlApprovalDock pendingItems={[approval]} pending={pending} onDecide={(id,decisions)=>{window.decisions.push({id,decisions});flushSync(()=>setPending(true));}}
          onOpenArtifact={()=>{}} onReadGateContext={async()=>({ok:false,error:{message:'Unavailable'}})}/>;
      }
      const record=id=>({id,title:'Paper '+id,authors:['Author'],publishedYear:2026,openAccessUrl:null,abstract:'Abstract '+id,doi:'10.1234/'+id,url:'https://example.invalid/'+id});
      function searchResult(count){return {searchId:'search-one',status:'complete',total:count,nextOffset:null,
        candidates:Array.from({length:count},(_,i)=>{const id='candidate-'+i;return {candidateId:id,identity:id,record:record(id),archived:false,matchedLibraryItemId:null,
          conflicts:[],identityConflicts:[],versionRelations:[],origins:[{source:'crossref',rank:i+1,externalId:id,record:record(id),review:{publicationType:null,copies:[],updates:[],retraction:{status:'unknown'}}}]};}),
        warnings:[],truncated:false,sources:[{source:'crossref',status:'ok',returnedCount:count,errorCode:null,retryAfterMs:null}]};}
      function Discovery({count}){
        const actions=useMemo(()=>Object.fromEntries(['searchLiterature','addCandidates'].map(method=>[method,(...args)=>new Promise((resolve,reject)=>{
          window.requests.push({method,args,resolve,reject});
        })])),[]);
        window.finishRequest=(outcome)=>{const request=window.requests.at(-1);if(outcome==='throw'){request.reject(new Error('Generated failure'));return;}
          request.resolve(outcome==='failure'?{ok:false,message:'Generated failure'}:{ok:true,result:searchResult(count)});};
        return <DiscoverySearch store={{projectId:'generated',items:[],client:{api:{}}}} actions={actions} writable onOpenLibrary={()=>{}}/>;
      }
      const panelClient={api:{window:{onHidden:()=>()=>{}},settings:{get:async()=>ok({defaultModelId:null,providers:[],skills:[]})},
        mcp:{getConfig:async()=>ok({schemaVersion:1,approvalMode:'default',servers:[]})},research:{onTaskUpdated:()=>()=>{},getTaskForChat:async()=>ok(null)},
        agent:{getRunDiagnostics:async()=>({ok:false,error:{message:'No diagnostics'}})},chat:{onRunEvent:()=>()=>{},getActiveRun:async()=>ok(null),
          replayRunEvents:async({runId})=>ok({kind:'events',runId,events:[]}),runInputs:async()=>ok({runId:'run',threadId:'thread',items:[]})},
        tasks:{getThreadMessages:async()=>ok({items:[],hasMoreBefore:false,hasMoreAfter:false,oldestSequence:null,newestSequence:null})}}};
      function Timeline(){return <><button data-testid="outside">Outside</button><div style={{width:400,height:650}}><AssistantPanel client={panelClient}
        projectId="generated-timeline" threadId={null} onThreadIdChange={()=>{}} workspacePath="/fixture" projectName="Fixture"
        onOpenTask={()=>{}} onOpenArtifact={()=>{}} onOpenReviewInspector={()=>{}} onOpenSettings={()=>{}}/></div></>;}
      function TimelineSize({count,width}){const triggerRef=useRef(null);return <header data-testid="size-header" style={{position:'relative',width,height:40}}>
        <button ref={triggerRef}>Timeline</button><ExecutionTimelineDrawer open onClose={()=>{}} triggerRef={triggerRef} focusOnOpen={false}>
          {Array.from({length:count},(_,i)=><button key={i} style={{display:'block',height:32}} data-testid={'timeline-row-'+i}>Step {i}</button>)}
        </ExecutionTimelineDrawer></header>;}
      function PendingEditor(){
        const activity=useArtifactEditorActivity('Generated pending operation');
        window.setInspectorPending=value=>flushSync(()=>activity.setPending(value));
        return null;
      }
      function Inspector({kind}){
        const [open,setOpen]=useState(true),client=useMemo(()=>({api:{research:{listReviewProtocols:async()=>ok([]),
          inspectArtifact:async()=>({ok:false,error:{message:'Fixture artifact unavailable'}})}}}),[]);
        const props={client,writable:true,readingLocations:useMemo(()=>new Map(),[]),onClose:()=>{window.closes++;setOpen(false);}};
        return <ArtifactEditorBoundary projectId="generated"><PendingEditor/>{!open?null:kind==='review'?<ReviewInspector {...props}
          request={{mode:'manage',projectId:'generated',versionId:null}} drafts={new Map()}/>:<StageArtifactInspector {...props}
          request={{projectId:'generated',artifactId:'artifact',expectedVersion:null}} onOpenTask={()=>{}} onReviewContext={()=>{}}/>}</ArtifactEditorBoundary>;
      }
      function settingsClient(){
        const snapshot={settings:{schemaVersion:3,startup:{openAtLogin:false},globalHotkey:null,
          memory:{charLimits:{user:20000,agents:20000,memory:40000},sessionRetentionDays:30,securityScan:{promptInjection:true,credential:true,sshBackdoor:true,invisibleUnicode:true},autoMemory:{enabled:true,lowConfidenceTtlDays:7,auditRetentionDays:30,maxCandidatesPerRun:5}},
          tasks:{longRunningThresholds:{runningSeconds:120,toolCallCount:20,subagentCount:3},scheduler:{catchUpOnStartup:true,maxRegisteredTasks:100}}},
          providers:[],defaultModelId:null,providerSecretStatus:[],permissions:{schemaVersion:3,mode:'default',grants:[]},
          hostIntegration:{startup:{effectiveOpenAtLogin:false,syncError:null},globalHotkey:{registered:false,accelerator:null,registrationError:null}},
          hooks:{config:{schemaVersion:1,hooks:{}},handlers:[],validationErrors:[],configPath:'/tmp/hooks.json',exists:false}};
        return {api:{app:{getStatus:async()=>ok({appName:'Roc',version:'0.1.0',defaultModelConfigured:false})},settings:{get:async()=>ok(snapshot),
          save:async request=>ok({...snapshot,...request}),listRemoteModels:async()=>ok({models:[]})},research:{}}};
      }
      function Settings(){const [open,setOpen]=useState(false),[theme,setTheme]=useState('system'),client=useMemo(settingsClient,[]);
        return <><button data-testid="settings-opener" onClick={()=>setOpen(true)}>Settings</button><SettingsModal open={open} client={client} projectId={null} workspacePath={null}
          themeOverride={theme} onThemeOverrideChange={setTheme} onResetUiPreferences={()=>{}} onClose={()=>setOpen(false)}/></>;}
      const modes={policy:Policy,dock:Dock,discovery:Discovery,timeline:Timeline,timelineSize:TimelineSize,inspector:Inspector,settings:Settings};
      window.mount=(mode,props={})=>{window.decisions=[];window.requests=[];window.closes=0;if(mode==='settings')writeSettingsSection(props.section??'models');
        const Component=modes[mode];flushSync(()=>root.render(<MotionConfig reducedMotion="always"><LazyMotion features={domMax}><MotionPreferenceProvider>
          <Component key={++serial} {...props}/></MotionPreferenceProvider></LazyMotion></MotionConfig>));};
      window.unmount=()=>flushSync(()=>root.render(null));
    `});
  await writeFile(join(directory,'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:1000,height:850}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.waitForFunction(()=>typeof window.mount==='function');
});
after(async()=>{try{await page?.evaluate(()=>window.unmount()).catch(()=>{});await app?.close();}
  finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
const mount=(mode,props={})=>page.evaluate(({mode,props})=>window.mount(mode,props),{mode,props});
const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const decisionNames=['approve','reject','edit'];
function approvalFor(policies,task=false){
  const actionRequests=policies.map((policy,index)=>({name:task?'update_background_task':'generated_tool_'+index,args:{path:'/generated/'+policy.value},description:'Extra request metadata'}));
  return {kind:'approval',toolProtocolVersion:2,operation:task?'background.task.update':'tool.review',interruptId:'generated-approval',actionRequests,reviewConfigs:policies.flatMap((policy,index)=>policy.missing?[]:
    [{actionName:actionRequests[index].name,allowedDecisions:decisionNames.filter((_,bit)=>Boolean(policy.mask&(1<<bit)))}])};
}
const policy=fc.record({mask:fc.integer({min:0,max:7}),missing:fc.boolean(),value:fc.integer()});
asyncProperty(['1d6865c'], 'approval choices require every action policy and pending or readonly cards never emit a decision', [
  fc.array(policy,{maxLength:5}),fc.boolean(),fc.boolean()
],async(policies,pending,callback)=>{
  for(const task of [false,true]){
    const used=task?[policies[0]??{mask:7,missing:false,value:0}]:policies;
    const approval=approvalFor(used,task);await mount('policy',{approval,pending,callback,task});
    const expected=[];
    for(const [bit,decision] of decisionNames.entries()){
      const allowed=used.length>0&&used.every(item=>!item.missing&&Boolean(item.mask&(1<<bit)));
      const button=page.getByTestId((task?'assistant-task-approval-':'assistant-approval-')+decision);
      if(decision==='edit'&&(task||used.length!==1||!allowed)){await expect(button).toHaveCount(0);continue;}
      assert.equal(await button.evaluate(node=>node.disabled),!allowed||!callback);
      await expect(button).toHaveAttribute('aria-disabled',String(!allowed||!callback||pending));
      await button.evaluate(node=>node.click());
      if(allowed&&callback&&!pending)expected.push({id:approval.interruptId,decisions:decision==='edit'?
        [{type:'edit',editedAction:{name:approval.actionRequests[0].name,args:approval.actionRequests[0].args}}]:used.map(()=>({type:decision}))});
    }
    assert.deepEqual(await page.evaluate(()=>window.decisions),expected);
  }
},{numRuns:25,examples:[[[{mask:7,missing:false,value:1},{mask:2,missing:false,value:2}],false,true],[[],false,true],[[{mask:7,missing:true,value:0}],false,true],[[{mask:7,missing:false,value:0}],true,true]]});

asyncProperty(['1d6865c'], 'approval docks ignore implicit shortcut decisions and commit only the explicitly focused native button', [
  fc.constantFrom('generic','task','gate'),fc.array(fc.constantFrom('Escape','Meta+Enter','Control+Enter'),{minLength:1,maxLength:7}),fc.constantFrom('approve','reject')
],async(kind,keys,decision)=>{
  const approval=kind==='gate'?{kind:'approval',toolProtocolVersion:2,operation:'research.gate.review',interruptId:'gate',actionRequests:[{name:'research.gate.review',args:{projectId:'generated',stage:'reading',artifactLinks:[
    {projectId:'generated',artifactId:'notes',expectedVersion:'a'.repeat(64),title:'Reading notes',kind:'reading_notes'}],summary:'Generated review'}}],
    reviewConfigs:[{actionName:'research.gate.review',allowedDecisions:['approve','reject','revise']}]}:approvalFor([{mask:7,missing:false,value:0}],kind==='task');
  await mount('dock',{approval});
  const dock=page.getByTestId('assistant-hitl-dock');
  for(const key of keys){await dock.focus();await page.keyboard.press(key);}
  assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
  const prefix=kind==='gate'?'assistant-gate-':kind==='task'?'assistant-task-approval-':'assistant-approval-';
  const button=page.getByTestId(prefix+decision);await button.focus();await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-disabled','true');await button.evaluate(node=>node.click());
  const decisions=await page.evaluate(()=>window.decisions);assert.equal(decisions.length,1);assert.equal(decisions[0].id,approval.interruptId);
  assert.equal(decisions[0].decisions[0].type,decision);await expect(button).toBeFocused();
},{numRuns:20,examples:[['gate',['Meta+Enter','Escape'],'approve'],['generic',['Escape'],'reject']]});

asyncProperty(['1d6865c'], 'Discovery search and import share a same-turn latch and every rejected or thrown operation releases it', [
  fc.integer({min:1,max:5}),fc.array(fc.record({kind:fc.constantFrom('search','add'),burst:fc.integer({min:2,max:8}),outcome:fc.constantFrom('failure','throw')}),{minLength:2,maxLength:6})
],async(count,operations)=>{
  await mount('discovery',{count});await page.getByLabel('研究主题或关键词').fill('generated '+count);
  await page.locator('[data-testid="discovery-search"] form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await page.evaluate(()=>window.finishRequest('success'));await expect(page.getByLabel('选择可添加文献')).toBeVisible();
  await page.getByLabel('选择可添加文献').check();let calls=1;
  for(const operation of operations){
    await page.evaluate(({kind,burst})=>{
      const form=document.querySelector('[data-testid="discovery-search"] form'),add=document.querySelector('[data-testid="discovery-add-selected"]');
      const search=()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
      for(let i=0;i<burst;i++){if((i%2===0)===(kind==='search'))search();else add.click();}
    },operation);
    calls++;assert.equal(await page.evaluate(()=>window.requests.length),calls);
    assert.equal(await page.evaluate(()=>window.requests.at(-1).method),operation.kind==='search'?'searchLiterature':'addCandidates');
    if(operation.kind==='add')assert.equal((await page.evaluate(()=>window.requests.at(-1).args[1])).length,count);
    await page.evaluate(outcome=>window.finishRequest(outcome),operation.outcome);
    await expect(page.getByTestId('discovery-submit')).toBeEnabled();
    await expect(page.getByText('Generated failure',{exact:true})).toBeVisible();
  }
},{numRuns:20,examples:[[2,[{kind:'search',burst:2,outcome:'failure'},{kind:'add',burst:4,outcome:'throw'},{kind:'search',burst:3,outcome:'failure'}]]]});

asyncProperty(['1d6865c'], 'timeline dismissal respects header ownership composition and Escape returns focus to its disclosure', [
  fc.array(fc.constantFrom('inside-focus','inside-pointer','outside-focus','outside-pointer','escape','composing-escape'),{minLength:2,maxLength:8})
],async(operations)=>{
  await mount('timeline');const trigger=page.getByTestId('assistant-status-pill'),drawer=page.getByTestId('assistant-execution-timeline');
  for(const operation of operations){
    if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
    await expect(drawer).toBeVisible();
    if(operation==='inside-focus')await page.getByTestId('assistant-new-thread').focus();
    if(operation==='inside-pointer')await drawer.dispatchEvent('pointerdown');
    if(operation==='outside-focus')await page.getByTestId('outside').focus();
    if(operation==='outside-pointer')await page.getByTestId('outside').dispatchEvent('pointerdown');
    if(operation==='escape'){await drawer.focus();await page.keyboard.press('Escape');}
    if(operation==='composing-escape'){await drawer.focus();await drawer.dispatchEvent('keydown',{key:'Escape',isComposing:true,bubbles:true});}
    const closes=['outside-focus','outside-pointer','escape'].includes(operation);
    await expect(trigger).toHaveAttribute('aria-expanded',String(!closes));
    if(operation==='escape')await expect(trigger).toBeFocused();
    if(operation==='outside-focus')await expect(page.getByTestId('outside')).toBeFocused();
  }
},{numRuns:20,examples:[[['inside-focus','inside-pointer','composing-escape','escape','outside-focus','outside-pointer']]]});

asyncProperty(['1d6865c'], 'timeline drawers reserve their full shadow gutter and scroll long execution records within the viewport height', [
  fc.integer({min:380,max:1000}),fc.integer({min:300,max:600}),fc.integer({min:18,max:65})
],async(height,width,count)=>{
  await page.setViewportSize({width:width+40,height});await mount('timelineSize',{count,width});await frame();
  const drawer=page.getByTestId('assistant-execution-timeline');
  const geometry=await drawer.evaluate(node=>{const rect=node.getBoundingClientRect(),header=document.querySelector('[data-testid="size-header"]').getBoundingClientRect();
    return {height:rect.height,left:rect.left-header.left,right:header.right-rect.right,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,
      gutter:parseFloat(getComputedStyle(node).getPropertyValue('--shadow-popover-gutter'))};});
  assert.ok(geometry.height<=Math.min(height*.45,384)+1);assert.ok(geometry.scrollHeight>geometry.clientHeight);
  assert.ok(Math.abs(geometry.left-geometry.gutter)<=1);assert.ok(Math.abs(geometry.right-geometry.gutter)<=1);
  await drawer.evaluate(node=>{node.scrollTop=node.scrollHeight;});await page.getByTestId('timeline-row-'+(count-1)).focus();
  const visible=await page.getByTestId('timeline-row-'+(count-1)).evaluate(node=>{const item=node.getBoundingClientRect(),parent=node.closest('[role="region"]').getBoundingClientRect();
    return item.top>=parent.top&&item.bottom<=parent.bottom;});assert.ok(visible);
},{numRuns:20,examples:[[380,300,40],[900,500,65]]});

asyncProperty(['1d6865c'], 'both artifact inspectors reject backdrop dismissal and remain mounted through every pending close attempt', [
  fc.constantFrom('review','stage'),fc.array(fc.constantFrom('escape','button','backdrop'),{minLength:1,maxLength:8}),fc.constantFrom('escape','button')
],async(kind,attempts,finalAction)=>{
  await mount('inspector',{kind});const panel=page.getByTestId('artifact-inspector-panel'),close=page.getByTestId('artifact-inspector-close');
  await expect(panel).toBeVisible();await page.evaluate(()=>window.setInspectorPending(true));await expect(close).toBeDisabled();
  for(const attempt of attempts){
    if(attempt==='escape')await page.keyboard.press('Escape');
    if(attempt==='button')await close.evaluate(node=>node.click());
    if(attempt==='backdrop')await page.getByTestId('artifact-inspector-scrim').dispatchEvent('click');
    assert.equal(await page.evaluate(()=>window.closes),0);await expect(panel).toBeVisible();
  }
  await page.evaluate(()=>window.setInspectorPending(false));await expect(close).toBeEnabled();
  await page.getByTestId('artifact-inspector-scrim').dispatchEvent('click');assert.equal(await page.evaluate(()=>window.closes),0);
  if(finalAction==='escape')await page.keyboard.press('Escape');else await close.click();
  assert.equal(await page.evaluate(()=>window.closes),1);
},{numRuns:20,examples:[['review',['button','escape','backdrop'],'escape'],['stage',['escape','button'],'button']]});

asyncProperty(['1d6865c'], 'settings search keeps native editing keys while compact filtered navigation never selects a hidden section', [
  fc.constantFrom('models','default-model'),fc.array(fc.constantFrom('Home','End','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'),{minLength:1,maxLength:8}),
  fc.integer({min:800,max:1200}),fc.integer({min:440,max:700}),fc.nat({max:999999})
],async(section,keys,wide,compact,suffix)=>{
  await page.setViewportSize({width:wide,height:850});await mount('settings',{section});await page.getByTestId('settings-opener').click();
  const search=page.getByTestId('settings-search');await search.fill('模型');
  for(const key of keys){await search.press(key);await expect(search).toBeFocused();await expect(page.getByTestId('settings-panel')).toHaveAttribute('id','settings-panel-'+section);}
  await page.getByTestId('settings-section-'+section).focus();await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings-panel')).toHaveAttribute('id','settings-panel-'+(section==='models'?'default-model':'models'));
  await page.setViewportSize({width:compact,height:850});await search.fill('Hooks');
  // Compact navigation is now a native tablist rather than the historical select.
  // Preserve the repaired invariant: a filtered-out section cannot look selected.
  const compactTabs=page.getByTestId('settings-section-pills');await expect(compactTabs.locator('[aria-selected=true]')).toHaveCount(0);
  await search.press('Tab');await expect(page.getByTestId('settings-section-hooks')).toBeFocused();await page.keyboard.press('Enter');
  await expect(page.getByTestId('settings-panel')).toHaveAttribute('id','settings-panel-hooks');
  await search.fill('unmatched-generated-'+suffix);await expect(compactTabs.getByRole('tab')).toHaveCount(0);
  await expect(page.getByTestId('settings-search-empty')).toBeVisible();
  await search.fill('');await expect(compactTabs.locator('[aria-selected=true]')).toHaveAttribute('data-section','hooks');
  await page.keyboard.press('Escape');await frame();
},{numRuns:15,examples:[['models',['End','Home','ArrowDown','ArrowUp'],900,640,0]]});
