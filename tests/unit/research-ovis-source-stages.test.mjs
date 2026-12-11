import {tmpdir} from 'node:os';
import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let capture, adapter, contract;
before(async () => {
  [capture, adapter, contract] = await Promise.all(['ovis-source-artifact', 'ovis-document-adapter', 'ovis-stage-contract'].map(name =>
    importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node',
      external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs'], tempDir: '.runtime/tmp'})));
});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = {engine: 'ovisocr3-mlx', revision: '702a71f233a208be050b12779ee29fdd1eb2dab3',
  quantization: '8bit', groupSize: 64, visionPrecision: 'bfloat16', device: 'metal',
  installationReceiptSha256: 'a'.repeat(64), inferenceSha256: 'b'.repeat(64),
  promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};
const absent = path => assert.rejects(access(path), {code: 'ENOENT'});
async function fixture(operation) {
  const root = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'roc-ovis-source-stages-'));
  try {
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let page = 1; page <= 3; page++) pdf.addPage([200, 240]).drawText(`Source page ${page}`, {font, x: 20, y: 120, size: 12});
    const sourcePath = join(root, 'source.pdf'); await writeFile(sourcePath, await pdf.save());
    const controller = new AbortController();
    const input = {projectRoot: root, sourcePath, outputDir: join(root, 'output'), sourceKind: 'pdf', pages: [1, 3],
      expectedSourceHash: hash(await readFile(sourcePath)), installation: {root, pythonBase: root, inferenceScript: join(root, 'unused.py'), identity},
      signal: controller.signal, timeoutMs: 60000, admission: {projectId: 'stages', priority: 'user', resourceClass: 'parse'}};
    await operation({root, input, controller});
  } finally {await rm(root, {recursive: true, force: true});}
}
async function respond(request) {
  for (const [index, {binding}] of request.pages.entries()) {
    const raw = JSON.stringify([{category: 'text', content: `Generated page ${binding.frame.page}`, bbox: [20, 20, 800, 200]}]);
    const page = adapter.adaptOvisPage(Buffer.from(raw), {protocolVersion: 1, sourceHash: binding.sourceHash,
      inputImageSha256: binding.inputImageSha256, page: binding.frame.page, width: binding.frame.width, height: binding.frame.height,
      model: binding.model, rawSha256: hash(raw), generation: {finishReason: 'stop', generationTokens: 2, tokenIds: [17, 248046]}}, binding);
    await request.onPage(page, index);
  }
  return {pages: [], process: {exitCode: 0, stdout: '', stderr: ''}};
}

test('preparation crosses a JSON handoff without native text or premature publication; finish preserves evidence', async () => {
  await fixture(async ({input}) => {
    const prepared = JSON.parse(JSON.stringify(await capture.prepareOvisSource(input)));
    assert.equal(prepared.protocolVersion, 1); assert.equal(prepared.pageCount, 3);
    assert.deepEqual(prepared.requests.map(page => page.binding.frame.page), [1, 3]);
    assert.ok(Buffer.byteLength(JSON.stringify(prepared)) < 32 * 1024);
    assert.ok(!JSON.stringify(prepared).includes('Source page'));
    await absent(join(input.outputDir, 'manifest.json'));
    await absent(join(input.outputDir, 'evidence'));
    const result = await capture.finishOvisSource(input, prepared, respond);
    assert.deepEqual(result.selectedPages, [1, 3]);
    const evidence = JSON.parse(await readFile(join(input.outputDir, result.pages[1].evidence.path), 'utf8'));
    assert.ok(evidence.native.text.includes('Source page 3'));
    assert.equal(JSON.parse(evidence.raw)[0].content, 'Generated page 3');
    await absent(join(input.outputDir, 'native'));
    assert.deepEqual(JSON.parse(await readFile(join(input.outputDir, 'manifest.json'), 'utf8')), result);
  });
});

test('prepared manifests reject forged paths, identities, budgets and selection before consuming model output', async () => {
  const mutations = [
    value => {value.requests[0].imagePath = '/private/tmp/foreign.png';},
    value => {value.rendered[0].image.path = '../foreign.png';},
    value => {value.job.root = '/private/tmp';},
    value => {value.job.sourceHash = 'c'.repeat(64);},
    value => {value.outputIdentity.ino++;},
    value => {value.requests[0].binding.model.inferenceSha256 = 'c'.repeat(64);},
    value => {value.requests[1].binding.frame.page = 1;},
    value => {value.requests[0].binding.frame.width++;},
    value => {value.rendered[0].native = null;},
    value => {value.totalBytes--;},
    value => {value.extra = true;}
  ];
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input);
    for (const mutate of mutations) {
      const value = structuredClone(prepared); mutate(value);
      await assert.rejects(capture.finishOvisSource(input, value, () => assert.fail('inference must not start')));
      await access(input.outputDir); await absent(join(input.outputDir, 'manifest.json'));
    }
  });
});

