import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access, link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {before, test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const model = {engine: 'ovisocr3-mlx', revision: '702a71f233a208be050b12779ee29fdd1eb2dab3',
  quantization: '8bit', groupSize: 64, visionPrecision: 'bfloat16', device: 'metal',
  installationReceiptSha256: 'a'.repeat(64), inferenceSha256: 'b'.repeat(64),
  promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};
let SharedOvisParses, ResearchToolchain;
before(async () => {
  ({SharedOvisParses} = await importTypeScriptModule('src/main/plugins/research/ovis-shared-parse.ts', {platform: 'node', tempDir: '.runtime/tmp'}));
  ({ResearchToolchain} = await importTypeScriptModule('src/main/plugins/research/toolchain.ts', {platform: 'node', tempDir: '.runtime/tmp'}));
});

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'roc-test-shared-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const shared = new SharedOvisParses();
  return {shared, async caller(name, {bytes = 'PDF', extension = '.pdf', ...changes} = {}) {
    const projectRoot = join(root, name), jobDir = join(projectRoot, 'job');
    await mkdir(jobDir, {recursive: true});
    const sourcePath = join(projectRoot, 'original' + extension);
    await writeFile(sourcePath, bytes);
    const controller = new AbortController(), joined = Promise.withResolvers();
    return {controller, joined: joined.promise, input: {projectRoot, jobDir, sourcePath, outputDir: join(jobDir, 'output'),
      expectedSourceHash: hash(bytes), pages: null, model, signal: controller.signal, ...changes,
      trace: {run(stage, wait) {assert.equal(stage, 'ovis_shared_wait'); joined.resolve(); return wait();}}}};
  }};
}

async function writeOutput(paths) {
  const {outputDir, sourcePath} = paths;
  const body = Buffer.from('{"content":"text"}');
  await mkdir(join(outputDir, 'artifacts'), {recursive: true});
  await writeFile(join(outputDir, 'artifacts/structured.json'), body);
  await writeFile(join(outputDir, 'manifest.json'), '{"status":"completed"}');
  const info = await lstat(outputDir);
  return {protocolVersion: 1, engine: model.engine, parserFingerprint: 'c'.repeat(64),
    sourceHash: hash(await readFile(sourcePath)), outputIdentity: {dev: info.dev, ino: info.ino},
    artifact: {path: 'artifacts/structured.json', bytes: body.length, sha256: hash(body)}};
}

function controlledProducer() {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const calls = [];
  return {entered: entered.promise, gate, calls, async produce(paths, signal) {
    calls.push({paths, signal}); entered.resolve(paths); await gate.promise;
    signal.throwIfAborted(); return writeOutput(paths);
  }};
}
const missing = path => assert.rejects(access(path), {code: 'ENOENT'});

test('two independently verified sources share one generation and receive independent files and receipts', async t => {
  const {shared, caller} = await fixture(t);
  const a = await caller('library'), b = await caller('index'), worker = controlledProducer();
  const first = shared.parse(a.input, worker.produce);
  const paths = await worker.entered;
  const second = shared.parse(b.input, worker.produce);
  await b.joined; worker.gate.resolve();
  const receipts = await Promise.all([first, second]);
  assert.equal(worker.calls.length, 1);
  assert.deepEqual(receipts[0].artifact, receipts[1].artifact);
  assert.notDeepEqual(receipts[0].outputIdentity, receipts[1].outputIdentity);
  const asset = receipt => receipt.artifact.path;
  for (const [i, subscriber] of [a, b].entries()) {
    const {dev, ino} = await lstat(subscriber.input.outputDir);
    assert.deepEqual(receipts[i].outputIdentity, {dev, ino});
    assert.equal(await readFile(join(subscriber.input.outputDir, 'manifest.json'), 'utf8'), '{"status":"completed"}');
  }
  await writeFile(join(a.input.outputDir, asset(receipts[0])), 'changed');
  assert.equal(hash(await readFile(join(b.input.outputDir, asset(receipts[1])))), receipts[1].artifact.sha256);
  await missing(paths.projectRoot);
});

test('initiating caller can cancel and delete its source while the remaining caller completes', async t => {
  const {shared, caller} = await fixture(t);
  const a = await caller('library'), b = await caller('index'), worker = controlledProducer();
  const first = assert.rejects(shared.parse(a.input, worker.produce), {name: 'AbortError'});
  await worker.entered;
  const second = shared.parse(b.input, worker.produce);
  await b.joined; a.controller.abort(); await first;
  assert.equal(worker.calls[0].signal.aborted, false);
  await rm(a.input.projectRoot, {recursive: true});
  worker.gate.resolve();
  assert.equal((await second).sourceHash, b.input.expectedSourceHash);
  assert.equal(worker.calls.length, 1);
});

test('last subscriber waits for exit before reclaiming the producer workspace', async t => {
  const {shared, caller} = await fixture(t), a = await caller('library');
  const entered = Promise.withResolvers(), stopping = Promise.withResolvers(), exited = Promise.withResolvers();
  let returned = false;
  const wait = assert.rejects(shared.parse(a.input, async (paths, signal) => {
    signal.addEventListener('abort', () => stopping.resolve(), {once: true});
    entered.resolve(paths);
    await exited.promise;
    signal.throwIfAborted();
  }), {name: 'AbortError'}).then(() => {returned = true;});
  const paths = await entered.promise; a.controller.abort(); await stopping.promise;
  await access(paths.sourcePath); assert.equal(returned, false);
  exited.resolve(); await wait; await missing(paths.projectRoot);
});

