import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
let api;
before(async()=>{api=await loadResearchTestApi();});
after(()=>api?.dispose());
const input = {id:'durable',projectId:null,sourceType:'literature',sourceId:'fixture',title:'Fixture',content:'old',
  chunks:[{content:'old',locator:null}],embeddingPolicy:'none'};

test('unreadable embedding credentials stay editable and replacement is atomic', async () => {
  const {ResearchEmbeddingService}=await importTypeScriptModule('src/main/plugins/research/embedding-service.ts',{platform:'node'});
  const f=createResearchFixture(api,'reading');let service;
  try {
    const knowledge=f.repository.knowledge;
    const config={id:'test',name:'Existing config',baseUrl:'https://fixture.invalid',model:'fixture',dimensions:2,enabled:true};
    knowledge.saveEmbeddingConfig(config,'unreadable-old-key');
    const savedSecrets=new Map(),warnings=[];let failWrite=true,providerCalls=0;
    service=new ResearchEmbeddingService(knowledge,{embed:async()=>{providerCalls++;return [[1,0]];}},{secrets:{
      get:async key=>{if(key==='unreadable-old-key') throw new Error('private decrypt failure');return savedSecrets.get(key)??null;},
      set:async(key,value)=>{if(failWrite) throw new Error('encryption unavailable');savedSecrets.set(key,value);},
      clear:key=>savedSecrets.delete(key)
    },logger:{warn:(...args)=>warnings.push(args)}});
    const listed=await service.listConfigs();
    assert.equal(listed.length,1);assert.equal(listed[0].keyConfigured,false);
    assert.doesNotMatch(JSON.stringify(warnings),/private decrypt failure/);
    await assert.rejects(()=>service.search({query:'old',projectId:null,limit:10,embeddingConfigId:null}),
      error=>error.code==='research_embedding_key_unavailable' && /重新.*密钥/.test(error.message));
    assert.equal(providerCalls,0,'an unreadable key must never yield a successful vector search');
    await assert.rejects(()=>service.saveConfig({...config,apiKey:'replacement-test-key'}),/encryption unavailable/);
    assert.equal(knowledge.listEmbeddingConfigRows()[0].api_key_secret_key,'unreadable-old-key');
    failWrite=false;
    const replaced=await service.saveConfig({...config,apiKey:'replacement-test-key'});
    assert.equal(replaced.keyConfigured,true);
    const row=knowledge.listEmbeddingConfigRows()[0];
    assert.notEqual(row.api_key_secret_key,'unreadable-old-key');
    assert.equal(row.revision,2);
    assert.equal(savedSecrets.get(row.api_key_secret_key),'replacement-test-key');
    await service.saveConfig({...config,apiKey:'replacement-test-key'});
    assert.equal(knowledge.listEmbeddingConfigRows()[0].revision,2,'unchanged usable key retains the embedding space');
  } finally {await service?.shutdown();f.close();}
});
test('source embedding jobs survive absent workers, expose failures and retry without replaying source content',async()=>{
  const f=createResearchFixture(api,'reading');
  try {
    f.repository.knowledge.upsertFromSource(input);
    f.repository.queueKnowledgeFromSource(input);
    f.repository.flushKnowledgeFromSource();
    assert.equal(f.repository.knowledgeJobs.list(null)[0].status,'queued');
    f.repository.knowledgeJobs.start(async()=>null);
    await f.repository.knowledgeJobs.idle();
    assert.equal(f.repository.knowledgeJobs.list(null)[0].status,'blocked');
    await f.repository.knowledgeJobs.shutdown();
  } finally {f.close();}
});

