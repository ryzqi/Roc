import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {loadScientificSearchApi,scientificSearchFixture,hash} from './fixtures/scientific-search-fixture.mjs';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api, ScientificQueryOrchestrator;
before(async () => {
  [api,{ScientificQueryOrchestrator}] = await Promise.all([loadScientificSearchApi(),
    importTypeScriptModule('src/main/plugins/research/scientific-query-orchestrator.ts',{platform:'node',tempDir:'.runtime/tmp'})]);
});
after(() => api?.dispose());

async function secondPaper(f) {
  const metadata = {...f.metadata,id:'second-paper',externalId:'second-paper',doi:'10.1234/second',title:'Second source'};
  const bibliography = {citationKey:'second',entryType:'article',fields:{title:metadata.title},preambles:[],csl:null,
    title:metadata.title,authors:metadata.authors,doi:metadata.doi,publishedYear:2026,abstract:null,url:null};
  const path = join(f.root,'source-2.pdf'); await writeFile(path,f.bytes);
  const document = f.repository.documents.import({id:'second-document',libraryItemId:null,projectId:f.project.id,
    filename:'source-2.pdf',mediaType:'application/pdf',sourcePath:'source-2.pdf',sourceHash:hash(f.bytes),size:f.bytes.length,
    entry:{metadata,bibliography}},false).document;
  const parseId = 'second-parse';
  const {paperIR:_first,...data} = f.data;
  f.repository.documents.begin(document.id,parseId);
  const ir = f.repository.documents.buildPaperIR(document.id,parseId,data);
  data.paperIR = await new api.PaperIRRepository(f.root).publish(ir);
  const building=f.repository.scientificIndex.begin({ir,paperIR:data.paperIR,projectId:null,source:{kind:'library'},
    embedding:null,policy:{tableTokens:64}});
  f.repository.scientificIndex.publish(building.id,()=>({paperIR:data.paperIR,embedding:null}),
    ()=>f.repository.documents.complete(document.id,parseId,data,null));
  return {document,path,generationId:building.id};
}

test('final snapshot verification rejects an earlier paper replaced while a later original is verified', async () => {
  const f = await scientificSearchFixture(api,{embedded:false});
  try {
    const second = await secondPaper(f);
    const found = await f.router.search({...f.request('Original method'),documentIds:[f.document.id,second.document.id],
      rerank:'none',planning:'rules'});
    const order = found.snapshot.generations.map(g => g.generationId);
    assert.equal(order.length,2);
    const priorPath = order[0] === second.generationId ? second.path : f.source;
    const original = f.router.snapshots.verifySource.bind(f.router.snapshots);
    let replacements = 0;
    f.router.snapshots.verifySource = async (scope,generation,signal) => {
      if (generation.id === order[1] && ++replacements === 1) {
        const bytes=Buffer.from(f.bytes); bytes[bytes.length-1] ^= 1;
        await writeFile(priorPath,bytes);
      }
      return await original(scope,generation,signal);
    };
    await assert.rejects(f.router.snapshots.assertCurrent(f.project.id,found.snapshot.generations,
      new AbortController().signal), /research_scientific_search_source_changed/);
    assert.equal(replacements,1);
  } finally {await f.close();}
});

test('unified search reuses one verified publication but independent context reopens and verifies it', async () => {
  const f = await scientificSearchFixture(api,{embedded:false});
  try {
    const verifySource=f.router.snapshots.verifySource.bind(f.router.snapshots);
    const verifyIndex=f.repository.scientificIndex.verify.bind(f.repository.scientificIndex);
    let originals=0,indexes=0;
    f.router.snapshots.verifySource=async (...args)=>{originals++;return await verifySource(...args);};
    f.repository.scientificIndex.verify=(...args)=>{indexes++;return verifyIndex(...args);};
    const query=new ScientificQueryOrchestrator(f.router,f.embeddings);
    const result=await query.search({...f.request('Original method'),planning:'rules',rerank:'none'});
    assert.equal(result.rounds.length,1);
    assert.ok(result.sourceRefs.length);
    assert.deepEqual({originals,indexes},{originals:1,indexes:1});
    await f.router.readContext({search:result.rounds[0],candidateIds:[],budget:{maxTokens:8000}});
    assert.deepEqual({originals,indexes},{originals:2,indexes:2});
  } finally {await f.close();}
});

test('DB changes after opening a verified publication still trigger index integrity checks', async () => {
  const f = await scientificSearchFixture(api,{embedded:false});
  try {
    const current=await f.router.snapshots.captureVerified(f.project.id,[f.generation],new AbortController().signal);
    f.db.prepare("UPDATE research_scientific_fts SET content='invalid replacement' WHERE generation_id=?").run(f.generation.id);
    assert.throws(()=>current.checkCurrent(),/research_scientific_fts_invalid/);
  } finally {await f.close();}
});

test('slow local source finalization is reflected in the overall budget result', async () => {
  const f=await scientificSearchFixture(api,{embedded:false});
  try {
    const sourceRefs=f.router.sourceRefs.bind(f.router);
    f.router.sourceRefs=async (...args)=>{await delay(1_100);return await sourceRefs(...args);};
    const service=new ScientificQueryOrchestrator(f.router,f.embeddings,1_000);
    const result=await service.search({...f.request('Original method'),planning:'rules',rerank:'none'});
    assert.ok(result.elapsedMs>=1_000);
    assert.equal(result.stopReason,'time_budget');
    assert.ok(result.degradation.includes('time_budget'));
    assert.ok(result.sourceRefs.length, 'do not drop mandatory validation simply because it is slow');
  } finally {await f.close();}
});

test('the unified return boundary rejects references changed after a round has returned', async () => {
  const f=await scientificSearchFixture(api,{embedded:false});
  try {
    const refs=f.router.sourceRefs.bind(f.router);
    f.router.sourceRefs=async (...args)=>{
      const result=await refs(...args);
      const bytes=Buffer.from(f.bytes); bytes[bytes.length-1] ^= 1;
      await writeFile(f.source,bytes);
      return result;
    };
    const service=new ScientificQueryOrchestrator(f.router,f.embeddings);
    await assert.rejects(service.search({...f.request('Original method'),planning:'rules',rerank:'none'}),
      /research_scientific_search_source_changed/);
  } finally {await f.close();}
});
