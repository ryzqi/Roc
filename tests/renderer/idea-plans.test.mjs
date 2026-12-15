import {artifactPanelAuditPath} from './fixtures/audit-review-inspector.mjs';
import {chooseOption, choiceValue} from './fixtures/choose-option.mjs';
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {createResearchFixture, loadResearchTestApi} from '../unit/fixtures/research-test-kit.mjs';
import {ideaCanvasContentFixture, ideaPlanBodyFixture} from '../unit/fixtures/research-idea-plan.mjs';
import {proposalChat} from '../unit/fixtures/research-proposal-origin.mjs';

let api, directory, app, page, active, windowId;
const fixtures = [], calls = [], errors = [];
const artifacts = resolve('.artifacts/research-optimization/xidea-a2-ui');
const routes = {
  inspectArtifact: ['roc:research:artifact-inspect', 'research.inspectArtifact'],
  getGateReviewContext: ['roc:research:gate-review', 'research.getGateReviewContext'],
  saveIdeaPlan: ['roc:research:idea-plan-save', 'research.saveIdeaPlan'],
  freezeIdeaPlan: ['roc:research:idea-plan-freeze', 'research.freezeIdeaPlan'],
  getIdeaPlan: ['roc:research:idea-plan-get', 'research.getIdeaPlan'],
  getIdeaPlanHistory: ['roc:research:idea-plan-history', 'research.getIdeaPlanHistory'],
  listResearchProposals: ['roc:research:proposal-list', 'research.listResearchProposals'],
  getResearchProposal: ['roc:research:proposal-get', 'research.getResearchProposal'],
  rejectResearchProposal: ['roc:research:proposal-reject', 'research.rejectResearchProposal']
};
before(async () => {
  api = await loadResearchTestApi();
  directory = await mkdtemp(join(tmpdir(), 'roc-idea-plan-ui-'));
  await mkdir(artifacts, {recursive: true});
  await buildViteRenderer({directory, script: `
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {ArtifactInspector} from './src/renderer/artifacts/ArtifactInspector';
    const root=createRoot(document.getElementById('root'));
    const client={api:{research:Object.fromEntries(${JSON.stringify(Object.keys(routes))}.map(method=>[method,input=>window.callMain(method,input)]))}};
    function Harness({request,writable:initialWritable}) {
      const [writable,setWritable]=useState(initialWritable);
      window.setWritable=value=>flushSync(()=>setWritable(value));
      const [open,setOpen]=useState(true),[locations]=useState(()=>new Map()),[drafts]=useState(()=>new Map());
      return <main><button id="opener" onClick={()=>setOpen(true)}>打开构思工件</button>
        {open?<ArtifactInspector client={client} selection={{kind:'stage',request,onReviewContext:value=>window.returnedReview=value}}
          writable={writable} readingLocations={locations} reviewDrafts={drafts}
          onClose={()=>setOpen(false)} onOpenTask={()=>setOpen(false)}/>:null}</main>;
    }
    let generation=0;
    window.mount=(request,writable=true)=>flushSync(()=>root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict>
      <Harness key={++generation} request={request} writable={writable}/></LazyMotion></MotionConfig>));
    window.clear=()=>flushSync(()=>root.render(null));
  `, style: 'body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,sans-serif}#opener{margin:16px}'});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1000,height:900}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow(); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message));
  windowId = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.id);
  await page.exposeFunction('callMain', async (method, input) => {
    calls.push({method, input}); api.parseIpcRequestArgs(routes[method][0], [input]);
    const scene = active;
    const result = await scene.bridge.invoke(routes[method][1], [input], windowId);
    if (scene.mismatch === method) {
      delete scene.mismatch;
      const reply = structuredClone(result);
      reply.data.version.request.canvas.version++;
      return reply;
    }
    if (scene.loseReply === method) {
      delete scene.loseReply; assert.equal(result.ok, true);
      return {ok: false, error: {code: 'fixture_reply_lost', category: 'degraded', message: '连接中断，已写入回执未送达。', retryable: true}};
    }
    if (scene.defer === method) return new Promise(done => {scene.finish = () => done(result);});
    return result;
  });
  await page.waitForFunction(() => typeof mount === 'function');
});
after(async () => {
  if (page !== undefined && !page.isClosed()) await page.evaluate(() => window.clear?.());
  try {await app?.close(); for (const f of fixtures) f.close(); api?.dispose();}
  finally {if (directory) await rm(directory, {recursive: true, force: true});}
  assert.deepEqual(errors, []);
});
function fixture() {
  const f = createResearchFixture(api, 'ideation'); fixtures.push(f);
  const run = f.withWorker(() => f.repository.runs.complete(f.run.id, f.project.id, {
    title: 'Testable hypothesis', markdown: 'Saved synthetic Canvas', claims: [], sections: [], verdict: 'uncertain',
    ideaCanvas: ideaCanvasContentFixture()
  }));
  f.repository.transitionWorkflow({projectId: f.project.id, expectedStage: 'ideation', action: 'complete'});
  const artifactId = run.outputArtifactIds[0], canvas = f.repository.ideas.get(artifactId), handlers = new Map();
  const context = {pluginId: 'fixture', capabilities: {register(_id, descriptor, handler) {handlers.set(descriptor.name, handler);}}};
  api.registerResearchArtifactInspectorCapability(context, f.repository);
  api.registerResearchIdeaPlanCapabilities(context, f.repository.ideaPlans);
  const registry = new api.CapabilityRegistry();
  api.registerResearchProposalCapabilities({pluginId: 'fixture', capabilities: {register(pluginId, descriptor, handler) {
    registry.declare(pluginId, descriptor); registry.register(pluginId, descriptor, handler);
  }}}, new api.ResearchProposalService(f.repository, {}, {}, {}, {}));
  const bridge = api.createPluginCapabilityAdapter({invokeCapability: (name, request) =>
    handlers.has(name) ? handlers.get(name)(request) : registry.invoke(name, request)});
  const save = (body, parent = null, id = 'direct') => api.withResearchHumanContext({
    capability: 'research.ideaPlans.save', projectId: f.project.id, windowId
  }, () => f.repository.ideaPlans.save({projectId: f.project.id, artifactId, requestId: id,
    canvas: {version: canvas.version, contentHash: canvas.contentHash},
    parent: parent === null ? null : {versionId: parent.version.id, versionHash: parent.versionHash},
    revisionReason: parent === null ? null : `Explicit revision ${id}`, body}));
  const propose = (body, rationale) => {
    const {runId, threadId, manifest, operation} = proposalChat(api, f);
    const tool = api.createManifestAuthorizedResearchTools({researchProjectId: f.project.id, runId, threadId,
      abortSignal: new AbortController().signal, capabilityManifest: manifest,
      executionGrantBroker: new api.ExecutionGrantBroker(f.agentDb), capabilities: registry})
      .find(tool => tool.name === 'research_propose_change');
    const {version} = f.repository.inspectArtifact({projectId: f.project.id, artifactId, expectedVersion: null}).snapshot;
    const request = {artifactId, expectedArtifactVersion: version, rationale, basis: [],
      proposal: {kind: 'idea_plan', payload: {artifactId, canvas: {version: canvas.version, contentHash: canvas.contentHash},
        parent: null, revisionReason: null, body}}};
    return api.runWithCapabilityOperationContext(operation(request), () => tool.invoke(request));
  };
  return {...f, artifactId, canvas, bridge, save, propose};
}
async function scene(f = fixture(), writable = true) {
  active = f; calls.length = 0;
  await page.evaluate(({request, writable}) => mount(request, writable), {
    request: {projectId: f.project.id, artifactId: f.artifactId, expectedVersion: null}, writable
  });
  await page.getByTestId('artifact-plan-toggle').click();
  await page.getByTestId('artifact-idea-plans').waitFor();
  return f;
}
async function fillPlan() {
  const body = ideaPlanBodyFixture();
  for (const [label, value] of [
    ['可证伪条件', body.falsifiableIf], ['指标 1 ID', 'mean'], ['指标 1 名称', 'Latency mean'],
    ['指标 1 定义', body.metrics[0].definition], ['指标 1 单位', 'ms'], ['指标 1 预期结果', body.metrics[0].expectedOutcome],
    ['数据计划', body.dataPlan], ['实验设计', body.design], ['分析计划', body.analysisPlan],
    ['新颖性检索范围', body.novelty.searchScope], ['未计算原因', body.sampleSize.reason]
  ]) await page.getByLabel(label, {exact: true}).fill(value);
  await chooseOption(page.getByLabel('指标 1 方向', {exact: true}), 'lower');
  await chooseOption(page.getByLabel('观察时序声明', {exact: true}), 'before_data');
}
async function enter(id) {await page.getByTestId(id).focus(); await page.keyboard.press('Enter');}
async function receiptVersion(version) {
  await expect(page.getByTestId('artifact-idea-plan-receipt').first().locator('dd').nth(1)).toHaveText(String(version));
}
const history = f => f.repository.ideaPlans.history({projectId: f.project.id, artifactId: f.artifactId, offset: 0, limit: 100});
const changes = f => f.db.prepare('SELECT total_changes()').pluck().get();

