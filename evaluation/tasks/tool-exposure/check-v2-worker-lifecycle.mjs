import assert from 'node:assert/strict';
import {copyFile, mkdir, realpath, symlink, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {runRepositoryPythonSync} from '../../../scripts/lib/python-toolchain.mjs';
import runtimePin from '../../../resources/research-runtime/python-tools.lock.json' with {type:'json'};
import {anonymousAcademicTransport} from '../../../tests/fixtures/academic-transport.mjs';
import {writePythonProjectFiles, createPythonFixtureService} from '../../../tests/unit/fixtures/python-environment.mjs';
import {loadResearchWorkerTestApi, createResearchFixture, createResearchTestRoleTools, figureRequest,
  researchSearchPlanFixture, captureResearchArtifactVersions, withResearchTestWorker} from '../../../tests/unit/fixtures/research-test-kit.mjs';

// 失败模式：缺少替换目标、跨运行读草稿、重复执行、渲染失败、等待中取消、冻结证据越界。
// 使用生产角色工具、SQLite、租约及真实 Vega 渲染；不调用付费模型、不访问用户库。
const output = await realpath(await mkdir(resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/continue-worker-lifecycle1'), {recursive:true}).then(() => resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/continue-worker-lifecycle1')));
const api = await loadResearchWorkerTestApi(), checks = [];
const retired = ['get_literature_import','cancel_literature_import','prepare_python_environment','get_python_environment_status',
  'cancel_python_environment','list_python_environments','inspect_experiment_environment','inspect_figure_environment',
  'get_experiment','publish_experiment','get_figure','publish_figure','get_export','publish_export',
  'list_evidence','list_evidence_relations','compare_claims'];
const roles = ['discovery','retrieval','reading','ideation','planning','experiment','figure','writing','review','revision','export'];
const registrations = roles.map(stage => ({stage, names:api.stageRoleToolNames(api.getResearchStageRoleProfile(stage))}));
assert.equal(new Set(registrations.flatMap(role => role.names)).size,27);
assert.equal(registrations.reduce((sum,role) => sum + role.names.length,0),135);
assert.ok(registrations.every(role => role.names.every(name => !retired.includes(name))));
checks.push('11 production profiles: union27, cumulative135, no retired names');

