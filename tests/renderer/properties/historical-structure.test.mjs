import {after,before} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import tailwindcss from '@tailwindcss/vite';
import {_electron,expect} from '../fixtures/electron.mjs';
import {buildViteRenderer} from '../fixtures/build-vite-renderer.mjs';
import {fc,asyncProperty} from '../../property-support.mjs';

let directory,app,page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-structure-properties-'));
  const controlled={
    '/app/workspace-controller.ts': `export function useWorkspaceController(client,route){
      const project=route.projectId===null?null:{id:route.projectId,title:'Generated project',status:'active',workspacePath:'/workspace'};
      return {currentProject:{status:'ready',data:project,error:null,reload:()=>{}},projects:[],project,projectName:project?.title??null,
        projectWritable:true,projectLoadFailed:false,inProject:project!==null,boundWorkspace:{path:'/workspace',status:'ready',error:null,rebind:()=>{}},
        workspaceBinding:{bind:()=>{},pending:false,error:null},gitSummary:{branch:'main',changes:0},literature:{items:[]}};
    }`,
    '/app/run-attention-controller.ts': `export function useRunAttentionController(){return {assistantThreadId:null,setAssistantThreadId:()=>{},assistantRunning:false,
      setAssistantRunning:()=>{},assistantMounted:true,assistantSeed:null,setAssistantSeed:()=>{},taskCenter:{label:'Tasks',summary:null},deleteThread:()=>{}};}`,
    '/app/panel-controller.ts': `export function usePanelController(client,navigation,layout){
      window.shellLayout=layout;window.shellNavigate=patch=>navigation.navigate({...navigation.route,...patch});
      const noop=()=>{};
      return {scope:{},managementScope:{},managementStoresScopeKey:'generated',managementStoresEnabled:false,artifactSelection:null,
        openSearch:noop,openView:noop,openManagementSection:noop,openProject:id=>navigation.navigate({...navigation.route,projectId:id}),openSettings:noop,
        openTask:noop,openArtifact:noop,openReviewInspector:noop,openFileInCanvas:noop,openFirstSteps:noop,openLiterature:noop,selectThread:noop};
    }`,
    '/management/management-stores-provider.tsx': `export const ManagementStoresProvider=({children})=>children;`,
    '/app/OverlayHost.tsx': `export const OverlayHost=()=>null;export const ArtifactDock=()=>null;`,
    '/shell/ContextDrawer.tsx': `import React from 'react';import {useViewSelected} from '../shared/view-activity';
      export function ContextDrawer(){const selected=useViewSelected();return <input data-testid="sidebar-probe" data-selected={selected} aria-label="Sidebar field"/>;}`,
    '/assistant/AssistantPanel.tsx': `import React from 'react';import {useViewSelected} from '../shared/view-activity';
      export function AssistantPanel(){const selected=useViewSelected();return <input data-testid="assistant-probe" data-selected={selected} aria-label="Assistant field"/>;}`,
    '/project/ProjectPortalView.tsx': `import React from 'react';export const ProjectPortalView=()=> <p>Generated project portal</p>;`
  };
  await buildViteRenderer({directory,plugins:[tailwindcss(),{
    name:'controlled-structure-leaves',enforce:'pre',
    async load(id){
      const key=Object.keys(controlled).find(suffix=>id.endsWith(suffix));
      if(key)return controlled[key];
      if(id.endsWith('/app/view-registry.ts')){
        // Keep registry/loading/retention production code; substitute only feature leaves.
        const source=await readFile(id,'utf8');
        const rewritten=source.replace(/const viewLoaders: Record<AppViewId, \(\) => Promise<ViewModule>> = \{[\s\S]*?\n\};/u,
          `const viewLoaders: Record<AppViewId, () => Promise<ViewModule>> = {
            overview:()=>window.fixtureView('overview'),library:()=>window.fixtureView('library'),
            writing:()=>window.fixtureView('writing'),runs:()=>window.fixtureView('runs')};`);
        assert.notEqual(rewritten,source,'fixture must replace the leaf importers');return rewritten;
      }
    }
  }],style:'html,body,#root{height:100%;margin:0}',script:`
    import React,{useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,domMax} from 'motion/react';
    import {AppShellContent} from './src/renderer/app/AppShellContent';
    import {ViewContent} from './src/renderer/app/ViewContent';
    import {usePreventCanvasEviction} from './src/renderer/app/canvas-retention-scope';
    import {ListMotion} from './src/renderer/shared/ListMotion';
    import {SharedTitle} from './src/renderer/shared/SharedTitle';
    import {useSharedNavigation} from './src/renderer/shared/use-shared-navigation';
    import {useContentHandoff} from './src/renderer/shared/use-content-handoff';
    import {changeWorkspaceLayout} from './src/renderer/app/workspace-layout-motion';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import './src/renderer/styles/index.css';
    import './src/renderer/shell/chrome.css';
    window.captures=[];
    for(const prototype of [Document.prototype,Element.prototype]){
      const start=prototype.startViewTransition;
      prototype.startViewTransition=function(update){
        const root=this;
        const entry={root,skipped:false,finished:false,conflicts:window.captures.filter(other=>!other.skipped&&!other.finished&&
          (other.root.contains(root)||root.contains(other.root))).length};
        const hold=window.holdNextCapture;window.holdNextCapture=false;
        const transition=start.call(root,hold?()=>new Promise(resolve=>{window.releaseCapture=()=>resolve(update());}):update);
        entry.transition=transition;const skip=transition.skipTransition.bind(transition);
        transition.skipTransition=()=>{entry.skipped=true;skip();};window.captures.push(entry);
        transition.ready.then(()=>requestAnimationFrame(()=>{
          if(entry.skipped||entry.finished)return;
          for(const animation of root.getAnimations({subtree:true}))if(animation.effect?.pseudoElement){animation.pause();animation.currentTime=60;}
          entry.ready=true;
        }),()=>{});
        transition.finished.then(()=>{entry.finished=true;},()=>{entry.finished=true;});return transition;
      };
    }
    window.fixtureView=view=>Promise.resolve({default:()=>{
      const [draft,setDraft]=useState('');usePreventCanvasEviction(draft!=='');
      const id=useRef(++window.nextMount);
      return <section data-testid={'retained-'+view} data-mount={id.current}>
        <input aria-label={'Draft '+view} value={draft} onChange={event=>setDraft(event.target.value)}/>
      </section>;
    }});
    function Retention(){
      const [view,setView]=useState('library');window.selectRetained=view=>flushSync(()=>setView(view));
      return <main style={{height:440}}><ViewContent view={view} projectId="fixture"/></main>;
    }
    const client={api:{app:{getStatus:async()=>({ok:true,data:{mode:'normal',appearance:{resolvedTheme:window.appearance??'light',themeSource:'system',accentColor:'#007aff',
      inForcedColorsMode:false,shouldUseHighContrastColors:false,prefersReducedTransparency:false}}}),onAppearanceUpdated:()=>()=>{}},window:{onHidden:()=>()=>{}}}};
    const windowState={error:null,reload:()=>{}};
    function List({name}){
      const regionRef=useRef(null),[ids,setIds]=useState(['a','b','c','d']);window['change'+name]=ids=>flushSync(()=>setIds(ids));
      return <div ref={regionRef} data-testid={name} style={{width:280,height:220,overflow:'auto'}}><ListMotion regionRef={regionRef} ids={ids} scope={name}>
        {ids.map(id=><button key={id} data-motion-row={name+id} data-testid={name+id} style={{display:'block',height:40,width:240}}
          onClick={event=>window.clicked={id,trusted:event.isTrusted}}><SharedTitle>{name+' '+id}</SharedTitle></button>)}
      </ListMotion></div>;
    }
    function Captures(){
      const source=useRef(null),target=useRef(null),regionRef=useRef(null);
      const [selected,setSelected]=useState(false),[tab,setTab]=useState(0),[wide,setWide]=useState(false);
      const navigation=useSharedNavigation({scopeKey:'fixture',active:true});
      const content=useContentHandoff({scopeKey:'fixture',active:true,regionRef});
      window.navigateCapture=()=>navigation.run(()=>setSelected(value=>!value),{from:()=>({title:source.current}),to:()=>({title:target.current}),focus:()=>target.current.focus()});
      window.handoffCapture=()=>content.run(()=>setTab(value=>value+1));window.layoutCapture=()=>changeWorkspaceLayout(()=>setWide(value=>!value));
      return <main data-testid="canvas-column" style={{width:wide?760:700,height:540,padding:24}}>
        <h1 ref={source}><SharedTitle>Shared title</SharedTitle></h1><h2 ref={target} tabIndex={-1} data-testid="capture-target"><SharedTitle>Shared title</SharedTitle></h2>
        <output data-testid="capture-selected">{String(selected)}</output><section ref={regionRef} style={{display:'flex',width:600,height:260}}>
          <div><output data-testid="capture-tab">{tab}</output><List name="first"/></div><List name="second"/>
        </section></main>;
    }
    const root=createRoot(document.getElementById('root'));let serial=0;window.nextMount=0;
    window.finishCaptures=()=>{for(const entry of window.captures){if(!entry.finished)entry.transition.skipTransition();}window.releaseCapture?.();};
    window.mount=(mode,props={})=>{
      window.finishCaptures();flushSync(()=>root.render(null));window.captures=[];window.clicked=null;window.releaseCapture=null;
      if(mode==='shell'){
        localStorage.clear();window.appearance=props.appearance;document.documentElement.style.fontSize=props.fontSize+'px';
        history.replaceState(null,'','?project=fixture&view=library&assistant='+(props.assistant?1:0));
      }else document.documentElement.style.fontSize='16px';
      const Component=mode==='shell'?()=> <AppShellContent client={client} windowState={windowState}/>:mode==='retention'?Retention:Captures;
      flushSync(()=>root.render(<LazyMotion features={domMax}><MotionPreferenceProvider><Component key={++serial}/></MotionPreferenceProvider></LazyMotion>));
    };
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:1200,height:800}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});page=await app.firstWindow();page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(error.message));await page.waitForFunction(()=>typeof window.mount==='function');
});
after(async()=>{try{await page?.evaluate(()=>window.finishCaptures());await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});
const mount=(mode,props={})=>page.evaluate(({mode,props})=>window.mount(mode,props),{mode,props});
const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));

asyncProperty(['04fd486'], 'focused skip navigation clears the real titlebar across viewport theme and text metrics and reaches the canvas',[
  fc.integer({min:480,max:1900}),fc.integer({min:260,max:950}),fc.constantFrom('light','dark'),fc.integer({min:12,max:20})
],async(width,height,appearance,fontSize)=>{
  await page.emulateMedia({reducedMotion:'reduce'});await page.setViewportSize({width,height});await mount('shell',{appearance,fontSize,assistant:false});
  await expect(page.getByTestId('roc-app')).toBeVisible();const canvas=page.getByTestId('canvas-column');await expect(canvas).not.toHaveAttribute('inert');
  const skip=page.getByTestId('skip-to-canvas');await skip.focus();await expect(skip).toBeFocused();
  const a=await skip.boundingBox(),b=await page.getByTestId('titlebar').boundingBox();
  assert.ok(a&&b&&a.y>=b.y+b.height+4,JSON.stringify({skip:a,titlebar:b}));assert.ok(a.y+a.height<=height);
  await page.keyboard.press('Enter');await expect(canvas).toBeFocused();
},{numRuns:20});

asyncProperty(['1d6865c'], 'occluded workspace drawers and assistant panes publish inactive views and leave only their owner interactive',[
  fc.array(fc.record({width:fc.oneof(fc.constantFrom(1099,1100,1439,1440),fc.integer({min:540,max:1900})),drawer:fc.boolean(),assistant:fc.boolean()}),{minLength:3,maxLength:9})
],async(operations)=>{
  await page.emulateMedia({reducedMotion:'reduce'});await page.setViewportSize({width:1400,height:800});await mount('shell',{appearance:'light',fontSize:16,assistant:false});
  await expect(page.getByTestId('roc-app')).toBeVisible();
  for(const operation of operations){
    await page.setViewportSize({width:operation.width,height:800});
    const mode=operation.width>=1440?'wide':operation.width>=1100?'balanced':'drawers';
    await expect(page.getByTestId('workspace-layout')).toHaveAttribute('data-layout-mode',mode);
    await page.evaluate(({drawer,assistant})=>{window.shellLayout.setDrawerOpen(drawer);window.shellNavigate({assistantOpen:assistant});},operation);
    await expect(page.getByTestId('titlebar-toggle-assistant')).toHaveAttribute('aria-pressed',String(operation.assistant&&!(mode==='drawers'&&operation.drawer)));
    await expect(page.getByTestId('titlebar-toggle-sidebar')).toHaveAttribute('aria-pressed',String(operation.drawer));
    await frame();
    const state=await page.evaluate(()=>{const layout=window.shellLayout;return {drawerOpen:layout.drawerOpen,drawerFloating:layout.drawerFloating,assistantFloating:layout.assistantFloating};});
    const drawerOverlay=state.drawerOpen&&state.drawerFloating;
    const assistantVisible=operation.assistant&&!(state.assistantFloating&&drawerOverlay);
    const rightOverlay=assistantVisible&&state.assistantFloating;
    const sidebar=page.locator('[data-workspace-pane="sidebar"]'),assistant=page.locator('[data-workspace-pane="assistant"]');
    assert.equal(await sidebar.evaluate(element=>element.inert),!operation.drawer||rightOverlay);
    assert.equal(await assistant.evaluate(element=>element.inert),!assistantVisible||drawerOverlay);
    assert.equal(await page.getByTestId('sidebar-probe').getAttribute('data-selected'),String(operation.drawer&&!rightOverlay));
    assert.equal(await page.getByTestId('assistant-probe').getAttribute('data-selected'),String(assistantVisible&&!drawerOverlay));
    assert.equal(await page.getByTestId('canvas-column').evaluate(element=>element.inert),drawerOverlay||rightOverlay);
  }
},{numRuns:12});

asyncProperty(['c24bdd8'], 'canvas navigation evicts only excess clean hosts while every generated dirty draft keeps its mounted identity',[
  fc.array(fc.record({view:fc.constantFrom('library','writing','runs','overview'),edit:fc.boolean(),clear:fc.boolean(),text:fc.string({minLength:1,maxLength:35})}),{minLength:4,maxLength:15})
],async(operations)=>{
  await page.emulateMedia({reducedMotion:'reduce'});await mount('retention');const drafts=new Map(),identities=new Map();
  for(const operation of [{view:'library',edit:true,clear:false,text:'protected'},...operations]){
    await page.evaluate(view=>window.selectRetained(view),operation.view);
    const host=page.getByTestId('retained-'+operation.view);await expect(host).toBeVisible();await frame();
    const old=drafts.get(operation.view)??'';
    if(old!=='')assert.equal(await host.getAttribute('data-mount'),identities.get(operation.view));
    await expect(page.getByLabel('Draft '+operation.view)).toHaveValue(old);
    const next=operation.clear?'':operation.edit?operation.text:old;
    if(next!==old)await page.getByLabel('Draft '+operation.view).fill(next);
    drafts.set(operation.view,next);identities.set(operation.view,await host.getAttribute('data-mount'));await frame();
    const retained=await page.locator('[data-testid^="retained-"]').evaluateAll(elements=>elements.map(element=>({view:element.dataset.testid.slice(9),mount:element.dataset.mount,value:element.querySelector('input').value,visible:element.getClientRects().length>0})));
    assert.equal(retained.filter(item=>item.visible).length,1);
    for(const [view,text]of drafts)if(text!==''){
      const saved=retained.find(item=>item.view===view);assert.ok(saved,'protected '+view);assert.equal(saved.value,text);assert.equal(saved.mount,identities.get(view));
    }
    const inactiveClean=retained.filter(item=>item.view!==operation.view&&item.value==='');
    assert.ok(inactiveClean.length<=1);assert.ok(!inactiveClean.some(item=>item.view==='overview'));
  }
},{numRuns:15});

async function capture(action,payload){
  const previous=await page.evaluate(()=>window.captures.length);
  await page.evaluate(({action,payload})=>{if(action==='first'||action==='second')window['change'+action](payload);else window[action+'Capture']();},{action,payload});
  await page.waitForFunction(previous=>window.captures.length>previous&&window.captures.at(-1).ready,previous);return previous;
}
const permutation=fc.shuffledSubarray(['a','b','c','d'],{minLength:2,maxLength:4});
asyncProperty(['4e6f4d9'], 'native sibling captures coexist while every generated ancestor takeover settles overlapping scopes before capture',[
  fc.array(fc.record({first:permutation,second:permutation,takeover:fc.constantFrom('navigate','handoff','layout')}),{minLength:1,maxLength:5})
],async(operations)=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await page.setViewportSize({width:1100,height:750});await mount('captures');
  let firstIds=['a','b','c','d'],secondIds=['a','b','c','d'],tab=0,selected=false;
  for(const operation of operations){
    const first=operation.first.join()===firstIds.join()?[...operation.first].reverse():operation.first;
    const second=operation.second.join()===secondIds.join()?[...operation.second].reverse():operation.second;
    const a=await capture('first',first),b=await capture('second',second);firstIds=first;secondIds=second;
    assert.deepEqual(await page.evaluate(indices=>indices.map(index=>window.captures[index].skipped),[a,b]),[false,false]);
    await capture(operation.takeover);
    assert.deepEqual(await page.evaluate(indices=>indices.map(index=>window.captures[index].skipped),[a,b]),[true,true]);
    if(operation.takeover==='navigate')selected=!selected;else if(operation.takeover==='handoff')tab++;
    await expect(page.getByTestId('capture-tab')).toHaveText(String(tab));await expect(page.getByTestId('capture-selected')).toHaveText(String(selected));
    assert.ok(await page.evaluate(()=>window.captures.every(entry=>entry.conflicts===0)));
    // Release the deliberately paused snapshot before checking the recovered live controls.
    await page.evaluate(()=>window.finishCaptures());await frame();
    const button=page.getByTestId('first'+first[0]);await button.click();assert.deepEqual(await page.evaluate(()=>window.clicked),{id:first[0],trusted:true});
  }
  await page.evaluate(()=>window.finishCaptures());
},{numRuns:12});

asyncProperty(['4e6f4d9'], 'taking over a deferred native callback commits each generated logical handoff exactly once',[
  fc.integer({min:1,max:8}),fc.boolean()
],async(count,navigateFirst)=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await page.setViewportSize({width:1100,height:750});await mount('captures');let tab=0,selected=false;
  for(let i=0;i<count;i++){
    const pending=navigateFirst?'navigate':'handoff',takeover=navigateFirst?'handoff':'navigate';
    await page.evaluate(pending=>{window.releaseCapture=null;window.holdNextCapture=true;window[pending+'Capture']();},pending);
    // A document capture suspends animation frames until this callback settles.
    // Poll tasks so the test can perform the takeover before Chromium's fallback.
    await page.waitForFunction(()=>typeof window.releaseCapture==='function',null,{polling:10});
    await page.evaluate(takeover=>window[takeover+'Capture'](),takeover);tab++;selected=!selected;
    await expect(page.getByTestId('capture-tab')).toHaveText(String(tab));await expect(page.getByTestId('capture-selected')).toHaveText(String(selected));
    await page.evaluate(()=>window.releaseCapture());await frame();
    await expect(page.getByTestId('capture-tab')).toHaveText(String(tab));await expect(page.getByTestId('capture-selected')).toHaveText(String(selected));
    assert.ok(await page.evaluate(()=>window.captures.every(entry=>entry.conflicts===0)));
    await page.evaluate(()=>window.finishCaptures());await frame();
  }
},{numRuns:12,examples:[[1,true],[1,false]]});
