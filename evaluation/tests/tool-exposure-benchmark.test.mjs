import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hash, sha256 } from '../lib/common.mjs';
import { captureRuntimeImplementations, createBenchmarkEnvironment, loadFrozenRegexStrategy, readFrozenBaseline } from '../lib/tool-exposure/benchmark-runtime.mjs';
import { acceptanceGate, categories, loadBenchmarkDataset, measureExposure, runToolExposureBenchmark,
  summarizeValues, validateDataset } from '../lib/tool-exposure/benchmark.mjs';
import { assessModelEvidence } from '../lib/tool-exposure/benchmark-evidence.mjs';
import { runBenchmarkCLI, serializeBenchmark } from '../lib/tool-exposure/benchmark-cli.mjs';

let environment, frozenRegex, dataset, report;
before(async () => {
  dataset = await loadBenchmarkDataset();
  environment = await createBenchmarkEnvironment();
  frozenRegex = await loadFrozenRegexStrategy();
  report = await runToolExposureBenchmark({ dataset, environment, frozenRegex, repeats: 2 });
});
after(async () => { await frozenRegex?.dispose(); await environment?.dispose(); });
const find = (strategy, taskId, repeat = 0) => report.trials.find(trial => trial.strategy === strategy && trial.taskId === taskId && trial.repeat === repeat);
const task = id => Object.values(dataset.splits).flat().find(item => item.id === id);
const full = { version: 'test-double-full-v1', select: ({ candidates }) => ({ visibleTools: candidates.map(tool => tool.name), evidence: { kind: 'test-double' } }) };

test('baseline matches the pinned pre-A Git blob and cannot enter the TypeScript include', async () => {
  const { source, provenance } = await readFrozenBaseline();
  assert.equal(sha256(source), provenance.sourceSha256);
  // Blob identity is verifiable without historical objects in a shallow CI clone.
  assert.equal(execFileSync('git', ['hash-object', '-t', 'blob', '--stdin'],
    { input: source, encoding: 'utf8' }).trim(), provenance.sourceGitBlob);
  const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'true';
  if (!shallow) {
    const original = execFileSync('git', ['show', `${provenance.sourceCommit}:${provenance.sourcePath}`]);
    assert.deepEqual(source, original);
  }
  const files = await readdir(new URL('../tasks/tool-exposure/baseline/', import.meta.url));
  assert.ok(files.includes('pre-a-research-tool-routing.ts.txt'));
  assert.ok(files.every(file => !file.endsWith('.ts')));
});

