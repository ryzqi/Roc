import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {BaseChatModel} from '@langchain/core/language_models/chat_models';
import {AIMessage} from '@langchain/core/messages';
import {createScientificReviewFixture} from './fixtures/scientific-review.mjs';
import {captureResearchArtifactVersions, createResearchFixture, createResearchTestRoleTools,
  figureRequest, loadResearchTestApi, researchSearchPlanFixture, unknownExperiment, withResearchTestWorker} from './fixtures/research-test-kit.mjs';

let api;
before(async () => {api = await loadResearchTestApi();});
after(() => api?.dispose());

const model = {providerId: 'fixture-provider', modelId: 'fixture-model'};
const plain = (title, markdown = title) => ({title, markdown, claims: [], sections: [], verdict: 'ready'});
const ids = values => [...values].sort();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function begin(f, stage, requestId = stage) {
  return api.withResearchHumanContext({
    capability: 'research.workflow.startRun', projectId: f.project.id, windowId: 29
  }, () => f.repository.runs.begin({projectId: f.project.id, expectedStage: stage,
    instruction: `Follow the approved engineering materials for ${stage}.`, requestId}));
}

function worker(f, run, call) {
  return withResearchTestWorker(api, f.repository, run.id, f.project.id, call);
}

function start(f, queued) {
  return worker(f, queued, id => f.repository.runs.markRunning(id, f.project.id, model));
}

function assertFrozen(f, run, inputIds) {
  const context = f.repository.runs.getContext(run.id);
  assert.deepEqual(ids(run.inputArtifactIds), ids(inputIds), run.stage);
  assert.deepEqual(ids(context.inputs.map(input => input.artifact.id)), ids(inputIds), run.stage);
  assert.deepEqual(ids(context.inputVersions.filter(version => version.kind === 'artifact').map(version => version.id)), ids(inputIds), run.stage);
  assert.deepEqual(ids(run.executionSnapshot.frozenInputs.versions.filter(version => version.kind === 'artifact').map(version => version.id)),
    ids(inputIds), run.stage);
  f.repository.runs.assertInputsCurrent(run);
  return context;
}

function role(f, run, context, capabilities = {invoke: name => assert.fail(`Unexpected capability: ${name}`)}) {
  const handoff = new api.StageHandoff(run, context);
  const signal = new AbortController().signal;
  const tools = createResearchTestRoleTools(api, {run, context, handoff, repository: f.repository, signal, capabilities});
  assert.deepEqual(ids(tools.map(tool => tool.name)), ids(run.toolNames));
  const tool = name => {
    const found = tools.find(candidate => candidate.name === name);
    assert.ok(found, `Missing ${run.role} tool ${name}`);
    return found;
  };
  return {handoff, signal, tools, tool};
}

async function readArtifact(role, artifactId) {
  let offset = 0, text = '';
  do {
    const page = await role.tool('read_artifact').invoke({artifactId, offset, limit: 8000});
    assert.equal(page.artifactId, artifactId);
    text += page.content;
    offset = page.nextOffset;
  } while (offset !== null);
  return JSON.parse(text);
}

function settle(f, run, output, handoff) {
  return worker(f, run, id => f.repository.runs.complete(id, f.project.id, output, handoff));
}

function approve(f, expectedStage, extra = {}) {
  const {repository, project} = f;
  repository.transitionWorkflow({projectId: project.id, expectedStage, action: 'complete'});
  return repository.transitionWorkflow({projectId: project.id, expectedStage, action: 'approve',
    expectedArtifactVersions: captureResearchArtifactVersions(repository, project.id), ...extra});
}

// Simulate rows from older/manual imports and unfinished work in a disposable DB.
// All live stage productions and accepted transitions below use the real repository.
function decoy(f, stage, kind, {attach = false, status = 'approved'} = {}) {
  const id = `history-${randomUUID()}`, {id: projectId, updatedAt} = f.project;
  f.db.prepare(`INSERT INTO research_artifacts
    (id, project_id,stage,kind,title,path,status,created_at,updated_at) VALUES (?,?,?,?,?,NULL,?,?,?)`)
    .run(id, projectId, stage, kind, 'Unrelated material', status, updatedAt, updatedAt);
  if (attach) {
    const previous = f.repository.getWorkflow(projectId).stages.find(value => value.stage === stage).artifactIds;
    f.db.prepare('UPDATE research_stage_states SET artifact_ids_json=? WHERE project_id=? AND stage=?')
      .run(JSON.stringify([...previous, id]), projectId, stage);
  }
  return id;
}