test('UX-14 metric feedback targets the current row and clears on correction', async () => {
  const f = await scene(); await fillPlan();
  await page.getByRole('button',{name:'添加指标',exact:true}).click();
  await page.getByRole('button',{name:'移除指标 1',exact:true}).click();
  await enter('artifact-idea-plan-save');
  const field = page.getByLabel('指标 1 ID',{exact:true});
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription(/指标 1 ID/);
  await expect(field).toHaveAttribute('aria-invalid','true');
  await field.fill('corrected');
  await expect(field).not.toHaveAttribute('aria-invalid','true');
  assert.equal(await field.getAttribute('aria-describedby'),null);
  assert.equal(history(f).total,0);
  await enter('artifact-idea-plan-discard');
  await page.getByTestId('artifact-draft-discard-confirm').click();
});

test('UX-01 leaving a blank plan needs no decision or write', async () => {
  const f = await scene(), before = changes(f);
  await enter('artifact-idea-plan-discard');
  await expect(page.getByRole('button', {name: '编写方法计划'})).toBeVisible();
  await expect(page.getByTestId('artifact-draft-discard-panel')).toHaveCount(0);
  assert.equal(changes(f), before);
});

test('UX-01 a new plan resets to Canvas defaults only on confirmation', async () => {
  const f = await scene();
  const design = page.getByLabel('实验设计', {exact: true});
  await design.fill('New local design');
  await enter('artifact-idea-plan-discard');
  await expect(page.getByTestId('artifact-draft-discard-message')).toContainText('新建方法计划');
  await page.keyboard.press('Escape');
  await expect(design).toHaveValue('New local design');
  await enter('artifact-idea-plan-discard');
  await page.getByTestId('artifact-draft-discard-confirm').click();
  await page.getByRole('button', {name: '编写方法计划'}).click();
  await expect(design).toHaveValue(f.canvas.experiment);
  assert.equal(await choiceValue(page.getByLabel('观察时序声明', {exact: true})), '');
  assert.equal(history(f).total, 0);
});