test('index lists respect project links and the selected document’s current parse', async () => {
  const f = createResearchFixture(api, 'reading');
  try {
    const {repository, project} = f;
    const {knowledge, knowledgeJobs: jobs} = repository;
    const other = repository.createProject({title: 'Other project', description: 'Fixture', workspacePath: '/tmp/roc-other-index-fixture'});
    const paper = (key, projectId) => repository.library.import([{
      metadata: {id: key, source: 'local', externalId: key, doi: null, title: key, authors: [],
        abstract: null, publishedYear: null, citationCount: null, url: null, openAccessUrl: null,
        importedAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z'},
      bibliography: {citationKey: key, entryType: 'article', fields: {title: key}, preambles: [], csl: null,
        title: key, authors: [], doi: null, publishedYear: null, abstract: null, url: null}
    }], projectId).items[0];
    const selected = paper('Selected', project.id), previous = paper('Previous', project.id);
    const unrelated = paper('Unrelated', other.id);
    const addJob = (id, sourceType, sourceId, projectId = null) => {
      knowledge.upsertFromSource({...input, id, sourceType, sourceId, projectId});
      jobs.enqueue(id);
    };
    for (const [documentId, parseId] of [['selected-document', 'selected-parse'], ['other-document', 'other-parse']]) {
      repository.documents.import({id: documentId, libraryItemId: selected.id, entry: null, projectId: project.id,
        filename: `${documentId}.pdf`, mediaType: 'application/pdf', sourcePath: `${documentId}.pdf`,
        sourceHash: createHash('sha256').update(documentId).digest('hex'), size: 1}, false);
      f.db.prepare("UPDATE research_documents SET status='ready', current_parse_id=? WHERE id=?").run(parseId, documentId);
      addJob(`document:${parseId}`, 'file', selected.id);
    }
    addJob('document:old-parse', 'file', selected.id);
    addJob('experiment:current', 'experiment', 'current', project.id);
    addJob('experiment:other', 'experiment', 'other', other.id);
    jobs.acceptPrepared('document:old-parse', {configId: 'fixture', revision: 1});
    const ids = rows => rows.map(row => row.documentId).sort();
    assert.deepEqual(ids(jobs.list(project.id)),
      ['document:other-parse', 'document:selected-parse', 'experiment:current', `library:${previous.id}`, `library:${selected.id}`].sort());
    const selectedDocument = {libraryItemId: selected.id, documentId: 'selected-document'};
    const [request] = api.parseIpcRequestArgs('roc:research:knowledge-jobs', [{projectId: project.id, literature: selectedDocument}]);
    assert.deepEqual(ids(jobs.list(request.projectId, request.offset, request.literature)), ['document:selected-parse']);
    assert.deepEqual(ids(jobs.list(project.id, 0, {libraryItemId: selected.id, documentId: null})),
      ['document:other-parse', 'document:selected-parse', `library:${selected.id}`]);
    assert.deepEqual(jobs.list(project.id, 0, {libraryItemId: unrelated.id, documentId: null}), []);
    assert.deepEqual(jobs.list(project.id, 0, {libraryItemId: previous.id, documentId: 'selected-document'}), []);
    assert.ok(ids(jobs.list(null)).includes(`library:${unrelated.id}`));
    repository.documents.begin('selected-document', 'new-parse');
    assert.deepEqual(jobs.list(project.id, 0, selectedDocument), []);
    repository.library.link(selected.id, other.id, true, {notify: false});
    assert.ok(ids(jobs.list(other.id)).includes(`library:${selected.id}`));
    repository.library.link(selected.id, project.id, false, {notify: false});
    assert.ok(!ids(jobs.list(project.id)).includes(`library:${selected.id}`));
  } finally {await f.close();}
});

test('restart recovery, failure retry, source replacement and deletion fence outstanding workers',async()=>{
  const f=createResearchFixture(api,'reading');
  try {
    const jobs=f.repository.knowledgeJobs;
    f.repository.knowledge.upsertFromSource(input); jobs.enqueue(input.id);
    f.db.prepare("UPDATE research_knowledge_jobs SET status='running'").run();
    let fail=true;
    jobs.start(async()=>{if(fail) throw new Error('private provider payload'); return {configId:'test',revision:1};});
    await jobs.idle();
    let job=jobs.list(null)[0];
    assert.equal(job.status,'failed'); assert.doesNotMatch(job.error,/private/);
    fail=false; jobs.retry(job.documentId,job.generation); await jobs.idle();
    assert.equal(jobs.list(null)[0].status,'ready');
    assert.equal(jobs.list(null)[0].attempts,2);
    let release, entered;
    const started=new Promise(resolve=>{entered=resolve;});
    const pending=new Promise(resolve=>{release=resolve;});
    let calls=0;
    jobs.start(async()=>{calls++; if(calls===1){entered();await pending;}return {configId:'test',revision:1};});
    jobs.enqueue(input.id);jobs.wake();await started;
    f.repository.knowledge.upsertFromSource({...input,content:'new',chunks:[{content:'new',locator:null}]});
    jobs.enqueue(input.id); release(); await jobs.idle();
    assert.equal(calls,2);
    assert.equal(jobs.list(null)[0].status,'ready');
    assert.equal(f.repository.knowledge.knowledgeDocument(input.id).content,'new');
    assert.throws(()=>jobs.retry(job.documentId,job.generation),/job_changed/);
    f.db.prepare('DELETE FROM research_knowledge_documents WHERE id=?').run(input.id);
    assert.deepEqual(jobs.list(null),[]);
    assert.throws(()=>f.db.transaction(()=>{f.repository.knowledge.upsertFromSource(input);jobs.enqueue(input.id);throw new Error('rollback');})(),/rollback/);
    assert.deepEqual(jobs.list(null),[]);
    await jobs.shutdown();
  } finally {f.close();}
});

test('shutdown cancels the active job and keeps it queued for recovery',async()=>{
  const f=createResearchFixture(api,'reading');
  try {
    const jobs=f.repository.knowledgeJobs;
    f.repository.knowledge.upsertFromSource(input);jobs.enqueue(input.id);
    let entered; const started=new Promise(resolve=>{entered=resolve;});
    jobs.start(async(_id,signal)=>{entered();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));throw new Error('cancelled');});
    await started; await jobs.shutdown();
    assert.equal(jobs.list(null)[0].status,'queued');
  } finally {f.close();}
});

