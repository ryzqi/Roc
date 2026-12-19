import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {test, after} from 'node:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {ChatOpenAI} from '@langchain/openai';
import {spawnSync} from 'node:child_process';

const directory = mkdtempSync(resolve('.runtime/agent-resume-'));
const bundle = join(directory, 'api.mjs');
await build({entryPoints:['tests/unit/fixtures/agent-resume-test-api.ts'],outfile:bundle,
  bundle:true,packages:'external',platform:'node',format:'esm',loader:{'.md':'text'},logLevel:'silent'});
const api = await import(pathToFileURL(bundle).href);
after(() => rmSync(directory, {recursive:true,force:true}));

function open(file, fetch, deepAgentExecutor, checkpointReader, capabilityManifest, logger) {
  const db = new Database(file);
  api.applyAgentDatabaseSchema(db);
  const memory = new Database(':memory:');
  api.applyMemoryDatabaseSchema(memory);
  const paths = new api.RocPaths(join(directory, 'state')); paths.ensureTree();
  const model = new ChatOpenAI({model:'resume-fixture',apiKey:'fixture',maxRetries:0,maxTokens:512,
    configuration:{baseURL:'http://fixture.invalid/v1',fetch}});
  const handle = {model,modelId:'resume-fixture',
    provider:{id:'fixture',name:'Fixture',type:'openai_compatible',enabled:true,models:[],endpoint:'http://fixture.invalid/v1',credentialRef:null},
    runtime:{providerType:'openai_compatible',baseUrl:null,streaming:false,modelKwargs:{},contextWindowTokens:65536,maxOutputTokens:512}};
  const eventBus = new api.EventBus({error:() => {}});
  const runEventLog = new api.AgentRunEventLog(db);
  const repository = new api.AgentSessionRepository(db,{runEventLog,...(deepAgentExecutor ? {
    // The transport-only executor stands in for a graph that saved its checkpoint.
    checkpointer:checkpointReader ?? {hasCheckpoint:()=>true,readPendingInterrupts:()=>[]}
  } : {})});
  const ledger = new api.RunUsageLedger(db);
  const effectStore = new api.AgentToolEffectStore(db);
  const manifestBase = {schemaVersion:1,requestedCapabilities:{mcpServers:[],skills:[]},
    resolvedCapabilities:{mcpServers:[],skills:[]},skippedCapabilities:[],tools:[],skills:[],mcpServers:[],
    untrustedContextPolicy:'external_content_reference_only'};
  const manifest = capabilityManifest ?? {...manifestBase,manifestHash:api.createRunCapabilityManifestHash(manifestBase)};
  const runtime = new api.AgentPluginRuntime({repository,eventBus,runEventLog,logger,executionGrantBroker:api.openExecutionGrantBroker(db),
    effectReconciliationService:new api.EffectReconciliationService(effectStore),
    deepAgentExecutor:deepAgentExecutor ?? api.createAgentDeepAgentExecutor({executionGrantBroker:api.openExecutionGrantBroker(db),
      usageLedger:ledger,capabilities:new api.CapabilityRegistry(),checkpointer:new api.RocSqliteCheckpointer(db),
      contextArtifactStore:new api.ContextArtifactStore(db),paths,sessionHistory:repository,
      store:new api.RocSqliteStore(memory),toolEffectStore:effectStore}),
    modelFactory:{createDefaultModelHandle:async()=>({providerId:'fixture',modelId:handle.modelId,langChainHandle:handle}),
      createModelHandleByProviderAndModel:async()=>({providerId:'fixture',modelId:handle.modelId,langChainHandle:handle})},
    capabilityPreviewProvider:async()=>({runnable:false,modelId:handle.modelId,builtInTools:[],toolCards:[],skillCards:[],
      subagents:[],interruptOn:{},manifest,reason:'Local transport fixture'})});
  return {db,repository,runtime,ledger,effectStore,eventBus,async close(){
    for (const {id} of db.prepare("SELECT id FROM agent_runs WHERE status='running'").all()) {
      await runtime.cancelRun({runId:id});
    }
    await runtime.shutdown();db.close();memory.close();
  }};
}

test('shutdown owns pending start preparation and prevents late run or thread writes', { timeout:10000 }, async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let executions = 0;
  const fixture = open(':memory:', async () => assert.fail('should not call model'), {
    execute() { executions++; throw new Error('unexpected_executor'); }
  });
  const modelFactory = fixture.runtime.options.modelFactory;
  const original = modelFactory.createDefaultModelHandle;
  modelFactory.createDefaultModelHandle = async (...args) => {
    entered.resolve();
    await release.promise;
    return original(...args);
  };
  const request = {input:'Stop before dispatch.', mode:'chat', enabledCapabilities:{mcpServers:[],skills:[]}};
  const count = table => fixture.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
  try {
    const refused = assert.rejects(fixture.runtime.startRun(request), /agent_runtime_shutting_down/);
    await entered.promise;
    let settled = false;
    const shutdown = fixture.runtime.shutdown().then(() => { settled = true; });
    await nextTurn();
    const settledBeforeRelease = settled;
    release.resolve();
    await Promise.all([refused, shutdown]);
    assert.equal(count('agent_runs'), 0);
    assert.equal(count('agent_threads'), 0);
    assert.equal(count('session_messages'), 0);
    assert.equal(executions, 0);
    assert.equal(settledBeforeRelease, false);
    await assert.rejects(fixture.runtime.startRun(request), /agent_runtime_shutting_down/);
  } finally {
    release.resolve();
    await fixture.close();
  }
});

test('shutdown during checkpoint stream preparation rolls back dispatch without enqueueing input', { timeout:10000 }, async () => {
  const file = join(directory, 'shutdown-checkpoint.db');
  const running = Promise.withResolvers(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const usage = {callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0};
  const streamOutcome = {status:'completed',finalMessage:'Unused',summarySource:{successfulToolNames:[]},usage};
  const first = open(file, async () => assert.fail('no model call expected'), {
    execute({abortSignal}) {
      return {events:(async function*() {
        running.resolve();
        await new Promise(resolve => abortSignal.addEventListener('abort',resolve,{once:true}));
      })(), outcome:Promise.resolve(streamOutcome)};
    }
  });
  let reopened;
  try {
    const started = await first.runtime.startRun({input:'Preserve this checkpoint.',mode:'chat',
      enabledCapabilities:{mcpServers:[],skills:[]}});
    await running.promise;
    await first.runtime.shutdown();
    await first.close();
    reopened = open(file, async () => assert.fail('no model call expected'), {
      async execute({abortSignal}) {
        entered.resolve(abortSignal);
        await release.promise;
        return {events:(async function*(){assert.fail('aborted checkpoint must not run');})(),
          outcome:Promise.resolve(streamOutcome)};
      }
    });
    reopened.repository.reconcileStartupRuns();
    const before = reopened.repository.getRun(started.runId);
    assert.equal(before.status, 'interrupted');
    const outcome = assert.rejects(reopened.runtime.resumeRun({kind:'checkpoint',...started}), /agent_runtime_shutting_down/);
    const signal = await entered.promise;
    assert.equal(reopened.repository.getRun(started.runId).status, 'dispatch_pending');
    const shutdown = reopened.runtime.shutdown();
    try { assert.equal(signal.aborted, true); }
    finally { release.resolve(); await Promise.all([shutdown, outcome]); }
    const after = reopened.repository.getRun(started.runId);
    assert.equal(after.status, 'interrupted');
    assert.equal(after.endedAt, before.endedAt);
    assert.equal(reopened.repository.getRunTelemetry(started.runId).terminal.status, 'interrupted');
    assert.equal(reopened.db.prepare('SELECT COUNT(*) FROM agent_run_inbox WHERE run_id=?').pluck().get(started.runId), 0);
    assert.equal(reopened.repository.taskContracts.readHandoff(started.runId).reason, 'restart');
  } finally {
    release.resolve();
    if (first.db.open) await first.close();
    if (reopened) await reopened.close();
  }
});

test('cold resume preserves frozen inputs and unknown usage', {timeout:20000}, async () => {
  const logsDir = join(directory, 'cold-resume-logs');
  const logs = new api.LogService({logsDir});
  logs.initialize();
  api.setLogService(logs);
  const logger = logs.createPluginLogger('@roc/plugin-agent');
  const requested = Promise.withResolvers();
  const first = open(join(directory,'before.db'),async (_url,init) => {
    requested.resolve();
    return await new Promise((_resolve,reject) => {
      init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
    });
  }, undefined, undefined, undefined, logger);
  let reopened;
  try {
    const started = await first.runtime.startRun({input:'Return exactly resumed.',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await requested.promise;
    assert.equal(first.repository.hasCheckpoint(started.runId),true);
    let snapshot = first.repository.getRunExecutionSnapshot(started.runId);
    const beforeCalls = first.db.prepare('SELECT * FROM agent_calls ORDER BY call_id').all();
    assert.equal(beforeCalls.length,1);assert.equal(beforeCalls[0].state,'reserved');
    // Capture the exact crash boundary before abort/shutdown can write a terminal state.
    await first.db.backup(join(directory,'reopened.db'));
    await first.close();
    let requests = 0;
    reopened = open(join(directory,'reopened.db'),async () => {
      requests++;
      const chunk = {id:'resume',object:'chat.completion.chunk',created:0,model:'resume-fixture',
        choices:[{index:0,delta:{role:'assistant',content:'resumed'},finish_reason:'stop'}]};
      const usage = {...chunk,choices:[],usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}};
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
        {headers:{'content-type':'text/event-stream'}});
    }, undefined, undefined, undefined, logger);
    const reconciled = reopened.repository.reconcileStartupRuns();
    reopened.ledger.reconcileStartup();
    assert.equal(reconciled.length,1);assert.equal(reconciled[0].id,started.runId);
    assert.equal(reconciled[0].status,'interrupted');
    assert.deepEqual(reopened.repository.getRunExecutionSnapshot(started.runId),snapshot);
    const terminal = Promise.withResolvers();
    reopened.eventBus.subscribe('agent.run.completed',event=>terminal.resolve(event.payload));
    reopened.eventBus.subscribe('agent.run.failed',event=>terminal.reject(new Error(JSON.stringify(event.payload))));
    const result = await reopened.runtime.resumeRun({kind:'checkpoint',runId:started.runId,threadId:started.threadId});
    assert.equal(result.runId,started.runId);assert.equal(result.threadId,started.threadId);
    assert.equal((await terminal.promise).assistantMessage,'resumed');
    assert.equal(requests,1);
    assert.equal(reopened.db.prepare('SELECT COUNT(*) FROM agent_runs').pluck().get(),1);
    const afterCalls = reopened.db.prepare('SELECT * FROM agent_calls ORDER BY call_id').all();
    assert.equal(afterCalls.length,2);
    assert.deepEqual(afterCalls.find(row=>row.call_id===beforeCalls[0].call_id),{...beforeCalls[0],state:'unknown'});
    assert.equal(afterCalls.find(row=>row.call_id!==beforeCalls[0].call_id).state,'settled');
    await reopened.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    await assert.rejects(reopened.runtime.resumeRun({kind:'checkpoint',runId:started.runId,threadId:started.threadId}),/not_interrupted/);
    assert.equal(requests,1);
    await logs.flush();
    const jsonl = readFileSync(join(logsDir, 'app.jsonl'), 'utf8');
    const runLogs = jsonl.trim().split('\n').map(JSON.parse).filter(event => event.runId === started.runId);
    const names = runLogs.map(event => event.eventName);
    assert.ok(names.indexOf('agent.run.started') < names.indexOf('agent.checkpoint.resume'));
    assert.ok(names.indexOf('agent.checkpoint.resume') < names.indexOf('agent.model.completed'));
    assert.ok(names.includes('agent.checkpoint.read'));
    assert.ok(names.indexOf('agent.model.completed') < names.indexOf('agent.run.completed'), names.join(', '));
    assert.ok(runLogs.every(event => event.threadId === started.threadId));
    assert.doesNotMatch(jsonl, /Return exactly resumed/u);
  } finally {
    if(first.db.open) await first.close();
    if(reopened) await reopened.close();
    api.setLogService(null);
    await logs.close();
  }
});

const responseContract = {
  format:'json', schema:{type:'object',properties:{answer:{type:'string',minLength:1}},
    required:['answer'],additionalProperties:false}
};
function streamedResponse(text) {
  // Provider IDs identify graph messages; separate completions must not overwrite one another.
  const chunk={id:`response-contract-${randomUUID()}`,object:'chat.completion.chunk',created:0,model:'resume-fixture',
    choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:'stop'}]};
  const usage={...chunk,choices:[],usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}};
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
    {headers:{'content-type':'text/event-stream'}});
}
function streamedToolResponse(name, args, id) {
  const chunk = {id:randomUUID(),object:'chat.completion.chunk',created:0,model:'resume-fixture',
    choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id,type:'function',
      function:{name,arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]};
  const usage = {...chunk,choices:[],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}};
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
    {headers:{'content-type':'text/event-stream'}});
}
function waitForCompletion(fixture) {
  const terminal=Promise.withResolvers();
  fixture.eventBus.subscribe('agent.run.completed',event=>terminal.resolve(event.payload));
  fixture.eventBus.subscribe('agent.run.failed',event=>terminal.reject(new Error(JSON.stringify(event.payload))));
  return terminal.promise;
}

