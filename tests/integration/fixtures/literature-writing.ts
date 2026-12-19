import assert from 'node:assert/strict';
import {BaseChatModel} from '@langchain/core/language_models/chat_models';
import {AIMessage} from '@langchain/core/messages';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import type {Database} from 'better-sqlite3';
import type {CapabilityRegistry} from '../../../src/main/kernel/capability-registry';
import {createRunModelConfig} from '../../../src/main/plugins/agent/run-execution-snapshot';
import {createWritingTools} from '../../../src/main/plugins/agent/writing-tools';
import type {ResearchEmbeddingService} from '../../../src/main/plugins/research/embedding-service';
import {withResearchWorker} from '../../../src/main/plugins/research/execution/worker-context';
import type {ResearchRepository} from '../../../src/main/plugins/research/repository';
import {createResearchRoleExecutor} from '../../../src/main/plugins/research/role-executor';
import {createResearchRoleTools} from '../../../src/main/plugins/research/role-tools';
import {ScholarlyRelationsRepository} from '../../../src/main/plugins/research/scholarly-relations-repository';
import {ScientificQueryOrchestrator} from '../../../src/main/plugins/research/scientific-query-orchestrator';
import {ScientificRetrievalRouter} from '../../../src/main/plugins/research/scientific-retrieval-router';
import {StageHandoff} from '../../../src/main/plugins/research/stage-handoff';
import {ResearchTaskFactsService} from '../../../src/main/plugins/research/task-facts';
import {researchWritingContextCapabilities, registerResearchWritingContextCapabilities} from '../../../src/main/plugins/research/writing-context-capabilities';
import {WritingContextService} from '../../../src/main/plugins/research/writing-context-service';
import {RunUsageLedger} from '../../../src/main/services/deep-agent/run-usage-ledger';
import {withResearchHumanContext} from '../../../src/main/services/research-human-context';
import {researchStageOutputSchema} from '../../../src/shared/schemas/research-runs';
import {writingContextResultSchema} from '../../../src/shared/schemas/research-writing-context';

const wikiOnly = 'Navigation-only hypothesis: 777 ms is not a reported value.';
const sections = [
  {role: 'problem', heading: '1 Introduction', cue: 'investigate sensor calibration',
    text: 'We investigate sensor calibration for a small optical test fixture.'},
  {role: 'method', heading: '2 Methods', cue: 'uses a fixed optical calibration target',
    text: 'Our method uses a fixed optical calibration target and a registered sampling schedule.'},
  {role: 'results', heading: '3 Results', cue: 'The observed latency was',
    text: 'The observed latency was 42 ms under fixed sampling.'},
  {role: 'limitations', heading: '4 Limitations', cue: 'We did not evaluate irregular sampling',
    text: 'We did not evaluate irregular sampling or other optical environments.'}
] as const;
const roles = ['problem', 'contribution', 'method', 'experimental_setup', 'results', 'limitations'] as const;
const sectionTitle = 'Sensor calibration and latency';

export async function makePaper(marker: string): Promise<Buffer> {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, section] of sections.entries()) {
    const page = pdf.addPage([612, 792]);
    if (index === 0) page.drawText('Controlled optical fixture', {x: 32, y: 752, size: 16, font});
    page.drawText(section.heading, {x: 32, y: 716, size: 14, font});
    [section.text, `The original study labels this reading ${marker}.`,
      'The observations refer to the same synthetic measuring fixture.',
      'The paper preserves the laboratory setting for interpretation.',
      'The recorded measurements use a fixed optical calibration target.',
      'Readers should check the reported observations against the original.'
    ].forEach((line, i) => page.drawText(line, {x: 32, y: 684 - i * 14, size: 10, font}));
  }
  return Buffer.from(await pdf.save({useObjectStreams: false}));
}

