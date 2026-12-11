import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {loadResearchTestApi,createResearchFixture,withResearchTestWorker,createResearchTestRoleTools} from './fixtures/research-test-kit.mjs';
let api;
before(async()=>{api=await loadResearchTestApi();});
after(()=>api?.dispose());
const plain={title:'Approved input',markdown:'Fixed material.',claims:[],sections:[],verdict:'uncertain'};
function fixture(){
  const f=createResearchFixture(api,'reading');
  const completed=withResearchTestWorker(api,f.repository,f.run.id,f.project.id,id=>f.repository.runs.complete(id,f.project.id,plain));
  const artifactId=completed.outputArtifactIds[0];
  f.db.prepare("UPDATE research_artifacts SET status='approved',kind='manuscript' WHERE id=?").run(artifactId);
  f.db.prepare("UPDATE research_projects SET current_stage='writing' WHERE id=?").run(f.project.id);
  f.db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='writing'").run(f.project.id);
  const queued=f.repository.runs.begin({projectId:f.project.id,expectedStage:'writing',instruction:'Read approved input',requestId:'writing'});
  const run=withResearchTestWorker(api,f.repository,queued.id,f.project.id,id=>f.repository.runs.markRunning(id,f.project.id,{providerId:'fixture',modelId:'fixture'}));
  return {...f,run,artifactId};
}

test('writing role binds project, input artifact and context receipts and rejects late cancellation or grant revocation',async()=>{
  const f=fixture(),controller=new AbortController();
  try{
    let calls=0,mutate=result=>result;
    const tools=createResearchTestRoleTools(api,{run:f.run,context:f.repository.runs.getContext(f.run.id),repository:f.repository,signal:controller.signal,
      capabilities:{invoke:async(name,request,signal)=>{
        calls++;assert.equal(request.projectId,f.project.id);assert.equal(signal,controller.signal);
        const result={...request,basisDigest:'0'.repeat(64),...(name.endsWith('checkGrounding')?
          {status:'ready',issues:[],checkedClaimIds:[]}:{status:'current',impacts:[],requiresHumanRevision:false})};
        return mutate(result);
      }}});
    const request={artifactId:f.artifactId,contextId:'writing-context:fixture'};
    const tool=tools.find(tool=>tool.name==='inspect_writing');
    assert.ok(!tools.some(tool=>['check_draft_grounding','review_writing_impact'].includes(tool.name)));
    await assert.rejects(tool.invoke(request));
    assert.equal(calls,0,'no implicit branch');
    for (const check of ['grounding','impact']) {
      const args={...request,check};
      const value=await tool.invoke(args);
      assert.equal(value.check,check); assert.equal(value.result.projectId,f.project.id);
      const previous=calls;
      await assert.rejects(tool.invoke({...args,artifactId:'another-project-artifact'}),/not_in_run_inputs/);
      assert.equal(calls,previous);
      for(const field of ['projectId','artifactId','contextId']){
        mutate=result=>({...result,[field]:'foreign'});
        await assert.rejects(tool.invoke(args),/tool_binding_invalid/,field);
      }
      mutate=result=>result;
    }
    const check=()=>tool.invoke({...request,check:'grounding'});
    mutate=result=>{f.tasks.setStatus(f.run.taskId,f.project.id,'paused','fixture',['active']);return result;};
    await assert.rejects(check(),/task_not_active/);
    f.tasks.setStatus(f.run.taskId,f.project.id,'active','fixture',['paused']);
    mutate=result=>{controller.abort(new Error('writing_role_cancelled'));return result;};
    await assert.rejects(check(),/writing_role_cancelled/);
  }finally{await f.close();}
});


