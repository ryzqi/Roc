import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
const clipSource = await readFile('scripts/ui-audit/clip-audit.js','utf8');
const artifacts = process.env.ROC_UI_CAPTURE_DIR ?? join(process.cwd(), '.artifacts/inline-command-bar');
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-inline-command-bar-'));
  await mkdir(artifacts, {recursive:true});
  await buildViteRenderer({directory, plugins:[tailwindcss()],
    style:'html,body,#root{height:100%;margin:0}body{background:var(--surface-app)}',
    script:`
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {InlineCommandBar} from './src/renderer/canvas/InlineCommandBar';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {ViewActivity} from './src/renderer/shared/view-activity';
      import './src/renderer/styles/index.css';
      window.selection={filePath:'notes.tex',selectionText:'Selected paragraph',lineRange:{start:2,end:2},source:'workspace-file'};
      window.calls=[];
      function Fixture(){
        const [state,setState]=useState({selection:window.selection,anchor:{x:120,y:160},proposal:null,active:true,busy:false});
        window.patchInline=patch=>flushSync(()=>setState(value=>({...value,...patch})));
        const close=()=>setState(value=>({...value,selection:null,anchor:null,proposal:null}));
        const record=(kind,...args)=>window.calls.push({kind,args});
        return <ViewActivity active={state.active}>
          <div tabIndex={0} data-testid="latex-source-editor" style={{margin:40}}>Selected paragraph</div>
          <button data-testid="background-action" style={{position:'absolute',left:700,top:40}}>Background action</button>
          <InlineCommandBar selection={state.selection} anchor={state.anchor} proposal={state.proposal} busy={state.busy}
            onAction={(action,selection)=>record('action',action,selection)}
            onDismiss={()=>{record('dismiss');close();}}
            onApplyReplacement={(selection,text)=>{record('apply',selection,text);close();return true;}}
            onAcceptProposal={()=>record('accept',state.proposal?.requestId)}
            onRejectProposal={()=>{record('reject',state.proposal?.requestId);setState(value=>({...value,proposal:null}));}}/>
        </ViewActivity>;
      }
      const root=createRoot(document.getElementById('root'));let epoch=0;
      window.mountInline=()=>{window.calls=[];flushSync(()=>root.render(<MotionPreferenceProvider><Fixture key={++epoch}/></MotionPreferenceProvider>));};
      window.mountInline();
    `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:880,height:640,titleBarStyle:'hiddenInset',
      webPreferences:{backgroundThrottling:false}}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(()=>typeof window.mountInline==='function');
});
after(async()=>{
  try {await app?.close();} finally {if(directory)await rm(directory,{recursive:true,force:true});}
  assert.deepEqual(errors,[]);
});
const bar = () => page.getByTestId('inline-command-bar');
const audit = async name => {
  const result = await page.evaluate(source=>(0,eval)(source)({viewport:true}),clipSource);
  assert.equal(result.cut,0,JSON.stringify(result.issues));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await writeFile(join(artifacts,name+'-clip.json'),JSON.stringify(result,null,2)+'\n');
  await page.screenshot({path:join(artifacts,name+'.png')});
};
const fresh = async (reduced=false) => {
  await page.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'});
  await page.evaluate(()=>{document.documentElement.dataset.theme='light';window.mountInline();});
  await expect(bar().locator('.anchored-popover-surface')).toHaveCSS('opacity','1');
};

