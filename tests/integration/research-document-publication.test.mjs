import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import electronExecutable from 'electron';
import {loadResearchWorkerTestApi} from '../unit/fixtures/research-test-kit.mjs';

let api;
before(async () => {api = await loadResearchWorkerTestApi();});
after(() => api?.dispose());

test('real Toolchain publishes a large result through a read-only collector with bounded Main transfer', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-publication-process-')));
  try {
    const source = `<p>${'Original evidence '.repeat(500_000)}</p>`;
    const sourcePath = join(root, 'source.html'), job = join(root, 'job'), collector = join(root, 'collector');
    await mkdir(job); await mkdir(collector); await writeFile(sourcePath, source);
    const sourceHash = createHash('sha256').update(source).digest('hex'), runner = join(root, 'runner.mjs');
    await writeFile(runner, `
      import {randomUUID} from 'node:crypto';
      import {performance} from 'node:perf_hooks';
      import {readFile, writeFile} from 'node:fs/promises';
      const {ResearchToolchain} = await import(${JSON.stringify(pathToFileURL(api.modulePath).href)});
      const input = JSON.parse(process.argv[2]), tools = new ResearchToolchain(null);
      const parseReceipt = await tools.parseDocumentReceipt(input);
      const expected = {projectRoot: input.projectRoot, sourcePath: input.sourcePath, parseOutputDir: input.outputDir,
        jobDir: input.collector, outputDir: input.collector, parseReceipt, expectedSourceHash: input.expectedSourceHash,
        requestId: randomUUID(), admission: input.admission};
      const artifact = input.outputDir + '/' + parseReceipt.artifact.path;
      const before = await readFile(artifact);
      let ticks = 0, maxGapMs = 0, previous = performance.now();
      const heartbeat = setInterval(() => {const now = performance.now(); maxGapMs = Math.max(maxGapMs, now - previous); previous = now; ticks++;}, 2);
      let result;
      const started = performance.now();
      try {result = await tools.collectDocumentPublication(expected);}
      finally {clearInterval(heartbeat);}
      if (!(await readFile(artifact)).equals(before)) throw Error('parser evidence changed');
      if (result.data.content.content !== result.data.content.blocks[0].text) throw Error('text mismatch');
      const controller = new AbortController(); controller.abort();
      let cancellation;
      try {await tools.collectDocumentPublication({...expected, signal: controller.signal});}
      catch (error) {cancellation = error.code ?? error.message;}
      await writeFile(artifact, Buffer.concat([before, Buffer.from(' ')]));
      let tamper;
      try {await tools.collectDocumentPublication(expected);}
      catch (error) {tamper = error.code ?? error.message;}
      process.stdout.write(JSON.stringify({length: result.data.content.content.length, sourceHash: result.data.content.sourceHash,
        parserFingerprint: result.data.content.parserFingerprint, coordinateHash: result.coordinates.parseHash,
        parseReceipt, ticks, maxGapMs, elapsedMs: performance.now() - started, cancellation, tamper}));
    `);
    const {stdout} = await promisify(execFile)(electronExecutable, [runner, JSON.stringify({projectRoot: root, sourcePath,
      jobDir: job, outputDir: join(job, 'output'), collector, expectedSourceHash: sourceHash,
      options: {tier: 'compact', device: 'cpu', pageRange: ''}, admission: {projectId: null, priority: 'user'}})],
    {env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, timeout: 90_000, maxBuffer: 1024 * 1024});
    const result = JSON.parse(stdout);
    assert.ok(result.parseReceipt.artifact.bytes > 16 * 1024 ** 2);
    assert.equal(result.length, 9_000_000 - 1);
    assert.equal(result.sourceHash, sourceHash);
    assert.equal(result.parserFingerprint, result.parseReceipt.parserFingerprint);
    assert.match(result.coordinateHash, /^[a-f0-9]{64}$/u);
    assert.ok(result.ticks > 10);
    assert.equal(result.cancellation, 'research_process_cancelled');
    assert.match(result.tamper, /research_(?:file_size_invalid|document_result_.*)/u);
    process.stdout.write(JSON.stringify({publicationHeartbeat: {maxGapMs: result.maxGapMs, ticks: result.ticks,
      elapsedMs: result.elapsedMs}, artifactBytes: result.parseReceipt.artifact.bytes}) + '\n');
    assert.equal(await readFile(sourcePath, 'utf8'), source);
  } finally {await rm(root, {recursive: true, force: true});}
});
