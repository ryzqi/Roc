import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {test} from 'node:test';
import Database from 'better-sqlite3';
import {load} from 'sqlite-vec';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const built = entry => importTypeScriptModule(entry, {
  platform: 'node', external: ['better-sqlite3'], tempDir: resolve('.runtime')
});
const [files, plans, database, knowledge, embedding] = await Promise.all([
  'src/main/plugins/research/index-files.ts',
  'src/main/plugins/research/knowledge-source-plan.ts',
  'src/main/infrastructure/database-schemas.ts',
  'src/main/plugins/research/knowledge-repository.ts',
  'src/main/plugins/research/embedding-service.ts'
].map(built));

const identity = {paperId: 'synthetic-paper', parseId: 'synthetic-parse', sourceHash: 'a'.repeat(64)};
const now = () => '2026-11-03T00:00:00.000Z';
const block = (id, kind, text, locator) => ({id, kind, text, locator});
const title = 'Exact synthetic result report';
function source(chunks) {
  return {id: 'paper-index-fixture', sourceId: identity.paperId, sourceType: 'file', projectId: null,
    title, content: files.indexedPaperContent(chunks), chunks, embeddingPolicy: 'none'};
}
function assertExactSpans(rows, original, locator) {
  let position = 0;
  for (const row of rows) {
    const {start, end} = row.structure;
    assert.equal(start, position);
    assert.equal(row.content, original.slice(start, end));
    assert.equal(row.locator, locator + '; UTF-16 ' + (start + 1) + '-' + end);
    assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(row.content));
    position = end;
  }
  assert.equal(position, original.length);
}

