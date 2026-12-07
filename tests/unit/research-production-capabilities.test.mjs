import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';

const compiled = await build({
  stdin: {contents: `
    export {registerResearchProductionCapabilities} from './src/main/plugins/research/production-capabilities';
    export {toRocError} from './src/main/services/errors';
  `, resolveDir: process.cwd(), loader: 'ts'},
  bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  plugins: [{name: 'unused-electron-dialog', setup(builder) {
    builder.onResolve({filter: /^electron$/}, () => ({path: 'electron', namespace: 'fixture'}));
    builder.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: 'export const dialog = {};', loader: 'js'}));
  }}]
});
const {registerResearchProductionCapabilities, toRocError} = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

function downloadHandler(error) {
  const handlers = new Map();
  registerResearchProductionCapabilities({pluginId: '@roc/plugin-research', capabilities: {
    register: (_pluginId, capability, handler) => handlers.set(capability.name, handler)
  }}, {}, {downloadModels: async pack => {
    assert.equal(pack, 'complete');
    throw error;
  }});
  return handlers.get('research.models.download');
}

for (const code of ['research_python_runtime_integrity_failed', 'research_python_runtime_protection_failed']) {
test(`complete download reports ${code} through IPC instead of a generic internal error`, async () => {
  const failure = new Error(code);
  await assert.rejects(downloadHandler(failure)({pack: 'complete'}), error => {
    const result = toRocError(error);
    assert.equal(result.code, failure.message);
    assert.equal(result.category, 'degraded');
    assert.equal(result.retryable, false);
    assert.match(result.message, /Python.*运行环境/u);
    assert.doesNotMatch(result.message, /内部错误/u);
    assert.equal(error.cause, failure);
    return true;
  });
});
}

test('unknown model download exceptions retain the internal-error boundary', async () => {
  const failure = new Error('unexpected fixture failure');
  await assert.rejects(downloadHandler(failure)({pack: 'complete'}), error => {
    assert.equal(error, failure);
    assert.equal(toRocError(error).code, 'internal_error');
    return true;
  });
});
