import assert from 'node:assert/strict';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {BaseChatModel} from '@langchain/core/language_models/chat_models';
import {AIMessage, HumanMessage} from '@langchain/core/messages';
import {MemorySaver} from '@langchain/langgraph';
import {createAgent} from 'langchain';
import {CompositeBackend} from 'deepagents';
import {testArtifacts} from '../../evaluation/tests/test-artifacts.mjs';

const directory = testArtifacts('atomic-write-preflight');
const outfile = join(directory, 'api.mjs');
await build({stdin: {contents: `
  export {AtomicFilesystemBackend} from './src/main/services/deep-agent/atomic-filesystem-backend';
  export {createCapabilityFilesystemMiddleware} from './src/main/services/deep-agent/framework-capability-middleware';
  export {createRocFilesystemPermissions} from './src/main/services/deep-agent/filesystem-tool-contract';
  export {createToolEffectIdempotencyMiddleware} from './src/main/services/deep-agent/tool-effect-idempotency';
  export {createToolRuntimeErrorMiddleware} from './src/main/services/forge-guardrails/middleware/tool-runtime-errors';
  export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
  export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {ToolEffectNotAppliedError} from './src/main/services/deep-agent/tool-effect-errors';
`, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', logLevel: 'silent'});
const api = await import(outfile);

async function fixture(name, Backend = api.AtomicFilesystemBackend, toolName = 'write_file') {
  const root = join(directory, name);
  await mkdir(root);
  let publications = 0;
  const backend = new Backend({rootDir: root, virtualMode: true}, () => {publications++;});
  const manifest = {tools: [
    {modelVisibleName: 'read_file', canonicalIdentity: 'builtin:read_file', executionScopes: ['main'], idempotencyStrategy: 'none'},
    {modelVisibleName: 'edit_file', canonicalIdentity: 'builtin:edit_file', executionScopes: ['main'],
      toolVersion: 'roc-file-edit-v3', idempotencyStrategy: 'tool_call', effectClass: 'workspace_mutation',
      reconcileStrategy: 'manual_confirmation'},
    {modelVisibleName: 'write_file', canonicalIdentity: 'builtin:write_file', executionScopes: ['main'],
      toolVersion: 'roc-runtime-tool-v1', idempotencyStrategy: 'tool_call', effectClass: 'workspace_mutation',
      reconcileStrategy: 'manual_confirmation'}
  ]};
  const filesystem = api.createCapabilityFilesystemMiddleware(Object.assign(new CompositeBackend(backend, {'/workspace/': backend}), {
    editTransaction: async (path, edits, version) => ({...await backend.editTransaction(path.slice('/workspace'.length), edits, version), path})
  }),
    api.createRocFilesystemPermissions(), manifest, 'main');
  const runtime = filesystem.tools.find(tool => tool.name === toolName);
  assert.ok(runtime);
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  const store = new api.AgentToolEffectStore(db);
  const effects = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store, capabilityManifest: manifest});
  const errors = api.createToolRuntimeErrorMiddleware();
  const invoke = (args, id) => {
    const request = {tool: runtime, toolCall: {name: runtime.name, args, id, type: 'tool_call'}, runtime: {
      configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
    return errors.wrapToolCall(request, outer => effects.wrapToolCall(outer, inner => runtime.invoke(inner.toolCall)));
  };
  return {root, backend, db, store, effects, errors, filesystem, invoke, publications: () => publications};
}

for (const [name, original, oldString, code] of [
  ['missing', 'revision-two\n', 'revision-one', 'edit_old_string_not_found'],
  ['ambiguous', 'revision-two revision-two\n', 'revision-two', 'edit_old_string_ambiguous']
]) test(`edit_file ${name} preflight permits a fresh corrected call without an unknown effect`, async () => {
  const f = await fixture(`edit-${name}`, api.AtomicFilesystemBackend, 'edit_file');
  try {
    await writeFile(join(f.root, 'source.txt'), original);
    const rejected = await f.invoke({file_path: '/workspace/source.txt', edits: [{old_string: oldString, new_string: 'changed'}]}, 'stale');
    assert.notEqual(rejected.status, 'error');
    assert.deepEqual(JSON.parse(rejected.content), {path: '/workspace/source.txt', state: 'rejected', effectOutcome: 'not_applied', error: `${code}:0`});
    assert.equal(await readFile(join(f.root, 'source.txt'), 'utf8'), original);
    assert.equal(f.publications(), 0);
    assert.deepEqual(f.db.prepare('SELECT status, receipt_sequence FROM agent_tool_effects').all(),
      [{status: 'succeeded', receipt_sequence: 0}]);
    const corrected = await f.invoke({file_path: '/workspace/source.txt', edits: [{old_string: original, new_string: 'processed\n'}]}, 'corrected');
    assert.notEqual(corrected.status, 'error');
    assert.equal(await readFile(join(f.root, 'source.txt'), 'utf8'), 'processed\n');
    assert.equal(f.publications(), 1);
  } finally {f.db.close();}
});

test('missing parent is ordinary write_file feedback and a corrected fresh call publishes once', async () => {
  const f = await fixture('missing-parent');
  try {
    const rejected = await f.invoke({file_path: '/workspace/review/MAS-security-review.md', content: 'draft'}, 'missing');
    assert.equal(rejected.status, 'error');
    assert.match(rejected.content, /ENOENT/);
    assert.equal(rejected.tool_call_id, 'missing');
    assert.equal(rejected.name, 'write_file');
    assert.deepEqual(await readdir(f.root), []);
    assert.deepEqual(f.db.prepare('SELECT status, receipt_sequence FROM agent_tool_effects').all(),
      [{status: 'failed_final', receipt_sequence: 0}]);
    const args = {file_path: '/workspace/MAS-security-review.md', content: 'draft'};
    const written = await f.invoke(args, 'corrected');
    assert.notEqual(written.status, 'error');
    assert.equal(await readFile(join(f.root, 'MAS-security-review.md'), 'utf8'), 'draft');
    assert.equal(f.publications(), 1);
    assert.equal((await f.invoke(args, 'corrected')).content, written.content);
    assert.equal(f.publications(), 1, 'checkpoint replay must reuse the successful result');
    assert.deepEqual(f.db.prepare('SELECT status, receipt_sequence FROM agent_tool_effects ORDER BY rowid').all(),
      [{status: 'failed_final', receipt_sequence: 0}, {status: 'succeeded', receipt_sequence: 3}]);
  } finally {f.db.close();}
});

test('creating the missing parent allows the original write intent under a fresh call ID', async () => {
  const f = await fixture('parent-created');
  const args = {file_path: '/workspace/review/draft.md', content: 'draft'};
  try {
    assert.equal((await f.invoke(args, 'missing')).status, 'error');
    await mkdir(join(f.root, 'review'));
    assert.notEqual((await f.invoke(args, 'corrected')).status, 'error');
    assert.equal(await readFile(join(f.root, 'review/draft.md'), 'utf8'), 'draft');
    assert.equal(f.publications(), 1);
  } finally {f.db.close();}
});

test('direct backend callers retain returned errors for missing parents', async () => {
  const f = await fixture('direct-backend');
  try {
    const rejected = await f.backend.write('/review/draft.md', 'draft');
    assert.match(rejected.error, /ENOENT/);
    assert.deepEqual(await readdir(f.root), []);
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM agent_tool_effects').pluck().get(), 0);
  } finally {f.db.close();}
});

test('non-regular targets rejected before staging do not create uncertain effects', async () => {
  const f = await fixture('non-regular-target');
  try {
    await mkdir(join(f.root, 'directory.md'));
    const rejected = await f.invoke({file_path: '/workspace/directory.md', content: 'draft'}, 'directory');
    assert.equal(rejected.status, 'error');
    assert.match(rejected.content, /atomic_write_target_not_regular/);
    assert.deepEqual(await readdir(f.root), ['directory.md']);
    assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'failed_final');
  } finally {f.db.close();}
});

test('an error resembling preflight rejection without trusted proof remains unknown', async () => {
  for (const reported of ['returned', 'thrown']) {
    class UncertainBackend extends api.AtomicFilesystemBackend {
      async write() {
        const message = 'atomic_write_failed:ENOENT: ToolEffectNotAppliedError';
        if (reported === 'thrown') throw Object.assign(new Error(message), {name: 'ToolEffectNotAppliedError'});
        return {error: message};
      }
    }
    const f = await fixture(`untrusted-error-${reported}`, UncertainBackend);
    try {
      await assert.rejects(f.invoke({file_path: '/workspace/draft.md', content: 'draft'}, 'unknown'), /reconciliation_required/);
      await assert.rejects(f.invoke({file_path: '/workspace/other.md', content: 'draft'}, 'fresh'), /reconciliation_required/);
      assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
    } finally {f.db.close();}
  }
});

test('publication followed by receipt failure remains unknown and cannot be dispatched again', async () => {
  const f = await fixture('receipt-failure');
  const recordReceipt = f.store.recordReceipt.bind(f.store);
  let publishedReceipts = 0;
  f.store.recordReceipt = (lease, receipt) => {
    if (receipt.phase === 'published') {publishedReceipts++; throw new Error('receipt-storage-failed');}
    return recordReceipt(lease, receipt);
  };
  const args = {file_path: '/workspace/draft.md', content: 'published'};
  try {
    await assert.rejects(f.invoke(args, 'first'), /reconciliation_required/);
    assert.equal(await readFile(join(f.root, 'draft.md'), 'utf8'), 'published');
    assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
    await assert.rejects(f.invoke(args, 'fresh'), /reconciliation_required/);
    assert.equal(publishedReceipts, 1);
  } finally {f.db.close();}
});

test('even an explicit not-applied error cannot override a published effect', async () => {
  class PublishedBackend extends api.AtomicFilesystemBackend {
    async write(path, content) {
      await super.write(path, content);
      throw new api.ToolEffectNotAppliedError('too late to reject');
    }
  }
  const f = await fixture('published-rejection', PublishedBackend);
  const args = {file_path: '/workspace/draft.md', content: 'published'};
  try {
    await assert.rejects(f.invoke(args, 'first'), /reconciliation_required/);
    assert.equal(await readFile(join(f.root, 'draft.md'), 'utf8'), 'published');
    assert.equal(f.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
    await assert.rejects(f.invoke(args, 'fresh'), /reconciliation_required/);
    assert.equal(f.publications(), 1);
  } finally {f.db.close();}
});

test('real agent corrects a missing parent write and completes without effect reconciliation', async () => {
  const f = await fixture('agent-correction');
  let modelCalls = 0;
  class Model extends BaseChatModel {
    _llmType() {return 'atomic-write-preflight';}
    bindTools() {return this;}
    async _generate(messages) {
      modelCalls++;
      assert.ok(modelCalls <= 3);
      if (modelCalls === 2) {
        const rejected = messages.find(message => message.tool_call_id === 'missing');
        assert.equal(rejected?.status, 'error');
        assert.match(rejected.content, /ENOENT/);
        assert.equal(f.db.prepare("SELECT COUNT(*) FROM agent_tool_effects WHERE status='unknown'").pluck().get(), 0);
      }
      if (modelCalls === 3) {
        assert.notEqual(messages.find(message => message.tool_call_id === 'corrected')?.status, 'error');
        return {generations: [{text: 'Done.', message: new AIMessage('Done.')}]};
      }
      return {generations: [{text: '', message: new AIMessage({content: '', tool_calls: [{name: 'write_file',
        id: modelCalls === 1 ? 'missing' : 'corrected', type: 'tool_call',
        args: {file_path: modelCalls === 1 ? '/workspace/review/draft.md' : '/workspace/draft.md', content: 'draft'}}]})}]};
    }
  }
  try {
    const graph = createAgent({model: new Model({}), tools: [], checkpointer: new MemorySaver(),
      middleware: [f.filesystem, f.errors, f.effects]});
    const result = await graph.invoke({messages: [new HumanMessage('Write the review.')]},
      {configurable: {thread_id: 'thread', ls_agent_type: 'root'}});
    assert.equal(result.messages.at(-1).content, 'Done.');
    assert.equal(modelCalls, 3);
    assert.equal(f.publications(), 1);
    assert.equal(await readFile(join(f.root, 'draft.md'), 'utf8'), 'draft');
    assert.deepEqual(f.db.prepare('SELECT status FROM agent_tool_effects ORDER BY rowid').all(),
      [{status: 'failed_final'}, {status: 'succeeded'}]);
  } finally {f.db.close();}
});
