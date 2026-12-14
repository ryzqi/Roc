import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi, scientificSearchFixture} from './fixtures/scientific-search-fixture.mjs';
import {withResearchTestWorker, createResearchTestRoleTools} from './fixtures/research-test-kit.mjs';

let api, writing, query, registration;
before(async () => {
  [api, writing, query, registration] = await Promise.all([loadScientificSearchApi(), ...[
    'writing-context-service', 'scientific-query-orchestrator', 'writing-context-capabilities'
  ].map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {
    platform:'node',tempDir:'.runtime/tmp',external:['@napi-rs/canvas']
  }))]);
});
after(() => api?.dispose());

async function fixture({legacy = false} = {}) {
  const f = await scientificSearchFixture(api,{embedded:false});
  if (legacy) f.repository.scientificIndex.retireSource(null,f.document.id);
  const completed = withResearchTestWorker(api,f.repository,f.run.id,f.project.id,id=>f.repository.runs.complete(id,f.project.id,
    {title:'Approved reading anchor',markdown:'Fixed original material.',claims:[],sections:[],verdict:'uncertain'}));
  const artifactId = completed.outputArtifactIds[0];
  f.db.prepare("UPDATE research_artifacts SET status='approved' WHERE id=?").run(artifactId);
  f.db.prepare("UPDATE research_projects SET current_stage='writing' WHERE id=?").run(f.project.id);
  f.db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='writing'").run(f.project.id);
  const queued = f.repository.runs.begin({projectId:f.project.id,expectedStage:'writing',instruction:'Prepare source context',requestId:'writing-replay'});
  const run = withResearchTestWorker(api,f.repository,queued.id,f.project.id,id=>f.repository.runs.markRunning(id,f.project.id,{providerId:'fixture',modelId:'fixture'}));
  const orchestrator = new query.ScientificQueryOrchestrator(f.router,f.embeddings);
  let preparations=0, replays=0, searches=0, retrievalIdentity='fixture';
  const controller = new AbortController();
  const dependencies = {query:async(...args)=>{searches++;return orchestrator.search(...args);},
    assertCurrent:f.router.assertCurrent.bind(f.router),configIdentity:()=>({retrieval:retrievalIdentity,knowledge:'fixture'})};
  const service = new writing.WritingContextService(f.repository,dependencies,f.db);
  const tools = createResearchTestRoleTools(api,{run,context:f.repository.runs.getContext(run.id),repository:f.repository,
    signal:controller.signal,capabilities:{invoke:async(name,{replayContextId,...request},signal)=>{
      assert.equal(name,'research.writing.prepareContext');
      assert.equal(signal,controller.signal);
      if (replayContextId !== undefined) {replays++;return service.replayPrepared(request,replayContextId,signal);}
      preparations++;return service.prepare(request,signal);
    }}});
  const prepare = tools.find(tool=>tool.name==='prepare_writing_context');
  const request = {artifactId,sectionTitle:'Related Work',sectionGoal:legacy?'Uncommonlegacy recovery':'Original method Dataset C F1',documentIds:[]};
  const putLegacy = (content='Uncommonlegacy recovery evidence.',projectId=f.project.id) => f.repository.knowledge.upsertKnowledgeDocument({
    id:'legacy-file',projectId,sourceType:'file',sourceId:'legacy-file.md',title:'Uncommonlegacy recovery',content,
    chunks:[{content,locator:'lines 1-1'}],embeddingConfigId:null
  });
  return {...f,run,artifactId,service,dependencies,controller,prepare,request,putLegacy,
    setConfig:value=>{retrievalIdentity=value;}, counts:()=>({preparations,replays,searches})};
}