test('unproven worker exit retains only the private workspace and does not publish', async t => {
  const {shared, caller} = await fixture(t), a = await caller('library');
  let workspace;
  await assert.rejects(shared.parse(a.input, async paths => {
    workspace = paths.projectRoot;
    throw Object.assign(new Error('unproven worker exit'), {code: 'research_process_kill_failed'});
  }), /unproven worker exit/);
  t.after(() => rm(workspace, {recursive: true, force: true}));
  await access(join(workspace, 'source.pdf'));
  await missing(a.input.outputDir);
});

test('source digests, page selections, extensions and installed identities partition generations', async t => {
  const {shared, caller} = await fixture(t), worker = controlledProducer();
  const changes = [{}, {bytes: 'other'}, {pages: [1, 3]}, {extension: '.png'},
    {model: {...model, inferenceSha256: 'd'.repeat(64)}}, {model: {...model, installationReceiptSha256: 'e'.repeat(64)}}];
  const requests = await Promise.all(changes.map((fields, i) => caller('scope' + i, fields)));
  const started = Promise.withResolvers();
  const calls = requests.map(({input}) => shared.parse(input, (paths, signal) => {
    const result = worker.produce(paths, signal);
    if (worker.calls.length === changes.length) started.resolve();
    return result;
  }));
  await started.promise; worker.gate.resolve(); await Promise.all(calls);
  assert.equal(worker.calls.length, requests.length);
});

test('each subscriber must own matching source bytes at admission and publication', async t => {
  const {shared, caller} = await fixture(t), worker = controlledProducer();
  const a = await caller('library'), b = await caller('index'), outsider = await caller('other', {bytes: 'unrelated'});
  const first = shared.parse(a.input, worker.produce); await worker.entered;
  await assert.rejects(shared.parse({...outsider.input, expectedSourceHash: a.input.expectedSourceHash}, worker.produce),
    /research_document_source_changed/);
  const second = assert.rejects(shared.parse(b.input, worker.produce), /research_document_source_changed/);
  await b.joined; await writeFile(b.input.sourcePath, 'edited'); worker.gate.resolve();
  await Promise.all([first, second]); assert.equal(worker.calls.length, 1);
  await missing(b.input.outputDir); await access(join(a.input.outputDir, 'manifest.json'));
});

test('changed structured bytes and linked files cannot publish a completion marker', async t => {
  const {shared, caller} = await fixture(t);
  for (const corruption of ['digest', 'symlink', 'hardlink']) {
    const a = await caller(corruption);
    await assert.rejects(shared.parse(a.input, async paths => {
      const receipt = await writeOutput(paths);
      if (corruption === 'digest') receipt.artifact.sha256 = '0'.repeat(64);
      if (corruption === 'symlink') await symlink(paths.sourcePath, join(paths.outputDir, 'linked'));
      if (corruption === 'hardlink') await link(paths.sourcePath, join(paths.outputDir, 'linked'));
      return receipt;
    }), corruption === 'digest' ? /research_document_result_artifact_changed/ : /research_ovis_file_invalid/);
    await missing(a.input.outputDir);
  }
});

test('existing outputs and a replaced recipient job are preserved', async t => {
  const {shared, caller} = await fixture(t), existing = await caller('existing'), replaced = await caller('replaced');
  await mkdir(existing.input.outputDir); await writeFile(join(existing.input.outputDir, 'owned'), 'original');
  await assert.rejects(shared.parse(existing.input, writeOutput), {code: 'EEXIST'});
  assert.equal(await readFile(join(existing.input.outputDir, 'owned'), 'utf8'), 'original');
  const worker = controlledProducer();
  const run = assert.rejects(shared.parse(replaced.input, worker.produce), /research_ovis_output_changed/);
  await worker.entered;
  await rename(replaced.input.jobDir, replaced.input.jobDir + '-old');
  await mkdir(replaced.input.jobDir);
  worker.gate.resolve(); await run;
  await missing(replaced.input.outputDir);
});

test('toolchain canonicalizes equivalent page requests and gives forced reparse its own worker', async t => {
  const {caller} = await fixture(t), toolchain = new ResearchToolchain(null);
  toolchain.models.ovis = async () => ({status: async () => ({identity: model})});
  const worker = controlledProducer();
  toolchain.parseCompleteDocument = worker.produce;
  const a = await caller('library'), b = await caller('index'), c = await caller('explicit');
  const input = (caller, pageRange, force) => ({...caller.input, options: {tier: 'complete', device: 'cpu', pageRange}, force});
  const first = toolchain.parseDocumentReceipt(input(a, '3,1-2', false)); await worker.entered;
  const second = toolchain.parseDocumentReceipt(input(b, '1-3', false)); await b.joined;
  const forced = toolchain.parseDocumentReceipt(input(c, '1-3', true));
  worker.gate.resolve(); await Promise.all([first, second, forced]);
  assert.equal(worker.calls.length, 2);
});

test('a generation change between model status and acquisition fails before parsing and releases the lease', async t => {
  const {caller} = await fixture(t), toolchain = new ResearchToolchain(null);
  const a = await caller('library');
  let releases = 0;
  toolchain.models.ovis = async () => ({
    status: async () => ({identity: model}),
    acquire: async () => ({installation: {identity: {...model, installationReceiptSha256: 'f'.repeat(64)}},
      release: () => {releases++;}})
  });
  const input = {...a.input, trace: undefined, options: {tier: 'complete', device: 'cpu', pageRange: ''},
    admission: {projectId: null, priority: 'user'}};
  await assert.rejects(toolchain.parseDocumentReceipt(input), /research_ovis_installation_changed/);
  assert.equal(releases, 1);
  await missing(input.outputDir);
});