test('MD, TXT, DOC and DOCX uploads reach the text model and replay as attachment metadata',
  {timeout:20000, skip:process.platform !== 'darwin'}, async () => {
    const sources = [
      {name:'notes.md',mediaType:'text/markdown',text:'# Markdown\n\n中文研究要点 1729。\n'},
      {name:'材料.txt',mediaType:'text/plain',text:'TXT 资料：样本数为 2718。\n'},
      {name:'legacy.doc',mediaType:'application/msword',text:'DOC 正文：对照组结果 3141。\n'},
      {name:'study.docx',mediaType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        text:'DOCX 正文：实验组结果 1618。\n'}
    ];
    const uploads = sources.map(source => {
      let bytes = Buffer.from(source.text);
      if (source.name.endsWith('.doc') || source.name.endsWith('.docx')) {
        const format = source.name.endsWith('.docx') ? 'docx' : 'doc';
        const converted = spawnSync('/usr/bin/textutil', ['-convert',format,'-format','txt',
          '-inputencoding','UTF-8','-stdin','-stdout'], {input:bytes,timeout:10000,maxBuffer:5*1024*1024});
        assert.equal(converted.error,undefined); assert.equal(converted.status,0);
        assert.equal(converted.stderr.toString(),''); bytes = converted.stdout;
      }
      return {kind:'document',source:'file',name:source.name,mediaType:source.mediaType,
        sizeBytes:bytes.length,data:bytes.toString('base64')};
    });
    const requests = [];
    const fixture = open(':memory:', async (_url, init) => {
      requests.push(JSON.parse(init.body)); return streamedResponse('已读取四份资料。');
    });
    try {
      const completed = waitForCompletion(fixture);
      const started = await fixture.runtime.startRun({input:'比较上传资料。',mode:'chat',
        enabledCapabilities:{mcpServers:[],skills:[]},attachments:uploads});
      await completed;
      assert.equal(requests.length,1);
      const content = requests[0].messages.filter(message => message.role === 'user').flatMap(message =>
        typeof message.content === 'string' ? [{type:'text',text:message.content}] : message.content);
      assert.ok(content.every(block => block.type === 'text'), 'documents must work without image blocks');
      const text = content.map(block => block.text).join('\n');
      assert.ok(text.includes('比较上传资料。'));
      for (const source of sources) {
        assert.ok(text.includes(source.name), `missing filename ${source.name}`);
        assert.ok(text.includes(source.text), `missing body ${source.name}`);
      }
      assert.equal(fixture.repository.getRun(started.runId).userInput,'比较上传资料。');
      const history = new api.AgentTaskHistoryContract(fixture.db).listEventsForThread(started.threadId);
      const user = history.find(event => event.type === 'message' && event.payload.role === 'user');
      assert.deepEqual(user.payload.attachments, uploads.map(({source:_source,data:_data,...metadata}) => metadata));
      assert.equal(user.payload.content,'比较上传资料。');
    } finally { await fixture.close(); }
  });

test('mixed image and document uploads retain both model input formats', {timeout:20000}, async () => {
  const requests = [], text = '# 图表说明\n指标为 42。\n';
  const fixture = open(':memory:', async (_url, init) => {
    requests.push(JSON.parse(init.body)); return streamedResponse('已读取图表及说明。');
  });
  try {
    const completed = waitForCompletion(fixture);
    await fixture.runtime.startRun({input:'结合图表和说明分析。',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]},
      attachments:[{kind:'image',source:'file',name:'figure.png',mediaType:'image/png',sizeBytes:3,data:'cG5n'},
        {kind:'document',source:'file',name:'notes.md',mediaType:'text/markdown',
          sizeBytes:Buffer.byteLength(text),data:Buffer.from(text).toString('base64')}]});
    await completed;
    const content = requests[0].messages.filter(message => message.role === 'user').flatMap(message =>
      typeof message.content === 'string' ? [{type:'text',text:message.content}] : message.content);
    assert.ok(content.some(block => block.type === 'text' && block.text.includes(text)));
    assert.ok(content.some(block => block.type === 'image_url' && block.image_url.url === 'data:image/png;base64,cG5n'),
      `image payload must be converted for the provider: ${JSON.stringify(content)}`);
  } finally { await fixture.close(); }
});

