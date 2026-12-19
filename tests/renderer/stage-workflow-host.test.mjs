import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import Database from 'better-sqlite3';
import electronPath from 'electron';
import {_electron,expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {loadResearchTestApi,researchSearchPlanFixture,readRequiredInputs} from '../unit/fixtures/research-test-kit.mjs';
import {ideaCanvasContentFixture,ideaPlanBodyFixture} from '../unit/fixtures/research-idea-plan.mjs';

const outputRoot=resolve(process.env.ROC_STAGE_HOST_ARTIFACTS??'.planning/2026-12-17-roc-tools-v2/artifacts/continue-stage-ui1');
let output;
let api,db,agentDb,repository,tasks,runtime,app,page,windowId,bridge,draftProject,draftArtifact,draft;
let active={},generation=0,releaseStage;
const calls=[],models=[],errors=[],checks=[];
const methods=['getWorkflow','listStageRuns','startStageRun','cancelStageRun','getGateReviewContext','transitionWorkflow',
  'listResearchProposals','getResearchProposal','rejectResearchProposal','submitResearchProposal'];
const createProject=title=>repository.createProject({title,description:'真实宿主界面验收',workspacePath:join(output,`workspace-${++generation}`)});
const capture=async name=>{await page.screenshot({path:join(output,`${checks.length+1}-${name}.png`),fullPage:true});checks.push({name});};
const countRuns=id=>db.prepare('SELECT count(*) FROM research_stage_runs WHERE project_id=?').pluck().get(id);
before(async()=>{
  await mkdir(outputRoot,{recursive:true});output=await mkdtemp(join(outputRoot,'run-'));api=await loadResearchTestApi();
  db=new Database(join(output,'research.sqlite'));agentDb=new Database(join(output,'agent.sqlite'));
  db.pragma('foreign_keys = ON');agentDb.pragma('foreign_keys = ON');
  api.applyResearchDatabaseSchema(db,()=>new Date().toISOString());api.applyAgentDatabaseSchema(agentDb);
  tasks=new api.ResearchTaskRepository(agentDb);repository=new api.ResearchRepository(db,tasks);
  const handlers=new Map(),context={pluginId:'research',capabilities:{register(_id,descriptor,handler){handlers.set(descriptor.name,handler);}}};
  const invokeCapability=(name,input)=>{assert.ok(handlers.has(name),name);return handlers.get(name)(input);};
  bridge=api.createPluginCapabilityAdapter({invokeCapability});
  const gate=api.createResearchHumanGate({repository});
  const executor={async prepare(){return {providerId:'fixture',modelId:'fixture',async execute(input){
    models.push({runId:input.run.id,instruction:input.run.instruction,tools:input.tools.map(tool=>tool.name)});
    await readRequiredInputs(input);
    if (active.deferCompletion) {
      active.deferCompletion = false;
      await new Promise((resolve,reject)=>{
        releaseStage=resolve;
        if(input.signal.aborted)reject(input.signal.reason);
        else input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});
      });
    }
    if(input.run.instruction==='等待取消')await new Promise((_,reject)=>{
      if(input.signal.aborted)reject(input.signal.reason);else input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});
    });
    return {modelVersion:'fixture',output:{title:'人工宿主检索策略',markdown:'可审核的真实阶段产物',claims:[],sections:[],verdict:'uncertain',
      searchPlan:researchSearchPlanFixture(input.run.instruction)}};
  }};}};
  runtime=new api.ResearchStageRuntime(repository,{invoke:invokeCapability},executor,gate,{cancelOwned:async()=>{}},(taskId,projectId)=>{
    if (!page || page.isClosed() || active.muteStageUpdates) return;
    void page.evaluate(event=>window.publishTaskUpdate(event),{taskId,projectId}).catch(error=>errors.push(error.message));
  });
  runtime.attachTaskController(new api.ResearchTaskController(tasks,{stages:runtime,cancelChat:async()=>assert.fail('no Agent parent'),cancelJob:async()=>assert.fail('no job')}));
  api.registerResearchRunCapabilities(context,repository.runs,runtime,repository.reviews,new api.ExecutionGrantBroker(agentDb));
  api.registerResearchArtifactInspectorCapability(context,repository);
  handlers.set('research.workflow.get',input=>repository.getWorkflow(input.id));
  handlers.set('research.workflow.transition',input=>{
    api.requireResearchHuman('research.workflow.transition',input.projectId);
    if(input.action==='approve')return gate.approve(input);if(input.action==='reject')return gate.reject(input);return runtime.transition(input);
  });
  const proposals=new api.ResearchProposalService(repository,{verifyPublication:async()=>assert.fail('no experiment')},
    {get:async()=>assert.fail('no result')},{verify:async()=>assert.fail('no figure'),readRunFile:async()=>assert.fail('no file')},{inspect:async()=>assert.fail('no journal')});
  api.registerResearchProposalCapabilities(context,proposals);
  draftProject=createProject('科研提案宿主');
  db.prepare('UPDATE research_projects SET current_stage=? WHERE id=?').run('ideation',draftProject.id);
  db.prepare('UPDATE research_stage_states SET status=? WHERE project_id=? AND stage=?').run('ready',draftProject.id,'ideation');
  draftArtifact=repository.createArtifact({projectId:draftProject.id,stage:'ideation',kind:'idea_canvas',title:'构想草稿目标',path:null});
  const canvas=repository.ideas.save({artifactId:draftArtifact.id,expectedVersion:null,...ideaCanvasContentFixture()});
  draft={projectId:draftProject.id,artifactId:draftArtifact.id,
    artifactVersion:repository.inspectArtifact({projectId:draftProject.id,artifactId:draftArtifact.id,expectedVersion:null}).snapshot.version,
    kind:'idea_plan',payload:{artifactId:draftArtifact.id,canvas:{version:canvas.version,contentHash:canvas.contentHash},parent:null,revisionReason:null,body:ideaPlanBodyFixture()}};
  const directory=join(output,'renderer');await mkdir(directory,{recursive:true});
  await buildViteRenderer({directory,style:'body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,sans-serif}main{padding:24px;max-width:650px}',script:`
    import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {StageWorkflowPanel} from './src/renderer/project/StageWorkflowPanel';
    import {ResearchProposalPicker} from './src/renderer/artifacts/ResearchProposalPicker';
    import {ArtifactEditorBoundary} from './src/renderer/artifacts/artifact-editor-guard';
    import {requestNavigation} from './src/renderer/app/navigation-guard';
    const listeners=new Set();
    window.publishTaskUpdate=event=>{for(const listener of listeners)listener(event);};
    const client={api:{research:{...Object.fromEntries(${JSON.stringify(methods)}.map(method=>[method,input=>window.callMain(method,input)])),
      onTaskUpdated:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}}}};
    const root=createRoot(document.getElementById('root'));let generation=0;
    window.mount=(kind,props)=>{window.opened=[];window.picked=[];window.navigations=0;flushSync(()=>root.render(
      <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict>
        <ArtifactEditorBoundary key={++generation} projectId={props.projectId}><main>
          {kind==='stage'?<StageWorkflowPanel client={client} {...props} onOpenTask={id=>window.opened.push(id)} onOpenArtifact={request=>window.opened.push(request)}/>:
            <ResearchProposalPicker client={client} {...props} disabled={false} onPick={proposal=>window.picked.push(proposal)}/>}
        </main></ArtifactEditorBoundary>
      </LazyMotion></MotionConfig>));};
    window.navigateAway=()=>requestNavigation({page:'research',projectId:'another-project'},()=>window.navigations++);
    window.clear=()=>flushSync(()=>root.render(null));
  `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(output,'userData'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:760,height:980}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});page=await app.firstWindow();page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));windowId=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.id);
  await page.exposeFunction('callMain',async(method,input)=>{
    calls.push({method,input});
    const current=active;
    const request=current.stale&&method==='transitionWorkflow'?{...input,expectedSearchPlanHash:'0'.repeat(64)}:input;
    const result=await bridge.invoke(`research.${method}`,[request],current.noSender?0:windowId);
    if(current.loseReply===method){delete current.loseReply;assert.equal(result.ok,true,JSON.stringify(result));
      return {ok:false,error:{code:'fixture_reply_lost',category:'degraded',message:'宿主写入成功，但连接丢失回执。',retryable:true}};}
    return result;
  });
  await page.waitForFunction(()=>typeof window.mount==='function');
});
after(async()=>{
  try{if(page&&!page.isClosed())await page.evaluate(()=>window.clear());await app?.close();await runtime?.shutdown();
    await Promise.all([repository?.wiki.shutdown(),repository?.paperCards.shutdown(),repository?.knowledgeJobs.shutdown()]);}
  finally{db?.close();agentDb?.close();api?.dispose();await writeFile(join(output,'result.json'),JSON.stringify({status:errors.length===0?'completed':'failed',checks,calls,models,errors},null,2));}
  assert.deepEqual(errors,[]);
});
async function scene(kind,props){active={};calls.length=0;await page.evaluate(({kind,props})=>window.mount(kind,props),{kind,props});
  await page.getByTestId(kind==='stage'?'host-stage-toggle':'artifact-proposal-load').waitFor();
  if(kind==='stage'){await page.getByTestId('host-stage-toggle').click();await expect(page.getByTestId('host-stage-current')).toContainText('发现');}}
