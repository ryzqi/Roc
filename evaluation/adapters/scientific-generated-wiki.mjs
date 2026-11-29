import Database from 'better-sqlite3';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  generatedWikiCanonicalHash, generatedWikiHash, generatedWikiObservationSchema,
  generatedWikiSha256, scoreGeneratedScientificWiki
} from '../lib/scientific-generated-wiki-scoring.mjs';

const requireEvidence = (ok, code) => {
  if (!ok) throw new Error(`generated_wiki_${code}`);
};
const raw = (json, sha256 = generatedWikiSha256(json)) => ({ json, sha256 });
const maximumBytes = 64 * 1024 * 1024;

function containedBytes(root, path) {
  requireEvidence(typeof path === 'string' && path.length > 0 && !isAbsolute(path), 'source_path_invalid');
  const target = resolve(root, path), inside = relative(root, target);
  requireEvidence(inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside), 'source_path_escape');
  const stat = lstatSync(target);
  requireEvidence(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && stat.size > 0 && stat.size <= maximumBytes && realpathSync(target) === target, 'source_file_invalid');
  const bytes = readFileSync(target);
  requireEvidence(bytes.length === stat.size, 'source_file_size_changed');
  return bytes;
}

/** Independently read original SQLite and file bytes. A runtime receipt,
 * exported paragraph, status flag or self-supplied score is not the source. */
