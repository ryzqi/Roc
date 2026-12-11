import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api;
before(async () => {api = await importTypeScriptModule('src/main/plugins/research/ovis-worker.ts', {platform: 'node'});});
const hash = value => createHash('sha256').update(value).digest('hex');
const missing = path => assert.rejects(access(path), error => error.code === 'ENOENT');
async function fixture(metadata = {}) {
  const root = await mkdtemp('/private/tmp/roc-ovis-worker-test-');
  const script = join(root, 'infer.py'), receipt = Buffer.from('{}'), code = Buffer.from('# fixture\n');
  await writeFile(script, code); await writeFile(join(root, 'receipt.json'), receipt);
  const identity = {engine: 'ovisocr3-mlx', revision: 'a'.repeat(40),
    quantization: '4bit', groupSize: 64, visionPrecision: 'bfloat16', device: 'metal',
    installationReceiptSha256: hash(receipt), inferenceSha256: hash(code),
    promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1', ...metadata};
  const pages = [];
  for (const page of [3, 7]) {
    const imagePath = join(root, `input-${page}.png`), bytes = Buffer.from(`fake-image-${page}`);
    await writeFile(imagePath, bytes);
    pages.push({imagePath, binding: {sourceHash: 'c'.repeat(64), inputImageSha256: hash(bytes), model: identity,
      frame: {kind: 'image', page, unit: 'raster-pixel', coordinateOrigin: 'TOPLEFT', width: 1000, height: 1500}}});
  }
  const controller = new AbortController();
  return {root, controller, input: {installation: {root, pythonBase: root, inferenceScript: script, identity}, pages,
    admission: {projectId: 'ovis-worker-test', priority: 'user', resourceClass: 'parse'}, timeoutMs: 60000, signal: controller.signal}};
}
async function respond(request) {
  const wire = JSON.parse(request.input), manifestBytes = await readFile(wire.pages), manifest = JSON.parse(manifestBytes);
  await mkdir(wire.output);
  const pages = [];
  for (const page of manifest.pages) {
    const raw = Buffer.from(JSON.stringify([{category: 'text', content: page.id, bbox: [10, 20, 100, 200]}]));
    await writeFile(join(wire.output, `${page.id}.raw.txt`), raw);
    await writeFile(join(wire.output, `${page.id}.tokens.json`), '[100,248046]');
    pages.push({id: page.id, sha256: page.sha256, width: 1000, height: 1500, rawSha256: hash(raw),
      valid: true, errors: [], generationTokens: 2,
      termination: {finishReason: 'stop', eosObserved: true, truncated: false, errors: []}});
  }
  const report = {settings: {temperature: 0, maxTokens: 16384, enableThinking: false, minPixels: 200704,
    maxPixels: 8294400, seed: 0, repetitionPenalty: 1.03, repetitionContextSize: 20}, schemaVersion: 1, status: 'completed', variant: '4bit',
    revision: 'a'.repeat(40), receiptSha256: wire.receiptSha256,
    evaluatorSha256: wire.inferenceSha256, promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1',
    network: 'denied-by-seatbelt', pagesManifestSha256: hash(manifestBytes), pages};
  await writeFile(join(wire.output, 'report.json'), JSON.stringify(report));
  return {report, wire, result: {exitCode: 0, stdout: '', stderr: '',
    resourceUsage: {mode: 'monitored', sampleIntervalMs: 100, samples: 1, observedCpuTimeMs: 1, peakResidentBytes: 1},
    admission: {waitMs: 0, holdMs: 1}}};
}

test('one supervised request binds multiple pages, retains timings and cleans only its own job/Metal cache', async () => {
  const f = await fixture(); let request, calls = 0;
  const timing = {installationVerificationSeconds: 0.25, loadSeconds: 1.5, firstInferenceSeconds: 2.25};
  try {
    const result = await api.runOvisDocumentPages(f.input, async value => {
      request = value; calls++;
      assert.equal(value.networkAccess, 'none'); assert.equal(value.allowGpuAcceleration, true);
      assert.equal(value.metalCompilerCachePath, value.writablePaths[1]);
      assert.deepEqual(value.args.slice(0, 5), ['-I', '-S', '-B', '-X', 'utf8']);
      assert.ok(!value.args.at(-1).includes(f.root));
      assert.ok(value.args.at(-1).indexOf('verify_installation') < value.args.at(-1).indexOf('import mlx.core'));
      assert.equal(value.resourceLimits.maxResidentBytes, 6 * 1024 ** 3);
      assert.deepEqual(value.admission, f.input.admission);
      const {report, wire, result} = await respond(value);
      await writeFile(join(wire.output, 'report.json'), JSON.stringify({...report, ...timing}));
      return result;
    });
    assert.equal(calls, 1); assert.deepEqual(result.pages.map(p => p.frame.page), [3, 7]);
    assert.deepEqual(result.pages.map(p => p.blocks[0].rawContent), ['page-1', 'page-2']);
    assert.deepEqual(result.process.ovisTiming, timing);
    for (const path of request.writablePaths) await missing(path);
    await access(f.root); for (const page of f.input.pages) await access(page.imagePath);
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('worker derives the selected model directory and requires its report variant without a model whitelist', async () => {
  const f = await fixture({quantization: '6bit', revision: 'd'.repeat(40)});
  try {
    for (const mismatch of [false, true]) {
      const run = () => api.runOvisDocumentPages(f.input, async request => {
        assert.ok(request.readablePaths.includes(join(f.root, 'model-6bit')));
        assert.ok(!request.readablePaths.includes(join(f.root, 'model-4bit')));
        const {report, wire, result} = await respond(request);
        report.revision = f.input.installation.identity.revision;
        report.variant = mismatch ? '4bit' : '6bit';
        await writeFile(join(wire.output, 'report.json'), JSON.stringify(report));
        return result;
      });
      if (mismatch) await assert.rejects(run(), /research_ovis_worker_report_invalid/u);
      else assert.equal((await run()).pages.length, 2);
    }
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('the finalizer traces available Python spans for validated source pages', async () => {
  const {ResearchProcessingObserver, processingStageEventSchema, processingTraceWirePrefix} =
    await importTypeScriptModule('src/main/plugins/research/processing-trace.ts', {platform: 'node'});
  const f = await fixture(), events = [], forwarded = [];
  const trace = new ResearchProcessingObserver({info: (_, event) => events.push(event)}).trace({trace_id: 'ocr-timing'});
  const receiver = new ResearchProcessingObserver({info: (_, event) => forwarded.push(event)}).trace({trace_id: 'ocr-timing'});
  const startedAt = '2026-01-02T00:00:00.100Z';
  const timing = {firstTokenSeconds: 0.8, backendPromptSeconds: 0.75, decodeSeconds: 0.2, decodeTokensPerSecond: 5,
    promptTokens: 1300, generationTokens: 2, peakMlxMemoryBytes: 1500, rssSampledPeakBytes: 1800};
  try {
    await api.runOvisDocumentPages({...f.input, onArtifacts: async artifacts => {
      const result = await api.readOvisWorkerOutput({...f.input, trace}, artifacts);
      assert.equal(result.process.ovisTiming, undefined);
    }}, async value => {
      const {report, wire, result} = await respond(value);
      Object.assign(report.pages[1], timing, {inferenceStartedAt: startedAt, seconds: 1.05, processPid: 222,
        rssStartBytes: 900, rssEndBytes: 1000, processLifetimePeakRssStartBytes: 1400, processLifetimePeakRssBytes: 2000,
        cpuUserMicros: 55, cpuSystemMicros: 7});
      await writeFile(join(wire.output, 'report.json'), JSON.stringify(report));
      return result;
    });
    assert.deepEqual(events.map(e => [e.page, e.state]), [[7, 'started'], [7, 'ready']]);
    const [started, ready] = events;
    assert.equal(ready.stage, 'ocr_inference');
    assert.equal(ready.spanId, started.spanId);
    assert.equal(ready.startedAt, startedAt);
    assert.equal(ready.finishedAt, '2026-01-02T00:00:01.150Z');
    assert.equal(ready.durationMs, 1050);
    assert.deepEqual(ready.ovisTiming, timing);
    assert.deepEqual([started.resources.pid, started.resources.residentBytes, started.resources.cpuUserMicros], [222, 900, 0]);
    assert.deepEqual([ready.resources.pid, ready.resources.residentBytes, ready.resources.cpuUserMicros], [222, 1000, 55]);
    assert.equal(processingStageEventSchema.safeParse({...ready, stage: 'native_text_extract'}).success, false);
    receiver.forwardWorker(events.map(event => processingTraceWirePrefix + JSON.stringify(event)).join('\n'));
    assert.deepEqual(forwarded, events);
    assert.ok(!JSON.stringify(events).includes(f.root));
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('wrong or partial page results never return a successful document', async () => {
  for (const mode of ['decoder', 'missing-page', 'reordered', 'manifest', 'model', 'raw', 'source', 'symlink', 'exit']) {
    const f = await fixture(); let request;
    try {
      await assert.rejects(api.runOvisDocumentPages(f.input, async value => {
        request = value;
        const {report, wire, result} = await respond(value);
        if (mode === 'decoder') report.settings.repetitionPenalty = 1.05;
        if (mode === 'missing-page') report.pages.pop();
        if (mode === 'reordered') report.pages.reverse();
        if (mode === 'manifest') report.pagesManifestSha256 = 'e'.repeat(64);
        if (mode === 'model') report.evaluatorSha256 = 'e'.repeat(64);
        if (mode === 'raw') await writeFile(join(wire.output, 'page-2.raw.txt'), '[]');
        if (mode === 'source') await writeFile(f.input.pages[1].imagePath, 'changed');
        if (mode === 'symlink') {
          await rm(join(wire.output, 'page-2.tokens.json'));
          await symlink(join(wire.output, 'page-1.tokens.json'), join(wire.output, 'page-2.tokens.json'));
        }
        if (mode === 'exit') result.exitCode = 2;
        await writeFile(join(wire.output, 'report.json'), JSON.stringify(report));
        return result;
      }), undefined, mode);
      for (const path of request.writablePaths) await missing(path);
    } finally {await rm(f.root, {recursive: true, force: true});}
  }
});

test('invalid output reports the actual source page and safe validation codes before cleaning worker output', async () => {
  const f = await fixture(); let request;
  try {
    await assert.rejects(api.runOvisDocumentPages(f.input, async value => {
      request = value;
      const {report, wire, result} = await respond(value);
      report.status = 'invalid-output';
      report.pages[1].valid = false;
      report.pages[1].errors = ['block[4]:bbox_must_have_positive_area', 'json_invalid: private model output', 'private unexpected detail'];
      await writeFile(join(wire.output, 'report.json'), JSON.stringify(report));
      return {...result, exitCode: 2, stdout: 'private stdout', stderr: 'private stderr'};
    }), error => {
      assert.equal(error.code, 'research_ovis_output_invalid');
      assert.equal(error.exitCode, 2);
      assert.equal(error.stdout, 'private stdout'); assert.equal(error.stderr, 'private stderr');
      assert.deepEqual(error.admission, {waitMs: 0, holdMs: 1});
      assert.equal(error.diagnostics.status, 'invalid-output');
      assert.equal(error.diagnostics.failedPageCount, 1);
      assert.deepEqual(error.diagnostics.pages, [{page: 7, errors: ['block[4]:bbox_must_have_positive_area', 'json_invalid', 'validation_failed'],
        finishReason: 'stop', eosObserved: true, generationTokens: 2}]);
      assert.ok(error.message.includes('7'));
      assert.ok(!JSON.stringify(error.diagnostics).includes('private'));
      return true;
    });
    for (const path of request.writablePaths) await missing(path);
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('truncation is distinct from invalid structure and remains a failed whole document', async () => {
  const f = await fixture(); let handedOff = false;
  try {
    await assert.rejects(api.runOvisDocumentPages({...f.input, onArtifacts: async () => {handedOff = true;}}, async request => {
      const {report, wire, result} = await respond(request);
      report.status = 'invalid-output';
      Object.assign(report.pages[0], {valid: false, errors: ['token_budget_exhausted'], generationTokens: 16384,
        termination: {finishReason: 'length', eosObserved: false, truncated: true, errors: ['token_budget_exhausted']}});
      await writeFile(join(wire.output, 'report.json'), JSON.stringify(report));
      return {...result, exitCode: 2};
    }), error => {
      assert.equal(error.code, 'research_ovis_output_truncated');
      assert.equal(error.diagnostics.pages[0].page, 3);
      assert.equal(error.diagnostics.pages[0].finishReason, 'length');
      return true;
    });
    assert.equal(handedOff, false);
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('missing, malformed or unbound failure reports preserve the process failure and cannot forge page diagnostics', async () => {
  for (const mode of ['missing', 'json', 'model', 'manifest', 'page', 'source', 'symlink']) {
    const f = await fixture();
    try {
      await assert.rejects(api.runOvisDocumentPages(f.input, async request => {
        const {report, wire, result} = await respond(request);
        report.status = 'invalid-output'; report.pages[0].valid = false; report.pages[0].errors = ['document_not_array'];
        if (mode === 'model') report.evaluatorSha256 = 'e'.repeat(64);
        if (mode === 'manifest') report.pagesManifestSha256 = 'e'.repeat(64);
        if (mode === 'page') report.pages[0].id = 'page-200';
        if (mode === 'source') report.pages[0].sha256 = 'e'.repeat(64);
        const reportPath = join(wire.output, 'report.json');
        await writeFile(reportPath, mode === 'json' ? 'invalid json' : JSON.stringify(report));
        if (mode === 'missing' || mode === 'symlink') await rm(reportPath);
        if (mode === 'symlink') await symlink(join(f.root, 'receipt.json'), reportPath);
        return {...result, exitCode: 2, stderr: 'original failure'};
      }), error => {
        assert.equal(error.code, 'research_ovis_worker_failed', mode);
        assert.equal(error.exitCode, 2, mode); assert.equal(error.stderr, 'original failure', mode);
        assert.deepEqual(error.diagnostics, {status: 'unavailable', failedPageCount: 0, pages: []}, mode);
        return true;
      });
    } finally {await rm(f.root, {recursive: true, force: true});}
  }
});

test('page consumers finish before the next page is read and results are not retained', async () => {
  const f = await fixture(); let request, output;
  const consumed = [];
  try {
    const result = await api.runOvisDocumentPages({...f.input, onPage: async (page, index) => {
      consumed.push(page.frame.page);
      await access(output);
      // The second file need not exist until the first consumer has finished.
      if (index === 0) await rename(join(output, 'pending.raw.txt'), join(output, 'page-2.raw.txt'));
    }}, async value => {
      request = value;
      const response = await respond(value); output = response.wire.output;
      await rename(join(output, 'page-2.raw.txt'), join(output, 'pending.raw.txt'));
      return response.result;
    });
    assert.deepEqual(consumed, [3, 7]); assert.deepEqual(result.pages, []);
    for (const path of request.writablePaths) await missing(path);
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('artifact handoff runs after process completion and defers raw decoding to the independent consumer', async () => {
  const f = await fixture(); let request, rawPath, invoked = false;
  try {
    const result = await api.runOvisDocumentPages({...f.input, onArtifacts: async artifacts => {
      invoked = true;
      assert.equal(artifacts.process.exitCode, 0);
      await access(artifacts.output);
      // A damaged raw result must reach the independent reader, not be parsed in the orchestrator.
      await assert.rejects(api.readOvisWorkerOutput(f.input, artifacts));
      await writeFile(rawPath, JSON.stringify([{category: 'text', content: 'page-1', bbox: [10, 20, 100, 200]}]));
      const read = await api.readOvisWorkerOutput(f.input, artifacts);
      assert.deepEqual(read.pages.map(p => p.frame.page), [3, 7]);
    }}, async value => {
      request = value;
      const response = await respond(value);
      rawPath = join(response.wire.output, 'page-1.raw.txt');
      await writeFile(rawPath, 'invalid raw');
      return response.result;
    });
    assert.equal(invoked, true); assert.deepEqual(result.pages, []);
    for (const path of request.writablePaths) await missing(path);
  } finally {await rm(f.root, {recursive: true, force: true});}
});

test('unproven finalizer exit keeps inference artifacts available to the still-running consumer', async () => {
  const f = await fixture(); let request;
  try {
    const failure = Object.assign(new Error('finalizer exit unproven'), {code: 'research_process_kill_failed'});
    await assert.rejects(api.runOvisDocumentPages({...f.input, onArtifacts: async () => {throw failure;}}, async value => {
      request = value; return (await respond(value)).result;
    }), error => error === failure);
    for (const path of request.writablePaths) await access(path);
  } finally {
    for (const path of request?.writablePaths ?? []) await rm(path, {recursive: true, force: true});
    await rm(f.root, {recursive: true, force: true});
  }
});

test('preflight rejects changed runtime identities, images and duplicate pages before launching', async () => {
  for (const mode of ['script', 'receipt', 'image', 'duplicate', 'mixed-source', 'cancelled']) {
    const f = await fixture(); let calls = 0;
    try {
      if (mode === 'script') await writeFile(f.input.installation.inferenceScript, '# changed');
      if (mode === 'receipt') await writeFile(join(f.root, 'receipt.json'), '{"changed":true}');
      if (mode === 'image') await writeFile(f.input.pages[0].imagePath, 'changed');
      if (mode === 'duplicate') f.input.pages[1].binding.frame.page = 3;
      if (mode === 'mixed-source') f.input.pages[1].binding.sourceHash = 'd'.repeat(64);
      if (mode === 'cancelled') f.controller.abort();
      await assert.rejects(api.runOvisDocumentPages(f.input, async () => {calls++; throw new Error('unexpected');}));
      assert.equal(calls, 0);
    } finally {await rm(f.root, {recursive: true, force: true});}
  }
});

test('proven cancellation cleans jobs; unproven process cleanup retains directories for recovery', async () => {
  for (const code of ['research_process_cancelled', 'research_process_kill_failed',
    'research_process_supervision_failed', 'research_process_completion_failed']) {
    const f = await fixture(); let request;
    try {
      const error = Object.assign(new Error(code), {code});
      await assert.rejects(api.runOvisDocumentPages(f.input, async value => {request = value; throw error;}), e => e === error);
      for (const path of request.writablePaths) {
        if (code === 'research_process_cancelled') await missing(path);
        else await access(path);
      }
    } finally {
      // The injected runner spawned no processes; test-owned retained paths are disposable.
      for (const path of request?.writablePaths ?? []) await rm(path, {recursive: true, force: true});
      await rm(f.root, {recursive: true, force: true});
    }
  }
});
