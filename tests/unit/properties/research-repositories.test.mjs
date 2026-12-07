import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fc, asyncProperty} from '../../property-support.mjs';
import {createResearchFixture, loadResearchTestApi} from '../fixtures/research-test-kit.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

let api, builder, irRepository, quality, semantics, legacy, visuals;
before(async () => {
  [api, builder, irRepository, quality, semantics, legacy, visuals] = await Promise.all([
    loadResearchTestApi(), ...['paper-ir-builder', 'paper-ir-repository', 'pdf-quality-assessor', 'paper-semantic-service', 'paper-ir', 'pdf-caption-linker']
      .map(name => importTypeScriptModule(`src/main/plugins/research/${name}.ts`, {
        platform: 'node', external: ['@langchain/core/messages'], tempDir: '.runtime/tmp'}))
  ]);
});
after(() => api?.dispose());
const hash = value => createHash('sha256').update(value).digest('hex');
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 40}).map(xs => xs.join(''));
const block = (id, kind, text, y) => ({id, kind, text, label: kind, locator: `page 1 ${id}`, imagePath: null,
  locations: [{page: 1, bbox: [10, y, 300, y + 20], coordinateOrigin: 'TOPLEFT'}]});
function content(text, figures = 1) {
  const blocks = visuals.attachPaperVisuals([block('uncertain', 'paragraph', `An original scientific passage ${text}.`, 0),
    block('heading', 'heading', '2 Method', 30), block('body', 'paragraph', `Original method ${text}.`, 60),
    ...Array.from({length: figures}, (_, i) => block(`figure-${i}`, 'figure', '', 100 + i * 22))]);
  return {sourceHash: hash(text), parserFingerprint: 'b'.repeat(64), blocks,
    quality: quality.assessPdfQuality({pages: [{page: 1, regions: [], coordinateFrame: {
      kind: 'image', page: 1, width: 400, height: 400, unit: 'raster-pixel', coordinateOrigin: 'TOPLEFT'}}], blocks})};
}
function irFor(text, parseId = 'parse-one', figures = 1, overrides = {}) {
  const source = content(text, figures);
  return builder.buildPaperIR({identity: {paperId: 'paper', documentId: 'document', parseId,
    knowledgeDocumentId: `document:${parseId}`, sourceHash: source.sourceHash, parserFingerprint: source.parserFingerprint, ...overrides}, content: source});
}
function paper(f, id, projectId = f.project.id) {
  const metadata = {id, source: 'local', externalId: id, doi: null, title: id, authors: [], abstract: null,
    publishedYear: null, citationCount: null, url: null, openAccessUrl: null,
    importedAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:00Z'};
  return f.repository.library.import([{metadata, bibliography: api.bibliographyFromRecord(metadata, new Set())}], projectId).items[0];
}

asyncProperty(['8b40c1b', 'fac2d72'], 'semantic source digests survive any number of textless figures through cache publication',
  [word, fc.integer({min: 1, max: 8}), fc.constantFrom('classified', 'failed')], async (text, figures, status) => {
    const f = createResearchFixture(api, 'reading');
    try {
      const {indexing} = f.repository;
      indexing.bindRoot(f.project.id, f.project.workspacePath);
      indexing.reconcile(f.project.id, indexing.beginScan(f.project.id),
        [{path: 'original.pdf', kind: 'pdf', size: 100, signature: text}], false, null, new Map([['pdf', 'fixture-parser']]));
      const job = indexing.beginJob(indexing.nextJob().id), source = content(text, figures), paperId = `project-index:${job.fileId}`;
      const enriched = await semantics.enrichPaperSemantics(source.blocks, undefined, async rows => {
        if (status === 'failed') throw new Error('generated provider failure');
        return {output: {blocks: rows.map(({blockId}) => ({blockId, roles: [{role: 'contribution', confidence: .9}]}))},
          providerId: 'fixture-provider', modelId: 'fixture-model', inputTokens: 300, outputTokens: 80};
      }, new AbortController().signal);
      assert.equal(enriched.observation.status, status);
      assert.equal(enriched.sourceDigest, semantics.paperSemanticSourceDigest(source.blocks.filter(b => b.text.trim())));
      const ir = builder.buildPaperIR({identity: {paperId, documentId: paperId, knowledgeDocumentId: paperId,
        parseId: 'parse-one', sourceHash: source.sourceHash, parserFingerprint: source.parserFingerprint}, content: source, structure: enriched.structure});
      const chunks = legacy.paperBlocks(source.blocks, {paperId, parseId: 'parse-one', sourceHash: source.sourceHash}, enriched.structure);
      const payload = {content: chunks.map(c => c.content).join('\n\n'), chunks, sourceHash: source.sourceHash,
        parserFingerprint: source.parserFingerprint, parserKey: job.input.parserKey, parserVersion: 'fixture-parser',
        parseArtifactId: 'parse-one', artifactPath: 'artifacts/fixture', paperIR: irRepository.paperIRArtifact(ir),
        paperIRVersion: ir.version, semanticEnrichment: enriched};
      indexing.publishText(job, payload, 'sources/original.pdf');
      assert.deepEqual(indexing.cached(job.fileId).payload, payload);
      assert.equal(indexing.cached(job.fileId).payload.chunks.filter(c => !c.content).length, figures);
      assert.ok(f.repository.knowledge.knowledgeChunks(paperId).every(c => c.content.trim()));
      const corrupted = structuredClone(payload); corrupted.semanticEnrichment.sourceDigest = 'f'.repeat(64);
      delete corrupted.paperIR; delete corrupted.paperIRVersion;
      assert.throws(() => indexing.publishText(job, corrupted, 'sources/original.pdf'), /research_index_semantic_source_changed/u);
      assert.deepEqual(indexing.cached(job.fileId).payload, payload);
    } finally {await f.close();}
  }, {numRuns: 24});

asyncProperty(['bbc8e76', '591d5f4'], 'validated Paper IR serialization round-trips generated Unicode bytes without mutating historical artifacts',
  [fc.string({minLength: 1, maxLength: 200}), fc.integer({min: 1, max: 5})], async (text, figures) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'roc-property-ir-')));
    try {
      const store = new irRepository.PaperIRRepository(root), ir = irFor(text, 'parse-one', figures);
      const [a, b] = await Promise.all([store.publish(ir), store.publish(ir)]);
      assert.deepEqual(a, b);
      const bytes = await readFile(join(root, a.path));
      assert.equal(a.sha256, hash(bytes)); assert.deepEqual(await store.read(a), ir);
      const next = await store.publish(irFor(`${text} next`, 'parse-two', figures));
      assert.equal(store.isCurrent(a, next), false); assert.deepEqual(await readFile(join(root, a.path)), bytes);
      const tampered = Buffer.from(bytes); tampered[Math.floor(bytes.length / 2)] ^= 1;
      await writeFile(join(root, a.path), tampered);
      await assert.rejects(store.read(a), /artifact_changed/u);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 24});