export function readGeneratedScientificWikiEvidence({ databasePath, libraryRoot, observation: observationInput }) {
  const observation = generatedWikiObservationSchema.parse(observationInput);
  const root = realpathSync(libraryRoot), path = realpathSync(databasePath);
  const stat = lstatSync(path);
  requireEvidence(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'database_file_invalid');
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    return db.transaction(() => {
      const page = db.prepare('SELECT project_id,revision FROM research_wiki_pages WHERE id=?').get(observation.pageId);
      requireEvidence(page?.project_id === observation.projectId && page.revision === observation.afterRevision,
        'current_page_binding_mismatch');
      const revision = number => {
        const row = db.prepare('SELECT snapshot_json FROM research_wiki_revisions WHERE page_id=? AND revision=?')
          .get(observation.pageId, number);
        requireEvidence(row, 'persisted_revision_missing');
        return raw(row.snapshot_json);
      };
      const before = revision(observation.beforeRevision), after = revision(observation.afterRevision);
      const historicalRevisions = db.prepare('SELECT revision,snapshot_json FROM research_wiki_revisions WHERE page_id=? ORDER BY revision')
        .all(observation.pageId).map(row => ({ revision: row.revision, sha256: generatedWikiSha256(row.snapshot_json) }));
      const beforePage = JSON.parse(before.json), afterPage = JSON.parse(after.json);
      const selected = [...beforePage.sections, ...afterPage.sections].filter(section =>
        observation.sectionIds.includes(section.id) || section.owner === 'system');
      const documentIds = [...new Set(selected.flatMap(section => [
        ...(section.paperKnowledgeSources ?? []).map(source => source.documentId),
        ...(section.scientificExplanation?.statements ?? []).flatMap(statement => statement.references
          .filter(ref => ref.kind !== 'unknown').map(ref => ref.source.documentId))
      ]))].sort();
      requireEvidence(documentIds.length > 0 && documentIds.length <= 12, 'source_inventory_invalid');
      const sources = documentIds.map(documentId => {
        const document = db.prepare('SELECT * FROM research_documents WHERE id=?').get(documentId);
        requireEvidence(document, 'library_document_required');
        const membership = db.prepare(`SELECT 1 FROM research_library_projects p
          JOIN research_library l ON l.id=p.item_id
          WHERE p.item_id=? AND p.project_id=? AND l.archived=0`)
          .get(document.library_item_id, observation.projectId);
        requireEvidence(membership, 'source_project_membership_missing');
        const jobs = db.prepare(`SELECT * FROM research_paper_extraction_jobs
          WHERE project_id=? AND document_id=? AND publication='active'`).all(observation.projectId, documentId);
        requireEvidence(jobs.length === 1, 'active_extraction_missing_or_ambiguous');
        const job = jobs[0], snapshot = JSON.parse(job.snapshot_json);
        const index = db.prepare('SELECT * FROM research_scientific_index_generations WHERE id=?').get(job.source_generation_id);
        requireEvidence(index, 'source_index_missing');
        const receipt = snapshot.source?.paperIR;
        requireEvidence(receipt?.identity.documentId === documentId
          && receipt.identity.paperId === document.library_item_id
          && document.current_parse_id === receipt.identity.parseId
          && document.source_hash === receipt.identity.sourceHash, 'current_document_identity_mismatch');
        requireEvidence(generatedWikiSha256(job.snapshot_json) === job.snapshot_hash
          && job.project_id === snapshot.projectId && job.document_id === receipt.identity.documentId
          && job.source_generation_id === snapshot.source.generationId
          && job.parse_id === receipt.identity.parseId && job.source_hash === receipt.identity.sourceHash
          && job.parse_hash === receipt.identity.parseHash && job.parser_fingerprint === receipt.identity.parserFingerprint
          && job.paper_ir_hash === receipt.sha256 && job.extractor_version === snapshot.config.extractorVersion
          && job.prompt_version === snapshot.config.promptVersion
          && job.model_revision === generatedWikiHash(snapshot.config.model), 'extraction_relational_identity_mismatch');
        requireEvidence(generatedWikiSha256(index.snapshot_json) === index.snapshot_hash
          && index.project_id === null && index.document_id === documentId
          && index.source_hash === receipt.identity.sourceHash && index.parse_id === receipt.identity.parseId
          && index.parse_hash === receipt.identity.parseHash && index.paper_ir_version === receipt.version,
        'index_relational_identity_mismatch');
        const originalBytes = containedBytes(root, document.source_path);
        requireEvidence(originalBytes.length === document.size, 'original_document_size_mismatch');
        const irBytes = containedBytes(root, receipt.path);
        const rows = (table, typeColumn, typeField) => {
          const result = db.prepare(`SELECT * FROM ${table}
            WHERE generation_id=? ORDER BY ordinal LIMIT 501`).all(job.id);
          requireEvidence(result.length <= 500, 'scientific_row_limit');
          return result.map((row, ordinal) => {
            const value = JSON.parse(row.snapshot_json);
            requireEvidence(row.ordinal === ordinal && row.id === value.id
              && row.generation_id === value.generationId && value.generationId === job.id
              && row[typeColumn] === value[typeField]
              && (table !== 'research_paper_entities' || row.candidate_id === value.candidateId),
            'scientific_row_relational_identity_mismatch');
            return raw(row.snapshot_json, row.snapshot_hash);
          });
        };
        const entities = rows('research_paper_entities', 'entity_type', 'entityType');
        const facts = rows('research_paper_facts', 'fact_type', 'factType');
        const relations = rows('research_paper_relations', 'relation_type', 'type');
        const expectedEvidence = facts.flatMap(row => {
          const fact = JSON.parse(row.json);
          return [
            ...fact.evidence.map(value => ({ kind: 'evidence', value })),
            ...fact.conditionEvidence.flatMap(item => item.evidence.map(source => ({
              kind: 'condition', value: { field: item.field, key: item.key, source }
            }))),
            ...(fact.value?.unitEvidence ?? []).map(value => ({ kind: 'unit', value }))
          ].map((entry, ordinal) => ({ factId: fact.id, ordinal, ...entry }));
        });
        const observedEvidence = db.prepare(`SELECT * FROM research_paper_fact_evidence
          WHERE generation_id=? ORDER BY fact_id,ordinal`).all(job.id);
        const expectedByOrdinal = new Map(expectedEvidence.map(entry => [JSON.stringify([entry.factId, entry.ordinal]), entry]));
        requireEvidence(observedEvidence.length === expectedEvidence.length
          && observedEvidence.every(row => {
            const expected = expectedByOrdinal.get(JSON.stringify([row.fact_id, row.ordinal]));
            return expected && expected.kind === row.kind
              && generatedWikiSha256(row.snapshot_json) === row.snapshot_hash
              && generatedWikiCanonicalHash(expected.value) === generatedWikiCanonicalHash(JSON.parse(row.snapshot_json));
          }), 'fact_evidence_relational_mismatch');
        return {
          documentId, originalSha256: generatedWikiSha256(originalBytes), originalBytes: originalBytes.length,
          paperIR: { ...raw(irBytes.toString('utf8')), bytes: irBytes.length },
          index: { id: index.id, status: index.status,
            snapshot: raw(index.snapshot_json, index.snapshot_hash),
            chunksHash: index.chunks_hash, relationsHash: index.relations_hash },
          extraction: { id: job.id, projectId: job.project_id, documentId: job.document_id,
            sourceGenerationId: job.source_generation_id, status: job.status, publication: job.publication,
            snapshot: raw(job.snapshot_json, job.snapshot_hash), candidates: raw(job.candidates_json, job.candidates_hash),
            inputHash: job.input_hash, resultHash: job.result_hash },
          entities, facts, relations
        };
      });
      return { schemaVersion: 1, observation, before, after, historicalRevisions, sources };
    })();
  } finally { db.close(); }
}

export function scoreGeneratedScientificWikiDatabase(input) {
  const evidence = readGeneratedScientificWikiEvidence(input);
  const scoring = scoreGeneratedScientificWiki({
    evidence, reference: input.reference ?? null, humanReview: input.humanReview ?? null
  });
  return { evidence, scoring };
}