// The model stub receives only the original blocks sent by the real Paper Card worker.
export function extractPaperCard(blocks: {text: string; source: {chunkId: string}}[]) {
  return {sections: roles.map(role => {
    const section = sections.find(item => item.role === role);
    if (!section) return {role, body: 'unknown', chunkIds: []};
    const block = blocks.find(item => item.text.includes(section.cue));
    assert.ok(block, `original PDF lost ${role}`);
    return {role, chunkIds: [block.source.chunkId],
      body: role === 'results' ? `Sensor calibration and latency. ${wikiOnly}` : section.text};
  })};
}

const modelId = 'fixture-model';
const outputShell = {title: 'Optical study', markdown: '', claims: [], sections: [], verdict: 'uncertain' as const};
const unknownExperiment = {method: 'unknown', dataset: 'unknown', metric: 'unknown', value: 'unknown' as const,
  unit: 'unknown', baseline: 'unknown', conditions: 'unknown', finding: 'unknown' as const};

export async function exerciseWriting(input: Parameters<typeof writeUsingPublishedWiki>[0],
  request: Parameters<typeof writeUsingPublishedWiki>[1]) {
  // Acquisition and Wiki compilation already ran in the real background
  // worker. For this positive path, hold incidental recompiles while the
  // writer uses that published snapshot. Only scheduling is controlled; real
  // search, verification, capture and human Wiki save still execute. Separate
  // negative tests change a source before save and require refusal.
  await input.repo.wiki.idle();
  const wake = input.repo.wiki.wake;
  input.repo.wiki.wake = () => {};
  try { return await writeUsingPublishedWiki(input, request); }
  finally {
    input.repo.wiki.wake = wake;
    input.repo.wiki.wake();
  }
}

