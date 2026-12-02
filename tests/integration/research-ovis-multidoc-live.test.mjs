import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {cpus, loadavg, totalmem} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {PDFDocument, StandardFonts} from 'pdf-lib';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const seconds = ms => Number((ms / 1000).toFixed(3));
const mean = numbers => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
const fixtures = {
  sparse: ['Field note', 'The lake was calm.'],
  dense: ['Weekly field report', 'Lake survey, 18 May 2020', 'Water temperature was 16 degrees.',
    'Station A recorded six samples.', 'Station B recorded seven samples.',
    'The afternoon wind was light.', 'Both stations closed at sunset.']
};
const sourceDigests = {
  sparse: '57e55da352e75901d7aedda11f024c92b3ed4456b132ef5bcd318375682ad160',
  dense: 'a2b019737dddab72de28ef189456fdca74656146f67f05c1f46022a604e78ba7'
};

async function sourcePdf(name) {
  const pdf = await PDFDocument.create({updateMetadata: false});
  const page = pdf.addPage([360, 260]), font = await pdf.embedFont(StandardFonts.Helvetica);
  fixtures[name].forEach((line, i) => page.drawText(line, {font, x: 24, y: 222 - i * 26, size: i ? 12 : 18}));
  return Buffer.from(await pdf.save({useObjectStreams: false}));
}

test('both scheduled sources are distinct reproducible single-page PDFs', async () => {
  for (const name of Object.keys(fixtures)) {
    const bytes = await sourcePdf(name);
    assert.equal(sha256(bytes), sourceDigests[name]);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
  }
});

// One entry bundle ensures the test drives the same singleton coordinator as every toolchain stage.
async function liveHarness(bundle) {
  await Promise.all([
    build({stdin: {contents: [
      "export {ResearchToolchain} from './toolchain';",
      "export {ResearchProcessingObserver} from './processing-trace';",
      "export {collectDocumentContent} from './document-files';",
      "export {hasUnprovenResearchProcessExit} from './process-exit-state';",
      "export {setResearchProcessResourcePolicy} from './process-runner';",
      "export {ToolResourceCoordinator} from '../../services/deep-agent/tool-resource-coordinator';"
    ].join('\n'), resolveDir: resolve('src/main/plugins/research'), sourcefile: 'ovis-multidoc-fixture.ts'},
      bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: join(bundle, 'multidoc.mjs')}),
    build({entryPoints: ['src/main/plugins/research/research-job-cli.ts'], bundle: true, platform: 'node', format: 'esm',
      packages: 'external', outfile: join(bundle, 'research-job-cli.js')})
  ]);
  return import(pathToFileURL(join(bundle, 'multidoc.mjs')));
}

// Observe successful real process leases. The underlying coordinator grants, queues and releases them normally.
function observeLeases(t, Coordinator) {
  const leases = [], coordinators = new Set();
  const acquire = Coordinator.prototype.acquireResearchProcess;
  t.mock.method(Coordinator.prototype, 'acquireResearchProcess', async function(request, ...args) {
    const lease = await acquire.call(this, request, ...args);
    if (!request.ovisDocument) return lease;
    const interval = {document: request.ovisDocument, gpu: request.gpu, start: performance.now(), end: null};
    coordinators.add(this);
    leases.push(interval);
    return {...lease, release() {
      interval.end ??= performance.now();
      return lease.release();
    }};
  });
  return {leases, coordinators};
}

function leaseMeasurements(leases) {
  assert.ok(leases.every(i => i.end > i.start));
  const documents = new Set(leases.map(i => i.document));
  assert.equal(documents.size, 2);
  for (const document of documents) {
    assert.deepEqual(leases.filter(i => i.document === document).map(i => i.gpu), [false, true, false],
      'each document must run prepare, inference and finish in its own real processes');
  }
  const gpu = leases.filter(i => i.gpu), cpu = leases.filter(i => !i.gpu);
  assert.ok(gpu[0].end <= gpu[1].start, 'two workers held the GPU simultaneously');
  let cpuGpuOverlapMs = 0;
  for (const c of cpu) for (const g of gpu) {
    if (c.document !== g.document) cpuGpuOverlapMs += Math.max(0, Math.min(c.end, g.end) - Math.max(c.start, g.start));
  }
  return {gpuWorkers: gpu.length, maxConcurrentGpu: 1, gpuHeldSeconds: seconds(gpu.reduce((n, g) => n + g.end - g.start, 0)),
    crossDocumentCpuGpuSeconds: seconds(cpuGpuOverlapMs)};
}