test('UX-05 a mismatched plan receipt keeps the draft and retries the same request', async () => {
  const f = await scene(); await fillPlan();
  f.mismatch = 'saveIdeaPlan';
  await page.getByTestId('artifact-idea-plan-save').evaluate(button => {button.click(); button.click();});
  await expect(page.getByRole('alert')).toContainText('回执');
  await expect(page.getByTestId('artifact-inspector-refresh')).toBeDisabled();
  await expect(page.getByLabel('实验设计', {exact: true})).toHaveValue(ideaPlanBodyFixture().design);
  await enter('artifact-idea-plan-save'); await receiptVersion(1);
  const saves = calls.filter(call => call.method === 'saveIdeaPlan');
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[0].input, saves[1].input);
  assert.equal(history(f).total, 1);
});

test('UX-01 an untouched or reverted revision exits immediately, a freeze note requires its own decision', async () => {
  const f = fixture(); f.save(ideaPlanBodyFixture()); await scene(f);
  const before = changes(f);
  for (const revert of [false, true]) {
    await enter('artifact-idea-plan-revise');
    if (revert) {
      const field = page.getByLabel('计划修订原因', {exact: true});
      await field.fill('Temporary change'); await field.clear();
    }
    await expect(page.getByTestId('artifact-inspector-refresh')).toBeEnabled();
    await enter('artifact-idea-plan-discard');
    await expect(page.getByTestId('artifact-idea-plan-revise')).toBeVisible();
    await expect(page.getByTestId('artifact-draft-discard-panel')).toHaveCount(0);
  }
  const review = page.getByLabel('计划冻结审核说明', {exact: true});
  await review.fill('Retain the review');
  await expect(page.getByTestId('artifact-idea-plan-revise')).toBeDisabled();
  await page.evaluate(() => window.setWritable(false));
  await expect(review).toHaveValue('Retain the review');
  await expect(review).toHaveAttribute('readonly', '');
  await expect(page.getByTestId('artifact-idea-plan-freeze')).toHaveCount(0);
  await page.evaluate(() => window.setWritable(true));
  const discard = page.getByRole('button', {name: '放弃冻结审核修改'});
  await discard.click();
  await expect(page.getByTestId('artifact-draft-discard-message')).toContainText('冻结审核说明');
  await page.getByTestId('artifact-draft-discard-cancel').click();
  await expect(discard).toBeFocused();
  await expect(review).toHaveValue('Retain the review');
  await discard.press('Enter');
  await page.getByTestId('artifact-draft-discard-confirm').click();
  await expect(review).toHaveValue('');
  await expect(page.getByTestId('artifact-inspector-refresh')).toBeEnabled();
  assert.equal(changes(f), before);
});