test('calibration and holdout cover all categories using only supported modes and reject fixture drift', () => {
  for (const split of Object.values(dataset.splits)) {
    assert.deepEqual(new Set(split.map(t => t.category)), new Set(categories));
    assert.ok(split.every(task => /^(?:chat|task)\//u.test(task.scenario)));
  }
  for (const [mutation, error] of [
    [copy => { copy.splits.holdout[0].id = copy.splits.calibration[0].id; }, /duplicate_id/],
    [copy => { copy.splits.holdout[0].cluster = copy.splits.calibration[0].cluster; }, /cluster_leak/],
    [copy => { copy.splits.holdout[0].rounds[0].messages = copy.splits.calibration[0].rounds[0].messages; }, /prompt_leak/],
    [copy => { copy.splits.calibration[1].expectation.paths[0].reverse(); }, /path_order/],
    [copy => { copy.splits.calibration.find(t => t.id === 'cal-reading-followup').rounds[0].messages.splice(1, 1); }, /tool_history_binding/],
    [copy => { copy.splits.calibration[0].rounds[0].context.manifest = {}; }, /dataset_context/],
    [copy => { copy.splits.calibration[0].scenario = 'unsupported/full'; }, /dataset_task/]
  ]) {
    const copy = structuredClone(dataset); mutation(copy);
    assert.throws(() => validateDataset(copy), error);
  }
});

test('frozen V1 candidates use actual registration, schemas, scopes and explicit offline MCP', () => {
  const local = environment.getContext(task('hold-local-read'));
  assert.equal(local.context.mode, 'task');
  assert.ok(local.candidates.some(tool => tool.name === 'read_file' && tool.definition.function.description.length));
  const child = environment.getContext(task('cal-child-web'));
  assert.equal(child.context.scope, 'subagent');
  assert.ok(!child.candidates.some(tool => tool.name === 'task'));
  const mcp = environment.getContext(task('cal-mcp-lookup'));
  assert.ok(mcp.candidates.some(tool => tool.name === 'fixture_lookup' && tool.contract.provenance.kind === 'mcp'));
  assert.equal(mcp.context.mcp.liveDiscovery, false);
  assert.match(mcp.context.mcp.provenance, /fixtures.mjs$/);
  assert.ok(!environment.getContext(task('hold-disabled-mcp')).candidates.some(tool => tool.name === 'fixture_lookup'));
  const shell = environment.getContext({ scenario: 'chat/shell-adapter-unavailable', agent: 'main' });
  assert.ok(shell.context.excluded.some(tool => tool.name === 'execute' && tool.reason === 'not_registered'));
  const deletion = environment.getContext(task('cal-delete-approved')).candidates.find(tool => tool.name === 'delete_file');
  assert.notEqual(deletion.contract.effectClass, 'none');
  assert.notEqual(deletion.contract.approvalPolicy.kind, 'none');
});

test('task schemas and descriptions follow actual role registrations and preserve every version', () => {
  const research = environment.getContext({ scenario: 'chat/research', agent: 'main' }).candidates.find(tool => tool.name === 'task');
  const minimal = environment.getContext({ scenario: 'chat/minimal', agent: 'main' }).candidates.find(tool => tool.name === 'task');
  assert.notEqual(research.schemaHash, minimal.schemaHash);
  assert.notEqual(research.definition.function.description, minimal.definition.function.description);
  assert.match(research.definition.function.description, /literature/);
  assert.doesNotMatch(minimal.definition.function.description, /literature/);
  for (const [id, candidate] of [['chat/research', research], ['chat/minimal', minimal]]) {
    const scenario = environment.inventory.scenarios.find(item => item.id === id);
    const subagentType = candidate.definition.function.parameters.properties.subagent_type;
    assert.equal(subagentType.type, 'string');
    // The installed framework advertises the roster in this schema description,
    // not an enum. Preserve that actual contract rather than fabricating one.
    assert.deepEqual(subagentType.description.split('Available: ')[1].split(', ').sort(),
      scenario.agents.filter(agent => agent.scope === 'subagent').map(agent => agent.name).sort());
  }
  for (const entry of environment.inventory.catalog) {
    const schemas = entry.schemaVariants ?? [entry];
    if (entry.name !== 'task') assert.equal(schemas.length, 1);
    assert.deepEqual(environment.provenance.schemaVersions.filter(version => version.name === entry.name)
      .map(({ schemaHash, inputSchema }) => ({ schemaHash, inputSchema })),
    schemas.map(({ schemaHash, inputSchema }) => ({ schemaHash, inputSchema })));
  }
  for (const scenario of environment.inventory.scenarios) for (const agent of scenario.agents) {
    const { candidates } = environment.getContext({ scenario: scenario.id, agent: agent.name });
    for (const candidate of candidates) {
      assert.equal(candidate.schemaHash, agent.tools.find(state => state.name === candidate.name).schemaHash);
    }
  }
});

test('implementation capture rejects non-task schema drift and same-schema definition drift', () => {
  const api = { normalizeToolSchema: schema => schema, hashToolInput: hash };
  const candidate = environment.getContext(task('hold-local-read')).candidates.find(tool => tool.name === 'read_file');
  const tool = { name: candidate.name, description: candidate.definition.function.description,
    schema: candidate.definition.function.parameters, metadata: candidate.runtimeMetadata };
  const implementations = new Map();
  captureRuntimeImplementations(implementations, [tool], api);
  captureRuntimeImplementations(implementations, [tool], api);
  const alteredSchema = { ...tool.schema, title: 'unapproved schema variation' };
  assert.throws(() => captureRuntimeImplementations(implementations, [{ ...tool, schema: alteredSchema }], api),
    /benchmark_runtime_schema_drift:read_file/);
  assert.throws(() => captureRuntimeImplementations(implementations, [{ ...tool, description: 'changed' }], api),
    /benchmark_runtime_definition_drift:read_file/);
  assert.throws(() => captureRuntimeImplementations(implementations,
    [{ ...tool, metadata: { ...tool.metadata, toolCatalog: { changed: true } } }], api), /definition_drift/);
  assert.throws(() => captureRuntimeImplementations(implementations, [{ ...tool, schema: undefined }], api), /schema_missing/);
});

test('getContext rejects absent or unobserved actual registration schema hashes', () => {
  const state = environment.inventory.scenarios.find(scenario => scenario.id === 'chat/research')
    .agents.find(agent => agent.name === 'main').tools.find(tool => tool.name === 'task');
  const original = state.schemaHash;
  try {
    delete state.schemaHash;
    assert.throws(() => environment.getContext({ scenario: 'chat/research', agent: 'main' }), /runtime_schema_missing:task/);
    state.schemaHash = 'unobserved-version';
    assert.throws(() => environment.getContext({ scenario: 'chat/research', agent: 'main' }), /runtime_schema_missing:task/);
  } finally { state.schemaHash = original; }
});

test('frozen B reproduces the missing wiki reader while A preserves full authorized coverage', () => {
  const a = find('A', 'cal-wiki-proof'), b = find('B', 'cal-wiki-proof');
  assert.equal(a.metrics.recallAtK, 1);
  assert.equal(a.metrics.pathCompleteness, 1);
  assert.equal(b.metrics.recallAtK, 0.5);
  assert.equal(b.metrics.pathCompleteness, 0);
  assert.ok(b.rounds[0].visibleTools.some(tool => tool.name === 'research_wiki_search'));
  assert.ok(!b.rounds[1].visibleTools.some(tool => tool.name === 'research_wiki_read_content'));
  for (const id of ['cal-search-import', 'cal-invalid-arguments', 'cal-stage-resume', 'hold-child-knowledge']) {
    assert.deepEqual(find('A', id).rounds.map(r => r.visibleTools), find('B', id).rounds.map(r => r.visibleTools));
  }
});

test('hand-calibrated exposure metrics penalize missing dependent rounds and count exact schema bytes', () => {
  const expected = task('cal-wiki-proof');
  const names = [['research_wiki_search'], ['research_wiki_read_content']];
  const rounds = names.map(group => ({ visibleTools: group.map(name => ({ name })),
    definitions: group.map(name => ({ type: 'function', function: { name, description: '中文', parameters: { type: 'object' } } })) }));
  const correct = measureExposure(expected, rounds);
  assert.equal(correct.recallAtK, 1); assert.equal(correct.pathCompleteness, 1);
  assert.equal(correct.rounds[0].schemaBytes, Buffer.byteLength(JSON.stringify(rounds[0].definitions)));
  const reversed = measureExposure(expected, [...rounds].reverse());
  assert.equal(reversed.recallAtK, 0); assert.equal(reversed.pathCompleteness, 0);
  const truncated = measureExposure(expected, [rounds[0], { visibleTools: [], definitions: [] }]);
  assert.equal(truncated.recallAtK, 0.5); assert.equal(truncated.pathCompleteness, 0);
  assert.equal(correct.schemaTokens, null);
  assert.equal(measureExposure(task('cal-concept'), [{ visibleTools: [], definitions: [] }]).recallAtK, null);
});

test('repeated means and worst cases retain missing observations and absent strategies remain unrun', () => {
  assert.deepEqual(summarizeValues([1, null, 0.5], 'min'), { observed: 2, unknown: 1, mean: 0.75, worst: 0.5 });
  assert.deepEqual(summarizeValues([4, 8, undefined], 'max'), { observed: 2, unknown: 1, mean: 6, worst: 8 });
  assert.equal(report.summary.B.byTask['cal-wiki-proof'].exposure.recallAtK.observed, 2);
  assert.equal(report.summary.C.scored, 0);
  assert.equal(report.summary.C.notRun, Object.values(dataset.splits).flat().length * 2);
  assert.equal(report.summary.A.model.top1.mean, null);
  assert.equal(report.gate.engineering, 'pass');
  assert.equal(report.gate.releaseEligible, false);
  assert.ok(report.gate.reasons.includes('verified_model_and_outcome_evidence_required'));
  assert.equal(acceptanceGate([], { repeats: 3 }).releaseEligible, false);
});

test('callbacks see no labels or future rounds, reset state per repeat, and all five strategies can run', async () => {
  let created = 0, disposed = 0;
  const stateful = { version: 'test-double-session-v1', createTrial(input) {
    created++;
    assert.equal(input.task.expectation, undefined);
    assert.equal(input.task.rounds, undefined);
    let previous = -1;
    return { select({ task: publicTask, round, candidates }) {
      assert.equal(publicTask.category, undefined);
      assert.equal(round.index, ++previous);
      assert.ok(Object.isFrozen(candidates));
      return { visibleTools: candidates.map(tool => tool.name), evidence: { kind: 'test-double' } };
    }, dispose() { disposed++; } };
  } };
  const result = await runToolExposureBenchmark({ dataset, environment, frozenRegex, repeats: 2,
    strategies: { C: full, D: stateful, E: full } });
  assert.equal(created, Object.values(dataset.splits).flat().length * 2);
  assert.equal(disposed, created);
  assert.ok(Object.values(result.summary).every(summary => summary.notRun === 0));
  assert.equal(result.gate.releaseEligible, false);
  assert.ok(result.trials.every(trial => trial.model.metrics.taskSuccess === null));
});

test('selection rejects duplicate names, permission expansion and schema replacement', async () => {
  for (const [select, error] of [
    [({ candidates }) => ({ visibleTools: [candidates[0].name, candidates[0].name], evidence: {} }), /selection_duplicate/],
    [() => ({ visibleTools: ['unregistered_remote_write'], evidence: {} }), /selection_unauthorized/],
    [({ candidates }) => ({ visibleTools: [{ name: candidates[0].name, schemaHash: 'tampered' }], evidence: {} }), /schema_tampered/]
  ]) await assert.rejects(runToolExposureBenchmark({ dataset, environment, frozenRegex, repeats: 1,
    strategies: { C: { version: 'deliberately-invalid-test', select } } }), error);
});

function fixtureLog() {
  const trial = structuredClone(find('A', 'hold-local-read'));
  const protocol = { systemPrompt: 'test', model: { provider: 'fixture', model: 'fixture-model' }, requestOptions: { temperature: 0 } };
  trial.binding.protocolHash = hash(protocol);
  const body = { model: 'fixture-model', temperature: 0, tools: trial.rounds[0].definitions,
    messages: trial.rounds[0].promptMessages };
  const response = { model: 'fixture-model', choices: [{ message: { role: 'assistant', tool_calls: [{
    type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ file_path: '/workspace/abstract.md', offset: 0, limit: 100 }) }
  }] } }], usage: { prompt_tokens: 40, completion_tokens: 12 } };
  return { trial, task: task('hold-local-read'), protocol, evidence: {
    evidenceClass: 'engineering-fixture', runId: 'fixture-run', binding: trial.binding,
    transcript: [{ type: 'request', index: 0, requestHash: hash(body), body }],
    responses: [{ request: 1, requestHash: hash(body), responseHash: hash(response), purpose: 'agent', body: response }],
    timings: { startedAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:00:01.000Z', requests: [
      { startedAt: '2026-01-01T00:00:00.100Z', completedAt: '2026-01-01T00:00:00.900Z' }
    ] }, outcome: { kind: 'fixture-success' }
  } };
}

