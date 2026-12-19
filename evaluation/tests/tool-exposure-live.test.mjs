import assert from 'node:assert/strict';
import {access, readFile, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {build} from 'esbuild';
import {verifyApplicationEvidence} from '../lib/application-verifier.mjs';
import {prepareApplication} from '../lib/application.mjs';
import {runLiveCLI} from '../lib/tool-exposure/live-cli.mjs';
import {verifySelectedAuthoring} from '../lib/tool-exposure/live-selector-verifier.mjs';
import {frozenV1Commit, frozenV1SourcePlugin} from '../lib/tool-exposure/frozen-v1-source.mjs';
import {sha256} from '../lib/common.mjs';
import {testArtifacts} from './test-artifacts.mjs';
import {runLiveToolEvaluation, verifyLiveToolOutcome, liveToolTasks} from '../lib/tool-exposure/live-runner.mjs';

const native = {skip: process.platform === 'darwin' ? false : 'native application Worker requires the macOS sandbox'};

test('live runner exercises production read/write/atomic-edit loops and rejects changed artifacts', native, async () => {
  const output = process.env.ROC_TOOL_LIVE_ARTIFACTS
    ? join(process.env.ROC_TOOL_LIVE_ARTIFACTS, 'production') : join(testArtifacts('tool-live'), 'run');
  const host = {identity: {providerId: 'fixture', model: 'fixture', contextWindowTokens: 65536, maxOutputTokens: 4096},
    async complete(body) {
      const allHistory = body.messages.filter(message => message.role === 'tool');
      const history = allHistory.filter(message => message.name !== 'select_tools');
      const prompt = body.messages.find(message => message.role === 'human' || message.role === 'user')?.content ?? '';
      const atomic = JSON.stringify(prompt).includes('/workspace/config.txt');
      const writing = JSON.stringify(prompt).includes('/workspace/measurement.txt');
      let call, content = '';
      if ((atomic || writing) && !body.tools.some(tool => tool.function.name === (atomic ? 'edit_file' : 'write_file'))) {
        call = ['select_tools', {group: 'authoring'}];
      } else if (atomic) {
        if (history.length === 0 || history.length === 2) call = ['read_file', {file_path: '/workspace/config.txt'}];
        else if (history.length === 1) call = ['edit_file', {file_path: '/workspace/config.txt', edits: [
          {old_string: 'alpha=old', new_string: 'alpha=new'}, {old_string: 'beta=old', new_string: 'beta=new'}]}];
        else content = '{"edited":true}';
      } else if (writing) {
        if (history.length === 0) call = ['read_file', {file_path: '/workspace/measurement.txt'}];
        else if (history.length === 1) call = ['write_file', {file_path: '/workspace/report.txt', content: 'trial 7: yield 34\n'}];
        else if (history.length === 2) call = ['read_file', {file_path: '/workspace/report.txt'}];
        else content = '{"written":true}';
      } else if (history.length === 0) {
        const names = body.tools.map(tool => tool.function.name);
        assert.ok(names.includes('read_file'), 'known-file read must not need an empty discovery round');
        assert.ok(names.every(name => ['ls', 'read_file'].includes(name)), 'initial menu cannot expand authority');
        call = ['read_file', {file_path: '/workspace/abstract.md'}];
      } else content = '{"catalyst":"A","initialYield":21,"finalYield":34}';
      return {id: `fixture-${history.length}`, object: 'chat.completion', created: 0, model: body.model,
        choices: [{index: 0, finish_reason: call ? 'tool_calls' : 'stop', message: {role: 'assistant', content,
          ...(call ? {tool_calls: [{id: `call-${allHistory.length}`, type: 'function', function: {name: call[0], arguments: JSON.stringify(call[1])}}]} : {})}}],
        usage: {prompt_tokens: 100, completion_tokens: 20, total_tokens: 120}};
    }};
  const {report} = await runLiveToolEvaluation({output, modelHost: host, taskIds: ['local-read', 'local-write', 'local-atomic-edit']});
  assert.equal(report.evidenceClass, 'engineering-fixture');
  assert.ok(report.trials.every(trial => !trial.originVerified && trial.outcome.status === 'verified'));
  assert.deepEqual(report.trials.map(trial => trial.requests), [2, 5, 5]);
  assert.equal(report.gate.releaseEligible, false);
  const artifact = JSON.parse(await readFile(join(output, 'worker.json'), 'utf8'));
  const task = liveToolTasks.find(task => task.id === 'local-atomic-edit');
  const directory = join(output, 'local-atomic-edit-0');
  const result = JSON.parse(await readFile(join(directory, 'application-result.json'), 'utf8'));
  const config = {providerId: 'fixture', model: 'fixture', contextWindowTokens: 65536, maxOutputTokens: 4096};
  const path = join(directory, 'worker/workspace/config.txt');
  await writeFile(path, 'title=changed\nalpha=new\npreserve=this exact line\nbeta=new\nfooter=unchanged\n');
  const rejected = await verifyLiveToolOutcome({artifact, task, directory, config, result});
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.checks.find(check => check.id === 'workspace-artifact-bytes').passed, false);
});

