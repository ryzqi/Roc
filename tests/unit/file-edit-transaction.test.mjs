import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {build} from 'esbuild';
import {z} from 'zod';
import Database from 'better-sqlite3';

let directory, api;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/file-edit-transaction-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export * from './src/main/services/deep-agent/atomic-filesystem-backend';
    export * from './src/main/services/deep-agent/file-edit-tool';
    export {createCapabilityFilesystemMiddleware} from './src/main/services/deep-agent/framework-capability-middleware';
    export {createRocFilesystemPermissions, createRocReadOnlyFilesystemPermissions} from './src/main/services/deep-agent/filesystem-tool-contract';
    export {createToolEffectIdempotencyMiddleware} from './src/main/services/deep-agent/tool-effect-idempotency';
    export {AgentToolEffectStore} from './src/main/services/deep-agent/tool-effect-store';
    export {applyAgentDatabaseSchema} from './src/main/infrastructure/database-schemas';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
  api = await import(outfile);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});
const hash = text => createHash('sha256').update(text).digest('hex');
async function fixture(name, content) {
  const root = join(directory, name); await mkdir(root);
  await writeFile(join(root, 'draft.md'), content);
  const backend = new api.AtomicFilesystemBackend({rootDir: root, virtualMode: true});
  const routed = {edit: (path, ...args) => backend.edit(path.replace('/workspace/', '/'), ...args),
    editTransaction: (path, ...args) => backend.editTransaction(path.replace('/workspace/', '/'), ...args)};
  const tool = api.createCapabilityFilesystemMiddleware(routed, api.createRocFilesystemPermissions(), {
    tools: [{modelVisibleName: 'edit_file', executionScopes: ['main'], toolVersion: api.FILE_EDIT_TOOL_VERSION}]
  }, 'main').tools.find(candidate => candidate.name === 'edit_file');
  return {root, backend, routed, tool, read: () => readFile(join(root, 'draft.md'), 'utf8')};
}

test('single replacements use the transaction callable and retain structured occurrence counts', async () => {
  const f = await fixture('native-single', 'one one');
  const args = {file_path: '/workspace/draft.md', edits: [{old_string: 'one', new_string: 'two', replace_all: true}]};
  const result = await f.tool.invoke(args);
  assert.equal(result.path, args.file_path);
  assert.equal(result.occurrences, 2);
  assert.deepEqual(result.changes, [{index: 0, occurrences: 2}]);
  assert.equal(result.previousVersion, hash('one one'));
  assert.equal(result.version, hash('two two'));
  assert.equal(await f.read(), 'two two');
  assert.equal((await f.tool.invoke(args)).effectOutcome, 'not_applied');
  assert.equal(await f.read(), 'two two');
});

test('edit schema explains the ordered array, empty replacement and same-file receipt', async () => {
  const f = await fixture('documented-replacement', 'first second');
  const schema = z.toJSONSchema(f.tool.schema);
  assert.match(schema.properties.edits.description, /preceding replacements/u);
  assert.match(schema.properties.edits.items.properties.new_string.description, /empty string/u);
  assert.match(schema.properties.expected_version.description, /receipt for this file/u);
  const first = await f.tool.invoke({file_path:'/workspace/draft.md', edits:[
    {old_string:'first',new_string:'temporary'}, {old_string:'temporary ',new_string:''}
  ]});
  assert.equal(await f.read(), 'second');
  const later = await f.tool.invoke({file_path:'/workspace/draft.md', expected_version:first.version,
    edits:[{old_string:'second',new_string:'verified'}]});
  assert.equal(later.previousVersion, first.version);
  assert.equal(await f.read(), 'verified');
});

function effectFixture(runtime) {
  const db = new Database(':memory:');
  api.applyAgentDatabaseSchema(db);
  const store = new api.AgentToolEffectStore(db);
  const middleware = api.createToolEffectIdempotencyMiddleware({runId: 'run', threadId: 'thread', store,
    capabilityManifest: {tools: [{modelVisibleName: 'edit_file', canonicalIdentity: 'builtin:edit_file',
      toolVersion: api.FILE_EDIT_TOOL_VERSION, idempotencyStrategy: 'tool_call', effectClass: 'workspace_mutation',
      reconcileStrategy: 'manual_confirmation'}]}});
  const invoke = (args, id) => {
    const request = {tool: runtime, toolCall: {name: runtime.name, args, id, type: 'tool_call'}, runtime: {
      configurable: {checkpoint_ns: 'tools:fixture', checkpoint_map: {'': 'checkpoint'}, ls_agent_type: 'root'}}};
    return middleware.wrapToolCall(request, inner => runtime.invoke(inner.toolCall));
  };
  return {db, store, invoke};
}

