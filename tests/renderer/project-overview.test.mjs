import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors=[];
const clipSource=await readFile('scripts/ui-audit/clip-audit.js','utf8');
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-overview-'));
  await buildViteRenderer({directory,plugins:[tailwindcss()],style:'html,body,#root{height:100%}',script:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {OverviewView} from './src/renderer/project/OverviewView';
    import {WorkspaceScopeProvider} from './src/renderer/app/workspace-scope';
    import {LiteratureScopeProvider} from './src/renderer/literature/literature-scope';
    import './src/renderer/styles/index.css';
    const root=createRoot(document.getElementById('root'));let instance=0;
    const ok=data=>({ok:true,data});
    const task=(id,status,statusReason=null)=>({id,projectId:'project',status,statusReason,goal:'研究任务 '+id,updatedAt:'2026-11-23T00:00:00Z'});
    window.task=task;window.actions=[];window.reads=[];
    window.mount=(state={})=>{
      window.actions=[];window.reads=[];
      const tasks=state.tasks??[];
      const client={api:{research:{
        getProject:async()=>ok({id:'project',title:'科学证据复核',status:state.archived?'archived':'active',currentStage:'reading',description:state.goal??'核对已有文献与实验条件。'}),
        listTasks:async()=>state.tasksLoading?new Promise(()=>{}):state.taskError?{ok:false,error:{message:state.taskError}}:ok({tasks,hasMore:state.hasMore??false,nextTaskId:null}),
        listArtifacts:async()=>state.artifactError?{ok:false,error:{message:state.artifactError}}:ok(state.artifacts??[]),onTaskUpdated:()=>()=>{},
        getTaskDiagnostics:async({taskId})=>{window.reads.push(taskId);return ok({task:tasks.find(task=>task.id===taskId),executions:state.executions??[],
          continuationRunId:state.resumable?'run':null,canRestoreApproval:state.restoreApproval??false});},
        continueTask:()=>{throw new Error('Overview cannot resume a run');}
      },chat:{startRun:()=>{throw new Error('Overview cannot start a run');}}}};
      const scope={client,projectId:'project',projectTitle:state.title??'科学证据复核',writable:!state.archived,workspaceError:null,
        firstStepsVisible:state.firstSteps??false,firstStepsRequestId:state.firstStepsRequestId??0,
        dismissFirstSteps:()=>window.actions.push({kind:'dismiss'}),rebindWorkspace:()=>{},
        openTasks:id=>window.actions.push({kind:'task',id}),openAssistant:()=>window.actions.push({kind:'assistant'}),
        openView:(view,onNavigated)=>{window.actions.push({kind:'view',view});if(state.acceptNavigation!==false)onNavigated?.();},openLiterature:target=>window.actions.push(target),
        openArtifact:target=>window.actions.push(target)};
      const literature={items:state.items??[],hasMore:state.moreLiterature??false,query:state.query??'',selectedId:state.selectedId??null,
        error:state.literatureError??null,status:state.literatureStatus??'ready',reload:()=>{},requestImport:()=>window.actions.push({kind:'import'})};
      flushSync(()=>root.render(<WorkspaceScopeProvider value={scope}><LiteratureScopeProvider value={literature}>
        <OverviewView key={++instance}/></LiteratureScopeProvider></WorkspaceScopeProvider>));
    };
    window.mount();
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1440,height:1000}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
  await page.getByTestId('overview').waitFor();
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});