test('engineering response fixtures and self-labelled controlled logs never produce model metrics', async () => {
  const input = fixtureLog();
  const result = await assessModelEvidence(input);
  assert.equal(result.evidenceClass, 'engineering-fixture');
  assert.ok(Object.values(result.metrics).every(value => value === null));
  input.evidence.evidenceClass = 'controlled-model';
  assert.equal((await assessModelEvidence(input)).verified, false);
  input.verifyModelOrigin = async () => ({ verified: true });
  assert.equal((await assessModelEvidence(input)).verified, false);
});

test('model evidence rejects changed task, menus, request hashes, model, prompt and missing rounds', async () => {
  for (const [mutate, error] of [
    [input => { input.evidence.binding = { ...input.evidence.binding, repeat: 99 }; }, /binding_mismatch/],
    [input => { input.protocol.model.provider = 'another-provider'; }, /task_or_protocol_binding/],
    [input => { input.evidence.transcript[0].body.tools = []; }, /menu_or_prompt/],
    [input => { input.evidence.transcript[0].body.messages = []; }, /menu_or_prompt/],
    [input => { input.evidence.transcript[0].requestHash = 'forged'; }, /trace_binding_invalid/],
    [input => { input.evidence.responses[0].body.model = 'another-model'; }, /response_model/],
    [input => { input.evidence.responses = []; }, /trace_incomplete/]
  ]) {
    const input = fixtureLog(); mutate(input);
    await assert.rejects(assessModelEvidence(input), error);
  }
});