test('durable jobs invoke the real embedding service and store only current chunks',async()=>{
  const {ResearchEmbeddingService}=await importTypeScriptModule('src/main/plugins/research/embedding-service.ts',{platform:'node'});
  const f=createResearchFixture(api,'reading');
  let service;
  try {
    const knowledge=f.repository.knowledge,jobs=f.repository.knowledgeJobs;
    knowledge.saveEmbeddingConfig({id:'test',name:'test',baseUrl:'https://fixture.invalid',model:'fixture',dimensions:2,enabled:true},'fixture-key');
    const embedded=[];
    service=new ResearchEmbeddingService(knowledge,{embed:async({texts})=>{embedded.push(...texts);return texts.map(()=>[1,0]);}},
      {secrets:{get:async()=> 'synthetic-key'},logger:{warn(){}}});
    knowledge.upsertFromSource(input);jobs.enqueue(input.id);
    jobs.start((id,signal)=>service.embedDocument(id,null,signal));await jobs.idle();
    assert.equal(jobs.list(null)[0].status,'ready');
    assert.equal(f.db.prepare('SELECT count(*) FROM research_knowledge_embeddings').pluck().get(),1);
    knowledge.upsertFromSource({...input,content:'old\nnew',chunks:[{content:'old',locator:null},{content:'new',locator:null}]});
    jobs.enqueue(input.id);jobs.wake();await jobs.idle();
    assert.deepEqual(embedded,['old','new'].map(text=>`Document: Fixture\nRole: unknown\nText:\n${text}`));
    assert.equal(f.db.prepare('SELECT count(*) FROM research_knowledge_embeddings').pluck().get(),2);
    knowledge.saveEmbeddingConfig({id:'test',name:'test',baseUrl:'https://fixture.invalid',model:'fixture-new',dimensions:2,enabled:true},'fixture-key');
    jobs.configurationChanged(); await jobs.idle();
    assert.deepEqual(embedded,['old','new','old','new'].map(text=>`Document: Fixture\nRole: unknown\nText:\n${text}`));
    assert.ok(f.db.prepare('SELECT space_key FROM research_knowledge_embeddings').all().some(row=>row.space_key.includes('2')));
    await jobs.shutdown();
  } finally {await service?.shutdown();f.close();}
});

test('transient query failures explicitly degrade while permission, integrity and cancellation fail',async()=>{
  const {ResearchEmbeddingService}=await importTypeScriptModule('src/main/plugins/research/embedding-service.ts',{platform:'node'});
  const f=createResearchFixture(api,'reading');let service;
  try {
    const knowledge=f.repository.knowledge;
    knowledge.saveEmbeddingConfig({id:'test',name:'test',baseUrl:'https://fixture.invalid',model:'fixture',dimensions:2,enabled:true},'fixture-key');
    knowledge.upsertFromSource(input);
    let failure=new Error('embedding_provider_http_429');
    service=new ResearchEmbeddingService(knowledge,{embed:async()=>{throw failure;}},{secrets:{get:async()=> 'synthetic-key'},logger:{warn(){}}});
    const request={query:'old',projectId:null,limit:10,embeddingConfigId:null};
    for(const [error,reason] of [[new Error('embedding_provider_http_429'),'rate_limit'],[new Error('embedding_provider_http_503'),'provider_unavailable'],
      [new TypeError('fetch failed'),'network'],[new DOMException('timeout','TimeoutError'),'timeout'],
      [new Error('embedding_provider_timeout'),'timeout']]) {
      failure=error;const result=await service.search(request);
      assert.equal(result.hits.length,1);assert.equal(result.ranking.degradation,reason);
      assert.equal(result.ranking.coverage.vector,'not_searched');knowledge.assertSearchCurrent(result);
    }
    for(const code of ['embedding_provider_http_401','embedding_provider_dimensions_mismatch','research_embedding_source_changed']) {
      failure=new Error(code);await assert.rejects(()=>service.search(request));
    }
    failure=new TypeError('fetch failed');
    await assert.rejects(()=>service.search(request,AbortSignal.abort()));
    f.db.prepare("UPDATE research_knowledge_chunks SET content_hash='corrupt'").run();
    await assert.rejects(()=>service.search(request),/source_corrupt/);
  }finally{await service?.shutdown();f.close();}
});

