import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

const directory = resolve(process.env.ROC_SNAPSHOT_ARTIFACTS ?? '.planning/2026-12-17-roc-tools-v2/artifacts/continue-project-snapshot-ui1');
let app, page;
const errors = [], checks = [];
const capture = async name => {await page.screenshot({path: join(directory, `${checks.length + 1}-${name}.png`), fullPage: true}); checks.push(name);};
before(async () => {
  await mkdir(directory, {recursive: true});
  await buildViteRenderer({directory, style: 'body{margin:24px}main{max-width:650px}', script: `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {useRunAttentionController} from './src/renderer/app/run-attention-controller';
    import {usePanelController} from './src/renderer/app/panel-controller';
    import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
    import {requestNavigation,BEFORE_NAVIGATE} from './src/renderer/app/navigation-guard';
    import {ResearchSnapshotHandoff} from './src/renderer/shared/ResearchSnapshotHandoff';
    import {AssistantComposer} from './src/renderer/assistant/composer';
    import {useAssistantComposerDraft} from './src/renderer/assistant/composer-draft';
    const ok=data=>({ok:true,data}),noop=()=>{};
    const client={api:{research:{listTasks:async()=>ok({tasks:[],hasMore:false}),listAcquisition:async()=>ok({jobs:[],total:0,nextOffset:null}),
      onTaskUpdated:()=>noop,onLibraryChanged:()=>noop},tasks:{listBackgroundTasks:async()=>ok([]),onUpdated:()=>noop},app:{onNavigate:()=>noop},
      skills:{list:async()=>ok([])},sessions:{search:async()=>ok({items:[]})}}};
    const literature={assistant:{threadId:null},adoptAssistantThread:noop,reloadDerived:noop};
    const layout={drawerFloating:false,drawerOpen:false,setDrawerOpen:noop};
    const workspace={projectName:'项目 a',projectWritable:false,conceptRows:[],literature,
      boundWorkspace:{path:'/snapshot-a',status:'bound',error:null,rebind:noop}};
    function Fixture(){
      const [route,setRoute]=useState({page:'research',projectId:'a',view:'overview',subview:null,tool:null,openFile:null,
        assistantOpen:false,layoutPreset:null,newProject:false});
      const navigate=(next,options)=>requestNavigation(next,()=>{setRoute(next);options?.onNavigated?.();});
      const attention=useRunAttentionController(client,{route,navigate},'/snapshot-a',literature);
      const panels=usePanelController(client,{route,navigate},layout,workspace,attention);
      const {draft,updateDraft}=useAssistantComposerDraft(route.projectId,'snapshot-thread');
      const [disabled,setDisabled]=useState(false),[oversized,setOversized]=useState(false),[visible,setVisible]=useState(true);
      window.snapshotScope=panels.scope;window.changeProject=id=>setRoute(current=>({...current,projectId:id}));
      window.disabled=setDisabled;window.oversized=setOversized;window.composerVisible=setVisible;
      window.changeDraft=text=>updateDraft(current=>({...current,text}));window.draft=draft;window.seed=attention.assistantSeed;
      window.route=route;window.lastProvide=panels.scope.provideAssistantContext;
      return <WorkspaceScopeProvider value={panels.scope}><main>
        <ResearchSnapshotHandoff projectId="a" subject="所选检查" version={'h'.repeat(64)} disabled={disabled}
          snapshot={{status:'manual',issues:['unknown 不等于通过'],recordId:'selected-object',detail:oversized?'x'.repeat(80001):'完整原始检查结果'}}/>
        {visible?<AssistantComposer mode="chat" onModeChange={noop} draft={draft} onDraftChange={updateDraft}
          skills={[]} imageInputSupported={false} sending={false} running={false} replyMode={false}
          seed={attention.assistantSeed} onSeedConsumed={()=>attention.setAssistantSeed(null)}
          onSend={async input=>{window.sent.push(input);return true;}} onStop={noop}
          model={{choices:[],currentKey:null,label:'未配置模型',pending:false,error:null,onSelect:noop,onOpenSettings:noop}}/>:null}
      </main></WorkspaceScopeProvider>;
    }
    const root=createRoot(document.getElementById('root'));let epoch=0;
    window.mount=()=>{window.sent=[];flushSync(()=>root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><Fixture key={++epoch}/></LazyMotion></MotionConfig>));};
    window.blockNavigation=()=>{const block=event=>event.preventDefault();window.addEventListener(BEFORE_NAVIGATE,block);window.unblock=()=>window.removeEventListener(BEFORE_NAVIGATE,block);};
    window.clear=()=>flushSync(()=>root.render(null));window.mount();
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'userData'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:800,height:900}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory,'main.cjs')]});
  page = await app.firstWindow(); page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('assistant-composer-input').waitFor();
});
after(async () => {
  try {if(page&&!page.isClosed())await page.evaluate(()=>window.clear());await app?.close();}
  finally {await writeFile(join(directory,'result.json'),JSON.stringify({status:errors.length===0?'completed':'failed',checks,errors},null,2));}
  assert.deepEqual(errors, []);
});
const open = async () => {await page.getByTestId('assistant-snapshot-handoff').locator('summary').first().click();};
test('selected host snapshot appends without sending, preserves the draft and never replays on composer remount', async () => {
  await page.evaluate(()=>{window.mount();window.changeDraft('保留未发送草稿');}); await open();
  await page.getByTestId('assistant-snapshot-add').focus();
  await expect(page.getByTestId('assistant-snapshot-add')).toBeFocused();
  await page.keyboard.press('Space');
  await expect.poll(()=>page.evaluate(()=>({open:window.route.assistantOpen,text:window.draft.text,seed:window.seed}))).toMatchObject({open:true});
  const input=page.getByTestId('assistant-composer-input');
  await expect(input).toHaveValue(/保留未发送草稿/); await expect(input).toHaveValue(/selected-object/);
  const draft=await page.evaluate(()=>window.draft.text); assert.equal(draft.startsWith('保留未发送草稿\n\n'),true);
  assert.equal(draft.includes('unknown 不等于通过'),true); assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await page.evaluate(()=>window.composerVisible(false));await page.evaluate(()=>window.composerVisible(true));
  await expect(input).toHaveValue(draft);await page.getByTestId('assistant-snapshot-add').click();
  await expect.poll(()=>page.evaluate(()=>window.draft.text.split('selected-object').length-1)).toBe(2);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);await capture('append-not-execute');
});
test('stale or oversized snapshots cannot be shared; the original snapshot is not silently truncated',async()=>{
  await page.evaluate(()=>window.mount());await open();await page.evaluate(()=>window.disabled(true));
  await expect(page.getByTestId('assistant-snapshot-add')).toBeDisabled();
  await page.evaluate(()=>{window.disabled(false);window.oversized(true);});
  await expect(page.getByRole('alert')).toContainText('检查结果过大');await expect(page.getByTestId('assistant-snapshot-add')).toBeDisabled();
  assert.equal(await page.evaluate(()=>window.seed),null);assert.deepEqual(await page.evaluate(()=>window.sent),[]);await capture('stale-and-bounds');
});
test('navigation guards and project changes reject delayed handoffs and never leak an old seed',async()=>{
  await page.evaluate(()=>{window.mount();window.changeDraft('原项目草稿');window.blockNavigation();});await open();
  await page.getByTestId('assistant-snapshot-add').click();assert.equal(await page.evaluate(()=>window.seed),null);
  assert.equal(await page.evaluate(()=>window.route.assistantOpen),false);
  await page.evaluate(()=>{window.unblock();window.savedProvide=window.lastProvide;window.composerVisible(false);});
  await page.getByTestId('assistant-snapshot-add').click();await expect.poll(()=>page.evaluate(()=>window.seed?.mode)).toBe('append');
  await page.evaluate(()=>window.changeProject('b'));await expect.poll(()=>page.evaluate(()=>window.seed)).toBe(null);
  assert.equal(await page.getByTestId('assistant-snapshot-handoff').count(),0);
  await page.evaluate(()=>window.savedProvide({projectId:'a',text:'不能泄露到新项目'}));assert.equal(await page.evaluate(()=>window.seed),null);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);await capture('project-and-navigation-guard');
});