test('writing worker replay reauthorizes Wiki-only sources even when original retrieval has no passage',async()=>{
  const f=fixture(),controller=new AbortController();
  const authorize=f.repository.scientificExtraction.authorizeDocument,readCurrent=f.repository.wiki.readCurrent;
  try{
    let calls=0,revoked=false,mutate=page=>page;
    f.repository.wiki.readCurrent=async(projectId,pageId,signal)=>{
      assert.equal(projectId,f.project.id);assert.equal(pageId,'wiki:one');assert.equal(signal,controller.signal);
      return mutate({page:{id:'wiki:one',projectId:f.project.id,revision:1},current:{revision:1,sections:[
        {id:'section',title:'Open questions',body:'Check the population and measurement conditions.',status:'current'}]}});
    };
    const authorized=[];
    f.repository.scientificExtraction.authorizeDocument=(projectId,documentId)=>{
      assert.equal(projectId,f.project.id);authorized.push(documentId);
      if(revoked&&documentId==='wiki-only-document')throw new Error('research_scientific_document_scope_invalid');
    };
    const result={contextId:'writing-context:wiki-only',basisDigest:'a'.repeat(64),projectId:f.project.id,artifactId:f.artifactId,
      sourcePapers:[],relevantFacts:[],originalEvidenceIds:[],supportingClaims:[],counterEvidence:[],
      knowledgeGaps:['no original evidence'],limitations:[],status:'incomplete',
      wikiNavigation:{status:'matched',mode:'bm25',degradation:null,
        hints:[{pageId:'wiki:one',revision:1,pageTitle:'Unreviewed overview',sectionId:'section',sectionTitle:'Open questions',
          excerpt:'Check the population and measurement conditions.',sourceDocumentIds:['wiki-only-document'],conflictCandidate:false}],
        focusedDocumentIds:['wiki-only-document'],recoveredDocumentIds:[]}};
    const tools=createResearchTestRoleTools(api,{run:f.run,context:f.repository.runs.getContext(f.run.id),repository:f.repository,
      signal:controller.signal,capabilities:{invoke:async(name,request,signal)=>{
        if (request.replayContextId === undefined) calls++;
        else assert.equal(request.replayContextId,result.contextId);
        assert.equal(name,'research.writing.prepareContext');assert.equal(request.projectId,f.project.id);
        assert.equal(signal,controller.signal);return result;
      }}});
    const prepare=tools.find(tool=>tool.name==='prepare_writing_context');
    assert.match(prepare.description,/不是引文或审核结论/);
    const request={artifactId:f.artifactId,sectionTitle:'Discussion',sectionGoal:'Resolve comparison conditions',documentIds:[]};
    assert.deepEqual(await prepare.invoke(request),result);
    assert.deepEqual(await prepare.invoke(request),result);
    assert.equal(calls,1,'same authorized invocation replays the durable preparation');
    assert.deepEqual(authorized,Array(5).fill('wiki-only-document'));
    revoked=true;
    await assert.rejects(prepare.invoke(request),/document_scope_invalid/);
    assert.equal(calls,1,'revoked Wiki source must not re-run or return the cached preparation');
    assert.equal(authorized.at(-1),'wiki-only-document');
    revoked=false;
    for(const change of [
      page=>({...page,page:{...page.page,revision:2}}),
      page=>({...page,current:{...page.current,revision:2}}),
      page=>({...page,current:null}),
      page=>({...page,current:{...page.current,sections:[]}}),
      page=>({...page,current:{...page.current,sections:page.current.sections.map(section=>({...section,status:'stale'}))}}),
      page=>({...page,current:{...page.current,sections:page.current.sections.map(section=>({...section,body:'Different conclusion.'}))}}),
      page=>({...page,page:{...page.page,projectId:'foreign'}}),
      ()=>{throw new Error('wiki_page_not_found');}
    ]){
      mutate=change;
      await assert.rejects(prepare.invoke(request),/research_writing_wiki_context_stale/);
      assert.equal(calls,1,'stale cached navigation fails closed without duplicating a preparation effect');
    }
    mutate=page=>{revoked=true;return page;};
    await assert.rejects(prepare.invoke(request),/document_scope_invalid/,'membership is rechecked after async Wiki validation');
    revoked=false;
    mutate=page=>{f.tasks.setStatus(f.run.taskId,f.project.id,'paused','fixture',['active']);return page;};
    await assert.rejects(prepare.invoke(request),/task_not_active/);
    f.tasks.setStatus(f.run.taskId,f.project.id,'active','fixture',['paused']);
    mutate=page=>{controller.abort(new Error('writing_role_cancelled'));return page;};
    await assert.rejects(prepare.invoke(request),/writing_role_cancelled/);
  }finally{
    f.repository.scientificExtraction.authorizeDocument=authorize;f.repository.wiki.readCurrent=readCurrent;await f.close();
  }
});

test('historical stage snapshot with four separate tools keeps its exact manifest and old result shapes', async () => {
  const f = fixture();
  try {
    const context = f.repository.runs.getContext(f.run.id);
    const toolNames = f.run.toolNames.flatMap(name => name === 'read_source_lineage'
      ? ['read_source_migrations', 'read_source_replacements']
      : name === 'inspect_writing' ? ['check_draft_grounding', 'review_writing_impact'] : [name]);
    const run = {...f.run, toolNames};
    const frozenInputs = api.freezeStageInputs(run, context);
    run.executionSnapshot = {...run.executionSnapshot, frozenInputs};
    // Recreate the persisted pre-consolidation shape in the run, grant and worker lease.
    const task = f.tasks.requireExecution('stage', run.id, run.projectId);
    f.db.prepare('UPDATE research_stage_runs SET snapshot_json=? WHERE id=?').run(JSON.stringify(run), run.id);
    f.agentDb.prepare("UPDATE research_task_executions SET snapshot_json=? WHERE kind='stage' AND execution_id=?")
      .run(JSON.stringify({...task, frozenInputs}), run.id);
    const node = f.tasks.graph.get(task.nodeBinding.nodeId, run.projectId);
    const inputHash = api.nodeInputHash(frozenInputs);
    const lease = {...node.lease,inputHash};
    f.agentDb.prepare('UPDATE research_task_nodes SET snapshot_json=? WHERE id=?')
      .run(JSON.stringify({...node,inputHash,lease}), node.id);
    const worker = run => api.withResearchWorker(lease,run);
    const tools = worker(()=>api.createResearchRoleTools({run, context, repository:f.repository,
      signal:new AbortController().signal, capabilities:{invoke:async (name, request)=> {
        assert.equal(name,'research.writing.checkGrounding');
        return {...request, basisDigest:'0'.repeat(64), status:'ready', issues:[], checkedClaimIds:[]};
      }}}));
    assert.deepEqual(tools.map(tool=>tool.name),toolNames);
    const reply = await worker(()=>tools.find(tool=>tool.name==='check_draft_grounding')
      .invoke({artifactId:f.artifactId,contextId:'writing-context:historical'}));
    assert.equal(reply.status,'ready');
    assert.equal(reply.contextId,'writing-context:historical');
    assert.equal(Object.hasOwn(reply,'check'),false);
    const stored = f.repository.runs.get(run.id, run.projectId);
    assert.deepEqual(stored.toolNames,toolNames);
    assert.deepEqual(stored.executionSnapshot.frozenInputs,frozenInputs);
    assert.throws(()=>worker(()=>api.createResearchRoleTools({run:{...run,toolNames:f.run.toolNames},context,
      repository:f.repository,capabilities:{},signal:new AbortController().signal})), /research_role_tool_binding_invalid/);
  } finally {await f.close();}
});