test('overview opens the authoritative destination without starting or resuming a run',async()=>{
  await page.evaluate(()=>window.mount());
  const action=page.getByTestId('overview-primary-action');
  await expect(action).toHaveText('开始研究');
  await action.click();assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'assistant'}]);
  for(const [status,label,resumable] of [['active','查看运行',false],['waiting_approval','处理审批',false],['paused','继续研究',true],['failed','查看任务',false]]) {
    await page.evaluate(({status,resumable})=>window.mount({tasks:[window.task('current',status)],resumable}),{status,resumable});
    await expect(action).toHaveText(label);
    await action.click();assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'task',id:'current'}]);
  }
  for(const state of [{restoreApproval:true},{status:'cancelled',reason:'research_task_cleanup_pending',label:'正在取消'},
    {status:'cancelled',reason:'research_task_cleanup_failed',label:'资源清理未确认'}]) {
    await page.evaluate(state=>window.mount({tasks:[window.task('blocked',state.status??'paused',state.reason??null)],resumable:true,...state}),state);
    await expect.poll(()=>page.evaluate(()=>window.reads.length)).toBe(1);
    await expect(action).toHaveText('查看任务');
    if(state.label) await expect(page.getByTestId('overview-current-task')).toContainText(state.label);
    await action.click();assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'task',id:'blocked'}]);
  }
  await page.evaluate(()=>window.mount({archived:true}));await expect(action).toHaveCount(0);
  await expect(page.getByRole('button',{name:'导入 PDF',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'打开写作',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'view',view:'writing'}]);
  await page.evaluate(()=>window.mount({archived:true,tasks:[window.task('saved','completed')],taskError:'任务暂时不可读取'}));
  await expect(action).toHaveText('查看任务');
});

test('overview shows real task reasons, artifact kinds and the partial history boundary',async()=>{
  await page.evaluate(()=>window.mount({hasMore:true,tasks:[window.task('first','failed','模型暂时不可用'),window.task('second','waiting_approval','请核对实验条件')],
    artifacts:[{id:'figure',kind:'figure',title:'实验比较图',status:'draft',updatedAt:'2026-11-23T00:00:00Z'},
      {id:'notes',kind:'reading_notes',title:'方法笔记',status:'approved',updatedAt:'2026-11-22T00:00:00Z'}]}));
  await expect(page.getByTestId('overview-task-scope')).toContainText('仅显示近期 2 项任务');
  await expect(page.getByTestId('overview-task-reason-first')).toHaveText('模型暂时不可用');
  await expect(page.getByTestId('overview-task-reason-second')).toHaveText('请核对实验条件');
  await expect(page.getByTestId('overview-artifacts')).toContainText('图稿');
  await expect(page.getByTestId('overview-artifacts')).toContainText('阅读笔记');
  await expect(page.getByTestId('overview-artifacts').getByRole('button',{name:/实验比较图/})).toContainText('草稿');
  await expect(page.getByTestId('overview-artifacts').getByRole('button',{name:/方法笔记/})).toContainText('已批准');
  await expect(page.getByTestId('overview-pending')).not.toContainText('研究任务 second');
  await page.getByTestId('overview-artifacts').getByRole('button',{name:/实验比较图/}).click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[{projectId:'project',artifactId:'figure',expectedVersion:null}]);
  await page.evaluate(()=>window.mount({tasks:[window.task('cleanup','cancelled','research_task_cleanup_failed'),window.task('unknown','failed','research_unknown_reason')]}));
  await expect(page.getByTestId('overview-current-task')).toContainText('资源清理未确认');
  await expect(page.getByTestId('overview-task-reason-cleanup')).toContainText('资源清理未确认');
  await expect(page.getByTestId('overview-task-reason-unknown')).toHaveCount(0);
  await expect(page.getByTestId('overview-pending')).not.toContainText('research_unknown_reason');
  await page.evaluate(()=>window.mount({tasks:[window.task('cleanup','cancelled','research_task_cleanup_failed'),
    window.task('cancelling','cancelled','research_task_cleanup_pending'),window.task('cancelled','cancelled')]}));
  await expect(page.getByTestId('overview-current-task')).toContainText('研究任务 cancelling');
  await expect(page.getByTestId('overview-current-task')).toContainText('正在取消');
  await expect(page.getByTestId('overview-pending')).toContainText('研究任务 cleanup');
  await expect(page.getByTestId('overview-pending')).not.toContainText('研究任务 cancelling');
  await expect(page.getByTestId('overview-pending')).not.toContainText('研究任务 cancelled');
  await page.evaluate(()=>window.mount({hasMore:true,tasks:[window.task('complete','completed')]}));
  await expect(page.getByTestId('overview-tasks-empty')).toHaveText('近期任务中没有进行中的研究');
  await page.evaluate(()=>window.mount({taskError:'任务暂时不可读取'}));
  await expect(page.getByRole('alert')).toContainText('任务暂时不可读取');
  await expect(page.getByTestId('overview-primary-action')).toHaveText('查看任务');
});

