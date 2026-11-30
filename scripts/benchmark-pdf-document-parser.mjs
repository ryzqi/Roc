import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { cpus, totalmem, tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { importTypeScriptModule } from './lib/bundle-ts.mjs';
import {buildPerformancePdf as buildPdf, createPerformancePdf as longPdf, performancePdfPageCount as longPageCount} from './lib/research-pdf-performance-fixture.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const fixturePath = resolve('tests/smoke/lib/assets/p5-paper.pdf');
const scenarios = ['native-text', 'native-text-clean', 'scanned', 'mixed', 'long-native', 'long-local', 'long-cancel', 'long-page-cache'];
const ocrScenarios = ['ocr-stage-sessions', 'ocr-document-sessions'];
const sampleCount = 3;
const workerScenario = process.argv[2] === '--worker' ? process.argv[3] : null;
const modelsRoot = workerScenario === null
  ? (process.argv[3] === '--ocr-models-root' && process.argv[4] ? resolve(process.argv[4]) : null)
  : (process.argv[4] ?? null);

function pdfStream(stream) {
  return `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
}

function generatedPdf(scenario) {
  const image = '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\nFF0000>\nendstream';
  if (scenario === 'scanned') {
    return buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
      pdfStream('q 72 0 0 72 0 0 cm /Im0 Do Q'),
      image
    ]);
  }
  const words = Array.from({ length: 100 }, (_, index) => `evidence${index}`);
  const lines = Array.from({ length: 10 }, (_, index) => words.slice(index * 10, index * 10 + 10).join(' '));
  const text = `BT\n/F1 8 Tf\n40 760 Td\n${lines.map((line) => `(${line}) Tj\n0 -12 Td`).join('\n')}\nET`;
  const includeVisual = scenario !== 'native-text-clean';
  const content = includeVisual ? `${text}\nq 72 0 0 72 0 0 cm /Im0 Do Q` : text;
  const resources = includeVisual
    ? '/Resources << /Font << /F1 5 0 R >> /XObject << /Im0 6 0 R >> >>'
    : '/Resources << /Font << /F1 5 0 R >> >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${resources} /Contents 4 0 R >>`,
    pdfStream(content),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  if (includeVisual) objects.push(image);
  return buildPdf(objects);
}

async function listFileBytes(root, relative = '') {
  const directory = join(root, relative);
  const entries = await readdir(directory, { withFileTypes: true });
  const output = {};
  for (const entry of entries) {
    const childPath = join(relative, entry.name);
    if (entry.isDirectory()) {
      Object.assign(output, await listFileBytes(root, childPath));
    } else if (entry.isFile()) {
      const fileStats = await stat(join(root, childPath));
      output[childPath] = fileStats.size;
    }
  }
  return output;
}

async function benchmarkScenario(scenario) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'roc-pdf-baseline-'));
  try {
    const projectRoot = join(temporaryRoot, 'project');
    const outputDir = join(projectRoot, 'parsed');
    const realOcr = ocrScenarios.includes(scenario);
    const { mkdir } = await import('node:fs/promises');
    await mkdir(projectRoot);
    const sourcePath = realOcr
      ? (await (await import('../tests/fixtures/research-ocr-layout-source.mjs')).materializeOcrLayoutSource(projectRoot)).sourcePath
      : join(projectRoot, `${scenario}.pdf`);
    const bytes = scenario.startsWith('long-') ? longPdf() : realOcr ? await readFile(sourcePath)
      : scenario === 'native-text' ? await readFile(fixturePath) : generatedPdf(scenario);
    await writeFile(sourcePath, bytes);
    const missingModelFiles = {
      detection: join(temporaryRoot, 'missing', 'detection.onnx'),
      recognition: join(temporaryRoot, 'missing', 'recognition.onnx'),
      dictionary: join(temporaryRoot, 'missing', 'dictionary.txt'),
      layout: join(temporaryRoot, 'missing', 'layout.onnx'),
      table: join(temporaryRoot, 'missing', 'table.onnx')
    };
    const [{ parseResearchDocument }, { modelPackManifest, modelAssetPath }] = await Promise.all([
      importTypeScriptModule('src/main/plugins/research/document-parser.ts', {
        platform: 'node',
        external: ['@napi-rs/canvas', 'onnxruntime-node', 'paddleocr', 'pdfjs-dist/legacy/build/pdf.mjs'],
        tempDir: join(resolve('.runtime/tmp'))
      }),
      importTypeScriptModule('src/main/plugins/research/model-catalog.ts', {
        platform: 'node',
        tempDir: join(resolve('.runtime/tmp'))
      })
    ]);
    const modelFiles = realOcr ? {
      detection: modelAssetPath(modelsRoot, 'ocr-det'), recognition: modelAssetPath(modelsRoot, 'ocr-rec'),
      dictionary: modelAssetPath(modelsRoot, 'ocr-dictionary'), layout: modelAssetPath(modelsRoot, 'layout'),
      table: modelAssetPath(modelsRoot, 'table')
    } : scenario === 'native-text' || scenario === 'native-text-clean' || scenario.startsWith('long-') ? null : missingModelFiles;
    const stages = [];
    const controller = new AbortController();
    let firstExtractedPageMs = null, cancelRequestedAt = null, cancelResponseMs = null;
    const observe = event => {
      stages.push({stage: event.stage, page: event.page, durationMs: Number(event.durationMs.toFixed(3))});
      if (event.stage === 'native-text' && firstExtractedPageMs === null) firstExtractedPageMs = performance.now() - started;
      if (scenario === 'long-cancel' && event.stage === 'page-layout' && event.page === 5) {
        cancelRequestedAt = performance.now(); controller.abort();
      }
    };
    const loopDelay = monitorEventLoopDelay({ resolution: 10 });
    loopDelay.enable();
    const started = performance.now();
    let parsed = null;
    let errorCode = null;
    let pageCache = null;
    try {
      if (scenario === 'long-page-cache') {
        const {withResearchPdf, renderResearchPdfPage} = await importTypeScriptModule('src/main/plugins/research/pdf-render.ts', {
          platform: 'node', external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs'], tempDir: resolve('.runtime/tmp')
        });
        const measurements = [];
        await withResearchPdf(new Uint8Array(bytes), async pdf => {
          assert.equal(pdf.numPages, longPageCount);
          let previous = null;
          for (const [index, pageNumber] of [1, 1, 201, 1].entries()) {
            const start = performance.now(), page = await pdf.getPage(pageNumber);
            const acquiredMs = performance.now() - start;
            if (index === 1) assert.strictEqual(page, previous);
            const rendered = await renderResearchPdfPage(page, pageNumber, pdf.numPages, join(outputDir, `paint-${index}`), 1, true,
              undefined, {includeRgbaImage: false});
            assert.ok(rendered.pngBytes > 0);
            measurements.push({page: pageNumber, acquiredMs, paintedMs: performance.now() - start, sameProxyAsPrevious: page === previous});
            previous = page; page.cleanup();
          }
        });
        pageCache = {scope: 'Same PDF.js document, page proxy cache; cleanup after each paint, no bitmap cache', measurements};
      } else {
        parsed = await parseResearchDocument({
          projectRoot,
          sourcePath,
          outputDir,
          options: { tier: 'compact', device: 'cpu', pageRange: scenario === 'long-local' ? '201' : scenario.startsWith('long-') || realOcr ? '' : '1' },
          modelFiles, retainOcrSessions: scenario === 'ocr-document-sessions',
          modelManifest: modelPackManifest('compact'),
          signal: controller.signal, onStage: observe
        });
      }
    } catch (error) {
      if (cancelRequestedAt !== null) cancelResponseMs = performance.now() - cancelRequestedAt;
      errorCode = typeof error === 'object' && error !== null && 'code' in error ? error.code : String(error);
    }
    const elapsedMs = Number((performance.now() - started).toFixed(3));
    loopDelay.disable();
    const mainThreadBlockingMaxMs = Number((loopDelay.max / 1e6).toFixed(3));
    let outputs = {};
    try {
      await access(outputDir);
      outputs = await listFileBytes(outputDir);
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const stageNames = stages.map((event) => event.stage);
    if (realOcr) {
      assert.equal(errorCode, null);
      assert.equal(parsed.parseMode, 'ocr');
      assert.equal(parsed.pageCount, 3);
      assert.equal(stageNames.filter(stage => stage === 'ocr-inference').length, 3);
      assert.ok(stageNames.includes('model-session-create'));
    } else if (scenario === 'native-text' || scenario === 'native-text-clean') {
      assert.equal(errorCode, null, `${scenario} must parse successfully`);
      assert.equal(parsed?.parseMode, 'native-text', `${scenario} must use the native-text route`);
      assert.ok((outputs['artifacts/middle.json'] ?? 0) > 0, `${scenario} must write middle.json`);
      assert.equal(parsed?.contractVersion, 6, `${scenario} must use the current artifact contract`);
      assert.equal(parsed?.artifacts.middleJson, 'artifacts/middle.json');
      assert.equal(parsed?.artifacts.structuredContent, 'artifacts/structured.json');
      assert.ok((outputs['artifacts/structured.json'] ?? 0) > 0);
      if (scenario === 'native-text-clean') {
        assert.equal((outputs['pages/page-1.png'] ?? 0) > 0, false);
        assert.ok(stageNames.includes('visual-inspection'));
        assert.ok(stageNames.includes('page-layout'));
        for (const stage of ['page-render', 'page-png-encode', 'page-write', 'ocr-raster', 'ocr-inference']) {
          assert.equal(stageNames.includes(stage), false, `clean text must skip ${stage}`);
        }
      }
      assert.equal(stageNames.includes('ocr-raster'), false, `${scenario} must not allocate an OCR raster`);
      assert.equal(stageNames.includes('ocr-inference'), false, `${scenario} must not run OCR inference`);
    } else if (scenario === 'long-page-cache') {
      assert.equal(errorCode, null); assert.equal(pageCache.measurements.length, 4);
    } else if (scenario.startsWith('long-')) {
      if (scenario === 'long-cancel') {
        assert.equal(errorCode, 'research_process_cancelled'); assert.equal(parsed, null);
        assert.ok(cancelRequestedAt !== null); assert.equal(Object.keys(outputs).length, 0);
        assert.equal(stages.some(event => event.page !== null && event.page > 5), false);
      } else {
        assert.equal(errorCode, null); assert.equal(parsed.contractVersion, 6);
        const pages = [...new Set(stages.filter(event => event.stage === 'native-text').map(event => event.page))];
        assert.deepEqual(pages, scenario === 'long-local' ? [201] : Array.from({length: longPageCount}, (_, index) => index + 1));
        assert.equal(parsed.parseMode, 'native-text');
        assert.equal(parsed.assets.filter(asset => asset.kind === 'page').length, 0);
        assert.ok(outputs['artifacts/structured.json'] > 0);
      }
    } else {
      assert.equal(errorCode, 'ENOENT', `${scenario} baseline must stop at missing-model validation`);
      assert.equal(parsed, null, `${scenario} baseline must not produce a parsed document`);
      for (const stage of ['page-render', 'page-png-encode', 'page-write', 'ocr-raster', 'model-validation']) {
        assert.ok(stageNames.includes(stage), `${scenario} baseline must reach ${stage}`);
      }
      assert.equal(stageNames.includes('ocr-inference'), false, `${scenario} baseline must not reach OCR inference`);
      if (scenario === 'mixed') {
        assert.ok(stageNames.includes('visual-inspection'), 'mixed baseline must identify visual content');
      }
      assert.equal(Object.keys(outputs).length, 0, `${scenario} output must be removed after model validation fails`);
    }
    const stageTotalsMs = {};
    for (const event of stages) stageTotalsMs[event.stage] = Number(((stageTotalsMs[event.stage] ?? 0) + event.durationMs).toFixed(3));
    return {
      scenario,
      declaredPageCount: scenario.startsWith('long-') ? longPageCount : null,
      firstExtractedPageMs, firstReadableParseMs: parsed === null ? null : elapsedMs,
      cancelResponseMs,
      pageCache,
      inputBytes: bytes.byteLength,
      sourceSha256: createHash('sha256').update(bytes).digest('hex'),
      parseSha256: realOcr ? createHash('sha256').update(JSON.stringify(parsed)).digest('hex') : null,
      sessionCreates: stageNames.filter(stage => stage === 'model-session-create').length,
      parseMode: parsed?.parseMode ?? null,
      contractVersion: parsed?.contractVersion ?? null,
      pageAssetCount: parsed?.assets.filter((asset) => asset.kind === 'page').length ?? 0,
      artifactPaths: parsed?.artifacts ?? null,
      errorCode,
      elapsedMs,
      peakRssKb: process.resourceUsage().maxRSS,
      mainThreadBlockingMaxMs,
      stageTotalsMs,
      outputFiles: outputs,
      outputBytes: Object.values(outputs).reduce((total, value) => total + value, 0),
      stages
    };
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

function percentile(values, quantile) {
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * quantile;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const value = sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
  return Number(value.toFixed(3));
}

function metricSummary(values) {
  return { p50: percentile(values, 0.5), p95: percentile(values, 0.95) };
}

function summarizeSamples(samples) {
  if (samples.some((sample) => sample.sourceSha256 !== samples[0].sourceSha256)) {
    throw new Error(`PDF benchmark input changed between samples for ${samples[0].scenario}`);
  }
  const stageNames = [...new Set(samples.flatMap((sample) => Object.keys(sample.stageTotalsMs)))];
  return {
    ...samples[0],
    sampleCount: samples.length,
    percentiles: {
      elapsedMs: metricSummary(samples.map((sample) => sample.elapsedMs)),
      ...Object.fromEntries(['firstExtractedPageMs', 'firstReadableParseMs', 'cancelResponseMs'].map(key => [key,
        samples.every(sample => sample[key] !== null) ? metricSummary(samples.map(sample => sample[key])) : null])),
      peakRssKb: metricSummary(samples.map((sample) => sample.peakRssKb)),
      mainThreadBlockingMaxMs: metricSummary(samples.map((sample) => sample.mainThreadBlockingMaxMs)),
      outputBytes: metricSummary(samples.map((sample) => sample.outputBytes)),
      stageTotalsMs: Object.fromEntries(stageNames.map((stage) => [
        stage,
        metricSummary(samples.map((sample) => sample.stageTotalsMs[stage] ?? 0))
      ]))
    },
    samples
  };
}

if (workerScenario !== null) {
  if (!(modelsRoot === null ? scenarios : ocrScenarios).includes(workerScenario)) {
    throw new Error(`unsupported PDF scenario: ${workerScenario}`);
  }
  console.log(JSON.stringify(await benchmarkScenario(workerScenario)));
} else {
  const outputPath = resolve(process.argv[2] ?? '.artifacts/research-optimization/pdf-performance.json');
  const results = [];
  if (process.argv.length > 3 && modelsRoot === null) throw new Error('Expected --ocr-models-root <directory>');
  for (const scenario of modelsRoot === null ? scenarios : ocrScenarios) {
    const samples = [];
    for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
      const child = spawnSync(process.execPath, [scriptPath, '--worker', scenario, ...(modelsRoot ? [modelsRoot] : [])],
        { encoding: 'utf8', maxBuffer: 1024 * 1024 });
      if (child.status !== 0) throw new Error(child.stderr || child.stdout || `PDF benchmark failed for ${scenario}`);
      try {
        samples.push(JSON.parse(child.stdout.trim()));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`PDF benchmark returned invalid JSON for ${scenario}: ${message}`);
      }
    }
    results.push(summarizeSamples(samples));
  }
  if (modelsRoot) {
    const [baseline, retained] = results;
    assert.equal(new Set(results.flatMap(result => result.samples.map(sample => sample.parseSha256))).size, 1,
      'OCR session retention changed the parsed document');
    assert.ok(retained.samples.every(sample => sample.sessionCreates < baseline.samples[0].sessionCreates),
      'OCR session retention did not reduce session creations');
  }
  const command = ['node', ...process.argv.slice(1)].join(' ');
  const artifact = {
    measuredAt: new Date().toISOString(),
    command,
    contractVersion: 6,
    longFixture: {pages: longPageCount, mediaBox: [0, 0, 612, 792], complexity: '10 lines per page, 100 evidence words plus 10 page labels, Helvetica, no images'},
    measurementMeaning: 'firstExtractedPageMs is native extraction, firstReadableParseMs is published parse completion; page-cache uses production PDF.js/canvas, not renderer time',
    sampleCount,
    workingDirectory: process.cwd(),
    implementationSha256: createHash('sha256').update(await readFile(scriptPath)).digest('hex'),
    sourceFileHashes: Object.fromEntries(await Promise.all([
      'scripts/lib/research-pdf-performance-fixture.mjs', 'src/main/plugins/research/document-parser.ts',
      'src/main/plugins/research/pdf-render.ts', 'src/main/plugins/research/ocr-stage-sessions.ts',
      'tests/fixtures/research-ocr-layout-source.mjs', 'src/shared/schemas/research-production.ts', 'pnpm-lock.yaml'
    ].map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')]))),
    hardware: {cpu: cpus()[0].model, logicalCpus: cpus().length, memoryBytes: totalmem()},
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    modelPacksPresent: modelsRoot !== null,
    scenarios: results
  };
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(artifact, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ outputPath, scenarios: results.map(({ scenario, parseMode, errorCode, sampleCount: runs, percentiles }) => ({ scenario, parseMode, errorCode, sampleCount: runs, percentiles })) }, null, 2));
}