async function fixture(name, renderer) {
  const root = join(output,name), workspace = join(root,'workspace');
  await mkdir(workspace,{recursive:true});
  for (const file of ['figure.vl.json','measurements.csv']) await copyFile(join('tests/fixtures/research-workflow',file),join(workspace,file));
  const f = createResearchFixture(api,'figure',workspace);
  const errors = [], service = new api.ResearchFigureService(f.repository,renderer,root,{error:(...args)=>errors.push(args)});
  const effects = new api.ResearchProductionEffectService(f.repository,undefined,undefined,service);
  const signal = new AbortController();
  const tools = createResearchTestRoleTools(api,{repository:f.repository,run:f.run,context:f.repository.runs.getContext(f.run.id),
    effects,signal:signal.signal,capabilities:{invoke:()=>assert.fail('owned output must use owner-fenced host service')}});
  const {projectId:_projectId,ownerRunId:_ownerRunId,...request} = figureRequest(f.project.id,f.run.id,{timeoutMs:10000});
  return {...f, root, service, effects, signal, tools, request:{...request,replacesFigureId:null}, errors,
    invoke:(name,input)=>tools.find(tool=>tool.name===name).invoke(input),
    async dispose() {await service.shutdown();await f.db.backup(join(root,'research.sqlite'));await f.close();}};
}
async function pythonFlow(failPreparation) {
  const name = failPreparation ? 'python-preparation-failure' : 'python', root = join(output,name), workspace = join(root,'workspace');
  const interpreter = JSON.parse(runRepositoryPythonSync(['-I','-S','-c',
    'import sys,os,json;print(json.dumps({"executable":os.path.realpath(sys.executable),"version":sys.version.split()[0]}))'],{encoding:'utf8'}));
  const venv = join(root,'venv'), executable = join(venv,'bin/python3');
  for (const path of [workspace,join(venv,'bin'),join(venv,'lib/python3.14/site-packages')]) await mkdir(path,{recursive:true});
  await symlink(interpreter.executable,executable);
  await writeFile(join(venv,'pyvenv.cfg'),`home = ${dirname(interpreter.executable)}\ninclude-system-site-packages = false\nversion_info = ${interpreter.version}\nimplementation = CPython\nuv = ${runtimePin.uv.version}\n`);
  await writePythonProjectFiles(workspace,interpreter.version);
  await writeFile(join(workspace,'analysis.py'),`import json, os\nimport roc_experiment as roc\nwith open(os.path.join(roc.output_dir, "result.json"), "w") as output:\n    json.dump({"value": 42}, output)\nprint("ACTUAL_WORKER_PYTHON", flush=True)\n`);
  const f = createResearchFixture(api,'experiment',workspace), errors = [];
  const python = createPythonFixtureService(api,f.repository,root,executable,
    failPreparation ? {prepare:async()=>{throw new Error('fixture_python_preparation_failure');}} : {});
  const environment = new api.ResearchExperimentEnvironmentService({typescriptRuntime:async()=>assert.fail('Python must not resolve TS')},python);
  const experiments = new api.ResearchExperimentService(f.repository,environment,root,{error:(...args)=>errors.push(args)});
  const effects = new api.ResearchProductionEffectService(f.repository,undefined,experiments,undefined,undefined,undefined,python);
  const tools = createResearchTestRoleTools(api,{repository:f.repository,run:f.run,context:f.repository.runs.getContext(f.run.id),
    effects,signal:new AbortController().signal,capabilities:{invoke:()=>assert.fail('host-owned execution')}});
  const start = request=>tools.find(tool=>tool.name==='start_experiment').invoke(request);
  const request = {requestId:'worker-python',label:'Native worker Python',engine:'python',sourceVersion:1,
    source:{kind:'file',path:'analysis.py'},inputPaths:[],parameters:{},seed:73,arguments:[],timeoutMs:10000,network:'disabled'};
  try {
    await assert.rejects(start({...request,runtime:{kind:'python',environmentId:'foreign',expectedHash:'a'.repeat(64)}}));
    const result = await start(request);
    if (failPreparation) {
      assert.equal(result.status,'failed');assert.equal(result.artifactId,null);assert.equal(result.experimentId,null);
      assert.equal(result.environmentPreparation.phase,'failed');assert.ok(result.error);
      assert.equal(f.repository.experiments.list(f.project.id,20).length,0);
    } else {
      assert.equal(result.status,'completed',result.error);assert.notEqual(result.artifactId,null);
      assert.equal(result.environmentPreparation.phase,'ready');assert.equal(result.environment.runtime.kind,'python');
      assert.equal(f.repository.getArtifact(result.artifactId).status,'draft');
      assert.ok(result.diagnostics.some(diagnostic=>diagnostic.content.includes('ACTUAL_WORKER_PYTHON')));
      const page = await tools.find(tool=>tool.name==='read_production_input_file').invoke({artifactId:result.artifactId,
        area:'output',path:'result.json',offset:0,limit:8000});
      assert.deepEqual(JSON.parse(page.content),{value:42});assert.deepEqual(errors,[]);
    }
    assert.deepEqual(await start({...request,requestId:'response-lost'}),result);
    await writeFile(join(root,'receipt.json'),JSON.stringify({interpreter,result,errors},null,2));
    checks.push(failPreparation ? 'Python preparation failure: terminal receipt, no experiment, idempotent replay'
      : 'actual CPython: host preparation, environment binding, completion, draft publication, output and stdout');
  } finally {await experiments.shutdown();await python.shutdown();await f.db.backup(join(root,'research.sqlite'));f.close();}
}
async function literatureFlow() {
  const root = join(output,'literature'), workspace = join(root,'workspace');
  await mkdir(workspace,{recursive:true});
  const f = createResearchFixture(api,'discovery',workspace), plan = researchSearchPlanFixture(f.run.instruction);
  f.withWorker(()=>f.repository.runs.complete(f.run.id,f.project.id,{title:'Approved synthetic search',markdown:'Fixed search for metadata import.',
    claims:[],sections:[],verdict:'ready',searchPlan:plan}));
  const gate = api.createResearchHumanGate({repository:f.repository});
  await gate.complete({projectId:f.project.id,expectedStage:'discovery',action:'complete'});
  await gate.approve({projectId:f.project.id,expectedStage:'discovery',action:'approve',
    expectedArtifactVersions:captureResearchArtifactVersions(f.repository,f.project.id),
    expectedSearchPlanHash:api.searchPlanApprovalHash(f.project.id,f.repository.runs.get(f.run.id,f.project.id).outputArtifactIds[0],
      f.repository.runs.getArtifactContent(f.project.id,f.repository.runs.get(f.run.id,f.project.id).outputArtifactIds[0]).output)});
  const queued = f.repository.runs.begin({projectId:f.project.id,expectedStage:'retrieval',instruction:f.run.instruction,requestId:'native-retrieval'});
  f.tasks.linkStage(queued,null);f.repository.runs.bindTask(queued.id,f.project.id);
  const run = withResearchTestWorker(api,f.repository,queued.id,f.project.id,()=>f.repository.runs.markRunning(queued.id,f.project.id,
    {providerId:'fixture-provider',modelId:'fixture-model'}));
  const toolchain = new api.ResearchToolchain(await realpath('.runtime/research-toolchain/darwin-arm64'));
  const library = new api.ResearchLibraryService(f.repository.library,toolchain,root);
  const search = new api.LiteratureSearchService(async()=>Response.json({results:[{id:'https://openalex.org/ROC_WORKER_FIXTURE',
    title:'Synthetic worker import',authorships:[{author:{display_name:'Synthetic Author'}}],publication_year:2026}]}),undefined,
    anonymousAcademicTransport);
  const imports = new api.LiteratureImportService(f.db,f.repository.library,search,library,async()=>{});
  const controller = new AbortController();
  const tools = createResearchTestRoleTools(api,{repository:f.repository,run,context:f.repository.runs.getContext(run.id),signal:controller.signal,
    capabilities:{invoke(name,request){
      if(name==='research.literature.search') return imports.search(request);
      if(name==='research.literature.getSearch') return imports.readSearch(request);
      if(name==='research.library.addLiterature') return imports.add(request);
      assert.fail(`unexpected literature capability: ${name}`);
    }}});
  try {
    const found = await tools.find(tool=>tool.name==='search_literature').invoke({queryId:plan.queries[0].id});
    assert.equal(found.candidates.length,1);
    const request = {requestId:'native-worker-import',ingestionPolicy:'metadata_only',
      entries:[{kind:'candidate',searchId:found.searchId,candidateId:found.candidates[0].candidateId}]};
    const add = tools.find(tool=>tool.name==='add_literature');
    const result = await add.invoke(request);
    assert.equal(result.status,'completed');assert.equal(result.processedCount,1);assert.equal(result.metadataImported,1);
    assert.equal(result.statusScope,'metadata_import');
    assert.notEqual(result.items[0].libraryItemId,null);
    assert.equal(f.repository.library.get(result.items[0].libraryItemId).metadata.title,'Synthetic worker import');
    assert.deepEqual(await add.invoke(request),result);
    const foreign = {...request,requestId:'foreign-candidate',entries:[{...request.entries[0],searchId:'foreign'}]};
    await assert.rejects(add.invoke(foreign),/literature_/);
    controller.abort(new Error('fixture_literature_stage_cancelled'));
    await assert.rejects(add.invoke({...request,requestId:'cancelled-before-import'}),/fixture_literature_stage_cancelled/);
    await writeFile(join(root,'receipt.json'),JSON.stringify({found,result},null,2));
    checks.push('native literature: approved query, import wait, durable metadata, exact replay, foreign candidate and stage abort refusal');
  } finally {await imports.shutdown();await library.shutdown();await f.db.backup(join(root,'research.sqlite'));await f.close();}
}
try {
  await literatureFlow();
  await pythonFlow(false);
  await pythonFlow(true);
  const f = await fixture('render',{renderFigure:request=>api.renderResearchFigure({operation:'render_figure',projectRoot:request.projectRoot,
    sourcePath:request.sourcePath,outputDir:request.outputDir,inputPaths:request.inputPaths,label:request.label,
    timeoutMs:request.timeoutMs,figure:request.figure},request.signal)});
  try {
    const {replacesFigureId:_replacesFigureId,...missing} = f.request;
    await assert.rejects(f.invoke('start_figure',missing));
    await assert.rejects(f.invoke('start_figure',{...f.request,replacesFigureId:'missing'}),/research_figure_not_found/);
    assert.equal(f.repository.figureRuns.list(f.project.id,100).length,0);
    const result = await f.invoke('start_figure',f.request);
    assert.equal(result.status,'completed',result.error);
    assert.notEqual(result.artifactId,null);
    assert.equal(f.repository.getArtifact(result.artifactId).status,'draft');
    assert.ok(result.files.some(file=>file.path==='figure-data.json'));
    assert.deepEqual(await f.invoke('start_figure',{...f.request,requestId:'response-lost'}),result);
    assert.equal(f.repository.figureRuns.list(f.project.id,100).length,1);
    const page = await f.invoke('inspect_production_input',{artifactId:result.artifactId,section:'files',offset:0,limit:8000});
    const files = JSON.parse(page.content), trace = files.find(file=>file.path==='figure-data.json');
    const content = await f.invoke('read_production_input_file',{artifactId:result.artifactId,area:trace.area,path:trace.path,offset:0,limit:8000});
    assert.equal(JSON.parse(content.content).marks[0].directFields.y,'mean_end');
    await assert.rejects(f.invoke('read_production_input_file',{artifactId:result.artifactId,area:'output',path:'missing.txt',offset:0,limit:8000}),/research_production_file_not_found/);
    const unrelated = f.repository.createArtifact({projectId:f.project.id,stage:'figure',kind:'figure',title:'Unrelated draft',path:null});
    await assert.rejects(f.invoke('inspect_production_input',{artifactId:unrelated.id,section:'files',offset:0,limit:8000}),/research_/);
    const evidence = await f.invoke('inspect_evidence',{view:'evidence',offset:0,limit:20});
    assert.equal(evidence.view,'evidence');assert.equal(evidence.result.total,0);
    await assert.rejects(f.invoke('inspect_evidence',{view:'evidence',offset:0,limit:20,projectId:'other'}));
    assert.deepEqual(f.errors,[]);
    checks.push('real render: explicit target, wait, draft publication, idempotent replay, file provenance and foreign draft refusal');
    await writeFile(join(f.root,'receipt.json'),JSON.stringify({result,page,content,evidence},null,2));
  } finally {await f.dispose();}
  const failed = await fixture('failed',{renderFigure:async()=>{throw new Error('fixture_render_failure');}});
  try {
    const result = await failed.invoke('start_figure',failed.request);
    assert.equal(result.status,'failed');assert.equal(result.artifactId,null);
    assert.ok(result.error);assert.equal(failed.repository.figures.list(failed.project.id,10).length,0);
    assert.deepEqual(await failed.invoke('start_figure',failed.request),result);
    checks.push('failed render: terminal diagnostic, no publication and no automatic re-execution');
  } finally {await failed.dispose();}
  let entered;
  const started = new Promise(resolve=>{entered=resolve;});
  const cancelled = await fixture('cancelled',{renderFigure:request=>new Promise((_,reject)=>{
    entered();request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true});
  })});
  try {
    const pending = cancelled.invoke('start_figure',cancelled.request);
    await started;cancelled.signal.abort(new Error('fixture_stage_cancelled'));
    await assert.rejects(pending,/fixture_stage_cancelled/);
    const retained = cancelled.repository.figureRuns.list(cancelled.project.id,10)[0];
    assert.equal(retained.status,'cancelled');assert.equal(retained.artifactId,null);
    checks.push('stage abort: original renderer exits before return and unpublished history survives');
  } finally {await cancelled.dispose();}
  await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checks,registrations},null,2));
  console.log(JSON.stringify({status:'passed',checks:checks.length,output}));
} finally {api.dispose();}