test('overview keeps gutters, shortcuts and section states compact at every canvas width',async()=>{
  await page.evaluate(()=>window.mount({tasks:[window.task('finished','completed')]}));
  await expect(page.getByTestId('overview-tasks-empty')).toBeVisible();
  for(const width of [1440,1184,900,760,720,560,380,320]) {
    await page.setViewportSize({width,height:900});
    const geometry=await page.evaluate(()=>{
      const content=document.querySelector('.overview-content');
      const style=getComputedStyle(content);
      const rect=content.getBoundingClientRect();
      const dashboard=document.querySelector('[data-testid="overview-dashboard"]');
      const columns=[...dashboard.children].map(element=>element.getBoundingClientRect());
      const header=document.querySelector('[data-testid="overview-header"]').getBoundingClientRect();
      const shortcuts=document.querySelector('[data-testid="overview-shortcuts"]').getBoundingClientRect();
      const empty=document.querySelector('[data-testid="overview-tasks-empty"]');
      const icon=empty.querySelector('svg').getBoundingClientRect();
      const label=empty.querySelector('p').getBoundingClientRect();
      return {padding:parseFloat(style.paddingInlineStart),margin:parseFloat(style.marginInlineStart),
        contentWidth:rect.width,canvasWidth:document.querySelector('[data-testid="overview"]').clientWidth,
        columnY:columns.map(column=>column.y),sectionHeight:empty.getBoundingClientRect().height,
        iconCenter:icon.y+icon.height/2,labelCenter:label.y+label.height/2,
        headerBottom:header.bottom,shortcutsTop:shortcuts.top,shortcutsBottom:shortcuts.bottom,dashboardTop:dashboard.getBoundingClientRect().top};
    });
    assert.ok(geometry.padding>=16,`page gutters at ${width}px: ${JSON.stringify(geometry)}`);
    if(width>=1184)assert.ok(Math.abs(geometry.margin-(geometry.canvasWidth-geometry.contentWidth)/2)<=1,'content centered in available canvas');
    assert.ok(geometry.shortcutsTop>=geometry.headerBottom && geometry.shortcutsBottom<geometry.dashboardTop,'shortcuts follow context before data');
    assert.ok(geometry.sectionHeight<=60,'empty section stays compact');
    assert.ok(Math.abs(geometry.iconCenter-geometry.labelCenter)<=1,'empty icon and label share a row');
    if(geometry.canvasWidth>=760)assert.equal(geometry.columnY[0],geometry.columnY[1],'wide canvas uses columns');
    else assert.ok(geometry.columnY[1]>geometry.columnY[0],'narrow canvas stacks sections');
    assert.equal(await page.getByTestId('overview').evaluate(element=>element.scrollWidth>element.clientWidth),false);
    if(process.env.ROC_UI_AUDIT_DIR && [1440,720,380].includes(width)) {
      await mkdir(process.env.ROC_UI_AUDIT_DIR,{recursive:true});
      await page.screenshot({path:join(process.env.ROC_UI_AUDIT_DIR,`overview-idle-${width}.png`)});
    }
  }
});

