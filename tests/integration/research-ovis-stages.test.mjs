import assert from 'node:assert/strict';
import {before, after, test} from 'node:test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {access, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {build} from 'esbuild';
import {PDFDocument} from 'pdf-lib';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const supported = process.platform === 'darwin' && process.arch === 'arm64';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = {engine: 'ovisocr3-mlx', revision: '702a71f233a208be050b12779ee29fdd1eb2dab3', quantization: '8bit',
  groupSize: 64, visionPrecision: 'bfloat16', device: 'metal', installationReceiptSha256: 'a'.repeat(64),
  inferenceSha256: 'b'.repeat(64), promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};
let directory, cli, run, parser, receipt;
before(async () => {
  if (!supported) return;
  await mkdir('.runtime/tmp', {recursive: true});
  directory = await mkdtemp(resolve('.runtime/tmp/ovis-stages-'));
  cli = join(directory, 'research-job-cli.mjs');
  await build({entryPoints: ['src/main/plugins/research/research-job-cli.ts'], bundle: true, platform: 'node',
    format: 'esm', packages: 'external', outfile: cli, logLevel: 'silent'});
  ({runResearchProcess: run} = await importTypeScriptModule('src/main/plugins/research/process-runner.ts', {platform: 'node'}));
  parser = await importTypeScriptModule('src/main/plugins/research/ovis-isolated-parser.ts', {platform: 'node', tempDir: directory});
  receipt = await importTypeScriptModule('src/main/plugins/research/document-result-receipt.ts', {platform: 'node', tempDir: directory});
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

async function fixture(work) {
  const root = await mkdtemp('/private/tmp/roc-ovis-stages-'), job = join(root, 'job');
  await mkdir(job);
  const sourcePath = join(root, 'source.pdf'), pdf = await PDFDocument.create();
  pdf.addPage([200, 300]); const bytes = await pdf.save(); await writeFile(sourcePath, bytes);
  const controller = new AbortController(), counters = {acquired: 0, released: 0, phases: []};
  const input = {projectRoot: root, sourcePath, outputDir: join(job, 'output'), sourceKind: 'pdf', pages: null,
    expectedSourceHash: hash(bytes), signal: controller.signal, timeoutMs: 60000,
    admission: {projectId: null, priority: 'user', resourceClass: 'native-parse'}};
  const installation = {root, pythonBase: root, inferenceScript: sourcePath, identity};
  const models = {acquire: async () => {counters.acquired++; return {installation, release: () => counters.released++};}};
  const executable = createRequire(import.meta.url)('electron');
  const invoke = async (operation, extra = {}) => {
    counters.phases.push(operation);
    const result = await run({command: executable, args: [cli], cwd: job,
      readablePaths: [directory, resolve('package.json'), resolve('node_modules'), executable,
        resolve(dirname(executable), '..'), sourcePath, ...(extra.artifacts ? [extra.artifacts.output] : [])], writablePaths: [job],
      environment: {ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin:/usr/sbin:/sbin'},
      networkAccess: 'none', allowGpuAcceleration: false, signal: input.signal,
      timeoutMs: 60000, terminationGraceMs: 1000, resourceLimits: {mode: 'monitored', cpuTimeMs: 120000, maxResidentBytes: 1024 ** 3},
      writeLimits: [{path: job, maxFileBytes: 128 * 1024 ** 2, maxTotalBytes: 512 * 1024 ** 2, maxFiles: 100, maxEntries: 200}],
      admission: input.admission, input: JSON.stringify({operation, projectRoot: root, sourcePath, outputDir: input.outputDir,
        sourceKind: 'pdf', pages: null, installation, expectedSourceHash: input.expectedSourceHash, ...extra})});
    const envelope = JSON.parse(result.stdout);
    assert.equal(envelope.ok, true, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.exitCode, 0); return envelope.result;
  };
  let prepared;
  const stages = {prepare: async () => prepared = await invoke('prepare_ovis_source'),
    finish: async (_request, captured, artifacts) => await invoke('finish_ovis_source', {prepared: captured, artifacts}),
    infer: async request => {
      assert.equal(counters.released, 0);
      const output = join(job, 'inference'); await mkdir(output);
      const manifest = {schemaVersion: 1, pages: request.pages.map((page, index) => ({id: `page-${index + 1}`, image: page.imagePath,
        sha256: page.binding.inputImageSha256}))};
      const raw = Buffer.from(JSON.stringify([{category: 'text', content: 'Isolated evidence.', bbox: [50, 50, 900, 900]}]));
      await writeFile(join(output, 'page-1.raw.txt'), raw); await writeFile(join(output, 'page-1.tokens.json'), '[17,248046]');
      const pagesManifestSha256 = hash(JSON.stringify(manifest));
      await writeFile(join(output, 'report.json'), JSON.stringify({schemaVersion: 1, status: 'completed', variant: '8bit',
        settings: {temperature: 0, maxTokens: 16384, enableThinking: false, minPixels: 200704, maxPixels: 8294400,
          seed: 0, repetitionPenalty: 1.03, repetitionContextSize: 20}, revision: identity.revision,
        receiptSha256: identity.installationReceiptSha256, evaluatorSha256: identity.inferenceSha256,
        promptSha256: identity.promptSha256, network: 'denied-by-seatbelt', pagesManifestSha256,
        pages: [{id: 'page-1', sha256: manifest.pages[0].sha256, width: prepared.requests[0].binding.frame.width,
          height: prepared.requests[0].binding.frame.height, rawSha256: hash(raw), valid: true, errors: [], generationTokens: 2,
          termination: {finishReason: 'stop', eosObserved: true, truncated: false, errors: []}}]}));
      const process = {exitCode: 0, stdout: '', stderr: '', resourceUsage: {mode: 'monitored', sampleIntervalMs: 100,
        samples: 1, observedCpuTimeMs: 1, peakResidentBytes: 1}, admission: {waitMs: 0, holdMs: 1}};
      await request.onArtifacts({output, pagesManifestSha256, process});
      return {pages: [], process};
    }};
  try {await work({root, input, stages, models, counters, controller});}
  finally {await rm(root, {recursive: true, force: true});}
}

test('source capture and raw reconstruction run as separately admitted sandboxed Electron processes', {skip: !supported}, async () => {
  await fixture(async ({input, stages, models, counters}) => {
    const wire = await parser.parseIsolatedOvisDocument(input, models, stages);
    assert.ok(Buffer.byteLength(JSON.stringify(wire)) < 1024);
    const result = await receipt.readDocumentParseResult(input.outputDir, wire, input.expectedSourceHash);
    assert.equal(result.content, 'Isolated evidence.'); assert.equal(result.engine, 'ovisocr3-mlx');
    assert.deepEqual(counters, {acquired: 1, released: 1, phases: ['prepare_ovis_source', 'finish_ovis_source']});
    const structured = JSON.parse(await readFile(join(input.outputDir, 'artifacts/structured.json'), 'utf8'));
    assert.equal(structured.content, result.content);
  });
});

test('cancellation after capture cleans owned output and never dispatches inference', {skip: !supported}, async () => {
  await fixture(async ({input, stages, models, counters, controller}) => {
    const prepare = stages.prepare;
    stages.prepare = async request => {const result = await prepare(request); controller.abort(); return result;};
    stages.infer = async () => assert.fail('cancelled capture must not start inference');
    await assert.rejects(parser.parseIsolatedOvisDocument(input, models, stages), {name: 'AbortError'});
    await assert.rejects(access(input.outputDir), {code: 'ENOENT'}); await access(input.sourcePath);
    assert.equal(counters.released, 1);
  });
});

test('unproven finalizer exit retains captured input and model lease', {skip: !supported}, async () => {
  await fixture(async ({input, stages, models, counters}) => {
    stages.finish = async () => {throw Object.assign(new Error('unproven'), {code: 'research_process_kill_failed'});};
    await assert.rejects(parser.parseIsolatedOvisDocument(input, models, stages), /unproven/);
    await access(join(input.outputDir, 'pages/page-1.png')); assert.equal(counters.released, 0);
  });
});
