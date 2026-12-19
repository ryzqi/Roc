import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BaseChatModel} from '@langchain/core/language_models/chat_models';
import {AIMessage} from '@langchain/core/messages';
import {createResearchFixture, loadResearchTestApi, withResearchTestWorker, unknownExperiment}
  from './fixtures/research-test-kit.mjs';

const api = await loadResearchTestApi();
after(() => api.dispose());
const digest = value => createHash('sha256').update(value).digest('hex');
const makeFile = (area, path, bytes) => ({area, path, size: Buffer.byteLength(bytes), sha256: digest(bytes)});
const summary = {artifactId: 'artifact', content: 'verified run summary', totalChars: 'verified run summary'.length};
const specimen = kind => new api.StageHandoff({stage: 'writing'}, {
  inputs: [{artifact: {id: summary.artifactId, stage: kind === 'figure' ? 'figure' : 'experiment', kind}}],
  handoffInputIds: [summary.artifactId]
});
const scope = {artifactId: summary.artifactId};
const output = {title: 'Observed test results', markdown: 'Documented the bounded source sample.', claims: [], sections: [], verdict: 'ready'};

test('summary, input script, log, arbitrary preview, tiny excerpt, and changed identity cannot satisfy result reading', () => {
  const handoff = specimen('experiment_run');
  const bytes = '   '.repeat(3000) + 'metric,value\nmean,-2.75\n';
  const real = makeFile('output', 'metrics.csv', bytes);
  const log = makeFile('log', 'stdout.txt', 'This is not a result file.');
  const config = makeFile('input', 'config.json', '{}');
  const binary = makeFile('output', 'figure.png', 'synthetic binary contents');
  handoff.observe('inspect_production_input', 0, summary);
  assert.throws(() => handoff.receipt(output), /research_stage_inputs_unread/);
  assert.deepEqual(handoff.bindProductionFiles(summary.artifactId, [log, config, binary, real]), {
    status: 'bounded_result_text_required', candidates: [real]
  });
  for (const [file, content] of [[log, 'This is not a result file.'], [config, '{}'], [binary, 'synthetic binary contents']]) {
    handoff.observeProductionFile(summary.artifactId, file, 0, {body: content, page: content});
  }
  assert.throws(() => handoff.observeProductionFile(summary.artifactId, {...real, sha256: 'f'.repeat(64)}, 0,
    {body: bytes, page: bytes.slice(0, 8000)}), /research_stage_inputs_stale/);
  handoff.observeProductionFile(summary.artifactId, real, 0, {body: bytes, page: bytes.slice(0, 8000)});
  assert.deepEqual(handoff.pending(), [{...scope, tool: 'read_production_input_file', area: 'output', path: real.path,
    offset: 9000, limit: 8000}]);
  handoff.observeProductionFile(summary.artifactId, real, 9000, {body: bytes, page: 'm'});
  assert.throws(() => handoff.receipt(output), /research_stage_inputs_unread/);
  handoff.observeProductionFile(summary.artifactId, real, 9000, {body: bytes, page: bytes.slice(9000)});
  assert.deepEqual(handoff.receipt(output).productionMaterials, [{...scope, status: 'result_text_observed', file: real,
    offset: 9000, chars: bytes.length - 9000, totalChars: bytes.length}]);
});

test('explicitly classify no records, nonpreviewable graphic or oversized output, and binary or blank candidates', () => {
  const noFiles = specimen('experiment_run');
  noFiles.bindProductionFiles(summary.artifactId, [makeFile('log', 'stdout.txt', 'No results published')]);
  noFiles.observe('inspect_production_input', 0, summary);
  assert.deepEqual(noFiles.receipt(output).productionMaterials, [{...scope, status: 'result_text_unavailable',
    reason: 'no_output_files'}]);
  const figure = specimen('figure');
  const rendered = makeFile('output', 'figure.png', 'mock rendered image');
  const trace = makeFile('output', 'figure-data.json', '{"marks":[{"items":[{"numericFields":{"latency":2.75}}]}]}');
  const plan = figure.bindProductionFiles(summary.artifactId, [rendered, trace]);
  assert.deepEqual(plan.candidates, [trace]);
  figure.observe('inspect_production_input', 0, summary);
  figure.observeProductionFile(summary.artifactId, rendered, 0, null);
  assert.throws(() => figure.receipt(output), /research_stage_inputs_unread/);
  figure.observeProductionFile(summary.artifactId, trace, 0, null);
  assert.deepEqual(figure.receipt(output).productionMaterials, [{...scope, status: 'result_text_unavailable',
    reason: 'candidate_previews_unavailable'}]);
  const oversized = specimen('figure');
  oversized.bindProductionFiles(summary.artifactId, [rendered, {...trace, size: 4 * 1024 * 1024 + 1}]);
  oversized.observe('inspect_production_input', 0, summary);
  assert.deepEqual(oversized.receipt(output).productionMaterials, [{...scope, status: 'result_text_unavailable',
    reason: 'no_previewable_result_file'}]);
  const blank = specimen('experiment_run'), blankFile = makeFile('output', 'metrics.txt', '\t  ');
  blank.bindProductionFiles(summary.artifactId, [blankFile]); blank.observe('inspect_production_input', 0, summary);
  blank.observeProductionFile(summary.artifactId, blankFile, 0, {body: '\t  ', page: '\t  '});
  assert.equal(blank.receipt(output).productionMaterials[0].reason, 'candidate_previews_unavailable');
});