function detach(f, stage, artifactId) {
  const current = f.repository.getWorkflow(f.project.id).stages.find(value => value.stage === stage);
  f.db.prepare('UPDATE research_stage_states SET artifact_ids_json=? WHERE project_id=? AND stage=?')
    .run(JSON.stringify(current.artifactIds.filter(id => id !== artifactId)), f.project.id, stage);
}

function completion(name, args, index) {
  return {generations: [{text: '', message: new AIMessage({content: '', tool_calls: [
    {name, args, type: 'tool_call', id: `step-${index}`}
  ], usage_metadata: {input_tokens: 5, output_tokens: 3, total_tokens: 8}})}]};
}

test('approved direct artifacts flow through ordinary stage roles and a real model-facing read loop', async () => {
  const f = createResearchFixture(api, 'discovery');
  const gate = api.createResearchHumanGate({repository: f.repository});
  const projectId = f.project.id;
  try {
    f.repository.runs.terminate(f.run.id, projectId, 'cancelled', 'fixture_replaced');
    const unrelated = decoy(f, 'writing', 'manuscript');
    const discovery = start(f, begin(f, 'discovery'));
    const discover = role(f, discovery, assertFrozen(f, discovery, []));
    assert.deepEqual(discover.handoff.pending(), []);
    assert.ok(!discover.tools.some(tool => tool.name === 'search_literature'));
    const searchPlan = researchSearchPlanFixture(discovery.instruction);
    const [searchId] = settle(f, discovery, {...plain('Search scope'), searchPlan}, discover.handoff).outputArtifactIds;
    await gate.complete({projectId, expectedStage: 'discovery', action: 'complete'});
    await gate.approve({projectId, expectedStage: 'discovery', action: 'approve',
      expectedArtifactVersions: captureResearchArtifactVersions(f.repository, projectId),
      expectedSearchPlanHash: api.searchPlanApprovalHash(projectId, searchId,
        f.repository.runs.getArtifactContent(projectId, searchId).output)});
    const oldSearch = decoy(f, 'discovery', 'search_strategy');
    const retrieval = start(f, begin(f, 'retrieval'));
    const retrieve = role(f, retrieval, assertFrozen(f, retrieval, [searchId]));
    assert.ok(retrieve.tools.some(tool => tool.name === 'search_literature'));
    assert.deepEqual((await readArtifact(retrieve, searchId)).output.searchPlan, searchPlan);
    await assert.rejects(readArtifact(retrieve, oldSearch), /research_artifact_not_in_run_inputs/u);

    const marker = randomUUID();
    const [corpusId] = settle(f, retrieval, plain('Retrieved corpus', `${'Frozen source notes. '.repeat(90)}\nCorpus proof: ${marker}`),
      retrieve.handoff).outputArtifactIds;
    approve(f, 'retrieval');
    const wrongKind = decoy(f, 'retrieval', 'reading_notes', {attach: true});
    const draftCorpus = decoy(f, 'retrieval', 'source_corpus', {attach: true, status: 'draft'});
    assert.throws(() => begin(f, 'reading'), /research_stage_input_not_approved/u);
    detach(f, 'retrieval', draftCorpus);
    const reading = start(f, begin(f, 'reading'));
    const context = assertFrozen(f, reading, [corpusId]);
    const reader = role(f, reading, context);
    for (const id of [unrelated, searchId, wrongKind, draftCorpus]) {
      await assert.rejects(readArtifact(reader, id), /research_artifact_not_in_run_inputs/u);
    }
    const updateTitle = (id, title) => f.db.prepare('UPDATE research_artifacts SET title=? WHERE id=?').run(title, id);
    updateTitle(unrelated, 'Unrelated change at the same clock');
    f.repository.runs.assertInputsCurrent(reading);
    updateTitle(corpusId, 'Changed selected corpus at the same clock');
    assert.throws(() => f.repository.runs.assertInputsCurrent(reading), /research_stage_inputs_stale/u);
    updateTitle(corpusId, 'Retrieved corpus');
    const changedSelection = decoy(f, 'retrieval', 'source_corpus', {attach: true});
    assert.throws(() => f.repository.runs.assertInputsCurrent(reading), /research_stage_inputs_stale/u);
    detach(f, 'retrieval', changedSelection);
    f.repository.runs.assertInputsCurrent(reading);

    // This model has no reference to the marker or artifact ID. It can only get
    // the former from returned ToolMessages and the latter from requiredReads.
    let outputTool, requests = 0, corrected = false, reads = 0;
    class ReadingModel extends BaseChatModel {
      _llmType() {return 'source-corpus-consumer-fixture';}
      bindTools(tools) {
        outputTool = tools.map(tool => tool.function?.name ?? tool.name).find(name => !reading.toolNames.includes(name));
        assert.ok(outputTool);
        return this;
      }
      async _generate(messages) {
        assert.ok(++requests < 15, 'bounded reading loop');
        const input = messages.filter(message => message.type === 'human')
          .map(message => JSON.parse(message.content)).find(value => Array.isArray(value.requiredReads));
        assert.ok(input);
        const [required] = input.requiredReads;
        assert.equal(required.tool, 'read_artifact');
        if (requests === 1) return completion(outputTool, plain('Premature output'), requests);
        const observed = messages.filter(message => message.type === 'tool');
        corrected ||= observed.some(message => /research_stage_inputs_unread/u.test(String(message.content)));
        assert.equal(corrected, true);
        const resultPages = observed.filter(message => message.name === required.tool && message.status !== 'error')
          .map(message => JSON.parse(message.content));
        const offset = resultPages.length === 0 ? 0 : resultPages.at(-1).nextOffset;
        if (offset !== null) {
          reads++;
          return completion(required.tool, {artifactId: required.artifactId, offset, limit: 512}, requests);
        }
        const material = JSON.parse(resultPages.map(page => page.content).join(''));
        const proof = /Corpus proof: ([\w-]+)$/u.exec(material.output.markdown)?.[1];
        assert.ok(proof);
        return completion(outputTool, plain('Evidence-linked reading', `Read source corpus proof: ${proof}`), requests);
      }
    }
    const executor = api.createResearchRoleExecutor({async createDefaultModelHandle() {
      return {...model, langChainHandle: {model: new ReadingModel({maxRetries: 0})}};
    }}, new api.RunUsageLedger(f.agentDb));
    const prepared = await executor.prepare({kind: 'app_default'}, api.createRunModelConfig({contextWindowTokens: 200000, maxOutputTokens: 12000}));
    const result = await worker(f, reading, () => prepared.execute({run: reading, context, ...reader,
      loadTaskContext: () => ({task: f.tasks.get(reading.taskId, projectId),
        facts: new api.ResearchTaskFactsService(f.repository).get({taskId: reading.taskId, projectId})})}));
    assert.ok(reads > 1);
    assert.equal(result.output.markdown, `Read source corpus proof: ${marker}`);
    const saved = settle(f, reading, result.output, reader.handoff);
    const [notesId] = saved.outputArtifactIds;
    assert.deepEqual(saved.handoff.reads.map(read => read.artifactId), [corpusId]);
    approve(f, 'reading');
    const ideation = start(f, begin(f, 'ideation'));
    const thinker = role(f, ideation, assertFrozen(f, ideation, [notesId]));
    const note = (await readArtifact(thinker, notesId)).output.markdown;
    const texts = {problem: 'Interpret the source snippet', hypothesis: 'A read is required', novelty: 'Engineering fixture',
      supportingEvidence: note, counterevidence: 'None assumed', experiment: 'Inspect the corpus handoff', risks: 'Not a scientific conclusion'};
    const [ideaId] = settle(f, ideation, {...plain('Bound idea'), ideaCanvas: {
      ...texts, priority: 'medium', rationale: 'Engineering relevance',
      fields: Object.entries(texts).map(([key, content]) => ({key, content, status: 'pending', evidenceIds: []}))
    }}, thinker.handoff).outputArtifactIds;
    approve(f, 'ideation');
    const planning = start(f, begin(f, 'planning'));
    const planner = role(f, planning, assertFrozen(f, planning, [ideaId]));
    const idea = (await readArtifact(planner, ideaId)).ideaCanvas;
    assert.equal(idea.supportingEvidence, note);
    const [planId] = settle(f, planning, plain('Method plan', idea.supportingEvidence), planner.handoff).outputArtifactIds;
    approve(f, 'planning');
    const experiment = start(f, begin(f, 'experiment'));
    const experimenter = role(f, experiment, assertFrozen(f, experiment, [planId]));
    assert.ok(experimenter.tools.some(tool => tool.name === 'start_experiment'));
    assert.equal((await readArtifact(experimenter, planId)).output.markdown, note);
  } finally {await f.close();}
});

