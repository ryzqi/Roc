import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { Tiktoken } from 'js-tiktoken/lite';
import ranks from 'js-tiktoken/ranks/cl100k_base';
import { hash, sha256 } from '../lib/common.mjs';
import {
  controlledScientificResearchConfiguration, inspectScientificResearchState
} from '../lib/scientific-tool-verifier.mjs';

// Handwritten source bytes and records for independent-verifier tests.
// No parser, production repository, runtime, embedding client or model runs.
export const plainHash = value => sha256(JSON.stringify(value));
const tokenizer = new Tiktoken(ranks);
const save = (root, path, bytes) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), bytes);
};
export function controlledVector(text) {
  const input = Buffer.from(sha256(text), 'hex');
  const normalize = values => {
    const maximum = Math.max(...values.map(Math.abs));
    const norm = Math.sqrt(values.reduce((sum, value) => sum + (value / maximum) ** 2, 0));
    const bytes = Buffer.alloc(16);
    values.forEach((value, index) => bytes.writeFloatLE((value / maximum) / norm, index * 4));
    return bytes;
  };
  // Provider numbers are normalized to Float32, then the batch path
  // normalizes those stored Float32 values again before publication.
  const first = normalize([1, 1 + input[0] / 255, 1 + input[1] / 255, 1 + input[2] / 255]);
  return normalize(Array.from({ length: 4 }, (_, index) => first.readFloatLE(index * 4)));
}
function originalPaper(index, sourceIndex = index) {
  const paperId = `paper-${index}`, documentId = `document-${index}`, parseId = `parse-${index}`;
  const source = Buffer.from(`%PDF-1.4\n% Handwritten verifier fixture ${sourceIndex}; never parsed.\n%%EOF\n`);
  const asset = Buffer.from(`Handwritten original asset ${index}\n`);
  const content = { blocks: [{ id: `raw-paragraph-${index}`, text: `Method overview ${index}: calibration uses 37 samples. 🧪` }],
    assets: [{ id: `asset-${index}`, size: asset.length, sha256: sha256(asset) }] };
  const identity = { paperId, documentId, knowledgeDocumentId: `document:${parseId}`, parseId,
    sourceHash: sha256(source), parseHash: plainHash(content), parserFingerprint: sha256('handwritten-fixture-parser-identity') };
  const locator = (blockId, objectId) => ({ documentId, parseId, knowledgeDocumentId: identity.knowledgeDocumentId,
    blockId, sourceHash: identity.sourceHash, parseHash: identity.parseHash,
    parserFingerprint: identity.parserFingerprint, rawLocator: `page=1;block=${blockId}`, objectId, locations: [] });
  const paragraphId = `paragraph-${index}`, tableId = `table-${index}`, equationId = `equation-${index}`;
  const paragraph = { id: paragraphId, blockId: `raw-paragraph-${index}`, kind: 'paragraph',
    text: content.blocks[0].text, sourceLocator: locator(`raw-paragraph-${index}`, paragraphId) };
  const tableLocator = locator(`raw-table-${index}`, tableId);
  const cell = { id: `cell-${index}`, blockId: `raw-table-${index}`, originalId: `raw-cell-${index}`,
    row: 0, column: 0, text: '37', sourceLocator: locator(`raw-table-${index}`, `cell-${index}`) };
  const table = { id: tableId, blockId: `raw-table-${index}`, sourceLocator: tableLocator, cells: [cell],
    data: { tableNumber: '1', caption: 'Calibration samples', footnotes: [],
      columns: [{ index: 0, header: 'Samples', unit: null }],
      rows: [{ index: 0, cells: [{ id: cell.originalId, column: 0, text: cell.text,
        header: false, rowSpan: 1, colSpan: 1 }] }] } };
  const equation = { id: equationId, blockId: `raw-equation-${index}`,
    sourceLocator: locator(`raw-equation-${index}`, equationId), data: { rawLatex: 'N = 37' } };
  const heading = { id: `section-${index}`, blockId: `raw-heading-${index}`, title: 'Methods',
    sourceLocator: locator(`raw-heading-${index}`, `section-${index}`) };
  const blocks = [paragraph,
    { id: `table-block-${index}`, blockId: table.blockId, kind: 'table', text: 'Calibration samples',
      sourceLocator: locator(table.blockId, `table-block-${index}`) },
    { id: `equation-block-${index}`, blockId: equation.blockId, kind: 'formula', text: equation.data.rawLatex,
      sourceLocator: locator(equation.blockId, `equation-block-${index}`) }];
  const ir = { schemaVersion: 2, version: 'roc-paper-ir/2.2', identity,
    metadata: { title: `Handwritten science source ${index}`, authors: ['Fixture author'], doi: null, year: 2025, origin: 'library' },
    sections: [heading], blocks, tables: [table], figures: [], equations: [equation], algorithms: [],
    citations: [], references: [], relations: [{ id: `relation-${index}`, type: 'explains',
      fromId: paragraphId, toId: equationId, sourceLocator: paragraph.sourceLocator, status: 'linked' }] };
  const irBytes = Buffer.from(JSON.stringify(ir));
  const irHash = sha256(irBytes), irPath = `paper-ir/${sha256(`${documentId}\n${parseId}`)}/${identity.parseHash}/${irHash}.json`;
  const receipt = { version: ir.version, path: irPath, sha256: irHash, size: irBytes.length, identity, metadata: ir.metadata,
    indexedBlocksHash: plainHash(blocks.map(block =>
      ({ id: block.blockId, kind: block.kind, text: block.text, locator: block.sourceLocator.rawLocator }))) };
  const sourcePath = `papers/${paperId}.pdf`, outputPath = `parse-output/${parseId}`, assetPath = 'original.bin';
  const parseData = { content, paperIR: receipt, outputPath, files: { [`asset-${index}`]: assetPath } };
  const selectionSources = [
    { selection: { objectId: paragraphId, type: 'paragraph', span: { start: 0, end: paragraph.text.length } },
      content: paragraph.text, sourceLocator: { ...paragraph.sourceLocator, textSpan: { start: 0, end: paragraph.text.length } },
      sources: [{ field: 'text', text: paragraph.text,
        locator: { ...paragraph.sourceLocator, textSpan: { start: 0, end: paragraph.text.length } } }] },
    { selection: { objectId: tableId, type: 'table' }, content: 'Row 0, column 0, span 1x1: 37', sourceLocator: table.sourceLocator,
      sources: [{ field: 'cell', text: cell.text, locator: cell.sourceLocator }] },
    { selection: { objectId: equationId, type: 'equation' }, content: equation.data.rawLatex, sourceLocator: equation.sourceLocator,
      sources: [{ field: 'latex', text: equation.data.rawLatex, locator: equation.sourceLocator }] }
  ];
  const chunks = selectionSources.map(({ selection, content, sourceLocator, sources }) => {
    const chunkVersion = 'roc-scientific-chunks/1', policyHash = sha256('handwritten-policy'), parentId = null;
    return { id: `scientific:${plainHash({ version: chunkVersion, policyHash, identity, selection, parentId })}`,
      chunkVersion, policyHash, paperId, documentId, parseId, objectId: selection.objectId,
      parentId, chunkType: selection.type, content, embeddingText: content, contentHash: sha256(content),
      embeddingTextHash: sha256(content), inputVersion: 'handwritten-scientific-input/1', retrieval: true,
      sectionPath: ['Methods'], semantic: { roles: [] }, selection, sourceLocator, sources,
      relationIds: ir.relations.filter(relation => relation.fromId === selection.objectId || relation.toId === selection.objectId)
        .map(relation => relation.id) };
  });
  return { index, paperId, documentId, parseId, source, sourcePath, asset, assetFile: `${outputPath}/${assetPath}`,
    ir, irBytes, irPath, receipt, parseData, chunks };
}
function createTable(db, name, rows) {
  const columns = Object.keys(rows[0]);
  db.exec(`CREATE TABLE ${name} (${columns.map(column => `${column} ${
    Buffer.isBuffer(rows[0][column]) ? 'BLOB' : typeof rows[0][column] === 'number' ? 'INTEGER' : 'TEXT'
  }`).join(',')})`);
  const insert = db.prepare(`INSERT INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
  for (const row of rows) insert.run(...columns.map(column => row[column]));
}
export function handwrittenScientificState(root, { paperCount = 1, sourceIndices = [] } = {}) {
  const databasePath = join(root, 'research.sqlite'), libraryRoot = join(root, 'library'), projectId = 'handwritten-project';
  mkdirSync(libraryRoot, { recursive: true });
  const papers = Array.from({ length: paperCount }, (_, index) => originalPaper(index + 1, sourceIndices[index]));
  for (const paper of papers) {
    save(libraryRoot, paper.sourcePath, paper.source); save(libraryRoot, paper.irPath, paper.irBytes);
    save(libraryRoot, paper.assetFile, paper.asset);
  }
  const chunks = [], relations = [], vectors = [], generations = [];
  for (const paper of papers) {
    const generationId = `generation-${paper.index}`;
    for (const [ordinal, chunk] of paper.chunks.entries()) {
      const chunkJson = JSON.stringify(chunk), vector = controlledVector(chunk.embeddingText);
      chunks.push({ generation_id: generationId, ordinal, id: chunk.id, document_id: paper.documentId,
        paper_id: paper.paperId, object_id: chunk.objectId, project_id: null, parent_id: chunk.parentId,
        chunk_type: chunk.chunkType, content: chunk.content, embedding_text: chunk.embeddingText,
        chunk_json: chunkJson, chunk_hash: sha256(chunkJson), content_hash: chunk.contentHash,
        embedding_text_hash: chunk.embeddingTextHash, input_version: chunk.inputVersion, retrieval: 1,
        section_path: JSON.stringify(chunk.sectionPath), semantic_roles: JSON.stringify(chunk.semantic.roles),
        locator_json: JSON.stringify(chunk.sourceLocator) });
      for (const relationId of chunk.relationIds) relations.push({ generation_id: generationId,
        chunk_id: chunk.id, relation_id: relationId, relation_json: JSON.stringify(paper.ir.relations.find(value => value.id === relationId)) });
      vectors.push({ generation_id: generationId, chunk_id: chunk.id, config_id: 'controlled-public-pipeline',
        config_revision: 1, model: 'sha256-vector4/1', dimensions: 4, input_version: chunk.inputVersion,
        input_hash: sha256(chunk.embeddingText), embedding: vector, embedding_hash: sha256(vector) });
    }
    const snapshotJson = JSON.stringify({ source: { kind: 'library' }, projectId: null,
      paperIR: paper.receipt, embedding: controlledScientificResearchConfiguration.embedding });
    generations.push({ id: generationId, document_id: paper.documentId, project_id: null, status: 'active',
      snapshot_json: snapshotJson, snapshot_hash: sha256(snapshotJson), source_hash: paper.ir.identity.sourceHash,
      parse_id: paper.parseId, parse_hash: paper.ir.identity.parseHash, paper_ir_version: paper.ir.version,
      scope_key: plainHash([null, paper.documentId]), embedding_config_id: 'controlled-public-pipeline',
      embedding_config_revision: 1, embedding_model: 'sha256-vector4/1', dimensions: 4,
      chunk_count: paper.chunks.length, retrievable_count: paper.chunks.length, chunks_hash: plainHash(paper.chunks),
      relations_hash: plainHash(relations.filter(row => row.generation_id === generationId)
        .map(({ chunk_id, relation_id, relation_json }) => ({ chunk_id, relation_id, relation_json }))
        .sort((left, right) => left.chunk_id.localeCompare(right.chunk_id) || left.relation_id.localeCompare(right.relation_id))) });
  }
  const db = new Database(databasePath);
  try {
    createTable(db, 'research_projects', [{ id: projectId, status: 'active' }]);
    createTable(db, 'research_library', papers.map(paper => ({ id: paper.paperId, archived: 0,
      revision: 1, metadata_json: JSON.stringify(paper.ir.metadata), identity_key: `fixture-${paper.index}` })));
    createTable(db, 'research_library_projects', papers.map(paper => ({ item_id: paper.paperId, project_id: projectId })));
    createTable(db, 'research_documents', papers.map(paper => ({ id: paper.documentId, status: 'ready',
      active_parse_id: null, library_item_id: paper.paperId, current_parse_id: paper.parseId,
      source_path: paper.sourcePath, size: paper.source.length, source_hash: paper.ir.identity.sourceHash })));
    createTable(db, 'research_document_parses', papers.map(paper => ({ id: paper.parseId,
      document_id: paper.documentId, status: 'ready', data_json: JSON.stringify(paper.parseData) })));
    createTable(db, 'research_scientific_index_generations', generations);
    createTable(db, 'research_scientific_chunks', chunks);
    createTable(db, 'research_scientific_chunk_relations', relations);
    createTable(db, 'research_scientific_embeddings', vectors);
    createTable(db, 'research_embedding_configs', [{ id: 'controlled-public-pipeline', enabled: 1,
      revision: 1, model: 'sha256-vector4/1', dimensions: 4, base_url: 'https://embedding.fixture.invalid/v1' }]);
    db.exec('CREATE VIRTUAL TABLE research_scientific_fts USING fts5(chunk_id UNINDEXED,generation_id UNINDEXED,content)');
    const insertFts = db.prepare('INSERT INTO research_scientific_fts (chunk_id,generation_id,content) VALUES (?,?,?)');
    for (const chunk of chunks) insertFts.run(chunk.id, chunk.generation_id, chunk.embedding_text);
  } finally { db.close(); }
  const inspect = () => inspectScientificResearchState({ databasePath, libraryRoot, projectId,
    documentIds: papers.map(paper => paper.documentId), publicPaperIds: papers.map(paper => `fixture-${paper.index}`) });
  const state = inspect(), database = readFileSync(databasePath);
  const basis = { schemaVersion: 1, kind: 'scientific-research-snapshot', projectId,
    database: { path: databasePath, bytes: database.length, sha256: sha256(database) },
    library: { root: libraryRoot, files: state.files, inventoryHash: hash(state.files) },
    sources: state.sources, stateHash: state.stateHash, configuration: controlledScientificResearchConfiguration,
    provenance: { pipelineRoot: root, sourceRoot: root, scenario: 'success', reportHash: sha256('handwritten-report'),
      sourceLockHash: sha256('handwritten-source-lock'), selectionHash: sha256('handwritten-selection'),
      codeIdentityHash: sha256('handwritten-code-identity') } };
  const snapshot = { ...basis, snapshotHash: hash(basis) };
  return { root, databasePath, libraryRoot, projectId, papers, state, snapshot, inspect,
    mutate: operation => { const db = new Database(databasePath); try { operation(db); } finally { db.close(); } } };
}

export function handwrittenCandidate(paper, chunk = paper.chunks[0], rank = 1) {
  let object = { kind: 'text' };
  if (chunk.chunkType === 'table') {
    const table = paper.ir.tables[0], cell = table.cells[0], original = table.data.rows[0].cells[0];
    object = { kind: 'table', number: table.data.tableNumber, caption: table.data.caption, rows: [0],
      columns: table.data.columns, cells: [{ id: cell.id, originalId: cell.originalId, row: cell.row, column: cell.column,
        text: cell.text, header: original.header, rowSpan: original.rowSpan, colSpan: original.colSpan,
        sourceLocator: cell.sourceLocator }], footnotes: table.data.footnotes };
  } else if (chunk.chunkType === 'equation') object = { kind: 'equation', data: paper.ir.equations[0].data };
  return { id: `scientific-candidate:${plainHash([paper.generation.id, chunk.id])}`,
    generationId: paper.generation.id, documentId: chunk.documentId, paperId: chunk.paperId,
    objectId: chunk.objectId, chunkId: chunk.id, objectType: chunk.chunkType, selection: chunk.selection,
    title: paper.ir.metadata.title, sectionPath: chunk.sectionPath, semanticRoles: [], content: chunk.content,
    contentHash: chunk.contentHash, sourceLocator: chunk.sourceLocator, sources: chunk.sources, relationIds: chunk.relationIds,
    object, signals: [{ channel: 'text', method: 'fts', rank, score: 0.2 }], score: 1 / (60 + rank) };
}
export function handwrittenSearch(state, { allObjects = false, query = 'method overview' } = {}) {
  const candidates = state.papers.flatMap(paper => (allObjects ? paper.chunks : paper.chunks.slice(0, 1))
    .map(chunk => handwrittenCandidate(paper, chunk))).map((candidate, index) => ({ ...candidate,
    signals: [{ ...candidate.signals[0], rank: index + 1 }], score: 1 / (61 + index) }));
  const generations = state.papers.map(paper => paper.receipt);
  const round = { version: 'roc-scientific-search/1', plan: { version: 'roc-scientific-query-plan/1', query,
    intents: ['method', 'overview'], scope: { projectId: state.projectId, selection: 'selected',
      documentIds: state.sources.map(source => source.documentId), paperIds: state.sources.map(source => source.libraryItemId) },
    filters: { dois: [], datasets: [], metrics: [], years: [], sectionRoles: [] },
    objects: { tableNumbers: [], figureNumbers: [], equationNumbers: [] }, retrievalChannels: ['text'],
    requiresEvidenceChain: true, subQuestions: [], maxRetrievalRounds: 1, maxCandidates: 12, maxContextTokens: 8000,
    observation: { ruleIntents: ['method', 'overview'], unresolvedIdentifiers: [], supplement: 'unavailable',
      calls: 0, providerId: null, modelId: null } },
  snapshot: { id: plainHash(generations), generations }, candidates, hits: candidates,
  channels: [{ channel: 'text', limit: 12, returned: candidates.length, status: 'ok', degradation: [], elapsedMs: 0 }],
  ranking: { method: 'rrf', k: 60, fusionVersion: 'roc-scientific-fusion/1',
    reranker: { status: 'not_requested', model: null, configHash: null, elapsedMs: 0 }, rerank: null } };
  const sourceRefs = candidates.map(candidate => {
    const paper = state.papers.find(paper => paper.generation.id === candidate.generationId);
    return { ...paper.ir.identity, paperIrHash: paper.source.paperIR.sha256, generationId: paper.generation.id,
      objectId: candidate.objectId, objectType: candidate.objectType === 'paragraph' ? 'block' : candidate.objectType,
      locator: candidate.sourceLocator };
  });
  const basis = { sourceTargets: [], query, projectId: state.projectId, rounds: [round],
    legacy: null, hits: candidates, sourceRefs };
  return { round, result: { version: 'roc-scientific-query/1', query, projectId: state.projectId,
    intent: round.plan.intents, searchSnapshotId: plainHash([round.snapshot.id]),
    retrievalReceiptId: `scientific-query:${plainHash(basis)}`, hits: candidates, sourceRefs,
    sourceTargets: [], rounds: [round], legacy: null, degradation: [], stopReason: 'complete', elapsedMs: 0 } };
}
export function handwrittenContext(round, { candidates = round.hits, emptyReason = null } = {}) {
  const budget = { maxObjects: 12, maxParagraphs: 24, maxTokens: 8000, maxImages: 0,
    maxImageDimension: 2048, maxEvidencePerPaper: 4 };
  const evidence = emptyReason ? [] : candidates.map(candidate => {
    const body = { candidateIds: [candidate.id], generationId: candidate.generationId, documentId: candidate.documentId,
      paperId: candidate.paperId, objectId: candidate.objectId, objectType: candidate.objectType, title: candidate.title,
      sectionPath: candidate.sectionPath, hits: [{ chunkId: candidate.chunkId, selection: candidate.selection,
        content: candidate.content, sources: candidate.sources }], object: candidate.object, passages: [], image: null };
    return { id: `scientific-evidence:${plainHash(body)}`, ...body };
  });
  const body = { version: 'roc-scientific-context/1', snapshotId: round.snapshot.id,
    projectId: round.plan.scope.projectId, query: round.plan.query, selectedCandidateIds: candidates.map(candidate => candidate.id),
    budget, evidence, usage: { objects: evidence.length,
      paragraphs: evidence.filter(item => item.object.kind === 'text').length,
      tokens: tokenizer.encode(JSON.stringify(evidence), [], []).length, images: 0 },
    omissions: emptyReason ? [{ candidateIds: candidates.map(candidate => candidate.id), reason: emptyReason }] : [],
    requestedConditions: { datasets: [], metrics: [], splits: [] }, comparisonStatus: 'requires_validation' };
  return { ...body, id: plainHash(body) };
}