asyncProperty(['9bb65e0'], 'legacy generation envelopes retain their exact artifact owners and reject forged metadata',
  [word, fc.integer({min: 2, max: 6}), fc.constantFrom('hash', 'owner', 'version')], async (text, count, damage) => {
    const f = createResearchFixture(api, 'reading');
    try {
      const store = f.repository.scientificIndex, created = [];
      for (let n = 0; n < count; n++) {
        const ir = irFor(`${text} ${n}`, `parse-${n}`);
        const generation = store.begin({ir, projectId: f.project.id, embedding: null,
          source: {kind: 'project', fileId: 'file', artifactId: ir.identity.parseId}});
        store.publish(generation.id, () => ({paperIR: generation.snapshot.paperIR, embedding: null}));
        created.push(generation);
      }
      const old = created[0], saved = {...old.snapshot, paperIR: {...old.snapshot.paperIR, version: 'roc-paper-ir/2.1'}};
      const update = snapshot => {
        const json = JSON.stringify(snapshot);
        f.db.prepare('UPDATE research_scientific_index_generations SET paper_ir_version=?,snapshot_json=?,snapshot_hash=? WHERE id=?')
          .run(snapshot.paperIR.version, json, hash(json), old.id);
      };
      update(saved);
      const rows = f.db.prepare('SELECT * FROM research_scientific_index_generations ORDER BY rowid').all();
      assert.deepEqual(f.repository.indexing.referencedArtifacts(), new Set(created.map(g => g.snapshot.source.artifactId)));
      assert.deepEqual(f.db.prepare('SELECT * FROM research_scientific_index_generations ORDER BY rowid').all(), rows);
      assert.throws(() => store.get(old.id), /roc-paper-ir\/2\.2/u);
      if (damage === 'hash') f.db.prepare('UPDATE research_scientific_index_generations SET snapshot_hash=? WHERE id=?').run('f'.repeat(64), old.id);
      if (damage === 'owner') update({...saved, source: {...saved.source, artifactId: `foreign-${text}`}});
      if (damage === 'version') update({...saved, paperIR: {...saved.paperIR, version: `unknown-${text}`}});
      assert.throws(() => f.repository.indexing.referencedArtifacts(), /snapshot_changed|scope_invalid|roc-paper-ir/u);
    } finally {await f.close();}
  }, {numRuns: 24});