for (const activation of ['click', 'Enter']) {
  test(`UX-01 ${activation} must preserve the plan revision until discard is confirmed`, async () => {
    const f = fixture(), original = f.save(ideaPlanBodyFixture());
    await scene(f);
    await enter('artifact-idea-plan-revise');
    const field = name => page.getByLabel(name, {exact: true});
    const sample = field('样本量与功效'), timing = field('观察时序声明');
    const parameters = field('计算参数（每行名称=值）'), reason = field('计划修订原因');
    const snapshot = async () => ({sample: await choiceValue(sample), timing: await choiceValue(timing),
      parameters: await parameters.count() ? await parameters.inputValue() : null, reason: await reason.inputValue()});
    await chooseOption(sample, 'calculated');
    await parameters.fill('alpha=0.05\npower=0.8');
    await chooseOption(timing, 'after_data');
    await reason.fill('Keep observed data');
    const draft = await snapshot(), before = changes(f);
    assert.deepEqual(draft, {sample: 'calculated', timing: 'after_data', parameters: 'alpha=0.05\npower=0.8', reason: 'Keep observed data'});
    const discard = page.getByTestId('artifact-idea-plan-discard');
    const cancel = page.getByTestId('artifact-draft-discard-cancel');
    await discard.focus();
    await page.keyboard.press('Escape');
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(cancel).toHaveCount(0);
    assert.deepEqual(await snapshot(), draft);

    if (activation === 'Enter') await discard.press('Enter');
    else await discard.click();
    await expect(cancel).toHaveText('继续编辑');
    await expect(cancel).toBeFocused();
    await expect(page.getByTestId('artifact-draft-discard-message')).toContainText(/方法计划.*版本 1/u);
    await page.keyboard.press('Escape');
    await expect(discard).toBeFocused();
    assert.equal(changes(f), before);
    assert.equal(history(f).items[0].versionHash, original.versionHash);
    assert.deepEqual(await snapshot(), draft);
    const restored = {sample: 'not_calculated', timing: 'before_data', parameters: null, reason: ''};
    await discard.click();
    await page.getByTestId('artifact-draft-discard-confirm').click();
    await enter('artifact-idea-plan-revise');
    assert.deepEqual(await snapshot(), restored);
    assert.equal(changes(f), before);
    assert.equal(history(f).items[0].versionHash, original.versionHash);
  });
}

