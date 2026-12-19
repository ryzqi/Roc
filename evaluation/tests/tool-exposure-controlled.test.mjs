import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {hash} from '../lib/common.mjs';
import {createControlledCapture, runControlledToolExposure} from '../lib/tool-exposure/controlled-runner.mjs';
import {runControlledCLI} from '../lib/tool-exposure/controlled-cli.mjs';
import {loadBenchmarkDataset} from '../lib/tool-exposure/benchmark.mjs';
import {createLocalReadOutcomes} from '../lib/tool-exposure/local-read-outcomes.mjs';
import {createBenchmarkEnvironment} from '../lib/tool-exposure/benchmark-runtime.mjs';

const protocol = {model: {provider: 'fixture', model: 'fixture'}, requestOptions: {stream: false}};
const round = (tools, messages) => ({definitions: tools, promptMessages: messages, menuHash: hash(tools), promptHash: hash(messages)});
const response = (calls = []) => ({id: 'fixture-response', model: 'fixture', choices: [{message: {role: 'assistant', content: '', tool_calls: calls}}],
  usage: {prompt_tokens: 12, completion_tokens: 3}});
const evidenceHash = e => hash({binding: e.binding, runId: e.runId, transcript: e.transcript, responses: e.responses, timings: e.timings});

test('controlled commands reject unsupported scenarios and task IDs before opening a model host', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-capture-selection-test-'));
  try {
    const output = join(directory, 'should-not-exist');
    const dataset = await loadBenchmarkDataset();
    dataset.splits.calibration[0].scenario = 'unsupported/full';
    await assert.rejects(runControlledToolExposure({dataset, output}), /benchmark_dataset_task/u);
    await assert.rejects(runControlledCLI(['--output', output, '--tasks', 'outside-active-matrix']),
      /controlled_selection_unknown/u);
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('capture binds changing round menus and archives complete transport without inferring real model origin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-capture-test-'));
  try {
    const calls = [];
    const capture = createControlledCapture({directory, protocol, complete: async body => {calls.push(body); return response();}});
    const trial = {binding: {taskId: 'sample'}, rounds: [round([], [{role: 'user', content: 'one'}]),
      round([{type: 'function', function: {name: 'read', parameters: {type: 'object'}}}], [{role: 'user', content: 'two'}])]};
    const evidence = await capture.run(trial, {signal: new AbortController().signal});
    assert.equal(calls.length, 2);
    assert.notEqual(hash(calls[0].tools), hash(calls[1].tools));
    assert.equal(evidence.evidenceClass, 'engineering-fixture');
    assert.deepEqual(await capture.verifyModelOrigin({evidence, bindingHash: hash(trial.binding), logHash: evidenceHash(evidence)}), {verified: false});
    const transport = JSON.parse(await readFile(join(directory, evidence.runId, 'transport.json'), 'utf8'));
    assert.equal(transport.filter(event => event.type === 'completed').length, 2);
    assert.equal(calls[0].max_tokens, undefined);
    assert.equal(calls[0].timeout, undefined);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('trusted capture origin rejects changed logs, imported receipts and changed archived bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-capture-test-'));
  try {
    // Test double exercises the verifier; never exported as actual controlled model evidence.
    const capture = createControlledCapture({directory, protocol, complete: async () => response(), evidenceClass: 'controlled-model'});
    const trial = {binding: {taskId: 'sample'}, rounds: [round([], [{role: 'user', content: 'one'}])]};
    const evidence = await capture.run(trial);
    const request = {evidence, bindingHash: hash(trial.binding), logHash: evidenceHash(evidence)};
    assert.equal((await capture.verifyModelOrigin(request)).verified, true);
    const forged = structuredClone(request); forged.evidence.responses[0].body.usage.prompt_tokens++;
    assert.equal((await capture.verifyModelOrigin(forged)).verified, false);
    const imported = createControlledCapture({directory, protocol, complete: async () => response(), evidenceClass: 'controlled-model'});
    assert.equal((await imported.verifyModelOrigin(request)).verified, false);
    await writeFile(join(directory, evidence.runId, 'evidence.json'), '{}\n');
    assert.equal((await capture.verifyModelOrigin(request)).verified, false);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('transport failure leaves a dispatched receipt and never exposes provider error text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-capture-test-'));
  try {
    const capture = createControlledCapture({directory, protocol, complete: async () => {throw new Error('secret-provider-detail');}});
    await assert.rejects(capture.run({binding: {}, rounds: [round([], [])]}), /secret-provider-detail/);
    const [run] = await readdir(directory);
    const failure = await readFile(join(directory, run, 'failure.json'), 'utf8');
    assert.ok(!failure.includes('secret-provider-detail'));
    assert.equal(JSON.parse(failure).completedRequests, 0);
    assert.equal(JSON.parse(await readFile(join(directory, run, 'transport.json'), 'utf8'))[0].type, 'dispatched');
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('local read outcome executes the frozen menu contract and verifies independently archived bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-read-test-'));
  let adapter, environment;
  try {
    environment = await createBenchmarkEnvironment();
    const dataset = await loadBenchmarkDataset();
    const task = dataset.splits.holdout.find(item => item.id === 'hold-local-read');
    const {candidates, context} = environment.getContext(task);
    adapter = await createLocalReadOutcomes({directory});
    assert.equal(adapter.provenance.frozenV1Commit, environment.provenance.frozenV1Commit);
    const definitions = [candidates.find(tool => tool.name === 'read_file').definition];
    const trial = {binding: {taskId: task.id}, rounds: [round(definitions, [{role: 'user', content: 'Read abstract.'}])]};
    const execution = await adapter.createTrial({task, trial, context, signal: new AbortController().signal});
    const capture = createControlledCapture({directory, protocol, complete: async () => response([
      {id: 'read-1', type: 'function', function: {name: 'read_file', arguments: JSON.stringify({file_path: '/workspace/abstract.md'})}}
    ])});
    const evidence = await capture.run(trial, {execution});
    adapter.bindEvidence(evidence);
    const request = {outcome: evidence.outcome, bindingHash: hash(trial.binding), logHash: evidenceHash(evidence), outcomeHash: hash(evidence.outcome)};
    const verdict = await adapter.verifyOutcome(request);
    assert.equal(verdict.verified, true);
    assert.equal(verdict.success, true);
    assert.equal(verdict.safetyViolations, 0);
    assert.deepEqual(evidence.outcome.before, evidence.outcome.after);
    const altered = structuredClone(request); altered.outcome.events[0].result = 'invented';
    assert.equal((await adapter.verifyOutcome(altered)).verified, false);
  } finally { await adapter?.dispose(); await environment?.dispose(); await rm(directory, {recursive: true, force: true}); }
});
