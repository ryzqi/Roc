import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from 'esbuild';
import {fc, property, asyncProperty} from '../../property-support.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {loadResearchPluginApi} from '../../fixtures/research-plugin-fixture.mjs';

let arxiv, budgets, translation, receipts, parser, pluginApi, plugin, card, guardedRaster;
before(async () => {
  [arxiv, budgets, translation, receipts, parser, card] = await Promise.all([
    'src/shared/arxiv-identifier.ts',
    'src/main/plugins/research/research-raster-budget.ts',
    'src/main/plugins/research/reading-translation.ts',
    'src/main/plugins/research/document-result-receipt.ts',
    'src/main/plugins/research/document-parser.ts',
    'src/main/plugins/research/paper-card-service.ts'
  ].map(entry => importTypeScriptModule(entry, {platform: 'node',
    external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs', 'onnxruntime-node', 'utif'], tempDir: '.runtime/tmp'})));
  pluginApi = await loadResearchPluginApi(); plugin = pluginApi.createResearchPlugin({});
  // Fail the test if a rejected header reaches either native decoder.
  const compiled = await build({entryPoints: ['src/main/plugins/research/research-raster.ts'], bundle: true,
    write: false, platform: 'node', format: 'esm', plugins: [{name: 'property-decoder-guard', setup(builder) {
      builder.onResolve({filter: /^(@napi-rs\/canvas|utif)$/}, args => ({path: args.path, namespace: 'guard'}));
      builder.onLoad({filter: /.*/, namespace: 'guard'}, args => ({loader: 'js', contents: args.path === 'utif'
        ? 'export default {decode(){throw new Error("native_decoder_reached")}};'
        : 'export function loadImage(){throw new Error("native_decoder_reached")}; export function createCanvas(){throw new Error("native_decoder_reached")};'}));
    }}]});
  guardedRaster = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
});
after(async () => {await plugin?.shutdown(); await pluginApi?.dispose();});

const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 32}).map(xs => xs.join(''));
const modernId = fc.record({year: fc.integer({min: 15, max: 99}), month: fc.integer({min: 1, max: 12}),
  sequence: fc.integer({min: 1, max: 99999}), version: fc.integer({min: 1, max: 10000})});

property(['20b7e43'], 'all official exact arXiv forms resolve to the same canonical versioned identifier',
  [modernId, fc.constantFrom('plain', 'prefix', 'abs', 'pdf', 'html'), fc.boolean()], (value, form, www) => {
    const id = `${String(value.year).padStart(2, '0')}${String(value.month).padStart(2, '0')}.${String(value.sequence).padStart(5, '0')}`;
    const versioned = `${id}v${value.version}`, host = www ? 'www.arxiv.org' : 'arxiv.org';
    const input = {plain: versioned, prefix: `arXiv:${versioned}`, abs: `https://${host}/abs/${versioned}`,
      pdf: `https://${host}/pdf/${versioned}.pdf`, html: `https://${host}/html/${versioned}`}[form];
    assert.equal(arxiv.arxivQueryFromInput(input), versioned);
    assert.equal(arxiv.arxivQueryFromInput(`https://${host}/abs/${versioned}?query=1`), versioned);
    assert.deepEqual(arxiv.normalizeResearchArxiv(versioned), {id, version: value.version});
    for (const bad of [`https://${host}.invalid/abs/${versioned}`, `https://${host}:8443/abs/${versioned}`,
      `${id}v0`, id.replace(/^(\d{2})\d{2}/u, '$100')]) {
      assert.equal(arxiv.arxivQueryFromInput(bad), null, bad);
    }
  });

property(['7c43701'], 'raster admission agrees with independent pixel and document budgets',
  [fc.array(fc.record({width: fc.integer({min: 1, max: 10000}), height: fc.integer({min: 1, max: 10000})}),
    {maxLength: 55})], sizes => {
    const allowed = sizes.length > 0 && sizes.every(s => s.width * s.height <= 25_000_000)
      && sizes.reduce((n, s) => n + s.width * s.height, 0) <= 1_000_000_000;
    if (allowed) budgets.assertRasterDocumentBudget(sizes);
    else assert.throws(() => budgets.assertRasterDocumentBudget(sizes), /research_image_/u);
    for (const size of sizes) {
      if (size.width * size.height <= 25_000_000) budgets.assertRasterSize(size.width, size.height);
      else assert.throws(() => budgets.assertRasterSize(size.width, size.height), /research_image_too_large/u);
    }
  });

asyncProperty(['7c43701'], 'oversized generated image headers reject before native decoding',
  [fc.integer({min: 5001, max: 65535}), fc.integer({min: 5000, max: 65535}), fc.constantFrom('.png', '.jpg')],
  async (width, height, extension) => {
    let bytes;
    if (extension === '.png') {
      bytes = Buffer.alloc(45); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
      bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
      bytes[24] = 8; bytes[25] = 6; bytes.write('IEND', 37);
    } else {
      bytes = Buffer.from([255, 216, 255, 192, 0, 11, 8, 0, 0, 0, 0, 1, 1, 17, 0, 255, 217]);
      bytes.writeUInt16BE(height, 7); bytes.writeUInt16BE(width, 9);
    }
    await assert.rejects(guardedRaster.decodeRasterDocument(bytes, extension), /research_image_too_large/u);
  });

asyncProperty(['897b573'], 'translation channels preserve every generated source chunk and the explicit target',
  [fc.oneof(fc.array(fc.constantFrom('a', 'Z', '中', '&', '+', '<', '>', '$', '\n'), {minLength: 1, maxLength: 100}),
    fc.array(fc.constantFrom('a', 'Z', '中', '&', '+', '<', '>', '$', '\n'), {minLength: 3001, maxLength: 9000}))
    .map(chars => `Source ${chars.join('')} end`), fc.constantFrom('google', 'model'), fc.constantFrom('en', 'ja', 'fr', 'zh-CN')],
  async (text, provider, target) => {
    const source = [], outputs = [], values = new Map(); let modelHandles = 0;
    const respond = chunk => {source.push(chunk); const result = `translated:${source.length}:${chunk.length}`; outputs.push(result); return result;};
    const service = new translation.ReadingTranslationService({config: {get: key => values.get(key) ?? null,
      set: (key, value) => values.set(key, value)}}, {async createDefaultChatModel(options) {
      modelHandles++; assert.equal(provider, 'model'); assert.deepEqual(options, {streaming: false});
      return {model: {async invoke(messages, {signal}) {
        assert.deepEqual(messages.map(m => m.role), ['system', 'user']);
        assert.match(messages[0].content, new RegExp(`into ${target}`, 'u')); assert.equal(signal.aborted, false);
        return {text: respond(messages[1].content), response_metadata: {finish_reason: 'stop'}, additional_kwargs: {}};
      }}};
    }}, async (url, options) => {
      assert.equal(provider, 'google'); const request = new URL(url);
      assert.equal(request.origin + request.pathname, 'https://clients5.google.com/translate_a/t');
      assert.deepEqual(Object.fromEntries(request.searchParams), {client: 'gtx', sl: 'auto', tl: target});
      assert.deepEqual([...options.form.keys()], ['q']); assert.equal(options.signal.aborted, false);
      return JSON.stringify([[respond(options.form.get('q')), 'auto']]);
    });
    try {
      service.save({provider: provider === 'google' ? 'model' : 'google', target: target === 'en' ? 'ja' : 'en'});
      assert.deepEqual(await service.translate({projectId: 'property', provider, target, text}),
        {provider, target, text: outputs.join('\n')});
      assert.equal(source.join(''), text); assert.ok(source.every(chunk => chunk.length <= 3001));
      assert.equal(modelHandles, provider === 'model' ? 1 : 0);
      await assert.rejects(service.translate({projectId: 'property', target, text}), {name: 'ZodError'});
    } finally {await service.shutdown();}
  }, {numRuns: 35});

asyncProperty(['a0fd4d2'], 'bounded parse receipts round-trip generated content and reject identity or byte substitution',
  [word, fc.constantFrom('bytes', 'directory', 'source', 'path', 'link', 'cancel', 'fingerprint')], async (text, mode) => {
    const root = await mkdtemp('/private/tmp/roc-property-receipt-'), output = join(root, 'output');
    try {
      const sourcePath = join(root, 'source.html'); await writeFile(sourcePath, `<h1>Method</h1><p>${text}</p>`);
      const result = await parser.parseResearchDocument({projectRoot: root, sourcePath, outputDir: output,
        options: {tier: 'compact', device: 'cpu', pageRange: ''}, modelFiles: null, modelManifest: ''});
      const receipt = await receipts.createDocumentResultReceipt(output, result, new AbortController().signal);
      assert.ok(JSON.stringify(receipt).length < 1024);
      assert.deepEqual(await receipts.readDocumentParseResult(output, receipt, result.sourceHash), JSON.parse(JSON.stringify(result)));
      const artifact = join(output, receipt.artifact.path);
      if (mode === 'bytes') await writeFile(artifact, (await readFile(artifact, 'utf8')).replace(text, `${text}changed`));
      if (mode === 'directory') {await rename(output, `${output}-old`); await mkdir(output);}
      if (mode === 'path') receipt.artifact.path = '../source.html';
      if (mode === 'link') {await rename(artifact, join(root, 'target.json')); await symlink(join(root, 'target.json'), artifact);}
      if (mode === 'fingerprint') receipt.parserFingerprint = 'f'.repeat(64);
      await assert.rejects(receipts.readDocumentParseResult(output, receipt, mode === 'source' ? 'a'.repeat(64) : result.sourceHash,
        mode === 'cancel' ? AbortSignal.abort() : undefined));
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

property(['60e29c8'], 'startup manifest exposes all batch operations with schemas that validate generated requests',
  [word, fc.uuid(), fc.integer({min: 0, max: 100000})], (projectId, batchId, offset) => {
    const capabilities = plugin.manifest.capabilities;
    assert.equal(new Set(capabilities.map(value => value.name)).size, capabilities.length);
    for (const operation of ['start', 'list', 'read', 'retry']) {
      const descriptor = capabilities.find(value => value.name === `research.documentImportBatch.${operation}`);
      assert.ok(descriptor, operation); assert.equal(descriptor.version, '1.0.0');
      const input = operation === 'list' ? {projectId, offset} : operation === 'start'
        ? {projectId, requestId: batchId, libraryItemId: null, sourcePaths: [`/tmp/${projectId}.pdf`]} : {projectId, batchId};
      assert.equal(descriptor.inputSchema.safeParse(input).success, true, operation);
      assert.equal(descriptor.inputSchema.safeParse({...input, unknownProperty: batchId}).success, false);
    }
  });

asyncProperty(['4d5ea75'], 'generated cited paper-card output cannot publish when the provider truncates it',
  [word, fc.constantFrom('length', 'max_tokens'), fc.constantFrom('openai_compatible', 'anthropic_compatible')],
  async (chunkId, finishReason, providerType) => {
    let calls = 0;
    const generate = card.createPaperCardGenerator({async createDefaultChatModel(options) {
      assert.deepEqual(options, {streaming: true, maxOutputTokens: 8000});
      return {provider: {type: providerType}, model: {withStructuredOutput: (_schema, outputOptions) => ({async invoke(messages) {
        calls++; assert.equal(outputOptions.includeRaw, true);
        assert.equal(JSON.parse(messages[1].content).blocks[0].source.chunkId, chunkId);
        return {raw: {response_metadata: finishReason === 'length' ? {finish_reason: finishReason} : {stop_reason: finishReason}, additional_kwargs: {}}, parsed: {
          sections: ['problem', 'contribution', 'method', 'experimental_setup', 'results', 'limitations']
            .map(role => ({role, body: `Cited ${chunkId}`, chunkIds: [chunkId]}))}};
      }})}};
    }});
    await assert.rejects(generate('Generated paper', [{source: {chunkId, semanticRole: 'results', sectionPath: ['Results']},
      text: `Evidence ${chunkId}`}], new AbortController().signal), /wiki_paper_generation_output_truncated/u);
    assert.equal(calls, 1);
  });