asyncProperty(['3ca1e75'], 'note deletion is fenced by every generated revision and cannot revive an erased draft',
  [fc.array(word, {minLength: 1, maxLength: 12}), fc.boolean()], async (edits, archived) => {
    const f = createResearchFixture(api, 'reading');
    try {
      const reading = new api.ReadingRepository(f.db, f.repository, () => '2026-11-07T00:00:00Z');
      const input = {id: 'generated-note', projectId: f.project.id, itemId: null, title: 'Generated note', markdown: 'initial',
        archived: false, expectedRevision: 0};
      let note = reading.saveNote(input);
      const other = f.repository.createProject({title: 'Other', description: '', workspacePath: '/tmp/roc-property-other-note'});
      for (const markdown of edits) {
        const stale = note.revision;
        note = reading.saveNote({...input, markdown, archived, expectedRevision: stale});
        assert.throws(() => reading.deleteNote({projectId: f.project.id, noteId: note.id, expectedRevision: stale}), /其他窗口/u);
        assert.throws(() => reading.deleteNote({projectId: other.id, noteId: note.id, expectedRevision: note.revision}), /不存在/u);
        assert.equal(f.db.prepare('SELECT revision FROM research_reading_notes WHERE id=?').pluck().get(note.id), note.revision);
      }
      reading.deleteNote({projectId: f.project.id, noteId: note.id, expectedRevision: note.revision});
      assert.equal(f.db.prepare('SELECT count(*) FROM research_reading_notes WHERE id=?').pluck().get(note.id), 0);
      await assert.rejects(Promise.resolve().then(() => reading.saveNote({...input, expectedRevision: note.revision})), /其他窗口/u);
      assert.throws(() => reading.deleteNote({projectId: f.project.id, noteId: note.id, expectedRevision: note.revision}), /不存在/u);
    } finally {await f.close();}
  }, {numRuns: 30});

asyncProperty(['4d5ea75'], 'knowledge job filters follow generated project links and the selected current parse',
  [word, fc.integer({min: 1, max: 6})], async (prefix, documentCount) => {
    const f = createResearchFixture(api, 'reading');
    try {
      const {repository} = f, {knowledge, knowledgeJobs: jobs} = repository;
      const other = repository.createProject({title: 'Other project', description: '', workspacePath: '/tmp/roc-property-job-other'});
      const selected = paper(f, `${prefix}-selected`), foreign = paper(f, `${prefix}-foreign`, other.id);
      const add = id => {knowledge.upsertFromSource({id, projectId: null, sourceType: 'file', sourceId: selected.id,
        title: prefix, content: prefix, chunks: [{content: prefix, locator: null}], embeddingPolicy: 'none'}); jobs.enqueue(id);};
      for (let i = 0; i < documentCount; i++) {
        const id = `doc-${i}`, parseId = `current-${i}`;
        repository.documents.import({id, libraryItemId: selected.id, entry: null, projectId: f.project.id,
          filename: `${id}.pdf`, mediaType: 'application/pdf', sourcePath: `${id}.pdf`, sourceHash: hash(id), size: 1}, false);
        f.db.prepare("UPDATE research_documents SET status='ready',current_parse_id=? WHERE id=?").run(parseId, id);
        add(`document:${parseId}`); add(`document:stale-${i}`);
      }
      const ids = rows => rows.map(row => row.documentId).sort();
      assert.deepEqual(ids(jobs.list(f.project.id, 0, {libraryItemId: selected.id, documentId: 'doc-0'})), ['document:current-0']);
      assert.deepEqual(jobs.list(f.project.id, 0, {libraryItemId: foreign.id, documentId: null}), []);
      assert.deepEqual(jobs.list(other.id, 0, {libraryItemId: selected.id, documentId: null}), []);
      repository.documents.begin('doc-0', `${prefix}-new-parse`);
      assert.deepEqual(jobs.list(f.project.id, 0, {libraryItemId: selected.id, documentId: 'doc-0'}), []);
      repository.library.link(selected.id, other.id, true, {notify: false});
      assert.ok(ids(jobs.list(other.id)).includes(`library:${selected.id}`));
      repository.library.link(selected.id, f.project.id, false, {notify: false});
      assert.equal(ids(jobs.list(f.project.id)).includes(`library:${selected.id}`), false);
    } finally {await f.close();}
  }, {numRuns: 24});

