import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { z } from 'zod';
import { Tiktoken } from 'js-tiktoken/lite';
import ranks from 'js-tiktoken/ranks/cl100k_base';
import { fileInventory, hash, readJson, sha256 } from './common.mjs';

// This verifier deliberately imports no production source guard, parser,
// retrieval, tool projection or evidence validator.
const id = z.string().min(1).max(2048), digest = z.string().regex(/^[a-f0-9]{64}$/u);
const absolute = z.string().refine(isAbsolute, 'scientific_snapshot_absolute_path_required');
const requireEvidence = (condition, code) => { if (!condition) throw new Error(code); };
const digestJson = value => sha256(JSON.stringify(value));
const equal = (left, right) => hash(left) === hash(right);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const without = (value, names) => Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));
const onlyKeys = (value, keys, code) => requireEvidence(plainObject(value)
  && equal(Object.keys(value).sort(), [...keys].sort()), code);
let tokenizer;
const tokenCount = text => (tokenizer ??= new Tiktoken(ranks)).encode(text, [], []).length;
export const scientificResearchKind = 'scientific-snapshot-v1';
export const scientificToolContract = 'roc-scientific-tool-engineering/2';
const historicalScientificToolContract = 'roc-scientific-tool-engineering/1';
export const evidenceContextToolName = 'read_evidence_context';
export const historicalTextContextToolName = 'research_read_knowledge_context';
export const historicalScientificContextToolName = 'research_read_scientific_context';
export const scientificToolNames = Object.freeze({
  'research.knowledge.scientificQuery': 'research_search_scientific_knowledge',
  'research.knowledge.scientificContext': evidenceContextToolName,
  'research.knowledge.scientificEvidence': 'research_validate_scientific_evidence'
});
export const controlledScientificEmbeddingSchema = z.object({
  configId: z.literal('controlled-public-pipeline'), revision: z.literal(1),
  model: z.literal('sha256-vector4/1'), dimensions: z.literal(4)
}).strict();
export const scientificResearchConfigurationSchema = z.object({
  mode: z.literal('hybrid'), planner: z.literal('production-fallback'), rerank: z.literal('none'),
  embedding: controlledScientificEmbeddingSchema
}).strict();
export const controlledScientificResearchConfiguration = Object.freeze({
  mode: 'hybrid', planner: 'production-fallback', rerank: 'none',
  embedding: Object.freeze({ configId: 'controlled-public-pipeline', revision: 1, model: 'sha256-vector4/1', dimensions: 4 })
});
const filePinSchema = z.object({ path: id, bytes: z.number().int().nonnegative(), sha256: digest }).strict();
const paperIdentitySchema = z.object({
  paperId: id, documentId: id, knowledgeDocumentId: id, parseId: id,
  sourceHash: digest, parseHash: digest, parserFingerprint: digest
}).strict();
const paperIRPinSchema = z.object({
  version: z.literal('roc-paper-ir/2.2'), path: id, sha256: digest, size: z.number().int().positive(),
  identity: paperIdentitySchema, metadata: z.object({
    title: z.string().nullable(), authors: z.array(z.string()), doi: z.string().nullable(),
    year: z.number().int().nullable(), origin: z.literal('library')
  }).strict(), indexedBlocksHash: digest
}).strict();
const sourcePinSchema = z.object({
  publicPaperId: id, documentId: id, libraryItemId: id, title: z.string(),
  sourcePath: id, sourceBytes: z.number().int().positive(), sourceHash: digest,
  parseId: id, parseHash: digest, paperIR: paperIRPinSchema, ownerHash: digest,
  generation: z.object({
    id, snapshotHash: digest, chunksHash: digest, relationsHash: digest,
    vectorsHash: digest
  }).strict()
}).strict();
export const scientificResearchSnapshotSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal('scientific-research-snapshot'),
  projectId: id, database: z.object({ path: absolute, bytes: z.number().int().positive(), sha256: digest }).strict(),
  library: z.object({ root: absolute, files: z.array(filePinSchema).min(1), inventoryHash: digest }).strict(),
  sources: z.array(sourcePinSchema).min(1).max(1000), stateHash: digest,
  configuration: scientificResearchConfigurationSchema,
  provenance: z.object({
    pipelineRoot: absolute, sourceRoot: absolute, scenario: z.enum(['success', 'embedding-failure-recovery']),
    reportHash: digest, sourceLockHash: digest, selectionHash: digest, codeIdentityHash: digest
  }).strict(), snapshotHash: digest
}).strict();
export const scientificResearchAssetsSchema = z.object({
  kind: z.literal(scientificResearchKind), snapshot: scientificResearchSnapshotSchema,
  documentIds: z.array(id).min(1).max(1000), configuration: scientificResearchConfigurationSchema
}).strict();

export function scientificRelativePath(value) {
  requireEvidence(typeof value === 'string' && value.length > 0 && !isAbsolute(value)
    && !/[:\\\u0000-\u001f\u007f]/u.test(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..'),
  'scientific_evidence_relative_path_invalid');
  return value;
}
function regular(path, directory = false) {
  const stat = lstatSync(path);
  requireEvidence(!stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile()),
    'scientific_evidence_link_or_special_file');
  return realpathSync(path);
}
function bytesAt(root, path) {
  const canonicalRoot = regular(root, true), target = resolve(canonicalRoot, scientificRelativePath(path));
  const rel = relative(canonicalRoot, target);
  requireEvidence(rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel),
    'scientific_evidence_path_escape');
  let ancestor = canonicalRoot;
  for (const part of rel.split(sep)) {
    ancestor = join(ancestor, part);
    requireEvidence(!lstatSync(ancestor).isSymbolicLink(), 'scientific_evidence_symlink');
  }
  regular(target);
  return readFileSync(target);
}
const jsonAt = (root, path) => JSON.parse(bytesAt(root, path).toString('utf8'));
const normalizeRaw = value => Buffer.isBuffer(value) ? { base64: value.toString('base64') }
  : Array.isArray(value) ? value.map(normalizeRaw)
    : plainObject(value) ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalizeRaw(child)])) : value;
const sourceTables = Object.freeze([
  'research_projects', 'research_library', 'research_library_projects', 'research_documents', 'research_document_parses',
  'research_scientific_index_generations', 'research_scientific_chunks', 'research_scientific_chunk_relations',
  'research_scientific_embeddings', 'research_scientific_fts', 'research_embedding_configs'
]);

