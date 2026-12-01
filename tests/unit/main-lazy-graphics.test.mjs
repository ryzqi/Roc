import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

test('main startup keeps PDF and native graphics packages behind demand imports', async () => {
  const {metafile} = await build({
    entryPoints: ['src/main/index.ts'],
    outdir: '.runtime/tmp/main-lazy-graphics',
    bundle: true, splitting: true, platform: 'node', format: 'esm', packages: 'external',
    loader: {'.c': 'text'}, write: false, metafile: true, logLevel: 'silent'
  });
  const outputs = metafile.outputs;
  const entry = Object.keys(outputs).find(path => outputs[path].entryPoint === 'src/main/index.ts');
  assert.ok(entry, 'production main entry must be present');
  const pending = [entry], seen = new Set(), graphics = new Set();
  while (pending.length) {
    const path = pending.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    assert.ok(outputs[path], `missing bundled dependency: ${path}`);
    for (const dependency of outputs[path].imports) {
      if (dependency.kind === 'dynamic-import') continue;
      if (dependency.external) {
        if (/^(?:@napi-rs\/canvas|pdfjs-dist|pdf-lib)(?:\/|$)/u.test(dependency.path)) {
          graphics.add(dependency.path);
        }
      } else pending.push(dependency.path);
    }
  }
  assert.deepEqual([...graphics].sort(), [], 'opening the app must not initialize unused PDF/native graphics runtimes');
});

async function imageFixture(t) {
  await mkdir('.runtime/tmp', {recursive: true});
  const root = await mkdtemp(join(process.cwd(), '.runtime/tmp/graphics-lifecycle-'));
  const key = `graphics-lifecycle:${randomUUID()}`;
  const state = {loads: 0, canvases: [], decode: async () => ({}), encode: async () => Buffer.from('resized')};
  globalThis[key] = state;
  t.after(async () => {delete globalThis[key]; await rm(root, {recursive: true, force: true});});
  const outfile = join(root, 'image.mjs');
  await build({
    entryPoints: ['src/main/plugins/research/scientific-context-image.ts'], outfile,
    bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    plugins: [{name: 'native-graphics-lifecycle', setup(builder) {
      builder.onResolve({filter: /^@napi-rs\/canvas$/}, () => ({path: 'canvas', namespace: 'graphics-fixture'}));
      builder.onLoad({filter: /.*/, namespace: 'graphics-fixture'}, () => ({contents: `
        const state = globalThis[${JSON.stringify(key)}];
        state.loads += 1;
        export const loadImage = (...args) => state.decode(...args);
        export const createCanvas = (width, height) => {
          const canvas = {width, height, getContext: () => ({drawImage() {}}), encode: () => state.encode()};
          state.canvases.push(canvas);
          return canvas;
        };
      `}));
    }}]
  });
  return {state, ...await import(pathToFileURL(outfile).href)};
}

test('inference image passthrough avoids native loading and honors cancellation', async t => {
  const {state, scientificInferenceImage} = await imageFixture(t);
  const asset = {image: {width: 100, height: 100}, bytes: Buffer.from('already-small')};
  assert.equal(state.loads, 0);
  assert.equal(await scientificInferenceImage(asset, new AbortController().signal), asset.bytes);
  assert.equal(state.loads, 0);
  const cancelled = new AbortController();
  cancelled.abort(new Error('fixture_cancelled'));
  await assert.rejects(scientificInferenceImage(asset, cancelled.signal), /fixture_cancelled/u);
  assert.equal(state.loads, 0);
});

test('inference resize releases native canvas on success, decode/encode failure and cancellation', async t => {
  const {state, scientificInferenceImage} = await imageFixture(t);
  const asset = {image: {width: 3200, height: 2000}, bytes: Buffer.from('source')};
  for (const outcome of ['success', 'decode_failed', 'encode_failed', 'decode_cancelled', 'encode_cancelled']) {
    const controller = new AbortController();
    state.decode = async () => {
      if (outcome === 'decode_failed') throw new Error(outcome);
      if (outcome === 'decode_cancelled') controller.abort(new Error(outcome));
      return {};
    };
    state.encode = async () => {
      if (outcome === 'encode_failed') throw new Error(outcome);
      if (outcome === 'encode_cancelled') controller.abort(new Error(outcome));
      return Buffer.from('resized');
    };
    const result = scientificInferenceImage(asset, controller.signal);
    if (outcome === 'success') assert.deepEqual(await result, Buffer.from('resized'));
    else await assert.rejects(result, new RegExp(outcome, 'u'));
    assert.ok(state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0), outcome);
  }
  assert.equal(state.loads, 1);
});
