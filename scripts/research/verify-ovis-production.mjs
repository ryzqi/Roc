/** Functional production route check: optional HF install/reference, real parse, provenance and cleanup. */
import assert from 'node:assert/strict';
import {copyFile, mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import electronPath from 'electron';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'esbuild';

// Worker sandbox paths cover Electron's bundled libraries. A development Node
// may depend on Homebrew libraries outside those paths; exercise the shipped runtime.
if (process.versions.electron === undefined) {
  const child = spawnSync(electronPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, stdio: 'inherit'
  });
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}

const {values} = parseArgs({options: {models: {type: 'string'}, python: {type: 'string'}, source: {type: 'string'},
  output: {type: 'string'}, 'expected-text': {type: 'string'}, install: {type: 'boolean', default: false}}, strict: true});
for (const key of ['models', 'python', 'source', 'output']) if (!values[key]) throw new Error(`--${key} required`);
const output = resolve(values.output); await mkdir(dirname(output), {recursive: true}); await mkdir(output);
const sourcePath = await realpath(values.source);
await mkdir('.runtime/tmp', {recursive: true});
const bundle = await mkdtemp(resolve('.runtime/tmp/ovis-production-'));
const report = {status: 'running', scope: 'Direct Hugging Face installation and one-page OCR; optional fixed text comparison, not scientific corpus qualification',
  runtime: {electron: process.versions.electron, node: process.versions.node},
  source: sourcePath, temporaryRemoved: false};
let work, preserve = false, timer, hasUnprovenResearchProcessExit;
try {
  // The toolchain resolves its worker beside import.meta.url, as in the packaged application.
  await build({entryPoints: ['toolchain', 'document-files', 'process-exit-state', 'research-job-cli'].map(
    name => `src/main/plugins/research/${name}.ts`), bundle: true, platform: 'node', format: 'esm',
    packages: 'external', splitting: true, outdir: bundle, logLevel: 'silent'});
  const load = name => import(pathToFileURL(join(bundle, `${name}.js`)).href);
  const {ResearchToolchain} = await load('toolchain');
  ({hasUnprovenResearchProcessExit} = await load('process-exit-state'));
  const {collectDocumentContent} = await load('document-files');
  const tools = new ResearchToolchain(null, resolve(values.models),
    {pythonRoot: resolve(values.python), specification: await realpath('resources/ovis-ocr')});
  if (values.install) {
    timer = setInterval(() => tools.modelsStatus().then(status => console.log(JSON.stringify(status.job)))
      .catch(error => console.log(error.message)), 15000);
    await tools.downloadModels('complete'); clearInterval(timer); timer = null;
  }
  const status = await tools.selectModels('complete');
  assert.equal(status.ready, true);
  report.models = status; report.parserIdentity = await tools.identity();
  work = await realpath(await mkdtemp('/private/tmp/roc-ovis-production-'));
  const frozenSource = join(work, basename(sourcePath)); await copyFile(sourcePath, frozenSource);
  const parsed = await tools.parseDocument({projectRoot: work, sourcePath: frozenSource,
    outputDir: join(work, 'parsed'), jobDir: work, options: {tier: 'complete', device: 'cpu', pageRange: '1'},
    admission: {projectId: 'ovis-production-check', priority: 'user'}, signal: new AbortController().signal});
  assert.equal(parsed.engine, 'ovisocr3-mlx');
  const collected = await collectDocumentContent(work, join(work, 'parsed'), parsed);
  report.result = parsed; report.content = {blocks: collected.data.content.blocks.length};
  assert.ok(report.content.blocks > 0 && parsed.content.trim().length > 0, 'expected nonempty OCR output');
  if (values['expected-text'] !== undefined) {
    const normalize = text => text.replace(/\s+/gu, ' ').trim();
    assert.ok(normalize(values['expected-text']).length > 0, 'expected text must be nonempty');
    report.reference = {normalization: 'collapse-whitespace', exactMatch: normalize(parsed.content) === normalize(values['expected-text'])};
    assert.equal(report.reference.exactMatch, true, 'OCR text differs from the fixed reference');
  }
  const identity = await tools.identity(); assert.equal(identity, report.parserIdentity);
  report.status = 'passed';
} catch (error) {
  preserve = hasUnprovenResearchProcessExit?.(error) ?? false;
  report.status = 'failed'; report.error = String(error.stack ?? error);
  report.processError = {code: error.code ?? null, stdout: error.stdout ?? null, stderr: error.stderr ?? null};
  process.exitCode = 1;
} finally {
  if (timer) clearInterval(timer);
  if (work && !preserve) {await rm(work, {recursive: true}); report.temporaryRemoved = true;}
  if (!preserve) await rm(bundle, {recursive: true});
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
  console.log(JSON.stringify({status: report.status, error: report.error, output}));
}
