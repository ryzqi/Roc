import assert from 'node:assert/strict';
import {before, test} from 'node:test';
import {mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api, parser;
before(async () => {
  api = await importTypeScriptModule('src/main/plugins/research/document-result-receipt.ts', {platform: 'node', tempDir: '.runtime/tmp'});
  parser = await importTypeScriptModule('src/main/plugins/research/document-parser.ts', {platform: 'node',
    external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs', 'onnxruntime-node', 'utif'], tempDir: '.runtime/tmp'});
});
async function fixture(work) {
  const root = await mkdtemp('/private/tmp/roc-result-receipt-'), output = join(root, 'output');
  try {
    const sourcePath = join(root, 'source.html'); await writeFile(sourcePath, '<p>Verified result</p>');
    const result = await parser.parseResearchDocument({projectRoot: root, sourcePath, outputDir: output,
      options: {tier: 'compact', device: 'cpu', pageRange: ''}, modelFiles: null, modelManifest: ''});
    const receipt = await api.createDocumentResultReceipt(output, result, new AbortController().signal);
    await work({root, output, result, receipt});
  } finally {await rm(root, {recursive: true, force: true});}
}
test('bounded receipt reads source-bound historical structured bytes without a duplicate result file', async () => {
  await fixture(async ({output, result, receipt}) => {
    assert.ok(JSON.stringify(receipt).length < 1024);
    assert.deepEqual(await api.readDocumentParseResult(output, receipt, result.sourceHash), JSON.parse(JSON.stringify(result)));
  });
});
test('receipt rejects changed bytes, identity, source, traversal, symlinks and cancellation', async () => {
  for (const mode of ['bytes', 'directory', 'source', 'path', 'link', 'cancel', 'fingerprint']) await fixture(async ({root, output, result, receipt}) => {
    const artifact = join(output, receipt.artifact.path);
    if (mode === 'bytes') await writeFile(artifact, (await readFile(artifact, 'utf8')).replace('Verified', 'Modified'));
    if (mode === 'directory') {await rename(output, `${output}-old`); await mkdir(output);}
    if (mode === 'path') receipt.artifact.path = '../source.html';
    if (mode === 'link') {await rename(artifact, join(root, 'target.json')); await symlink(join(root, 'target.json'), artifact);}
    if (mode === 'fingerprint') receipt.parserFingerprint = 'f'.repeat(64);
    await assert.rejects(api.readDocumentParseResult(output, receipt,
      mode === 'source' ? 'a'.repeat(64) : result.sourceHash, mode === 'cancel' ? AbortSignal.abort() : undefined));
  });
});
