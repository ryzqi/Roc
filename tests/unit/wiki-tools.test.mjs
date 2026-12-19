import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';
let api;
before(async()=>{api=await loadResearchTestApi();});after(()=>api?.dispose());
function scene() {
  const f=createResearchFixture(api,'reading');
  f.repository.knowledge.upsertFromSource({id:'source',projectId:f.project.id,sourceType:'experiment',sourceId:'source',
    title:'Original source',content:'Synthetic evidence.',chunks:[{content:'Synthetic evidence.',locator:'row:1'}],embeddingPolicy:'none'});
  f.evidence=f.repository.evidence.capture({projectId:f.project.id,chunkId:'source:chunk:0'});
  f.registry=new api.CapabilityRegistry();for(const c of api.researchWikiCapabilities)f.registry.declare('research',c);
  api.registerResearchWikiCapabilities({pluginId:'research',capabilities:f.registry},f.repository.wiki);
  f.host=(name,args)=>f.registry.invoke(`research.wiki.${name}`,{...args,projectId:f.project.id});
  f.controller=new AbortController();
  f.tools=api.createWikiTools({projectId:f.project.id,signal:f.controller.signal,capabilities:f.registry});
  f.call=async(name,args)=>{
    const result=await f.tools.find(t=>t.name===name).invoke({type:'tool_call',id:'fixture',name,args});
    return JSON.parse(result.content);
  };
  return f;
}
test('real SDK Wiki tools read host drafts, bind project and navigate original citations',async()=>{
  const f=scene();try {
    const created=await f.host('create',{title:'Synthetic topic',kind:'topic',template:'method',evidenceIds:[f.evidence.id],claimIds:[]});
    await f.repository.wiki.idle();
    const search=(await f.call('wiki_search',{kind:'page',query:'Synthetic',offset:0})).data;assert.equal(search.pages.length,2);
    const filtered=(await f.call('wiki_search',{kind:'page',query:'Synthetic',offset:0,layers:['L2'],templates:['method']})).data;
    assert.deepEqual(filtered.pages.map(page=>page.id),[created.page.id]);
    assert.deepEqual((await f.call('wiki_read',{view:'relations',pageId:created.page.id})).data.relations,[]);
    const read=(await f.call('wiki_read',{view:'page',pageId:created.page.id,offset:0})).data;
    assert.equal(read.derived,true);assert.equal(read.sources[0].evidenceId,f.evidence.id);assert.match(read.fallback,/research_search_scientific_knowledge/);
    assert.ok(JSON.stringify(read).length<=12000);
    assert.deepEqual((await f.call('wiki_read',{view:'page',pageId:created.page.id,offset:0})).data, read);
    await assert.rejects(()=>f.call('wiki_read',{view:'page',pageId:created.page.id,offset:3}),/expectedVersion/u);
    const good = (await f.call('wiki_read',{view:'page',pageId:created.page.id,offset:3,expectedVersion:read.version})).data;
    assert.equal(good.version,read.version);
    const follow=(await f.call('wiki_read',{view:'follow',pageId:created.page.id,expectedRevision:read.page.revision,targetPageId:read.links[0].id})).data;
    assert.equal(follow.page.kind,'source');
    const saved=await f.host('draft',{pageId:created.page.id,expectedRevision:read.page.revision,expectedBasisDigest:read.basisDigest,
      section:{id:'synthesis',title:'Synthesis',body:`Observed synthetic result [${f.evidence.id}].`,evidenceIds:[f.evidence.id],claimIds:[],links:[]}});
    assert.equal(saved.page.revision,2);assert.equal(f.repository.wiki.read(f.project.id,created.page.id).current.reason,'assistant');
    const checked=await f.host('read',{pageId:created.page.id});assert.deepEqual(checked.lint,saved.lint);
    await assert.rejects(()=>f.call('wiki_read',{view:'page',pageId:created.page.id,offset:3,expectedVersion:read.version}),
      /research_wiki_page_version_changed/u);
    const restarted = (await f.call('wiki_read',{view:'page',pageId:created.page.id})).data;
    assert.notEqual(restarted.version,read.version);
    assert.equal(restarted.page.revision,saved.page.revision);
    for(const name of ['create','draft','resynthesize','retry_paper','update_sources','lint'])
      assert.ok(!f.tools.some(tool=>tool.name===`research_wiki_${name}`));
    const other=f.repository.createProject({title:'Other',description:'',workspacePath:'/tmp/wiki-tools-other'});
    await assert.rejects(()=>f.call('wiki_search',{kind:'page',query:'',offset:0,projectId:other.id}));
    f.controller.abort();await assert.rejects(()=>f.call('wiki_search',{kind:'page',query:'',offset:0}));
  }finally{await f.repository.wiki.shutdown();f.close();}
});
test('navigation continues past old per-run quotas and read tools never mutate originals',async()=>{
  const f=scene();try {
    f.repository.wiki.start();await f.repository.wiki.idle();
    const changes=f.db.prepare('SELECT total_changes()').pluck().get();
    for(let i=0;i<12;i++)await f.call('wiki_search',{kind:'page',query:'missing',offset:i});
    await f.call('wiki_search',{kind:'page',query:'missing',offset:12});
    assert.equal(f.db.prepare('SELECT total_changes()').pluck().get(),changes);
    assert.deepEqual(f.tools.map(t=>t.name).sort(),api.WIKI_TOOL_DESCRIPTORS.map(t=>t.name).sort());
    assert.ok(api.WIKI_TOOL_DESCRIPTORS.every(t=>t.effectClass==='none'&&t.executionScopes.join()==='main,subagent'));
  }finally{await f.repository.wiki.shutdown();f.close();}
});

test('combined Wiki read preserves page and section results with strict revision and view inputs',async()=>{
  const f=scene();try {
    const created=await f.host('create',{title:'Combined content',kind:'topic',template:'method',evidenceIds:[f.evidence.id],claimIds:[]});
    await f.repository.wiki.idle();
    const pageRequest={pageId:created.page.id,offset:0};
    const page=(await f.call('wiki_read',{view:'page',...pageRequest})).data;
    assert.deepEqual(await f.call('wiki_read',{view:'page',...pageRequest}),{view:'page',data:page});
    assert.ok(page.sections.length>0);
    const sectionRequest={pageId:created.page.id,sectionId:page.sections[0].id,expectedRevision:page.page.revision,offset:0,maxChars:100};
    const section=(await f.call('wiki_read',{view:'section',...sectionRequest})).data;
    assert.deepEqual(await f.call('wiki_read',{view:'section',...sectionRequest}),{view:'section',data:section});
    const changes=f.db.prepare('SELECT total_changes()').pluck().get();
    for(const invalid of [
      {view:'page',...pageRequest,sectionId:page.sections[0].id},
      {view:'page',...pageRequest,expectedRevision:page.page.revision},
      {view:'section',pageId:created.page.id,sectionId:page.sections[0].id},
      {view:'section',...sectionRequest,expectedRevision:page.page.revision+1},
      {view:'page',...pageRequest,projectId:'other'},
      {view:'unknown',...pageRequest}
    ])await assert.rejects(()=>f.call('wiki_read',invalid));
    assert.equal(f.db.prepare('SELECT total_changes()').pluck().get(),changes);
    f.controller.abort();
    await assert.rejects(()=>f.call('wiki_read',{view:'page',...pageRequest}));
  }finally{await f.repository.wiki.shutdown();f.close();}
});