async function pageEvidence(outputDir, parsed, {coordinates, data}, receiptSha256) {
  const manifestBytes = await readFile(join(outputDir, parsed.sourceCapture.path));
  assert.equal(sha256(manifestBytes), parsed.sourceCapture.sha256);
  const {process: execution, ...manifest} = JSON.parse(manifestBytes);
  assert.equal(manifest.model.installationReceiptSha256, receiptSha256);
  assert.equal(parsed.device, 'metal');
  assert.equal(parsed.engine, 'ovisocr3-mlx');
  assert.equal(parsed.pageCount, 1);
  assert.deepEqual(manifest.selectedPages, [1]);
  assert.equal(manifest.pages.length, 1);
  assert.ok(execution.admission.holdMs > 0);
  const page = manifest.pages[0];
  for (const asset of [page.image, page.evidence, ...page.crops]) {
    const bytes = await readFile(join(outputDir, asset.path));
    assert.equal(bytes.length, asset.bytes);
    assert.equal(sha256(bytes), asset.sha256);
  }
  const evidence = JSON.parse(await readFile(join(outputDir, page.evidence.path)));
  assert.equal(evidence.inputImageSha256, page.image.sha256);
  assert.equal(sha256(evidence.raw), evidence.rawSha256);
  const {finishReason, tokenIds, generationTokens} = evidence.generation, eos = [248044, 248046];
  assert.equal(finishReason, 'stop');
  assert.equal(tokenIds.length, generationTokens);
  assert.ok(eos.includes(tokenIds.at(-1)) && !tokenIds.slice(0, -1).some(token => eos.includes(token)));
  assert.ok(evidence.blocks.length > 0 && parsed.content.trim());
  assert.deepEqual(coordinates.pages, [{page: 1, frame: evidence.frame}]);
  const structured = await readFile(join(outputDir, coordinates.artifact.path));
  assert.equal(sha256(structured), coordinates.artifact.sha256);
  assert.equal(structured.length, coordinates.artifact.size);
  assert.equal(sha256(JSON.stringify(data.content)), coordinates.parseHash);
  // Per-run provenance includes timings in manifest.process. Validate the resulting digest chain above;
  // compare all scientific content, including coordinates and raw token IDs, across independent runs.
  const {sourceCapture, ...content} = data.content;
  assert.equal(sourceCapture.sha256, parsed.sourceCapture.sha256);
  return {manifest, evidence, content, coordinateFrameContract: coordinates.contractVersion,
    coordinateSource: coordinates.sourceHash, coordinatePages: coordinates.pages, structuredPath: coordinates.artifact.path,
    outputPath: data.outputPath, files: data.files};
}

async function snapshotModel(root) {
  const directory = join(root, 'ovisocr3');
  const selection = await readFile(join(directory, 'active.json'));
  const {generation, identity} = JSON.parse(selection);
  assert.match(generation, /^[a-zA-Z0-9_-]+$/u);
  const receiptSha256 = sha256(await readFile(join(directory, generation, 'receipt.json')));
  assert.equal(receiptSha256, identity.installationReceiptSha256);
  return {selection: sha256(selection), receiptSha256, entries: (await readdir(directory)).sort()};
}

