import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {createHash} from 'node:crypto';
import {spawnRepositoryPythonSync} from '../../../scripts/lib/python-toolchain.mjs';
import {access, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fc, asyncProperty} from '../../property-support.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {createResearchFixture, loadResearchTestApi} from '../fixtures/research-test-kit.mjs';

let worker, production, api;
before(async () => {[worker, production, api] = await Promise.all([
  importTypeScriptModule('src/main/plugins/research/ovis-worker.ts', {platform: 'node'}),
  importTypeScriptModule('src/main/plugins/research/production-models.ts', {platform: 'node', tempDir: '.runtime/tmp'}), loadResearchTestApi()]);});
after(() => api?.dispose());
const hash = value => createHash('sha256').update(value).digest('hex');
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 30}).map(xs => xs.join(''));

asyncProperty(['0ef451d', '3b8acb7'], 'Python verification accepts only unrecorded regular Finder files and consumes each generated trusted handoff exactly once',
  [fc.uint8Array({minLength: 1, maxLength: 3000}), fc.subarray(['runtime', 'model', 'prompts', 'spec']),
    fc.constantFrom('directory', 'symlink', 'other'), fc.double({min: 0, max: 30, noNaN: true}), fc.constantFrom(4, 6, 8, 16)],
  async (raw, areas, damage, seconds, bits) => {
    const source = `
import argparse, importlib.util, json, sys
from pathlib import Path
from unittest.mock import Mock, patch
spec = importlib.util.spec_from_file_location('ovis_test_fixture', Path('resources/ovis-ocr/test_parse.py'))
fixture = importlib.util.module_from_spec(spec); spec.loader.exec_module(fixture)
payload = json.loads(sys.argv[1])
case = fixture.InstallationInventoryTests(); case.prepare_installation(bits=payload['bits'])
try:
    root = case.root; parser = fixture.parser
    directories = {'runtime': root/'runtime', 'model': root/case.model_name,
                   'prompts': root/case.model_name/'prompts', 'spec': root/'spec'}
    for area in payload['areas']:
        (directories[area] / '.DS_Store').write_bytes(bytes(payload['bytes']))
    verified = parser.verify_installation(root)
    assert verified[0] == root / f"model-{payload['bits']}bit"
    target = root / 'runtime' / ('.DS_Store' if payload['damage'] != 'other' else 'unexpected.py')
    if target.exists(): target.unlink()
    if payload['damage'] == 'directory': target.mkdir()
    elif payload['damage'] == 'symlink': target.symlink_to(root / 'runtime/python')
    else: target.write_bytes(bytes(payload['bytes']))
    try:
        parser.verify_installation(root)
        raise AssertionError('unrecorded payload accepted')
    except ValueError as error: assert 'file set changed' in str(error)
    args = argparse.Namespace(installation=root, pages=root/'pages.json', output=Mock())
    args.output.mkdir.side_effect = fixture.BeforeModelLoad
    with patch.object(parser, 'require_offline'), patch.object(parser, 'read_pages', return_value=[]), patch.object(parser, 'verify_installation', return_value=verified) as verify:
        try: parser.parse_document(args, verified, payload['seconds'])
        except fixture.BeforeModelLoad: pass
        assert verify.call_count == 0
        try: parser.parse_document(args)
        except fixture.BeforeModelLoad: pass
        verify.assert_called_once_with(root)
    print('verified=1')
finally: case.doCleanups()
`;
    const result = spawnRepositoryPythonSync(['-I', '-B', '-c', source,
      JSON.stringify({bytes: [...raw], areas, damage, seconds, bits})], {timeout: 30000, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.equal(result.stdout.trim(), 'verified=1'); assert.equal(result.stderr, '');
  }, {numRuns: 12});

asyncProperty(['3b8acb7'], 'generated Ovis page streams await each consumer and release page arrays and owned staging after success or failure',
  [fc.array(word, {minLength: 2, maxLength: 6}), fc.boolean(), fc.integer({min: 0, max: 5})], async (texts, fail, failureAt) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-stream-'));
    let request, output;
    try {
      const script = join(root, 'infer.py'), code = '# synthetic inference', receipt = '{}';
      await writeFile(script, code); await writeFile(join(root, 'receipt.json'), receipt); await writeFile(join(root, 'user'), texts.join('\n'));
      const model = {engine: 'ovisocr3-mlx', revision: '702a71f233a208be050b12779ee29fdd1eb2dab3', quantization: '8bit', groupSize: 64,
        visionPrecision: 'bfloat16', device: 'metal', installationReceiptSha256: hash(receipt), inferenceSha256: hash(code),
        promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};
      const pages = [];
      for (const [index, text] of texts.entries()) {
        const imagePath = join(root, `input-${index}.png`); await writeFile(imagePath, text);
        pages.push({imagePath, binding: {sourceHash: 'c'.repeat(64), inputImageSha256: hash(text), model,
          frame: {kind: 'image', page: index + 1, unit: 'raster-pixel', coordinateOrigin: 'TOPLEFT', width: 1000, height: 1500}}});
      }
      const consumed = [], failIndex = failureAt % texts.length;
      const pending = worker.runOvisDocumentPages({installation: {root, pythonBase: root, inferenceScript: script, identity: model}, pages,
        admission: {projectId: 'stream-property', priority: 'user', resourceClass: 'parse'}, timeoutMs: 60000, signal: new AbortController().signal,
        onPage: async (page, index) => {
          assert.deepEqual(consumed, Array.from({length: index}, (_, i) => i + 1));
          assert.equal(page.blocks[0].rawContent, texts[index]); consumed.push(page.frame.page);
          if (fail && index === failIndex) throw new Error('consumer_failed');
          if (index + 1 < texts.length) await rename(join(output, `pending-${index + 2}.txt`), join(output, `page-${index + 2}.raw.txt`));
        }}, async value => {
          request = value;
          const wire = JSON.parse(value.input), bytes = await readFile(wire.pages), manifest = JSON.parse(bytes); output = wire.output;
          await mkdir(output);
          const metrics = [];
          for (const [index, page] of manifest.pages.entries()) {
            const raw = JSON.stringify([{category: 'text', content: texts[index], bbox: [10, 20, 100, 200]}]);
            await writeFile(join(output, index === 0 ? 'page-1.raw.txt' : `pending-${index + 1}.txt`), raw);
            await writeFile(join(output, `${page.id}.tokens.json`), '[100,248046]');
            metrics.push({id: page.id, sha256: page.sha256, width: 1000, height: 1500, rawSha256: hash(raw), valid: true, errors: [], generationTokens: 2,
              termination: {finishReason: 'stop', eosObserved: true, truncated: false, errors: []}});
          }
          await writeFile(join(output, 'report.json'), JSON.stringify({schemaVersion: 1, status: 'completed', variant: '8bit',
            revision: model.revision, receiptSha256: wire.receiptSha256, evaluatorSha256: wire.inferenceSha256, promptSha256: model.promptSha256,
            network: 'denied-by-seatbelt', pagesManifestSha256: hash(bytes), pages: metrics,
            settings: {temperature: 0, maxTokens: 16384, enableThinking: false, minPixels: 200704, maxPixels: 8294400,
              seed: 0, repetitionPenalty: 1.03, repetitionContextSize: 20}}));
          return {exitCode: 0, stdout: '', stderr: ''};
        });
      if (fail) {await assert.rejects(pending, /consumer_failed/u); assert.equal(consumed.length, failIndex + 1);}
      else {assert.deepEqual((await pending).pages, []); assert.equal(consumed.length, texts.length);}
      for (const path of request.writablePaths) await assert.rejects(access(path), {code: 'ENOENT'});
      assert.equal(await readFile(join(root, 'user'), 'utf8'), texts.join('\n'));
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['3b8acb7'], 'generated model status and identity reads use metadata without acquiring payload leases',
  [fc.array(fc.tuple(word, fc.integer({min: 0, max: 1000000})), {minLength: 1, maxLength: 20})], async states => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-model-status-'));
    let state, reads = 0;
    const manager = {status: async () => {reads++; return {identity: {generation: state[0], quantization: '6bit'}, bytes: state[1]};},
      acquire: () => assert.fail('metadata read acquired a model payload lease'), installed: () => assert.fail('metadata read scanned payload'),
      install: () => assert.fail('metadata read installed a model'), remove: () => assert.fail('metadata read removed a model')};
    try {
      const models = new production.ResearchProductionModels(root, {pythonRoot: join(root, 'python'), specification: await realpath('resources/ovis-ocr')},
        {manager: () => manager, runtime: () => assert.fail('metadata read prepared Python')});
      models.select('complete');
      const identities = new Map();
      for (state of states) {
        const status = await models.status(); assert.equal(status.ready, true);
        assert.equal(status.packs.find(pack => pack.pack === 'complete').installedBytes, state[1]);
        const identity = await models.identity('complete');
        if (identities.has(state[0])) assert.equal(identity, identities.get(state[0]));
        else {assert.ok(![...identities.values()].includes(identity)); identities.set(state[0], identity);}
      }
      assert.equal(reads, states.length * 2);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['3b8acb7'], 'generated failed download owners discard error objects and job identities while durable rows retain explicit failure',
  [fc.array(word, {minLength: 1, maxLength: 20})], async errors => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-hf-owner-')), rows = new Map();
    const repository = {running: () => [], recoverInterrupted() {}, create(request) {
      const previous = rows.get(request.requestId); if (previous) return {created: false, receipt: previous};
      const receipt = {id: request.requestId, projectId: request.projectId, request, state: 'running', selectedFiles: [], files: []};
      rows.set(receipt.id, receipt); return {created: true, receipt};
    }, update(receipt) {throw new Error(errors[Number(receipt.id.slice(4))]);},
    get(projectId, id) {assert.equal(projectId, 'property-project'); return rows.get(id);}};
    const service = new api.HuggingFaceDownloadService(repository, {}, {}, root); await service.initialize();
    try {
      for (const [index] of errors.entries()) {
        const request = {projectId: 'property-project', requestId: `job-${index}`, observationId: 'observation', expectedContentHash: 'a'.repeat(64),
          paths: ['weights'], maxBytes: 1, timeoutMs: 1000, licenseReview: 'Reviewed generated test-only license.'};
        const receipt = service.start(request); await service.jobs.get(receipt.id).pending;
        assert.equal(service.jobs.size, 0); assert.equal(service.persistenceErrors, undefined);
        assert.throws(() => service.read({projectId: request.projectId, downloadId: receipt.id}), /persistence_failed/u);
        assert.throws(() => service.start(request), /persistence_failed/u);
      }
      await assert.rejects(service.shutdown(), error => error.message === 'research_hf_download_persistence_failed' && error.errors.length === 1);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['3b8acb7'], 'settled generated stage cleanup failures live in durable task status and release all transient task bookkeeping',
  [word, fc.boolean()], async (message, failure) => {
    const f = createResearchFixture(api, 'discovery'), entered = Promise.withResolvers(), cleanup = Promise.withResolvers();
    const runtime = new api.ResearchStageRuntime(f.repository, {}, {async prepare() {return {providerId: 'fixture', modelId: 'fixture',
      async execute({signal}) {entered.resolve(); await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true})); throw new Error('aborted');}};}},
    {complete: () => assert.fail('cancelled stage completed')}, {async cancelOwned() {await cleanup.promise; if (failure) throw new Error(message);}});
    try {
      f.repository.runs.terminate(f.run.id, f.project.id, 'failed', 'fixture');
      const running = runtime.retry({projectId: f.project.id, runId: f.run.id, requestId: message}); await entered.promise;
      const pending = runtime.shutdown(); const checked = failure ? assert.rejects(pending, /research_shutdown_cleanup_failed/u) : pending;
      cleanup.resolve(); await checked;
      assert.equal(runtime.cleanupFailures.size, 0); assert.equal(runtime.cleanupReasons.size, 0);
      assert.notEqual(f.tasks.get(running.taskId, f.project.id).statusReason, 'research_task_cleanup_pending');
      if (failure) assert.equal(f.tasks.get(running.taskId, f.project.id).statusReason, 'research_task_cleanup_failed');
    } finally {cleanup.resolve(); await f.close();}
  }, {numRuns: 24});