test('parsed PDF page chunks keep article title, authoritative section, vector inputs and exact citation locators', async () => {
  const original = 'The benchmark measured a repeatable outcome.\n\n' +
    '1. Limitations of alternative methods are discussed only as comparison.\n\n' +
    '结果平稳 🧪 Original replicated observation.\n\n'.repeat(110);
  const locator = 'PDF page 7, paragraph 2';
  const chunks = files.indexDocumentBlocks([block('heading', 'heading', '3 Results', 'PDF page 7, heading'),
    block('body', 'paragraph', original, locator)], identity);
  assert.deepEqual(chunks[1].semantic.sectionPath, ['3 Results']);
  const request = source(chunks);
  const compiled = plans.planKnowledgeSource(request, identity);
  const parent = compiled.find(chunk => chunk.index === 1);
  assert.equal(parent.content, original);
  assert.equal(parent.locator, locator);
  assert.equal(parent.semantic.blockId, 'body');
  assert.equal(parent.retrieval, false);
  const leaves = compiled.filter(chunk => chunk.structure?.parentId === parent.id);
  assert.ok(leaves.length > 1);
  assertExactSpans(leaves, original, locator);
  assert.ok(leaves.some(leaf => leaf.content.includes('Limitations of alternative methods')));
  for (const leaf of leaves) {
    assert.deepEqual(leaf.semantic.sectionPath, ['3 Results']);
    assert.equal(leaf.semantic.semanticRole, 'results');
    assert.deepEqual(leaf.semantic.sectionIds, parent.semantic.sectionIds);
  }

  const db = new Database(':memory:');
  load(db);
  db.pragma('foreign_keys = ON');
  database.applyResearchDatabaseSchema(db);
  db.prepare('INSERT INTO research_projects (id,title,description,status,current_stage,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('fixture-project', 'Fixture', '', 'active', 'reading', now(), now());
  const repo = new knowledge.ResearchKnowledgeRepository(db, projectId => assert.equal(projectId, 'fixture-project'), now);
  const wire = [];
  const service = new embedding.ResearchEmbeddingService(repo, {async embed({texts}) {
    wire.push(...texts);
    return texts.map(text => text.includes('Limitations of alternative methods') ? [1, 0] : [0, 1]);
  }}, {secrets: {get: async () => 'synthetic-fixture-key'}, logger: {warn() {}, error() {}}});
  try {
    repo.saveEmbeddingConfig({id: 'fixture', name: 'Fixture', baseUrl: 'https://fixture.invalid',
      model: 'fixture-vector', dimensions: 2, enabled: true}, 'fixture-secret');
    const selected = service.selectedIdentity('fixture');
    const prepared = await service.prepareSource(request, identity, selected);
    assert.equal(db.prepare('SELECT COUNT(*) FROM research_knowledge_documents').pluck().get(), 0,
      'provider work must finish before generic publication');
    const originalVectorInput = wire.find(text => text.includes('Limitations of alternative methods'));
    assert.ok(originalVectorInput);
    assert.match(originalVectorInput, /^Document: Exact synthetic result report\nRole: results\nSection: 3 Results\nText:\n/u);
    assert.doesNotMatch(originalVectorInput, /^Section: .*Limitations/mu);
    db.transaction(() => {
      repo.upsertFromSource(request, identity);
      service.commitPrepared(prepared);
    })();
    assert.equal(repo.hasDocumentEmbeddings(request.id, 'fixture', selected.revision), true);
    assert.deepEqual(repo.knowledgeChunks(request.id), prepared.chunks);
    const vector = Buffer.from(new Float32Array([1, 0]).buffer);
    const result = repo.searchKnowledge({request: {query: 'Limitations of alternative methods', projectId: null, limit: 10},
      vector: {configId: 'fixture', configRevision: selected.revision, blob: vector}});
    const hit = result.hits.find(item => item.content.includes('Limitations of alternative methods'));
    assert.ok(hit);
    assert.equal(hit.title, title);
    assert.equal(hit.sourceId, identity.paperId);
    assert.equal(hit.semantic.semanticRole, 'results');
    assert.equal(hit.locator, leaves.find(leaf => leaf.id === hit.chunkId).locator);
    const sourceVersion = result.ranking.candidates.find(candidate => candidate.chunkId === hit.chunkId);
    assert.ok(sourceVersion);
    repo.assertSearchCurrent(result);
    const context = repo.readContext({projectId: 'fixture-project', chunkId: hit.chunkId,
      expectedIndexedVersion: sourceVersion.indexedVersion, maxChars: 6000, neighbors: false});
    assert.equal(context.context.locator, locator);
    assert.equal(context.context.content, original);
    assert.equal(context.context.parentChunkId, parent.id);
  } finally { await service.shutdown(); db.close(); }
});

test('parser-authored subranges keep their own section and do not embed an excluded source range', () => {
  const first = 'An unsectioned lead.\r\n\r\n';
  const second = '1. Limitations of the sample are listed in prior work.\r\n\r\nExact measured text.';
  const excluded = '\r\n\r\nBibliography item outside the curated content range.';
  const original = first + second + excluded;
  const locator = 'PDF page 12';
  const semantic = { ...identity, blockId: 'mixed-page', sectionPath: ['Method', 'Train / Test'],
    sectionIds: ['section-method', 'section-train'],
    semanticRole: 'method', blockKind: 'paragraph', relatedBlockIds: [], knowledgeSpans: [
      {start: 0, end: first.length, section: null},
      {start: first.length, end: first.length + second.length, section: '4 Results'}
    ]};
  const request = source([{content: original, locator, semantic}]);
  const compiled = plans.planKnowledgeSource(request, identity);
  assert.deepEqual(compiled[0].semantic, semantic);
  assert.equal(compiled[0].content, original);
  assert.equal(compiled[0].locator, locator);
  const leaves = compiled.slice(1);
  assertExactSpans(leaves, first + second, locator);
  for (const child of leaves) {
    const lead = child.structure.start === 0;
    assert.deepEqual(child.semantic.sectionPath, lead ? [] : ['4 Results']);
    assert.equal(child.semantic.semanticRole, lead ? 'unknown' : 'results');
    assert.equal(child.semantic.sectionIds, undefined, 'never copy IDs from another section');
  }
  assert.ok(plans.knowledgeSourceEmbeddingInputs(request, identity).every(chunk => !chunk.embeddingInput.includes('Bibliography item')));
});

test('explicit parser hierarchy is not reparsed at slashes, while raw markup still supplies its own headings', () => {
  const original = '编号与多语言正文 🧪。\n\n'.repeat(190);
  const semantic = {...identity, blockId: 'long', sectionPath: ['Results', 'Train / Test'],
    sectionIds: ['results', 'train-test'], semanticRole: 'results', blockKind: 'paragraph', relatedBlockIds: []};
  const parsed = plans.planKnowledgeSource(source([{content: original, locator: 'page 5', semantic}]), identity);
  assert.ok(parsed.length > 2);
  assert.deepEqual(parsed.filter(chunk => chunk.retrieval).map(chunk => chunk.semantic.sectionPath),
    Array(parsed.length - 1).fill(['Results', 'Train / Test']));
  const raw = files.indexText(Buffer.from('# Methods\n\nExact method.\n\n## Dataset\n\nExact data.'));
  assert.ok(raw.chunks.some(chunk => chunk.section === 'Methods / Dataset'));
});