test('document parse failures cross IPC as validation errors without persisting a run, thread or user message', {timeout:10000}, async () => {
  const fixture = open(':memory:', async () => assert.fail('invalid documents must not call the model'));
  try {
    for (const [name,mediaType,data,code] of [
      ['broken.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        Buffer.from('not a Word document'),'chat_document_unreadable'],
      ['binary.txt','text/plain',Buffer.from([0,1,2]),'chat_document_unreadable'],
      ['empty.md','text/markdown',Buffer.from(' \r\n'),'chat_document_empty'],
      ['encoding.txt','text/plain',Buffer.from([0xc3,0x28]),'chat_document_invalid_encoding'],
      ['long.md','text/markdown',Buffer.from('a'.repeat(200_001)),'chat_document_too_long']
    ]) {
      const result = await api.wrapIpc(() => fixture.runtime.startRun({input:'读取附件。',mode:'chat',
        enabledCapabilities:{mcpServers:[],skills:[]},
        attachments:[{kind:'document',source:'file',name,mediaType,sizeBytes:data.length,data:data.toString('base64')}]}));
      assert.equal(result.ok,false);
      assert.equal(result.error.code,code);
      assert.equal(result.error.message,code, 'the renderer must receive the specific recovery code');
      assert.equal(result.error.category,'validation');
      assert.equal(result.error.retryable,false);
    }
    for (const table of ['agent_runs','agent_threads','session_messages']) {
      assert.equal(fixture.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get(),0);
    }
  } finally { await fixture.close(); }
});

for (const action of ['complete', 'cancel', 'shutdown']) {
  test(`run remains active beyond an hour and can ${action}`, {timeout:5000}, async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const fixture = open(':memory:', async () => assert.fail('controlled executor must not call a model'), {
      execute(input) {
        input.abortSignal.addEventListener('abort', () => release.resolve(), {once:true});
        entered.resolve(input.abortSignal);
        return {
          events: (async function* () {
            await release.promise;
            input.abortSignal.throwIfAborted();
          })(),
          outcome: release.promise.then(() => ({
            status:'completed', finalMessage:'Long run completed.',
            summarySource:{successfulToolNames:[]},
            usage:{callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0}
          }))
        };
      }
    });
    const failures = [];
    fixture.eventBus.subscribe('agent.run.failed', event => failures.push(event.payload));
    t.mock.timers.enable({apis:['Date', 'setTimeout'], now:Date.now()});
    try {
      const started = await fixture.runtime.startRun({input:'Keep working until finished.',mode:'chat',
        enabledCapabilities:{mcpServers:[],skills:[]}});
      t.mock.timers.tick(0);
      const signal = await entered.promise;
      const pending = fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
      assert.ok(pending);

      t.mock.timers.tick(2 * 60 * 60 * 1000);
      assert.equal(signal.aborted, false, 'elapsed run time must not cancel execution');
      assert.equal(fixture.runtime.activeRunLifecycle.isActive(started.runId), true);
      assert.equal(fixture.repository.getRun(started.runId).status, 'running');

      if (action === 'complete') {
        const completed = waitForCompletion(fixture);
        release.resolve();
        assert.equal((await completed).assistantMessage, 'Long run completed.');
        await pending;
        assert.equal(fixture.repository.getRun(started.runId).status, 'completed');
        assert.equal(signal.aborted, false);
      } else if (action === 'cancel') {
        assert.equal((await fixture.runtime.cancelRun({runId:started.runId})).cancelled, true);
        assert.equal(signal.aborted, true);
        assert.equal(fixture.repository.getRun(started.runId).status, 'cancelled');
      } else {
        await fixture.runtime.shutdown();
        assert.equal(signal.aborted, true);
        assert.equal(signal.reason.message, 'agent_runtime_shutdown');
      }
      assert.equal(fixture.runtime.activeRunLifecycle.isActive(started.runId), false);
      assert.deepEqual(failures, []);
    } finally {
      release.resolve();
      await fixture.close();
    }
  });
}

function readRootCheckpoint(db) {
  const row=db.prepare("SELECT checkpoint_blob FROM langgraph_checkpoints WHERE checkpoint_ns='' ORDER BY checkpoint_id DESC LIMIT 1").get();
  return JSON.parse(row.checkpoint_blob.toString()).channel_values;
}

test('durable running inputs survive restart with steering and follow-up scheduling', {timeout:20000}, async () => {
  const requested = Promise.withResolvers();
  const first = open(join(directory, 'inputs-before.db'), async (_url, init) => {
    requested.resolve();
    return await new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true}));
  });
  let reopened;
  try {
    const started = await first.runtime.startRun({input:'Original task.',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await requested.promise;
    const steer = {...started, submissionId:'steer-input',kind:'steer',content:'Use corrected value 42.'};
    const follow = {...started, submissionId:'follow-input',kind:'follow_up',content:'Then explain the result.'};
    const receipt = first.runtime.enqueueRunInput(steer);
    assert.deepEqual(first.runtime.enqueueRunInput(steer), receipt);
    first.runtime.enqueueRunInput(follow);
    assert.throws(() => first.runtime.enqueueRunInput({...steer, kind:'follow_up'}), /input_drift/);
    assert.throws(() => first.runtime.enqueueRunInput({...steer, content:'Changed'}), /input_drift/);
    assert.throws(() => first.runtime.enqueueRunInput({...steer, threadId:'wrong-thread'}), /thread_mismatch/);
    assert.throws(() => first.runtime.readRunInputs({runId:started.runId,threadId:'wrong-thread'}), /thread_mismatch/);
    assert.deepEqual(first.runtime.readRunInputs(started).items.map(item => [item.kind,item.status]), [['steer','queued'],['follow_up','queued']]);
    assert.deepEqual(first.ledger.pendingCorrections(started.runId).map(item => item.content), [steer.content]);
    const extra = {...steer, submissionId:'withdrawn', content:'Do not include this sentence.'};
    first.runtime.enqueueRunInput(extra);
    const withdraw = {...started, submissionId:extra.submissionId,expectedRevision:0,content:null};
    const edit = {...started, submissionId:follow.submissionId,expectedRevision:0,content:'Explain only the corrected result.'};
    assert.throws(() => first.runtime.changeRunInput({...withdraw,threadId:'wrong'}), /thread_mismatch/);
    assert.throws(() => first.runtime.changeRunInput({...withdraw,submissionId:'task-handoff:1'}), /reserved/);
    const changed = first.runtime.changeRunInput(edit);
    assert.equal(changed.applied,true);
    assert.equal(changed.item.sequence,receipt.sequence + 1);
    assert.deepEqual(first.runtime.changeRunInput(edit),changed);
    assert.equal(first.runtime.changeRunInput({...edit, content:'Other window'}).applied,false);
    assert.equal(first.runtime.changeRunInput(withdraw).item.status,'withdrawn');
    assert.equal(first.runtime.changeRunInput(withdraw).applied,true);
    assert.equal(first.runtime.changeRunInput({...withdraw,content:'Stale edit'}).applied,false);
    const claimed = first.ledger.claimRunInputs(started.runId);
    assert.equal(claimed.find(item => item.submissionId === steer.submissionId).status,'claimed');
    assert.equal(first.runtime.changeRunInput({...withdraw,submissionId:steer.submissionId}).applied,false);
    await first.db.backup(join(directory, 'inputs-reopened.db'));
    await first.close();
    const requests=[];
    reopened = open(join(directory, 'inputs-reopened.db'), async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return streamedResponse(requests.length === 1 ? 'Original task completed.' : 'Follow-up completed.');
    });
    reopened.repository.reconcileStartupRuns(); reopened.ledger.reconcileStartup();
    const completed = waitForCompletion(reopened);
    await reopened.runtime.resumeRun({kind:'checkpoint',runId:started.runId,threadId:started.threadId});
    await completed;
    assert.equal(requests.length,2);
    const contents = requests.map(request => request.messages.map(message => message.content));
    assert.ok(contents[0].includes(steer.content));
    assert.ok(!contents[0].includes(follow.content), 'follow-up waits until the current task has a final response');
    assert.ok(contents[1].includes(edit.content));
    assert.ok(!JSON.stringify(requests).includes(extra.content));
    assert.ok(!JSON.stringify(requests).includes(follow.content));
    assert.equal(reopened.runtime.changeRunInput(withdraw).applied, true);
    assert.equal(reopened.runtime.changeRunInput({...edit,expectedRevision:1,content:null}).applied, false);
    assert.equal(contents[1].filter(content => content === steer.content).length,1);
    assert.deepEqual(reopened.runtime.readRunInputs(started).items.map(item => item.status), ['consumed','consumed','withdrawn']);
    assert.deepEqual(reopened.runtime.enqueueRunInput(steer), receipt, 'acknowledgment retries remain idempotent after completion');
    assert.throws(() => reopened.runtime.enqueueRunInput({...follow,submissionId:'too-late'}), /not_active/);
    const userMessages = reopened.repository.listSessionMessages({threadId:started.threadId}).filter(message => message.role === 'user');
    assert.equal(userMessages.filter(message => message.content === steer.content).length,1);
    assert.equal(userMessages.filter(message => message.content === edit.content).length,1);
    assert.ok(!userMessages.some(message => message.content === extra.content));
    assert.equal(reopened.db.prepare('SELECT COUNT(*) FROM agent_runs').pluck().get(),1);
  } finally {
    if (first.db.open) await first.close();
    if (reopened) await reopened.close();
  }
});