function sourceObject(ir, locator) {
  if (!plainObject(locator) || locator.documentId !== ir.identity.documentId || locator.parseId !== ir.identity.parseId
    || locator.sourceHash !== ir.identity.sourceHash || locator.parseHash !== ir.identity.parseHash
    || locator.knowledgeDocumentId !== ir.identity.knowledgeDocumentId
    || locator.parserFingerprint !== ir.identity.parserFingerprint) return null;
  const objects = [...ir.blocks, ...ir.tables, ...ir.figures, ...ir.equations, ...ir.algorithms, ...ir.sections,
    ...ir.citations, ...ir.references, ...ir.tables.flatMap(table => table.cells),
    ...ir.algorithms.flatMap(algorithm => algorithm.steps)];
  return objects.find(object => object.id === locator.objectId) ?? ir.blocks.find(block => block.blockId === locator.blockId);
}
export function scientificSourceTextMatches(ir, text, locator) {
  const object = sourceObject(ir, locator);
  if (!object || typeof text !== 'string') return false;
  const block = ir.blocks.find(value => value.blockId === locator.blockId), span = locator.textSpan;
  if (span) {
    const expected = ir.blocks.includes(object) ? { ...object.sourceLocator, textSpan: span } : object.sourceLocator;
    return Boolean(block && Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end) && span.start >= 0
      && span.end > span.start && span.end <= block.text.length && text === block.text.slice(span.start, span.end)
      && equal(locator, expected));
  }
  return equal(locator, object.sourceLocator)
    && Boolean(text === object.text || text === object.title || text === object.data?.rawLatex
      || text === object.data?.caption || object.data?.footnotes?.includes(text));
}
function paragraphSource(ir, selection) {
  const block = ir.blocks.find(value => value.id === selection.objectId);
  requireEvidence(block, 'scientific_original_paragraph_missing');
  const span = selection.span ?? { start: 0, end: block.text.length };
  requireEvidence(Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end) && span.start >= 0
    && span.end >= span.start && span.end <= block.text.length, 'scientific_original_paragraph_span_invalid');
  return { text: block.text.slice(span.start, span.end), locator: { ...block.sourceLocator, textSpan: span } };
}
// Reconstruct raw text from the original object fields, independently of the
// stored chunk JSON. A self-consistent edited chunk is still not original text.
function originalChunkText(ir, chunk) {
  const selection = chunk.selection, block = ir.blocks.find(value => value.id === selection.objectId);
  if (['paragraph', 'caption'].includes(selection.type)) return paragraphSource(ir, selection).text;
  if (selection.type === 'table' || selection.type === 'table_row_group') {
    const table = ir.tables.find(value => value.id === selection.objectId);
    requireEvidence(table, 'scientific_original_table_missing');
    const rows = selection.type === 'table' ? table.data.rows.map(row => row.index) : selection.rows ?? [];
    requireEvidence(new Set(rows).size === rows.length && rows.every(row => table.data.rows[row]),
      'scientific_original_table_rows_invalid');
    return table.data.rows.flatMap(row => row.cells.map(cell => ({ ...cell, row: row.index })))
      .filter(cell => rows.some(row => cell.row <= row && row < cell.row + cell.rowSpan))
      .map(cell => `Row ${cell.row}, column ${cell.column}, span ${cell.rowSpan}x${cell.colSpan}: ${cell.text}`).join('\n');
  }
  if (selection.type === 'equation') {
    const equation = ir.equations.find(value => value.id === selection.objectId);
    requireEvidence(equation, 'scientific_original_equation_missing');
    return equation.data.rawLatex ?? ir.blocks.find(value => value.blockId === equation.blockId).text;
  }
  if (selection.type === 'algorithm') {
    const algorithm = ir.algorithms.find(value => value.id === selection.objectId);
    requireEvidence(algorithm, 'scientific_original_algorithm_missing');
    if (selection.steps === undefined) return algorithm.text;
    requireEvidence(new Set(selection.steps).size === selection.steps.length, 'scientific_original_algorithm_steps_invalid');
    return selection.steps.map(stepId => {
      const step = algorithm.steps.find(value => value.id === stepId);
      requireEvidence(step, 'scientific_original_algorithm_step_missing'); return step.text;
    }).join('\n');
  }
  requireEvidence(selection.type === 'figure', 'scientific_original_chunk_type_invalid');
  const figure = ir.figures.find(value => value.id === selection.objectId);
  requireEvidence(figure, 'scientific_original_figure_missing');
  const original = ir.blocks.find(value => value.blockId === figure.blockId);
  return [original.text, ...figure.data.captions.filter(caption => caption.status === 'linked')
    .map(caption => caption.evidence.text)].filter(Boolean).join('\n');
}
function expectedControlledVector(text) {
  const input = Buffer.from(sha256(text), 'hex');
  const normalize = values => {
    const maximum = Math.max(...values.map(Math.abs));
    const norm = Math.sqrt(values.reduce((sum, value) => sum + (value / maximum) ** 2, 0));
    const bytes = Buffer.alloc(16);
    values.forEach((value, index) => bytes.writeFloatLE((value / maximum) / norm, index * 4));
    return bytes;
  };
  // Recompute the production batch's two normalization boundaries without
  // importing its implementation. The second operates on rounded Float32.
  const first = normalize([1, 1 + input[0] / 255, 1 + input[1] / 255, 1 + input[2] / 255]);
  return normalize(Array.from({ length: 4 }, (_, index) => first.readFloatLE(index * 4)));
}
function verifyChunkSet(raw, generation, document, ir) {
  const rows = raw.research_scientific_chunks.filter(row => row.generation_id === generation.id)
    .sort((left, right) => left.ordinal - right.ordinal);
  const chunks = rows.map((row, ordinal) => {
    const chunk = JSON.parse(row.chunk_json);
    requireEvidence(row.ordinal === ordinal && sha256(row.chunk_json) === row.chunk_hash
      && row.id === chunk.id && row.document_id === document.id && row.paper_id === document.library_item_id
      && chunk.documentId === document.id && chunk.paperId === document.library_item_id
      && chunk.parseId === document.current_parse_id && row.object_id === chunk.objectId
      && row.project_id === null && row.parent_id === chunk.parentId && row.chunk_type === chunk.chunkType && row.content === chunk.content
      && row.embedding_text === chunk.embeddingText && row.content_hash === sha256(chunk.content)
      && chunk.contentHash === row.content_hash && chunk.embeddingTextHash === row.embedding_text_hash
      && row.embedding_text_hash === sha256(chunk.embeddingText) && row.input_version === chunk.inputVersion
      && row.retrieval === Number(chunk.retrieval) && row.section_path === JSON.stringify(chunk.sectionPath)
      && row.semantic_roles === JSON.stringify(chunk.semantic.roles) && row.locator_json === JSON.stringify(chunk.sourceLocator)
      && chunk.sourceLocator.parseHash === ir.identity.parseHash && chunk.sourceLocator.sourceHash === ir.identity.sourceHash
      && chunk.sources.every(source => scientificSourceTextMatches(ir, source.text, source.locator))
      && originalChunkText(ir, chunk) === chunk.content,
    'scientific_chunk_source_mismatch');
    const object = sourceObject(ir, chunk.sourceLocator);
    requireEvidence(object && chunk.selection.objectId === chunk.objectId
      && chunk.selection.type === chunk.chunkType && chunk.chunkVersion === 'roc-scientific-chunks/1'
      && chunk.id === `scientific:${digestJson({ version: chunk.chunkVersion, policyHash: chunk.policyHash,
        identity: ir.identity, selection: chunk.selection, parentId: chunk.parentId })}`
      && equal(chunk.relationIds, ir.relations.filter(relation => relation.fromId === chunk.objectId
        || relation.toId === chunk.objectId).map(relation => relation.id)), 'scientific_chunk_identity_mismatch');
    return chunk;
  });
  requireEvidence(chunks.length === generation.chunk_count
    && chunks.filter(chunk => chunk.retrieval).length === generation.retrievable_count
    && digestJson(chunks) === generation.chunks_hash, 'scientific_chunk_set_mismatch');
  const relations = raw.research_scientific_chunk_relations.filter(row => row.generation_id === generation.id)
    .map(({ chunk_id, relation_id, relation_json }) => ({ chunk_id, relation_id, relation_json }))
    .sort((left, right) => left.chunk_id.localeCompare(right.chunk_id) || left.relation_id.localeCompare(right.relation_id));
  requireEvidence(digestJson(relations) === generation.relations_hash
    && relations.length === chunks.reduce((count, chunk) => count + chunk.relationIds.length, 0)
    && relations.every(row => chunks.some(chunk => chunk.id === row.chunk_id && chunk.relationIds.includes(row.relation_id))
      && row.relation_json === JSON.stringify(ir.relations.find(relation => relation.id === row.relation_id))),
  'scientific_relations_mismatch');
  const fts = raw.research_scientific_fts.filter(row => row.generation_id === generation.id);
  requireEvidence(fts.length === chunks.filter(chunk => chunk.retrieval).length
    && new Set(fts.map(row => row.chunk_id)).size === fts.length
    && fts.every(row => chunks.some(chunk => chunk.id === row.chunk_id && chunk.retrieval && chunk.embeddingText === row.content)),
  'scientific_fts_mismatch');
  const vectors = raw.research_scientific_embeddings.filter(row => row.generation_id === generation.id);
  requireEvidence(vectors.length === chunks.filter(chunk => chunk.retrieval).length, 'scientific_vectors_missing');
  for (const row of vectors) {
    const chunk = chunks.find(chunk => chunk.id === row.chunk_id && chunk.retrieval);
    requireEvidence(chunk && row.config_id === 'controlled-public-pipeline' && row.config_revision === 1
      && row.model === 'sha256-vector4/1' && row.dimensions === 4 && row.input_version === chunk.inputVersion
      && row.input_hash === sha256(chunk.embeddingText) && sha256(row.embedding) === row.embedding_hash,
    'scientific_vector_identity_mismatch');
    const bytes = Buffer.from(row.embedding), expected = expectedControlledVector(chunk.embeddingText);
    requireEvidence(bytes.equals(expected), 'scientific_vector_bytes_mismatch');
  }
  return { chunks, vectors };
}

/** Read SQLite, original PDF/IR/assets and relational mirrors directly. */
export function inspectScientificResearchState({ databasePath, libraryRoot, projectId, documentIds, publicPaperIds = [] }) {
  const dbPath = regular(databasePath), root = regular(libraryRoot, true);
  requireEvidence(Array.isArray(documentIds) && documentIds.length > 0
    && new Set(documentIds).size === documentIds.length, 'scientific_snapshot_document_ids_invalid');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    sqliteVec.load(db); db.pragma('query_only=ON');
    requireEvidence(db.pragma('foreign_key_check').length === 0
      && db.pragma('integrity_check').every(row => Object.values(row)[0] === 'ok'), 'scientific_snapshot_database_unhealthy');
    const raw = db.transaction(() => Object.fromEntries(sourceTables.map(table =>
      [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])))();
    requireEvidence(raw.research_projects.some(project => project.id === projectId && project.status !== 'archived'),
      'scientific_snapshot_project_invalid');
    const configs = raw.research_embedding_configs.filter(row => row.enabled === 1);
    requireEvidence(configs.length === 1 && configs[0].id === 'controlled-public-pipeline'
      && configs[0].revision === 1 && configs[0].model === 'sha256-vector4/1' && configs[0].dimensions === 4
      && configs[0].base_url === 'https://embedding.fixture.invalid/v1', 'scientific_snapshot_embedding_configuration_invalid');
    const papers = documentIds.map((documentId, index) => {
      const document = raw.research_documents.find(row => row.id === documentId);
      const library = raw.research_library.find(row => row.id === document?.library_item_id);
      const projectIds = raw.research_library_projects.filter(row => row.item_id === library?.id)
        .map(row => row.project_id).sort();
      const parse = raw.research_document_parses.find(row => row.id === document?.current_parse_id && row.document_id === documentId);
      requireEvidence(document && document.status === 'ready' && document.active_parse_id === null && library
        && library.archived === 0 && projectIds.includes(projectId) && parse?.status === 'ready' && parse.data_json,
      'scientific_snapshot_source_not_current');
      const data = JSON.parse(parse.data_json), receipt = paperIRPinSchema.parse(data.paperIR);
      requireEvidence(receipt.identity.documentId === document.id && receipt.identity.paperId === library.id
        && receipt.identity.parseId === parse.id && receipt.identity.sourceHash === document.source_hash
        && receipt.identity.knowledgeDocumentId === `document:${parse.id}`
        && receipt.identity.parseHash === digestJson(data.content), 'scientific_snapshot_parse_identity_changed');
      const original = bytesAt(root, document.source_path), irBytes = bytesAt(root, receipt.path);
      requireEvidence(original.length === document.size && sha256(original) === document.source_hash
        && irBytes.length === receipt.size && sha256(irBytes) === receipt.sha256, 'scientific_snapshot_source_bytes_changed');
      const ir = JSON.parse(irBytes.toString('utf8'));
      const objectBlocks = new Set([...ir.tables, ...ir.figures, ...ir.equations].map(object => object.blockId));
      const indexedBlocks = ir.blocks.filter(block => block.text.trim() || objectBlocks.has(block.blockId))
        .map(block => ({ id: block.blockId, kind: block.kind, text: block.text, locator: block.sourceLocator.rawLocator }));
      requireEvidence(ir.version === 'roc-paper-ir/2.2' && ir.schemaVersion === 2
        && equal(ir.identity, receipt.identity) && equal(ir.metadata, receipt.metadata)
        && digestJson(indexedBlocks) === receipt.indexedBlocksHash
        && receipt.path === `paper-ir/${sha256(`${document.id}\n${parse.id}`)}/${receipt.identity.parseHash}/${receipt.sha256}.json`,
      'scientific_snapshot_ir_identity_changed');
      for (const asset of data.content.assets) {
        const path = data.files[asset.id];
        requireEvidence(path, 'scientific_snapshot_asset_missing');
        const bytes = bytesAt(root, `${scientificRelativePath(data.outputPath)}/${scientificRelativePath(path)}`);
        requireEvidence(bytes.length === asset.size && sha256(bytes) === asset.sha256, 'scientific_snapshot_asset_changed');
      }
      const active = raw.research_scientific_index_generations.filter(row =>
        row.document_id === documentId && row.project_id === null && row.status === 'active');
      requireEvidence(active.length === 1, 'scientific_snapshot_active_generation_invalid');
      const generation = active[0], stored = JSON.parse(generation.snapshot_json);
      requireEvidence(sha256(generation.snapshot_json) === generation.snapshot_hash && stored.source.kind === 'library'
        && stored.projectId === null && equal(stored.paperIR, receipt)
        && equal(stored.embedding, controlledScientificResearchConfiguration.embedding)
        && generation.source_hash === document.source_hash && generation.parse_id === parse.id
        && generation.parse_hash === receipt.identity.parseHash && generation.paper_ir_version === receipt.version
        && generation.scope_key === digestJson([null, documentId])
        && generation.embedding_config_id === stored.embedding.configId && generation.embedding_config_revision === 1
        && generation.embedding_model === stored.embedding.model && generation.dimensions === 4,
      'scientific_snapshot_generation_identity_changed');
      const { chunks, vectors } = verifyChunkSet(raw, generation, document, ir);
      const ownerHash = digestJson({ libraryItemId: library.id, revision: library.revision, projectIds,
        metadata: JSON.parse(library.metadata_json), sourceHash: document.source_hash, currentParseId: parse.id,
        paperIR: receipt.sha256, outputPath: data.outputPath, filesHash: digestJson(data.files) });
      const source = sourcePinSchema.parse({ publicPaperId: publicPaperIds[index] ?? library.identity_key,
        documentId, libraryItemId: library.id, title: receipt.metadata.title ?? '',
        sourcePath: document.source_path, sourceBytes: document.size, sourceHash: document.source_hash,
        parseId: parse.id, parseHash: receipt.identity.parseHash, paperIR: receipt, ownerHash,
        generation: { id: generation.id, snapshotHash: generation.snapshot_hash, chunksHash: generation.chunks_hash,
          relationsHash: generation.relations_hash, vectorsHash: hash(normalizeRaw(vectors)) } });
      return { source, ir, chunks, generation, parseData: data, receipt: { generationId: generation.id, storageProjectId: null, paperIR: receipt,
        embedding: stored.embedding, chunksHash: generation.chunks_hash, relationsHash: generation.relations_hash, ownerHash } };
    });
    const tables = normalizeRaw(raw);
    return { projectId, sources: papers.map(paper => paper.source), files: fileInventory(root),
      stateHash: hash(tables), tables, papers };
  } finally { db.close(); }
}

