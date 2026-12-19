import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import Database from 'better-sqlite3';
import {loadResearchTestApi, researchSearchPlanFixture, readRequiredInputs} from '../../../tests/unit/fixtures/research-test-kit.mjs';
import {ideaCanvasContentFixture, ideaPlanBodyFixture} from '../../../tests/unit/fixtures/research-idea-plan.mjs';

// 真实 SQLite、任务 DAG、租约、角色运行、宿主 IPC 和人工闸门；仅模型传输受控。
const output = resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/continue-stage-host1');
await mkdir(output, {recursive: true});
const api = await loadResearchTestApi();
const db = new Database(join(output, 'research.sqlite')), agentDb = new Database(join(output, 'agent.sqlite'));
db.pragma('foreign_keys = ON'); agentDb.pragma('foreign_keys = ON');
api.applyResearchDatabaseSchema(db, () => new Date().toISOString()); api.applyAgentDatabaseSchema(agentDb);
const tasks = new api.ResearchTaskRepository(agentDb), repository = new api.ResearchRepository(db, tasks);
const handlers = new Map(), calls = [], models = [], checks = [];
const context = {pluginId:'research', capabilities:{register(_plugin, descriptor, handler) {handlers.set(descriptor.name, handler);}}};
const invokeCapability = async (name, input) => {calls.push({name,input}); assert.ok(handlers.has(name), name); return handlers.get(name)(input);};
const bridge = api.createPluginCapabilityAdapter({invokeCapability});
const invoke = (method, input, windowId = 72) => bridge.invoke(`research.${method}`, [input], windowId);
const gate = api.createResearchHumanGate({repository});
const executor = {async prepare() {return {providerId:'fixture', modelId:'fixture', async execute(input) {
  models.push({runId:input.run.id, tools:input.tools.map(tool=>tool.name), context:input.context});
  await readRequiredInputs(input);
  if (input.run.instruction === '等待取消') await new Promise((_, reject) => {
    if (input.signal.aborted) reject(input.signal.reason);
    else input.signal.addEventListener('abort', () => reject(input.signal.reason), {once:true});
  });
  return {modelVersion:'fixture', output:{title:'人工启动的检索策略', markdown:'保留原始研究问题和固定查询。',
    claims:[], sections:[], verdict:'uncertain', searchPlan:researchSearchPlanFixture(input.run.instruction)}};
}};}};
const runtime = new api.ResearchStageRuntime(repository, {invoke:invokeCapability}, executor, gate, {cancelOwned:async()=>{}});
const controller = new api.ResearchTaskController(tasks, {stages:runtime,
  cancelChat:async()=>assert.fail('host task has no Agent parent'), cancelJob:async()=>assert.fail('no owned jobs')});
runtime.attachTaskController(controller);
api.registerResearchRunCapabilities(context, repository.runs, runtime, repository.reviews, new api.ExecutionGrantBroker(agentDb));
api.registerResearchArtifactInspectorCapability(context, repository);
handlers.set('research.workflow.get', input => repository.getWorkflow(input.id));
handlers.set('research.workflow.transition', input => {
  api.requireResearchHuman('research.workflow.transition', input.projectId);
  if (input.action === 'approve') return gate.approve(input);
  if (input.action === 'reject') return gate.reject(input);
  return runtime.transition(input);
});
const proposals = new api.ResearchProposalService(repository, {verifyPublication:async()=>assert.fail('no experiment')},
  {get:async()=>assert.fail('no result')}, {verify:async()=>assert.fail('no figure'),readRunFile:async()=>assert.fail('no file')},
  {inspect:async()=>assert.fail('no journal')});