// A managed figure receipt stands in for a previously rendered approved figure.
// Native rendering and file verification are measured separately by the P0 suite.
function acceptedFigure(f, storage, trace) {
  const {repository, db, project} = f;
  const original = repository.getWorkflow(project.id).currentStage;
  const request = figureRequest(project.id, null);
  const digest = 'a'.repeat(64);
  return db.transaction(() => {
    db.prepare("UPDATE research_projects SET current_stage='figure' WHERE id=?").run(project.id);
    db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='figure'").run(project.id);
    const pending = repository.figureRuns.create(request, project.workspacePath, project.workspacePath, storage);
    const outputFiles = ['figure.png', 'figure.svg', 'figure.pdf'].map(path => ({path, size: 20, sha256: digest}));
    const traceFile = {path: 'figure-data.json', size: Buffer.byteLength(trace), sha256: sha256(trace)};
    const files = [...outputFiles, traceFile].map(file => ({...file, area: 'output'}));
    repository.figureRuns.start(project.id, pending.id, {engine: 'vega-lite', vegaVersion: 'fixture', vegaLiteVersion: 'fixture',
      renderer: '@napi-rs/canvas', rendererVersion: 'fixture', pipelineVersion: 'fixture', nodeVersion: process.version,
      platform: process.platform, arch: process.arch, hash: digest}, [], digest);
    repository.figureRuns.finish(project.id, pending.id, {status: 'completed', files, exitCode: 0, error: null});
    const accepted = repository.figures.publish(project.id, pending.id, null, {
      files: outputFiles, widthPixels: 216, heightPixels: 144, widthPoints: 216, heightPoints: 144, pageCount: 1,
      rendererHash: digest, options: request.figure
    }, digest);
    db.prepare("UPDATE research_artifacts SET status='approved' WHERE id=?").run(accepted.artifactId);
    db.prepare("UPDATE research_stage_states SET status='completed',gate_approved=1 WHERE project_id=? AND stage='figure'").run(project.id);
    db.prepare('UPDATE research_projects SET current_stage=? WHERE id=?').run(original, project.id);
    return accepted;
  })();
}