test('finish rechecks source, raster and native hashes before accepting model output', async () => {
  for (const target of ['source', 'image', 'native']) await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input);
    const path = target === 'source' ? input.sourcePath : join(input.outputDir, prepared.rendered[0][target].path);
    await writeFile(path, 'changed');
    await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('inference must not start')), /changed/);
    await absent(input.outputDir); await access(input.sourcePath);
  });
});

test('finish cancellation cleans owned capture; uncertain exit retains it; replacement directories survive', async () => {
  await fixture(async ({input, controller}) => {
    const prepared = await capture.prepareOvisSource(input); controller.abort();
    await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('inference must not start')), {name: 'AbortError'});
    await absent(input.outputDir); await access(input.sourcePath);
  });
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input);
    const failure = Object.assign(new Error('uncertain exit'), {code: 'research_process_kill_failed'});
    await assert.rejects(capture.finishOvisSource(input, prepared, async () => {throw failure;}), error => error === failure);
    await access(prepared.requests[0].imagePath); await absent(join(input.outputDir, 'manifest.json'));
  });
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input);
    await rename(input.outputDir, `${input.outputDir}-original`); await mkdir(input.outputDir);
    await writeFile(join(input.outputDir, 'keep'), 'replacement');
    await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('inference must not start')));
    assert.equal(await readFile(join(input.outputDir, 'keep'), 'utf8'), 'replacement');
    await access(join(`${input.outputDir}-original`, prepared.rendered[0].image.path));
  });
});

test('empty or oversized schema input rejects through safeParse without throwing', async () => {
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input);
    for (const mutate of [
      value => {value.requests = []; value.rendered = [];},
      value => {value.pageCount = 10_001;},
      value => {value.requests[0].binding.frame = {kind: 'image', page: 1, unit: 'raster-pixel', coordinateOrigin: 'TOPLEFT', width: 5001, height: 5000};}
    ]) {
      const value = structuredClone(prepared); mutate(value);
      assert.equal(contract.ovisPreparedSourceSchema.safeParse(value).success, false);
    }
  });
});

test('finish rejects asset links without following them or deleting unclaimed output', async () => {
  for (const mode of ['symlink', 'hardlink']) await fixture(async ({root, input}) => {
    const prepared = await capture.prepareOvisSource(input), path = prepared.requests[0].imagePath;
    const original = await readFile(path), foreign = join(root, 'foreign.png');
    await writeFile(foreign, original); await rm(path);
    await (mode === 'symlink' ? symlink(foreign, path) : link(foreign, path));
    await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('inference must not start')));
    await access(input.outputDir); assert.deepEqual(await readFile(foreign), original);
  });
});

test('finish checks the PNG dimensions against even internally valid forged frames', async () => {
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input), frame = prepared.requests[0].binding.frame;
    frame.width++; frame.viewport.width++;
    await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('inference must not start')), /input_changed/);
    await absent(input.outputDir);
  });
});

test('a repeated or concurrent finish cannot delete another finish or its completed artifact', async () => {
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input);
    let begin, release;
    const started = new Promise(resolve => {begin = resolve;});
    const blocked = new Promise(resolve => {release = resolve;});
    const running = capture.finishOvisSource(input, prepared, async request => {
      begin(); await blocked; return await respond(request);
    });
    try {
      await started;
      await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('second inference must not start')));
      await access(prepared.requests[0].imagePath);
    } finally {release();}
    await running;
    const before = await readFile(join(input.outputDir, 'manifest.json'));
    await assert.rejects(capture.finishOvisSource(input, prepared, () => assert.fail('second inference must not start')), /already_exists/);
    assert.deepEqual(await readFile(join(input.outputDir, 'manifest.json')), before);
  });
});

test('a replacement made during finishing survives cleanup and preserves the primary cause', async () => {
  await fixture(async ({input}) => {
    const prepared = await capture.prepareOvisSource(input), failure = new Error('controlled model failure');
    await assert.rejects(capture.finishOvisSource(input, prepared, async () => {
      await rename(input.outputDir, `${input.outputDir}-original`); await mkdir(input.outputDir);
      await writeFile(join(input.outputDir, 'keep'), 'replacement'); throw failure;
    }), error => error instanceof AggregateError && error.cause === failure && error.errors[0] === failure);
    assert.equal(await readFile(join(input.outputDir, 'keep'), 'utf8'), 'replacement');
    await access(join(`${input.outputDir}-original`, prepared.rendered[0].image.path));
  });
});