test('clearing selection, anchor or selected text retains the same inert exit surface at its last valid point',async()=>{
  for(const reason of ['selection','anchor','empty']){
    await fresh();
    if(reason==='selection')await audit('toolbar-light');
    const result=await page.evaluate(reason=>{
      const root=document.querySelector('[data-testid=inline-command-bar]');
      const surface=root.querySelector('.anchored-popover-surface');
      const bounds=root.getBoundingClientRect().toJSON(),text=root.textContent;
      window.patchInline(reason==='empty'?{selection:{...window.selection,selectionText:' '}}:{[reason]:null});
      root.querySelector('[data-testid=inline-command-explain]').click();
      root.querySelector('[data-testid=inline-command-edit-selection]').click();
      root.querySelector('[aria-label="关闭文本选区命令"]').click();
      return {same:root===document.querySelector('[data-testid=inline-command-bar]'),surfaceSame:surface===root.querySelector('.anchored-popover-surface'),
        bounds,after:root.getBoundingClientRect().toJSON(),textSame:text===root.textContent,
        state:root.dataset.state,inert:root.inert,hidden:root.getAttribute('aria-hidden'),calls:window.calls};
    },reason);
    assert.equal(result.same,true,reason);assert.equal(result.surfaceSame,true,reason);
    assert.deepEqual(result.after,result.bounds,reason);assert.equal(result.textSame,true,reason);
    assert.equal(result.state,'close',reason);assert.equal(result.inert,true,reason);assert.equal(result.hidden,'true',reason);
    assert.deepEqual(result.calls,[],reason);
    await expect(bar()).toHaveCount(0);
  }
});

test('an anchor-only interruption keeps the manual draft and textarea through a rapid reopen',async()=>{
  await fresh();
  await page.getByTestId('inline-command-edit-selection').click();
  await page.getByTestId('inline-command-replacement-input').fill('Unsubmitted replacement\nSecond line');
  await audit('manual-draft-light');
  const result=await page.evaluate(async()=>{
    const input=document.querySelector('[data-testid=inline-command-replacement-input]');
    window.patchInline({anchor:null});
    document.querySelector('[data-testid=inline-command-apply-edit]').click();
    document.querySelector('[aria-label="关闭选区替换"]').click();
    await new Promise(requestAnimationFrame);
    const closing={same:input===document.querySelector('[data-testid=inline-command-replacement-input]'),value:input.value,calls:[...window.calls]};
    window.patchInline({anchor:{x:120,y:160}});
    return {closing,reopened:input===document.querySelector('[data-testid=inline-command-replacement-input]'),value:input.value};
  });
  assert.deepEqual(result.closing,{same:true,value:'Unsubmitted replacement\nSecond line',calls:[]});
  assert.equal(result.reopened,true);assert.equal(result.value,'Unsubmitted replacement\nSecond line');
  await expect(bar()).not.toHaveAttribute('inert','');
  await page.getByTestId('inline-command-apply-edit').click();
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(call=>call.kind==='apply').map(call=>call.args[1])),['Unsubmitted replacement\nSecond line']);
  await expect(bar()).toHaveCount(0);
});

test('selection dismissal retains the manual preview until exit but a new selection starts a fresh edit',async()=>{
  await fresh();
  await page.getByTestId('inline-command-edit-selection').click();
  await page.getByTestId('inline-command-replacement-input').fill('Keep this exit preview');
  const result=await page.evaluate(async()=>{
    const input=document.querySelector('[data-testid=inline-command-replacement-input]');
    window.patchInline({selection:null,anchor:null});
    await new Promise(requestAnimationFrame);
    return {same:input===document.querySelector('[data-testid=inline-command-replacement-input]'),value:input.value,
      original:document.querySelector('[data-testid=inline-command-original]').textContent};
  });
  assert.deepEqual(result,{same:true,value:'Keep this exit preview',original:'Selected paragraph'});
  await page.evaluate(()=>window.patchInline({selection:{...window.selection,filePath:'other.tex',selectionText:'New selection'},anchor:{x:120,y:160}}));
  await expect(page.getByTestId('inline-command-edit')).toHaveCount(0);
  await page.getByTestId('inline-command-edit-selection').click();
  await expect(page.getByTestId('inline-command-replacement-input')).toHaveValue('New selection');
});