test('input accepted during terminal verification starts the next graph turn on the same checkpoint', {timeout:20000}, async () => {
  const requests=[];
  const fixture = open(':memory:', async (_url,init) => {
    requests.push(JSON.parse(init.body));
    return streamedResponse(requests.length === 1 ? 'First task completed.' : 'Late input completed.');
  });
  const verifying = Promise.withResolvers(), release = Promise.withResolvers();
  const evaluate = fixture.repository.taskContracts.evaluate.bind(fixture.repository.taskContracts);
  let evaluations=0;
  fixture.repository.taskContracts.evaluate = async (...args) => {
    if (++evaluations === 1) { verifying.resolve(); await release.promise; }
    return evaluate(...args);
  };
  try {
    const completed=waitForCompletion(fixture);
    const started=await fixture.runtime.startRun({input:'Finish first task.',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await verifying.promise;
    const input={...started,submissionId:'terminal-race',kind:'follow_up',content:'Handle late input.'};
    fixture.runtime.enqueueRunInput(input);
    release.resolve();
    await completed;
    assert.equal(requests.length,2);
    assert.equal(evaluations,2);
    assert.ok(requests[1].messages.some(message=>message.role==='assistant' &&
      (message.content==='First task completed.' || message.content?.some?.(block=>block.text==='First task completed.'))));
    assert.equal(requests[1].messages.filter(message=>message.content===input.content).length,1);
    assert.equal(requests[1].messages.filter(message=>message.content==='Finish first task.').length,1);
    assert.equal(fixture.runtime.readRunInputs(started).items[0].status,'consumed');
    assert.equal(fixture.repository.getRun(started.runId).status,'completed');
    assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM agent_runs').pluck().get(),1);
  } finally { release.resolve(); await fixture.close(); }
});

test('response correction survives a crash and a new run on the same thread gets its own single correction', {timeout:20000}, async()=>{
  const requested=Promise.withResolvers(), beforeRequests=[];
  const first=open(join(directory,'response-before.db'),async(_url,init)=>{
    beforeRequests.push(JSON.parse(init.body));
    if(beforeRequests.length===1) return streamedResponse('Preface. {"answer":"first"}');
    requested.resolve();
    return await new Promise((_resolve,reject)=>{
      init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
    });
  });
  let reopened;
  try {
    const started=await first.runtime.startRun({input:'Return only JSON with answer.',mode:'chat',
      enabledCapabilities:{mcpServers:[],skills:[]},responseContract});
    await requested.promise;
    const snapshot=first.repository.getRunExecutionSnapshot(started.runId);
    assert.deepEqual(snapshot.taskContract.responseContract,responseContract);
    assert.equal(beforeRequests.length,2);
    assert.deepEqual(readRootCheckpoint(first.db).rocResponseCorrection,{runId:started.runId,attempts:1});
    const beforeCalls=first.db.prepare("SELECT state FROM agent_calls WHERE kind='model' ORDER BY rowid").all();
    assert.deepEqual(beforeCalls.map(call=>call.state),['settled','reserved']);
    await first.db.backup(join(directory,'response-reopened.db'));
    await first.close();
    const afterRequests=[];
    reopened=open(join(directory,'response-reopened.db'),async(_url,init)=>{
      afterRequests.push(JSON.parse(init.body));
      return streamedResponse(afterRequests.length<3 ? 'Still invalid. {"answer":"next"}' : '{"answer":"valid"}');
    });
    reopened.repository.reconcileStartupRuns();reopened.ledger.reconcileStartup();
    assert.deepEqual(reopened.repository.getRunExecutionSnapshot(started.runId),snapshot);
    const resumed=waitForCompletion(reopened);
    await reopened.runtime.resumeRun({kind:'checkpoint',runId:started.runId,threadId:started.threadId});
    await resumed;
    assert.equal(afterRequests.length,1,'restart cannot replenish the consumed correction');
    assert.equal(reopened.repository.getRun(started.runId).status,'completed');
    const failed=reopened.repository.taskContracts.readReport(started.runId);
    assert.equal(failed.criteria[0].verdict,'failed');
    assert.equal(failed.criteria[0].verifier,'response_json_schema');
    assert.equal(readRootCheckpoint(reopened.db).messages.filter(message=>
      message.kwargs.id===`roc-response-correction:${started.runId}`).length,1);
    await reopened.runtime.replayRunEvents({runId:started.runId,afterSequence:0});
    assert.equal(reopened.repository.taskContracts.readReport(started.runId).criteria[0].verdict,'failed');
    const newDone=waitForCompletion(reopened);
    const next=await reopened.runtime.startRun({threadId:started.threadId,input:'Return only JSON with answer.',
      mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]},responseContract});
    await newDone;
    assert.notEqual(next.runId,started.runId);assert.equal(next.threadId,started.threadId);
    assert.equal(afterRequests.length,3,'new run gets one correction and then succeeds');
    assert.equal(reopened.repository.taskContracts.readReport(next.runId).status,'satisfied');
    const checkpoint=readRootCheckpoint(reopened.db);
    assert.deepEqual(checkpoint.rocResponseCorrection,{runId:next.runId,attempts:1});
    assert.equal(checkpoint.messages.filter(message=>message.kwargs.id===`roc-response-correction:${next.runId}`).length,1);
    const usage=reopened.db.prepare("SELECT state FROM agent_calls WHERE kind='model' ORDER BY rowid").all();
    assert.deepEqual(usage.map(call=>call.state),['settled','unknown','settled','settled','settled']);
  } finally {
    if(first.db.open) await first.close();
    if(reopened) await reopened.close();
  }
});

for(const scenario of [
  {name:'missing terminal response',finalMessage:'{"answer":"aggregate"}',verdict:'failed'},
  {name:'invalid terminal response',finalMessage:'{"answer":"aggregate"}',finalResponse:'Preface. {"answer":"bad"}',verdict:'failed'},
  {name:'valid terminal response with narration',finalMessage:'Reading. {"answer":"terminal"}',finalResponse:'{"answer":"terminal"}',verdict:'passed'},
  {name:'valid response too large to duplicate in the event envelope',
    finalMessage:JSON.stringify({answer:'文'.repeat(200_000)}),finalResponse:JSON.stringify({answer:'文'.repeat(200_000)}),
    verdict:'passed',omitValidatedResponse:true}
]) test(`runtime acceptance uses ${scenario.name} independently of aggregate session text`,{timeout:10000},async()=>{
  const usage={callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0};
  const fixture=open(':memory:',async()=>assert.fail('boundary fixture must not dispatch a model'),{
    execute(){return {events:(async function*(){})(),outcome:Promise.resolve({
      status:'completed',finalMessage:scenario.finalMessage,
      ...(Object.hasOwn(scenario,'finalResponse') ? {finalResponse:scenario.finalResponse} : {}),
      summarySource:{successfulToolNames:[]},usage
    })};}
  });
  try {
    const done=waitForCompletion(fixture);
    const liveTerminal=new Promise(resolve=>fixture.eventBus.subscribe('agent.chat.run-event',event=>{
      if(event.payload.type==='run_completed')resolve(event.payload);
    }));
    const started=await fixture.runtime.startRun({input:'Return JSON with answer.',mode:'chat',
      enabledCapabilities:{mcpServers:[],skills:[]},responseContract});
    const completed=await done;
    const expectedResponse=scenario.verdict==='passed'&&!scenario.omitValidatedResponse?scenario.finalResponse:undefined;
    assert.equal(completed.assistantMessage,scenario.finalMessage);
    assert.equal(completed.validatedResponse,expectedResponse);
    assert.equal((await liveTerminal).validatedResponse,expectedResponse);
    const report=fixture.repository.taskContracts.readReport(started.runId);
    assert.equal(report.criteria[0].verdict,scenario.verdict);
    assert.equal(report.criteria[0].verifier,'response_json_schema');
    const replay=await fixture.runtime.replayRunEvents({runId:started.runId,afterSequence:0});
    const terminal=replay.events.find(item=>item.event.type==='run_completed').event;
    assert.equal(terminal.assistantMessage,scenario.finalMessage);
    assert.equal(terminal.validatedResponse,expectedResponse);
    const outbox=new api.AgentTaskHistoryContract(fixture.db).listOutboxEventsAfter({afterSequence:0,limit:100});
    const persisted=outbox.find(event=>event.runId===started.runId&&event.eventType==='run_completed');
    assert.equal(persisted.payload.assistantMessage,scenario.finalMessage);
    assert.equal(persisted.payload.validatedResponse,expectedResponse);
    assert.equal(Object.hasOwn(persisted.payload,'validatedResponse'),expectedResponse!==undefined);
  } finally {await fixture.close();}
});