async function readAll(bound) {
  const materials = new Map(), samples = new Map(), chunks = new Map();
  for (let steps = 0;; steps++) {
    const [read] = bound.handoff.pending();
    if (read === undefined) return {materials, samples};
    assert.ok(steps < 30, 'bounded handoff');
    const {tool, ...args} = read;
    const page = await bound.tool(tool).invoke(args);
    assert.equal(page.artifactId, args.artifactId);
    if (tool === 'read_production_input_file') {
      assert.equal(page.binary, false);
      samples.set(args.artifactId, page.content);
      continue;
    }
    const text = (chunks.get(args.artifactId) ?? '') + page.content;
    chunks.set(args.artifactId, text);
    if (page.nextOffset === null) materials.set(args.artifactId, JSON.parse(text));
  }
}

test('revision and export consume only the current manuscript, panel, and relevant production inputs', async () => {
  const f = createScientificReviewFixture(api, {sourceText: 'A qualified result with retained uncertainty.'});
  const {repository, project} = f;
  const projectId = project.id;
  const storage = await mkdtemp(join(tmpdir(), 'roc-handoff-figure-'));
  const trace = JSON.stringify({marks: [{items: [{numericFields: {verifiedMean: 7}}]}]});
  const production = new api.ResearchProductionInputService(repository, {}, {
    verify: async (id, figureId) => repository.figures.get(id, figureId),
    async read(request) {
      assert.equal(request.area, 'output');
      assert.equal(request.path, 'figure-data.json');
      const run = repository.figureRuns.get(request.projectId, request.runId);
      const file = run.files.find(item => item.area === request.area && item.path === request.path);
      const bytes = await readFile(join(repository.figureRuns.root(request.projectId, request.runId), file.area, file.path));
      assert.equal(file.sha256, sha256(bytes));
      assert.equal(file.size, bytes.length);
      return {file, content: bytes.toString('utf8'), encoding: 'utf8'};
    }
  }, {});
  const capabilities = {invoke(name, request) {
    if (name === 'research.artifacts.inspectProduction') return production.inspect(request.projectId, request.artifactId);
    assert.equal(name, 'research.artifacts.readProductionFile');
    return production.read(request);
  }};
  try {
    f.complete();
    repository.transitionWorkflow({projectId, expectedStage: 'review', action: 'approve', reviewDecision: 'revise',
      expectedArtifactVersions: captureResearchArtifactVersions(repository, projectId)});
    const previous = repository.reviews.get(projectId);
    const figure = acceptedFigure(f, storage, trace);
    const outputDir = join(repository.figureRuns.root(projectId, figure.runId), 'output');
    await mkdir(outputDir, {recursive: true});
    await writeFile(join(outputDir, 'figure-data.json'), trace);
    const oldExperiment = decoy(f, 'experiment', 'experiment_run');
    const unrelated = decoy(f, 'reading', 'reading_notes');
    const olderReport = decoy(f, 'review', 'review_report', {attach: true});

    const revise = start(f, begin(f, 'revision'));
    const approvedFigure = figure.artifactId;
    const expectedRevision = [f.artifactId, ...previous.reportArtifactIds, approvedFigure];
    const reviser = role(f, revise, assertFrozen(f, revise, expectedRevision), capabilities);
    assert.deepEqual(ids(reviser.handoff.pending().map(read => read.artifactId)), ids(expectedRevision));
    for (const id of [oldExperiment, unrelated, olderReport]) {
      await assert.rejects(readArtifact(reviser, id), /research_artifact_not_in_run_inputs/u);
    }
    const {materials: prior, samples: revisionSamples} = await readAll(reviser);
    assert.equal(revisionSamples.get(approvedFigure), trace);
    assert.equal(prior.get(f.artifactId).output, null);
    assert.deepEqual(prior.get(f.artifactId).claims.map(claim => claim.id), f.claims.map(claim => claim.id));
    const action = previous.reportArtifactIds.map(id => prior.get(id).output?.scientificReview?.findings?.[0]?.action)
      .find(value => typeof value === 'string');
    assert.ok(action);
    assert.ok(JSON.stringify(prior.get(approvedFigure)).includes(figure.runId));

    const originalContent = prior.get(f.artifactId).claims[0].content;
    const mean = JSON.parse(revisionSamples.get(approvedFigure)).marks[0].items[0].numericFields.verifiedMean;
    const revisedText = `${originalContent} ${action} The fixture figure records ${mean}.`;
    const revision = settle(f, revise, {...plain('Revised manuscript', action),
      claims: [{subjectType: 'paragraph', content: revisedText, status: 'supported',
        evidenceIds: [f.evidence.id], experiment: {...unknownExperiment}}],
      sections: [{title: 'Results', claimIndexes: [0]}]}, reviser.handoff);
    const [manuscriptId] = revision.outputArtifactIds;
    assert.equal(revision.handoff.productionMaterials[0].status, 'result_text_observed');
    assert.equal(revision.handoff.productionMaterials[0].file.sha256, sha256(trace));
    const revisedClaim = repository.evidence.listClaims({projectId, artifactId: manuscriptId})[0];
    const relation = repository.evidence.relations.forArtifact(manuscriptId, projectId)[0];
    repository.evidence.relations.review({projectId, relationId: relation.id, expectedVersion: relation.version,
      expectedClaimVersion: revisedClaim.version, expectedSourceDigest: relation.sourceDigest,
      decision: 'confirm', note: 'Synthetic reviewer confirms the retained evidence.'}, {kind: 'user', id: 'window:29'});
    const revised = approve(f, 'revision');
    assert.equal(revised.currentStage, 'review');
    assert.equal(repository.reviews.get(projectId).manuscriptArtifactId, manuscriptId);

    f.parent = begin(f, 'review', 'review-round-2');
    const reviewInputIds = [manuscriptId, approvedFigure];
    const parentContext = assertFrozen(f, f.parent, reviewInputIds);
    assert.deepEqual(parentContext.scientificInput.claims.map(claim => claim.id), [revisedClaim.id]);
    assert.deepEqual(parentContext.reviewReports, []);
    f.children = repository.runs.createReviewChildren(f.parent.id, projectId);
    f.bindReviewDependencies();
    f.input = parentContext.scientificInput;
    const completed = [];
    for (const queued of f.children) {
      const child = start(f, queued);
      const context = assertFrozen(f, child, reviewInputIds);
      const reviewer = role(f, child, context, capabilities);
      assert.equal(context.scientificInput.manuscript.artifactId, manuscriptId);
      assert.deepEqual(context.reviewReports, []);
      assert.ok(!reviewer.tools.some(tool => tool.name === 'read_review_report'));
      await assert.rejects(readArtifact(reviewer, f.artifactId), /research_artifact_not_in_run_inputs/u);
      const {materials: material, samples} = await readAll(reviewer);
      assert.equal(samples.get(approvedFigure), trace);
      assert.equal(material.get(manuscriptId).claims[0].content, revisedText);
      const generated = f.output(child);
      const scientificReview = generated.kind === 'reviewer'
        ? {...generated, findings: [], noFindingsRationale: 'Revision addresses the scope limitation observed in the frozen manuscript.'}
        : generated;
      completed.push(settle(f, child, {...plain(child.role), scientificReview}, reviewer.handoff));
    }
    assert.deepEqual(ids(completed.map(child => child.role)), ['evidence-reviewer', 'methods-reviewer', 'writing-reviewer']);

    const parent = start(f, f.parent);
    worker(f, parent, id => repository.runs.setReviewReports(id, projectId, completed));
    const synthesizer = role(f, parent, assertFrozen(f, parent, reviewInputIds), capabilities);
    const {materials: currentReports} = await readAll(synthesizer);
    assert.deepEqual(ids(currentReports.keys()), ids(completed.flatMap(child => child.outputArtifactIds)));
    const synthesis = [...currentReports.values()].map(report => report.output.markdown).join('; ');
    settle(f, parent, plain('Current panel', synthesis), synthesizer.handoff);
    repository.transitionWorkflow({projectId, expectedStage: 'review', action: 'complete'});

    // Current tool scope does not erase the earlier panel's recorded findings.
    assert.throws(() => repository.scientificReviews.requireFindingDispositions(projectId, manuscriptId), /findings_unhandled/u);
    const issues = repository.scientificReviews.reportsForManuscript(projectId, manuscriptId)
      .filter(report => report.output.kind === 'reviewer').flatMap(report => report.output.findings.map(finding => ({report, finding})));
    assert.ok(issues.length > 0);
    assert.ok(issues.every(({report}) => previous.reportArtifactIds.includes(report.artifactId)));
    const review = repository.responseMatrix.inspect({projectId, artifactId: manuscriptId, expectedHash: null});
    api.withResearchHumanContext({capability: 'research.responseMatrix.save', projectId, windowId: 29}, () =>
      repository.responseMatrix.save({projectId, artifactId: manuscriptId, requestId: 'record-inherited-findings', parent: null,
        expectedArtifactVersion: review.report.artifactVersion, rationale: 'Preserve limitations from the earlier panel.',
        rows: issues.map(({report, finding}) => ({commentId: `${report.artifactId}:${finding.id}`, reviewer: report.producer.role,
          comment: finding.observation, status: 'declined', response: 'The limitation remains recorded in this engineering result.',
          finding: {artifactId: report.artifactId, reportHash: report.reportHash, findingId: finding.id, reverification: null},
          locations: [], evidenceIds: finding.references.map(reference => reference.evidenceId)}))}));
    repository.transitionWorkflow({projectId, expectedStage: 'review', action: 'approve', reviewDecision: 'accept',
      expectedArtifactVersions: captureResearchArtifactVersions(repository, projectId)});

    const current = repository.reviews.get(projectId);
    assert.equal(current.status, 'accepted');
    assert.equal(current.revisionRound, 1);
    assert.equal(current.manuscriptArtifactId, manuscriptId);
    assert.ok(current.reportArtifactIds.every(id => !previous.reportArtifactIds.includes(id)));
    const output = start(f, begin(f, 'export'));
    const exportInputs = [manuscriptId, ...current.reportArtifactIds, approvedFigure];
    const exporter = role(f, output, assertFrozen(f, output, exportInputs), capabilities);
    for (const id of [...previous.reportArtifactIds, f.artifactId, olderReport, unrelated, oldExperiment]) {
      await assert.rejects(readArtifact(exporter, id), /research_artifact_not_in_run_inputs/u);
    }
    const {materials: selected, samples: exportSamples} = await readAll(exporter);
    assert.equal(exportSamples.get(approvedFigure), trace);
    assert.equal(selected.get(manuscriptId).claims[0].content, revisedText);
    assert.ok(JSON.stringify(selected.get(approvedFigure)).includes(figure.runId));
    assert.ok(exporter.tools.some(tool => tool.name === 'prepare_export'));
  } finally {
    await production.shutdown();
    await f.close();
    await rm(storage, {recursive: true, force: true});
  }
});