export function validateScientificResearchSnapshot(value, { verifyFiles = true } = {}) {
  const snapshot = scientificResearchSnapshotSchema.parse(value);
  requireEvidence(snapshot.snapshotHash === hash(without(snapshot, ['snapshotHash']))
    && snapshot.library.inventoryHash === hash(snapshot.library.files), 'scientific_snapshot_hash_invalid');
  requireEvidence(new Set(snapshot.sources.map(source => source.documentId)).size === snapshot.sources.length
    && new Set(snapshot.sources.map(source => source.publicPaperId)).size === snapshot.sources.length
    && new Set(snapshot.sources.map(source => source.libraryItemId)).size === snapshot.sources.length
    && new Set(snapshot.sources.map(source => source.parseId)).size === snapshot.sources.length
    && new Set(snapshot.sources.map(source => source.generation.id)).size === snapshot.sources.length,
  'scientific_snapshot_duplicate_source');
  for (const file of snapshot.library.files) scientificRelativePath(file.path);
  requireEvidence(new Set(snapshot.library.files.map(file => file.path)).size === snapshot.library.files.length,
    'scientific_snapshot_duplicate_file');
  for (const source of snapshot.sources) {
    scientificRelativePath(source.sourcePath); scientificRelativePath(source.paperIR.path);
    requireEvidence(source.paperIR.identity.documentId === source.documentId
      && source.paperIR.identity.paperId === source.libraryItemId && source.paperIR.identity.parseId === source.parseId
      && source.paperIR.identity.sourceHash === source.sourceHash && source.paperIR.identity.parseHash === source.parseHash
      && source.paperIR.identity.knowledgeDocumentId === `document:${source.parseId}`
      && snapshot.library.files.some(file => file.path === source.sourcePath
        && file.bytes === source.sourceBytes && file.sha256 === source.sourceHash)
      && snapshot.library.files.some(file => file.path === source.paperIR.path
        && file.bytes === source.paperIR.size && file.sha256 === source.paperIR.sha256),
    'scientific_snapshot_source_pin_invalid');
  }
  if (verifyFiles) {
    const bytes = readFileSync(regular(snapshot.database.path));
    requireEvidence(bytes.length === snapshot.database.bytes && sha256(bytes) === snapshot.database.sha256,
      'scientific_snapshot_database_changed');
    const state = inspectScientificResearchState({ databasePath: snapshot.database.path, libraryRoot: snapshot.library.root,
      projectId: snapshot.projectId, documentIds: snapshot.sources.map(source => source.documentId),
      publicPaperIds: snapshot.sources.map(source => source.publicPaperId) });
    requireEvidence(equal(state.sources, snapshot.sources) && equal(state.files, snapshot.library.files)
      && state.stateHash === snapshot.stateHash, 'scientific_snapshot_state_changed');
  }
  return snapshot;
}
export function validateScientificResearchAssets(value, options) {
  const research = scientificResearchAssetsSchema.parse(value);
  research.snapshot = validateScientificResearchSnapshot(research.snapshot, options);
  requireEvidence(new Set(research.documentIds).size === research.documentIds.length
    && research.documentIds.every(documentId => research.snapshot.sources.some(source => source.documentId === documentId))
    && equal(research.configuration, research.snapshot.configuration), 'scientific_research_scope_or_configuration_invalid');
  return research;
}
export function scientificResearchContract(value) {
  const research = validateScientificResearchAssets(value, { verifyFiles: false }), snapshot = research.snapshot;
  return { kind: scientificResearchKind, documentIds: research.documentIds, configuration: research.configuration,
    projectId: snapshot.projectId, snapshotHash: snapshot.snapshotHash, databaseSha256: snapshot.database.sha256,
    libraryInventoryHash: snapshot.library.inventoryHash, sourceIdentityHash: hash(snapshot.sources), provenance: snapshot.provenance };
}

const historicalScientificToolNames = Object.freeze({ ...scientificToolNames,
  'research.knowledge.scientificContext': historicalScientificContextToolName });
function applicationContract(id, names) {
  const body = { id, scope: 'engineering-source-correspondence',
    tools: Object.freeze(Object.values(names)), source: 'immutable-sqlite-pdf-ir-assets',
    binding: 'proposal-native-request-raw-receipt-checkpoint-model-wire',
    scientificQuality: 'unreviewed', claimSupport: 'insufficient_evidence' };
  return Object.freeze({ ...body, hash: hash(body) });
}
export const scientificApplicationContract = applicationContract(scientificToolContract, scientificToolNames);
const historicalScientificApplicationContract = applicationContract(historicalScientificToolContract, historicalScientificToolNames);
export const scientificApplicationContractForTools = tools => tools.includes(historicalScientificContextToolName)
  ? historicalScientificApplicationContract : scientificApplicationContract;
const toolNamesForScientificContract = contract => contract === historicalScientificApplicationContract
  ? historicalScientificToolNames : scientificToolNames;
export const isScientificOnlyTool = name => name !== evidenceContextToolName
  && Object.values(historicalScientificToolNames).includes(name);