test('browse/select/execute follows production tool receipts and binds each menu to the usage ledger', native, async () => {
  const output = process.env.ROC_TOOL_LIVE_ARTIFACTS
    ? join(process.env.ROC_TOOL_LIVE_ARTIFACTS, 'selection') : join(testArtifacts('tool-live-discovery'), 'run');
  const config = {providerId: 'fixture', model: 'fixture', contextWindowTokens: 65536, maxOutputTokens: 4096};
  const host = {identity: config, async complete(body) {
    const count = body.messages.filter(message => message.role === 'tool').length;
    const steps = [
      ['select_tools', {group: 'list', query: 'edit_file'}],
      ['select_tools', {group: 'authoring'}],
      ['read_file', {file_path: '/workspace/settings.txt'}],
      ['edit_file', {file_path: '/workspace/settings.txt', edits: [
        {old_string: 'alpha=old', new_string: 'alpha=new'}, {old_string: 'beta=old', new_string: 'beta=new'}]}],
      ['read_file', {file_path: '/workspace/settings.txt'}]
    ];
    const call = steps[count];
    if (call) assert.ok(body.tools.some(tool => tool.function.name === call[0]));
    return {id: `fixture-${count}`, object: 'chat.completion', created: 0, model: body.model,
      choices: [{index: 0, finish_reason: call ? 'tool_calls' : 'stop', message: {role: 'assistant', content: call ? '' : '{"edited":true}',
        ...(call ? {tool_calls: [{id: `discovery-${count}`, type: 'function', function: {name: call[0], arguments: JSON.stringify(call[1])}}]} : {})}}],
      usage: {prompt_tokens: 100, completion_tokens: 20, total_tokens: 120}};
  }};
  const {report} = await runLiveToolEvaluation({output, modelHost: host, taskIds: ['local-discovery-edit']});
  assert.equal(report.trials[0].outcome.status, 'verified');
  const directory = join(output, 'local-discovery-edit-0');
  const artifact = JSON.parse(await readFile(join(output, 'worker.json'), 'utf8'));
  const [task] = JSON.parse(await readFile(join(output, 'tasks.json'), 'utf8'));
  const result = JSON.parse(await readFile(join(directory, 'application-result.json'), 'utf8'));
  const schemas = JSON.parse(await readFile(join(directory, 'tool-schema.json'), 'utf8'));
  assert.equal(schemas.rounds.length, 6);
  const db = new Database(join(directory, 'worker/agent.sqlite'));
  try {
    const row = db.prepare("SELECT call_id,envelope_json FROM agent_calls WHERE kind='model' ORDER BY rowid LIMIT 1").get();
    const envelope = JSON.parse(row.envelope_json);
    envelope.visibleTools[0].name = 'forged_tool';
    db.prepare('UPDATE agent_calls SET envelope_json=? WHERE call_id=?').run(JSON.stringify(envelope), row.call_id);
  } finally { db.close(); }
  const rejected = verifyApplicationEvidence({artifact, input: task.input, directory, config,
    requests: result.requests, toolSchemaHash: result.toolSchemaHash});
  assert.equal(rejected.status, 'invalid');
  assert.equal(rejected.checks.find(check => check.id === 'dynamic-tool-schemas-and-ledger').passed, false);
});