test('a confirmed empty project offers one starting area without an empty dashboard',async()=>{
  await page.evaluate(()=>window.mount());
  await expect(page.getByTestId('overview-empty-project')).toBeVisible();
  await expect(page.getByTestId('overview-dashboard')).toHaveCount(0);
  await expect(page.getByTestId('overview-literature-empty')).toContainText('尚未添加文献');
  await expect(page.getByTestId('overview-primary-action')).toHaveText('开始研究');
  await page.getByRole('button',{name:'添加文献',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'view',view:'library'},{kind:'import'}]);
  for(const theme of ['light','dark'])for(const width of [320,720,1440]) {
    await page.setViewportSize({width,height:1000});
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    assert.equal(await page.getByTestId('overview').evaluate(element=>element.scrollWidth>element.clientWidth),false);
    await expect(page.getByRole('button',{name:'添加文献',exact:true})).toBeVisible();
    if(process.env.ROC_UI_AUDIT_DIR) {
      await mkdir(process.env.ROC_UI_AUDIT_DIR,{recursive:true});
      await page.screenshot({path:join(process.env.ROC_UI_AUDIT_DIR,`overview-empty-${theme}-${width}.png`)});
    }
  }
  await page.evaluate(()=>window.mount({acceptNavigation:false}));
  await page.getByRole('button',{name:'添加文献',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'view',view:'library'}]);

  for(const state of [{hasMore:true},{query:'未匹配的研究主题'},{moreLiterature:true},{tasksLoading:true},
    {literatureStatus:'loading'},{literatureStatus:'error',literatureError:'文献读取失败'},
    {taskError:'任务读取失败'},{artifactError:'成果读取失败'}]) {
    await page.evaluate(state=>window.mount(state),state);
    await expect(page.getByTestId('overview-dashboard')).toBeVisible();
    await expect(page.getByTestId('overview-empty-project')).toHaveCount(0);
    if(state.tasksLoading) await expect(page.getByTestId('overview-primary-action')).toBeDisabled();
  }
});

test('first steps keep three useful steps, selection and accepted navigation at every width',async()=>{
  await page.evaluate(()=>window.mount({firstSteps:true,firstStepsRequestId:1,selectedId:'selected-paper'}));
  const guide=page.getByTestId('overview-first-steps');
  await expect(guide.getByRole('listitem')).toHaveCount(3);
  await expect(page.locator('#overview-first-steps-heading')).toBeFocused();
  await expect(page.getByTestId('overview-shortcuts')).toHaveCount(0);
  await expect(page.getByTestId('overview-empty-project')).toBeVisible();
  for(const [id,expected] of [
    ['discover',[{kind:'view',view:'discover'}]],['import',[{kind:'view',view:'library'},{kind:'import'}]],
    ['read',[{kind:'reader',libraryItemId:'selected-paper'}]],['ask',[{kind:'view',view:'knowledge'}]],
    ['write',[{kind:'view',view:'writing'}]],['skip',[{kind:'dismiss'}]]
  ]) {
    await page.evaluate(()=>window.actions=[]);
    await page.getByTestId('overview-first-steps-'+id).click();
    assert.deepEqual(await page.evaluate(()=>window.actions),expected);
  }
  for(const theme of ['light','dark'])for(const width of [320,380,720,1184,1440]) {
    await page.setViewportSize({width,height:1000});
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    assert.equal(await page.getByTestId('overview').evaluate(element=>element.scrollWidth>element.clientWidth),false);
    for(const button of await guide.getByRole('button').all())await expect(button).toBeVisible();
    if(process.env.ROC_UI_AUDIT_DIR) {
      await mkdir(process.env.ROC_UI_AUDIT_DIR,{recursive:true});
      await page.screenshot({path:join(process.env.ROC_UI_AUDIT_DIR,'overview-first-steps-'+theme+'-'+width+'.png')});
    }
  }
  await page.evaluate(()=>window.mount({firstSteps:true,archived:true}));
  await expect(page.getByTestId('overview-first-steps-import')).toHaveCount(0);
  await expect(page.getByTestId('overview-primary-action')).toHaveCount(0);
});

