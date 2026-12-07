import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, open, readdir, realpath, rm, stat, utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {before, test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const identity = {paperId: 'fixture', documentId: 'doc', knowledgeDocumentId: 'doc:parse', parseId: 'parse',
  sourceHash: 'a'.repeat(64), parserFingerprint: 'b'.repeat(64)};
function manuscript(paragraphs) {
  const blocks = [];
  function add(kind, text) {
    const id = `b${blocks.length}`;
    blocks.push({id, kind, text, label: kind, locator: `block ${id}`, locations: []});
  }
  add('heading', 'Methods');
  const references = Math.min(paragraphs, 128);
  for (let i = 0; i < paragraphs; i++) add('paragraph', `A result in study [${i % references + 1}].`);
  add('heading', 'References');
  for (let i = 0; i < references; i++) add('paragraph', `[${i + 1}] Study ${i + 1}.`);
  return {identity, content: {sourceHash: identity.sourceHash, parserFingerprint: identity.parserFingerprint, blocks,
    quality: {version: 'roc-paper-quality/1', coverageDefinition: 'clipped-rectangle-union/measured-page-area',
      pages: [], status: 'good', failure: null}}};
}
let buildPaperIR, PaperIRRepository;
before(async () => {
  [{buildPaperIR}, {PaperIRRepository}] = await Promise.all(['paper-ir-builder', 'paper-ir-repository']
    .map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node'})));
});
async function withStore(run) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-paper-hotpaths-')));
  try {await run(new PaperIRRepository(root), root);} finally {await rm(root, {force: true, recursive: true});}
}

test('numbered citations keep source order, exact spans and independent targets across repeated markers', () => {
  const input = manuscript(40);
  input.content.blocks[1].text = 'First [2], second [2, 1, 2] and missing [900].';
  const ir = buildPaperIR(input), [first, second, missing] = ir.citations;
  assert.equal(ir.citations.length, 42);
  assert.deepEqual(first.targetIds, [ir.references[1].id]);
  assert.deepEqual(second.targetIds, [ir.references[1].id, ir.references[0].id]);
  assert.deepEqual(missing.unresolvedTargets, ['900']);
  assert.equal(missing.status, 'candidate');
  for (const marker of [first, second, missing]) {
    const {start, end} = marker.sourceLocator.textSpan;
    assert.equal(input.content.blocks[1].text.slice(start, end), marker.text);
    assert.deepEqual(ir.relations.filter(edge => edge.type === 'references' && edge.fromId === marker.id)
      .map(edge => edge.toId), marker.targetIds);
  }
});

test('republishing unchanged verified bytes never creates a staging entry in the receipt directory', () => withStore(async (store, root) => {
  const ir = buildPaperIR(manuscript(40)), receipt = await store.publish(ir), dir = dirname(join(root, receipt.path));
  await utimes(dir, new Date('2001-01-01'), new Date('2001-01-01'));
  const before = await stat(dir, {bigint: true});
  assert.deepEqual(await store.publish(ir), receipt);
  assert.equal((await stat(dir, {bigint: true})).mtimeNs, before.mtimeNs);
}));

test('partial staging write failure leaves neither a receipt nor temporary bytes, and retry succeeds', async t => {
  await withStore(async (store, root) => {
    const ir = buildPaperIR(manuscript(4)), probe = await open(join(root, 'probe'), 'wx');
    const prototype = Object.getPrototypeOf(probe);
    await probe.close();
    const failure = Object.assign(new Error('fixture write failure'), {code: 'ENOSPC'});
    const write = t.mock.method(prototype, 'writeFile', async function (data) {
      const partial = Buffer.from(data).subarray(0, 16);
      await this.write(partial, 0, partial.length, 0);
      throw failure;
    });
    try {
      await assert.rejects(store.publish(ir), error => error === failure);
      const entries = await readdir(root, {recursive: true});
      assert.ok(entries.every(path => !path.includes('.staging-') && !path.endsWith('.json')));
    } finally {write.mock.restore();}
    const receipt = await store.publish(ir);
    assert.deepEqual(await store.read(receipt), ir);
  });
});

// Opt-in, descriptive only. Same fixture, entry points, counts and serialized digest can be compared across revisions.
test('profile publication of a citation-rich manuscript', {skip: process.env.ROC_PAPER_IR_BENCH !== '1'}, async () => {
  await withStore(async (store) => {
    const input = manuscript(3000), samples = {buildMs: [], republishMs: []};
    buildPaperIR(manuscript(128));
    let ir, receipt;
    for (let n = 0; n < 5; n++) {
      ir = undefined;
      globalThis.gc?.(); // With --expose-gc, discard the prior result outside timed work.
      const start = performance.now();
      ir = buildPaperIR(input);
      samples.buildMs.push(Math.round(performance.now() - start));
      if (!receipt) receipt = await store.publish(ir);
      globalThis.gc?.();
      const again = performance.now();
      assert.deepEqual(await store.publish(ir), receipt);
      samples.republishMs.push(Math.round(performance.now() - again));
    }
    const digest = createHash('sha256').update(JSON.stringify(ir)).digest('hex');
    assert.equal(receipt.sha256, digest);
    assert.equal(ir.citations.length, 3000);
    console.log(JSON.stringify({blocks: ir.blocks.length, citations: ir.citations.length, relations: ir.relations.length,
      bytes: receipt.size, sha256: digest, manualGc: Boolean(globalThis.gc), peakRssKiB: process.resourceUsage().maxRSS, ...samples}));
  });
});