export const scientificReportCheckSchema = z.object({
  id, kind: z.literal('scientific-report'), required: z.boolean().optional(),
  path: id.refine(value => {
    try { return scientificRelativePath(value) === value; } catch { return false; }
  }, 'scientific_report_path_invalid'),
  title: z.string().min(1).max(200).refine(value => value.trim() === value && !/[\r\n]/u.test(value)),
  documentIds: z.array(id).min(1).max(1000).refine(values => new Set(values).size === values.length),
  minQuotes: z.number().int().min(1).max(100),
  contract: z.enum([scientificApplicationContract.hash, historicalScientificApplicationContract.hash])
}).strict();
export const independentScientificContextBudgetSchema = z.object({
  maxObjects: z.number().int().min(1).max(50).default(12),
  maxParagraphs: z.number().int().min(0).max(100).default(24),
  maxTokens: z.number().int().min(32).max(64_000).default(8000),
  maxImages: z.number().int().min(0).max(10).default(2),
  maxImageDimension: z.number().int().min(64).max(4096).default(2048),
  maxEvidencePerPaper: z.number().int().min(1).max(50).default(4)
}).strict();
const locatorId = z.string().trim().min(1);
const pageLocationSchema = z.object({
  page: z.number().int().positive(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()])
    .refine(box => box[2] > box[0] && box[3] > box[1]).nullable(),
  coordinateOrigin: z.enum(['TOPLEFT', 'BOTTOMLEFT']).nullable()
}).strict().refine(location => (location.bbox === null) === (location.coordinateOrigin === null));
const locatorSchema = z.object({
  documentId: locatorId, parseId: locatorId, knowledgeDocumentId: locatorId, blockId: locatorId,
  sourceHash: digest, parseHash: digest, parserFingerprint: digest, rawLocator: locatorId,
  objectId: locatorId.optional(), parentBlockId: locatorId.optional(),
  textSpan: z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict()
    .refine(span => span.end > span.start).optional(),
  locations: z.array(pageLocationSchema)
}).strict();
const statementText = z.string().min(1).max(32_000), statementBase = { id, text: statementText };
const independentStatementSchema = z.discriminatedUnion('kind', [
  z.object({ ...statementBase, kind: z.literal('quote'), evidenceId: id, sourceLocator: locatorSchema,
    start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict(),
  z.object({ ...statementBase, kind: z.literal('table_value'), evidenceId: id, objectId: id, cellId: id }).strict(),
  z.object({ ...statementBase, kind: z.literal('equation'), evidenceId: id, objectId: id }).strict(),
  z.object({ ...statementBase, kind: z.literal('claim'), evidenceIds: z.array(id).max(50) }).strict(),
  z.object({ ...statementBase, kind: z.literal('inference'), evidenceIds: z.array(id).max(50) }).strict(),
  z.object({ ...statementBase, kind: z.literal('comparison'), evidenceIds: z.array(id).min(2).max(50) }).strict()
]);
const sourceStatement = z.object({ id, kind: z.literal('quote'), sourceId: id,
  selection: z.literal('source') }).strict();
const excerptStatement = sourceStatement.omit({ selection: true }).extend({ text: statementText });
const contextSelectionSchema = z.object({
  searchId: z.string().min(1), candidateIds: z.array(z.string().min(1)).max(100).default([]),
  budget: independentScientificContextBudgetSchema.default(independentScientificContextBudgetSchema.parse({}))
}).strict();
const evidenceSelectionSchema = z.object({
  searchId: z.string().min(1), contextId: z.string().min(1),
  statements: z.array(z.union([sourceStatement, excerptStatement, independentStatementSchema])).max(100)
}).strict();
const searchSelectionSchema = z.object({
  query: z.string().trim().min(1).max(4000), documentIds: z.array(id).max(1000).default([]),
  embeddingConfigId: id.nullable().default(null), rerank: z.enum(['none', 'semantic']).default('semantic'),
  limit: z.number().int().min(1).max(100).default(20),
  candidateLimit: z.number().int().min(1).max(200).default(100)
}).strict().refine(value => value.candidateLimit >= value.limit
  && new Set(value.documentIds).size === value.documentIds.length);
export function createScientificVerificationBindings() {
  return { searches: new Map(), contexts: new Map() };
}
function retainHandle(map, key, value, maximum) {
  map.delete(key); map.set(key, value);
  while (map.size > maximum) map.delete(map.keys().next().value);
}
function sourceHandle(contextId, evidenceId, text, locator) {
  return `scientific-source:${digestJson([contextId, evidenceId, text, locator])}`;
}
export function scientificQueryView(result, contract = scientificApplicationContract) {
  const rounds = result.rounds.map(round => ({
    searchId: `scientific-search:${digestJson(round)}`, plan: round.plan, snapshotId: round.snapshot.id,
    generationCount: round.snapshot.generations.length, channels: round.channels,
    candidates: round.candidates.map(candidate => ({ id: candidate.id, paperId: candidate.paperId,
      objectId: candidate.objectId, objectType: candidate.objectType, title: candidate.title })),
    hits: round.hits.map(candidate => ({ id: candidate.id, paperId: candidate.paperId,
      objectId: candidate.objectId, objectType: candidate.objectType, title: candidate.title,
      preview: candidate.content.slice(0, 400), contentChars: candidate.content.length }))
  }));
  return { ...rounds[0], rounds, retrievalReceiptId: result.retrievalReceiptId,
    sourceRefs: result.sourceRefs, degradation: result.degradation, stopReason: result.stopReason,
    legacyHits: [], supportStatus: 'requires_validation', nextStep: toolNamesForScientificContract(contract)['research.knowledge.scientificContext'] };
}
export function scientificContextView(result) {
  return { contextId: result.id, ...result, evidence: result.evidence.map(evidence => ({
    ...evidence, hits: evidence.hits.map(hit => ({ ...hit, sources: hit.sources.map(source => ({
      ...source, sourceId: sourceHandle(result.id, evidence.id, source.text, source.locator)
    })) })), passages: evidence.passages.map(passage => ({ ...passage,
      sourceId: sourceHandle(result.id, evidence.id, passage.text, passage.sourceLocator) }))
  })), supportStatus: 'requires_validation', nextStep: scientificToolNames['research.knowledge.scientificEvidence'] };
}
export function scientificContextProjection(result, contract = scientificApplicationContract) {
  const data = scientificContextView(result);
  return contract === historicalScientificApplicationContract ? data : { view: 'scientific', data };
}
function rememberScientificResult(bindings, name, request, result) {
  if (name === 'research.knowledge.scientificQuery') {
    for (const round of result.rounds) retainHandle(bindings.searches, `scientific-search:${digestJson(round)}`, round, 8);
  } else if (name === 'research.knowledge.scientificContext') {
    const sources = new Map();
    for (const evidence of result.evidence) for (const source of [
      ...evidence.hits.flatMap(hit => hit.sources),
      ...evidence.passages.map(passage => ({ text: passage.text, locator: passage.sourceLocator }))
    ]) {
      sources.set(sourceHandle(result.id, evidence.id, source.text, source.locator),
        { evidenceId: evidence.id, text: source.text, sourceLocator: source.locator });
    }
    retainHandle(bindings.contexts, result.id,
      { searchId: `scientific-search:${digestJson(request.search)}`, context: result, sources }, 16);
  }
}
/** Resolve only handles retained from prior verified native results. */
export function normalizeScientificModelRequest(name, raw, projectId, bindings, contract = scientificApplicationContract) {
  if (name === 'research.knowledge.scientificQuery') return { ...searchSelectionSchema.parse(raw), projectId };
  if (name === 'research.knowledge.scientificContext') {
    const args = (contract === historicalScientificApplicationContract ? contextSelectionSchema
      : contextSelectionSchema.extend({ view: z.literal('scientific') })).parse(raw);
    const search = bindings.searches.get(args.searchId);
    requireEvidence(search && search.plan.scope.projectId === projectId, 'scientific_model_search_handle_missing');
    requireEvidence(new Set(args.candidateIds).size === args.candidateIds.length, 'scientific_model_candidate_ids_duplicate');
    return { search, candidateIds: args.candidateIds, budget: args.budget };
  }
  requireEvidence(name === 'research.knowledge.scientificEvidence', 'scientific_model_capability_invalid');
  const args = evidenceSelectionSchema.parse(raw), search = bindings.searches.get(args.searchId);
  const saved = bindings.contexts.get(args.contextId);
  requireEvidence(search && saved && saved.searchId === args.searchId
    && saved.context.projectId === projectId && search.plan.scope.projectId === projectId,
  'scientific_model_context_handle_missing');
  requireEvidence(new Set(args.statements.map(statement => statement.id)).size === args.statements.length,
    'scientific_model_statement_ids_duplicate');
  const statements = args.statements.map(statement => {
    if (!Object.hasOwn(statement, 'sourceId')) return statement;
    const source = saved.sources.get(statement.sourceId);
    requireEvidence(source, 'scientific_model_source_handle_missing');
    const text = Object.hasOwn(statement, 'selection') ? source.text : statement.text, start = source.text.indexOf(text);
    requireEvidence(start >= 0 && source.text.indexOf(text, start + 1) < 0, 'scientific_model_quote_missing_or_ambiguous');
    return { id: statement.id, kind: 'quote', evidenceId: source.evidenceId, text,
      sourceLocator: source.sourceLocator, start, end: start + text.length };
  });
  return { search, context: saved.context, statements };
}
export function scientificEvidenceView(result, args, request) {
  const resolvedQuotes = args.statements.flatMap((statement, index) => {
    if (!Object.hasOwn(statement, 'sourceId')) return [];
    const resolved = request.statements[index];
    return [{ statementId: statement.id, sourceId: statement.sourceId, evidenceId: resolved.evidenceId,
      text: resolved.text, sourceLocator: resolved.sourceLocator, start: resolved.start, end: resolved.end }];
  });
  return resolvedQuotes.length ? { ...result, resolvedQuotes } : result;
}

function originalCandidateObject(paper, chunk) {
  const { ir } = paper;
  if (chunk.chunkType === 'table' || chunk.chunkType === 'table_row_group') {
    const table = ir.tables.find(value => value.id === chunk.objectId);
    const included = new Set(chunk.sources.filter(source => ['header', 'cell'].includes(source.field))
      .map(source => source.locator.objectId));
    return { kind: 'table', number: table.data.tableNumber ?? table.visual?.objectNumber ?? null,
      caption: table.data.caption, rows: chunk.selection.rows ?? table.data.rows.map(row => row.index),
      columns: table.data.columns.map(({ index, header, unit }) => ({ index, header, unit })),
      cells: table.cells.filter(cell => included.has(cell.id)).map(cell => {
        const original = table.data.rows[cell.row].cells.find(value => value.id === cell.originalId);
        requireEvidence(original, 'scientific_candidate_cell_missing');
        return { id: cell.id, originalId: cell.originalId, row: cell.row, column: cell.column, text: cell.text,
          header: original.header, rowSpan: original.rowSpan, colSpan: original.colSpan, sourceLocator: cell.sourceLocator };
      }), footnotes: table.data.footnotes };
  }
  if (chunk.chunkType === 'equation') return { kind: 'equation', data: ir.equations.find(value => value.id === chunk.objectId).data };
  if (chunk.chunkType === 'figure') return { kind: 'figure', data: ir.figures.find(value => value.id === chunk.objectId).data };
  if (chunk.chunkType === 'algorithm') return { kind: 'algorithm',
    stepIds: chunk.selection.steps ?? ir.algorithms.find(value => value.id === chunk.objectId).steps.map(step => step.id) };
  return { kind: 'text' };
}
export function verifyScientificCandidate(candidate, state) {
  const paper = state.papers.find(value => value.generation.id === candidate.generationId);
  requireEvidence(paper, 'scientific_candidate_generation_missing');
  let expected;
  if (candidate.chunkId === null) {
    requireEvidence(candidate.objectType === 'metadata', 'scientific_citation_snapshot_unsupported');
    const objectId = `metadata:${paper.ir.identity.paperId}`, content = JSON.stringify(paper.ir.metadata);
    expected = { id: `scientific-candidate:${digestJson([paper.generation.id, objectId])}`,
      generationId: paper.generation.id, documentId: paper.ir.identity.documentId, paperId: paper.ir.identity.paperId,
      objectId, chunkId: null, objectType: 'metadata', selection: null,
      title: paper.ir.metadata.title ?? paper.ir.identity.paperId, sectionPath: [], semanticRoles: [],
      content, contentHash: sha256(content), sourceLocator: null, sources: [], relationIds: [],
      object: { kind: 'metadata', metadata: paper.ir.metadata } };
  } else {
    const chunk = paper.chunks.find(value => value.id === candidate.chunkId && value.retrieval);
    requireEvidence(chunk, 'scientific_candidate_chunk_missing');
    expected = { id: `scientific-candidate:${digestJson([paper.generation.id, chunk.id])}`,
      generationId: paper.generation.id, documentId: chunk.documentId, paperId: chunk.paperId,
      objectId: chunk.objectId, chunkId: chunk.id, objectType: chunk.chunkType, selection: chunk.selection,
      title: paper.ir.metadata.title ?? paper.ir.identity.paperId, sectionPath: chunk.sectionPath,
      semanticRoles: chunk.semantic.roles.map(role => role.role), content: chunk.content, contentHash: chunk.contentHash,
      sourceLocator: chunk.sourceLocator, sources: chunk.sources, relationIds: chunk.relationIds,
      object: originalCandidateObject(paper, chunk) };
  }
  requireEvidence(equal(without(candidate, ['signals', 'score']), expected), 'scientific_candidate_source_projection_changed');
  requireEvidence(Array.isArray(candidate.signals) && candidate.signals.length > 0
    && candidate.signals.every(signal => Number.isSafeInteger(signal.rank) && signal.rank > 0
      && Number.isFinite(signal.score) && ['text', 'metadata', 'table', 'equation', 'figure'].includes(signal.channel)
      && ['fts', 'dense', 'exact', 'lexical', 'snapshot'].includes(signal.method))
    && new Set(candidate.signals.map(signal => `${signal.channel}:${signal.method}`)).size === candidate.signals.length
    && Number.isFinite(candidate.score)
    && Math.abs(candidate.score - candidate.signals.reduce((score, signal) => score + 1 / (60 + signal.rank), 0)) < 1e-12,
  'scientific_candidate_fusion_invalid');
  return paper;
}
function independentSourceRef(candidate, paper) {
  if (candidate.chunkId === null) return null;
  const objectType = ['paragraph', 'caption'].includes(candidate.objectType) ? 'block'
    : candidate.objectType === 'table_row_group' ? 'table' : candidate.objectType;
  return { ...paper.ir.identity, paperIrHash: paper.source.paperIR.sha256, generationId: paper.generation.id,
    objectId: candidate.objectId, objectType, locator: candidate.sourceLocator };
}
export function verifyScientificSearchRound(round, state, research) {
  requireEvidence(round?.version === 'roc-scientific-search/1' && round.plan?.version === 'roc-scientific-query-plan/1',
    'scientific_search_version_invalid');
  const plan = round.plan;
  requireEvidence(plan.scope.projectId === research.projectId && plan.scope.selection !== 'none'
    && plan.scope.documentIds.length > 0 && new Set(plan.scope.documentIds).size === plan.scope.documentIds.length
    && plan.scope.documentIds.every(documentId => research.documentIds.includes(documentId))
    && equal(plan.scope.paperIds, plan.scope.documentIds.map(documentId =>
      state.papers.find(paper => paper.source.documentId === documentId)?.source.libraryItemId)),
  'scientific_search_scope_changed');
  requireEvidence(plan.observation.calls === 0 && plan.observation.providerId === null && plan.observation.modelId === null
    && ['not_needed', 'unavailable', 'budget_exceeded'].includes(plan.observation.supplement),
  'scientific_search_planner_contract_changed');
  const generations = state.papers.filter(paper => plan.scope.documentIds.includes(paper.source.documentId)
    && (!plan.filters.years.length || plan.filters.years.includes(paper.ir.metadata.year))).map(paper => paper.receipt);
  requireEvidence(equal([...round.snapshot.generations].sort((left, right) => left.generationId.localeCompare(right.generationId)),
    generations.sort((left, right) => left.generationId.localeCompare(right.generationId)))
    && round.snapshot.id === digestJson(round.snapshot.generations), 'scientific_search_generation_receipt_changed');
  requireEvidence(round.ranking.method === 'rrf' && round.ranking.k === 60
    && round.ranking.fusionVersion === 'roc-scientific-fusion/1'
    && equal(round.ranking.reranker, { status: 'not_requested', model: null, configHash: null, elapsedMs: 0 })
    && round.ranking.rerank === null, 'scientific_search_reranker_contract_changed');
  requireEvidence(new Set(round.candidates.map(candidate => candidate.id)).size === round.candidates.length
    && new Set(round.hits.map(candidate => candidate.id)).size === round.hits.length
    && round.candidates.length <= plan.maxCandidates, 'scientific_search_candidate_budget_invalid');
  for (const candidate of round.candidates) {
    verifyScientificCandidate(candidate, state);
    requireEvidence(round.snapshot.generations.some(receipt => receipt.generationId === candidate.generationId)
      && candidate.signals.every(signal => plan.retrievalChannels.includes(signal.channel)),
    'scientific_search_candidate_scope_invalid');
  }
  requireEvidence(round.hits.every(hit => round.candidates.some(candidate => equal(candidate, hit))),
    'scientific_search_hit_changed');
  requireEvidence(equal(round.channels.map(channel => channel.channel), plan.retrievalChannels)
    && round.channels.every(channel => Number.isSafeInteger(channel.limit) && channel.limit > 0
      && Number.isSafeInteger(channel.returned) && channel.returned >= 0 && channel.returned <= channel.limit
      && ['ok', 'empty', 'degraded'].includes(channel.status)
      && Array.isArray(channel.degradation) && channel.degradation.every(value => typeof value === 'string')
      && Number.isFinite(channel.elapsedMs) && channel.elapsedMs >= 0), 'scientific_search_channels_invalid');
}
export function verifyScientificQueryResult(value, state, request, research) {
  onlyKeys(value, ['version', 'query', 'projectId', 'intent', 'searchSnapshotId', 'retrievalReceiptId', 'hits',
    'sourceRefs', 'sourceTargets', 'rounds', 'legacy', 'degradation', 'stopReason', 'elapsedMs'], 'scientific_query_fields_invalid');
  requireEvidence(value.version === 'roc-scientific-query/1' && value.query === request.query
    && value.projectId === research.projectId && value.legacy === null && equal(value.sourceTargets, [])
    && Array.isArray(value.rounds) && value.rounds.length > 0 && value.rounds.length <= 3
    && Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0
    && ['complete', 'no_gain', 'round_budget', 'candidate_budget', 'time_budget'].includes(value.stopReason),
  'scientific_query_contract_changed');
  for (const round of value.rounds) verifyScientificSearchRound(round, state, research);
  requireEvidence(value.rounds[0].plan.query === request.query
    && value.rounds.every(round => round.hits.length <= request.limit)
    && equal(value.intent, [...new Set(value.rounds.flatMap(round => round.plan.intents))])
    && value.searchSnapshotId === digestJson(value.rounds.map(round => round.snapshot.id)), 'scientific_query_plan_binding_invalid');
  const selected = [], seen = new Set();
  for (let index = 0; index < request.limit && selected.length < request.limit; index++) for (const round of value.rounds) {
    const hit = round.hits[index];
    if (hit && !seen.has(hit.id) && selected.length < request.limit) { seen.add(hit.id); selected.push(hit); }
  }
  requireEvidence(equal(value.hits, selected), 'scientific_query_round_selection_invalid');
  const refs = new Map();
  for (const round of value.rounds) for (const candidate of round.hits) {
    if (!value.hits.some(hit => hit.generationId === candidate.generationId && hit.objectId === candidate.objectId)) continue;
    const ref = independentSourceRef(candidate, state.papers.find(paper => paper.generation.id === candidate.generationId));
    if (ref) refs.set(digestJson(ref), ref);
  }
  requireEvidence(equal(value.sourceRefs, [...refs.values()]), 'scientific_query_source_refs_changed');
  const basis = { sourceTargets: [], query: request.query, projectId: research.projectId, rounds: value.rounds,
    legacy: null, hits: value.hits, sourceRefs: value.sourceRefs };
  requireEvidence(value.retrievalReceiptId === `scientific-query:${digestJson(basis)}`, 'scientific_query_receipt_id_invalid');
}

function mergedContextObject(candidates) {
  const first = candidates[0].object;
  if (first.kind === 'algorithm') return { ...first,
    stepIds: [...new Set(candidates.flatMap(candidate => candidate.object.stepIds))] };
  if (first.kind !== 'table') return first;
  return { ...first, rows: [...new Set(candidates.flatMap(candidate => candidate.object.rows))].sort((a, b) => a - b),
    cells: [...new Map(candidates.flatMap(candidate => candidate.object.cells).map(cell => [cell.id, cell])).values()]
      .sort((a, b) => a.row - b.row || a.column - b.column || a.id.localeCompare(b.id)) };
}
function verifyContextImage(image, evidence, paper, libraryRoot, budget) {
  requireEvidence(evidence.object.kind === 'figure' && image.storage === 'library', 'scientific_context_image_scope_invalid');
  const figure = paper.ir.figures.find(value => value.id === evidence.objectId);
  const asset = paper.parseData.content.assets.find(value => value.id === figure?.data.assetId);
  const path = asset && paper.parseData.files[asset.id];
  requireEvidence(asset && path && image.assetId === asset.id
    && image.path === `${paper.parseData.outputPath}/${path}`, 'scientific_context_image_owner_changed');
  const bytes = bytesAt(libraryRoot, image.path), signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  requireEvidence(bytes.length >= 33 && bytes.subarray(0, 8).equals(signature)
    && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR'
    && bytes.length === asset.size && image.size === bytes.length
    && sha256(bytes) === asset.sha256 && image.sha256 === asset.sha256
    && image.width === bytes.readUInt32BE(16) && image.height === bytes.readUInt32BE(20)
    && image.width > 0 && image.height > 0 && image.width <= budget.maxImageDimension && image.height <= budget.maxImageDimension
    && equal(image.sourceLocator, figure.sourceLocator), 'scientific_context_image_bytes_changed');
}
export function verifyScientificContextResult(value, state, request, research) {
  onlyKeys(value, ['version', 'id', 'snapshotId', 'projectId', 'query', 'selectedCandidateIds', 'budget',
    'evidence', 'usage', 'omissions', 'requestedConditions', 'comparisonStatus'], 'scientific_context_fields_invalid');
  verifyScientificSearchRound(request.search, state, research);
  const selectedIds = request.candidateIds.length ? request.candidateIds : request.search.hits.map(candidate => candidate.id);
  const budget = { ...request.budget, maxTokens: Math.min(request.budget.maxTokens, request.search.plan.maxContextTokens) };
  requireEvidence(value.version === 'roc-scientific-context/1' && value.id === digestJson(without(value, ['id']))
    && value.projectId === research.projectId && value.snapshotId === request.search.snapshot.id
    && value.query === request.search.plan.query && equal(value.budget, budget)
    && equal(value.selectedCandidateIds, selectedIds)
    && equal(value.requestedConditions, { datasets: request.search.plan.filters.datasets,
      metrics: request.search.plan.filters.metrics, splits: [] })
    && value.comparisonStatus === 'requires_validation', 'scientific_context_identity_or_budget_changed');
  const selected = selectedIds.map(candidateId => {
    const candidate = request.search.candidates.find(item => item.id === candidateId);
    requireEvidence(candidate, 'scientific_context_selected_candidate_missing'); return candidate;
  });
  const groups = new Map();
  for (const candidate of selected.filter(candidate => candidate.chunkId !== null)) {
    const key = digestJson([candidate.generationId, candidate.objectId]);
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  const used = new Set(), perPaper = new Map();
  let paragraphs = 0, images = 0;
  for (const evidence of value.evidence) {
    onlyKeys(evidence, ['id', 'candidateIds', 'generationId', 'documentId', 'paperId', 'objectId', 'objectType',
      'title', 'sectionPath', 'hits', 'object', 'passages', 'image'], 'scientific_context_evidence_fields_invalid');
    const key = digestJson([evidence.generationId, evidence.objectId]), candidates = groups.get(key);
    requireEvidence(candidates && !used.has(key), 'scientific_context_group_missing_or_duplicate'); used.add(key);
    const first = candidates[0], paper = state.papers.find(item => item.generation.id === first.generationId);
    const expected = { candidateIds: candidates.map(candidate => candidate.id), generationId: first.generationId,
      documentId: first.documentId, paperId: first.paperId, objectId: first.objectId, objectType: first.objectType,
      title: first.title, sectionPath: first.sectionPath,
      hits: candidates.map(candidate => ({ chunkId: candidate.chunkId, selection: candidate.selection,
        content: candidate.content, sources: candidate.sources })), object: mergedContextObject(candidates) };
    requireEvidence(equal(without(evidence, ['id', 'passages', 'image']), expected)
      && evidence.id === `scientific-evidence:${digestJson(without(evidence, ['id']))}`,
    'scientific_context_original_object_changed');
    const seen = new Set(evidence.hits.flatMap(hit => hit.sources).map(source => digestJson([source.text, source.locator])));
    for (const passage of evidence.passages) {
      const passageKey = digestJson([passage.text, passage.sourceLocator]);
      requireEvidence(['parent', 'adjacent', 'section_heading', 'experimental_setup', 'explanation',
        'symbol_definition', 'caption', 'reference'].includes(passage.role) && !seen.has(passageKey)
        && passage.text.length > 0 && scientificSourceTextMatches(paper.ir, passage.text, passage.sourceLocator),
      'scientific_context_original_passage_changed');
      seen.add(passageKey);
    }
    paragraphs += (['text', 'algorithm'].includes(evidence.object.kind) ? evidence.hits.length : 0) + evidence.passages.length;
    if (evidence.image !== null) { verifyContextImage(evidence.image, evidence, paper, research.libraryRoot, budget); images++; }
    perPaper.set(evidence.paperId, (perPaper.get(evidence.paperId) ?? 0) + 1);
  }
  const omissionReasons = new Set(['metadata_or_citation_requires_document_evidence', 'object_budget_exceeded',
    'paper_evidence_budget_exceeded', 'paragraph_budget_exceeded', 'token_budget_exceeded',
    'image_budget_exceeded', 'image_reader_unavailable', 'figure_asset_unavailable', 'image_dimension_budget_exceeded']);
  requireEvidence(Array.isArray(value.omissions) && value.omissions.every(omission =>
    omissionReasons.has(omission.reason) && omission.candidateIds.length > 0
      && omission.candidateIds.every(candidateId => selectedIds.includes(candidateId))),
  'scientific_context_omission_invalid');
  requireEvidence(selected.every(candidate => value.evidence.some(evidence => evidence.candidateIds.includes(candidate.id))
    || value.omissions.some(omission => omission.candidateIds.includes(candidate.id))), 'scientific_context_selection_unaccounted');
  const usage = { objects: value.evidence.length, paragraphs, tokens: tokenCount(JSON.stringify(value.evidence)), images };
  requireEvidence(equal(value.usage, usage) && usage.objects <= budget.maxObjects && usage.paragraphs <= budget.maxParagraphs
    && usage.tokens <= budget.maxTokens && usage.images <= budget.maxImages
    && [...perPaper.values()].every(count => count <= budget.maxEvidencePerPaper), 'scientific_context_usage_invalid');
}

/** Exact source correspondence only; free claims/comparisons never become facts. */
export function verifyScientificStatements(request) {
  const byId = new Map(request.context.evidence.map(evidence => [evidence.id, evidence]));
  const parsed = z.array(independentStatementSchema).max(100).parse(request.statements);
  requireEvidence(new Set(parsed.map(statement => statement.id)).size === parsed.length,
    'scientific_model_statement_ids_duplicate');
  const statements = parsed.map(statement => {
    const evidenceIds = Object.hasOwn(statement, 'evidenceId') ? [statement.evidenceId] : statement.evidenceIds;
    const result = { statementId: statement.id, kind: statement.kind, text: statement.text, evidenceIds,
      sourceStatus: 'valid', supportStatus: 'insufficient_evidence', reasons: [] };
    if (!evidenceIds.length || evidenceIds.some(evidenceId => !byId.has(evidenceId))) return {
      ...result, sourceStatus: 'missing', reasons: ['statement_evidence_missing'] };
    if (statement.kind === 'inference') return { ...result, supportStatus: 'inference', reasons: ['explicit_inference'] };
    if (statement.kind === 'claim') return { ...result, reasons: ['semantic_support_not_proven'] };
    if (statement.kind === 'comparison') return { ...result,
      reasons: ['comparison_dataset_version_split_metric_unit_conditions_unvalidated'] };
    const evidence = byId.get(statement.evidenceId);
    if (statement.kind === 'quote') {
      const source = [...evidence.hits.flatMap(hit => hit.sources), ...evidence.passages.map(passage =>
        ({ text: passage.text, locator: passage.sourceLocator }))].find(source => equal(source.locator, statement.sourceLocator));
      if (!source || statement.start < 0 || statement.start >= statement.end || statement.end > source.text.length
        || source.text.slice(statement.start, statement.end) !== statement.text) return {
        ...result, sourceStatus: 'mismatch', reasons: ['quote_source_span_mismatch'] };
    } else if (statement.kind === 'table_value') {
      const cell = evidence.object.kind === 'table' ? evidence.object.cells.find(value => value.id === statement.cellId) : null;
      if (evidence.objectId !== statement.objectId || !cell || cell.text !== statement.text) return {
        ...result, sourceStatus: 'mismatch', reasons: ['table_object_cell_value_mismatch'] };
    } else if (statement.kind !== 'equation' || evidence.object.kind !== 'equation'
      || evidence.objectId !== statement.objectId || evidence.object.data.rawLatex !== statement.text) return {
      ...result, sourceStatus: 'mismatch', reasons: ['equation_object_value_mismatch'] };
    return { ...result, supportStatus: 'supported' };
  });
  const answerStatus = statements.length && statements.every(statement => statement.supportStatus === 'supported') ? 'supported'
    : statements.length && statements.every(statement => statement.supportStatus !== 'insufficient_evidence')
      ? 'inference' : 'insufficient_evidence';
  const body = { version: 'roc-scientific-evidence/1', projectId: request.context.projectId,
    snapshotId: request.search.snapshot.id, contextId: request.context.id, sourceStatus: 'valid',
    statements, answerStatus, canAnswerAsFacts: answerStatus === 'supported' };
  return { version: body.version, id: digestJson(body), ...without(body, ['version']) };
}
export function verifyScientificEvidenceResult(value, state, request, research) {
  verifyScientificContextResult(request.context, state, { search: request.search,
    candidateIds: request.context.selectedCandidateIds, budget: request.context.budget }, research);
  requireEvidence(equal(value, verifyScientificStatements(request)), 'scientific_statement_validation_changed');
}
/**
 * A dynamic report is checked against verified native quotes and the actual
 * write receipt. Its text is never installed as hidden task ground truth.
 */
export function verifyScientificReport({ check: rawCheck, output, artifactBytes, research, calls }) {
  const check = scientificReportCheckSchema.parse(rawCheck), citations = [];
  const contract = check.contract === scientificApplicationContract.hash
    ? scientificApplicationContract : historicalScientificApplicationContract;
  const names = toolNamesForScientificContract(contract);
  requireEvidence(research?.kind === scientificResearchKind && Array.isArray(research.validatedQuotes)
    && Array.isArray(research.observations) && Array.isArray(calls)
    && research.contractHash === check.contract, 'scientific_report_verified_evidence_required');
  requireEvidence(equal(check.documentIds, research.documentIds), 'scientific_report_document_scope_changed');
  const items = plainObject(output) && Array.isArray(output.citations) ? output.citations : [];
  const citationKeys = ['statementId', 'sourceId', 'evidenceId', 'quote', 'sourceLocator', 'start', 'end'];
  const used = new Set();
  for (const item of items) {
    const quote = plainObject(item) ? research.validatedQuotes.find(value => value.sourceId === item.sourceId
      && value.statementId === item.statementId && check.documentIds.includes(value.sourceLocator.documentId)) : null;
    const mapped = Boolean(quote), stale = Boolean(quote && plainObject(item.sourceLocator)
      && ['parseId', 'parseHash', 'sourceHash', 'parserFingerprint'].some(key =>
        item.sourceLocator[key] !== quote.sourceLocator[key]));
    const validationIndex = quote ? calls.findIndex(call => call.id === quote.providedBy
      && call.name === names['research.knowledge.scientificEvidence'] && call.status === 'success') : -1;
    const validation = quote && research.observations.find(observation =>
      observation.name === 'research.knowledge.scientificEvidence' && observation.status === 'completed'
      && observation.toolCallId === quote.providedBy && observation.fullModelDelivery === true);
    const context = quote && research.observations.find(observation =>
      observation.name === 'research.knowledge.scientificContext' && observation.status === 'completed'
      && observation.result?.id === quote.contextId && observation.fullModelDelivery === true);
    const contextIndex = context ? calls.findIndex(call => call.id === context.toolCallId
      && call.name === names['research.knowledge.scientificContext'] && call.status === 'success'
      && (contract === historicalScientificApplicationContract || call.args?.view === 'scientific')) : -1;
    const expected = quote ? { statementId: quote.statementId, sourceId: quote.sourceId, evidenceId: quote.evidenceId,
      quote: quote.text, sourceLocator: quote.sourceLocator, start: quote.start, end: quote.end } : null;
    const identity = expected ? hash(expected) : null;
    const valid = mapped && !stale && quote.modelVisible === true && Boolean(validation) && contextIndex >= 0
      && validationIndex > contextIndex && Number.isSafeInteger(context.deliveredAt)
      && Number.isSafeInteger(calls[validationIndex].requestIndex)
      && context.deliveredAt <= calls[validationIndex].requestIndex + 1
      && Number.isSafeInteger(validation.deliveredAt) && equal(Object.keys(item).sort(), citationKeys.sort())
      && equal(item, expected) && !used.has(identity);
    if (valid) used.add(identity);
    citations.push({ item, mapped, valid, stale, validationIndex,
      deliveredAt: validation?.deliveredAt ?? null });
  }
  const unique = [...items].sort((left, right) => String(left?.sourceId).localeCompare(String(right?.sourceId))
    || String(left?.quote).localeCompare(String(right?.quote)));
  const validCitations = items.length >= check.minQuotes && citations.every(citation => citation.valid)
    && equal(items, unique) && check.documentIds.every(documentId =>
      items.some(item => item.sourceLocator?.documentId === documentId));
  const answer = items.map(item => item?.quote ?? '').join(' ');
  const outputValid = plainObject(output)
    && equal(Object.keys(output).sort(), ['artifact', 'engineeringOnly', 'quality', 'answer', 'citations'].sort())
    && output.artifact === check.path && output.engineeringOnly === true && output.quality === 'unreviewed'
    && output.answer === answer && validCitations;
  const report = `# ${check.title}\n\nEngineering source correspondence. Scientific quality: unreviewed.\n\n`
    + items.map(item => `[${item?.sourceId}] ${item?.quote}`).join('\n\n') + '\n';
  const raw = Buffer.isBuffer(artifactBytes) ? artifactBytes : null;
  const writeIndex = calls.findIndex(call => call.name === 'write_file' && call.status === 'success'
    && call.effect?.status === 'succeeded' && call.args?.file_path === `/workspace/${check.path}`
    && call.args.content === report && citations.every(citation => citation.validationIndex >= 0
      && calls.indexOf(call) > citation.validationIndex && Number.isSafeInteger(citation.deliveredAt)
      && Number.isSafeInteger(call.requestIndex) && call.requestIndex + 1 >= citation.deliveredAt));
  const artifactValid = outputValid && raw !== null && raw.equals(Buffer.from(report)) && writeIndex >= 0;
  return { passed: outputValid && artifactValid, artifactValid, citationsValid: validCitations, citations,
    observed: { quotes: citations.filter(citation => citation.valid).length, requiredQuotes: check.minQuotes,
      reportSha256: raw === null ? null : sha256(raw), writeObserved: writeIndex >= 0,
      scientificQuality: 'unreviewed', qualityBaselineEligible: false } };
}
function linesAt(directory, path) {
  const text = bytesAt(directory, path).toString('utf8');
  requireEvidence(text.endsWith('\n'), 'scientific_evidence_jsonl_incomplete');
  return text.trim() ? text.trimEnd().split('\n').map(JSON.parse) : [];
}
function toolText(value) {
  if (typeof value === 'string') return value;
  requireEvidence(Array.isArray(value) && value.every(block => block?.type === 'text' && typeof block.text === 'string'),
    'scientific_tool_message_content_invalid');
  return value.map(block => block.text).join('');
}
const serializedMessage = (value, name) => value?.lc === 1 && value.type === 'constructor'
  && equal(value.id, ['langchain_core', 'messages', name]) && plainObject(value.kwargs);
function readScientificCheckpointEvidence(directory) {
  const db = new Database(regular(join(directory, 'worker/agent.sqlite')), { readonly: true, fileMustExist: true });
  try {
    requireEvidence(db.pragma('integrity_check').every(row => Object.values(row)[0] === 'ok'), 'scientific_checkpoint_database_unhealthy');
    const checkpoints = db.prepare("SELECT checkpoint_id,checkpoint_blob FROM langgraph_checkpoints WHERE checkpoint_ns='' ORDER BY checkpoint_id").all()
      .map(row => ({ id: row.checkpoint_id, raw: JSON.parse(row.checkpoint_blob.toString('utf8')) }));
    requireEvidence(checkpoints.length > 0, 'scientific_checkpoint_missing');
    const artifacts = db.prepare('SELECT * FROM context_artifacts ORDER BY rowid').all();
    return { checkpoints, artifacts };
  } finally { db.close(); }
}
function modelEvidence(directory) {
  const transcript = linesAt(directory, 'transcript.jsonl'), responses = linesAt(directory, 'responses.jsonl');
  const requests = transcript.filter(row => row.type === 'request'), proposed = [];
  for (const response of responses.filter(row => row.purpose !== 'summary')) {
    requireEvidence(Number.isSafeInteger(response.request) && response.request > 0
      && response.responseHash === hash(response.body)
      && requests.some(request => request.index + 1 === response.request && request.requestHash === response.requestHash
        && request.requestHash === hash(request.body)), 'scientific_model_response_binding_invalid');
    for (const tool of response.body.choices[0].message.tool_calls ?? []) {
      requireEvidence(typeof tool.id === 'string' && tool.id && tool.type === 'function'
        && typeof tool.function?.name === 'string' && typeof tool.function.arguments === 'string'
        && !proposed.some(value => value.id === tool.id), 'scientific_model_proposal_invalid');
      proposed.push({ ...tool, requestNumber: response.request });
    }
  }
  return { transcript, requests, responses, proposed };
}
function rawArtifactReference(row) {
  return ['<roc_context_artifact>', `artifactId: ${row.id}`, `sha256: ${row.sha256}`,
    `originalChars: ${row.original_chars}`, `threadId: ${row.thread_id}`,
    `workspaceHash: ${row.workspace_hash ?? 'none'}`,
    `expiresAt: ${new Date(Date.parse(row.created_at) + 90 * 86400000).toISOString()}`,
    `source: ${row.tool_name ?? row.kind}:${row.tool_call_id ?? row.id}`,
    'retrievalHint: use read_context_artifact with artifactId, sha256, offset, and limit',
    'preview:', row.preview, '</roc_context_artifact>'].join('\n');
}
function projectedContent(text, view) {
  try { return equal(JSON.parse(text), view); } catch { return false; }
}
export function verifyScientificProjectionDelivery({ proposal, view, transport, checkpointEvidence }) {
  const expectedName = proposal.function.name;
  const delivered = transport.requests.flatMap(request => request.index + 1 > proposal.requestNumber
    ? request.body.messages.filter(message => message.role === 'tool' && message.tool_call_id === proposal.id)
      .map(message => ({ requestNumber: request.index + 1, text: toolText(message.content) })) : []);
  const persisted = checkpointEvidence.checkpoints.flatMap(checkpoint => (checkpoint.raw.channel_values?.messages ?? [])
    .filter(message => serializedMessage(message, 'ToolMessage') && message.kwargs.tool_call_id === proposal.id)
    .map(message => message.kwargs));
  requireEvidence(persisted.length > 0 && persisted.some(message => (message.name === undefined || message.name === expectedName)
    && message.status !== 'error' && projectedContent(toolText(message.content), view)), 'scientific_tool_checkpoint_projection_missing');
  requireEvidence(checkpointEvidence.checkpoints.some(checkpoint => (checkpoint.raw.channel_values?.messages ?? [])
    .some(message => serializedMessage(message, 'AIMessage') && message.kwargs.tool_calls?.some(call =>
      call.id === proposal.id && call.name === expectedName && equal(call.args, JSON.parse(proposal.function.arguments))))),
  'scientific_tool_proposal_checkpoint_missing');
  const artifacts = checkpointEvidence.artifacts.filter(row => row.kind === 'tool_result' && row.tool_call_id === proposal.id
    && row.tool_name === expectedName && row.sha256 === sha256(row.content)
    && row.original_chars === row.content.length && row.preview === row.content.slice(0, 2000)
    && projectedContent(row.content, view));
  const direct = delivered.filter(message => projectedContent(message.text, view));
  const references = delivered.filter(message => artifacts.some(row => message.text === rawArtifactReference(row)));
  requireEvidence(delivered.length > 0 && direct.length + references.length === delivered.length,
    'scientific_tool_wire_projection_changed');
  // A full read of an offloaded result may be split over multiple native reads.
  // Visibility begins when the last required slice actually reaches a model
  // request, rather than when an earlier preview or read proposal appears.
  const visibleRanges = [];
  for (const artifact of artifacts.filter(row => references.some(message => message.text === rawArtifactReference(row)))) {
    const referencedAt = Math.min(...references.filter(message => message.text === rawArtifactReference(artifact))
      .map(message => message.requestNumber));
    visibleRanges.push({ artifactId: artifact.id, start: 0, end: artifact.preview.length,
      text: artifact.preview, deliveredAt: referencedAt });
    for (const read of transport.proposed.filter(tool => tool.function.name === 'read_context_artifact')) {
      let args;
      try { args = JSON.parse(read.function.arguments); } catch { continue; }
      if (!plainObject(args)) continue;
      const offset = args.offset ?? 0, limit = args.limit ?? 4000;
      if (args.artifactId !== artifact.id || String(args.sha256).toLowerCase() !== artifact.sha256
        || read.requestNumber < referencedAt || !Number.isSafeInteger(offset) || offset < 0
        || offset > artifact.original_chars || !Number.isSafeInteger(limit) || limit <= 0 || limit > 12000) continue;
      const end = Math.min(artifact.original_chars, offset + limit), expected = {
        artifactId: artifact.id, sha256: artifact.sha256, kind: artifact.kind,
        expiresAt: new Date(Date.parse(artifact.created_at) + 90 * 86400000).toISOString(),
        originalChars: artifact.original_chars, offset, content: artifact.content.slice(offset, end),
        nextOffset: end >= artifact.original_chars ? null : end, complete: end >= artifact.original_chars
      };
      if (!checkpointEvidence.checkpoints.some(checkpoint => (checkpoint.raw.channel_values?.messages ?? [])
        .some(message => serializedMessage(message, 'AIMessage') && message.kwargs.tool_calls?.some(call =>
          call.id === read.id && call.name === read.function.name && equal(call.args, args))))) continue;
      const rawReads = checkpointEvidence.checkpoints.flatMap(checkpoint => (checkpoint.raw.channel_values?.messages ?? [])
        .filter(message => serializedMessage(message, 'ToolMessage') && message.kwargs.tool_call_id === read.id
          && (message.kwargs.name === undefined || message.kwargs.name === read.function.name)
          && message.kwargs.status !== 'error').map(message => {
          try { return JSON.parse(toolText(message.kwargs.content)); } catch { return null; }
        }).filter(Boolean));
      for (const raw of rawReads) {
        if (!equal(raw, expected)) continue;
        const observed = transport.requests.filter(request => request.index + 1 > read.requestNumber
          && request.body.messages.some(message => message.role === 'tool' && message.tool_call_id === read.id
            && projectedContent(toolText(message.content), raw)));
        if (observed.length) visibleRanges.push({ artifactId: artifact.id, start: offset, end,
          text: raw.content, deliveredAt: Math.min(...observed.map(request => request.index + 1)) });
      }
    }
  }
  const fullDeliveries = direct.map(message => message.requestNumber);
  for (const artifact of artifacts) {
    const ranges = visibleRanges.filter(range => range.artifactId === artifact.id);
    for (const deliveredAt of [...new Set(ranges.map(range => range.deliveredAt))].sort((a, b) => a - b)) {
      let covered = 0;
      for (const range of ranges.filter(range => range.deliveredAt <= deliveredAt).sort((a, b) => a.start - b.start)) {
        if (range.start > covered) break; covered = Math.max(covered, range.end);
      }
      if (covered >= artifact.content.length) { fullDeliveries.push(deliveredAt); break; }
    }
  }
  return { deliveredAt: fullDeliveries.length ? Math.min(...fullDeliveries) : null,
    fullModelDelivery: fullDeliveries.length > 0, visibleRanges };
}
function verifyHostRuntimeBytes(directory, input) {
  const root = 'scientific-research-runtime', identity = jsonAt(directory, `${root}/identity.json`);
  const metafile = jsonAt(directory, `${root}/metafile.json`);
  requireEvidence(equal(identity, input.codeIdentity) && identity.sourceHash === hash(identity.sourceHashes)
    && identity.bundleSha256 === sha256(bytesAt(directory, `${root}/host.mjs`))
    && identity.metafileHash === hash(metafile)
    && identity.packagesHash === sha256(bytesAt(directory, `${root}/package.json`))
    && identity.lockfileHash === sha256(bytesAt(directory, `${root}/pnpm-lock.yaml`))
    && equal(Object.keys(identity.sourceHashes).sort(), Object.keys(metafile.inputs).sort()),
  'scientific_host_code_identity_changed');
  for (const [path, expected] of Object.entries(identity.sourceHashes)) {
    scientificRelativePath(path);
    requireEvidence(sha256(bytesAt(directory, `${root}/code/${path}`)) === expected, 'scientific_host_source_bytes_changed');
  }
  return identity;
}
function verifyScientificTransport(directory, receipts, observations) {
  const transport = jsonAt(directory, 'scientific-research-transport.json'), used = new Set();
  requireEvidence(Array.isArray(transport), 'scientific_embedding_transport_missing');
  for (const [index, receipt] of transport.entries()) {
    const request = JSON.parse(receipt.requestJson), response = JSON.parse(receipt.responseJson);
    requireEvidence(receipt.sequence === index + 1 && receipt.requestHash === sha256(receipt.requestJson)
      && receipt.responseHash === sha256(receipt.responseJson) && receipt.status === 200
      && Number.isFinite(receipt.elapsedMs) && receipt.elapsedMs >= 0
      && request.model === 'sha256-vector4/1' && request.encoding_format === 'float'
      && Array.isArray(request.input) && request.input.length > 0 && request.input.every(text => typeof text === 'string')
      && equal(response, { data: request.input.map((text, ordinal) => {
        const bytes = Buffer.from(sha256(text), 'hex');
        return { index: ordinal, embedding: [1, 1 + bytes[0] / 255, 1 + bytes[1] / 255, 1 + bytes[2] / 255] };
      }) }), 'scientific_embedding_transport_changed');
  }
  for (const receipt of receipts) {
    requireEvidence(Array.isArray(receipt.transportSequences) && receipt.transportSequences.every(sequence =>
      Number.isSafeInteger(sequence) && sequence > 0 && sequence <= transport.length && !used.has(sequence)),
    'scientific_embedding_attempt_binding_invalid');
    receipt.transportSequences.forEach(sequence => used.add(sequence));
    if (receipt.status !== 'completed') continue;
    const observed = observations.find(observation => observation.toolCallId === receipt.toolCallId);
    const queries = receipt.name === 'research.knowledge.scientificQuery'
      ? observed.result.rounds.filter(round => round.plan.retrievalChannels.includes('text') && round.snapshot.generations.length)
        .map(round => round.plan.query) : [];
    requireEvidence(equal(receipt.transportSequences.map(sequence => JSON.parse(transport[sequence - 1].requestJson).input),
      queries.map(query => [query])), 'scientific_embedding_query_binding_invalid');
  }
  requireEvidence(used.size === transport.length, 'scientific_embedding_unbound_transport');
  return { requests: transport.length, receiptsHash: hash(transport), provider: 'controlled-offline', scientificQuality: 'unreviewed' };
}

/** Recovery reads these saved bytes only; it never invokes a model or production capability. */
export function verifyScientificApplication({ directory, research }) {
  const report = { schemaVersion: 1, contract: scientificApplicationContract, status: 'invalid', checks: [],
    scientificQuality: 'unreviewed', qualityBaselineEligible: false };
  const check = (id, observed) => report.checks.push({ id, passed: true, ...(observed === undefined ? {} : { observed }) });
  try {
    const assets = validateScientificResearchAssets({ kind: research.kind, snapshot: research.snapshot,
      documentIds: research.documentIds, configuration: research.configuration }, { verifyFiles: false });
    const snapshot = assets.snapshot, input = jsonAt(directory, 'scientific-research-input.json');
    const contract = input.contract === scientificToolContract ? scientificApplicationContract
      : input.contract === historicalScientificToolContract ? historicalScientificApplicationContract : null;
    requireEvidence(input.schemaVersion === 1 && contract
      && (research.contract === undefined || research.contract === contract.id)
      && equal(input.snapshot, snapshot) && equal(input.documentIds, assets.documentIds)
      && equal(input.configuration, assets.configuration) && equal(input.researchContract, scientificResearchContract(assets)),
    'scientific_application_frozen_input_changed');
    report.contract = contract;
    const names = toolNamesForScientificContract(contract);
    const scoped = { ...research, projectId: snapshot.projectId, documentIds: assets.documentIds,
      libraryRoot: join(directory, 'scientific-research/library') };
    const state = inspectScientificResearchState({ databasePath: join(directory, 'scientific-research/research.sqlite'),
      libraryRoot: scoped.libraryRoot, projectId: scoped.projectId,
      documentIds: snapshot.sources.map(source => source.documentId), publicPaperIds: snapshot.sources.map(source => source.publicPaperId) });
    const initial = jsonAt(directory, 'scientific-research-state.json'), final = jsonAt(directory, 'scientific-research-final.json');
    requireEvidence(initial.schemaVersion === 1 && state.stateHash === snapshot.stateHash
      && state.stateHash === initial.stateHash && equal(state.tables, initial.tables)
      && equal(state.sources, snapshot.sources) && equal(state.sources, initial.sources)
      && equal(state.files, snapshot.library.files) && equal(state.files, initial.files)
      && sha256(bytesAt(directory, 'scientific-research/research.sqlite')) === snapshot.database.sha256
      && final.unchanged === true && final.stateHash === state.stateHash
      && final.sourcesHash === hash(state.sources) && final.libraryInventoryHash === hash(state.files)
      && final.databaseSha256 === snapshot.database.sha256 && final.originalSnapshotHash === snapshot.snapshotHash,
    'scientific_application_source_state_changed');
    check('immutable-original-pdf-ir-assets-sqlite-current-generation');
    report.codeIdentity = verifyHostRuntimeBytes(directory, input);
    check('saved-production-host-source-and-bundle-bytes');
    const receipts = jsonAt(directory, 'scientific-research-receipts.json'), journal = linesAt(directory, 'scientific-research-journal.jsonl');
    requireEvidence(Array.isArray(receipts) && journal.every((entry, index) => entry.sequence === index + 1
      && Number.isFinite(Date.parse(entry.at))) && journal.at(-1)?.type === 'scientific_research_closed'
      && journal.filter(entry => entry.type === 'scientific_research_closed').length === 1
      && equal(without(journal.at(-1), ['type', 'sequence', 'at']), final)
      && new Set(receipts.map(receipt => receipt.toolCallId)).size === receipts.length,
    'scientific_application_attempt_journal_invalid');
    const transport = modelEvidence(directory), checkpointEvidence = readScientificCheckpointEvidence(directory);
    const native = transport.transcript.filter(entry => entry.type === 'research' && entry.name in names);
    requireEvidence(native.length === receipts.length, 'scientific_application_native_attempt_missing');
    const bindings = createScientificVerificationBindings(), origins = new Map(), observations = [], quotes = [];
    for (const [ordinal, receipt] of receipts.entries()) {
      requireEvidence(receipt.schemaVersion === 1 && receipt.sequence === ordinal + 1
        && receipt.name in names && ['completed', 'failed'].includes(receipt.status)
        && receipt.stateHash === state.stateHash && Number.isFinite(receipt.elapsedMs) && receipt.elapsedMs >= 0
        && receipt.requestHash === hash({ name: receipt.name, request: receipt.request, toolCallId: receipt.toolCallId })
        && native.filter(entry => entry.toolCallId === receipt.toolCallId && entry.name === receipt.name
          && equal(entry.request, receipt.request)).length === 1, 'scientific_application_native_request_changed');
      const dispatched = journal.filter(entry => entry.type === 'scientific_research_dispatched' && entry.attemptSequence === receipt.sequence);
      const completed = journal.filter(entry => entry.type === `scientific_research_${receipt.status}`
        && entry.attemptSequence === receipt.sequence);
      requireEvidence(dispatched.length === 1 && completed.length === 1 && dispatched[0].sequence < completed[0].sequence
        && equal(without(dispatched[0], ['type', 'sequence', 'at', 'attemptSequence']),
          without(receipt, ['sequence', 'status', 'artifact', 'artifactHash', 'elapsedMs', 'error', 'transportSequences']))
        && equal(without(completed[0], ['type', 'sequence', 'at', 'attemptSequence']), without(receipt, ['sequence'])),
      'scientific_application_attempt_receipt_changed');
      const proposal = transport.proposed.find(tool => tool.id === receipt.toolCallId);
      requireEvidence(proposal?.function.name === names[receipt.name], 'scientific_application_proposal_missing');
      const args = JSON.parse(proposal.function.arguments);
      const request = normalizeScientificModelRequest(receipt.name, args, scoped.projectId, bindings, contract);
      requireEvidence(equal(request, receipt.request), 'scientific_application_normalized_request_changed');
      for (const handle of [args.searchId, args.contextId].filter(Boolean)) {
        const origin = origins.get(handle);
        requireEvidence(origin?.fullModelDelivery === true && Number.isSafeInteger(origin.deliveredAt)
          && origin.deliveredAt <= proposal.requestNumber, 'scientific_application_future_handle');
      }
      if (receipt.status === 'failed') {
        requireEvidence(plainObject(receipt.error) && typeof receipt.error.code === 'string', 'scientific_application_failed_attempt_missing');
        observations.push({ ...receipt, args, result: null, fullModelDelivery: false }); continue;
      }
      scientificRelativePath(receipt.artifact);
      const result = jsonAt(directory, receipt.artifact);
      requireEvidence(receipt.artifact === `scientific-research-artifacts/${receipt.artifactHash}.json`
        && hash(result) === receipt.artifactHash, 'scientific_application_raw_artifact_changed');
      if (receipt.name === 'research.knowledge.scientificQuery') verifyScientificQueryResult(result, state, request, scoped);
      else if (receipt.name === 'research.knowledge.scientificContext') verifyScientificContextResult(result, state, request, scoped);
      else verifyScientificEvidenceResult(result, state, request, scoped);
      const view = receipt.name === 'research.knowledge.scientificQuery' ? scientificQueryView(result, contract)
        : receipt.name === 'research.knowledge.scientificContext' ? scientificContextProjection(result, contract)
          : scientificEvidenceView(result, args, request);
      const delivery = verifyScientificProjectionDelivery({ proposal, view, transport, checkpointEvidence });
      rememberScientificResult(bindings, receipt.name, request, result);
      if (receipt.name === 'research.knowledge.scientificQuery') for (const round of result.rounds) {
        origins.set(`scientific-search:${digestJson(round)}`, delivery);
      }
      if (receipt.name === 'research.knowledge.scientificContext') origins.set(result.id, delivery);
      if (receipt.name === 'research.knowledge.scientificEvidence') for (const quote of view.resolvedQuotes ?? []) {
        const statement = result.statements.find(value => value.statementId === quote.statementId);
        if (statement?.kind === 'quote' && statement.sourceStatus === 'valid' && statement.supportStatus === 'supported') {
          quotes.push({ ...quote, providedBy: receipt.toolCallId, contextId: request.context.id,
            snapshotId: request.search.snapshot.id, modelVisible: delivery.fullModelDelivery });
        }
      }
      observations.push({ ...receipt, args, result, view, ...delivery });
    }
    requireEvidence(journal.filter(entry => entry.type === 'scientific_research_dispatched').length === receipts.length
      && journal.filter(entry => ['scientific_research_completed', 'scientific_research_failed'].includes(entry.type)).length === receipts.length,
    'scientific_application_unbound_journal_attempt');
    for (const proposal of transport.proposed.filter(tool => Object.values(names).includes(tool.function.name)
      && !receipts.some(receipt => receipt.toolCallId === tool.id))) {
      const errors = checkpointEvidence.checkpoints.flatMap(checkpoint => (checkpoint.raw.channel_values?.messages ?? []))
        .filter(message => serializedMessage(message, 'ToolMessage') && message.kwargs.tool_call_id === proposal.id
          && message.kwargs.status === 'error');
      requireEvidence(errors.length > 0, 'scientific_application_missing_successful_attempt');
      observations.push({ toolCallId: proposal.id, name: Object.keys(names)
        .find(name => names[name] === proposal.function.name), status: 'rejected-before-dispatch',
      error: { code: toolText(errors[0].kwargs.content) }, result: null, fullModelDelivery: false });
    }
    check('all-native-attempts-raw-results-failures-and-missing-handles-retained',
      { completed: receipts.filter(receipt => receipt.status === 'completed').length,
        failed: observations.filter(observation => observation.status !== 'completed').length });
    check('proposal-handle-native-request-source-checkpoint-model-projection-binding');
    report.transport = verifyScientificTransport(directory, receipts, observations);
    check('controlled-embedding-request-response-query-binding');
    report.status = 'verified'; report.stateHash = state.stateHash; report.receiptsHash = hash(receipts);
    report.snapshotHash = snapshot.snapshotHash; report.validatedQuotes = quotes.length;
    report.modelVisibleQuotes = quotes.filter(quote => quote.modelVisible).length;
    return { report, evidence: { state, observations, validatedQuotes: quotes, snapshot,
      documentIds: assets.documentIds, scientificQuality: 'unreviewed' } };
  } catch (error) { report.reason = String(error.message ?? error).slice(0, 320); }
  return { report, evidence: null };
}