test('current work leads, approvals come first and recent results require saved records',async()=>{
  await page.evaluate(()=>window.mount({firstSteps:true,tasks:[window.task('current','active'),window.task('failed','failed'),
    window.task('approval','waiting_approval','核对数据后批准'),window.task('paused','paused'),window.task('older','failed')],
    executions:[{association:{taskId:'current',projectId:'project'},status:'active',stage:'writing',endedAt:null},
      {association:{taskId:'current',projectId:'project'},status:'completed',stage:'reading',endedAt:'2026-11-22T00:00:00Z'},
      {association:{taskId:'current',projectId:'project'},status:'failed',stage:'experiment',endedAt:'2026-11-23T00:00:00Z'}],
    artifacts:[{id:'old',kind:'manuscript',title:'已替代文稿',status:'superseded',updatedAt:'2026-11-24T00:00:00Z'}],
    items:[{id:'paper',archived:false,metadata:{title:'研究方法证据',publishedYear:2025},updatedAt:'2026-11-22T00:00:00Z'}]}));
  await expect(page.getByTestId('overview-current-task')).toContainText('研究任务 current');
  await expect(page.getByTestId('overview-pending').getByRole('button').first()).toContainText('研究任务 approval');
  await expect(page.getByTestId('overview-pending').getByRole('button')).toHaveCount(3);
  await expect(page.getByTestId('overview-last-completed')).toHaveText('最近完成：阅读');
  await expect(page.getByTestId('overview-artifacts')).toHaveCount(0);
  await expect(page.getByTestId('overview')).not.toContainText('已替代文稿');
  const current=await page.getByTestId('overview-current-task').boundingBox();
  const guide=await page.getByTestId('overview-first-steps').boundingBox();
  assert.ok(current.y<guide.y,'ongoing work comes before the guide');
  await page.getByTestId('overview-literature').getByRole('button',{name:/研究方法证据/}).click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[{kind:'reader',libraryItemId:'paper'}]);
  if(process.env.ROC_UI_AUDIT_DIR) {
    await mkdir(process.env.ROC_UI_AUDIT_DIR,{recursive:true});
    await page.screenshot({path:join(process.env.ROC_UI_AUDIT_DIR,'overview-current-attention.png')});
  }
});

test('overview goal expands by keyboard and layouts stay readable in both themes and densities',async()=>{
  await page.evaluate(()=>window.mount({goal:'核对完整研究条件和原始证据。'.repeat(45),tasks:[window.task('paused','paused','等待补充实验来源')],resumable:true}));
  const toggle=page.getByTestId('overview-goal-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  const collapsed=await page.getByTestId('overview-goal').boundingBox();
  await toggle.focus();await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded','true');
  assert.ok((await page.getByTestId('overview-goal').boundingBox()).height>collapsed.height);
  await toggle.press('Enter');
  for(const theme of ['light','dark'])for(const density of ['compact','comfortable'])for(const width of [380,720,1184,1280,1440]) {
    await page.setViewportSize({width,height:1000});
    await page.evaluate(({theme,density})=>{document.documentElement.dataset.theme=theme;document.documentElement.dataset.density=density;},{theme,density});
    assert.equal(await page.getByTestId('overview').evaluate(element=>element.scrollWidth>element.clientWidth),false);
    assert.equal((await page.evaluate(source=>(0,eval)(source)({viewport:true}),clipSource)).cut,0);
    if(process.env.ROC_UI_AUDIT_DIR) {
      await mkdir(process.env.ROC_UI_AUDIT_DIR,{recursive:true});
      await page.screenshot({path:join(process.env.ROC_UI_AUDIT_DIR,`overview-${theme}-${density}-${width}.png`)});
    }
  }
  await page.evaluate(()=>document.getElementById('root').style.width='320px');
  assert.equal(await page.getByTestId('overview').evaluate(element=>element.scrollWidth>element.clientWidth),false);
  await page.getByTestId('overview-primary-action').focus();
  await expect(page.getByTestId('overview-primary-action')).toBeFocused();
});