test('embedding publication rejects a title or section changed while the provider was running',async()=>{
  const f=createResearchFixture(api,'reading');
  try {
    const knowledge=f.repository.knowledge;
    knowledge.saveEmbeddingConfig({id:'test',name:'test',baseUrl:'https://fixture.invalid',model:'fixture',dimensions:2,enabled:true},'fixture-key');
    knowledge.upsertFromSource(input);
    for (const change of [()=>f.db.prepare('UPDATE research_knowledge_documents SET title=?').run('Changed title'),
      ()=>f.db.prepare('UPDATE research_knowledge_chunk_structure SET section=?').run('Changed section')]) {
      const chunks=knowledge.knowledgeChunks(input.id);change();
      assert.throws(()=>knowledge.storeChunkEmbeddings({configId:'test',configRevision:1,chunks,vectors:[Buffer.from(new Float32Array([1,0]).buffer)]}),/source_changed/);
    }
    assert.equal(f.db.prepare('SELECT count(*) FROM research_knowledge_embeddings').pluck().get(),0);
  }finally{f.close();}
});

test('the library outbox runs two independent jobs without replaying exhausted provider requests', async () => {
  const f = createResearchFixture(api, 'reading');
  try {
    const {knowledge, knowledgeJobs: jobs} = f.repository;
    for (const id of ['first', 'second', 'third']) {
      knowledge.upsertFromSource({...input, id});
      jobs.enqueue(id);
    }
    let running = 0, peak = 0;
    const calls = new Map();
    jobs.start(async (id, _signal, requireCurrent) => {
      running++;
      peak = Math.max(peak, running);
      const attempt = (calls.get(id) ?? 0) + 1;
      calls.set(id, attempt);
      try {
        await new Promise(resolve => setImmediate(resolve));
        requireCurrent();
        if (id === 'first' && attempt === 1) throw new Error('embedding_provider_http_429');
        if (id === 'second') throw new Error('embedding_provider_http_401');
        return {configId: 'test', revision: 1};
      } finally {running--;}
    });
    await jobs.idle();
    assert.equal(peak, 2);
    assert.equal(calls.get('first'), 1);
    assert.equal(calls.get('second'), 1);
    assert.equal(jobs.get('first').status, 'failed');
    assert.equal(jobs.get('second').status, 'failed');
    assert.equal(jobs.get('third').status, 'ready');
  } finally {await f.close();}
});

test('durable embedding jobs share the client budget of an initial request and three retries', async t => {
  const module = await importTypeScriptModule('src/main/plugins/research/embedding-client.ts', {platform: 'node'});
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0);
  const f = createResearchFixture(api, 'reading');
  let calls = 0;
  const client = new module.OpenAICompatibleEmbeddingClient(async () => {
    calls++;
    return new Response(null, {status: 504});
  });
  const config = {id: 'fixture', name: 'fixture', baseUrl: 'https://fixture.invalid/v1',
    model: 'fixture', dimensions: 2, enabled: true};
  try {
    const {knowledge, knowledgeJobs: jobs} = f.repository;
    knowledge.upsertFromSource(input);
    jobs.enqueue(input.id);
    jobs.start(async (_id, signal, requireCurrent) => {
      requireCurrent();
      await client.embed({config, apiKey: 'fixture-key', texts: ['old'], signal});
      return {configId: config.id, revision: 1};
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    for (const delayMs of [1_000, 2_000, 4_000]) {
      t.mock.timers.tick(delayMs);
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(calls, 4);
    t.mock.timers.tick(20_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 4, 'an exhausted request must not restart the whole indexing job');
    assert.equal(jobs.get(input.id).status, 'failed');
    await jobs.idle();
    assert.equal(jobs.get(input.id).attempts, 1, 'job claims are distinct from network attempts');
    assert.equal(f.db.prepare('SELECT count(*) FROM research_knowledge_embeddings').pluck().get(), 0);
  } finally {await f.repository.knowledgeJobs.shutdown(); await f.close();}
});