test('a cleared proposal remains visible during exit without accepting an old request after reopen',async()=>{
  await fresh();
  await page.evaluate(()=>window.patchInline({proposal:{original:'Selected paragraph',replacement:'First proposal',requestId:'request-1'}}));
  const result=await page.evaluate(()=>{
    const preview=document.querySelector('[data-testid=inline-command-proposal]');
    const accept=document.querySelector('[data-testid=inline-command-accept]');
    window.patchInline({selection:null,anchor:null,proposal:null});
    accept.click();document.querySelector('[data-testid=inline-command-reject]').click();
    document.querySelector('[aria-label="关闭修改预览"]').click();
    const closing={same:preview===document.querySelector('[data-testid=inline-command-proposal]'),text:preview.textContent,calls:[...window.calls]};
    window.patchInline({selection:{...window.selection},anchor:{x:120,y:160},
      proposal:{original:'Selected paragraph',replacement:'Second proposal',requestId:'request-2'}});
    accept.click();
    return {closing,calls:window.calls};
  });
  assert.equal(result.closing.same,true);assert.match(result.closing.text,/First proposal/u);assert.deepEqual(result.closing.calls,[]);
  assert.deepEqual(result.calls,[{kind:'accept',args:['request-2']}]);
  await expect(page.getByTestId('inline-command-replacement')).toHaveText('+ Second proposal');
});

test('keyboard dismissal and hidden owners release the toolbar without stealing focus or running stale actions',async()=>{
  await fresh();
  await page.getByTestId('latex-source-editor').focus();
  await page.keyboard.press('Meta+k');
  await expect(page.getByTestId('inline-command-explain')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(bar()).toHaveCount(0);
  assert.deepEqual(await page.evaluate(()=>window.calls.map(call=>call.kind)),['dismiss']);
  await fresh();
  const result=await page.evaluate(()=>{
    const explain=document.querySelector('[data-testid=inline-command-explain]');
    window.patchInline({active:false});explain.click();
    const background=document.querySelector('[data-testid=background-action]');background.focus();
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,bubbles:true}));
    return {calls:window.calls.map(call=>call.kind),focus:document.activeElement===background};
  });
  assert.deepEqual(result,{calls:['dismiss'],focus:true});
  await expect(bar()).toHaveCount(0);
});

test('reduced motion still retains an opaque proposal while its 150 ms opacity exit runs',async()=>{
  await fresh(true);
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';window.patchInline({proposal:{original:'Selected paragraph',replacement:'Reviewed paragraph',requestId:'capture'}});});
  await page.waitForFunction(()=>{
    const root=document.querySelector('[data-testid=inline-command-bar]');
    return root && ['.anchored-popover-surface','.anchored-popover-frame'].every(selector=>{
      const element=root.querySelector(selector);
      return element && getComputedStyle(element).opacity==='1' &&
        element.getAnimations().every(animation=>animation.playState==='finished');
    });
  });
  await audit('proposal-dark-reduced-open');
  const result=await page.evaluate(()=>{
    const root=document.querySelector('[data-testid=inline-command-bar]');
    const surface=root.querySelector('.anchored-popover-surface');
    const frame=root.querySelector('.anchored-popover-frame');
    window.patchInline({selection:null,anchor:null,proposal:null});
    const style=getComputedStyle(surface);
    const animationsFor=element=>element.getAnimations().map(animation=>({
      duration:animation.effect.getTiming().duration,
      delay:animation.effect.getTiming().delay,
      frames:animation.effect.getKeyframes().map(keyframe=>Object.fromEntries(
        Object.entries(keyframe).filter(([key])=>!['offset','computedOffset','easing','composite'].includes(key))))
    }));
    return {inert:root.inert,text:root.textContent,transform:style.transform,frameTransform:getComputedStyle(frame).transform,
      surfaceAnimations:animationsFor(surface),frameAnimations:animationsFor(frame),
      reduced:root.dataset.motionReduced,dpr:devicePixelRatio};
  });
  assert.equal(result.inert,true);assert.match(result.text,/Reviewed paragraph/u);
  assert.equal(result.transform,'none');assert.equal(result.frameTransform,'none');assert.equal(result.reduced,'true');
  for(const animations of [result.surfaceAnimations,result.frameAnimations]){
    assert.deepEqual(animations,[{duration:150,delay:0,frames:[{opacity:'1'},{opacity:'0'}]}]);
  }
  await writeFile(join(artifacts,'proposal-dark-reduced-exit.json'),JSON.stringify(result,null,2)+'\n');
  await expect(bar()).toHaveCount(0);
});