test('current live evaluation rejects historical strategy flags, retired cases and duplicate selections before preparing a run', async () => {
  const output = join(testArtifacts('tool-live-invalid'), 'unused');
  await assert.rejects(runLiveCLI(['--output', output, '--strategies', 'D']), /live_tool_usage_invalid/);
  await assert.rejects(runLiveToolEvaluation({output, strategyIds: ['D', 'E']}), /live_tool_strategies_require_frozen_v1/);
  await assert.rejects(runLiveToolEvaluation({output, taskIds: ['retired-plan']}), /live_tool_selection_invalid/);
  await assert.rejects(runLiveToolEvaluation({output, taskIds: ['local-read', 'local-read']}), /live_tool_selection_invalid/);
  await assert.rejects(prepareApplication(output, {toolExposureStrategy: 'D'}), /application_tool_strategy_requires_frozen_v1/);
  if (process.platform !== 'darwin') {
    await assert.rejects(runLiveToolEvaluation({output, taskIds: ['local-read']}), /macos_sandbox_required/);
  }
  await assert.rejects(access(output), {code: 'ENOENT'});
});

function selectorTranscript() {
  const menu = name => ({function: {name}});
  const reply = (tool_call_id, content) => ({role: 'tool', tool_call_id, content});
  const request = (tools, messages) => ({body: {tools: tools.map(menu), messages}});
  const response = (id, name, args) => ({body: {choices: [{message: {tool_calls: [
    {id, function: {name, arguments: JSON.stringify(args)}}
  ]}}]}});
  const listing = reply('list', JSON.stringify({selectionChanged: false, referenceOnly: true,
    groups: [{group: 'authoring', tools: [{name: 'edit_file'}]}]}));
  const selected = reply('select', '已选择 authoring 扩展；下一次模型调用生效。');
  const core = ['select_tools', 'read_file'];
  return {requests: [request(core, []), request(core, [listing]), request([...core, 'edit_file'], [listing, selected])],
    responses: [response('list', 'select_tools', {group: 'list', query: 'edit_file'}),
      response('select', 'select_tools', {group: 'authoring'}),
      response('edit', 'edit_file', {file_path: '/workspace/settings.txt'})]};
}
test('selector verifier requires scoped list receipt, separate switch, newly exposed schema and subsequent call', () => {
  const check = (value, requireBrowse = true) => verifySelectedAuthoring(value.requests, value.responses, {requireBrowse});
  const original = selectorTranscript();
  assert.equal(check(original), true);
  for (const mutate of [
    value => {value.requests[1].body.messages.length = 0;},
    value => {value.requests[1].body.messages[0].tool_call_id = 'unrelated';},
    value => {value.requests[1].body.messages[0].content = '{"selectionChanged":false,"referenceOnly":true,"groups":[]}';},
    value => {value.requests[1].body.tools.push({function: {name: 'edit_file'}});},
    value => {value.requests[2].body.tools.pop();},
    value => {value.responses[2].body.choices[0].message.tool_calls.length = 0;},
    value => {value.responses[1].body.choices[0].message.tool_calls[0].function.arguments = '{';}
  ]) {
    const changed = structuredClone(original); mutate(changed); assert.equal(check(changed), false);
  }
  assert.equal(check({requests: original.requests.slice(1), responses: original.responses.slice(1)}, false), true,
    'explicit paired-local runs retain the historical single-selection workload');
});

test('frozen V1 live bridge embeds historical source digests independently of the retired working-tree seam', async () => {
  const {outputFiles} = await build({stdin: {
    contents: "export * from './evaluation/lib/tool-exposure/live-cli.mjs';", resolveDir: process.cwd()
  }, bundle: true, packages: 'external', platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  plugins: [frozenV1SourcePlugin({allSource: true, evaluation: true})]});
  for (const path of ['evaluation/runtime/tool-exposure-policy.ts', 'evaluation/lib/tool-exposure/live-runner.mjs']) {
    const original = execFileSync('git', ['show', `${frozenV1Commit}:${path}`]);
    assert.ok(outputFiles[0].text.includes(sha256(original)), path);
  }
});