api.registerResearchProposalCapabilities(context, proposals);
const pass = (name, evidence={}) => checks.push({name,...evidence});
const project = repository.createProject({title:'真实宿主阶段',description:'隔离工程验收',workspacePath:join(output,'workspace')});
try {
  const request = {projectId:project.id, expectedStage:'discovery', instruction:'原始研究问题不可被模型改写', requestId:'host-start'};
  assert.equal((await invoke('startStageRun', request, 0)).ok, false);
  await assert.rejects(invokeCapability('research.workflow.startRun', request), /research_dispatch_grant_required/);
  assert.equal(db.prepare('SELECT count(*) FROM research_stage_runs').pluck().get(), 0);
  pass('missing sender and model call cannot create a host task');
  const started = await invoke('startStageRun', request); assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.data.executionSnapshot.origin.kind, 'human');
  assert.equal(started.data.executionSnapshot.origin.actor.id, 'window:72');
  assert.equal(tasks.get(started.data.taskId, project.id).rootAgentRunId, null);
  assert.equal(tasks.requireExecution('stage', started.data.id, project.id).parentKind, null);
  assert.equal((await invoke('startStageRun', request, 73)).ok, false);
  assert.equal((await invoke('startStageRun', {...request,instruction:'不同内容'})).ok, false);
  const replay = await invoke('startStageRun', request); assert.equal(replay.ok, true); assert.equal(replay.data.id, started.data.id);
  pass('host actor, frozen inputs and DAG persisted; same sender replay is exact and foreign replay rejected', {runId:started.data.id});
  await runtime.waitForIdle();
  const completed = repository.runs.get(started.data.id, project.id);
  assert.equal(completed.status,'completed',completed.error); assert.equal(models.length,1);
  const review = await invoke('getGateReviewContext', {projectId:project.id,expectedStage:'discovery',artifactId:null});
  assert.equal(review.ok,true,JSON.stringify(review)); assert.equal(review.data.searchPlan.researchQuestion,request.instruction);
  assert.equal(repository.getWorkflow(project.id).stages[0].status,'waiting_approval');
  const approval = {projectId:project.id,expectedStage:'discovery',action:'approve',
    expectedArtifactVersions:review.data.artifactLinks.map(link=>({artifactId:link.artifactId,version:link.expectedVersion})),
    expectedSearchPlanHash:review.data.searchPlanHash};
  assert.equal((await invoke('transitionWorkflow', {...approval,expectedSearchPlanHash:'0'.repeat(64)})).ok,false);
  assert.equal((await invoke('transitionWorkflow', approval, 0)).ok,false);
  await assert.rejects(invokeCapability('research.workflow.transition', approval),/research_human_required/);
  assert.equal((await invoke('transitionWorkflow', approval)).ok,true);
  assert.equal(repository.getWorkflow(project.id).currentStage,'retrieval');
  pass('role output returns an unapproved plan; only exact human gate advances the stage');
  const pending = repository.createProject({title:'真实停止',description:'保留运行历史',workspacePath:join(output,'pending')});
  const running = await invoke('startStageRun',{projectId:pending.id,expectedStage:'discovery',instruction:'等待取消',requestId:'cancel-start'});
  assert.equal(running.ok,true,JSON.stringify(running));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(models.some(model => model.runId === running.data.id), 'cancel an executing role, not only its queue');
  assert.equal((await invoke('cancelStageRun',{projectId:project.id,runId:running.data.id})).ok,false);
  assert.equal((await invoke('cancelStageRun',{projectId:pending.id,runId:running.data.id},73)).ok,false);
  assert.equal(repository.runs.get(running.data.id,pending.id).status,'running');
  const cancelled = await invoke('cancelStageRun',{projectId:pending.id,runId:running.data.id});
  assert.equal(cancelled.ok,true,JSON.stringify(cancelled)); assert.equal(cancelled.data.status,'cancelled');
  assert.equal(tasks.get(running.data.taskId,pending.id).status,'cancelled');
  assert.equal((await invoke('getStageRun',{projectId:pending.id,runId:running.data.id})).data.status,'cancelled');
  pass('host cancellation awaits real abort and task cleanup; history remains readable');
  const draftProject = repository.createProject({title:'真实提案',description:'未审核草稿',workspacePath:join(output,'draft')});
  db.prepare('UPDATE research_projects SET current_stage=? WHERE id=?').run('ideation',draftProject.id);
  db.prepare('UPDATE research_stage_states SET status=? WHERE project_id=? AND stage=?').run('ready',draftProject.id,'ideation');
  const artifact = repository.createArtifact({projectId:draftProject.id,stage:'ideation',kind:'idea_canvas',title:'精确提案目标',path:null});
  const canvas = repository.ideas.save({artifactId:artifact.id,expectedVersion:null,...ideaCanvasContentFixture()});
  const draft = {projectId:draftProject.id,artifactId:artifact.id,requestId:'typed-host-draft',
    expectedArtifactVersion:repository.inspectArtifact({projectId:draftProject.id,artifactId:artifact.id,expectedVersion:null}).snapshot.version,
    rationale:'方法提案仍需单独人工审核',basis:[],proposal:{kind:'idea_plan',payload:{artifactId:artifact.id,
      canvas:{version:canvas.version,contentHash:canvas.contentHash},parent:null,revisionReason:null,body:ideaPlanBodyFixture()}}};
  assert.equal((await invoke('submitResearchProposal',draft,0)).ok,false);
  await assert.rejects(invokeCapability('research.proposals.submit',draft),error => error.code === 'research_human_required');
  assert.equal((await invoke('submitResearchProposal',{...draft,expectedArtifactVersion:'0'.repeat(64)})).ok,false);
  assert.equal((await invoke('submitResearchProposal',{...draft,projectId:project.id})).ok,false);
  assert.equal((await invoke('submitResearchProposal',{...draft,origin:{kind:'human',actor:{kind:'user',id:'window:72'}}})).ok,false);
  assert.equal(db.prepare('SELECT count(*) FROM research_proposals').pluck().get(),0);
  const saved = await invoke('submitResearchProposal',draft); assert.equal(saved.ok,true,JSON.stringify(saved));
  assert.equal(saved.data.snapshot.origin.kind,'human'); assert.equal(saved.data.snapshot.origin.actor.id,'window:72');
  assert.equal(saved.data.status,'pending'); assert.equal(saved.data.freshness,'current');
  assert.equal(db.prepare('SELECT count(*) FROM research_idea_plan_versions').pluck().get(),0);
  assert.deepEqual(await invoke('submitResearchProposal',draft),saved);
  assert.equal((await invoke('submitResearchProposal',draft,73)).ok,false);
  assert.equal((await invoke('submitResearchProposal',{...draft,rationale:'改变重试'})).ok,false);
  pass('typed host proposal persists exact actor and baseline, replays once and never creates a scientific review', {proposalId:saved.data.snapshot.id});
  const reopened = new Database(join(output,'research.sqlite'),{readonly:true});
  assert.equal(reopened.prepare('SELECT snapshot_json FROM research_proposals WHERE id=?').pluck().get(saved.data.snapshot.id),JSON.stringify(saved.data.snapshot));
  reopened.close();
  await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checks,calls,models,toolProtocolVersion:2},null,2));
  console.log(JSON.stringify({status:'passed',checks:checks.length,output}));
} finally {
  await runtime.shutdown();
  await Promise.all([repository.wiki.shutdown(),repository.paperCards.shutdown(),repository.knowledgeJobs.shutdown()]);
  db.close();agentDb.close();api.dispose();
}