test('proposal prefill keeps the declaration and save with the human reviewer', async () => {
  const f = await scene();
  const body = {...ideaPlanBodyFixture(), analysisPlan: 'Include all retained observations and report the interval.'};
  const proposal = await f.propose(body, 'Draft analysis using a preregistered threshold.');
  await enter('artifact-proposal-load');
  await expect(page.getByTestId('artifact-proposal-item')).toContainText(proposal.snapshot.request.rationale);
  await enter('artifact-proposal-fill');
  await expect(page.getByLabel('分析计划', {exact: true})).toHaveValue(body.analysisPlan);
  await expect.poll(() => choiceValue(page.getByLabel('观察时序声明', {exact: true}))).toBe('');
  await expect(page.getByTestId('artifact-inspector-refresh')).toBeDisabled();
  assert.equal(history(f).total, 0);
  await enter('artifact-idea-plan-save');
  assert.equal(calls.some(call => call.method === 'saveIdeaPlan'), false);
  await chooseOption(page.getByLabel('观察时序声明', {exact: true}), 'before_data');
  await enter('artifact-idea-plan-save'); await receiptVersion(1);
  const saved = history(f).items[0];
  assert.equal(saved.version.actor.id, `window:${windowId}`);
  assert.deepEqual(saved.version.request.body, body);
  assert.equal(saved.freeze, null);
  const reloaded = f.repository.proposals.get({projectId: f.project.id, proposalId: proposal.snapshot.id});
  assert.equal(reloaded.freshness, 'stale');
  assert.equal(reloaded.status, 'pending');
});

test('proposal recheck refuses stale material and keeps rejection attributable to the window', async () => {
  const f = await scene();
  const proposal = await f.propose(ideaPlanBodyFixture(), 'Use every declared observation.');
  await enter('artifact-proposal-load');
  await expect(page.getByTestId('artifact-proposal-fill')).toBeEnabled();
  f.save(ideaPlanBodyFixture());
  await enter('artifact-proposal-fill');
  await expect(page.getByTestId('artifact-proposal-item')).toContainText('来源已变化');
  await expect(page.getByTestId('artifact-proposal-fill')).toBeDisabled();
  await expect(page.getByLabel('分析计划', {exact: true})).not.toHaveValue(ideaPlanBodyFixture().analysisPlan);
  await enter('artifact-proposal-reject-open');
  await page.getByLabel('拒绝提案理由').fill('已按新版本完成方法审核。');
  f.defer = 'rejectResearchProposal';
  await enter('artifact-proposal-reject');
  await expect(page.getByTestId('artifact-inspector-close')).toBeDisabled();
  f.finish();
  await expect(page.getByTestId('artifact-proposal-item')).toContainText('已拒绝');
  const rejected = f.repository.proposals.get({projectId: f.project.id, proposalId: proposal.snapshot.id});
  assert.equal(rejected.rejection.actor.id, `window:${windowId}`);
  assert.equal(rejected.rejection.request.reason, '已按新版本完成方法审核。');
  assert.equal(history(f).total, 1);
});