test('real stage replay is idempotent but rejects a reparsed original even without Wiki navigation',async()=>{
  const f=await fixture();
  try {
    const first=await f.prepare.invoke(f.request);
    assert.equal(first.wikiNavigation.hints.length,0);
    assert.ok(first.sourcePapers.length);
    const evidenceCount=f.repository.evidence.list(f.project.id).length;
    const events=()=>f.db.prepare("SELECT count(*) AS n FROM research_workflow_events WHERE type='writing_context_prepared'").get().n;
    assert.deepEqual(await f.prepare.invoke(f.request),first);
    assert.deepEqual(f.counts(),{preparations:1,replays:1,searches:2});
    assert.equal(events(),1); assert.equal(f.repository.evidence.list(f.project.id).length,evidenceCount);
    const current=await f.publish();
    assert.notEqual(current.ir.identity.parseId,first.sourcePapers[0].parseId);
    await assert.rejects(f.prepare.invoke(f.request),/research_writing_source_context_stale|research_scientific_.*(?:stale|changed)/);
    assert.equal(f.counts().preparations,1); assert.equal(f.counts().searches,2); assert.equal(events(),1);
  } finally {await f.close();}
});

test('replay checks canonical source bytes, effective configuration, and cancellation rather than just project membership',async()=>{
  for (const change of ['bytes','config','cancel']) {
    const f=await fixture();
    try {
      await f.prepare.invoke(f.request);
      if(change==='bytes')await writeFile(f.source,Buffer.from('changed original PDF bytes'));
      if(change==='config')f.setConfig('changed');
      if(change==='cancel'){
        const original=f.dependencies.assertCurrent;
        f.dependencies.assertCurrent=async(...args)=>{const check=await original(...args);f.controller.abort(new Error('replay_cancelled'));return check;};
      }
      await assert.rejects(f.prepare.invoke(f.request),change==='cancel'?/replay_cancelled/:
        change==='config'?/research_writing_context_stale/:/research_document_source_changed/);
      assert.equal(f.counts().preparations,1);assert.equal(f.counts().searches,2);
    } finally {await f.close();}
  }
});

test('cached generic knowledge navigation is rejected after index version or project ownership changes',async()=>{
  for(const change of ['version','scope']){
    const f=await fixture({legacy:true});
    try{
      f.putLegacy();
      const first=await f.prepare.invoke(f.request);
      assert.ok(first.knowledgeLeads.some(lead=>lead.documentId==='legacy-file'));
      assert.deepEqual(await f.prepare.invoke(f.request),first);
      if(change==='scope'){
        const foreign=f.repository.createProject({title:'Other',description:'Different scope',workspacePath:`${f.root}/foreign`}).id;
        f.db.prepare("UPDATE research_knowledge_documents SET project_id=? WHERE id='legacy-file'").run(foreign);
        f.db.prepare("UPDATE research_knowledge_chunks SET project_id=? WHERE document_id='legacy-file'").run(foreign);
      }else f.putLegacy('Uncommonlegacy altered indexed source.');
      await assert.rejects(f.prepare.invoke(f.request),/research_(?:writing_knowledge_context_stale|knowledge_.*|project_.*)/);
      assert.equal(f.counts().preparations,1);assert.equal(f.counts().searches,2);
    }finally{await f.close();}
  }
});

test('internal replay stays on the existing capability and requires the exact receipt request',async()=>{
  const f=await fixture();
  try{
    const first=await f.prepare.invoke(f.request);
    await assert.rejects(f.prepare.invoke({...f.request,replayContextId:first.contextId}),/Received tool input did not match|invalid|unrecognized/i);
    await assert.rejects(f.service.replayPrepared({...f.request,projectId:f.project.id,sectionGoal:'different goal'},first.contextId),/request_mismatch/);
    const handlers=new Map();
    registration.registerResearchWritingContextCapabilities({pluginId:'fixture',capabilities:{register:(_plugin,descriptor,handler)=>{
      handlers.set(descriptor.name,{descriptor,handler});
    }}},f.service);
    assert.deepEqual([...handlers.keys()],['research.writing.prepareContext','research.writing.checkGrounding','research.writing.reviewImpact']);
    const {descriptor,handler}=handlers.get('research.writing.prepareContext');
    assert.deepEqual(await handler(descriptor.inputSchema.parse({...f.request,projectId:f.project.id,replayContextId:first.contextId})),first);
    assert.equal(f.counts().preparations,1);assert.equal(f.counts().searches,2);
  }finally{await f.close();}
});