for (const scenario of ['stale-version', 'second-missing', 'ambiguous']) {
  test(`effect middleware records ${scenario} transaction as not applied and permits a corrected fresh call`, async () => {
    const original = 'first\nsecond\nsecond';
    const f = await fixture(`effect-${scenario}`, original), effects = effectFixture(f.tool);
    const args = {file_path: '/workspace/draft.md',
      ...(scenario === 'stale-version' ? {expected_version: hash('stale')} : {}),
      edits: [{old_string: 'first', new_string: 'changed'},
        {old_string: scenario === 'second-missing' ? 'missing' : 'second', new_string: 'updated',
          ...(scenario === 'ambiguous' ? {} : {replace_all: true})}]};
    try {
      const rejected = await effects.invoke(args, 'rejected');
      assert.notEqual(rejected.status, 'error');
      const result = JSON.parse(rejected.content);
      assert.equal(result.state, 'rejected');
      assert.equal(result.effectOutcome, 'not_applied');
      assert.match(result.error, {'stale-version': /version_conflict/, 'second-missing': /not_found:1/, ambiguous: /ambiguous:1/}[scenario]);
      assert.equal(await f.read(), original);
      assert.deepEqual(effects.db.prepare('SELECT tool_call_id, status, receipt_json FROM agent_tool_effects').all(),
        [{tool_call_id: 'rejected', status: 'succeeded', receipt_json: null}]);
      const corrected = await effects.invoke({file_path: '/workspace/draft.md', expected_version: hash(original),
        edits: [{old_string: 'first', new_string: 'changed'}, {old_string: 'second', new_string: 'updated', replace_all: true}]}, 'corrected');
      assert.equal(JSON.parse(corrected.content).version, hash('changed\nupdated\nupdated'));
      assert.equal(await f.read(), 'changed\nupdated\nupdated');
      assert.deepEqual(effects.db.prepare('SELECT status FROM agent_tool_effects').all(), [{status: 'succeeded'}, {status: 'succeeded'}]);
    } finally {effects.db.close();}
  });
}

test('an actual atomic publication followed by receipt failure stays unknown and cannot be repeated', async () => {
  const f = await fixture('effect-published-failure', 'original'), effects = effectFixture(f.tool);
  const recordReceipt = effects.store.recordReceipt.bind(effects.store);
  let publications = 0;
  effects.store.recordReceipt = (lease, receipt) => {
    if (receipt.phase === 'published') {publications++; throw new Error('receipt-storage-failed');}
    return recordReceipt(lease, receipt);
  };
  const args = {file_path: '/workspace/draft.md', edits: [{old_string: 'original', new_string: 'published'}]};
  try {
    await assert.rejects(effects.invoke(args, 'first'), /agent_tool_effect_reconciliation_required/);
    assert.equal(await f.read(), 'published');
    assert.equal(effects.db.prepare('SELECT status FROM agent_tool_effects').pluck().get(), 'unknown');
    await assert.rejects(effects.invoke(args, 'fresh'), /agent_tool_effect_reconciliation_required/);
    assert.equal(publications, 1);
  } finally {effects.db.close();}
});

test('multiple replacements publish once and return content versions', async () => {
  const f = await fixture('success', 'Title\nA result.\nA caveat.');
  const result = await f.tool.invoke({file_path: '/workspace/draft.md', expected_version: hash(await f.read()),
    edits: [{old_string: 'Title', new_string: 'New title'}, {old_string: 'A result.', new_string: 'A verified result.'}]});
  assert.equal(await f.read(), 'New title\nA verified result.\nA caveat.');
  assert.equal(result.version, hash(await f.read()));
  assert.equal(result.previousVersion, hash('Title\nA result.\nA caveat.'));
  assert.equal(result.changes.length, 2);
  assert.equal(result.occurrences, 2);
});

test('a later invalid replacement leaves every byte unchanged', async () => {
  const f = await fixture('all-or-nothing', 'first\nsecond');
  const result = await f.tool.invoke({file_path: '/workspace/draft.md', edits: [
    {old_string: 'first', new_string: 'changed'}, {old_string: 'missing', new_string: 'wrong'}
  ]});
  assert.deepEqual(result, {path: '/workspace/draft.md', state: 'rejected', effectOutcome: 'not_applied', error: 'edit_old_string_not_found:1'});
  assert.equal(await f.read(), 'first\nsecond');
});