test('keyboard plan editing locks real drawer, preserves lost save/freeze replies and invalidates exact human review versions', async () => {
  const f = await scene();
  assert.deepEqual(calls.map(call => call.method), ['inspectArtifact']);
  const gate = f.repository.readGateReviewContext({projectId: f.project.id, expectedStage: 'ideation', artifactId: f.artifactId});
  await fillPlan();
  assert.equal(await page.getByTestId('artifact-inspector-refresh').isDisabled(), true);
  await page.keyboard.press('Escape'); await page.getByTestId('artifact-draft-discard-panel').waitFor();
  await page.getByTestId('artifact-draft-discard-cancel').click();
  await page.getByTestId('artifact-draft-discard-panel').waitFor({state:'detached'});
  await expect(page.getByTestId('artifact-inspector')).toBeVisible();
  f.loseReply = 'saveIdeaPlan';
  await enter('artifact-idea-plan-save');
  await page.getByRole('alert').filter({hasText: '连接中断'}).waitFor();
  const saved = history(f).items[0], saveChanges = changes(f);
  assert.equal(saved.version.actor.id, `window:${windowId}`);
  assert.deepEqual(saved.version.request.body, ideaPlanBodyFixture());
  await enter('artifact-idea-plan-save'); await receiptVersion(1);
  assert.equal(changes(f), saveChanges);
  const saves = calls.filter(call => call.method === 'saveIdeaPlan');
  assert.deepEqual(saves[0].input, saves[1].input);
  assert.throws(() => f.repository.assertArtifactReview({projectId: f.project.id, expectedStage: 'ideation',
    expectedArtifactVersions: gate.artifactLinks.map(link => ({artifactId: link.artifactId, version: link.expectedVersion}))}),
  /research_artifact_review_changed/u);
  await page.getByLabel('计划冻结审核说明', {exact: true}).fill('Reviewed all predictions and explicit uncalculated power.');
  f.loseReply = 'freezeIdeaPlan'; await enter('artifact-idea-plan-freeze');
  await page.getByRole('alert').filter({hasText: '连接中断'}).waitFor();
  const frozenChanges = changes(f);
  await enter('artifact-idea-plan-freeze');
  await expect(page.getByTestId('artifact-idea-plan-receipt').first()).toContainText('已冻结');
  assert.equal(changes(f), frozenChanges);
  const freezes = calls.filter(call => call.method === 'freezeIdeaPlan');
  assert.deepEqual(freezes[0].input, freezes[1].input);
  assert.equal(history(f).items[0].freeze.actor.id, `window:${windowId}`);
  await enter('artifact-idea-plan-revise');
  await page.getByLabel('分析计划', {exact: true}).fill('An explicitly revised method');
  await page.getByLabel('计划修订原因', {exact: true}).fill('Before observing new data');
  f.defer = 'saveIdeaPlan';
  await enter('artifact-idea-plan-save');
  await expect(page.getByTestId('artifact-idea-plan-save')).toBeDisabled();
  await expect(page.getByLabel('分析计划', {exact: true})).toBeDisabled();
  await expect(page.getByTestId('artifact-inspector-close')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('artifact-inspector')).toBeVisible();
  assert.equal(history(f).total, 2);
  assert.deepEqual(history(f).items[1].version, saved.version);
  f.finish(); delete f.defer; await receiptVersion(2);
  await page.keyboard.press('Escape'); await expect(page.getByTestId('artifact-inspector')).toHaveCount(0);
});