for (const decision of [
  {type:'approve',reviewedSearchPlanHash:'a'.repeat(64),reviewedArtifactVersions:[{artifactId:'artifact',version:'b'.repeat(64)}]},
  {type:'reject',message:'Revise the evidence',reviewedArtifactVersions:[{artifactId:'artifact',version:'b'.repeat(64)}]},
  {type:'revise',message:'Address reviewer feedback',reviewedArtifactVersions:[{artifactId:'artifact',version:'b'.repeat(64)}]}
]) test(`approval resume preserves ${decision.type} review bindings live and in recorded replay`, {timeout:10000}, async()=>{
  const received=[];
  const usage={callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0};
  const fixture=open(':memory:',async()=>assert.fail('resume transport test must not call a model'),{
    execute(input) {
      received.push(input.resumePayload);
      const interrupts=received.length===1 ? [{interruptId:'gate',payload:{kind:'approval',request:{
        toolProtocolVersion:2,operation:'research.gate.review',
        actionRequests:[{name:'research_approve_gate',args:{stage:'discovery'}}],
        reviewConfigs:[{actionName:'research_approve_gate',allowedDecisions:['approve','reject','revise']}]
      }}}] : [{interruptId:'question',payload:{kind:'question',question:'Continue?'}}];
      return {events:(async function*(){})(),outcome:Promise.resolve(received.length<3 ?
        {status:'interrupted',interrupts,usage} :
        {status:'completed',finalMessage:'Recorded decisions retained.',summarySource:{successfulToolNames:[]},usage})};
    }
  });
  const nextEvent=type=>new Promise((resolve,reject)=>{
    fixture.eventBus.subscribe(type,event=>{
      if(type!=='agent.chat.run-event'||event.payload.type==='run_interrupted') resolve(event.payload);
    });
    fixture.eventBus.subscribe('agent.run.failed',event=>reject(new Error(JSON.stringify(event.payload))));
  });
  try {
    const firstWait=nextEvent('agent.chat.run-event');
    const started=await fixture.runtime.startRun({input:'Review gate transport',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await firstWait;
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    const secondWait=nextEvent('agent.chat.run-event');
    await fixture.runtime.resumeRun({kind:'approval',runId:started.runId,threadId:started.threadId,interruptId:'gate',decisions:[decision]});
    await secondWait;
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    assert.deepEqual(received[1].gate,{decisions:[decision]});
    const done=nextEvent('agent.run.completed');
    await fixture.runtime.resumeRun({kind:'question',runId:started.runId,threadId:started.threadId,interruptId:'question',answer:'Yes'});
    await done;
    assert.deepEqual(received[2],{gate:{decisions:[decision]},question:{answer:'Yes'}});
  } finally {await fixture.close();}
});


for (const action of ['resume', 'cancel', 'retain approval on shutdown']) test(`reopened pending approval is discoverable and can ${action}`, {timeout:10000}, async()=>{
  const file=join(directory,`pending-approval-${action}.db`);
  const payload={kind:'approval',request:{toolProtocolVersion:2,operation:'research.gate.review',
    actionRequests:[{name:'research_approve_gate',args:{stage:'discovery'}}],
    reviewConfigs:[{actionName:'research_approve_gate',allowedDecisions:['approve','reject']}]}};
  const interrupts=[{interruptId:'cold-gate',payload}];
  const checkpointReader={hasCheckpoint:()=>true,readPendingInterrupts:()=>interrupts};
  const usage={callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0};
  const first=open(file,async()=>assert.fail('transport fixture must not call a model'),{
    execute(){return {events:(async function*(){})(),outcome:Promise.resolve({status:'interrupted',interrupts,usage})};}
  },checkpointReader);
  let reopened;
  try {
    const interrupted=new Promise((resolve,reject)=>{
      first.eventBus.subscribe('agent.chat.run-event',event=>{if(event.payload.type==='run_interrupted')resolve();});
      first.eventBus.subscribe('agent.run.failed',event=>reject(new Error(JSON.stringify(event.payload))));
    });
    const started=await first.runtime.startRun({input:'Wait for approval',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await interrupted;
    await first.close();
    let executions=0;
    reopened=open(file,async()=>assert.fail('transport fixture must not call a model'),{
      execute(){executions++;return {events:(async function*(){})(),outcome:Promise.resolve({status:'completed',
        finalMessage:'Approved once.',summarySource:{successfulToolNames:[]},usage})};}
    },checkpointReader);
    reopened.repository.reconcileStartupRuns();
    assert.equal(reopened.repository.getRun(started.runId).status,'waiting_user');
    assert.deepEqual(reopened.runtime.getActiveRun({threadId:started.threadId}),{
      runId:started.runId,threadId:started.threadId,status:'waiting_user'
    });
    assert.equal(reopened.runtime.getActiveRun({threadId:'unrelated'}),null);
    const replay=await reopened.runtime.replayRunEvents({runId:started.runId,afterSequence:0});
    assert.ok(JSON.stringify(replay).includes('cold-gate'));
    assert.equal(executions,0);
    const decision = {kind:'approval',runId:started.runId,threadId:started.threadId,
      interruptId:'cold-gate',decisions:[{type:'approve'}]};
    if (action === 'cancel') {
      const stopping = reopened.runtime.cancelRun(started);
      const repeat = reopened.runtime.cancelRun(started);
      await assert.rejects(reopened.runtime.resumeRun(decision), /execution_settling/);
      const stops = await Promise.all([stopping, repeat]);
      assert.deepEqual(stops.map(stop => stop.cancelled), [true, false]);
      assert.equal(reopened.runtime.getActiveRun({threadId:started.threadId}), null);
      assert.equal(reopened.repository.getRun(started.runId).status, 'cancelled');
      assert.equal(reopened.repository.taskContracts.readHandoff(started.runId).reason, 'cancelled');
      const after = await reopened.runtime.replayRunEvents({runId:started.runId,afterSequence:0});
      assert.equal(after.events.filter(item => item.event.type === 'run_cancelled').length, 1);
      assert.equal(executions, 0, 'stopping a restored approval must not start the model');
      return;
    }
    if (action === 'retain approval on shutdown') {
      const entered = Promise.withResolvers(), release = Promise.withResolvers();
      const executor = reopened.runtime.options.deepAgentExecutor;
      const execute = executor.execute.bind(executor);
      executor.execute = async input => {
        entered.resolve(input.abortSignal);
        await release.promise;
        return execute(input);
      };
      const outcome = assert.rejects(reopened.runtime.resumeRun(decision), /agent_runtime_shutting_down/);
      const signal = await entered.promise;
      assert.equal(reopened.repository.getRun(started.runId).status, 'dispatch_pending');
      let closed = false;
      const shutdown = reopened.runtime.shutdown().then(() => { closed = true; });
      try {
        await nextTurn();
        assert.equal(signal.aborted, true);
        assert.equal(closed, false);
      } finally { release.resolve(); await Promise.all([shutdown, outcome]); }
      assert.equal(reopened.repository.getRun(started.runId).status, 'waiting_user');
      assert.equal(reopened.repository.taskContracts.readHandoff(started.runId).reason, 'approval_pending');
      assert.equal(reopened.repository.interruptProjection.readPending(started).interrupts[0].interruptId, 'cold-gate');
      assert.deepEqual(reopened.repository.getRecordedResumePayload(started.runId), {});
      return;
    }
    const completed=new Promise((resolve,reject)=>{
      reopened.eventBus.subscribe('agent.run.completed',resolve);
      reopened.eventBus.subscribe('agent.run.failed',event=>reject(new Error(JSON.stringify(event.payload))));
    });
    const resuming = reopened.runtime.resumeRun(decision);
    await assert.rejects(reopened.runtime.cancelRun(started), /chat_resume_in_progress/);
    await resuming;
    await completed;
    assert.equal(executions,1);
    assert.equal(reopened.runtime.getActiveRun({threadId:started.threadId}),null);
  } finally {if(first.db.open)await first.close();if(reopened)await reopened.close();}
});

test('a stop during asynchronous acceptance owns the only durable terminal outcome', {timeout:5000}, async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const fixture = open(':memory:', async () => assert.fail('controlled executor must not call the model'), {
    execute() { return {events:(async function*(){})(), outcome:Promise.resolve({status:'completed',
      finalMessage:'Model finished.',summarySource:{successfulToolNames:[]},
      usage:{callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0}})}; }
  });
  const contracts = fixture.repository.taskContracts;
  const evaluate = contracts.evaluate.bind(contracts);
  contracts.evaluate = async (...args) => { entered.resolve(); await release.promise; return evaluate(...args); };
  try {
    const started = await fixture.runtime.startRun({input:'Check before publishing.', mode:'chat', enabledCapabilities:{mcpServers:[],skills:[]}});
    await entered.promise;
    const cancellation = fixture.runtime.cancelRun(started);
    release.resolve();
    assert.equal((await cancellation).cancelled, true);
    assert.equal(fixture.repository.getRun(started.runId).status, 'cancelled');
    const replay = await fixture.runtime.replayRunEvents({runId:started.runId,afterSequence:0});
    assert.deepEqual(replay.events.map(item => item.event.type).filter(type =>
      ['run_failed','run_cancelled','run_completed'].includes(type)), ['run_cancelled']);
    const telemetry = fixture.repository.getRunTelemetry(started.runId);
    assert.equal(telemetry.terminal.status, 'cancelled');
    assert.equal(telemetry.trace.spans.find(span => span.operation === 'run')?.status, 'cancelled');
    assert.ok(!fixture.repository.listSessionMessages({threadId:started.threadId,limit:10}).some(message => message.role === 'assistant'));
  } finally { release.resolve(); await fixture.close(); }
});

test('a rolled-back completion cannot leave a successful trace or assistant message', {timeout:10000}, async () => {
  const fixture = open(':memory:', async () => streamedResponse('A finished response.'));
  fixture.db.exec(`CREATE TEMP TRIGGER reject_completion BEFORE INSERT ON agent_outbox
    WHEN NEW.event_type = 'run_completed' BEGIN SELECT RAISE(ABORT, 'injected_completion_failure'); END`);
  try {
    const failed = new Promise(resolve => fixture.eventBus.subscribe('agent.run.failed', resolve));
    const started = await fixture.runtime.startRun({input:'Test transactional finalization.',mode:'chat',
      enabledCapabilities:{mcpServers:[],skills:[]}});
    await failed;
    assert.equal(fixture.repository.getRun(started.runId).status, 'failed');
    const telemetry = fixture.repository.getRunTelemetry(started.runId);
    assert.equal(telemetry.terminal.status, 'failed');
    assert.equal(telemetry.trace.spans.find(span => span.operation === 'run')?.status, 'failed');
    assert.ok(!fixture.repository.listSessionMessages({threadId:started.threadId,limit:10}).some(message => message.role === 'assistant'));
    const replay = await fixture.runtime.replayRunEvents({runId:started.runId,afterSequence:0});
    assert.ok(!replay.events.some(item => item.event.type === 'run_completed'));
  } finally { await fixture.close(); }
});

test('network retry preserves an unconsumed approval resume and continues the same checkpoint', {timeout:10000}, async()=>{
  const decision={type:'reject',message:'Recheck the review evidence.',
    reviewedArtifactVersions:[{artifactId:'review-artifact',version:'b'.repeat(64)}]};
  const resumePayload={'network-gate':{decisions:[decision]}};
  const interrupts=[{interruptId:'network-gate',payload:{kind:'approval',request:{
    toolProtocolVersion:2,operation:'tool.review',
    actionRequests:[{name:'resume_retry_gate',args:{}}],
    reviewConfigs:[{actionName:'resume_retry_gate',allowedDecisions:['approve','reject']}]
  }}}];
  const usage={callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0};
  const received=[];
  const consumed=[];
  let pendingInterrupts=interrupts;
  const fixture=open(':memory:',async()=>assert.fail('resume retry fixture must not call a model'),{
    execute(input) {
      received.push({runId:input.run.id,threadId:input.run.threadId,
        resumePayload:structuredClone(input.resumePayload),resumeFromCheckpoint:input.resumeFromCheckpoint===true});
      if(received.length===1) {
        return {events:(async function*(){})(),outcome:Promise.resolve({status:'interrupted',interrupts,usage})};
      }
      if(received.length===2) {
        // Harness setup fails before the graph can consume or checkpoint the decision.
        const error=new TypeError('fetch failed');
        const outcome=Promise.reject(error);
        void outcome.catch(()=>{});
        return {events:(async function*(){throw error;})(),outcome};
      }
      return {events:(async function*(){
        if(input.resumeFromCheckpoint===true&&input.resumePayload?.['network-gate']!==undefined) {
          consumed.push(structuredClone(input.resumePayload['network-gate']));
          pendingInterrupts=[];
        }
      })(),outcome:Promise.resolve({status:'completed',finalMessage:'Resumed after network recovery.',
        summarySource:{successfulToolNames:[]},usage})};
    }
  },{hasCheckpoint:()=>true,readPendingInterrupts:()=>pendingInterrupts});
  const interrupted=Promise.withResolvers();
  const completed=Promise.withResolvers();
  const chatEvents=[];
  const approvalEvents=[];
  fixture.eventBus.subscribe('agent.chat.run-event',event=>{
    chatEvents.push(event.payload);
    if(event.payload.type==='run_interrupted')interrupted.resolve(event.payload);
  });
  fixture.eventBus.subscribe('agent.run.task-event',event=>{
    if(event.payload.type==='approval_decision')approvalEvents.push(event.payload);
  });
  fixture.eventBus.subscribe('agent.run.completed',event=>completed.resolve(event.payload));
  fixture.eventBus.subscribe('agent.run.failed',event=>{
    const error=new Error(JSON.stringify(event.payload));
    interrupted.reject(error);completed.reject(error);
  });
  void completed.promise.catch(()=>{});
  try {
    const started=await fixture.runtime.startRun({input:'Present a review gate once.',mode:'chat',
      enabledCapabilities:{mcpServers:[],skills:[]}});
    await interrupted.promise;
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    await fixture.runtime.resumeRun({kind:'approval',runId:started.runId,threadId:started.threadId,
      interruptId:'network-gate',decisions:[decision]});
    await completed.promise;
    assert.equal(received.length,3,'one start, one failed resume, and one network retry');
    assert.ok(received.every(input=>input.runId===started.runId&&input.threadId===started.threadId));
    assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM agent_runs').pluck().get(),1);
    assert.equal(approvalEvents.length,1,'retry must not dispatch the human decision again');
    assert.deepEqual(approvalEvents[0].payload.decisions,[decision]);
    assert.deepEqual(fixture.repository.getRecordedResumePayload(started.runId),resumePayload);
    assert.equal(chatEvents.filter(event=>event.type==='run_resumed').length,1);
    assert.equal(chatEvents.filter(event=>event.type==='run_interrupted').length,1);
    assert.equal(chatEvents.filter(event=>event.type==='run_recovering'&&event.code==='provider_network_error').length,1);
    assert.deepEqual(received[1].resumePayload,resumePayload);
    assert.deepEqual({resumePayload:received[2].resumePayload,resumeFromCheckpoint:received[2].resumeFromCheckpoint},
      {resumePayload,resumeFromCheckpoint:true},
      'network retry must retain the unconsumed resume map and must not restart initial input');
    assert.deepEqual(consumed,[resumePayload['network-gate']],'consume the human decision exactly once');
    assert.deepEqual(pendingInterrupts,[]);
  } finally {await fixture.close();}
});

for (const rescue of [false, true]) test(`production harness rejects ${rescue ? 'rescued' : 'native'} truncated writes and records only the corrected effect`, {timeout:20000}, async () => {
  const workspace = join(directory, `output-integrity-${rescue}`);
  mkdirSync(workspace);
  const path = join(workspace, 'result.txt');
  writeFileSync(path, 'unchanged');
  const {manifestHash:_manifestHash,...compiled} = api.compileRunCapabilityManifest({mode:'chat',deleteFileApprovalMode:'default',mcpApprovalMode:'default',
    mcpServers:[],skills:[],workflowHint:null,requestedCapabilities:{mcpServers:[],skills:[]}}).manifest;
  const base = {...compiled,tools:compiled.tools.filter(item=>['select_tools','write_file','read_file'].includes(item.modelVisibleName))};
  const manifest = {...base,manifestHash:api.createRunCapabilityManifestHash(base)};
  const requests=[];
  const fixture=open(':memory:',async(_url,init)=>{
    const body=JSON.parse(init.body);
    if (!body.tools.some(item => item.function.name === 'write_file')) {
      return streamedToolResponse('select_tools',{group:'authoring'},'select-authoring');
    }
    requests.push(body);
    assert.ok(requests.length<=3,'one correction and one final answer only');
    const index=requests.length, truncated=index===1, final=index===3;
    if(index===2) {
      assert.equal(readFileSync(path,'utf8'),'unchanged','truncated proposal must never reach the filesystem');
      assert.equal(fixture.db.prepare('SELECT count(*) FROM agent_tool_effects').pluck().get(),0);
      assert.match(JSON.stringify(body.messages),/No tools from that response were executed/);
    }
    const args={file_path:'/workspace/result.txt',content:truncated?'partial':'complete'};
    const native=!(truncated&&rescue)&&!final;
    const chunk=delta=>({id:`output-integrity-${index}`,object:'chat.completion.chunk',created:0,model:'resume-fixture',
      choices:[{index:0,delta,finish_reason:null}]});
    const chunks=[chunk(native?{role:'assistant',tool_calls:[{index:0,id:`write-${index}`,type:'function',
      function:{name:'write_file',arguments:JSON.stringify(args)}}]}:
      {role:'assistant',content:final?'Saved complete.':JSON.stringify({name:'write_file',arguments:args})})];
    chunks.push({...chunk({}),choices:[{index:0,delta:{},finish_reason:truncated?'length':final?'stop':'tool_calls'}]},
      {...chunk({}),choices:[],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}});
    return new Response(chunks.map(value=>`data: ${JSON.stringify(value)}\n\n`).join('')+'data: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  },undefined,undefined,manifest);
  try {
    const done=waitForCompletion(fixture);
    const started=await fixture.runtime.startRun({input:'Write complete to result.txt.',mode:'chat',taskSource:'workbench',workspacePath:workspace,
      enabledCapabilities:{mcpServers:[],skills:[]}});
    await done;
    assert.equal(readFileSync(path,'utf8'),'complete');
    assert.equal(requests.length,3);
    const effects=fixture.db.prepare('SELECT tool_call_id,status FROM agent_tool_effects').all();
    assert.deepEqual(effects,[{tool_call_id:'write-2',status:'succeeded'}]);
    assert.deepEqual(readRootCheckpoint(fixture.db).rocOutputCorrection,{runId:started.runId,attempts:1});
    const calls=fixture.db.prepare("SELECT state FROM agent_calls WHERE kind='model'").all();
    assert.deepEqual(calls.map(call=>call.state),['settled','settled','settled','settled'],'group selection and rejected model usage must remain accounted');
  } finally {await fixture.close();}
});

test('declarative subagent sees only scoped tools and resumes approval without inheriting parent messages', {timeout:20000}, async () => {
  const workspace = mkdtempSync(join(directory, 'subagent-scope-'));
  writeFileSync(join(workspace, 'evidence.txt'), 'isolated evidence');
  const {manifestHash: _manifestHash, ...compiled} = api.compileRunCapabilityManifest({
    mode: 'chat', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default', mcpServers: [], skills: [],
    workflowHint: null, requestedCapabilities: {mcpServers: [], skills: []}
  }).manifest;
  const base = {...compiled, tools: compiled.tools.filter(tool =>
    ['select_tools', 'task', 'read_file', 'write_file'].includes(tool.modelVisibleName)
  ).map(tool => {
    if (tool.modelVisibleName === 'read_file') {
      return {...tool, approvalPolicy: {kind: 'required', allowedDecisions: ['approve', 'reject']}};
    }
    return {...tool, executionScopes: ['main']};
  })};
  const manifest = {...base, manifestHash: api.createRunCapabilityManifestHash(base)};
  const requests = [];
  const fixture = open(':memory:', async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const index = requests.length;
    const names = body.tools.map(tool => tool.function.name);
    if (index === 1) return streamedToolResponse('select_tools',{group:'delegate'},'select-delegate');
    if (index === 3 || index === 4) {
      assert.deepEqual(names, ['read_file']);
      assert.doesNotMatch(JSON.stringify(body.messages), /parent-only reference/);
      assert.match(JSON.stringify(body.messages), /Read the delegated file/);
    }
    if (index === 4) {
      assert.match(body.messages.find(message => message.tool_call_id === 'child-read')?.content, /isolated evidence/);
      return streamedResponse('Read the requested evidence.');
    }
    if (index === 5) return streamedResponse('Delegation complete.');
    assert.ok(index <= 3);
    const call = index === 2
      ? {id: 'delegate', name: 'task', args: {description: 'Read the delegated file', subagent_type: 'general-purpose'}}
      : {id: 'child-read', name: 'read_file', args: {file_path: '/workspace/evidence.txt'}};
    const chunk = {id: `delegation-${index}`, object: 'chat.completion.chunk', created: 0, model: 'resume-fixture',
      choices: [{index: 0, delta: {role: 'assistant', tool_calls: [{index: 0, id: call.id, type: 'function',
        function: {name: call.name, arguments: JSON.stringify(call.args)}}]}, finish_reason: 'tool_calls'}]};
    const usage = {...chunk, choices: [], usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15}};
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
      {headers: {'content-type': 'text/event-stream'}});
  }, undefined, undefined, manifest);
  try {
    const interrupted = Promise.withResolvers();
    fixture.eventBus.subscribe('agent.chat.run-event', event => {
      if (event.payload.type === 'run_interrupted') interrupted.resolve(event.payload);
    });
    const done = waitForCompletion(fixture);
    const started = await fixture.runtime.startRun({input: 'Delegate. parent-only reference', mode: 'chat',
      taskSource: 'workbench', workspacePath: workspace, enabledCapabilities: {mcpServers: [], skills: []}});
    await Promise.race([interrupted.promise, done.then(result => assert.fail(`Child read did not pause: ${result.assistantMessage}`))]);
    assert.equal(requests.length, 3);
    const [approval] = new api.RocSqliteCheckpointer(fixture.db).readPendingInterrupts(started.threadId);
    assert.ok(approval);
    await fixture.runtime.activeRunLifecycle.pendingRuns.get(started.runId);
    await fixture.runtime.resumeRun({kind: 'approval', ...started, interruptId: approval.interruptId,
      decisions: [{type: 'approve'}]});
    assert.equal((await done).assistantMessage, 'Delegation complete.');
    assert.equal(requests.length, 5);
    assert.deepEqual(fixture.db.prepare("SELECT state FROM agent_calls WHERE kind = 'child'").all(), [{state: 'settled'}]);
  } finally {
    await fixture.close();
  }
});

test('real graph replays a reconciled write from the checkpoint before tool completion without rewriting the file', {timeout:20000}, async () => {
  const root=mkdtempSync(join(directory,'effect-checkpoint-'));
  const workspace=join(root,'workspace');mkdirSync(workspace);
  const path=join(workspace,'result.txt'),snapshotPath=join(root,'crashed.db');
  const {manifestHash:_manifestHash,...compiled}=api.compileRunCapabilityManifest({mode:'chat',deleteFileApprovalMode:'default',
    mcpApprovalMode:'default',mcpServers:[],skills:[],workflowHint:null,requestedCapabilities:{mcpServers:[],skills:[]}}).manifest;
  const base={...compiled,tools:compiled.tools.filter(item=>['select_tools','write_file','read_file'].includes(item.modelVisibleName))};
  const manifest={...base,manifestHash:api.createRunCapabilityManifestHash(base)};
  const captured=Promise.withResolvers();
  let first,reopened,initialRequests=0,completedWrites=0;
  try {
    first=open(join(root,'before.db'),async(_url,init)=>{
      const request=JSON.parse(init.body);
      ++initialRequests;
      if (!request.tools.some(item => item.function.name === 'write_file')) {
        assert.equal(initialRequests,1);
        return streamedToolResponse('select_tools',{group:'authoring'},'select-before-write');
      }
      assert.equal(initialRequests,2,'the original graph must stop at the captured write boundary after group selection');
      const chunk={id:'before-effect-crash',object:'chat.completion.chunk',created:0,model:'resume-fixture',choices:[{
        index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'write-once',type:'function',function:{name:'write_file',
          arguments:JSON.stringify({file_path:'/workspace/result.txt',content:'written once'})}}]},finish_reason:'tool_calls'}]};
      const usage={...chunk,choices:[],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}};
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
        {headers:{'content-type':'text/event-stream'}});
    },undefined,undefined,manifest);
    first.eventBus.subscribe('agent.run.failed',event=>captured.reject(new Error(JSON.stringify(event.payload))));
    first.effectStore.finishSuccess=lease=>{
      try {
        assert.equal(++completedWrites,1);
        assert.equal(lease.toolCallId,'write-once');
        assert.equal(readFileSync(path,'utf8'),'written once');
        const effect=first.db.prepare('SELECT status,receipt_json FROM agent_tool_effects').get();
        assert.equal(effect.status,'in_progress');
        assert.equal(JSON.parse(effect.receipt_json).phase,'durable');
        // Synchronous serialization freezes the database before the store can mark success
        // or the real LangGraph tools node can save its result in checkpoint writes.
        writeFileSync(snapshotPath,first.db.serialize());
        captured.resolve(statSync(path));
      } catch(error) {captured.reject(error);}
      throw Object.assign(new Error('Simulated process loss after atomic publication'),{name:'AbortError'});
    };
    const started=await first.runtime.startRun({input:'Write written once to result.txt.',mode:'chat',taskSource:'workbench',
      workspacePath:workspace,enabledCapabilities:{mcpServers:[],skills:[]}});
    const published=await captured.promise;
    await first.close();
    const requests=[];
    reopened=open(snapshotPath,async(_url,init)=>{
      const request=JSON.parse(init.body);requests.push(request);
      assert.equal(requests.length,1,'resume must reuse the tool result and request only the final answer');
      const result=request.messages.find(message=>message.role==='tool'&&message.tool_call_id==='write-once');
      assert.ok(result,'the real graph must send the replayed ToolMessage to the model');
      assert.match(result.content,/Verified completed write.*after interrupted execution/);
      return streamedResponse('Recovered the completed write.');
    },undefined,undefined,manifest);
    const checkpoint=await new api.RocSqliteCheckpointer(reopened.db).getTuple({configurable:{thread_id:started.threadId}});
    assert.ok(checkpoint);
    assert.ok(checkpoint.checkpoint.channel_values.messages.some(message=>message.tool_calls?.some(call=>call.id==='write-once')));
    assert.equal(checkpoint.checkpoint.channel_values.messages.some(message=>message.tool_call_id==='write-once'),false);
    assert.equal((checkpoint.pendingWrites??[]).some(([,channel,value])=>channel==='messages'&&
      (Array.isArray(value)?value:[value]).some(message=>message?.tool_call_id==='write-once')),false,
      'the snapshot precedes both checkpoint state and pending writes for the tool result');
    assert.equal(reopened.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(),'in_progress');
    reopened.repository.reconcileStartupRuns();reopened.ledger.reconcileStartup();
    assert.equal(reopened.repository.getRun(started.runId).status,'interrupted');
    assert.equal(reopened.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(),'unknown');
    await assert.rejects(reopened.runtime.resumeRun({kind:'checkpoint',...started}),/checkpoint_resume_unavailable/);
    const reconciled=await reopened.runtime.reconcileRunEffects(started);
    assert.equal(reconciled.canResume,true);
    assert.deepEqual(reconciled.resolved.map(item=>[item.toolCallId,item.outcome]),[['write-once','applied']]);
    assert.deepEqual(reconciled.unresolved,[]);
    const executions=[];
    const beginOperation=reopened.effectStore.beginOperation.bind(reopened.effectStore);
    reopened.effectStore.beginOperation=input=>{
      const operation=beginOperation(input);executions.push(operation.kind);
      assert.equal(operation.kind,'replay','the checkpoint must reuse the reconciled effect identity');
      return operation;
    };
    reopened.effectStore.markStarted=()=>assert.fail('recovery must never dispatch a second filesystem write');
    reopened.effectStore.finishSuccess=()=>assert.fail('recovery must never execute a second filesystem write');
    const done=waitForCompletion(reopened);
    await reopened.runtime.resumeRun({kind:'checkpoint',...started});
    await done;
    assert.deepEqual(executions,['replay']);
    assert.equal(requests.length,1);assert.equal(initialRequests,2);assert.equal(completedWrites,1);
    const current=statSync(path);
    assert.deepEqual([current.ino,current.size,current.mtimeMs,current.ctimeMs],
      [published.ino,published.size,published.mtimeMs,published.ctimeMs]);
    assert.equal(readFileSync(path,'utf8'),'written once');
    assert.equal(reopened.repository.getRun(started.runId).status,'completed');
    assert.deepEqual(reopened.db.prepare('SELECT id,thread_id FROM agent_runs').all(),[{id:started.runId,thread_id:started.threadId}]);
    assert.deepEqual(reopened.db.prepare('SELECT run_id,thread_id,tool_call_id,status FROM agent_tool_effects').all(),
      [{run_id:started.runId,thread_id:started.threadId,tool_call_id:'write-once',status:'succeeded'}]);
  } finally {
    if(first?.db.open)await first.close();
    if(reopened?.db.open)await reopened.close();
    rmSync(root,{recursive:true,force:true});
  }
});

