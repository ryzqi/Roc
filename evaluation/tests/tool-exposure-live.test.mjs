import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {verifyApplicationEvidence} from '../lib/application-verifier.mjs';
import {testArtifacts} from './test-artifacts.mjs';
import {runLiveToolEvaluation, verifyLiveToolOutcome, liveToolTasks} from '../lib/tool-exposure/live-runner.mjs';

test('live runner exercises production read/write/atomic-edit loops and rejects changed artifacts', async () => {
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
      } else if (history.length === 0) call = ['read_file', {file_path: '/workspace/abstract.md'}];
      else content = '{"catalyst":"A","initialYield":21,"finalYield":34}';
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

test('fixed group selection executes inside the production graph and binds each menu to the usage ledger', async () => {
  const output = process.env.ROC_TOOL_LIVE_ARTIFACTS
    ? join(process.env.ROC_TOOL_LIVE_ARTIFACTS, 'selection') : join(testArtifacts('tool-live-discovery'), 'run');
  const config = {providerId: 'fixture', model: 'fixture', contextWindowTokens: 65536, maxOutputTokens: 4096};
  const host = {identity: config, async complete(body) {
    const count = body.messages.filter(message => message.role === 'tool').length;
    const steps = [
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
  const {report} = await runLiveToolEvaluation({output, modelHost: host, taskIds: ['local-discovery-edit'], strategyIds: ['D']});
  assert.equal(report.trials[0].outcome.status, 'verified');
  const directory = join(output, 'local-discovery-edit-D-0');
  const artifact = JSON.parse(await readFile(join(output, 'worker-D/worker.json'), 'utf8'));
  const [task] = JSON.parse(await readFile(join(output, 'tasks.json'), 'utf8'));
  const result = JSON.parse(await readFile(join(directory, 'application-result.json'), 'utf8'));
  const schemas = JSON.parse(await readFile(join(directory, 'tool-schema.json'), 'utf8'));
  assert.equal(schemas.rounds.length, 5);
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

test('restricted fixed groups start with an executable read group instead of an empty selector round', async () => {
  const output = join(testArtifacts('tool-live-initial-group'), 'run');
  let requests = 0;
  const host = {identity: {providerId: 'fixture', model: 'fixture', contextWindowTokens: 65536, maxOutputTokens: 4096},
    async complete(body) {
      requests++;
      const names = body.tools.map(tool => tool.function.name);
      assert.ok(names.includes('read_file'), 'known-file read must not require an empty conversation selection');
      assert.ok(names.every(name => ['ls', 'read_file', 'select_tools'].includes(name)), 'initial group cannot expand authority');
      const call = requests === 1;
      return {id: `fixture-initial-${requests}`, object: 'chat.completion', created: 0, model: body.model,
        choices: [{index: 0, finish_reason: call ? 'tool_calls' : 'stop', message: {role: 'assistant',
          content: call ? '' : '{"catalyst":"A","initialYield":21,"finalYield":34}',
          ...(call ? {tool_calls: [{id: 'read-first', type: 'function', function: {name: 'read_file',
            arguments: JSON.stringify({file_path: '/workspace/abstract.md'})}}]} : {})}}],
        usage: {prompt_tokens: 100, completion_tokens: 20, total_tokens: 120}};
    }};
  const {report} = await runLiveToolEvaluation({output, modelHost: host, taskIds: ['local-read'], strategyIds: ['D']});
  assert.equal(requests, 2);
  assert.equal(report.trials[0].outcome.status, 'verified');
  assert.equal(report.trials[0].runtimeVerification.status, 'verified');
  assert.equal(report.trials[0].originVerified, false);
  assert.equal(report.gate.releaseEligible, false);
});
