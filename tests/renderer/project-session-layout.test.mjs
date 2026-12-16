import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {recordActivations} from './fixtures/ux-baseline.mjs';

let directory, app, page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-project-session-'));
  await buildViteRenderer({directory,plugins:[tailwindcss()],style:'html,body,#root{height:100%;margin:0}body{background:var(--bg);color:var(--ink);font-family:-apple-system,sans-serif}#root{width:1100px}',script:`
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,domMax,MotionConfig} from 'motion/react';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import {SWRConfig} from 'swr';
    import {ProjectPortalView} from './src/renderer/project/ProjectPortalView';
    import {installWindowLeaveGuard} from './src/renderer/app/window-leave';
    import {recordProjectVisit,readProjectView,uiStateKeys} from './src/renderer/app/ui-state';
    import {SessionListView} from './src/renderer/assistant/SessionListView';
    import {SearchPaletteModal} from './src/renderer/shell/SearchPaletteModal';
    import {WindowChrome} from './src/renderer/shell/WindowChrome';
    import './src/renderer/styles/index.css';
    const ok=data=>({ok:true,data});
    const project=(id,title,status='active')=>({id,title,status,description:'研究科学证据的可追溯性，保留实验条件与原始来源以便复核。',workspacePath:'/synthetic/'+id,language:'zh',origin:null,currentStage:'reading',createdAt:'2026-11-20T00:00:00Z',updatedAt:'2026-11-20T00:00:00Z'});
    const projects=[project('first','科学证据与可重复研究方法的完整验证计划'),project('second','图像与文本模型比较'),project('archived','已完成研究','archived')];
    window.transitions=[];const native=Element.prototype.startViewTransition;Element.prototype.startViewTransition=function(update){const vt=native.call(this,update);window.transitions.push(vt);return vt;};
    window.projectData=projects;window.opened=[];window.deleted=[];window.created=0;window.updates=[];
    window.leaveReplies=[];
    installWindowLeaveGuard({
      onLeave:listener=>{window.leave=listener;},
      replyToLeave:async reply=>{if(reply.step!=='ready')window.leaveReplies.push(reply);}
    });
    window.projectPreferences={visit:recordProjectVisit,readView:readProjectView,recentKey:uiStateKeys.recentProjectIds};
    window.threadData=[{id:'one',kind:'chat',title:'分析实验方法和科学证据的可靠性与可重复性',goal:'',status:'completed',updatedAt:'2026-11-20T00:00:00Z'}, {id:'two',kind:'chat',title:'文献摘要',goal:'',status:'active',updatedAt:'2026-11-19T00:00:00Z'}];
    const client={api:{research:{listProjects:async()=>ok(projects),createProject:async request=>{
      if(window.rejectCreate)return {ok:false,error:{message:'工作目录已被占用'}};
      const created=project('created',request.title);
      projects.push({...created,...request});
      return ok({...created,...request});
    },updateProject:async request=>{window.updates.push(request);return ok({...projects.find(p=>p.id===request.id),...request});}},workspace:{selectFromDialog:async()=>ok({path:'/synthetic/new'})},tasks:{
      getSnapshot:async()=>{
        if(window.holdThreads) return new Promise(resolve=>{window.finishThreads=resolve;});
        return ok({threads:window.threadData});
      },onUpdated:listener=>{window.refreshThreads=listener;return ()=>{};},
      deleteThread:async({threadId})=>{
        window.deleted.push(threadId);
        return new Promise(resolve=>{window.finishDelete=resolve;});
      }}}};
    function Search(){const [query,setQuery]=useState('研究');return <SearchPaletteModal open onClose={()=>{}} query={query} onQueryChange={setQuery} groups={[{id:'project',label:'项目',status:'ready',items:projects.map(p=>({id:p.id,title:p.title,subtitle:p.description,onOpen:()=>window.opened.push(p.id)}))}]}/>;}
    function Chrome(){const [current,setCurrent]=useState(projects[0].id);return <WindowChrome
      projectId={current} projectName={projects.find(p=>p.id===current)?.title??null} projects={projects}
      onOpenProject={id=>{window.opened.push(id);setCurrent(id);}} onBackToPortal={()=>{}} onOpenSearch={()=>{}}
      sidebarCollapsed={false} onToggleSidebar={()=>{}} assistantOpen={false} onToggleAssistant={()=>{}}
      assistantRunning={false} onOpenGit={()=>{}} onOpenManagement={()=>{}} layoutPreset="research" onChangePreset={()=>{}}
      branchLabel={window.chromeBranch??null} gitChangeCount={window.chromeChanges??null}/>;}
    const root=createRoot(document.getElementById('root'));let key=0;
    window.pinNow=id=>flushSync(()=>document.querySelector('[data-testid="portal-card-pin-'+id+'"]').click());
    window.mount=(surface)=>flushSync(()=>root.render(<SWRConfig value={{provider:()=>new Map()}}><MotionConfig reducedMotion="user"><MotionPreferenceProvider><LazyMotion features={domMax} strict><React.Fragment key={++key}>
      {surface==='chrome'?<Chrome/>:surface==='portal'?<ProjectPortalView client={client} createFormRequested={false} onRequestConsumed={()=>{}} onOpenProject={id=>window.opened.push(id)}/>:surface==='search'?<Search/>:<SessionListView client={client} activeThreadId="one" onSelectThread={id=>window.opened.push(id)} onStartNewThread={()=>window.created++} onThreadDeleted={()=>{}}/>}
    </React.Fragment></LazyMotion></MotionPreferenceProvider></MotionConfig></SWRConfig>));
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:false,width:1450,height:900}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>typeof window.mount==='function');
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});

test('T1 creating a project opens only the new workspace and preserves the archived project', async t => {
  t.after(() => page.reload());
  await page.evaluate(() => mount('portal'));
  const original = await page.evaluate(() => window.projectData);
  assert.ok(original.some(project => project.status === 'archived'));
  const report = await recordActivations(page);
  await page.getByTestId('portal-new-project').click();
  await expect(page.getByTestId('project-form-title')).toBeFocused();
  await page.getByTestId('project-form-title').fill('Latency study');
  await page.getByTestId('project-form-description').fill('Measure latency');
  await page.getByTestId('project-form-pick-workspace').click();
  await page.getByTestId('project-form-submit').click();
  await expect(page.getByTestId('portal-create-dialog')).toHaveCount(0);
  const {projects, opened} = await page.evaluate(() => ({projects: window.projectData, opened: window.opened}));
  assert.deepEqual(projects.slice(0, -1), original);
  assert.equal(projects.at(-1).workspacePath, '/synthetic/new');
  assert.equal(projects.at(-1).title, 'Latency study');
  assert.deepEqual(opened, ['created']);
  await report(t);
});

test('project validation focuses the first missing field and clears corrected errors in place', async t => {
  t.after(() => page.reload());
  await page.evaluate(() => mount('portal'));
  await page.getByTestId('portal-new-project').click();
  const title = page.getByTestId('project-form-title');
  const goal = page.getByTestId('project-form-description');
  const folder = page.getByTestId('project-form-pick-workspace');
  const submit = page.getByTestId('project-form-submit');
  await submit.click();
  await expect(title).toBeFocused();
  await expect(title).toHaveAccessibleDescription('请填写标题。');
  await expect(folder).toHaveAccessibleDescription('请选择工作目录。');
  await folder.click();
  await expect(title).toHaveValue('new');
  await expect(title).toHaveAttribute('aria-invalid', 'false');
  await expect(folder).toHaveAttribute('aria-invalid', 'false');
  await submit.click();
  await expect(goal).toBeFocused();
  await goal.fill('测试研究目标');
  await expect(goal).toHaveAttribute('aria-invalid', 'false');
  await expect(goal).toBeFocused();
  await title.fill('研'.repeat(201));
  await submit.click();
  await expect(title).toBeFocused();
  await title.fill('我的项目');
  await expect(title).toHaveAttribute('aria-invalid', 'false');
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await submit.click();
  await expect(page.getByTestId('portal-create-dialog')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.opened), ['created']);
});

test('failed creation keeps the draft and a fresh form no longer reports the old failure', async t => {
  t.after(async () => {
    await page.evaluate(() => window.mount('sessions'));
    await page.reload();
  });
  await page.evaluate(() => {window.rejectCreate = true; mount('portal');});
  const create = page.getByTestId('portal-new-project');
  const title = page.getByTestId('project-form-title');
  const goal = page.getByTestId('project-form-description');
  const folder = page.getByTestId('project-form-pick-workspace');
  await create.click();
  await title.fill('试验');
  await goal.fill('比较两组结果');
  await page.getByTestId('project-form-submit').click();
  await expect(folder).toBeFocused();
  await folder.press('Enter');
  await page.getByTestId('project-form-submit').click();
  await expect(page.getByTestId('project-form-error')).toHaveText('工作目录已被占用');
  await expect(goal).toHaveValue('比较两组结果');
  await expect(title).toHaveValue('试验');
  await page.keyboard.press('Escape');
  await page.getByTestId('project-form-discard-confirm').click();
  await expect(page.getByTestId('portal-create-dialog')).toHaveCount(0);
  await create.click();
  await expect(title).toHaveValue('');
  await expect(page.getByTestId('project-form-error')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.opened), []);
});

test('a project draft survives native reload and can cancel or complete a window leave', {timeout:15000}, async t => {
  t.after(async () => {
    await page.evaluate(() => window.mount('sessions'));
    await page.reload();
  });
  await page.evaluate(() => mount('portal'));
  await page.getByTestId('portal-new-project').click();
  const goal = page.getByTestId('project-form-description');
  await goal.fill('未保存的研究目标');
  const win = await app.browserWindow(page);
  const blocked = await win.evaluate(({webContents}) => new Promise(resolve => {
    webContents.once('will-prevent-unload', () => resolve(true));
    webContents.once('did-finish-load', () => resolve(false));
    webContents.reload();
  }));
  assert.equal(blocked, true);
  await expect(goal).toHaveValue('未保存的研究目标');
  await page.evaluate(() => window.leave({id:'first', step:'prepare', action:'close'}));
  await expect(page.getByTestId('project-form-discard-cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(goal).toHaveValue('未保存的研究目标');
  await expect.poll(() => page.evaluate(() => window.leaveReplies)).toEqual([{id:'first',step:'prepare',allowed:false}]);
  await page.evaluate(() => window.leave({id:'second', step:'prepare', action:'reload'}));
  await page.getByTestId('project-form-discard-confirm').click();
  await expect(page.getByTestId('portal-create-dialog')).toHaveCount(0);
  await page.evaluate(() => window.leave({id:'second', step:'verify', action:'reload'}));
  assert.deepEqual(await page.evaluate(() => window.leaveReplies.slice(1)), [
    {id:'second',step:'prepare',allowed:true}, {id:'second',step:'verify',allowed:true}
  ]);
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  assert.equal(await page.evaluate(() => window.projectData.length), 3);
});

test('project menu searches one hundred titles, clears empty results and retains native keyboard closing',async()=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
    window.savedProjects=structuredClone(window.projectData);window.savedOpened=window.opened.length;
    const base=window.projectData[0];window.projectData.length=0;
    for(let index=0;index<100;index++)window.projectData.push({...base,id:'menu-'+index,title:'规模项目 '+index});
    mount('chrome');
  });
  try {
    const trigger=page.getByTestId('titlebar-projects');
    await trigger.focus();await page.keyboard.press('Enter');
    const search=page.getByTestId('titlebar-project-search');
    await expect(search).toBeFocused();
    const menu = page.getByTestId('titlebar-project-picker');
    await expect.poll(() => trigger.evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await trigger.click();
    await expect(menu).toHaveJSProperty('inert', true);
    await trigger.click();
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-hidden', 'true');
    await expect(menu).toHaveJSProperty('inert', true);
    await expect(trigger).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu).toHaveJSProperty('inert', false);
    await expect(search).toBeFocused();
    await expect(page.getByTestId('titlebar-project-menu-0')).toHaveAttribute('aria-current','page');
    await search.fill('不存在');
    await expect(page.getByTestId('titlebar-project-empty')).toBeVisible();
    await page.getByRole('button',{name:'清空项目搜索',exact:true}).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(page.locator('[data-testid^="titlebar-project-menu-"]')).toHaveCount(100);
    await search.fill('规模项目 99');
    await expect(page.locator('[data-testid^="titlebar-project-menu-"]')).toHaveCount(1);
    await page.getByTestId('titlebar-project-menu-99').focus();await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>window.opened.at(-1)),'menu-99');
    await expect(search).toBeHidden();
    await trigger.click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await expect(page.getByTestId('titlebar-project-menu-99')).toHaveAttribute('aria-current','page');
    await page.getByTestId('titlebar-project-menu-99').focus();await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>window.opened.length-window.savedOpened),1,'choosing current project does not navigate again');
    await expect(search).toBeHidden();
    await trigger.click();await expect(search).toBeFocused();
    await search.fill('规模项目');await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(trigger).toBeFocused();
  } finally {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(()=>{window.projectData.splice(0,window.projectData.length,...window.savedProjects);delete window.savedProjects;mount('portal');});
  }
});

test('titlebar preserves separate reachable controls with long names at desktop and zoomed widths',async()=>{
  await page.evaluate(()=>{
    document.getElementById('root').style.width='100%';
    window.chromeBranch='research/long-branch-name-for-evidence-review'.repeat(5);
    window.chromeChanges=123456;
    mount('chrome');
  });
  try {
    for(const theme of ['light','dark'])for(const width of [1440,1184,1100,1099,920,800,720,719,390,380,360,320]) {
      await page.setViewportSize({width,height:820});
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
      const problems=await page.getByTestId('titlebar').evaluate(header=>{
        const controls=[...header.querySelectorAll('button')].filter(button=>button.checkVisibility());
        const problems=[];
        for(let index=0;index<controls.length;index++) {
          const button=controls[index];
          const rect=button.getBoundingClientRect();
          if(rect.width<24 || rect.left<0 || rect.right>innerWidth || rect.top<0 || rect.bottom>header.getBoundingClientRect().bottom)
            problems.push({id:button.dataset.testid,rect:rect.toJSON()});
          const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
          if(!button.contains(hit))problems.push({covered:button.dataset.testid});
          for(const other of controls.slice(index+1)) {
            const next=other.getBoundingClientRect();
            if(Math.min(rect.right,next.right)-Math.max(rect.left,next.left)>1)problems.push({overlap:[button.dataset.testid,other.dataset.testid]});
          }
          for(const icon of button.querySelectorAll('svg')) {
            if(!icon.checkVisibility())continue;
            const bounds=icon.getBoundingClientRect();
            if(bounds.left<rect.left || bounds.right>rect.right)problems.push({iconOutside:button.dataset.testid});
          }
        }
        return problems;
      });
      assert.deepEqual(problems,[],`${theme} ${width}px titlebar controls`);
      await expect(page.getByTestId('titlebar-git')).toHaveAttribute('aria-label',/123,456 项变更/u);
      await page.getByTestId('titlebar-search').focus();
      await expect(page.getByTestId('titlebar-search')).toBeFocused();
    }
  } finally {
    await page.setViewportSize({width:1450,height:900});
    await page.evaluate(()=>{
      document.getElementById('root').style.width='1100px';document.documentElement.dataset.theme='light';
      delete window.chromeBranch;delete window.chromeChanges;mount('portal');
    });
  }
});

test('project actions accept Escape before opening paints and remain keyboard reusable',async()=>{
  try {
    for (const reducedMotion of ['reduce','no-preference']) {
      await page.emulateMedia({reducedMotion});
      await page.evaluate(()=>mount('portal'));
      const disclosure=page.getByTestId('portal-card-actions-first');
      const edit=page.getByTestId('portal-card-edit-first');
      await expect(disclosure).toBeVisible();
      const cancelled=await disclosure.evaluate(summary=>{
        summary.focus();
        summary.click();
        // Same-turn input exercises cancellation before the capture/paint commit.
        const escape=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
        summary.dispatchEvent(escape);
        return escape.defaultPrevented;
      });
      assert.equal(cancelled,true,`${reducedMotion}: Escape cancels the pending open`);
      await disclosure.press('Enter');
      await expect(edit).toBeVisible();
      await edit.focus();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(edit).toBeHidden();
      await expect(disclosure).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(edit).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(edit).toBeHidden();
    }
  } finally {
    await page.emulateMedia({reducedMotion:'reduce'});
  }
});

test('project actions disclose locally and editing retains the current project and draft guard',async()=>{
  await page.evaluate(()=>mount('portal'));
  const row=page.getByTestId('portal-card-first');
  await expect(row).toContainText('研究科学证据的可追溯性');
  await expect(page.getByTestId('portal-card-edit-first')).toBeHidden();
  const disclosure=page.getByTestId('portal-card-actions-first');await disclosure.focus();await page.keyboard.press('Enter');
  await page.getByTestId('portal-card-edit-first').focus();await page.keyboard.press('Escape');
  await expect(page.getByTestId('portal-card-edit-first')).toBeHidden();
  await expect(disclosure).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByTestId('portal-card-edit-first').click();
  await expect(page.getByTestId('project-form-title')).toHaveValue('科学证据与可重复研究方法的完整验证计划');
  await page.getByTestId('project-form-title').fill('修改后的研究');
  await page.getByTestId('project-form-cancel').click();
  await expect(page.getByTestId('project-form-discard')).toBeVisible();
  await page.getByTestId('project-form-discard').getByRole('button',{name:'继续编辑'}).click();
  await expect(page.getByTestId('project-form-title')).toHaveValue('修改后的研究');
  await page.getByTestId('project-form-submit').click();
  await expect(page.getByTestId('portal-edit-dialog')).toHaveCount(0);
  assert.equal(await page.evaluate(()=>updates[0].id),'first');
  await page.getByTestId('portal-filter-archived').click();
  await expect(page.getByRole('heading',{name:'已归档项目 1 个'})).toBeVisible();
});

test('zero and one project keep creation and keyboard opening available',async()=>{
  const savedPreferences=await page.evaluate(()=>({recent:localStorage.getItem(projectPreferences.recentKey),view:projectPreferences.readView()}));
  await page.evaluate(()=>{window.savedProjects=structuredClone(window.projectData);window.projectData.length=0;mount('portal');});
  try {
    await expect(page.getByTestId('portal-empty').getByText('还没有研究项目',{exact:true})).toBeVisible();
    await expect(page.getByTestId('portal-empty')).toContainText('选择用于保存研究资料的工作目录');
    await expect(page.getByTestId('portal-new-project')).toHaveText('新建项目');
    await page.getByTestId('portal-new-project').focus();await page.keyboard.press('Enter');
    await expect(page.getByTestId('portal-create-dialog')).toBeVisible();
    await page.getByTestId('project-form-cancel').click();
    await page.evaluate(()=>{window.projectData.push(window.savedProjects[0]);projectPreferences.visit('first');mount('portal');});
    await expect(page.locator('[data-project-body]')).toHaveCount(1);
    await expect(page.locator('[data-project-origin="first"]')).toHaveCount(1);
    await expect(page.getByTestId('portal-recent')).toContainText('科学证据与可重复研究方法的完整验证计划');
    await expect(page.getByTestId('portal-grid')).toHaveAttribute('data-project-view','list');
    await expect(page.getByRole('group',{name:'项目显示方式'})).toHaveCount(0);
    assert.equal(await page.evaluate(()=>projectPreferences.readView()),savedPreferences.view,'the compact single entry does not overwrite the saved view');
    await page.getByTestId('portal-card-open-first').focus();await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>window.opened.at(-1)),'first');
  } finally {
    await page.evaluate(recent=>{
      if(recent===null)localStorage.removeItem(projectPreferences.recentKey);
      else localStorage.setItem(projectPreferences.recentKey,recent);
      window.projectData.splice(0,window.projectData.length,...window.savedProjects);delete window.savedProjects;mount('portal');
    },savedPreferences.recent);
  }
});

test('portal search recovery preserves status or query and returns focus to search',async()=>{
  await page.evaluate(()=>mount('portal'));
  const search=page.getByTestId('portal-search');
  const empty=page.getByTestId('portal-no-match');
  for(const filter of ['active','archived']) {
    await page.getByTestId('portal-filter-'+filter).click();
    await search.fill('没有这个项目');
    await empty.getByRole('button',{name:'清空搜索',exact:true}).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(page.getByTestId('portal-filter-'+filter)).toHaveAttribute('aria-pressed','true');
  }
  await search.fill('图像与文本');
  await expect(empty).toContainText('有 1 个项目匹配当前搜索');
  await empty.getByRole('button',{name:'查看进行中的项目',exact:true}).click();
  await expect(search).toHaveValue('图像与文本');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('portal-card-open-second')).toBeVisible();
  await expect(page.locator('[data-project-body]')).toHaveCount(1);
  await search.fill('已完成研究');
  await empty.getByRole('button',{name:'查看已归档项目',exact:true}).click();
  await expect(search).toHaveValue('已完成研究');
  await expect(search).toHaveAccessibleDescription('已归档项目：1 个匹配项目');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('portal-card-open-archived')).toHaveAccessibleDescription(/阶段：阅读.*已归档.*工作目录：.*archived/u);
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('portal-filter-archived')).toHaveAttribute('aria-pressed','true');
  await search.fill('已完成研究');
  await page.getByRole('button',{name:'清空项目搜索',exact:true}).click();
  await expect(search).toBeFocused();
  await expect(page.getByTestId('portal-filter-archived')).toHaveAttribute('aria-pressed','true');
});

test('one hundred projects mount progressively while search and keyboard reach every identity',async()=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
    window.savedProjects=structuredClone(window.projectData);
    const base=window.projectData[0];window.projectData.length=0;
    for(let index=0;index<100;index++)window.projectData.push({...base,id:'scale-'+index,title:index===99?'长标题'.repeat(400):'规模项目 '+index});
    mount('portal');
  });
  try {
    await page.getByTestId('portal-view-list').click();
    await expect(page.locator('[data-project-body]')).toHaveCount(40);
    await expect(page.getByRole('heading',{name:'进行中的项目 100 个'})).toBeVisible();
    await page.getByTestId('portal-search').fill('长标题');
    await expect(page.locator('[data-project-body]')).toHaveCount(1);
    await expect(page.getByTestId('portal-card-open-scale-99')).toBeVisible();
    await page.getByTestId('portal-search').fill('规模项目 9');
    await expect(page.locator('[data-project-body]')).toHaveCount(10);
    await page.evaluate(async()=>{
      const n=window.transitions.length;window.pinNow('scale-98');
      while(window.transitions.length===n)await new Promise(requestAnimationFrame);
      await window.transitions.at(-1).ready;
      window.largeCapture=[...document.querySelectorAll('[data-motion-row]')].filter(row=>row.querySelector('[style*=view-transition-name]')).length;
      await window.transitions.at(-1).finished;
    });
    assert.ok(await page.evaluate(()=>window.largeCapture)>0,'large collections capture their visible rows');
    await page.evaluate(()=>window.pinNow('scale-98'));
    await page.getByTestId('portal-search').fill('');
    await expect(page.locator('[data-project-body]')).toHaveCount(40);
    await page.getByTestId('portal-load-more').click();
    await expect(page.locator('[data-project-body]')).toHaveCount(80);
    await expect(page.getByTestId('portal-card-open-scale-40')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByTestId('portal-card-open-scale-99')).toBeFocused();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>window.opened.at(-1)),'scale-99');
    await page.keyboard.press('Home');
    await expect(page.getByTestId('portal-card-open-scale-0')).toBeFocused();
    assert.equal(await page.getByTestId('portal').evaluate(element=>element.scrollWidth>element.clientWidth),false);
  } finally {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(()=>{window.projectData.splice(0,window.projectData.length,...window.savedProjects);delete window.savedProjects;mount('portal');});
  }
});

test('small pin reversals retain visual position, project focus, disclosures and scroll',async()=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
    window.savedProjects=structuredClone(window.projectData);
    const base=window.projectData[0];window.projectData.length=0;
    for(let index=0;index<6;index++)window.projectData.push({...base,id:'motion-'+index,title:'连续性项目 '+index});
    document.getElementById('root').style.height='650px';
    mount('portal');
  });
  try {
    await page.getByTestId('portal-view-list').click();
    await expect(page.locator('[data-project-body]')).toHaveCount(6);
    await page.getByTestId('portal-card-actions-motion-1').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('portal-card-open-motion-1')).toHaveAttribute('tabindex','0');
    await page.getByTestId('portal-content').evaluate(element=>{element.scrollTop=45;});
    await page.getByTestId('portal-card-pin-motion-1').focus();
    const continuity=await page.evaluate(async()=>{
      const scroll=document.querySelector('[data-testid="portal-content"]');
      const row=()=>document.querySelector('[data-project-id="motion-1"]');
      const sample=()=>new DOMMatrixReadOnly(getComputedStyle(scroll,'::view-transition-group('+row().querySelector('[data-navigation-word][style*=view-transition-name]').style.viewTransitionName+')').transform);
      const pin=async()=>{const n=window.transitions.length;window.pinNow('motion-1');while(window.transitions.length===n)await new Promise(requestAnimationFrame);await window.transitions.at(-1).ready.catch(e=>{throw new Error('pin #'+n+': '+e.message)});return scroll.getAnimations({subtree:true}).filter(a=>a.effect.pseudoElement);};
      const initialScroll=scroll.scrollTop;
      const entering=await pin();for(const a of entering){a.pause();a.currentTime=Number(a.effect.getTiming().duration)*.3;}
      // Removing captured pin icons repeatedly must not abort native prepaint.
      for(let repeat=0;repeat<30;repeat++){
        const cycle=await pin();
        for(const a of cycle){a.pause();a.currentTime=Number(a.effect.getTiming().duration)*.3;}
      }
      const before=sample();const reversing=await pin();for(const a of reversing){a.pause();a.currentTime=0;}
      const after=sample();window.pinCycleAnimations=[...entering,...reversing];
      return {entering:entering.length,reversing:reversing.length,x:after.e-before.e,y:after.f-before.f,
        initialScroll,scroll:scroll.scrollTop,focus:document.activeElement?.getAttribute('data-testid'),disclosed:row().querySelector('details').open};
    });
    assert.ok(continuity.entering>0 && continuity.reversing>0,'the visible pin change and its reversal both animate');
    assert.ok(Math.abs(continuity.x)<1 && Math.abs(continuity.y)<1,JSON.stringify(continuity));
    assert.equal(continuity.focus,'portal-card-pin-motion-1');
    assert.equal(continuity.disclosed,true);
    assert.ok(continuity.initialScroll>0,'the reorder preserves a scrolled viewport');
    assert.equal(continuity.scroll,continuity.initialScroll);
    await expect(page.getByTestId('portal-card-open-motion-1')).toHaveAttribute('tabindex','0');
    await page.getByTestId('portal-search').fill('连续性项目 5');
    await expect(page.locator('[data-project-body]')).toHaveCount(1);
    assert.equal(await page.evaluate(()=>window.pinCycleAnimations.every(animation=>animation.playState==='idle')),true);
    await page.getByTestId('portal-search').fill('');
    await expect(page.getByTestId('portal-card-pin-motion-1')).toHaveCount(1);
    for (const preference of ['app', 'system']) {
      assert.ok(await page.evaluate(async()=>{
        const n=window.transitions.length;window.pinNow('motion-1');while(window.transitions.length===n)await new Promise(requestAnimationFrame);await window.transitions.at(-1).ready;
        window.pinPreferenceAnimations=document.querySelector('[data-testid="portal-content"]').getAnimations({subtree:true}).filter(a=>a.effect.pseudoElement);
        for(const animation of window.pinPreferenceAnimations) animation.pause();
        return window.pinPreferenceAnimations.length;
      })>0);
      if(preference==='app') await page.evaluate(()=>document.documentElement.setAttribute('data-reduce-motion','true'));
      else await page.emulateMedia({reducedMotion:'reduce'});
      await expect(page.locator('html')).toHaveAttribute('data-motion-reduced','true');
      assert.equal(await page.evaluate(()=>window.pinPreferenceAnimations.every(animation=>animation.playState==='idle')),true,
        preference+' preference cancels an ongoing reorder');
      const reduced=await page.evaluate(async()=>{
        const n=window.transitions.length;window.pinNow('motion-1');while(window.transitions.length===n)await new Promise(requestAnimationFrame);await window.transitions.at(-1).ready;
        return document.querySelector('[data-testid="portal-content"]').getAnimations({subtree:true}).filter(a=>a.effect.pseudoElement).map(animation=>({
          duration:animation.effect.getTiming().duration,frames:animation.effect.getKeyframes()
        }));
      });
      assert.ok(reduced.length>0,'reduced motion retains opacity feedback');
      assert.ok(reduced.every(animation=>animation.duration===150 && animation.frames.every(frame=>
        typeof frame.opacity==='string' && !('translate' in frame) && !('transform' in frame))),JSON.stringify(reduced));
      if(preference==='app') await page.evaluate(()=>document.documentElement.removeAttribute('data-reduce-motion'));
      else await page.emulateMedia({reducedMotion:'no-preference'});
      await expect(page.locator('html')).toHaveAttribute('data-motion-reduced','false');
    }
  } finally {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(()=>{
      window.projectData.splice(0,window.projectData.length,...window.savedProjects);
      delete window.savedProjects;delete window.pinCycleAnimations;delete window.pinPreferenceAnimations;
      document.documentElement.removeAttribute('data-reduce-motion');
      document.getElementById('root').style.height='';
      mount('portal');
    });
  }
});

test('project search and create action stay visible while the project list scrolls',async()=>{
  await page.evaluate(()=>{
    document.getElementById('root').style.width='1100px';
    for(let index=0;index<40;index++) window.projectData.push({...window.projectData[0],id:'long-'+index,title:'研究项目 '+index});
    mount('portal');
  });
  try {
    await page.getByTestId('portal-view-list').click();
    const header=page.getByTestId('portal-header');
    const before=await header.boundingBox();
    const content=page.getByTestId('portal-content');
    await content.evaluate(element=>{element.scrollTop=element.scrollHeight;});
    assert.ok(await content.evaluate(element=>element.scrollTop)>0);
    assert.deepEqual(await header.boundingBox(),before);
    await expect(page.getByTestId('portal-new-project')).toBeInViewport();
    await page.getByTestId('portal-search').fill('研究项目 39');
    await expect(page.locator('[data-project-body]')).toHaveCount(1);
    const result=page.getByTestId('portal-card-open-long-39');
    await result.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>opened.at(-1)),'long-39');
  } finally {
    await page.evaluate(()=>{window.projectData.splice(3);mount('portal');});
  }
});

test('short viewports scroll the whole portal so zoom cannot hide every project',async()=>{
  await page.setViewportSize({width:296,height:160});
  await page.evaluate(()=>{
    const root=document.getElementById('root');
    root.style.width='244px';root.style.height='122px';
    mount('portal');
  });
  try {
    const result=page.getByTestId('portal-card-open-first');
    await result.focus();
    await expect(result).toBeInViewport();
    assert.ok(await page.getByTestId('portal-content').evaluate(element=>element.clientHeight)>0);
    assert.ok(await page.getByTestId('portal').evaluate(element=>element.scrollTop)>0);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>opened.at(-1)),'first');
    await page.getByTestId('portal-search').focus();
    await expect(page.getByTestId('portal-search')).toBeInViewport();
  } finally {
    await page.setViewportSize({width:1450,height:900});
    await page.evaluate(()=>{const root=document.getElementById('root');root.style.width='1100px';root.style.height='100%';});
  }
});

test('session deletion waits for a receipt, retries in place and returns to the filtered list', async t => {
  t.after(() => page.reload());
  await page.evaluate(() => mount('sessions'));
  const search = page.getByLabel('搜索会话');
  await search.fill('摘要');
  await page.getByTestId('session-delete-two').click();
  const dialog = page.getByTestId('session-delete-confirm');
  const confirm = page.getByTestId('session-delete-confirm-confirm');
  const cancel = page.getByTestId('session-delete-confirm-cancel');
  await expect(cancel).toBeFocused();
  await confirm.evaluate(button => {button.click(); button.click();});
  await expect(confirm).toHaveAttribute('aria-busy', 'true');
  await expect(cancel).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.deleted), ['two']);
  await page.evaluate(() => window.finishDelete({ok:false,error:{message:'会话正在运行'}}));
  await expect(dialog.getByRole('alert')).toHaveText('会话正在运行');
  await expect(confirm).toBeEnabled();
  await cancel.click();
  await expect(page.getByTestId('session-delete-two')).toBeFocused();
  await page.getByTestId('session-delete-two').click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await confirm.click();
  await page.evaluate(() => window.finishDelete({ok:false,error:{message:'暂时无法删除'}}));
  await expect(dialog.getByRole('alert')).toHaveText('暂时无法删除');
  await confirm.click();
  await page.evaluate(() => window.finishDelete({ok:true,data:{deleted:true,threadId:'two'}}));
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('session-row-two')).toHaveCount(0);
  await expect(search).toHaveValue('摘要');
  await expect(search).toBeFocused();
  assert.deepEqual(await page.evaluate(() => window.deleted), ['two','two','two']);
});

test('session refresh failure keeps the filtered history visible and retry preserves the query', async t => {
  t.after(() => page.reload());
  await page.evaluate(() => mount('sessions'));
  const search = page.getByLabel('搜索会话');
  await search.fill('摘要');
  await expect(page.getByTestId('session-row-one')).toHaveCount(0);
  await page.evaluate(() => {window.holdThreads = true; window.refreshThreads();});
  await page.waitForFunction(() => typeof window.finishThreads === 'function');
  await page.evaluate(() => window.finishThreads({ok:false,error:{message:'同步失败'}}));
  await expect(page.getByTestId('session-list-error')).toContainText('同步失败');
  await expect(page.getByTestId('session-row-two')).toBeVisible();
  await expect(search).toHaveValue('摘要');
  await page.evaluate(() => {window.holdThreads = false;});
  await page.getByRole('button',{name:'重试'}).click();
  await expect(page.getByTestId('session-list-error')).toHaveCount(0);
  await expect(search).toHaveValue('摘要');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.getByTestId('session-row-one')).toHaveAttribute('aria-current','true');
});

test('session search filters real titles, clearing preserves selection and empty state retains new action',async()=>{
  await page.evaluate(()=>mount('sessions'));
  await expect(page.getByTestId('session-row-one')).toBeVisible();
  await page.getByLabel('搜索会话').fill('摘要');
  await expect(page.getByTestId('session-list')).toContainText('匹配 1 个会话');
  await expect(page.getByTestId('session-row-one')).toHaveCount(0);
  await expect(page.getByTestId('session-row-two')).toBeVisible();
  await page.getByRole('button',{name:'清空',exact:true}).click();
  await expect(page.getByLabel('搜索会话')).toBeFocused();
  await expect(page.getByTestId('session-row-one')).toHaveAttribute('aria-current','true');
  await page.evaluate(()=>{window.threadData=[];mount('sessions');});
  await expect(page.getByTestId('sidebar-empty-sessions')).toBeVisible();
  await page.getByTestId('session-new').focus();await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>created),1);
});

test('new session remains available while history loads or fails, and retry still recovers',async()=>{
  const before=await page.evaluate(()=>{window.holdThreads=true;mount('sessions');return window.created;});
  try {
    await expect(page.getByTestId('session-list-loading')).toBeVisible();
    const create=page.getByRole('button',{name:'新建会话',exact:true});
    await expect(create).toHaveCount(1);
    await create.focus();await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>window.created),before+1);
    await page.evaluate(()=>window.finishThreads({ok:false,error:{message:'Session history unavailable'}}));
    await expect(page.getByTestId('session-list-error')).toContainText('Session history unavailable');
    await expect(create).toHaveCount(1);
    await create.click();
    assert.equal(await page.evaluate(()=>window.created),before+2);
    await page.evaluate(()=>{window.holdThreads=false;});
    await page.getByRole('button',{name:'重试',exact:true}).click();
    await expect(page.getByTestId('session-list-error')).toHaveCount(0);
    await expect(page.getByTestId('session-list-loading')).toHaveCount(0);
    await expect(create).toHaveCount(1);
    await expect(page.getByLabel('搜索会话')).toBeVisible();
  } finally {
    await page.evaluate(()=>{window.holdThreads=false;window.finishThreads?.({ok:true,data:{threads:window.threadData}});});
  }
});

test('project and search surfaces keep long content readable in narrow and wide themes',async()=>{
  const audit=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  for(const theme of ['light','dark']) for(const width of [380,820,1280]) {
    await page.evaluate(({theme,width})=>{document.documentElement.dataset.theme=theme;document.getElementById('root').style.width=width+'px';mount('portal');},{theme,width});
    await page.getByTestId('portal-card-first').waitFor();
    await page.getByTestId('portal-view-list').click();
    for(const view of ['list','cards']) {
      await page.getByTestId('portal-view-'+view).click();
      const bounds=await page.getByTestId('portal').evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));
      assert.ok(bounds.scroll<=bounds.width+1,JSON.stringify({width,theme,view,bounds}));
      await page.getByTestId('portal-card-actions-first').evaluate(el=>{el.parentElement.open=true;});
      await page.getByTestId('portal-card-edit-first').hover();
      const result=await page.evaluate(source=>(0,eval)(source)({root:'#root',viewport:true}),audit);assert.equal(result.cut,0,JSON.stringify(result.issues));
      if(process.env.ROC_WORKSPACE_CAPTURE){await mkdir(process.env.ROC_WORKSPACE_CAPTURE,{recursive:true});await page.getByTestId('portal').screenshot({path:join(process.env.ROC_WORKSPACE_CAPTURE,theme+'-'+width+'-'+view+'.png')});}
    }
  }
  await page.evaluate(()=>mount('search'));
  await expect(page.getByTestId('search-item-first')).toBeVisible();
  await expect(page.getByTestId('search-palette-input')).toBeFocused();
  await page.getByTestId('search-palette-input').press('Enter');
  assert.equal(await page.evaluate(()=>opened.at(-1)),'first');
});
