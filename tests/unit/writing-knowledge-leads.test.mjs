import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi, scientificSearchFixture} from './fixtures/scientific-search-fixture.mjs';

let api, writing, query, leads, tools, schema;
before(async () => {
  [api, writing, query, leads, tools, schema] = await Promise.all([
    loadScientificSearchApi(), ...[
      'src/main/plugins/research/writing-context-service.ts',
      'src/main/plugins/research/scientific-query-orchestrator.ts',
      'src/main/plugins/research/writing-knowledge-leads.ts',
      'src/main/plugins/agent/writing-tools.ts',
      'src/shared/schemas/research-writing-context.ts'
    ].map(path => importTypeScriptModule(path, {platform:'node',tempDir:'.runtime/tmp',external:['@napi-rs/canvas']}))
  ]);
});
after(() => api?.dispose());

async function fixture({scientific = false} = {}) {
  const f = await scientificSearchFixture(api, {embedded:false});
  if (!scientific) f.repository.scientificIndex.retireSource(null, f.document.id);
  f.db.prepare("UPDATE research_projects SET current_stage='writing' WHERE id=?").run(f.project.id);
  f.db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='writing'").run(f.project.id);
  const artifact = f.repository.createArtifact({projectId:f.project.id,stage:'writing',kind:'manuscript',title:'Knowledge leads',path:null});
  const orchestrator = new query.ScientificQueryOrchestrator(f.router, f.embeddings), retrievals = [];
  const dependencies = {query: async (...args) => {
    const result = await orchestrator.search(...args); retrievals.push(result); return result;
  }, assertCurrent:f.router.assertCurrent.bind(f.router),configIdentity:()=>({retrieval:'fixture',knowledge:'fixture'})};
  const service = new writing.WritingContextService(f.repository, dependencies, f.db);
  const request = {projectId:f.project.id,artifactId:artifact.id,sectionTitle:'Uncommonlegacy',
    sectionGoal:'Uncommonlegacy',documentIds:[]};
  const add = (id, {sourceType='file', content='Uncommonlegacy recovery evidence with a precise condition.',
    locator='lines 1-1', projectId=f.project.id} = {}) => f.repository.knowledge.upsertKnowledgeDocument({
    id,projectId,sourceType,sourceId:`${id}.md`,title:`Uncommonlegacy ${id}`,content,
    chunks:[{content,locator}],embeddingConfigId:null
  });
  const search = (searchQuery='Uncommonlegacy', projectId=f.project.id) => f.repository.knowledge.searchKnowledge({
    request:{query:searchQuery,projectId,limit:20,candidateLimit:100,embeddingConfigId:null},vector:null
  });
  return {...f,artifact,service,request,dependencies,retrievals,add,search};
}

test('main writing entry preserves actual generic search hits as version-bound leads, not original evidence', async () => {
  const f = await fixture();
  try {
    f.add('legacy-file'); f.add('legacy-note',{sourceType:'note'}); f.add('unlocated',{locator:null});
    const entry = tools.createWritingTools({projectId:f.project.id,signal:new AbortController().signal,
      capabilities:{invoke:(name,request,signal)=>{
        assert.equal(name,'research.writing.prepareContext'); return f.service.prepare(request,signal);
      }}}).find(tool=>tool.name==='research_prepare_writing_context');
    const {projectId,...request} = f.request;
    const result = await entry.invoke(request);
    const lead = result.knowledgeLeads.find(item=>item.documentId==='legacy-file');
    assert.ok(f.retrievals.every(value=>value.legacy.hits.some(hit=>hit.documentId==='legacy-file')));
    assert.ok(lead); assert.equal(lead.usage,'navigation_only'); assert.equal(lead.evidenceCapture,'requires_source_check');
    assert.deepEqual(lead.routes,['section_search','counter_search']);
    assert.equal(result.knowledgeLeads.find(item=>item.documentId==='legacy-note').evidenceCapture,'unsupported_note');
    assert.equal(result.knowledgeLeads.find(item=>item.documentId==='unlocated').evidenceCapture,'missing_locator');
    assert.deepEqual(result.sourcePapers,[]); assert.deepEqual(result.originalEvidenceIds,[]);
    assert.deepEqual(result.originalPassages,[]); assert.deepEqual(result.supportingClaims,[]);
    assert.ok(result.knowledgeGaps.some(gap=>gap.startsWith('source_missing:'))); assert.equal(result.status,'incomplete');
    assert.ok(result.limitations.some(message=>message.startsWith('knowledge_leads:')));
    assert.equal(f.repository.evidence.list(projectId).length,0,'navigation never captures or approves evidence');
    const context = f.repository.knowledge.readContext({projectId,chunkId:lead.chunkId,
      expectedIndexedVersion:lead.indexedVersion,maxChars:8000,neighbors:true});
    assert.ok(context.context.content.includes(lead.preview));
    const evidence = f.repository.evidence.capture({projectId,chunkId:lead.chunkId});
    assert.equal(evidence.excerpt,context.context.content,'existing exact capture remains available after source inspection');
    assert.throws(()=>f.repository.evidence.capture({projectId,chunkId:result.knowledgeLeads.find(item=>item.sourceType==='note').chunkId}),
      /research_evidence_source_unsupported/);
    const stored = JSON.parse(f.db.prepare('SELECT excerpt FROM research_provenance WHERE locator=?').get(result.contextId).excerpt);
    assert.deepEqual(stored.result.knowledgeLeads,result.knowledgeLeads);
    const legacyShape = structuredClone(result); delete legacyShape.knowledgeLeads;
    assert.equal(Object.hasOwn(schema.writingContextResultSchema.parse(legacyShape),'knowledgeLeads'),false,
      'old receipt serialization does not gain a new default property');
  } finally {await f.close();}
});