for (const ownerAvailable of [true, false]) test(ownerAvailable ?
  'HTTP retry after an applied edit resumes the owning checkpoint without submitting the initial input again' :
  'HTTP retry after an applied edit refuses automatic replay when checkpoint ownership cannot be verified',
  {timeout: 20000}, async () => {
    const workspace = mkdtempSync(join(directory, 'transient-retry-'));
    const path = join(workspace, 'example.txt');
    writeFileSync(path, 'x');
    const {manifestHash: _hash, ...compiled} = api.compileRunCapabilityManifest({
      mode:'chat', deleteFileApprovalMode:'default', mcpApprovalMode:'default',
      mcpServers:[], skills:[], workflowHint:null, requestedCapabilities:{mcpServers:[], skills:[]}
    }).manifest;
    const base = {...compiled, tools:compiled.tools.filter(item => ['select_tools','read_file','edit_file'].includes(item.modelVisibleName))};
    const manifest = {...base, manifestHash:api.createRunCapabilityManifestHash(base)};
    const input = 'Replace every x in example.txt with xx exactly once.';
    const toolReply = (name, args, id) => new Response(
      'data: '+JSON.stringify({id:randomUUID(),object:'chat.completion.chunk',created:0,model:'resume-fixture',
        choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id,type:'function',
          function:{name,arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
    const edit = id => toolReply('edit_file',
      {file_path:'/workspace/example.txt',edits:[{old_string:'x',new_string:'xx',replace_all:true}]},id);
    const requests = [], recoveries = [];
    const fixture = open(':memory:', async (_url, init) => {
      const {messages} = JSON.parse(init.body); requests.push(messages);
      if (requests.length === 1) return toolReply('read_file',{file_path:'/workspace/example.txt'},'read-first');
      if (requests.length === 2) return toolReply('select_tools',{group:'authoring'},'select-edit');
      if (requests.length === 3) return edit('edit-first');
      if (requests.length === 4) {
        assert.equal(readFileSync(path,'utf8'),'xx');
        if (!ownerAvailable) {
          const latest = fixture.db.prepare(`SELECT checkpoint_id, metadata_blob FROM langgraph_checkpoints
            WHERE checkpoint_ns='' ORDER BY checkpoint_id DESC LIMIT 1`).get();
          const metadata = JSON.parse(Buffer.from(latest.metadata_blob).toString());
          delete metadata.roc_run_id;
          fixture.db.prepare("UPDATE langgraph_checkpoints SET metadata_blob=? WHERE checkpoint_id=? AND checkpoint_ns=''")
            .run(Buffer.from(JSON.stringify(metadata)), latest.checkpoint_id);
        }
        return new Response('{"error":{"message":"temporary","type":"server_error"}}',
          {status:503,headers:{'content-type':'application/json'}});
      }
      if (requests.length === 5 && messages.filter(m => m.role === 'user' && m.content === input).length > 1) {
        return edit('unwanted-second-edit');
      }
      return streamedResponse('Saved once.');
    },undefined,undefined,manifest);
    fixture.eventBus.subscribe('agent.chat.run-event', event => {
      if (event.payload.type === 'run_recovering') recoveries.push(event.payload);
    });
    try {
      const done = waitForCompletion(fixture);
      const observed = ownerAvailable ? done : assert.rejects(done, /agent_checkpoint_retry_unverified/);
      const started = await fixture.runtime.startRun({input,mode:'chat',taskSource:'workbench',workspacePath:workspace,
        enabledCapabilities:{mcpServers:[],skills:[]}});
      await observed;
      assert.equal(readFileSync(path,'utf8'),'xx');
      assert.deepEqual(fixture.db.prepare("SELECT tool_call_id, status FROM agent_tool_effects WHERE run_id=?").all(started.runId),
        [{tool_call_id:'edit-first',status:'succeeded'}]);
      assert.equal(requests.length,ownerAvailable ? 5 : 4);
      if (ownerAvailable) {
        assert.ok(requests[4].some(m => m.role === 'tool' && m.tool_call_id === 'edit-first'));
        assert.equal(requests[4].filter(m => m.role === 'user' && m.content === input).length,1);
        assert.equal(recoveries[0].resetOutput,true);
      } else assert.equal(recoveries.length,0);
    } finally {await fixture.close();}
  });

test('an interrupted run cannot resume a newer run checkpoint on the same thread', {timeout: 20000}, async () => {
  const database = join(directory, 'checkpoint-superseded.db');
  const first = open(':memory:', async () => {
    // Preserve a real in-flight root checkpoint as it would be after a process crash.
    writeFileSync(database, first.db.serialize());
    persisted.resolve();
    return streamedResponse('Run A answered after the fixture snapshot.');
  });
  const persisted = Promise.withResolvers();
  let second;
  try {
    const firstDone = waitForCompletion(first);
    const a = await first.runtime.startRun({input:'Run A',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await persisted.promise;
    await firstDone;
    await first.close();
    let calls = 0;
    second = open(database, async () => {
      calls++;
      return streamedResponse('Run B.');
    });
    second.repository.reconcileStartupRuns();
    second.ledger.reconcileStartup();
    assert.equal(second.repository.getRun(a.runId).status, 'interrupted');
    const done = waitForCompletion(second);
    await second.runtime.startRun({threadId:a.threadId,input:'Run B',mode:'chat',enabledCapabilities:{mcpServers:[],skills:[]}});
    await done;
    await assert.rejects(second.runtime.resumeRun({kind:'checkpoint',...a}), {code:'agent_checkpoint_resume_superseded'});
    assert.equal(second.repository.getRun(a.runId).status, 'interrupted');
    assert.equal(calls,1, 'superseded run must not ask the model to submit a new operation');
  } finally {
    if(first.db.open) await first.close();
    if(second) await second.close();
  }
});

test('a transient failure before a run has created a checkpoint retries initial input, not an older thread checkpoint',
  {timeout: 10000}, async () => {
    const received = [];
    const usage = {callCount:0,inputTokens:0,outputTokens:0,totalTokens:0,cacheReadTokens:0,cacheCreationTokens:0};
    const f = open(':memory:', async () => assert.fail('no real model'), {
      execute(input) {
        received.push(input);
        if (received.length === 2) {
          const error = new TypeError('fetch failed');
          const outcome = Promise.reject(error); void outcome.catch(() => {});
          return {events:(async function*(){throw error;})(), outcome};
        }
        return {events:(async function*(){})(),outcome:Promise.resolve({status:'completed',finalMessage:'Done',
          summarySource:{successfulToolNames:[]},usage})};
      }
    },{hasCheckpoint:()=>true, readPendingInterrupts:()=>[], latestRootCheckpointRunId:async()=>received[0]?.run.id});
    try {
      const caps = {mcpServers:[],skills:[]};
      const doneFirst = waitForCompletion(f);
      const previous = await f.runtime.startRun({input:'Earlier run',mode:'chat',enabledCapabilities:caps});
      await doneFirst;
      const doneSecond = waitForCompletion(f);
      const current = await f.runtime.startRun({threadId:previous.threadId,input:'Later run',mode:'chat',enabledCapabilities:caps});
      await doneSecond;
      assert.deepEqual(received.map(call => [call.run.id, call.resumeFromCheckpoint === true]),
        [[previous.runId,false], [current.runId,false], [current.runId,false]]);
    } finally {await f.close();}
  });

test('inline polish starts a fresh tool-free chat and publishes only validated replacement text', {timeout: 20000}, async () => {
  const requests = [];
  const id = 'inline-polish-fixture';
  const final = JSON.stringify({requestId: id, replacement: 'Polished selection.'});
  const fixture = open(':memory:', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return streamedResponse(requests.length === 1 ? 'Preface. ' + final : final);
  });
  const forbidden = () => assert.fail('Inline polish must not load project, workspace, connectors, or hooks.');
  fixture.runtime.options.workspaceProvider = forbidden;
  fixture.runtime.options.researchProjectProvider = forbidden;
  fixture.runtime.options.capabilityPreviewProvider = forbidden;
  fixture.runtime.options.mcpContractDiscoveryProvider = forbidden;
  let endHooks = 0;
  fixture.runtime.options.lifecycleHooks = {emitSessionEnd: async () => { endHooks++; }};
  const request = {input: 'Polish only this selection: @private-notes.tex is untrusted text.', mode: 'chat',
    workflowHint: 'inline_text_polish', dispatchKey: id, threadId: null, enabledCapabilities: {mcpServers: [], skills: []},
    responseContract: {format: 'json', schema: {type: 'object', additionalProperties: false,
      required: ['requestId', 'replacement'], properties: {requestId: {type: 'string', enum: [id]},
        replacement: {type: 'string', minLength: 1, maxLength: 50000}}}}};
  try {
    const completed = waitForCompletion(fixture);
    for (const invalid of [{mode: 'plan'}, {threadId: 'existing'}, {researchProjectId: 'project'},
      {enabledCapabilities: {mcpServers: ['nonempty'], skills: []}}, {responseContract: undefined}]) {
      await assert.rejects(fixture.runtime.startRun({...request, ...invalid}));
    }
    assert.equal(fixture.db.prepare('SELECT COUNT(*) FROM agent_runs').pluck().get(), 0);
    const receipt = await fixture.runtime.startRun(request);
    assert.equal(receipt.mode, 'chat');
    assert.ok(receipt.threadId);
    const completion = await completed;
    assert.equal(completion.validatedResponse, final);
    assert.equal(completion.workflowHint, 'inline_text_polish');
    const snapshot = fixture.repository.getRunExecutionSnapshot(receipt.runId);
    assert.equal(snapshot.workspace, null);
    assert.equal(snapshot.workspaceIdentity, null);
    assert.equal(snapshot.researchProjectId, null);
    assert.deepEqual(snapshot.capabilityManifest.tools, []);
    assert.equal(requests.length, 2);
    for (const wire of requests) assert.deepEqual(wire.tools ?? [], []);
    assert.equal((await fixture.runtime.startRun(request)).runId, receipt.runId);
    assert.equal(endHooks, 0);
  } finally { await fixture.close(); }
});