test('post-observation revision retains negative evidence, audited power and unchanged frozen predictions; reverting timing is refused', async () => {
  const f = fixture(), first = f.save(ideaPlanBodyFixture());
  api.withResearchHumanContext({capability: 'research.ideaPlans.freeze', projectId: f.project.id, windowId},
    () => f.repository.ideaPlans.freeze({projectId: f.project.id, artifactId: f.artifactId, versionId: first.version.id,
      expectedHash: first.versionHash, requestId: 'freeze-direct', reviewNote: 'Frozen expectations'}));
  f.repository.knowledge.upsertFromSource({id: 'negative', projectId: f.project.id, sourceType: 'file', sourceId: 'negative.txt',
    title: 'Synthetic contradictory observation', content: 'Observed increase +2 ms',
    chunks: [{content: 'Observed increase +2 ms', locator: 'line:1'}], embeddingPolicy: 'none'});
  const evidence = f.repository.evidence.capture({projectId: f.project.id, chunkId: 'negative:chunk:0'});
  await scene(f); await enter('artifact-idea-plan-revise');
  await chooseOption(page.getByLabel('观察时序声明', {exact: true}), 'after_data');
  await page.getByLabel('已观察证据 ID（逗号分隔）', {exact: true}).fill(evidence.id);
  await chooseOption(page.getByLabel('样本量与功效', {exact: true}), 'calculated');
  await page.getByLabel('样本量计算方法', {exact: true}).fill('Recorded synthetic calculation only');
  await page.getByLabel('计算参数（每行名称=值）', {exact: true}).fill('alpha=0.05\npower=0.8');
  await page.getByLabel('已审核样本量', {exact: true}).fill('20');
  await page.getByLabel('功效计算证据 ID（逗号分隔）', {exact: true}).fill(evidence.id);
  await page.getByLabel('功效计算审核说明', {exact: true}).fill('Human reviewed assumptions of synthetic formula');
  await page.getByLabel('计划修订原因', {exact: true}).fill('Preserve contradictory observation and amend the analysis');
  await enter('artifact-idea-plan-save'); await receiptVersion(2);
  const second = history(f).items[0];
  assert.deepEqual(second.version.request.body.sampleSize.parameters, {alpha: '0.05', power: '0.8'});
  assert.deepEqual(second.version.request.body.metrics, first.version.request.body.metrics);
  await page.getByTestId('artifact-tab-verification').click();
  await expect(page.getByRole('region',{name:'工件证据来源'}).getByText('Synthetic contradictory observation', {exact: false})).toBeVisible();
  await page.getByTestId('artifact-tab-content').click();
  await page.getByRole('button',{name:'方法计划',exact:true}).click();
  await enter('artifact-idea-plan-revise');
  await chooseOption(page.getByLabel('观察时序声明', {exact: true}), 'before_data');
  await page.getByLabel('计划修订原因', {exact: true}).fill('Attempt to erase observation timing');
  await enter('artifact-idea-plan-save');
  await page.getByRole('alert').filter({hasText: '不能改为观察数据前'}).waitFor();
  assert.equal(history(f).total, 2);
  await enter('artifact-idea-plan-discard');
  await page.getByTestId('artifact-draft-discard-confirm').click();
  await expect(page.getByTestId('artifact-inspector-refresh')).toBeEnabled();
  assert.deepEqual(history(f).items[0].version, second.version);
});

