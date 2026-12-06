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
  directory = await mkdtemp(join(tmpdir(), 'roc-ui-properties-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-base);color:var(--ink-primary)}',
    script: `
      import React,{useState,useRef} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion,domMax} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {SegmentedControl} from './src/renderer/shared/SegmentedControl';
      import {StatusBadge} from './src/renderer/shared/StatusBadge';
      import {formInputClass} from './src/renderer/shared/form-ui';
      import {AnchoredPopover} from './src/renderer/shell/AnchoredPopover';
      import {ModalShell} from './src/renderer/shell/ModalShell';
      import {InspectorPane} from './src/renderer/shell/InspectorPane';
      import {ViewActivity} from './src/renderer/shared/view-activity';
      import {ReadingViewBoundary} from './src/renderer/literature/ReadingViewBoundary';
      import {MessageDisclosureProvider} from './src/renderer/assistant/blocks/disclosure-state';
      import {useActivityBlockState} from './src/renderer/assistant/blocks/use-activity-block-state';
      import {useImportDialogDrafts} from './src/renderer/literature/import-dialog-state';
      import {useLayoutPersistence} from './src/renderer/app/useLayoutPersistence';
      import {readWorkspaceLayout} from './src/renderer/app/ui-state';
      import {ResourceStatus} from './src/renderer/literature/ResourceStatus';
      import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
      import './src/renderer/styles/index.css';
      import './src/renderer/management/management-layout.css';
      import './src/renderer/literature/library-list.css';
      import './src/renderer/literature/rag-studio.css';
      import './src/renderer/literature/reading.css';
      import './src/renderer/literature/pdf-reading.css';
      import './src/renderer/project/project-workspace.css';
      import './src/renderer/shell/chrome.css';
      const root=createRoot(document.getElementById('root'));let serial=0;
      window.readWorkspaceLayout=readWorkspaceLayout;
      function Choice({count,direction}){
        const [value,setValue]=useState('0');
        return <main style={{padding:24}} dir={direction}><SegmentedControl testId="segments" ariaLabel="Generated choice" value={value}
          options={Array.from({length:count},(_,i)=>({value:String(i),label:'Choice '+i}))} onChange={setValue}/></main>;
      }
      function Styles({width,fontSize,compact,selected,scrolling,paragraphs}){
        return <main style={{width,padding:12,fontSize}}>
          <label className="management-search" data-testid="management-search"><svg width="16" height="16" viewBox="0 0 16 16"><circle cx="7" cy="7" r="5"/></svg><input className={formInputClass+' ps-10'} defaultValue="Search input"/></label>
          <div className="library-list" data-compact={compact} style={{height:'auto'}}>
            <label className="library-search" data-testid="library-search"><svg width="16" height="16"/><input aria-label="Library search"/></label>
            <div className="library-list-body" data-scrolling={scrolling}><div className="library-row" data-testid="library-row" data-selected={selected}>
              <div/><button className="library-row-open">A long library title</button><div className="library-row-actions"><button>Action</button></div>
            </div></div></div>
          <label className="rag-query-field" data-testid="rag-search"><svg width="16" height="16"/><input aria-label="Knowledge search"/></label>
          <div className="reading-notes" style={{height:180,width:'100%'}}><div className="reading-note-detail" data-testid="note-scroll">
            <div className="reading-editor" data-mode="rich"><div className="reading-rich-text" data-testid="rich-text"><div className="tiptap">
              {Array.from({length:paragraphs},(_,i)=><p key={i}>Generated note paragraph {i} with preserved reading position.</p>)}
            </div></div></div></div></div>
          <div className="roc-pdf-text-layer" style={{position:'relative',height:80}}><span data-testid="pdf-text" style={{fontSize}}>Generated PDF selection</span></div>
        </main>;
      }
      function Popover({coordinate,x,y}){
        const [open,setOpen]=useState(false);
        window.setPopover=value=>flushSync(()=>setOpen(value));
        return <><button data-testid="outside">Outside</button><AnchoredPopover open={open} onOpenChange={setOpen} label="Generated menu" testId="popover"
          {...(coordinate?{anchor:{x,y}}:{renderTrigger:props=><button {...props} data-testid="popover-trigger" style={{position:'fixed',left:x,top:y}}>Menu</button>})}>
          <div style={{width:140,padding:8}}><button>Menu action</button></div>
        </AnchoredPopover></>;
      }
      function Dialogs({depth}){
        const [opened,setOpened]=useState(0);
        window.closeAllDialogs=()=>flushSync(()=>setOpened(0));
        const child=level=><ModalShell open={opened>=level} title={'Dialog '+level} testId={'dialog-'+level}
          onClose={()=>setOpened(level-1)} returnFocusSelector={level===1?'[data-testid="opener"]':undefined}>
          <button data-testid={'next-'+level} onClick={()=>setOpened(level+1)}>Open next</button>
          <input aria-label={'Field '+level}/>{level<depth?child(level+1):null}
        </ModalShell>;
        return <><button data-testid="opener" onClick={()=>setOpened(1)}>Open parent</button>{child(1)}</>;
      }
      function Inspector(){
        const anchor=useRef(null),[selected,setSelected]=useState(true),[open,setOpen]=useState(true);
        window.selectInspector=value=>flushSync(()=>setSelected(value));window.openInspector=()=>flushSync(()=>setOpen(true));
        return <><button data-testid="outside">Outside</button><div ref={anchor} style={{position:'relative',height:300,width:500}}>
          <ViewActivity active={selected}><InspectorPane open={open} overlay anchorRef={anchor} title="Details" testId="inspector" onClose={()=>setOpen(false)}><input aria-label="Inspector field"/></InspectorPane></ViewActivity>
        </div></>;
      }
      function Reader({details,height}){
        const ref=useRef(null),[state,setState]=useState({active:true,ready:true,identity:'a'});
        window.updateReading=patch=>flushSync(()=>setState(current=>({...current,...patch})));
        return <><button data-testid="outside">Outside</button><div hidden={!state.active}><ReadingViewBoundary selected={state.active} identity={state.identity} containerRef={ref} scrollSelectors={['.generated-reading-scroll']}>
          <section ref={ref}><div className="generated-reading-scroll" style={{height,overflow:'auto'}}>
            {state.active&&state.ready?<div>{Array.from({length:details},(_,i)=><details key={i} data-reading-detail={'detail-'+i}><summary>Detail {i}</summary><div style={{height:30+i*10}}>Receipt {i}</div></details>)}<div style={{height:1500}}>Long reading result</div></div>:null}
          </div></section></ReadingViewBoundary></div></>;
      }
      function Activity(){
        const store=useRef({blocks:new Map(),hasStreamed:false}),[state,setState]=useState({failed:false,mounted:true,generation:0});
        window.activity=value=>flushSync(()=>setState(current=>({...current,...value})));
        function Block({failed}){
          const {open,setOpen}=useActivityBlockState({defaultOpen:false,disclosureKey:'tool',revealOn:failed});
          return <button data-testid="activity-disclosure" aria-expanded={open} onClick={()=>setOpen(!open)}>Details</button>;
        }
        // Stable component identity across updates; key changes model virtual row eviction.
        const BlockRef=useRef(Block);
        return <><input data-testid="outside"/><MessageDisclosureProvider state={store.current}>
          {state.mounted?<BlockRef.current key={state.generation} failed={state.failed}/>:null}
        </MessageDisclosureProvider></>;
      }
      function Draft(){
        const draft=useImportDialogDrafts();window.draft=draft;
        window.toggleMetadata=count=>flushSync(()=>{for(let i=0;i<count;i++)draft.setDocumentMetadataMode(current=>current==='automatic'?'provided':'automatic');});
        return <output data-testid="metadata-mode">{draft.documentMetadataMode}</output>;
      }
      function Layout(){
        const [scope,setScope]=useState({project:'p0',preset:'research'});
        window.switchLayout=(project,preset)=>flushSync(()=>setScope({project,preset}));
        const layout=useLayoutPersistence(scope.preset,scope.project);window.layout=layout;
        return <output data-testid="layout-width">{layout.drawerWidth}</output>;
      }
      function Pipeline({scopeOnly=false}){
        const [state,setState]=useState({status:'ready',generation:0,failed:false,document:null,projectId:'project',itemId:'paper',jobDocumentId:'document'});
        window.pipeline=value=>flushSync(()=>setState(current=>({...current,...value})));
        window.knowledgeCalls??=[];
        const receipt={status:state.status,error:state.status==='error'?'Receipt unavailable':null,data:{},reload:()=>{}};
        const job=state.failed?{id:'job',generation:state.generation,stage:'index',status:'failed',documentId:state.jobDocumentId,errorCode:'index_unavailable'}:null;
        return <WorkspaceScopeProvider value={{projectId:state.projectId,writable:true,client:{},openFileInCanvas:()=>{}}}>
          <input data-testid="outside"/><ResourceStatus itemId={state.itemId} document={state.document} acquisition={{receipt,job,projectPdfPath:null}} onMetadata={()=>{}} onPdf={()=>{}} onParse={()=>{}}
            presentation={scopeOnly?'inspector':'disclosure'} onKnowledge={(target,literature)=>window.knowledgeCalls.push({target,literature})}/>
        </WorkspaceScopeProvider>;
      }
      function Portal({count}){
        return <div className="project-portal" style={{height:'100%'}}><header className="project-portal-heading"><input aria-label="Project search"/><div style={{height:110}}>Search and filters</div></header>
          <main className="project-portal-scroll">{Array.from({length:count},(_,i)=><button key={i} data-testid={'project-'+i} style={{display:'block',height:40}}>Project {i}</button>)}</main></div>;
      }
      const Badge=({fontSize,compact,progress,tone})=><div style={{fontSize,padding:20}}><StatusBadge tone={tone} label="Generated status" compact={compact} progress={progress===null?undefined:progress}/></div>;
      const modes={badge:Badge,choice:Choice,styles:Styles,popover:Popover,dialogs:Dialogs,inspector:Inspector,reader:Reader,activity:Activity,draft:Draft,layout:Layout,pipeline:Pipeline,portal:Portal};
      window.mount=(mode,props={})=>{const Component=modes[mode];flushSync(()=>root.render(<LazyMotion features={domMax}><MotionPreferenceProvider><Component key={++serial} {...props}/></MotionPreferenceProvider></LazyMotion>));};
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:true,width:1000,height:800}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory,'main.cjs')]});
  page = await app.firstWindow(); page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});
after(async () => {try {await app?.close();} finally {if (directory) await rm(directory,{recursive:true,force:true});} assert.deepEqual(errors, []);});
const mount = (mode, props = {}) => page.evaluate(({mode,props}) => window.mount(mode,props), {mode,props});
const theme = fc.constantFrom('light', 'dark');
const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

asyncProperty(['e4ca711'], 'segmented choices paint one capsule for generated switching and animation progress', [
  fc.integer({min: 2, max: 6}), theme, fc.array(fc.record({choice: fc.nat(30), progress: fc.integer({min: 0,max: 100}), press: fc.boolean()}), {minLength: 2, maxLength: 10})
], async (count, appearance, changes) => {
  await page.setViewportSize({width:1000,height:800});
  await page.evaluate(appearance => {document.documentElement.dataset.theme=appearance;},appearance);
  await mount('choice',{count,direction:'ltr'});
  for (const change of changes) {
    const radio=page.getByTestId('segments').getByRole('radio').nth(change.choice%count);
    await radio.hover();
    if(change.press) await page.mouse.down();
    const countPaint=()=>page.getByTestId('segments').evaluate((element,progress)=>{
      for(const animation of element.getAnimations({subtree:true})) {
        if(animation.effect.target?.dataset.selectionId) {animation.pause();animation.currentTime=Number(animation.effect.getTiming().duration)*progress/100;}
      }
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      return [...element.querySelectorAll('*')].filter(node=>{
        const style=getComputedStyle(node);ctx.clearRect(0,0,1,1);ctx.fillStyle=style.backgroundColor;ctx.fillRect(0,0,1,1);
        return ctx.getImageData(0,0,1,1).data[3]>0||style.boxShadow!=='none';
      }).length;
    },change.progress);
    assert.equal(await countPaint(),1);
    if(change.press) await page.mouse.up(); else await radio.click();
    await expect(radio).toHaveAttribute('aria-checked','true');assert.equal(await countPaint(),1);
  }
}, {numRuns: 15});

asyncProperty(['1a46cb4'], 'status marks stay centered across badge modes and inherited text sizes', [
  theme, fc.integer({min: 9,max: 30}), fc.boolean(), fc.constantFrom(null,0,1,2,3), fc.constantFrom('idle','processing','ready','warning','danger')
], async (appearance,fontSize,compact,progress,tone) => {
  await page.evaluate(({appearance,fontSize,compact,progress,tone})=>{
    document.documentElement.dataset.theme=appearance;
    // The fixture uses the production component; parent text metrics are the generated perturbation.
    window.mount('styles',{width:400,fontSize,compact:false,selected:false,scrolling:false,paragraphs:1});
  },{appearance,fontSize,compact,progress,tone});
  // Render StatusBadge through a separate fixture entry without inspecting CSS source.
  await page.evaluate(({fontSize,compact,progress,tone})=>window.mount('badge',{fontSize,compact,progress,tone}),{fontSize,compact,progress,tone});
  const delta=await page.locator('.status-badge').evaluate(element=>{
    const a=element.querySelector('.status-badge__mark').getBoundingClientRect(),b=element.querySelector('.status-badge__dot,.status-badge__progress').getBoundingClientRect();
    return [Math.abs(a.x+a.width/2-b.x-b.width/2),Math.abs(a.y+a.height/2-b.y-b.height/2)];
  });
  assert.ok(delta.every(value=>value<.6),JSON.stringify(delta));
}, {numRuns: 25});

asyncProperty(['3db51d7','8f1bd50','cf73540'], 'search icons retain text clearance and composite fields own exactly one focus ring', [
  theme, fc.integer({min:220,max:650}), fc.integer({min:10,max:22}), fc.constantFrom('ltr','rtl')
], async (appearance,width,fontSize,direction) => {
  await page.setViewportSize({width:900,height:800});
  await page.evaluate(({appearance,direction})=>{document.documentElement.dataset.theme=appearance;document.documentElement.dir=direction;},{appearance,direction});
  await mount('styles',{width,fontSize,paragraphs:1});
  const clearance=await page.getByTestId('management-search').evaluate(element=>{
    const input=element.querySelector('input'),icon=element.querySelector('svg'),s=getComputedStyle(input),a=input.getBoundingClientRect(),b=icon.getBoundingClientRect();
    return s.direction==='rtl' ? b.left-(a.right-parseFloat(s.paddingRight)) : a.left+parseFloat(s.paddingLeft)-b.right;
  });
  assert.ok(clearance>=8,`icon clearance ${clearance}`);
  for(const name of ['library-search','rag-search']) {
    const field=page.getByTestId(name);await field.locator('input').focus();
    await expect(field).toHaveCSS('outline-style','solid');await expect(field.locator('input')).toHaveCSS('outline-style','none');
  }
  await page.evaluate(()=>document.documentElement.dir='ltr');
}, {numRuns:20});

asyncProperty(['8146d01','47e0f25'], 'library hover and selection have one row fill and actions blend into that fill', [
  theme,fc.boolean(),fc.boolean(),fc.boolean(),fc.integer({min:240,max:700})
], async (appearance,compact,selected,scrolling,width) => {
  await page.evaluate(appearance=>document.documentElement.dataset.theme=appearance,appearance);
  await mount('styles',{width,fontSize:14,compact,selected,scrolling,paragraphs:1});
  const row=page.getByTestId('library-row');await row.hover();
  const colors=await row.evaluate(element=>{
    for(const animation of element.getAnimations({subtree:true})) animation.finish();
    const s=getComputedStyle(element),list=element.closest('.library-list'),button=element.querySelector('.library-row-open');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const color=value=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];};
    const base=s.getPropertyValue('--library-row-surface'),action=s.getPropertyValue('--library-row-action-surface');
    const probe=document.createElement('span');list.append(probe);
    probe.style.color=action;const resolved=getComputedStyle(probe).color;
    probe.style.color=base;const resolvedBase=getComputedStyle(probe).color;probe.remove();
    const background=s.backgroundColor;
    ctx.clearRect(0,0,1,1);ctx.fillStyle=resolvedBase;ctx.fillRect(0,0,1,1);ctx.fillStyle=background;ctx.fillRect(0,0,1,1);
    const blended=[...ctx.getImageData(0,0,1,1).data];
    return {row:color(background),button:color(getComputedStyle(button).backgroundColor),action:color(resolved),blended};
  });
  assert.equal(colors.button[3],0,'the title button must not paint a second hover');
  if(scrolling&&!selected) assert.equal(colors.row[3],0,'manual scrolling suppresses unselected hover');
  else assert.ok(colors.action.every((channel,i)=>Math.abs(channel-colors.blended[i])<=2),JSON.stringify(colors));
}, {numRuns:20});

asyncProperty(['515557f','09f02f0'], 'rich notes have one scroll owner and selected PDF overlays keep transparent glyphs', [
  fc.integer({min:8,max:40}),fc.integer({min:220,max:650}),fc.integer({min:12,max:42}),theme
], async (paragraphs,width,fontSize,appearance) => {
  await page.evaluate(appearance=>document.documentElement.dataset.theme=appearance,appearance);
  await mount('styles',{paragraphs,width,fontSize});
  const scroll=page.getByTestId('note-scroll');
  const geometry=await scroll.evaluate(element=>{
    const rich=element.querySelector('.reading-rich-text');element.scrollTop=element.scrollHeight;
    return {overflow:getComputedStyle(rich).overflowY,outer:element.scrollTop,richHeight:rich.clientHeight,richContent:rich.scrollHeight};
  });
  assert.equal(geometry.overflow,'visible');assert.ok(geometry.outer>0);assert.ok(geometry.richContent<=geometry.richHeight+1);
  const selection=await page.getByTestId('pdf-text').evaluate(element=>{
    const range=document.createRange();range.selectNodeContents(element);getSelection().removeAllRanges();getSelection().addRange(range);
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');ctx.fillStyle=getComputedStyle(element,'::selection').color;ctx.fillRect(0,0,1,1);
    return {text:getSelection().toString(),alpha:ctx.getImageData(0,0,1,1).data[3],background:getComputedStyle(element,'::selection').backgroundColor};
  });
  assert.equal(selection.text,'Generated PDF selection');assert.equal(selection.alpha,0);assert.notEqual(selection.background,'rgba(0, 0, 0, 0)');
}, {numRuns:20});

asyncProperty(['bdf452e','06f0339'], 'both popover anchors stay inside the current theme gutter after theme switches', [
  fc.boolean(),fc.integer({min:480,max:1100}),fc.integer({min:350,max:800}),fc.nat(100),fc.nat(100),theme
], async (coordinate,width,height,percentX,percentY,appearance) => {
  await page.setViewportSize({width,height});
  await page.evaluate(appearance=>document.documentElement.dataset.theme=appearance,appearance);
  await mount('popover',{coordinate,x:Math.floor((width-60)*percentX/100),y:Math.floor((height-40)*percentY/100)});
  if(coordinate) await page.evaluate(()=>window.setPopover(true)); else await page.getByTestId('popover-trigger').click();
  const popover=page.getByTestId('popover');await expect(popover).toBeVisible();
  for(const nextTheme of [appearance,appearance==='light'?'dark':'light']) {
    await page.evaluate(nextTheme=>document.documentElement.dataset.theme=nextTheme,nextTheme);await frame();
    await expect.poll(()=>popover.evaluate(element=>{
      const r=element.getBoundingClientRect(),g=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--shadow-popover-gutter'));
      return r.left>=g-1&&r.top>=g-1&&r.right<=innerWidth-g+1&&r.bottom<=innerHeight-g+1;
    })).toBe(true);
  }
  await page.keyboard.press('Escape');await expect(popover).toBeHidden();
}, {numRuns:20});

asyncProperty(['5526e80','022f2c4'], 'nested dialogs give Escape to the top owner and simultaneous close restores the original opener', [
  fc.integer({min:2,max:4}),fc.boolean(),theme
], async (depth,escapeFirst,appearance) => {
  await page.setViewportSize({width:1000,height:800});await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(appearance=>document.documentElement.dataset.theme=appearance,appearance);await mount('dialogs',{depth});
  await page.getByTestId('opener').click();
  for(let i=1;i<depth;i++) await page.getByTestId('next-'+i).click();
  await expect(page.getByTestId('dialog-'+depth+'-panel')).toBeVisible();
  if(escapeFirst) {
    await page.keyboard.press('Escape');await expect(page.getByTestId('dialog-'+depth)).toBeHidden();
    await expect(page.getByTestId('dialog-'+(depth-1)+'-panel')).toBeVisible();
  }
  await page.evaluate(()=>window.closeAllDialogs());
  await expect(page.getByTestId('opener')).toBeFocused();
  await page.getByTestId('opener').click();await expect(page.getByTestId('dialog-1-panel')).toBeVisible();
}, {numRuns:12});

asyncProperty(['c24bdd8'], 'hidden inspector portals stop being visible or interactive and can reopen on selection', [
  fc.array(fc.boolean(),{minLength:2,maxLength:10})
], async selections => {
  await page.setViewportSize({width:900,height:700});await mount('inspector');
  await expect(page.getByTestId('inspector')).toBeVisible();
  for(const selected of [false,...selections,true]) {
    await page.evaluate(selected=>window.selectInspector(selected),selected);
    if(selected) {await page.evaluate(()=>window.openInspector());await expect(page.getByTestId('inspector')).toBeVisible();}
    else {await expect(page.getByTestId('inspector')).toBeHidden();await page.getByTestId('outside').focus();await expect(page.getByTestId('outside')).toBeFocused();}
  }
}, {numRuns:12});

asyncProperty(['1ce49a5','4e6f4d9'], 'late reading content restores generated disclosure subsets before the saved scroll without taking focus', [
  fc.array(fc.boolean(),{minLength:1,maxLength:6}),fc.integer({min:80,max:500}),fc.boolean()
], async (opened,position,cancel) => {
  await page.setViewportSize({width:900,height:700});await mount('reader',{details:opened.length,height:130});
  await page.evaluate(opened=>[...document.querySelectorAll('details')].forEach((element,i)=>element.open=opened[i]),opened);await frame();
  await page.evaluate(position=>{document.querySelector('.generated-reading-scroll').scrollTop=position;window.updateReading({active:false});},position);
  await page.getByTestId('outside').focus();await page.evaluate(()=>window.updateReading({active:true,ready:false}));
  if(cancel) await page.locator('section').dispatchEvent('wheel',{deltaY:40});
  await page.evaluate(()=>window.updateReading({ready:true}));
  const scroll=page.locator('.generated-reading-scroll');
  await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBe(cancel?0:position);
  if(!cancel) assert.deepEqual(await page.locator('details').evaluateAll(elements=>elements.map(element=>element.open)),opened);
  await expect(page.getByTestId('outside')).toBeFocused();
}, {numRuns:20});

asyncProperty(['786a08b','ad235c6'], 'new failure edges disclose once while manual collapse and focus survive virtual remounts', [
  fc.array(fc.integer({min:1,max:4}),{minLength:1,maxLength:6})
], async retries => {
  await mount('activity');await page.getByTestId('outside').focus();let generation=0;
  for(const updates of retries) {
    await page.evaluate(()=>window.activity({failed:false}));await page.evaluate(()=>window.activity({failed:true}));
    await expect(page.getByTestId('activity-disclosure')).toHaveAttribute('aria-expanded','true');
    await expect(page.getByTestId('outside')).toBeFocused();
    await page.getByTestId('activity-disclosure').click();await page.getByTestId('outside').focus();
    for(let i=0;i<updates;i++) await page.evaluate(generation=>window.activity({failed:true,generation}),++generation);
    await expect(page.getByTestId('activity-disclosure')).toHaveAttribute('aria-expanded','false');
    await expect(page.getByTestId('outside')).toBeFocused();
  }
}, {numRuns:15});

asyncProperty(['4e6f4d9'], 'batched metadata-mode functional inputs compose in reducer order', [
  fc.array(fc.integer({min:1,max:12}),{minLength:2,maxLength:20})
], async batches => {
  await mount('draft');let toggles=0;
  for(const count of batches) {await page.evaluate(count=>window.toggleMetadata(count),count);toggles+=count;
    await expect(page.getByTestId('metadata-mode')).toHaveText(toggles%2?'provided':'automatic');}
}, {numRuns:25});

asyncProperty(['165db1e'], 'layout cache writes survive project switches and cancelled resize sessions', [
  fc.array(fc.record({project:fc.integer({min:0,max:3}),width:fc.integer({min:160,max:450}),cancel:fc.boolean()}),{minLength:3,maxLength:20})
], async operations => {
  await page.setViewportSize({width:1800,height:900});await page.evaluate(()=>localStorage.clear());await mount('layout');
  const widths=new Map();
  for(const operation of operations) {
    const project='p'+operation.project,before=widths.get(project)??232;
    await page.evaluate(project=>window.switchLayout(project,'research'),project);
    await page.evaluate(({width,cancel})=>{window.layout.setResizing(true);window.layout.resizeDrawer(width);},operation);
    await page.evaluate(cancel=>window.layout.setResizing(false,cancel),operation.cancel);
    if(!operation.cancel) widths.set(project,Math.min(340,Math.max(200,operation.width)));
    await expect(page.getByTestId('layout-width')).toHaveText(String(operation.cancel?before:widths.get(project)));
    assert.equal(await page.evaluate(project=>window.readWorkspaceLayout(project,'research').sidebarWidth,project),widths.get(project)??232);
  }
}, {numRuns:20});

asyncProperty(['1d6865c'], 'responsive layout changes at 1100 and 1440 while leaving the minimum canvas room inline', [
  fc.array(fc.oneof(fc.constantFrom(1079,1080,1099,1100,1439,1440),fc.integer({min:540,max:2000})),{minLength:3,maxLength:12}),
  fc.integer({min:200,max:340}),fc.integer({min:320,max:640})
], async (widths,sidebar,assistant) => {
  await page.setViewportSize({width:1800,height:800});await page.evaluate(()=>localStorage.clear());await mount('layout');
  await page.evaluate(({sidebar,assistant})=>{window.layout.resizeDrawer(sidebar);window.layout.resizeAssistant(assistant);},{sidebar,assistant});
  for(const width of [1099,1100,1439,1440,...widths]) {
    await page.setViewportSize({width,height:800});
    await frame();
    const mode=width>=1440?'wide':width>=1100?'balanced':'drawers';
    await expect.poll(()=>page.evaluate(()=>window.layout.mode)).toBe(mode);
    const state=await page.evaluate(()=>{const l=window.layout;return {drawerOpen:l.drawerOpen,drawerFloating:l.drawerFloating,assistantFloating:l.assistantFloating,drawerWidth:l.drawerWidth,assistantWidth:l.assistantWidth};});
    assert.equal(state.drawerFloating,width<1100);
    assert.equal(state.drawerWidth,Math.min(sidebar,Math.max(200,width-52-760)));
    assert.equal(state.drawerOpen,width>=1100);
    assert.equal(state.assistantFloating,mode!=='wide'||width-52-state.drawerWidth-state.assistantWidth<760);
    if(!state.assistantFloating) assert.ok(width-52-state.drawerWidth-state.assistantWidth>=760);
  }
}, {numRuns:15,examples:[[[1080,1099,1100,1439,1440],232,360]]});

asyncProperty(['4d5ea75'], 'resource knowledge actions preserve the current item and prefer hydrated document scope over the job fallback', [
  fc.array(fc.record({project:fc.option(fc.integer({min:0,max:3}),{nil:null}),item:fc.integer({min:0,max:8}),
    document:fc.option(fc.integer({min:0,max:8}),{nil:null}),jobDocument:fc.option(fc.integer({min:0,max:8}),{nil:null}),
    job:fc.boolean(),target:fc.constantFrom('index','wiki')}),{minLength:3,maxLength:10})
], async operations => {
  await page.setViewportSize({width:1000,height:800});await mount('pipeline',{scopeOnly:true});
  await page.evaluate(()=>window.knowledgeCalls=[]);const calls=[];
  for(const operation of operations) {
    const projectId=operation.project===null?null:'project-'+operation.project,itemId='item-'+operation.item;
    const documentId=operation.document===null?null:'document-'+operation.document;
    const jobDocumentId=operation.jobDocument===null?null:'job-document-'+operation.jobDocument;
    await page.evaluate(({projectId,itemId,documentId,jobDocumentId,failed})=>window.pipeline({projectId,itemId,document:documentId===null?null:{id:documentId,status:'ready',currentParseId:'parse'},jobDocumentId,failed}),
      {projectId,itemId,documentId,jobDocumentId,failed:operation.job});
    await page.getByTestId('pipeline-stage-'+operation.target).click();
    const action=page.getByRole('button',{name:operation.target==='index'?'查看索引任务':'查看知识页'});
    if(projectId===null) await expect(action).toBeDisabled();
    else {await action.click();calls.push({target:operation.target,literature:{libraryItemId:itemId,documentId:documentId??(operation.job?jobDocumentId:null)}});}
    assert.deepEqual(await page.evaluate(()=>window.knowledgeCalls),calls);
  }
}, {numRuns:15});

asyncProperty(['97febdb'], 'pipeline read failures open once and new processing generations preserve selected detail focus', [
  fc.integer({min:1,max:6}),fc.integer({min:1,max:5})
], async (reloads,generations) => {
  await page.setViewportSize({width:1000,height:800});await mount('pipeline');await page.getByTestId('outside').focus();
  const details=page.getByTestId('reader-resource-status');
  await page.evaluate(()=>window.pipeline({status:'error'}));await expect(details).toHaveJSProperty('open',true);
  await expect(page.getByTestId('outside')).toBeFocused();await details.locator('summary').click();
  await expect(details).toHaveJSProperty('open',false);
  for(let i=0;i<reloads;i++) {await page.evaluate(()=>window.pipeline({status:'loading'}));await page.evaluate(()=>window.pipeline({status:'error'}));await expect(details).toHaveJSProperty('open',false);}
  await page.evaluate(()=>window.pipeline({status:'ready'}));
  for(let generation=0;generation<generations;generation++) {
    await page.evaluate(generation=>window.pipeline({failed:true,generation,status:'ready'}),generation);
    await expect(details).toHaveJSProperty('open',true);
    const action=page.getByRole('button',{name:'查看索引任务'});await action.focus();
    await page.evaluate(()=>window.pipeline({document:{id:'document',status:'ready',currentParseId:'parse'}}));
    await expect(action).toBeFocused();
    await details.locator('summary').click();
    await expect(details).toHaveJSProperty('open',false);
  }
}, {numRuns:12});

asyncProperty(['75405a3','135c68b'], 'short project navigation scrolls search away and reaches the last generated result', [
  fc.integer({min:220,max:390}),fc.integer({min:480,max:850}),fc.integer({min:8,max:30})
], async (height,width,count) => {
  await page.setViewportSize({width,height});await mount('portal',{count});
  const last=page.getByTestId('project-'+(count-1));await last.focus();await last.scrollIntoViewIfNeeded();
  const metrics=await last.evaluate(element=>{
    const host=element.closest('.project-portal'),r=element.getBoundingClientRect();
    return {host:host.scrollTop,top:r.top,bottom:r.bottom,height:innerHeight,overflow:getComputedStyle(element.closest('.project-portal-scroll')).overflowY};
  });
  assert.ok(metrics.host>0);assert.equal(metrics.overflow,'visible');assert.ok(metrics.top>=0&&metrics.bottom<=metrics.height+1,JSON.stringify(metrics));
}, {numRuns:20});