asyncProperty(['4d5ea75'], 'generated paper-card responses inside the extended deadline publish while deadline failures preserve the previous snapshot',
  [word, fc.integer({min: 60001, max: 179999})], async (body, latency) => {
    const f = createResearchFixture(api, 'reading'), cards = f.repository.paperCards, wiki = f.repository.wiki;
    const timeout = AbortSignal.timeout;
    let responds = true;
    AbortSignal.timeout = milliseconds => milliseconds < latency || !responds
      ? AbortSignal.abort(new DOMException('Generated deadline', 'TimeoutError')) : timeout(milliseconds);
    try {
      cards.start(async (_title, blocks, signal) => {
        signal.throwIfAborted();
        return {sections: ['problem', 'contribution', 'method', 'experimental_setup', 'results', 'limitations']
          .map(role => ({role, body, chunkIds: [blocks[0].source.chunkId]}))};
      }, {pollMs: 60000});
      const input = {id: 'property-card', projectId: f.project.id, sourceType: 'file', sourceId: 'source.pdf',
        title: body, content: `Original result ${body}.`, embeddingPolicy: 'none',
        chunks: [{content: `Original result ${body}.`, locator: 'PDF page 1', semantic: {
          paperId: 'paper', parseId: 'parse-one', sourceHash: hash(body), blockId: 'original-page', sectionPath: ['Results'],
          semanticRole: 'results', blockKind: 'paragraph', relatedBlockIds: []}}]};
      f.repository.knowledge.upsertFromSource(input, {fileId: 'stable-document', parseId: 'parse-one', sourceHash: hash(body)});
      f.repository.queueKnowledgeFromSource(input); f.repository.flushKnowledgeFromSource();
      await cards.idle(); await wiki.idle();
      const row = () => f.db.prepare('SELECT * FROM research_paper_cards WHERE document_id=?').get('stable-document');
      assert.equal(row().status, 'ready');
      const snapshot = row().snapshot_json, page = (await wiki.search(f.project.id)).pages[0];
      assert.ok(JSON.parse(snapshot).every(section => section.body === body));
      responds = false; cards.retry(f.project.id, page.id); await cards.idle();
      assert.equal(row().status, 'failed'); assert.match(row().error, /超时/u);
      assert.equal(row().snapshot_json, snapshot);
    } finally {AbortSignal.timeout = timeout; await cards.shutdown(); await wiki.shutdown(); await f.close();}
  }, {numRuns: 24});

asyncProperty(['554b0af'], 'Hugging Face alias refreshes keep canonical article identity and generated read/import state',
  [word, fc.integer({min: 1, max: 99999}), fc.integer({min: 1, max: 99}),
    fc.constantFrom('papers', 'papers/feed/', 'api/daily_papers'), fc.boolean()], async (title, sequence, version, alias, read) => {
    const f = createResearchFixture(api, 'reading'); let radar;
    try {
      const reading = new api.ReadingRepository(f.db, f.repository, () => '2026-11-07T00:00:00Z');
      const acquisition = new api.LiteratureAcquisitionService(new api.LiteratureAcquisitionRepository(f.db, reading.now));
      const id = `2611.${String(sequence).padStart(5, '0')}`; let currentVersion = '', broken = false;
      radar = new api.RadarService(reading, {}, {async prepareRecord(record) {
        return {metadata: record, bibliography: api.bibliographyFromRecord(record, new Set())};
      }}, acquisition, async url => {
        assert.equal(url, 'https://huggingface.co/api/daily_papers?date=2026-11-06');
        return broken ? '{"error":"changed"}' : JSON.stringify([{paper: {id: id + currentVersion,
          title: `${title}${currentVersion}`, summary: `<p>${title}</p><script>hidden</script>`, authors: [{name: title}],
          publishedAt: '2026-11-06T00:00:00Z'}}]);
      });
      const feed = radar.saveFeed({id: 'generated-feed', projectId: f.project.id, title, pinned: true, archived: false,
        expectedRevision: 0, url: `https://huggingface.co/${alias}?date=2026-11-06`});
      await radar.refresh(f.project.id, feed.id);
      const initial = radar.articles(f.project.id, feed.id)[0];
      const imported = await radar.importArticle(f.project.id, initial.id);
      radar.mark(f.project.id, initial.id, read);
      currentVersion = `v${version}`; await radar.refresh(f.project.id, feed.id);
      const rows = radar.articles(f.project.id, feed.id);
      assert.equal(rows.length, 1); assert.equal(rows[0].id, initial.id); assert.equal(rows[0].arxivId, id + currentVersion);
      assert.equal(rows[0].read, read); assert.equal(rows[0].importedItemId, imported.itemId);
      assert.equal(rows[0].title, title + currentVersion); assert.equal(rows[0].summary, title);
      broken = true; await assert.rejects(radar.refresh(f.project.id, feed.id), /Hugging Face/u);
      assert.deepEqual(radar.articles(f.project.id, feed.id), rows);
      assert.equal(radar.feeds(f.project.id)[0].url, feed.url);
    } finally {await radar?.shutdown(); await f.close();}
  }, {numRuns: 24});