test('paged exact history survives disk restart and archive; old scope cannot display a late history response', async () => {
  const f = fixture(); let latest = null;
  for (let i = 0; i < 12; i++) latest = f.save({...ideaPlanBodyFixture(), analysisPlan: `Explicit method ${i + 1}`}, latest, `version-${i + 1}`);
  const database = join(directory, 'history.sqlite'); await f.db.backup(database);
  const disk = new Database(database); disk.pragma('foreign_keys=ON');
  try {
    api.applyResearchDatabaseSchema(disk);
    const repository = new api.ResearchRepository(disk, f.tasks), before = disk.prepare('SELECT total_changes()').pluck().get();
    assert.deepEqual(repository.ideaPlans.history({projectId: f.project.id, artifactId: f.artifactId, offset: 10, limit: 10}).items,
      history(f).items.slice(10));
    assert.equal(disk.prepare('SELECT total_changes()').pluck().get(), before);
  } finally {disk.close();}
  f.db.prepare("UPDATE research_projects SET status='archived' WHERE id=?").run(f.project.id);
  await scene(f);
  assert.equal(await page.getByTestId('artifact-idea-plan-revise').count(), 0);
  await enter('artifact-idea-plan-history');
  await expect(page.getByTestId('artifact-idea-plan-history-select')).toHaveCount(10);
  await page.getByRole('button', {name: '下一页计划', exact: true}).click();
  await expect(page.getByTestId('artifact-idea-plan-history-select')).toHaveCount(2);
  await page.getByTestId('artifact-idea-plan-history-select').last().focus(); await page.keyboard.press('Enter');
  await expect(page.getByTestId('artifact-idea-plan-history-receipt')).toContainText('历史版本');
  assert.equal(calls.filter(call => call.method === 'getIdeaPlan').at(-1).input.expectedHash, history(f).items.at(-1).versionHash);
  f.defer = 'getIdeaPlanHistory';
  await page.getByRole('button', {name: '上一页计划', exact: true}).click();
  await page.getByText('正在读取计划历史…', {exact: true}).waitFor();
  const other = fixture(); await scene(other); f.finish(); delete f.defer;
  await expect(page.getByTestId('artifact-idea-plan-form')).toBeVisible();
  assert.equal(await page.getByTestId('artifact-idea-plan-history-list').count(), 0);
});

test('real narrow drawer in light/dark and reduced motion preserves focus, visible controls and unclipped shadows', async () => {
  const f = await scene();
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(650, 900));
  await page.emulateMedia({reducedMotion: 'reduce'}); await fillPlan();
  const auditSource = await readFile(resolve('scripts/ui-audit/clip-audit.js'), 'utf8'), audits = [];
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), theme);
    await page.getByLabel('可证伪条件', {exact: true}).focus();
    await page.getByLabel('可证伪条件', {exact: true}).scrollIntoViewIfNeeded();
    await expect(page.getByLabel('可证伪条件', {exact: true})).toBeFocused();
    assert.equal(await page.getByLabel('可证伪条件', {exact: true}).evaluate(element => getComputedStyle(element).outlineStyle), 'solid');
    const runAudit = async state => {
      const result = await page.evaluate(`(${auditSource})({root:'body',viewport:true})`);
      audits.push({theme, state, ...result});
      await writeFile(join(artifacts, 'audits.json'), JSON.stringify(audits, null, 2));
      assert.equal(result.cut, 0);
      const panelPath = await artifactPanelAuditPath(page);
      assert.equal(result.hidden, 3);
      assert.deepEqual(result.issues.map(issue => [issue.el, issue.kind, issue.side, issue.level, issue.gap, issue.why]).sort(),
        ['bottom', 'right', 'top'].map(side => [panelPath, 'box-shadow', side, 'hidden', 0, 'overflow:hidden']).sort());
    };
    await runAudit('editing');
    await page.getByTestId('artifact-idea-plan-save').hover(); await runAudit('hover');
    const summary = page.locator('[data-reading-key="raw-snapshot-summary"]');
    await summary.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('[data-reading-key="raw-snapshot"] pre')).toBeVisible();
    await runAudit('expanded');
    await summary.focus(); await page.keyboard.press('Enter');
    assert.equal(await page.getByTestId('artifact-inspector-panel').evaluate(element => element.scrollWidth > element.clientWidth), false);
    await page.getByLabel('可证伪条件', {exact: true}).scrollIntoViewIfNeeded();
    await page.getByLabel('可证伪条件', {exact: true}).focus();
    await page.screenshot({path: join(artifacts, `${theme}-plan.png`)});
  }
  await writeFile(join(artifacts, 'audits.json'), JSON.stringify(audits, null, 2));
  assert.equal(history(f).total, 0);
});
