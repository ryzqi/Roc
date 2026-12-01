import assert from 'node:assert/strict';
import {before, test} from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let worker, transfer, receiptApi, parser, files;
before(async () => {
  [worker, transfer, receiptApi, parser, files] = await Promise.all([
    ...['document-publication-worker', 'document-publication-transfer', 'document-result-receipt', 'document-parser', 'document-files']
      .map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {platform: 'node',
        external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs', 'onnxruntime-node', 'utif'], tempDir: '.runtime/tmp'}))
  ]);
});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const html = '<h1>Publication</h1><p>Verified source text.</p><table><tr><th>Method</th><th>Score</th></tr><tr><td>Original</td><td>42</td></tr></table>';
async function fixture(work, content = html) {
  const root = await mkdtemp('/private/tmp/roc-publication-worker-');
  try {
    const sourcePath = join(root, 'source.html'), parseOutputDir = join(root, 'parse'), outputDir = join(root, 'collect');
    await writeFile(sourcePath, content); await mkdir(outputDir);
    const parsed = await parser.parseResearchDocument({projectRoot: root, sourcePath, outputDir: parseOutputDir,
      options: {tier: 'compact', device: 'cpu', pageRange: ''}, modelFiles: null, modelManifest: ''});
    const parseReceipt = await receiptApi.createDocumentResultReceipt(parseOutputDir, parsed, new AbortController().signal);
    const input = {projectRoot: root, parseOutputDir, outputDir, parseReceipt,
      expectedSourceHash: parsed.sourceHash, requestId: randomUUID()};
    await work({root, input, parsed});
  } finally {await rm(root, {recursive: true, force: true});}
}

test('independent collector preserves stored content and coordinates without transferring raw page evidence', async () => {
  await fixture(async ({input, parsed}) => {
    const expected = await files.collectDocumentContent(input.projectRoot, input.parseOutputDir, parsed);
    const receipt = await worker.collectDocumentPublication(input);
    const actual = await transfer.readDocumentPublication(input.outputDir, receipt, input);
    assert.deepEqual(actual, JSON.parse(JSON.stringify(expected)));
    const encoded = await readFile(join(input.outputDir, receipt.artifact.path), 'utf8');
    assert.ok(!encoded.includes('nativeTextItems'));
    assert.ok(!encoded.includes('coordinateFrameContractVersion'));
    assert.ok(Buffer.byteLength(JSON.stringify(receipt)) < 2048);
  });
});

test('long strings use bounded records and the Main reader yields while assembling final content', async () => {
  await fixture(async ({input}) => {
    const receipt = await worker.collectDocumentPublication(input);
    const bytes = await readFile(join(input.outputDir, receipt.artifact.path));
    for (const line of bytes.toString('utf8').split('\n').filter(Boolean)) {
      assert.ok(Buffer.byteLength(line) + 1 <= transfer.documentPublicationLimits.maxRecordBytes);
    }
    let ticks = 0, running = true;
    const heartbeat = (async () => {while (running) {await tick(); ticks++;}})();
    try {
      const actual = await transfer.readDocumentPublication(input.outputDir, receipt, input);
      assert.ok(actual.data.content.content.length > 256 * 1024);
      assert.ok(ticks > 1, 'reader gives the event loop more than one turn');
    } finally {running = false; await heartbeat;}
    const controller = new AbortController();
    const reading = transfer.readDocumentPublication(input.outputDir, receipt, input, controller.signal);
    await tick(); controller.abort(new Error('publication_cancelled'));
    await assert.rejects(reading, /publication_cancelled/);
  }, `<p>${'原始😀text '.repeat(40_000)}</p>`);
});

test('streamed content hash preserves JSON integer-key enumeration and rejects reordered wire keys', async () => {
  await fixture(async ({input, parsed}) => {
    const collected = await files.collectDocumentContent(input.projectRoot, input.parseOutputDir, parsed);
    Object.assign(collected.data.content.runtime, {'10': 'ten', '2': 'two', '01': 'one', '4294967295': 'maximum'});
    collected.coordinates.parseHash = hash(JSON.stringify(collected.data.content));
    const receipt = await transfer.writeDocumentPublication(input.outputDir, collected, input);
    const actual = await transfer.readDocumentPublication(input.outputDir, receipt, input);
    assert.deepEqual(actual, JSON.parse(JSON.stringify(collected)));
    assert.equal(actual.coordinates.parseHash, hash(JSON.stringify(actual.data.content)));
    const file = join(input.outputDir, receipt.artifact.path);
    const records = (await readFile(file, 'utf8')).trimEnd().split('\n').map(JSON.parse);
    const first = records.findIndex(record => record.type === 'key' && record.value === '2');
    const second = records.findIndex(record => record.type === 'key' && record.value === '10');
    assert.equal(second - first, 4);
    const two = records.splice(first, 4); records.splice(second, 0, ...two);
    records.forEach((record, seq) => {record.seq = seq;});
    const wire = records.map(record => JSON.stringify(record)).join('\n') + '\n';
    await writeFile(file, wire);
    receipt.artifact.bytes = Buffer.byteLength(wire); receipt.artifact.sha256 = hash(wire);
    await assert.rejects(transfer.readDocumentPublication(input.outputDir, receipt, input), /key_order_invalid/);
  });
});

test('collector still rejects coordinated table forgery against preserved raw HTML', async () => {
  await fixture(async ({input}) => {
    const path = join(input.parseOutputDir, input.parseReceipt.artifact.path);
    const captured = JSON.parse(await readFile(path, 'utf8'));
    captured.blocks.find(block => block.table).table.rows[1].cells[1].text = '999';
    await writeFile(path, JSON.stringify(captured));
    const bytes = await readFile(path);
    input.parseReceipt.artifact = {...input.parseReceipt.artifact, bytes: bytes.length, sha256: hash(bytes)};
    await assert.rejects(worker.collectDocumentPublication(input), /research_document_table_artifact_mismatch/);
  });
});

test('Main rejects malformed scientific shapes before downstream publication code consumes them', async () => {
  for (const mode of ['table-rows', 'table-cell', 'table-column', 'equation-contexts', 'equation-locations', 'visual-references', 'visual-caption']) {
    await fixture(async ({input, parsed}) => {
      const collected = await files.collectDocumentContent(input.projectRoot, input.parseOutputDir, parsed);
      const block = collected.data.content.blocks.find(block => block.table);
      const evidence = {blockId: block.id, locator: block.locator, text: block.text,
        textSpan: {start: 0, end: block.text.length}, locations: block.locations};
      if (mode === 'table-rows') delete block.table.rows;
      if (mode === 'table-cell') block.table.rows[0].cells[0].text = {unexpected: true};
      if (mode === 'table-column') block.table.columns[0].headerCellIds = 'cell-id';
      if (mode.startsWith('equation')) {
        delete block.table; delete block.visual; block.kind = 'formula';
        block.equation = {version: 'roc-paper-equation/2', id: `equation:${block.id}`, blockId: block.id,
          status: 'missing', rawLatex: null, normalizedLatex: null, normalizationVersion: 'roc-latex-whitespace/1',
          equationNumber: null, numberEvidence: null, contexts: [evidence], references: [], variables: [],
          source: {...block.locations[0], locator: block.locator}, imagePath: null, assetId: null, warnings: []};
        if (mode === 'equation-contexts') block.equation.contexts = 'abc';
        else block.equation.contexts[0].locations = 'not-locations';
      }
      if (mode === 'visual-references') block.visual.references = 'references';
      if (mode === 'visual-caption') block.visual.captions = [{status: 'candidate', number: null, crossPage: false,
        ruleScore: .5, signals: [], evidence: {...evidence, textSpan: {start: 0, end: 'invalid'}}}];
      collected.coordinates.parseHash = hash(JSON.stringify(collected.data.content));
      const receipt = await transfer.writeDocumentPublication(input.outputDir, collected, input);
      await assert.rejects(transfer.readDocumentPublication(input.outputDir, receipt, input), undefined, mode);
    });
  }
});

test('Main rejects cyclic, mismatched and disconnected section graphs even when transport hashes match', async () => {
  for (const mode of ['self-parent', 'parent-cycle', 'duplicate-section', 'unknown-block', 'source-span', 'parent-level',
    'missing-block', 'duplicate-block', 'unknown-section', 'disconnected-path']) {
    await fixture(async ({input, parsed}) => {
      const collected = await files.collectDocumentContent(input.projectRoot, input.parseOutputDir, parsed);
      const structure = collected.data.content.structure;
      assert.ok(structure.sections.length >= 2);
      const [first, second] = structure.sections;
      if (mode === 'self-parent') first.parentId = first.id;
      if (mode === 'parent-cycle') {first.parentId = second.id; second.parentId = first.id;}
      if (mode === 'duplicate-section') structure.sections.push({...first});
      if (mode === 'unknown-block') first.blockId = 'unknown';
      if (mode === 'source-span') first.title = 'Changed title';
      if (mode === 'parent-level') second.level = first.level;
      if (mode === 'missing-block') structure.blocks.pop();
      if (mode === 'duplicate-block') structure.blocks[1].blockId = structure.blocks[0].blockId;
      if (mode === 'unknown-section') structure.blocks[0].sectionIds = ['unknown'];
      if (mode === 'disconnected-path') structure.blocks[0].sectionIds = [second.id];
      collected.coordinates.parseHash = hash(JSON.stringify(collected.data.content));
      const receipt = await transfer.writeDocumentPublication(input.outputDir, collected, input);
      await assert.rejects(transfer.readDocumentPublication(input.outputDir, receipt, input), undefined, mode);
    }, '<h1>Introduction</h1><p>Original text.</p><h2>Methods</h2><p>Detailed method.</p>');
  }
});

test('publication receipt rejects changed bytes, reused identity, wrong binding and cancellation', async () => {
  for (const mode of ['bytes', 'directory', 'link', 'source', 'fingerprint', 'request', 'parse-hash', 'cancel']) await fixture(async ({input}) => {
    const receipt = await worker.collectDocumentPublication(input), file = join(input.outputDir, receipt.artifact.path);
    if (mode === 'bytes') await writeFile(file, Buffer.concat([await readFile(file), Buffer.from('\n')]));
    if (mode === 'directory') {await rename(input.outputDir, `${input.outputDir}-old`); await mkdir(input.outputDir);}
    if (mode === 'link') {await rename(file, `${file}-old`); await symlink(`${file}-old`, file);}
    const expected = {...input, ...(mode === 'source' ? {expectedSourceHash: '0'.repeat(64)} : {}),
      ...(mode === 'request' ? {requestId: randomUUID()} : {})};
    if (mode === 'fingerprint') receipt.parserFingerprint = 'f'.repeat(64);
    if (mode === 'parse-hash') receipt.parsedArtifactHash = 'f'.repeat(64);
    await assert.rejects(transfer.readDocumentPublication(input.outputDir, receipt, expected,
      mode === 'cancel' ? AbortSignal.abort() : undefined));
  });
});

test('tree reader rejects forged keys, sequence, unfinished trees, records after EOF and overlong lines', async () => {
  for (const mode of ['duplicate-key', 'prototype-key', 'sequence', 'unfinished', 'after-eof', 'overlong', 'depth', 'unknown-type', 'key-state', 'content-hash']) await fixture(async ({input}) => {
    const receipt = await worker.collectDocumentPublication(input), file = join(input.outputDir, receipt.artifact.path);
    const records = (await readFile(file, 'utf8')).trimEnd().split('\n').map(JSON.parse);
    if (mode === 'duplicate-key' || mode === 'prototype-key') {
      const position = records.findIndex(record => record.type === 'key');
      if (mode === 'prototype-key') records[position].value = '__proto__';
      else records.splice(position, 0, {...records[position]});
    }
    if (mode === 'sequence') records[3].seq += 1;
    else records.forEach((record, seq) => {record.seq = seq;});
    if (mode === 'unfinished') records.splice(-2);
    if (mode === 'after-eof') records.push({seq: records.length, type: 'value', value: null});
    if (mode === 'depth') {
      records.splice(1, records.length - 1, ...Array.from({length: transfer.documentPublicationLimits.maxDepth + 1},
        (_, i) => ({seq: i + 1, type: 'array'})));
    }
    if (mode === 'unknown-type') records[2].type = 'anything';
    if (mode === 'key-state') records[1] = {seq: 1, type: 'key', value: 'data'};
    if (mode === 'content-hash') records.find(record => record.type === 'chunk' && record.value.includes('Verified source text')).value += ' tampered';
    let wire = records.map(record => JSON.stringify(record)).join('\n') + '\n';
    if (mode === 'overlong') wire = JSON.stringify({seq: 0, type: 'chunk', value: 'x'.repeat(65_536)}) + '\n';
    await writeFile(file, wire);
    receipt.artifact.bytes = Buffer.byteLength(wire); receipt.artifact.sha256 = hash(wire); receipt.records = records.length;
    await assert.rejects(transfer.readDocumentPublication(input.outputDir, receipt, input));
  });
});

test('collector requires a disjoint output directory and never overwrites an existing transfer', async () => {
  await fixture(async ({input}) => {
    await assert.rejects(worker.collectDocumentPublication({...input, outputDir: input.parseOutputDir}), /directory_overlap/);
    const nested = join(input.parseOutputDir, 'collect'); await mkdir(nested);
    await assert.rejects(worker.collectDocumentPublication({...input, outputDir: nested}), /directory_overlap/);
    const receipt = await worker.collectDocumentPublication(input);
    const bytes = await readFile(join(input.outputDir, receipt.artifact.path));
    await assert.rejects(worker.collectDocumentPublication(input), /EEXIST/);
    assert.deepEqual(await readFile(join(input.outputDir, receipt.artifact.path)), bytes);
  });
});
