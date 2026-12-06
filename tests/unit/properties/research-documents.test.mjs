import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {createHash} from 'node:crypto';
import {access, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import {fc, asyncProperty} from '../../property-support.mjs';
import {createResearchFixture, documentPublicationTools, loadResearchTestApi} from '../fixtures/research-test-kit.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

let api, ScientificLibraryIndexService;
before(async () => {[api, {ScientificLibraryIndexService}] = await Promise.all([loadResearchTestApi(),
  importTypeScriptModule('src/main/plugins/research/scientific-library-index.ts', {platform: 'node'})]);});
after(() => api?.dispose());
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 40}).map(xs => xs.join(''));
const hash = value => createHash('sha256').update(value).digest('hex');
const logger = {info() {}, warn() {}, error() {}};
const options = () => ({tier: 'compact', device: 'cpu', pageRange: ''});
function entry(title) {
  const metadata = {id: title, source: 'local', externalId: title, doi: null, title, authors: [], abstract: null,
    publishedYear: null, citationCount: null, url: null, openAccessUrl: null,
    importedAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:00Z'};
  return {metadata, bibliography: api.bibliographyFromRecord(metadata, new Set())};
}
function importSource(f, bytes, extension = 'pdf', itemId = null) {
  return f.repository.documents.importWithReceipt({id: 'document', libraryItemId: itemId, entry: itemId === null ? entry('Generated paper') : null,
    projectId: f.project.id, filename: `source.${extension}`, mediaType: extension === 'pdf' ? 'application/pdf' : 'text/html',
    sourcePath: `source.${extension}`, sourceHash: hash(bytes), size: bytes.length}, () => {}).document;
}

asyncProperty(['5637f2f', '46822f6'], 'stored PDFs announce availability before parsing and ready status hashes only indexed source spans',
  [word, word, fc.integer({min: 1, max: 4})], async (body, excluded, references) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-document-'));
    const f = createResearchFixture(api, 'reading', root); let service, embeddings;
    try {
      const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), page = pdf.addPage([600, 800]);
      page.drawText('2 Method', {x: 30, y: 740, size: 14, font});
      page.drawText(`Originalmethod ${body} preserves source identity.`, {x: 30, y: 700, size: 11, font});
      page.drawText('References', {x: 30, y: 600, size: 14, font});
      for (let n = 0; n < references; n++) page.drawText(`[${n + 1}] Excludedreference ${excluded}.`, {x: 30, y: 560 - n * 25, size: 11, font});
      const bytes = Buffer.from(await pdf.save()); await writeFile(join(root, 'source.pdf'), bytes);
      const item = f.repository.library.import([entry(body)], f.project.id).items[0];
      const notifications = []; f.repository.library.onChanged = (items, kind) => notifications.push({items, kind});
      const document = importSource(f, bytes, 'pdf', item.id);
      assert.equal(notifications.length, 1); assert.equal(notifications[0].kind, 'import');
      assert.equal(notifications[0].items[0].id, document.libraryItemId);
      assert.equal(document.status, 'imported'); assert.equal(document.currentParseId, null);
      assert.deepEqual(await readFile(join(root, f.repository.documents.sourcePath(document.id))), bytes);
      f.repository.knowledge.saveEmbeddingConfig({id: 'generated', name: 'Generated', baseUrl: 'https://fixture.invalid',
        model: body, dimensions: 3, enabled: true}, 'secret');
      let calls = 0, parses = 0;
      embeddings = new api.ResearchEmbeddingService(f.repository.knowledge, {embed: async ({texts}) => {calls++; return texts.map(() => [3, 4, 0]);}},
        {secrets: {get: async () => 'secret'}, logger});
      const scientific = new ScientificLibraryIndexService(f.repository, embeddings, root);
      service = new api.ResearchDocumentService(f.repository, documentPublicationTools(api, {defaultParseOptions: options,
        parseDocument: input => {parses++; return api.parseResearchDocument({...input, modelFiles: null, modelManifest: ''});}}), root, null, null, scientific);
      const handlers = new Map();
      api.registerResearchDocumentCapabilities({pluginId: 'research', capabilities: {register(_id, descriptor, handler) {
        handlers.set(descriptor.name, {descriptor, handler});}}}, f.repository.documents, service);
      const status = async () => {
        const {descriptor, handler} = handlers.get('research.document.statusMany');
        return (await handler(descriptor.inputSchema.parse({projectId: f.project.id, libraryItemIds: [document.libraryItemId]}))).items[0].documents[0];
      };
      assert.equal((await status()).indexStatus, 'unavailable');
      const parsed = await service.parse(document.id, null); assert.equal(parsed.status, 'ready');
      const full = f.repository.documents.parsed(document.id, parsed.currentParseId).data.content.content;
      const knowledgeId = `document:${parsed.currentParseId}`, selected = f.repository.knowledge.knowledgeDocument(knowledgeId);
      assert.match(full, /Excludedreference/u); assert.doesNotMatch(selected.content, /Excludedreference/u);
      assert.notEqual(hash(full), hash(selected.content));
      const snapshot = {calls, parses, changes: f.db.prepare('SELECT total_changes()').pluck().get()};
      assert.equal((await status()).indexStatus, 'ready');
      assert.deepEqual({calls, parses, changes: f.db.prepare('SELECT total_changes()').pluck().get()}, snapshot);
      f.db.prepare('UPDATE research_knowledge_documents SET content_hash=? WHERE id=?').run(hash(full), knowledgeId);
      assert.equal((await status()).indexStatus, 'failed');
    } finally {await service?.shutdown(); await embeddings?.shutdown(); await f.close(); await rm(root, {recursive: true, force: true});}
  }, {numRuns: 16});