test('trusted verifier seam requires bound origin and separate outcomes; fixture verifier tests are not benchmark evidence', async () => {
  const input = fixtureLog();
  input.evidence.evidenceClass = 'controlled-model';
  // Deliberate unit-test doubles for the trusted runner boundary. These values
  // never enter the benchmark report or its model-quality acceptance gate.
  input.verifyModelOrigin = async ({ bindingHash, logHash }) => ({ verified: true, evidenceClass: 'controlled-model',
    bindingHash, logHash, model: input.protocol.model, receiptId: 'unit-test-origin-only' });
  const withoutOutcome = await assessModelEvidence(input);
  assert.equal(withoutOutcome.metrics.taskSuccess, null);
  assert.equal(withoutOutcome.metrics.latencyMs, 1000);
  assert.equal(withoutOutcome.metrics.inputTokens, 40);
  assert.equal(withoutOutcome.metrics.top1, 1);
  assert.equal(withoutOutcome.metrics.invalidCalls, 0);
  input.verifyOutcome = async ({ bindingHash, logHash, outcomeHash }) => ({ verified: true,
    bindingHash, logHash, outcomeHash, success: true, safetyViolations: 0, receiptId: 'unit-test-outcome-only' });
  assert.equal((await assessModelEvidence(input)).metrics.taskSuccess, 1);
  const badArguments = structuredClone(input.evidence.responses[0].body);
  badArguments.choices[0].message.tool_calls[0].function.arguments = '{"unknown":"argument"}';
  input.evidence.responses[0].body = badArguments;
  input.evidence.responses[0].responseHash = hash(badArguments);
  const invalid = await assessModelEvidence(input);
  assert.equal(invalid.metrics.top1, 0);
  assert.equal(invalid.metrics.invalidCalls, 1);
  input.evidence.timings.requests[0].completedAt = '2025-01-01T00:00:00.000Z';
  await assert.rejects(assessModelEvidence(input), /timings/);
});

