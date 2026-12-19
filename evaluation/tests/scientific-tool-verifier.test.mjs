import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hash, sha256 } from '../lib/common.mjs';
import {
  controlledScientificResearchConfiguration, createScientificVerificationBindings,
  normalizeScientificModelRequest, scientificApplicationContract, scientificApplicationContractForTools,
  scientificContextProjection, scientificContextView,
  scientificEvidenceView, scientificRelativePath, scientificResearchContract, scientificResearchKind,
  scientificSourceTextMatches, scientificToolNames, validateScientificResearchAssets,
  validateScientificResearchSnapshot, verifyScientificApplication, verifyScientificCandidate,
  verifyScientificContextResult, verifyScientificEvidenceResult, verifyScientificQueryResult,
  verifyScientificSearchRound, verifyScientificStatements
} from '../lib/scientific-tool-verifier.mjs';
import {
  controlledVector, handwrittenCandidate, handwrittenContext, handwrittenScientificState,
  handwrittenSearch, plainHash
} from './scientific-research-fixture.mjs';

const temporary = t => {
  const root = mkdtempSync(join(tmpdir(), 'roc-scientific-verifier-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const repin = snapshot => {
  const { snapshotHash: _old, ...basis } = snapshot;
  return { ...basis, snapshotHash: hash(basis) };
};
const assets = fixture => ({ kind: scientificResearchKind, snapshot: fixture.snapshot,
  documentIds: fixture.snapshot.sources.map(source => source.documentId),
  configuration: controlledScientificResearchConfiguration });
const scope = fixture => ({ projectId: fixture.projectId, documentIds: assets(fixture).documentIds,
  libraryRoot: fixture.libraryRoot });
function mutateConsistentChunk(fixture, type, mutation) {
  fixture.mutate(db => {
    const row = db.prepare('SELECT * FROM research_scientific_chunks WHERE chunk_type=? LIMIT 1').get(type);
    const chunk = JSON.parse(row.chunk_json);
    mutation(chunk);
    chunk.contentHash = sha256(chunk.content); chunk.embeddingTextHash = sha256(chunk.embeddingText);
    const raw = JSON.stringify(chunk), vector = controlledVector(chunk.embeddingText);
    db.prepare('UPDATE research_scientific_chunks SET chunk_json=?,chunk_hash=?,content=?,embedding_text=?,content_hash=?,embedding_text_hash=? WHERE id=?')
      .run(raw, sha256(raw), chunk.content, chunk.embeddingText, chunk.contentHash, chunk.embeddingTextHash, chunk.id);
    db.prepare('UPDATE research_scientific_fts SET content=? WHERE chunk_id=?').run(chunk.embeddingText, chunk.id);
    db.prepare('UPDATE research_scientific_embeddings SET input_hash=?,embedding=?,embedding_hash=? WHERE chunk_id=?')
      .run(chunk.embeddingTextHash, vector, sha256(vector), chunk.id);
    const chunks = db.prepare('SELECT chunk_json FROM research_scientific_chunks WHERE generation_id=? ORDER BY ordinal')
      .all(row.generation_id).map(value => JSON.parse(value.chunk_json));
    db.prepare('UPDATE research_scientific_index_generations SET chunks_hash=? WHERE id=?')
      .run(plainHash(chunks), row.generation_id);
  });
}

test('snapshot pins original bytes, current ownership, relations, FTS and exact float32 vectors', t => {
  const fixture = handwrittenScientificState(temporary(t));
  assert.deepEqual(validateScientificResearchSnapshot(fixture.snapshot), fixture.snapshot);
  assert.equal(fixture.state.papers[0].chunks.length, 3);
  assert.equal(fixture.state.sources[0].sourceHash, sha256(fixture.papers[0].source));
  assert.equal(fixture.state.sources[0].parseHash, plainHash(fixture.papers[0].parseData.content));
  assert.deepEqual(validateScientificResearchAssets(assets(fixture)), assets(fixture));
  const contract = scientificResearchContract(assets(fixture));
  assert.equal(contract.snapshotHash, fixture.snapshot.snapshotHash);
  assert.deepEqual(contract.documentIds, ['document-1']);
  assert.equal(scientificApplicationContract.scientificQuality, 'unreviewed');
});

test('scientific assets reject alternate configuration, unknown fields, duplicates, foreign scope and path aliases', t => {
  const fixture = handwrittenScientificState(temporary(t));
  for (const change of [
    value => { value.unexpected = true; },
    value => { value.configuration.mode = 'bm25'; },
    value => { value.configuration.embedding.dimensions = 8; },
    value => { value.configuration.embedding.revision = 2; },
    value => { value.configuration.embedding.model = 'other'; },
    value => { value.configuration.rerank = 'semantic'; },
    value => { value.sources.push(structuredClone(value.sources[0])); },
    value => { value.sources[0].paperIR.identity.parseId = 'foreign'; },
    value => { value.sources[0].sourcePath = 'papers/../private.pdf'; },
    value => { value.sources[0].paperIR.path = 'C:private.json'; },
    value => { value.library.files.push(structuredClone(value.library.files[0])); value.library.inventoryHash = hash(value.library.files); }
  ]) {
    const changed = structuredClone(fixture.snapshot); change(changed);
    assert.throws(() => validateScientificResearchSnapshot(repin(changed), { verifyFiles: false }));
  }
  assert.throws(() => validateScientificResearchAssets({ ...assets(fixture), documentIds: ['foreign'] }, { verifyFiles: false }),
    /scientific_research_scope_or_configuration_invalid/u);
  assert.throws(() => validateScientificResearchAssets({ ...assets(fixture), documentIds: ['document-1', 'document-1'] }, { verifyFiles: false }));
  assert.throws(() => validateScientificResearchSnapshot({ ...fixture.snapshot, snapshotHash: 'a'.repeat(64) }, { verifyFiles: false }),
    /scientific_snapshot_hash_invalid/u);
  for (const path of ['', '/absolute', '../private', 'a/../b', 'a//b', 'a/./b', 'C:private', 'a\\b', 'a\u0000b', 'a\u007fb']) {
    assert.throws(() => scientificRelativePath(path), /scientific_evidence_relative_path_invalid/u);
  }
  assert.equal(scientificRelativePath('paper-ir/a.json'), 'paper-ir/a.json');
});

test('unavailable original snapshot cannot be accepted by changing only its declared pins', t => {
  const fixture = handwrittenScientificState(temporary(t));
  const snapshot = structuredClone(fixture.snapshot);
  snapshot.database.path = join(fixture.root, 'absent.sqlite');
  assert.throws(() => validateScientificResearchSnapshot(repin(snapshot)));
});

test('source matching is a strict boolean over original paragraph, section, Cell and equation text', t => {
  const { ir } = handwrittenScientificState(temporary(t)).papers[0];
  const paragraph = ir.blocks[0], tableCell = ir.tables[0].cells[0], equation = ir.equations[0], section = ir.sections[0];
  assert.equal(scientificSourceTextMatches(ir, paragraph.text, paragraph.sourceLocator), true);
  const start = paragraph.text.indexOf('🧪');
  assert.equal(scientificSourceTextMatches(ir, '🧪', { ...paragraph.sourceLocator, textSpan: { start, end: start + 2 } }), true);
  assert.equal(scientificSourceTextMatches(ir, section.title, section.sourceLocator), true);
  assert.equal(scientificSourceTextMatches(ir, tableCell.text, tableCell.sourceLocator), true);
  assert.equal(scientificSourceTextMatches(ir, equation.data.rawLatex, equation.sourceLocator), true);
  assert.equal(scientificSourceTextMatches(ir, 'fabricated', equation.sourceLocator), false);
  assert.equal(scientificSourceTextMatches(ir, paragraph.text, { ...paragraph.sourceLocator, parseHash: 'a'.repeat(64) }), false);
  assert.equal(scientificSourceTextMatches(ir, '🧪', { ...paragraph.sourceLocator, textSpan: { start: start + 1, end: start + 2 } }), false);
  assert.equal(scientificSourceTextMatches(ir, section.title, { ...section.sourceLocator, textSpan: { start: 0, end: 7 } }), false);
});

test('edited original PDF and assets are rejected, including symlink substitutions', t => {
  const fixture = handwrittenScientificState(temporary(t));
  writeFileSync(join(fixture.libraryRoot, fixture.papers[0].sourcePath), Buffer.concat([fixture.papers[0].source, Buffer.from('changed')]));
  assert.throws(fixture.inspect, /scientific_snapshot_source_bytes_changed/u);
  writeFileSync(join(fixture.libraryRoot, fixture.papers[0].sourcePath), fixture.papers[0].source);
  writeFileSync(join(fixture.libraryRoot, fixture.papers[0].assetFile), 'changed asset');
  assert.throws(fixture.inspect, /scientific_snapshot_asset_changed/u);
  const assetPath = join(fixture.libraryRoot, fixture.papers[0].assetFile);
  rmSync(assetPath); symlinkSync(join(fixture.libraryRoot, fixture.papers[0].sourcePath), assetPath);
  assert.throws(fixture.inspect, /scientific_evidence_symlink/u);
});

test('self-consistent forged paragraph content still fails original source reconstruction', t => {
  const fixture = handwrittenScientificState(temporary(t));
  mutateConsistentChunk(fixture, 'paragraph', chunk => { chunk.content = 'Fabricated result: 99 samples.'; chunk.embeddingText = chunk.content; });
  assert.throws(fixture.inspect, /scientific_chunk_source_mismatch/u);
});

test('self-consistent forged table Cell cannot replace original IR text', t => {
  const fixture = handwrittenScientificState(temporary(t));
  mutateConsistentChunk(fixture, 'table', chunk => {
    chunk.content = 'Row 0, column 0, span 1x1: 99'; chunk.embeddingText = chunk.content;
    chunk.sources[0].text = '99';
  });
  assert.throws(fixture.inspect, /scientific_chunk_source_mismatch/u);
});

test('matching vector hash cannot authenticate different controlled vector bytes', t => {
  const fixture = handwrittenScientificState(temporary(t)), forged = Buffer.alloc(16, 0);
  fixture.mutate(db => db.prepare('UPDATE research_scientific_embeddings SET embedding=?,embedding_hash=? WHERE rowid=1')
    .run(forged, sha256(forged)));
  assert.throws(fixture.inspect, /scientific_vector_bytes_mismatch/u);
});

test('matching hashes cannot substitute unnormalized provider values for published float32 vectors', t => {
  const fixture = handwrittenScientificState(temporary(t));
  fixture.mutate(db => {
    const row = db.prepare('SELECT e.rowid AS embeddingRowid,c.embedding_text FROM research_scientific_embeddings e JOIN research_scientific_chunks c ON c.id=e.chunk_id LIMIT 1').get();
    const input = Buffer.from(sha256(row.embedding_text), 'hex'), raw = Buffer.alloc(16);
    [1, 1 + input[0] / 255, 1 + input[1] / 255, 1 + input[2] / 255]
      .forEach((value, index) => raw.writeFloatLE(value, index * 4));
    db.prepare('UPDATE research_scientific_embeddings SET embedding=?,embedding_hash=? WHERE rowid=?')
      .run(raw, sha256(raw), row.embeddingRowid);
  });
  assert.throws(fixture.inspect, /scientific_vector_bytes_mismatch/u);
});

test('duplicate active generation and broken FTS/relationship mirrors fail closed', t => {
  const root = temporary(t);
  for (const [index, mutate, reason] of [
    [0, db => {
      const row = db.prepare('SELECT * FROM research_scientific_index_generations').get();
      const columns = Object.keys(row);
      db.prepare(`INSERT INTO research_scientific_index_generations (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
        .run(...columns.map(column => column === 'id' ? 'duplicate-generation' : row[column]));
    }, /scientific_snapshot_active_generation_invalid/u],
    [1, db => db.prepare('UPDATE research_scientific_fts SET content=? WHERE rowid=1').run('forged'), /scientific_fts_mismatch/u],
    [2, db => db.prepare('UPDATE research_scientific_chunk_relations SET relation_json=? WHERE rowid=1').run('{}'), /scientific_relations_mismatch/u]
  ]) {
    const directory = join(root, `case-${index}`); mkdirSync(directory);
    const fixture = handwrittenScientificState(directory); fixture.mutate(mutate);
    assert.throws(fixture.inspect, reason);
  }
});

test('native candidate and query checks reject forged cells, RRF scores and source references', t => {
  const fixture = handwrittenScientificState(temporary(t)), research = scope(fixture);
  const { round, result } = handwrittenSearch(fixture.state, { allObjects: true });
  for (const candidate of round.candidates) verifyScientificCandidate(candidate, fixture.state);
  verifyScientificQueryResult(result, fixture.state, { query: result.query, limit: 6 }, research);
  const table = structuredClone(round.candidates[1]); table.object.cells[0].text = '99';
  assert.throws(() => verifyScientificCandidate(table, fixture.state), /scientific_candidate_source_projection_changed/u);
  const rank = structuredClone(round.candidates[0]); rank.score = 1;
  assert.throws(() => verifyScientificCandidate(rank, fixture.state), /scientific_candidate_fusion_invalid/u);
  const duplicate = structuredClone(round.candidates[0]); duplicate.signals.push(structuredClone(duplicate.signals[0]));
  assert.throws(() => verifyScientificCandidate(duplicate, fixture.state), /scientific_candidate_fusion_invalid/u);
  const query = structuredClone(result); query.sourceRefs[0].parseHash = 'a'.repeat(64);
  assert.throws(() => verifyScientificQueryResult(query, fixture.state, { query: query.query, limit: 6 }, research),
    /scientific_query_source_refs_changed/u);
  const foreign = structuredClone(round); foreign.plan.scope.documentIds = ['foreign'];
  assert.throws(() => verifyScientificSearchRound(foreign, fixture.state, research), /scientific_search_scope_changed/u);
});

test('context checks original selections, budgets and empty native contexts without dropping evidence', t => {
  const fixture = handwrittenScientificState(temporary(t)), research = scope(fixture);
  const { round } = handwrittenSearch(fixture.state), context = handwrittenContext(round);
  verifyScientificContextResult(context, fixture.state,
    { search: round, candidateIds: context.selectedCandidateIds, budget: context.budget }, research);
  const empty = handwrittenContext(round, { emptyReason: 'paragraph_budget_exceeded' });
  empty.budget.maxParagraphs = 0; const { id: _old, ...emptyBody } = empty; empty.id = plainHash(emptyBody);
  verifyScientificContextResult(empty, fixture.state,
    { search: round, candidateIds: empty.selectedCandidateIds, budget: empty.budget }, research);
  assert.equal(empty.evidence.length, 0); assert.equal(empty.omissions.length, 1);
  const changed = structuredClone(context); changed.usage.tokens = 0;
  const { id: _changed, ...changedBody } = changed; changed.id = plainHash(changedBody);
  assert.throws(() => verifyScientificContextResult(changed, fixture.state,
    { search: round, candidateIds: changed.selectedCandidateIds, budget: changed.budget }, research),
  /scientific_context_usage_invalid/u);
  const omitted = structuredClone(context); omitted.evidence = [];
  const { id: _omitted, ...omittedBody } = omitted; omitted.id = plainHash(omittedBody);
  assert.throws(() => verifyScientificContextResult(omitted, fixture.state,
    { search: round, candidateIds: omitted.selectedCandidateIds, budget: omitted.budget }, research),
  /scientific_context_selection_unaccounted/u);
});

test('native validation supports exact quote/Cell/equation only and keeps claims and inference conservative', t => {
  const fixture = handwrittenScientificState(temporary(t)), { round } = handwrittenSearch(fixture.state, { allObjects: true });
  const context = handwrittenContext(round), [paragraph, table, equation] = context.evidence;
  const source = paragraph.hits[0].sources[0], start = source.text.indexOf('🧪');
  const statements = [
    { id: 'quote', kind: 'quote', evidenceId: paragraph.id, text: '🧪', sourceLocator: source.locator, start, end: start + 2 },
    { id: 'cell', kind: 'table_value', evidenceId: table.id, text: '37', objectId: table.objectId, cellId: table.object.cells[0].id },
    { id: 'equation', kind: 'equation', evidenceId: equation.id, text: 'N = 37', objectId: equation.objectId }
  ];
  const request = { search: round, context, statements }, valid = verifyScientificStatements(request);
  assert.equal(valid.answerStatus, 'supported'); assert.equal(valid.canAnswerAsFacts, true);
  assert(valid.statements.every(statement => statement.supportStatus === 'supported' && statement.sourceStatus === 'valid'));
  verifyScientificEvidenceResult(valid, fixture.state, request, scope(fixture));
  const extra = verifyScientificStatements({ ...request, statements: [
    { id: 'claim', kind: 'claim', text: 'This method is better.', evidenceIds: [paragraph.id] },
    { id: 'compare', kind: 'comparison', text: '37 is the best result.', evidenceIds: [paragraph.id, table.id] },
    { id: 'infer', kind: 'inference', text: 'This may suggest improvement.', evidenceIds: [paragraph.id] }
  ] });
  assert.deepEqual(extra.statements.map(statement => statement.supportStatus), ['insufficient_evidence', 'insufficient_evidence', 'inference']);
  assert.equal(extra.answerStatus, 'insufficient_evidence'); assert.equal(extra.canAnswerAsFacts, false);
  const inference = verifyScientificStatements({ ...request, statements: [
    { id: 'infer', kind: 'inference', text: 'A possible implication.', evidenceIds: [paragraph.id] }
  ] });
  assert.equal(inference.answerStatus, 'inference'); assert.equal(inference.canAnswerAsFacts, false);
  const wrong = verifyScientificStatements({ ...request, statements: [
    { ...statements[0], start: start + 1 }, { ...statements[1], text: '99' }, { ...statements[2], text: 'N=37' }
  ] });
  assert(wrong.statements.every(statement => statement.sourceStatus === 'mismatch'));
  const forged = structuredClone(valid); forged.statements[0].text = 'forged';
  assert.throws(() => verifyScientificEvidenceResult(forged, fixture.state, request, scope(fixture)),
    /scientific_statement_validation_changed/u);
});

test('independent normalization rejects missing handles and ambiguous excerpts, retaining exact source offsets', t => {
  const fixture = handwrittenScientificState(temporary(t)), { round } = handwrittenSearch(fixture.state);
  const context = handwrittenContext(round), view = scientificContextView(context), source = view.evidence[0].hits[0].sources[0];
  const searchId = `scientific-search:${plainHash(round)}`, bindings = createScientificVerificationBindings();
  bindings.searches.set(searchId, round);
  bindings.contexts.set(context.id, { searchId, context, sources: new Map([[source.sourceId,
    { text: source.text, sourceLocator: source.locator, evidenceId: context.evidence[0].id }]]) });
  const native = 'research.knowledge.scientificEvidence';
  const args = { searchId, contextId: context.id, statements: [{ id: 'quote', kind: 'quote', sourceId: source.sourceId, text: '37' }] };
  const request = normalizeScientificModelRequest(native, args, fixture.projectId, bindings);
  assert.equal(request.statements[0].start, source.text.indexOf('37'));
  const result = scientificEvidenceView(verifyScientificStatements(request), args, request);
  assert.equal(result.resolvedQuotes[0].text, '37'); assert.deepEqual(result.resolvedQuotes[0].sourceLocator, source.locator);
  for (const changed of [
    { ...args, searchId: 'future-search' }, { ...args, contextId: 'future-context' },
    { ...args, statements: [{ ...args.statements[0], sourceId: 'foreign-source' }] }
  ]) assert.throws(() => normalizeScientificModelRequest(native, changed, fixture.projectId, bindings));
  const saved = bindings.contexts.get(context.id).sources.get(source.sourceId); saved.text = '37 and 37';
  assert.throws(() => normalizeScientificModelRequest(native, args, fixture.projectId, bindings),
    /scientific_model_quote_missing_or_ambiguous/u);
  assert.throws(() => normalizeScientificModelRequest('research.knowledge.scientificContext',
    { view: 'scientific', searchId, candidateIds: [round.hits[0].id, round.hits[0].id] }, fixture.projectId, bindings),
  /scientific_model_candidate_ids_duplicate/u);
});

test('missing saved application evidence returns an explicit unreviewed invalid report without invoking production', t => {
  const fixture = handwrittenScientificState(temporary(t));
  const checked = verifyScientificApplication({ directory: fixture.root, research: assets(fixture) });
  assert.equal(checked.report.status, 'invalid'); assert.equal(checked.evidence, null);
  assert.equal(checked.report.scientificQuality, 'unreviewed'); assert.equal(checked.report.qualityBaselineEligible, false);
  assert(checked.report.reason.includes('ENOENT'));
  assert.equal(readFileSync(fixture.databasePath).length, fixture.snapshot.database.bytes);
  assert.deepEqual(Object.values(scientificToolNames).sort(), [
    'read_evidence_context', 'research_search_scientific_knowledge', 'research_validate_scientific_evidence'
  ]);
});

test('current scientific request and wire projection bind the view, while the distinct historical contract remains auditable', t => {
  const fixture = handwrittenScientificState(temporary(t)), { round } = handwrittenSearch(fixture.state);
  const searchId = `scientific-search:${plainHash(round)}`, context = handwrittenContext(round);
  const bindings = createScientificVerificationBindings();
  bindings.searches.set(searchId, round);
  const name = 'research.knowledge.scientificContext';
  const args = { searchId, candidateIds: [round.hits[0].id], budget: context.budget };
  const request = normalizeScientificModelRequest(name, { view: 'scientific', ...args }, fixture.projectId, bindings);
  assert.deepEqual(request, { search: round, candidateIds: args.candidateIds, budget: context.budget });
  for (const invalid of [args, { ...args, view: 'text' }, { ...args, view: 'scientific', chunkId: 'foreign' }]) {
    assert.throws(() => normalizeScientificModelRequest(name, invalid, fixture.projectId, bindings));
  }
  assert.deepEqual(scientificContextProjection(context), { view: 'scientific', data: scientificContextView(context) });
  const historical = scientificApplicationContractForTools(['research_read_scientific_context']);
  assert.equal(historical.id, 'roc-scientific-tool-engineering/1');
  assert.notEqual(historical.hash, scientificApplicationContract.hash);
  assert.deepEqual(normalizeScientificModelRequest(name, args, fixture.projectId, bindings, historical), request);
  assert.throws(() => normalizeScientificModelRequest(name, { view: 'scientific', ...args }, fixture.projectId, bindings, historical));
  assert.deepEqual(scientificContextProjection(context, historical), scientificContextView(context));
});
