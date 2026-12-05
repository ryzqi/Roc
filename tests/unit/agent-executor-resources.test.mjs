import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = mkdtempSync(resolve('.runtime/executor-resources-'));
after(() => rmSync(directory, {recursive: true, force: true}));
const bundle = join(directory, 'executor.mjs');
await build({
  stdin: {contents: `
    export { createAgentDeepAgentExecutor } from './src/main/plugins/agent/deep-agent-executor';
    export { setHarnessFactory } from 'executor-harness-fixture';
  `, resolveDir: process.cwd(), sourcefile: 'executor-resources-entry.ts'},
  outfile: bundle, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent',
  plugins: [{name: 'executor-failure-boundaries', setup(build) {
    build.onResolve({filter: /^(\.\/run-harness|executor-harness-fixture)$/}, () => ({path: 'harness', namespace: 'fixture'}));
    build.onResolve({filter: /^\.\/checkpoint-resume$/}, () => ({path: 'checkpoint', namespace: 'fixture'}));
    build.onLoad({filter: /.*/, namespace: 'fixture'}, ({path}) => ({contents: path === 'harness' ? `
      let factory;
      export const setHarnessFactory = value => { factory = value; };
      export const buildRunHarness = (...args) => factory(...args);
    ` : `export const resolveCheckpointResume = async () => ({action: 'resume_from_checkpoint'});`}));
  }}]
});
const {createAgentDeepAgentExecutor, setHarnessFactory} = await import(pathToFileURL(bundle).href);

for (const boundary of ['harness', 'checkpoint', 'stream', 'blocked']) {
  test(`executor releases parent cancellation ownership when ${boundary} initialization fails`, async () => {
    const parent = new AbortController();
    const failure = new Error(`fixture_${boundary}_failure`);
    let executionSignal;
    let released = 0;
    setHarnessFactory(async (_options, input) => {
      executionSignal = input.abortSignal;
      assert.equal(getEventListeners(parent.signal, 'abort').length, 1);
      if (boundary === 'harness') throw failure;
      if (boundary === 'blocked') return {kind: 'blocked', reason: failure.message};
      return {kind: 'ready', agent: {
        getState: async () => { if (boundary === 'checkpoint') throw failure; return {next: ['tools']}; },
        streamEvents: async () => { throw failure; }
      }};
    });
    const executor = createAgentDeepAgentExecutor({toolEffectStore: {}, capabilities: {
      invoke: async name => {
        assert.equal(name, 'mcp.tools.release');
        assert.equal(getEventListeners(parent.signal, 'abort').length, 0,
          'listeners must be removed before awaited cleanup');
        assert.equal(executionSignal.aborted, true, 'partially initialized work must be cancelled');
        released++;
      }
    }});
    const execution = executor.execute({
      abortSignal: parent.signal, resumeFromCheckpoint: boundary === 'checkpoint',
      run: {id: 'run', threadId: 'thread', userInput: 'Fixture input'},
      snapshot: {mode: 'chat', capabilityManifest: {resolvedCapabilities: {mcpServers: ['fixture']}}}
    });
    await assert.rejects(async () => { for await (const _event of execution.events) {} },
      {message: failure.message});
    await assert.rejects(execution.outcome, {message: failure.message});
    assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
    assert.equal(executionSignal.aborted, true);
    assert.equal(released, 1);
  });
}