asyncProperty(['ef7ffce'], 'generated shared-parse waiters own cancellation and recheck their destination without stopping the owner',
  [word, fc.array(fc.constantFrom('keep', 'abort', 'stale'), {minLength: 1, maxLength: 8})], async (text, states) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-waiter-'));
    const f = createResearchFixture(api, 'reading', root), gate = Promise.withResolvers(), entered = Promise.withResolvers(); let service;
    try {
      const bytes = Buffer.from(`<h1>Methods</h1><p>Shared owner ${text}.</p>`); await writeFile(join(root, 'source.html'), bytes);
      const document = importSource(f, bytes, 'html'); let parses = 0;
      service = new api.ResearchDocumentService(f.repository, documentPublicationTools(api, {defaultParseOptions: options,
        async parseDocument(input) {parses++; entered.resolve(); await gate.promise; return api.parseResearchDocument({...input, modelFiles: null, modelManifest: ''});}}), root);
      const owner = service.parse(document.id, 'compact'); await entered.promise;
      const waiters = states.map((state, index) => {
        const controller = new AbortController(); let current = true;
        const result = service.parseForBatch(document.id, controller.signal, () => {if (!current) throw new Error(`stale_${index}`);}, 'compact')
          .then(value => ({value}), error => ({error}));
        if (state === 'abort') controller.abort(new Error(`cancel_${index}`));
        if (state === 'stale') current = false;
        return result;
      });
      gate.resolve(); assert.equal((await owner).status, 'ready');
      for (const [index, result] of (await Promise.all(waiters)).entries()) {
        if (states[index] === 'keep') assert.equal(result.value.status, 'ready');
        else assert.equal(result.error.message, `${states[index] === 'abort' ? 'cancel' : 'stale'}_${index}`);
      }
      assert.equal(parses, 1); assert.equal(f.repository.documents.runs(document.id).length, 1);
    } finally {gate.resolve(); await service?.shutdown(); await f.close(); await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['041d663', 'e07fa86', '16325d5', '77f9461'], 'project publication binds each generated IR generation and retains failed worker input only while exit is unproven',
  [word, fc.boolean(), fc.integer({min: 0, max: 4}), fc.constantFrom('research_process_kill_failed', 'research_process_supervision_failed',
    'research_process_completion_failed', 'ordinary')], async (text, cancel, depth, code) => {
    const root = await realpath(await mkdtemp('/private/tmp/roc-property-index-')), workspace = join(root, 'workspace'); await mkdir(workspace);
    const f = createResearchFixture(api, 'reading', workspace); let indexer, embeddings;
    try {
      const source = `<h1>Original</h1><p>Retained ${text} source text.</p>`; await writeFile(join(workspace, 'paper.html'), source);
      const {projectId, revision, ...settings} = f.repository.indexing.settings(f.project.id);
      f.repository.indexing.saveSettings(projectId, revision, {...settings, kinds: ['html'], watch: false});
      embeddings = new api.ResearchEmbeddingService(f.repository.knowledge, {embed: async () => {throw new Error('unexpected embedding');}},
        {secrets: {get: async () => null}, logger});
      let invoke = input => api.parseResearchDocument({...input, modelFiles: null, modelManifest: ''});
      indexer = new api.ResearchIndexService(f.repository, {identity: async () => 'generated-parser', defaultParseOptions: options,
        parseDocument: input => invoke(input)}, embeddings, join(root, 'storage'), logger);
      const job = async () => {f.repository.indexing.requestScan(projectId, true); await indexer.scan(projectId, new AbortController().signal);
        return f.repository.indexing.beginJob(f.repository.indexing.nextJob().id);};
      const initial = await job(); await indexer.process(initial, new AbortController().signal);
      assert.equal(f.repository.indexing.job(initial.id).status, 'ready');
      const snapshot = () => ({payload: f.repository.indexing.cached(initial.fileId).payload,
        chunks: f.db.prepare('SELECT * FROM research_knowledge_chunks ORDER BY id').all(),
        generations: f.db.prepare("SELECT * FROM research_scientific_index_generations WHERE status='active' ORDER BY id").all()});
      const original = snapshot(); assert.equal(original.generations.length, 1);
      const entered = Promise.withResolvers(), controller = new AbortController(); let output, directory;
      const failure = () => {let error = code === 'ordinary' ? new Error('research_parser_failed') : Object.assign(new Error(code), {code});
        for (let i = 0; i < depth; i++) error = i % 2 ? new Error('wrapper', {cause: error}) : new AggregateError([error], 'wrapper');
        return error;};
      invoke = async input => {output = input.outputDir; directory = input.jobDir; await mkdir(output); await writeFile(join(output, 'input'), text);
        if (!cancel) throw failure();
        return await new Promise((_resolve, reject) => {input.signal.addEventListener('abort', () => reject(failure()), {once: true}); entered.resolve();});};
      const attempt = await job(), pending = indexer.process(attempt, controller.signal);
      if (cancel) {await entered.promise; controller.abort();} await pending;
      assert.equal(f.repository.indexing.job(attempt.id).status, cancel ? 'cancelled' : 'failed');
      if (code === 'ordinary') await assert.rejects(access(directory), {code: 'ENOENT'});
      else {assert.equal(await readFile(join(output, 'input'), 'utf8'), text); await indexer.shutdown(); await access(output);}
      assert.deepEqual(snapshot(), original); assert.equal(await readFile(join(workspace, 'paper.html'), 'utf8'), source);
    } finally {await indexer?.shutdown(); await embeddings?.shutdown(); await f.close(); await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});
