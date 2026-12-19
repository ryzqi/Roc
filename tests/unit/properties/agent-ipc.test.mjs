import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {fc, property} from '../../property-support.mjs';

let api, directory;
before(async () => {
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/property-ipc-'));
  const outfile = join(directory, 'api.mjs');
  await build({stdin: {contents: `
    export {buildAgentCapabilityPreview,buildDeepAgentConfigPreview} from './src/main/plugins/agent/capability-preview';
    export {ipcRegistry,parseIpcResult,parseIpcRequestArgs} from './src/shared/ipc-registry';
  `, resolveDir: process.cwd()}, outfile, bundle: true, packages: 'external',
  format: 'esm', platform: 'node', logLevel: 'silent'});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

property(['04fd486'], 'both preview entry points preserve typed default-model validation failures',
  [fc.constantFrom('missing', 'invalid', 'ready'), fc.option(fc.string({minLength: 1, maxLength: 60}), {nil: null}),
    fc.string({maxLength: 120})], (status, modelId, reason) => {
    const runtimeStatus = {defaultModelState: {status, modelId, providerId: null, reason}};
    const common = {deleteFileApprovalMode: 'fully_automatic', runtimeStatus, mode: 'chat'};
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