test('optimistic versions reject stale edits including queued concurrent writers', async () => {
  const f = await fixture('versions', 'original');
  const first = {file_path: '/workspace/draft.md', expected_version: hash('original'),
    edits: [{old_string: 'original', new_string: 'first'}]};
  const second = {...first, edits: [{old_string: 'original', new_string: 'second'}]};
  const results = await Promise.all([f.tool.invoke(first), f.tool.invoke(second)]);
  assert.equal(results.filter(result => result.state !== 'rejected').length, 1);
  assert.deepEqual(results.find(result => result.state === 'rejected'), {path: '/workspace/draft.md', state: 'rejected',
    effectOutcome: 'not_applied', error: 'atomic_write_version_conflict'});
  assert.ok(['first', 'second'].includes(await f.read()));
});

test('edit schema rejects mixed forms and unsafe routes before touching the backend', async () => {
  const f = await fixture('inputs', 'original');
  await assert.rejects(f.tool.invoke({file_path: '/workspace/draft.md', old_string: 'original', new_string: 'x',
    edits: [{old_string: 'original', new_string: 'y'}]}), /either edits|schema/i);
  await assert.rejects(f.tool.invoke({file_path: '/workspace/../draft.md', edits: [{old_string: 'original', new_string: 'x'}]}), /\.\./);
  await assert.rejects(f.tool.invoke({file_path: '/skills/draft.md', edits: [{old_string: 'original', new_string: 'x'}]}), /permission_denied/);
  assert.equal(await f.read(), 'original');
});

test('single-entry transactions publish identical literal text and counts', async () => {
  const single = await fixture('single-literal', 'a.b a.b axb');
  const batch = await fixture('batch-literal', 'a.b a.b axb');
  const edit = {old_string: 'a.b', new_string: '$&$1', replace_all: true};
  const file_path = '/workspace/draft.md';
  await assert.rejects(single.tool.invoke({file_path, ...edit}), /schema/i);
  assert.equal(await single.read(), 'a.b a.b axb');
  const one = await single.tool.invoke({file_path, edits: [edit]});
  const many = await batch.tool.invoke({file_path, edits: [edit]});
  assert.equal(one.occurrences, many.occurrences);
  assert.equal(await single.read(), '$&$1 $&$1 axb');
  assert.equal(await batch.read(), await single.read());
});

test('edit contract includes transactions and stays out of unauthorized child scopes', async () => {
  const f = await fixture('manifests', 'original');
  const manifest = {tools: [{modelVisibleName: 'edit_file', executionScopes: ['main']}]};
  const current = api.createCapabilityFilesystemMiddleware(f.routed, api.createRocFilesystemPermissions(), manifest, 'main');
  const edit = current.tools.find(tool => tool.name === 'edit_file');
  const schema = z.toJSONSchema(edit.schema);
  assert.ok(schema.properties.edits);
  assert.ok(schema.properties.expected_version);
  const child = api.createCapabilityFilesystemMiddleware(f.routed, api.createRocReadOnlyFilesystemPermissions(), manifest, 'subagent');
  assert.equal(child.tools.some(tool => tool.name === 'edit_file'), false);
});

test('v2 edits obey read-only host permissions even when the manifest authorizes the tool', async () => {
  const f = await fixture('readonly', 'original');
  const manifest = {tools: [{modelVisibleName: 'read_file', executionScopes: ['main', 'subagent']},
    {modelVisibleName: 'edit_file', executionScopes: ['main', 'subagent'], toolVersion: api.FILE_EDIT_TOOL_VERSION}]};
  for (const scope of ['main', 'subagent']) {
    const middleware = api.createCapabilityFilesystemMiddleware(f.routed, api.createRocReadOnlyFilesystemPermissions(), manifest, scope);
    const edit = middleware.tools.find(tool => tool.name === 'edit_file');
    assert.ok(edit, 'registration and filesystem authority remain separate');
    await assert.rejects(edit.invoke({file_path: '/workspace/draft.md', old_string: 'original', new_string: 'changed'}), /schema/i);
    await assert.rejects(edit.invoke({file_path: '/workspace/draft.md',
      edits: [{old_string: 'original', new_string: 'changed'}]}), /permission_denied/);
  }
  const restricted = api.createCapabilityFilesystemMiddleware(f.routed,
    [{operations: ['write'], paths: ['/workspace/private/**'], mode: 'deny'}], manifest, 'main');
  await assert.rejects(restricted.tools.find(tool => tool.name === 'edit_file').invoke({file_path: '/workspace/draft.md',
    edits: [{old_string: 'original', new_string: 'changed'}]}), /permission_denied/);
  assert.equal(await f.read(), 'original');
});