async function fillStage(instruction){await page.getByTestId('host-stage-instruction').fill(instruction);}
async function openDraft(){await page.getByText('创建待审核提案',{exact:true}).click();await page.getByTestId('host-proposal-rationale').fill('人工草案仍需领域审核');}

test('blank and missing-sender starts do not write, and read-only projects expose only read actions',async()=>{
  const project=createProject('只读与授权');await scene('stage',{projectId:project.id,writable:true});
  await expect(page.getByTestId('host-stage-start')).toBeDisabled();active.noSender=true;
  await fillStage('不能绕过窗口身份');await page.getByTestId('host-stage-start').click();await expect(page.getByRole('alert')).toBeVisible();
  assert.equal(countRuns(project.id),0);await scene('stage',{projectId:project.id,writable:false});
  assert.equal(await page.getByTestId('host-stage-start').count(),0);assert.equal(await page.getByTestId('host-stage-approve').count(),0);
  await capture('readonly-and-sender');
});
test('lost start receipt retries the same request once; manual whole-stage gate rejects stale and missing identity',async()=>{
  const project=createProject('阶段重试和审核');await scene('stage',{projectId:project.id,writable:true});
  await fillStage('原始研究问题不会被助手覆盖');active.loseReply='startStageRun';active.muteStageUpdates=true;
  await page.getByTestId('host-stage-start').click();
  await expect(page.getByRole('alert')).toContainText('丢失回执');await runtime.waitForIdle();assert.equal(countRuns(project.id),1);
  await page.getByTestId('host-stage-start').click();await page.getByTestId('host-stage-review-read').waitFor();
  const starts=calls.filter(call=>call.method==='startStageRun');assert.equal(starts.length,2);assert.deepEqual(starts[0].input,starts[1].input);
  assert.equal(models.filter(model=>model.instruction==='原始研究问题不会被助手覆盖').length,1);
  await page.getByTestId('host-stage-review-read').click();await page.getByTestId('host-stage-search-plan').waitFor();
  await expect(page.getByTestId('host-stage-search-plan')).toContainText('原始研究问题不会被助手覆盖');
  active.stale=true;await page.getByTestId('host-stage-approve').click();await expect(page.getByRole('alert')).toBeVisible();
  assert.equal(repository.getWorkflow(project.id).currentStage,'discovery');active.stale=false;active.noSender=true;
  await page.getByTestId('host-stage-approve').click();await expect(page.getByRole('alert')).toBeVisible();assert.equal(repository.getWorkflow(project.id).currentStage,'discovery');
  active.noSender=false;await page.getByTestId('host-stage-approve').click();await expect(page.getByTestId('host-stage-current')).not.toContainText('发现');
  assert.equal(repository.getWorkflow(project.id).currentStage,'retrieval');await capture('start-retry-exact-gate');
});
test('real task updates reveal the gate without refresh, and a rejected run can rerun the identical instruction',async()=>{
  const project=createProject('阶段自动跟进');await scene('stage',{projectId:project.id,writable:true});
  await fillStage('同一个研究目标全文保留');
  const reads=()=>calls.filter(item=>['getWorkflow','listStageRuns'].includes(item.method)).length;
  const previousReads=reads();
  await page.evaluate(async()=>{
    window.publishTaskUpdate({projectId:'another-project',taskId:'unrelated'});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(reads(),previousReads,'foreign project update must not invalidate the visible stage');
  releaseStage=undefined;active.deferCompletion=true;
  await page.getByTestId('host-stage-start').click();await page.getByTestId('host-stage-running').waitFor();
  await expect.poll(()=>typeof releaseStage).toBe('function');
  releaseStage();await runtime.waitForIdle();
  await expect(page.getByTestId('host-stage-running')).toHaveCount(0);
  await page.getByTestId('host-stage-review-read').click();await page.getByTestId('host-stage-search-plan').waitFor();
  await page.getByTestId('host-stage-history').locator('summary').first().click();
  await expect(page.getByTestId('host-stage-handoff-facts')).toContainText('冻结输入工件 0 项');
  await expect(page.getByTestId('host-stage-handoff-facts')).toContainText('成果 1 项');
  await page.getByTestId('host-stage-reject').click();await expect(page.getByTestId('host-stage-start')).toBeEnabled();
  assert.equal(repository.getWorkflow(project.id).currentStage,'discovery');
  await expect(page.getByTestId('host-stage-instruction')).toHaveValue('同一个研究目标全文保留');
  await page.getByTestId('host-stage-start').click();await page.getByTestId('host-stage-review-read').waitFor();
  const started=calls.filter(call=>call.method==='startStageRun');
  assert.equal(started.length,2);
  assert.equal(started[0].input.instruction,started[1].input.instruction);
  assert.notEqual(started[0].input.requestId,started[1].input.requestId);
  assert.equal(countRuns(project.id),2);
  await capture('live-stage-followthrough-and-rerun');
});

test('stop awaits a real executing role and recovery reads its retained task without executing again',async()=>{
  const project=createProject('停止和恢复');await scene('stage',{projectId:project.id,writable:true});await fillStage('等待取消');
  await page.getByTestId('host-stage-start').click();await page.getByTestId('host-stage-cancel').waitFor();
  const run=repository.runs.list({projectId:project.id,limit:20})[0];assert.ok(models.some(model=>model.runId===run.id));
  await page.getByTestId('host-stage-cancel').click();await expect(page.getByTestId('host-stage-cancel')).toHaveCount(0);
  assert.equal(repository.runs.get(run.id,project.id).status,'cancelled');assert.equal(tasks.get(run.taskId,project.id).status,'cancelled');
  const before=models.length;await scene('stage',{projectId:project.id,writable:false});await page.getByTestId('host-stage-history').locator('summary').click();
  await expect(page.getByTestId('host-stage-history')).toContainText('cancelled');assert.equal(models.length,before);
  await page.getByTestId('host-stage-history').getByText('查看关联任务',{exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.opened),[run.taskId]);
  await capture('stop-task-history');
});
test('proposal drafts block navigation, reject malformed JSON locally and replay a lost host receipt without approving',async()=>{
  await scene('proposal',{...draft,writable:true});await openDraft();await page.getByTestId('host-proposal-payload').fill('{invalid');
  await page.getByTestId('host-proposal-submit').click();await expect(page.getByRole('alert')).toBeVisible();
  assert.equal(calls.filter(call=>call.method==='submitResearchProposal').length,0);
  await page.evaluate(()=>window.navigateAway());await page.getByTestId('artifact-draft-discard').waitFor();
  assert.equal(await page.evaluate(()=>window.navigations),0);await page.getByRole('button',{name:'继续编辑',exact:true}).click();
  await page.getByTestId('host-proposal-payload').fill(JSON.stringify(draft.payload,null,2));active.loseReply='submitResearchProposal';
  await page.getByTestId('host-proposal-submit').click();await expect(page.getByRole('alert')).toContainText('丢失回执');
  assert.equal(db.prepare('SELECT count(*) FROM research_proposals').pluck().get(),1);
  await page.getByTestId('host-proposal-submit').click();await page.getByTestId('artifact-proposal-item').waitFor();
  const saved=calls.filter(call=>call.method==='submitResearchProposal');assert.equal(saved.length,2);assert.deepEqual(saved[0].input,saved[1].input);
  assert.equal(db.prepare('SELECT count(*) FROM research_idea_plan_versions').pluck().get(),0);
  await page.getByTestId('artifact-proposal-fill').click();await expect(page.getByText('已填入审核草稿',{exact:true})).toBeVisible();
  assert.deepEqual(await page.evaluate(()=>window.picked),[{kind:'idea_plan',payload:draft.payload}]);
  await capture('typed-draft-retry');
});
test('read-only proposal recovery shows the exact persisted human source and no draft or domain write actions',async()=>{
  await scene('proposal',{...draft,writable:false});await page.getByTestId('artifact-proposal-load').click();await page.getByTestId('artifact-proposal-item').waitFor();
  await page.getByTestId('artifact-proposal-item').getByText('来源与依据',{exact:true}).click();
  await expect(page.getByTestId('artifact-proposal-item')).toContainText(`window:${windowId}`);
  assert.equal(await page.getByTestId('host-proposal-draft').count(),0);assert.equal(await page.getByTestId('artifact-proposal-fill').count(),0);
  assert.equal(await page.getByTestId('artifact-proposal-reject').count(),0);assert.ok(calls.every(call=>['listResearchProposals','getResearchProposal'].includes(call.method)));
  await capture('proposal-readonly-history');
});
