import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {SystemMessage} from '@langchain/core/messages';
import {asyncProperty, fc, property} from '../../property-support.mjs';

let api, directory;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/property-plan-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export {createRocPlanReadOnlyMemoryMiddleware} from './src/main/services/deep-agent/plan-readonly-tools';
    export {buildAgentCapabilityPreview,buildDeepAgentConfigPreview} from './src/main/plugins/agent/capability-preview';
    export {ipcRegistry,parseIpcResult,parseIpcRequestArgs} from './src/shared/ipc-registry';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external',
  format: 'esm', platform: 'node', logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

asyncProperty(['04fd486'], 'plan memory accepts V2 null-error downloads, excludes failures, and snapshots once',
  [fc.array(fc.record({text: fc.string({maxLength: 300}), result: fc.constantFrom('success', 'denied', 'missing', 'empty', 'legacy')}),
    {minLength: 1, maxLength: 12}), fc.boolean()], async (entries, blocks) => {
    const sources = entries.map((_, i) => `/memory/global/source-${i}.md`);
    let downloads = 0;
    const backend = {downloadFiles: async ([source]) => {
      downloads++;
      const entry = entries[sources.indexOf(source)];
      if (entry.result === 'empty') return [];
      return [{path: source, error: entry.result === 'success' ? null : entry.result === 'legacy' ? undefined : 'permission_denied',
        content: new TextEncoder().encode(entry.text)}];
    }};
    const middleware = api.createRocPlanReadOnlyMemoryMiddleware({backend, memorySources: sources});
    const loaded = await middleware.beforeAgent({}, {});
    const expected = Object.fromEntries(entries.flatMap((entry, i) => entry.result === 'success'
      ? [[sources[i], new TextDecoder().decode(new TextEncoder().encode(entry.text))]] : []));
    assert.deepEqual(loaded, {roc_plan_memory_contents: expected});
    assert.equal(downloads, entries.length);
    assert.equal(await middleware.beforeAgent(loaded, {}), undefined);
    assert.equal(downloads, entries.length);
    const initial = blocks ? [{type: 'text', text: 'Base context'}] : 'Base context';
    const forwarded = await middleware.wrapModelCall({state: loaded, systemMessage: new SystemMessage({content: initial})}, async request => request);
    const section = ['<agent_memory>', Object.keys(expected).length ? sources.filter(source => source in expected)
      .map(source => `${source}\n${expected[source]}`).join('\n\n') : '(No memory loaded)', '</agent_memory>', '',
    'Plan Mode memory is read-only context. Do not update memory or call write/edit tools in Plan Mode.'].join('\n');
    assert.deepEqual(forwarded.systemMessage.content, blocks
      ? [...initial, {type: 'text', text: section}] : `Base context\n\n${section}`);
  }, {examples: [[[{text: 'Remember V2 success', result: 'success'}, {text: 'Forbidden', result: 'denied'}], false]]});

property(['04fd486'], 'both preview entry points preserve typed default-model validation failures',
  [fc.constantFrom('missing', 'invalid', 'ready'), fc.option(fc.string({minLength: 1, maxLength: 60}), {nil: null}),
    fc.string({maxLength: 120})], (status, modelId, reason) => {
    const runtimeStatus = {defaultModelState: {status, modelId, providerId: null, reason}};
    const common = {deleteFileApprovalMode: 'fully_automatic', runtimeStatus, mode: 'plan'};
    if (status === 'ready' && modelId !== null) {
      assert.equal(api.buildDeepAgentConfigPreview(common).model, modelId);
      return;
    }
    for (const create of [api.buildAgentCapabilityPreview, api.buildDeepAgentConfigPreview]) {
      assert.throws(() => create(common), error => {
        assert.equal(error.name, 'RocDomainError');
        assert.equal(error.code, status === 'missing' ? 'default_model_missing' : 'default_model_invalid');
        assert.equal(error.message, reason);
        assert.equal(error.category, 'validation');
        assert.equal(error.retryable, false);
        assert.equal(typeof error.userAction, 'string');
        return true;
      });
    }
  }, {examples: [['missing', null, 'No default model'], ['ready', null, 'Invalid selected model']]});

// a9bbe66 changed the type representation of dynamic dispatch. This property
// guards its runtime contract; full-source compilation checks type compatibility.
property(['a9bbe66'], 'dynamic IPC dispatch preserves strict error envelopes across every registered channel',
  [fc.nat(), fc.string({maxLength: 80}), fc.string({maxLength: 120}), fc.boolean()], (index, code, message, retryable) => {
    const channel = api.ipcRegistry.requests[index % api.ipcRegistry.requests.length].channel;
    const envelope = {ok: false, error: {code, message, category: 'validation', retryable}};
    assert.deepEqual(api.parseIpcResult(channel, envelope), envelope);
    assert.throws(() => api.parseIpcResult(channel, {...envelope, extra: true}));
    assert.throws(() => api.parseIpcResult(channel, {ok: false, error: {...envelope.error, retryable: 'yes'}}));
    assert.throws(() => api.parseIpcResult(`${channel}:unknown`, envelope), /ipc_request_contract_not_found/);
  });