const enabled = process.env.ROC_OVIS_VERIFY_MULTIDOC === '1';
test('compare serial and overlapping full parses of distinct PDFs on real Metal', {skip: !enabled}, async t => {
  assert.ok(process.versions.electron, 'run with ELECTRON_RUN_AS_NODE=1 and the project Electron executable');
  assert.ok(process.env.ROC_OVIS_VERIFY_MODELS, 'set ROC_OVIS_VERIFY_MODELS to the installed model root');
  const models = await realpath(process.env.ROC_OVIS_VERIFY_MODELS), model = await snapshotModel(models);
  const fixtureBytes = new Map(await Promise.all(Object.keys(fixtures).map(async name => [name, await sourcePdf(name)])));
  await mkdir('.runtime/tmp', {recursive: true});
  const bundle = await mkdtemp(resolve('.runtime/tmp/ovis-multidoc-live-'));
  const scratch = await mkdtemp('/private/tmp/roc-ovis-multidoc-live-');
  let api, keepWorkspace = false;
  try {
    api = await liveHarness(bundle);
    const audit = observeLeases(t, api.ToolResourceCoordinator);
    const toolchain = new api.ResearchToolchain(null, models, {pythonRoot: scratch, specification: resolve('resources/ovis-ocr')});
    const baseline = new Map(), rounds = [];
    for (const [index, allowOvisOverlap] of [false, true, true, false].entries()) {
      const mode = allowOvisOverlap ? 'overlap' : 'serial', order = Object.keys(fixtures);
      if (index >= 2) order.reverse();
      api.setResearchProcessResourcePolicy({background: false, pressure: false, allowOvisOverlap});
      const events = [], log = (_, event) => {if (event.state === 'ready') events.push(event);};
      const observer = new api.ResearchProcessingObserver({info: log, warn: log});
      const signal = AbortSignal.timeout(300_000);
      const inputs = await Promise.all(order.map(async name => {
        const projectRoot = join(scratch, 'round-' + index, name), jobDir = join(projectRoot, 'job');
        await mkdir(jobDir, {recursive: true});
        const bytes = fixtureBytes.get(name), expectedSourceHash = sha256(bytes), sourcePath = join(projectRoot, 'source.pdf');
        await writeFile(sourcePath, bytes, {flag: 'wx'});
        return {projectRoot, jobDir, sourcePath, expectedSourceHash, outputDir: join(jobDir, 'output'), signal,
          options: {...toolchain.defaultParseOptions('application/pdf'), tier: 'complete'}, admission: {projectId: null, priority: 'user'},
          trace: observer.trace({trace_id: name, source_hash: expectedSourceHash})};
      }));
      const leasesBefore = audit.leases.length, loadBefore = loadavg()[0];
      const start = performance.now();
      const completed = await Promise.allSettled(inputs.map(async input => {
        const parsed = await toolchain.parseDocument(input);
        const collected = await api.collectDocumentContent(input.projectRoot, input.outputDir, parsed, signal);
        return {parsed, collected, readyMs: performance.now() - start};
      }));
      const wallMs = performance.now() - start, loadAfter = loadavg()[0];
      const failures = completed.filter(result => result.status === 'rejected').map(result => result.reason);
      keepWorkspace = failures.some(api.hasUnprovenResearchProcessExit);
      if (failures.length) throw new AggregateError(failures, 'real Ovis document parse failed', {cause: failures[0]});
      const evidence = [];
      for (const [i, {value: {parsed, collected}}] of completed.entries()) {
        const name = order[i], document = await pageEvidence(inputs[i].outputDir, parsed, collected, model.receiptSha256);
        if (baseline.has(name)) assert.deepEqual(document, baseline.get(name), name + ' scientific output differs');
        else baseline.set(name, document);
        evidence.push({name, source: parsed.sourceHash, tokens: document.evidence.generation.tokenIds.length,
          eos: document.evidence.generation.tokenIds.at(-1), raw: document.evidence.rawSha256, image: document.evidence.inputImageSha256});
      }
      for (const stage of ['ovis_document_admission_wait', 'ovis_model_verify', 'parse_admission_wait', 'pdf_page_render']) {
        assert.equal(events.filter(event => event.stage === stage).length, 2, stage);
      }
      assert.equal(events.filter(event => event.stage === 'ovis_shared_wait').length, 0);
      assert.equal(audit.coordinators.size, 1);
      assert.deepEqual([...audit.coordinators][0].researchProcesses, {active: 0, queued: 0, cleanupUnresolved: false});
      const leases = leaseMeasurements(audit.leases.slice(leasesBefore));
      if (!allowOvisOverlap) assert.equal(leases.crossDocumentCpuGpuSeconds, 0);
      const readyMs = completed.map(result => result.value.readyMs);
      const round = {round: index + 1, mode, order, pairSeconds: seconds(wallMs), firstReadySeconds: seconds(Math.min(...readyMs)),
        readySeconds: Object.fromEntries(order.map((name, i) => [name, seconds(readyMs[i])])),
        modelVerifySumSeconds: seconds(events.filter(event => event.stage === 'ovis_model_verify').reduce((n, e) => n + e.durationMs, 0)),
        loadBefore, loadAfter, ...leases};
      rounds.push(round);
      console.log(JSON.stringify({round, ...(index === 0 ? {evidence, receiptSha256: model.receiptSha256} : {})}));
    }
    assert.ok(rounds.some(r => r.mode === 'overlap' && r.crossDocumentCpuGpuSeconds > 0), 'no observed CPU/GPU overlap');
    assert.deepEqual(await snapshotModel(models), model, 'model selection, installed receipt or reservation failed to return to baseline');
    const summary = Object.fromEntries(['serial', 'overlap'].map(mode => {
      const runs = rounds.filter(r => r.mode === mode), pair = mean(runs.map(r => r.pairSeconds));
      return [mode, {meanPairSeconds: pair, documentsPerMinute: 120 / pair, meanFirstReadySeconds: mean(runs.map(r => r.firstReadySeconds))}];
    }));
    t.diagnostic(JSON.stringify({summary, host: {cpu: cpus()[0].model, cores: cpus().length, memoryGiB: totalmem() / 1024 ** 3},
      pairSpeedup: summary.serial.meanPairSeconds / summary.overlap.meanPairSeconds}));
  } finally {
    api?.setResearchProcessResourcePolicy({background: false, pressure: false, allowOvisOverlap: false});
    if (keepWorkspace) t.diagnostic('Retained unresolved process inputs at ' + scratch + ' and ' + bundle);
    else await Promise.all([rm(bundle, {recursive: true, force: true}), rm(scratch, {recursive: true, force: true})]);
  }
});