async function writeUsingPublishedWiki({root, db, agentDb, repo, project, embeddings, registry}: {
  root: string; db: Database; agentDb: Database; repo: ResearchRepository; project: {id: string};
  embeddings: ResearchEmbeddingService; registry: CapabilityRegistry;
}, {documentId}: {documentId: string}) {
  const projectId = project.id, runs = repo.runs, tasks = repo.tasks;
  const request = {projectId, sectionTitle, sectionGoal: 'Describe the observed latency, fixed optical calibration, and limitations for irregular sampling.',
    documentIds: [documentId]};
  const signal = new AbortController().signal;
  const router = new ScientificRetrievalRouter(repo, embeddings, {library: root, index: null},
    new ScholarlyRelationsRepository(db, repo));
  const query = new ScientificQueryOrchestrator(router, embeddings);
  const lookup = new WritingContextService(repo, {query: (input, signal) => query.search(input, signal),
    assertCurrent: (round, signal, memo) => router.assertCurrent(round, signal, memo),
    configIdentity: () => ({knowledge: null, retrieval: embeddings.selectedIdentity(null)})}, db);
  const capabilityContext = {pluginId: 'fulltext-writing-fixture', capabilities: registry};
  for (const item of researchWritingContextCapabilities) registry.declare(capabilityContext.pluginId, item);
  registerResearchWritingContextCapabilities(capabilityContext as unknown as Parameters<typeof registerResearchWritingContextCapabilities>[0], lookup);

  function stage(stage: 'reading' | 'writing') {
    // Position a disposable project at the two edges under test; upstream artifacts and
    // the writing output below still use real stage runs, worker leases and approval.
    db.prepare('UPDATE research_projects SET current_stage=? WHERE id=?').run(stage, projectId);
    db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage=?").run(projectId, stage);
    const queued = withResearchHumanContext({capability: 'research.workflow.startRun', projectId, windowId: 41},
      () => runs.begin({projectId, expectedStage: stage, instruction: request.sectionGoal, requestId: `paper-to-${stage}`}));
    const binding = tasks.requireExecution('stage', queued.id, projectId).nodeBinding;
    assert.equal(binding.kind, 'dag');
    const node = tasks.graph.get(binding.nodeId, projectId);
    const lease = tasks.graph.claim({nodeId: node.id, projectId, workerId: 'fixture-writer',
      expectedRevision: node.revision, ttlMs: 60000, concurrency: 1});
    assert.ok(lease);
    const worker = <T>(work: () => T): T => withResearchWorker(lease, work);
    return {worker, run: worker(() => runs.markRunning(queued.id, projectId, {providerId: 'fixture-provider', modelId}))};
  }
  const reading = stage('reading');
  const [anchorId] = reading.worker(() => runs.complete(reading.run.id, projectId,
    {...outputShell, markdown: 'Approved reading orientation; check the study itself for any reported result.'})).outputArtifactIds;
  repo.transitionWorkflow({projectId, expectedStage: 'reading', action: 'complete'});
  repo.transitionWorkflow({projectId, expectedStage: 'reading', action: 'approve', expectedArtifactVersions: [
    {artifactId: anchorId, version: repo.inspectArtifact({projectId, artifactId: anchorId, expectedVersion: null}).snapshot.version}
  ]});
  const {run, worker} = stage('writing'), context = runs.getContext(run.id), handoff = new StageHandoff(run, context);
  const tools = worker(() => createResearchRoleTools({run, context, repository: repo, capabilities: registry, handoff, signal}));

  let outputTool: string, steps = 0, observed: ReturnType<typeof writingContextResultSchema.parse> | undefined;
  const completion = (name: string, args: Record<string, unknown>) => ({generations: [{text: '', message: new AIMessage({
    content: '', tool_calls: [{name, args, id: `step-${steps}`, type: 'tool_call'}],
    usage_metadata: {input_tokens: 20, output_tokens: 12, total_tokens: 32}
  })}]});
  class PaperWriter extends BaseChatModel {
    _llmType() {return 'paper-writing-fixture';}
    bindTools(tools: {name?: string; function?: {name: string}}[]) {
      const output = tools.map(tool => tool.function?.name ?? tool.name).find(name => name && !run.toolNames.includes(name));
      assert.ok(output);
      outputTool = output;
      return this;
    }
    async _generate(messages: Parameters<BaseChatModel['_generate']>[0]) {
      assert.ok(++steps <= 8, 'bounded writing tool loop');
      const prompt = messages.filter(message => message.type === 'human')
        .map(message => JSON.parse(String(message.content))).find(value => Array.isArray(value.requiredReads));
      assert.ok(prompt);
      const [required] = prompt.requiredReads;
      assert.equal(required.tool, 'read_artifact');
      const results = (name: string) => messages.filter(message => message.type === 'tool' && message.name === name);
      const pages = results(required.tool).map(message => JSON.parse(String(message.content)));
      const offset = pages.length ? pages.at(-1).nextOffset : 0;
      if (offset !== null) return completion(required.tool, {artifactId: required.artifactId, offset, limit: 8000});
      const prepared = results('prepare_writing_context');
      if (!prepared.length) return completion('prepare_writing_context', {artifactId: required.artifactId,
        sectionTitle, sectionGoal: request.sectionGoal, documentIds: request.documentIds});
      observed = writingContextResultSchema.parse(JSON.parse(String(prepared[0].content)));
      const result = observed.originalPassages?.find(passage => /The observed latency was \d+ ms under fixed sampling\./u.test(passage.excerpt));
      const limit = observed.originalPassages?.find(passage => /We did not evaluate irregular sampling[^.]*\./u.test(passage.excerpt));
      assert.ok(result && limit, 'the writer has both original measurement and its limitation in actual tool messages');
      const expected = [{evidenceId: result.evidenceId,
        quote: result.excerpt.match(/The observed latency was \d+ ms under fixed sampling\./u)![0]},
        {evidenceId: limit.evidenceId, quote: limit.excerpt.match(/We did not evaluate irregular sampling[^.]*\./u)![0]}];
      const verified = results('inspect_evidence_source').map(message => JSON.parse(String(message.content)));
      const next = expected[verified.length];
      if (next) return completion('inspect_evidence_source', {...next, offset: 0, limit: 4000});
      for (const [index, source] of verified.entries()) {
        assert.equal(source.referenceStatus, 'recorded');
        assert.equal(source.excerptPage.reference.evidenceId, expected[index].evidenceId);
        assert.equal(source.excerptPage.reference.quote, expected[index].quote);
      }
      const statement = verified.map(source => source.excerptPage.reference.quote).join(' ');
      return completion(outputTool, {...outputShell, markdown: statement, sections: [{title: sectionTitle, claimIndexes: [0]}],
        claims: [{subjectType: 'paragraph', content: statement, status: 'supported', experiment: unknownExperiment,
          evidenceIds: [...new Set(verified.map(source => source.excerptPage.reference.evidenceId))]}]});
    }
  }

  const executor = createResearchRoleExecutor({async createDefaultModelHandle() {
    return {providerId: 'fixture-provider', modelId, langChainHandle: {model: new PaperWriter({maxRetries: 0})}};
  }} as unknown as Parameters<typeof createResearchRoleExecutor>[0], new RunUsageLedger(agentDb));
  const prepared = await executor.prepare({kind: 'app_default'}, createRunModelConfig({contextWindowTokens: 100000, maxOutputTokens: 10000}));
  const taskFacts = new ResearchTaskFactsService(repo);
  const result = await worker(() => prepared.execute({run, context, handoff, tools, signal,
    loadTaskContext: () => ({task: tasks.get(run.taskId!, projectId), facts: taskFacts.get({taskId: run.taskId!, projectId})})}));
  assert.ok(observed, 'the model must see the preparation, not only the fixture host');
  const output = researchStageOutputSchema.parse(result.output);
  const completed = await worker(async () => {
    const verify = await handoff.revalidateWriting(output, signal);
    verify();
    return runs.complete(run.id, projectId, output, handoff);
  });
  const [artifactId] = completed.outputArtifactIds;
  const receipt = JSON.parse(db.prepare('SELECT excerpt FROM research_provenance WHERE locator=?').pluck().get(observed.contextId) as string);
  const evidence = observed.originalEvidenceIds.map(id => repo.evidence.inspectEvidence(id, projectId));
  const claims = repo.evidence.listClaims({projectId, artifactId});
  const manuscript = repo.manuscripts.getManuscript(artifactId);
  const inspect = createWritingTools({projectId, signal, capabilities: registry}).find(tool => tool.name === 'research_inspect_writing')!;
  // Publishing the draft can trigger legitimate Wiki recompilation. Observe
  // that state before the deliberate human edit so the test accounts for it
  // without exempting source, configuration, number, or unit changes.
  await repo.wiki.idle();
  const grounding = (await inspect.invoke({check: 'grounding', artifactId, contextId: observed.contextId})).data;
  const priorImpact = (await inspect.invoke({check: 'impact', artifactId, contextId: observed.contextId})).data;
  const currentHint = observed.wikiNavigation?.hints.find(hint => hint.excerpt.includes(wikiOnly));
  assert.ok(currentHint, 'the current compiled Wiki summary must reach the writer as a hint');
  const page = await repo.wiki.readCurrent(projectId, currentHint.pageId, signal);
  const revised = withResearchHumanContext({capability: 'research.wiki.save', projectId, windowId: 41}, () =>
    repo.wiki.save({projectId, pageId: page.page.id, expectedRevision: page.page.revision,
      expectedBasisDigest: page.basisDigest, section: {id: 'revision-check', title: 'Reader note', body: 'Wiki readers rechecked the summary.',
        evidenceIds: [], claimIds: [], links: []}}, 'human'));
  await assert.rejects(lookup.replayPrepared({...request, artifactId: anchorId}, observed.contextId, signal),
    /research_writing_wiki_context_stale/u);
  const impact = (await inspect.invoke({check: 'impact', artifactId, contextId: observed.contextId})).data;
  return {anchorId, run: completed, observed, receipt, evidence, claims, manuscript, grounding, priorImpact, impact,
    revision: {pageId: page.page.id, consumed: currentHint.revision, before: page.page.revision, after: revised.page.revision}};
}
