import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {build} from 'esbuild';

// Opt-in. Run with Electron in Node mode so child jobs exercise the same sandbox and ABI as Roc.
const source = process.env.ROC_OVIS_VERIFY_PDF, models = process.env.ROC_OVIS_VERIFY_MODELS;
const baseline = process.env.ROC_OVIS_VERIFY_BASELINE;
const json = async path => JSON.parse(await readFile(path, 'utf8'));
test('one real Metal worker serves both complete parse entry points', {skip: !source || !models}, async t => {
  assert.ok(process.versions.electron, 'use ELECTRON_RUN_AS_NODE=1 with the project Electron executable');
  await mkdir('.runtime/tmp', {recursive: true});
  const bundle = await mkdtemp(resolve('.runtime/tmp/ovis-live-'));
  const scratch = await mkdtemp('/private/tmp/roc-ovis-shared-live-');
  let keepWorkspace = false;
  try {
    await build({entryPoints: ['toolchain', 'processing-trace', 'document-files', 'research-job-cli', 'process-exit-state'].map(
      name => 'src/main/plugins/research/' + name + '.ts'), bundle: true, platform: 'node', format: 'esm',
      packages: 'external', outdir: bundle, logLevel: 'silent'});
    const {ResearchToolchain} = await import(pathToFileURL(join(bundle, 'toolchain.js')));
    const {ResearchProcessingObserver} = await import(pathToFileURL(join(bundle, 'processing-trace.js')));
    const {collectDocumentContent} = await import(pathToFileURL(join(bundle, 'document-files.js')));
    const {hasUnprovenResearchProcessExit} = await import(pathToFileURL(join(bundle, 'process-exit-state.js')));
    const toolchain = new ResearchToolchain(null, await realpath(models), {
      pythonRoot: scratch, specification: resolve('resources/ovis-ocr')});
    const counts = new Map(), durations = new Map();
    const log = (_, event) => {
      if (event.state !== 'ready') return;
      counts.set(event.stage, (counts.get(event.stage) ?? 0) + 1);
      durations.set(event.stage, (durations.get(event.stage) ?? 0) + event.durationMs);
    };
    const observer = new ResearchProcessingObserver({info: log, warn: log});
    const inputs = await Promise.all(['library', 'index'].map(async scope => {
      const projectRoot = join(scratch, scope), jobDir = join(projectRoot, 'job');
      await mkdir(jobDir, {recursive: true});
      const sourcePath = join(projectRoot, 'source.pdf');
      await copyFile(source, sourcePath, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      const expectedSourceHash = createHash('sha256').update(await readFile(sourcePath)).digest('hex');
      const projectId = scope === 'library' ? null : scope;
      return {projectRoot, sourcePath, expectedSourceHash, jobDir, outputDir: join(jobDir, 'output'),
        options: {...toolchain.defaultParseOptions('application/pdf'), tier: 'complete'},
        admission: {projectId, priority: projectId ? 'background' : 'user'},
        trace: observer.trace({trace_id: scope, project_id: projectId, source_hash: expectedSourceHash})};
    }));
    const [library, index] = inputs;
    const started = performance.now();
    const results = await Promise.allSettled([toolchain.parseDocumentReceipt(library), toolchain.parseDocument(index)]);
    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
    keepWorkspace = failures.some(hasUnprovenResearchProcessExit);
    if (failures.length) throw failures[0];
    const receipt = results[0].value, parsed = results[1].value;
    const parseSeconds = (performance.now() - started) / 1000;
    const collector = join(library.projectRoot, 'collector');
    await mkdir(collector);
    const publication = await toolchain.collectDocumentPublication({...library, jobDir: collector, outputDir: collector,
      parseOutputDir: library.outputDir, parseReceipt: receipt, requestId: randomUUID()}).catch(error => {
      keepWorkspace = hasUnprovenResearchProcessExit(error);
      throw error;
    });
    const libraryCollectionSeconds = (performance.now() - started) / 1000 - parseSeconds;
    const indexed = await collectDocumentContent(index.projectRoot, index.outputDir, parsed);
    assert.ok(isDeepStrictEqual(indexed.coordinates, publication.coordinates), 'coordinate snapshots differ');
    assert.ok(publication.data.content.content === parsed.content, 'collected text differs');
    assert.equal(publication.coordinates.pages.length, parsed.pageCount);
    assert.equal(parsed.parserFingerprint, receipt.parserFingerprint);
    const manifest = await json(join(library.outputDir, 'manifest.json'));
    assert.ok(isDeepStrictEqual(await json(join(index.outputDir, 'manifest.json')), manifest), 'completion manifests differ');
    assert.notEqual((await lstat(index.outputDir)).ino, receipt.outputIdentity.ino);
    assert.equal(counts.get('pdf_page_render'), parsed.pageCount);
    assert.equal(counts.get('parse_admission_wait'), 1);
    assert.equal(counts.get('ovis_shared_wait'), 1);
    assert.equal(counts.get('ovis_document_admission_wait'), 1);
    assert.equal(counts.get('ovis_model_verify'), 1);
    let generatedTokens = 0;
    for (const {evidence} of manifest.pages) {
      const page = await json(join(library.outputDir, evidence.path));
      assert.ok(isDeepStrictEqual(await json(join(index.outputDir, evidence.path)), page), 'index differs at ' + evidence.path);
      if (baseline) assert.ok(isDeepStrictEqual(await json(join(baseline, evidence.path)), page), 'baseline differs at ' + evidence.path);
      generatedTokens += page.generation.tokenIds.length;
    }
    t.diagnostic(JSON.stringify({pages: parsed.pageCount, generatedTokens, parseSeconds, libraryCollectionSeconds,
      workerSeconds: manifest.process.admission.holdMs / 1000,
      modelLoadSeconds: manifest.process.ovisTiming?.loadSeconds, modelVerificationSeconds: durations.get('ovis_model_verify') / 1000,
      counts: Object.fromEntries(counts), baselineCompared: !!baseline}));
  } finally {
    if (keepWorkspace) t.diagnostic('Retained live worker inputs at ' + scratch + ' and ' + bundle);
    else await Promise.all([rm(bundle, {recursive: true, force: true}), rm(scratch, {recursive: true, force: true})]);
  }
});