test('real role transport corrects a summary-only submission and consumes verified experiment output before saving a draft', {timeout: 15000}, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-production-handoff-')));
  const workspace = join(root, 'workspace');
  await mkdir(workspace); await writeFile(join(workspace, 'fixture.mts'), 'export function run() {}');
  const f = createResearchFixture(api, 'experiment', workspace);
  const {repository, db, project} = f;
  const hash = 'a'.repeat(64), errors = [];
  const preparedEnvironment = {
    snapshot: {runtime: {kind: 'bundled-node'}, executable: process.execPath, prefix: '/usr', basePrefix: '/usr',
      version: process.version, platform: process.platform, architecture: process.arch, toolchainHash: hash, metadataHash: hash,
      packages: [], lockFiles: [], hash}, readablePaths: [], environment: {}, python: null,
    typescriptRuntime: {executable: process.execPath, runnerPath: '/fixture-runner.mts', packageRoots: [], packageEntries: {}}
  };
  const inspect = async () => preparedEnvironment;
  const body = 'metric,value,unit\nmean,-2.75,ms\n';
  const service = new api.ResearchExperimentService(repository, {inspect,
    async acquire() {return {prepared: await inspect(), verify: inspect, release() {}};}}, root,
    {error: (...args) => errors.push(args)}, async processRequest => {
      // No subprocess or external provider: fixture writes only its bounded declared result.
      await writeFile(join(JSON.parse(processRequest.input).outputDir, 'metrics.csv'), body);
      return {exitCode: 0, stdout: 'Synthetic experiment fixture', stderr: '',
        resourceUsage: {mode: 'monitored', sampleIntervalMs: 100, samples: 0, observedCpuTimeMs: null, peakResidentBytes: null},
        admission: {waitMs: 0, holdMs: 0}};
    });
  const production = new api.ResearchProductionInputService(repository, service, {}, {});
  try {
    const experiment = await service.start({projectId: project.id, ownerRunId: null, requestId: 'result',
      engine: 'typescript', runtime: {kind: 'bundled-node'}, sourceVersion: 1, sourcePath: 'fixture.mts',
      inputPaths: [], parameters: {}, timeoutMs: 1000, network: 'disabled', label: 'Synthetic negative mean'});
    const terminal = await service.wait(project.id, experiment.id);
    assert.equal(terminal.status, 'completed', terminal.error);
    assert.deepEqual(errors, []);
    const {artifactId} = await service.publish(project.id, experiment.id);
    const measured = await service.read({projectId: project.id, runId: experiment.id, area: 'output', path: 'metrics.csv'});
    repository.knowledge.upsertFromSource({id: 'measured-result-fixture', projectId: project.id, sourceType: 'file',
      sourceId: 'metrics.csv', title: 'Frozen fixture measurements', content: measured.content,
      chunks: [{content: measured.content, locator: 'block:0'}], embeddingPolicy: 'none'});
    const evidence = repository.evidence.capture({projectId: project.id, chunkId: 'measured-result-fixture:chunk:0'});
    repository.runs.terminate(f.run.id, project.id, 'failed', 'fixture_setup');
    // Seed the prior user approval for this test of downstream consumption.
    db.prepare("UPDATE research_artifacts SET status='approved' WHERE id=?").run(artifactId);
    db.prepare("UPDATE research_stage_states SET status='completed', gate_approved=1 WHERE project_id=? AND stage='experiment'").run(project.id);
    db.prepare("UPDATE research_projects SET current_stage='writing' WHERE id=?").run(project.id);
    db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='writing'").run(project.id);
    const queued = repository.runs.begin({projectId: project.id, expectedStage: 'writing',
      instruction: 'Read the bounded measured results. Distinguish a fixture from scientific validation.', requestId: 'write-with-result'});
    const worker = work => withResearchTestWorker(api, repository, queued.id, project.id, () => work());
    const run = worker(() => repository.runs.markRunning(queued.id, project.id, {providerId: 'fixture', modelId: 'fixture'}));
    const context = repository.runs.getContext(run.id), handoff = new api.StageHandoff(run, context);
    const signal = new AbortController().signal;
    const tools = worker(() => api.createResearchRoleTools({run, context, repository, handoff, signal,
      capabilities: {invoke(name, input) {
        if (name === 'research.artifacts.inspectProduction') return production.inspect(input.projectId, input.artifactId);
        if (name === 'research.artifacts.readProductionFile') return production.read(input);
        assert.fail(`unexpected capability: ${name}`);
      }}})).filter(tool => ['inspect_production_input', 'read_production_input_file'].includes(tool.name));
    const selected = 'The synthetic fixture recorded a mean of -2.75 ms; it is not population evidence.';
    const writeOutput = content => ({...output, claims: [{subjectType: 'paragraph', status: 'supported',
      experiment: {...unknownExperiment}, content, evidenceIds: [evidence.id]}],
      sections: [{title: 'Results', claimIndexes: [0]}]});
    let requests = 0, structuredTool;
    class Model extends BaseChatModel {
      _llmType() {return 'verified-production-handoff-fixture';}
      bindTools(definitions) {
        const selected = definitions.find(tool => !run.toolNames.includes(tool.function?.name ?? tool.name));
        structuredTool = selected.function?.name ?? selected.name;
        return this;
      }
      async _generate(messages) {
        requests++;
        const find = id => messages.find(message => message.tool_call_id === id);
        let call;
        if (requests === 1) call = {id: 'summary', name: 'inspect_production_input',
          args: {artifactId, section: 'summary', offset: 0, limit: 8000}};
        else if (requests === 2) {
          assert.match(String(find('summary')?.content), /metrics\.csv/);
          assert.doesNotMatch(String(find('summary')?.content), /-2\.75/);
          call = {id: 'premature', name: structuredTool, args: writeOutput('No verified result has been observed yet.')};
        } else if (requests === 3) {
          assert.match(String(find('premature')?.content), /research_stage_inputs_unread.*read_production_input_file.*metrics\.csv/s);
          call = {id: 'result-sample', name: 'read_production_input_file',
            args: {artifactId, area: 'output', path: 'metrics.csv', offset: 0, limit: 8000}};
        } else {
          assert.equal(requests, 4);
          assert.match(String(find('result-sample')?.content), /mean,-2\.75,ms/);
          call = {id: 'final', name: structuredTool, args: writeOutput(selected)};
        }
        return {generations: [{text: '', message: new AIMessage({content: '',
          tool_calls: [{...call, type: 'tool_call'}]})}]};
      }
    }
    const executor = await api.createResearchRoleExecutor({async createDefaultModelHandle() {
      return {providerId: 'fixture', modelId: 'fixture', langChainHandle: {model: new Model({maxRetries: 0})}};
    }}, new api.RunUsageLedger(f.agentDb)).prepare({kind: 'app_default'},
      api.createRunModelConfig({contextWindowTokens: 200000, maxOutputTokens: 16000}));
    const result = await worker(() => executor.execute({run, context, handoff, tools, signal,
      loadTaskContext: () => ({task: f.tasks.get(run.taskId, project.id),
        facts: new api.ResearchTaskFactsService(repository).get({taskId: run.taskId, projectId: project.id})})}));
    assert.equal(requests, 4);
    assert.equal(result.output.claims[0].content, selected);
    const saved = worker(() => repository.runs.complete(run.id, project.id, result.output, handoff));
    assert.equal(saved.status, 'completed');
    assert.deepEqual(saved.handoff.productionMaterials, [{artifactId, status: 'result_text_observed',
      file: makeFile('output', 'metrics.csv', body), offset: 0, chars: body.length, totalChars: body.length}]);
    assert.deepEqual(repository.runs.get(run.id, project.id).handoff.productionMaterials, saved.handoff.productionMaterials);
  } finally {
    await production.shutdown(); await service.shutdown(); await f.close(); await rm(root, {recursive: true, force: true});
  }
});
