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
import {PDFDocument, PDFName, PDFString} from 'pdf-lib';
import {loadResearchWorkerTestApi} from '../unit/fixtures/research-test-kit.mjs';

let api;
before(async () => {api = await loadResearchWorkerTestApi();});
after(() => api?.dispose());
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const emptyMetadata = {title: null, authors: [], doi: null, arxivId: null, publishedYear: null};

async function withWorker(work, bytes) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-metadata-process-')));
  try {
    if (bytes === undefined) {
      const pdf = await PDFDocument.create();
      pdf.setTitle('Process-bound metadata'); pdf.setAuthor('Ada; Grace');
      pdf.context.lookup(pdf.context.trailerInfo.Info).set(PDFName.of('DOI'), PDFString.of('10.5555/Process-Bound'));
      pdf.addPage().drawText('Original source.');
      bytes = Buffer.from(await pdf.save());
    }
    const sourcePath = join(root, 'source.pdf'), jobDir = join(root, 'job');
    await writeFile(sourcePath, bytes); await mkdir(jobDir);
    const runner = join(root, 'runner.mjs');
    await writeFile(runner, `
      const {ResearchToolchain} = await import(${JSON.stringify(pathToFileURL(api.modulePath).href)});
      const {input, aborted} = JSON.parse(process.argv[2]);
      const controller = new AbortController();
      if (aborted) controller.abort();
      input.signal = controller.signal;
      let metadata = null, error = null;
      try {metadata = await new ResearchToolchain(null).inspectDocumentMetadata(input);}
      catch (failure) {error = failure.code ?? failure.message;}
      process.stdout.write(JSON.stringify({metadata, error}));
    `);
    const input = {projectRoot: root, sourcePath, outputDir: join(jobDir, 'output'), jobDir,
      expectedSourceHash: hash(bytes), admission: {projectId: null, priority: 'user'}};
    const run = async (overrides = {}, aborted = false) => {
      // Electron's embedded Node is the production executable and stays within
      // the sandbox's application-library grant, unlike Homebrew Node dylibs.
      const result = await promisify(execFile)(electronExecutable,
        [runner, JSON.stringify({input: {...input, ...overrides}, aborted})],
        {env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, timeout: 30_000, maxBuffer: 1024 * 1024});
      return JSON.parse(result.stdout);
    };
    await work({run, input, bytes});
    assert.deepEqual(await readFile(sourcePath), bytes, 'metadata processing preserves the staged source');
  } finally {await rm(root, {recursive: true, force: true});}
}

test('real Electron toolchain returns bounded PDF metadata through the built worker', async () => {
  await withWorker(async ({run}) => {
    assert.deepEqual(await run(), {error: null, metadata: {title: 'Process-bound metadata', authors: ['Ada', 'Grace'],
      doi: '10.5555/process-bound', arxivId: null, publishedYear: null}});
  });
});

test('real metadata worker permits unreadable PDF metadata but refuses source hash mismatch', async () => {
  await withWorker(async ({run}) => {
    assert.deepEqual(await run(), {metadata: emptyMetadata, error: null});
    assert.deepEqual(await run({expectedSourceHash: '0'.repeat(64)}),
      {metadata: null, error: 'research_document_source_changed'});
  }, Buffer.from('%PDF-invalid'));
});

test('real metadata toolchain refuses cancelled work before decoding', async () => {
  await withWorker(async ({run}) => {
    assert.deepEqual(await run({}, true), {metadata: null, error: 'research_process_cancelled'});
  });
});