test('explicit scientific document selection never introduces broad fallback leads', async () => {
  const f = await fixture({scientific:true});
  try {
    f.add('legacy-file');
    const request = {...f.request,sectionGoal:'Original method Dataset C',documentIds:[f.document.id]};
    const result = await f.service.prepare(request);
    assert.deepEqual(result.knowledgeLeads,[]);
    assert.ok(result.sourcePapers.every(source=>source.documentId===f.document.id));
    assert.ok(f.retrievals.every(value=>value.legacy===null));
    assert.deepEqual(leads.writingKnowledgeLeads(f.repository,request,[{projectId:f.project.id,legacy:f.search()}]),[],
      'even a nonconforming upstream fallback cannot expand explicit selection');
  } finally {await f.close();}
});

test('lead projection is canonical, bounded, deduplicated and keeps both retrieval routes', async () => {
  const f = await fixture();
  try {
    f.add('long',{content:`${'a'.repeat(419)}🧪 Uncommonlegacy ${'context '.repeat(200)}`,locator:'l'.repeat(2100)});
    for (let index=0;index<10;index++) f.add(`ordinary-${index}`,{content:'Uncommonlegacy ordinary content'});
    f.add('counter-only',{content:'Counteruniqueword negative result'});
    const section = f.search(), counter = f.search('Counteruniqueword');
    // Presentation fields are not authority. The checked index must supply every byte we show.
    for (const hit of section.hits) {hit.content='FORGED PREVIEW';hit.title='FORGED TITLE';hit.locator='FORGED LOCATOR';}
    const result = leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:section},
      {projectId:f.project.id,legacy:counter}]);
    assert.equal(result.length,8); assert.equal(new Set(result.map(item=>item.chunkId)).size,8);
    assert.ok(result.some(item=>item.documentId==='counter-only' && item.routes.includes('counter_search')));
    assert.ok(result.every(item=>!JSON.stringify(item).includes('FORGED')));
    const long = leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:{...section,
      hits:section.hits.filter(item=>item.documentId==='long')}}])[0];
    assert.equal(long.preview,'a'.repeat(419)); assert.equal(long.contentChars>420,true);
    assert.equal(long.locator.length,2000); assert.equal(long.locatorTruncated,true);
    const twice = leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:counter},
      {projectId:f.project.id,legacy:counter}]);
    assert.equal(twice.length,1); assert.deepEqual(twice[0].routes,['section_search','counter_search']);
  } finally {await f.close();}
});

test('foreign, forged and changed indexed knowledge cannot publish or replay a lead', async () => {
  const f = await fixture();
  try {
    f.add('legacy-file');
    const result = f.search(), prepared = leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:result}]);
    leads.assertWritingKnowledgeLeadsCurrent(f.repository,f.project.id,prepared);
    const foreign = f.repository.createProject({title:'Foreign',description:'',workspacePath:join(f.root,'foreign')});
    f.add('foreign-file',{projectId:foreign.id});
    assert.throws(()=>leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:f.search('Uncommonlegacy',foreign.id)}]),
      /research_writing_knowledge_project_mismatch/);
    const forged = structuredClone(result); forged.hits[0].chunkId='not-in-the-signed-ranking';
    assert.throws(()=>leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:forged}]),
      /research_writing_knowledge_source_mismatch/);
    f.db.prepare('UPDATE research_knowledge_documents SET title=? WHERE id=?').run('Changed indexed title','legacy-file');
    assert.throws(()=>leads.writingKnowledgeLeads(f.repository,f.request,[{projectId:f.project.id,legacy:result}]),/source_changed/);
    assert.throws(()=>leads.assertWritingKnowledgeLeadsCurrent(f.repository,f.project.id,prepared),/knowledge_context_stale/);
    f.db.prepare('UPDATE research_knowledge_documents SET project_id=? WHERE id=?').run(foreign.id,'legacy-file');
    assert.throws(()=>leads.assertWritingKnowledgeLeadsCurrent(f.repository,f.project.id,prepared),/knowledge_project_mismatch/);
  } finally {await f.close();}
});

test('knowledge changing during preparation is rejected before any evidence or receipt is written', async () => {
  const f = await fixture();
  try {
    f.add('legacy-file'); let calls=0;
    const original = f.dependencies.query;
    f.dependencies.query = async (...args) => {
      const result = await original(...args);
      if (++calls===2) f.db.prepare('UPDATE research_knowledge_documents SET title=? WHERE id=?').run('Changed while retrieving','legacy-file');
      return result;
    };
    await assert.rejects(f.service.prepare(f.request),/research_knowledge_source_changed/);
    assert.equal(f.repository.evidence.list(f.project.id).length,0);
    assert.equal(f.db.prepare("SELECT count(*) FROM research_provenance WHERE locator LIKE 'writing-context:%'").pluck().get(),0);
    assert.equal(f.db.prepare("SELECT count(*) FROM research_workflow_events WHERE type='writing_context_prepared'").pluck().get(),0);
  } finally {await f.close();}
});