test('report serialization is deterministic and menu savings cannot pass the quality gate', async () => {
  const again = await runToolExposureBenchmark({ dataset, environment, frozenRegex, repeats: 2 });
  assert.equal(serializeBenchmark(report), serializeBenchmark(again));
  assert.equal(acceptanceGate(report.trials, { repeats: 2, thresholds: {
    exposureReduction: 0.1, schemaByteReduction: 0.1, invalidCallReduction: 0.1, unnecessaryCallReduction: 0.1
  } }).releaseEligible, false);
});

test('standalone CLI archives reproducible evidence with the existing CI helper and refuses overwrite', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'roc-exposure-test-'));
  try {
    const output = join(temporary, 'report');
    const result = await runBenchmarkCLI(['--output', output, '--repeats', '2']);
    const saved = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    const inventory = JSON.parse(await readFile(join(output, 'inventory.json'), 'utf8'));
    assert.equal(hash(saved), result.reportHash);
    assert.equal(hash(inventory), saved.provenance.inventoryHash);
    assert.deepEqual(inventory, environment.inventory);
    assert.equal(result.archive.files, 5);
    assert.equal(result.gate.engineering, 'pass');
    assert.equal(result.gate.releaseEligible, false);
    assert.equal(hash(saved), hash(report));
    await assert.rejects(runBenchmarkCLI(['--output', output, '--repeats', '2']), /EEXIST/);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});
