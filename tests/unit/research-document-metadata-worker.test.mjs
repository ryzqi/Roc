import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {PDFDocument, PDFName, PDFString} from 'pdf-lib';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api, contract, modules;
before(async () => {
  modules = await mkdtemp(join(tmpdir(), 'roc-metadata-worker-modules-'));
  await symlink(join(process.cwd(), 'node_modules'), join(modules, 'node_modules'), 'dir');
  [api, contract] = await Promise.all([
    importTypeScriptModule('src/main/plugins/research/document-import-worker.ts', {platform: 'node',
      external: ['@napi-rs/canvas', 'pdfjs-dist', 'pdfjs-dist/*'], tempDir: modules}),
    importTypeScriptModule('src/main/plugins/research/document-import-contract.ts', {platform: 'node'})
  ]);
});
after(async () => {if (modules) await rm(modules, {recursive: true, force: true});});

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const empty = {title: null, authors: [], doi: null, arxivId: null, publishedYear: null};
async function fixture(work, bytes) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-metadata-worker-')));
  try {
    if (bytes === undefined) {
      const pdf = await PDFDocument.create();
      pdf.setTitle('Original metadata'); pdf.setAuthor('Ada; Grace');
      pdf.context.lookup(pdf.context.trailerInfo.Info).set(PDFName.of('DOI'), PDFString.of('10.5555/Source-Bound'));
      pdf.addPage().drawText('Original page text.');
      bytes = Buffer.from(await pdf.save());
    }
    const sourcePath = join(root, 'source.pdf');
    await writeFile(sourcePath, bytes);
    await work({root, bytes, input: {projectRoot: root, sourcePath, outputDir: join(root, 'output'),
      expectedSourceHash: hash(bytes), signal: new AbortController().signal}});
  } finally {await rm(root, {recursive: true, force: true});}
}

test('metadata worker returns bounded source-bound fields from real PDF bytes', async () => {
  await fixture(async ({input, bytes}) => {
    const result = await api.inspectDocumentMetadata(input);
    assert.deepEqual(result, {sourceHash: hash(bytes), metadata: {title: 'Original metadata', authors: ['Ada', 'Grace'],
      doi: '10.5555/source-bound', arxivId: null, publishedYear: null}});
    assert.deepEqual(await readFile(input.sourcePath), bytes);
  });
});

test('invalid PDF can omit metadata, while source mismatch and unsafe paths remain hard failures', async () => {
  await fixture(async ({input, root}) => {
    assert.deepEqual((await api.inspectDocumentMetadata(input)).metadata, empty);
    await assert.rejects(api.inspectDocumentMetadata({...input, expectedSourceHash: '0'.repeat(64)}), /research_document_source_changed/);
    const outside = join(root, '..', 'metadata-outside.pdf');
    await assert.rejects(api.inspectDocumentMetadata({...input, sourcePath: outside}), /research_relative_path_invalid/);
    const link = join(root, 'link.pdf'); await symlink(input.sourcePath, link);
    await assert.rejects(api.inspectDocumentMetadata({...input, sourcePath: link}), /research_path_symlink/);
    const controller = new AbortController(); controller.abort(new Error('metadata_cancelled'));
    await assert.rejects(api.inspectDocumentMetadata({...input, signal: controller.signal}), /metadata_cancelled/);
  }, Buffer.from('%PDF-invalid'));
});

test('metadata worker rejects a staged source changed while its decoder is running', async () => {
  await fixture(async ({input}) => {
    const compiled = await build({entryPoints: ['src/main/plugins/research/document-import-worker.ts'], bundle: true,
      format: 'esm', platform: 'node', write: false, logLevel: 'silent', plugins: [{name: 'controlled-decoder', setup(builder) {
        builder.onResolve({filter: /^\.\/document-import-metadata$/}, () => ({path: 'decoder', namespace: 'controlled-decoder'}));
        builder.onLoad({filter: /.*/, namespace: 'controlled-decoder'}, () => ({contents:
          `import {writeFile} from 'node:fs/promises'; export async function inspectPdfImportMetadata() {
            await writeFile(${JSON.stringify(input.sourcePath)}, 'changed source'); return ${JSON.stringify(empty)};
          }`, loader: 'js'}));
      }}]});
    const controlled = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
    await assert.rejects(controlled.inspectDocumentMetadata(input), /research_document_source_changed/);
  });
});

test('metadata wire rejects oversized, noncanonical and extra fields', () => {
  assert.deepEqual(contract.documentImportMetadataSchema.parse(empty), empty);
  for (const invalid of [{...empty, title: 'x'.repeat(1001)}, {...empty, authors: Array(101).fill('author')},
    {...empty, authors: ['x'.repeat(501)]}, {...empty, doi: 'https://doi.org/10.5555/a'},
    {...empty, arxivId: 'https://arxiv.org/abs/2601.01234'}, {...empty, publishedYear: 42}, {...empty, rawText: 'secret'}]) {
    assert.equal(contract.documentImportMetadataSchema.safeParse(invalid).success, false);
  }
  assert.equal(contract.documentImportMetadataResultSchema.safeParse({sourceHash: 'a'.repeat(64), metadata: empty, rawPdf: 'secret'}).success, false);
});
