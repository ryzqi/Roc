import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

// This module imports no production Wiki, scientific validation or digest helpers.
// IR correspondence and literal observations do not establish scientific entailment.
export const generatedWikiScoringContract = Object.freeze({
  version: 1,
  status: 'Draft-agent-reviewed',
  output: 'persisted-scientificExplanation.statements[].text',
  source: 'host-read-original-bytes-IR-and-immutable-publication',
  citations: 'independent-IR-object-and-generation-correspondence',
  literals: 'engineering-observations-only-not-semantic-accuracy',
  fixtureFacts: 'closed-independent-fixture-variants-only',
  semantics: 'complete-output-bound-independent-human-judgments-or-null',
  qualification: 'always-scientificBaselineReady=false'
});

const id = z.string().min(1).max(2048);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const json = z.string().min(1).max(32 * 1024 * 1024);
const revision = z.number().int().positive();
const rawSnapshot = z.strictObject({ json, sha256: digest });
const historyPin = z.strictObject({ revision, sha256: digest });
const callNames = ['wiki_scientific_synthesis', 'wiki_scientific_explanation', 'wiki_scientific_support'];
export const generatedWikiObservationSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('controlled-production-generated-wiki'),
  caseId: id, fixtureId: id, projectId: id, pageId: id,
  sectionIds: z.array(id).min(1).max(3),
  beforeRevision: revision, afterRevision: revision,
  beforeSnapshotHash: digest, afterSnapshotHash: digest,
  historicalRevisions: z.array(historyPin).min(1).max(1000),
  status: z.enum(['published', 'failed']),
  failureCode: id.nullable(),
  modelStampBefore: digest.nullable(), modelStampAfter: digest.nullable(),
  modelCalls: z.array(z.strictObject({
    sequence: z.number().int().positive(), name: z.enum(callNames),
    schemaJson: json, schemaHash: digest, requestJson: json, requestHash: digest,
    responseJson: json.nullable(), responseHash: digest.nullable(), errorCode: id.nullable(),
    elapsedMs: z.number().finite().nonnegative()
  })).max(3),
  processingEventsJson: z.array(json).max(100),
  elapsedMs: z.number().finite().nonnegative(),
  providerUsage: z.null()
});
const sourceSchema = z.strictObject({
  documentId: id, originalSha256: digest, originalBytes: z.number().int().positive(),
  paperIR: rawSnapshot.extend({ bytes: z.number().int().positive() }),
  index: z.strictObject({
    id, status: z.enum(['active', 'retired', 'building', 'failed', 'cancelled']),
    snapshot: rawSnapshot, chunksHash: digest, relationsHash: digest
  }),
  extraction: z.strictObject({
    id, projectId: id, documentId: id, sourceGenerationId: id,
    status: z.enum(['published', 'queued', 'running', 'failed', 'cancelled']),
    publication: z.enum(['active', 'retired', 'unpublished']),
    snapshot: rawSnapshot, candidates: rawSnapshot, inputHash: digest, resultHash: digest
  }),
  entities: z.array(rawSnapshot).max(500),
  facts: z.array(rawSnapshot).max(500),
  relations: z.array(rawSnapshot).max(500)
});
export const generatedWikiEvidenceSchema = z.strictObject({
  schemaVersion: z.literal(1), observation: generatedWikiObservationSchema,
  before: rawSnapshot, after: rawSnapshot,
  historicalRevisions: z.array(historyPin).min(1).max(1000),
  sources: z.array(sourceSchema).min(1).max(12)
});

const sourceIdentitySchema = z.object({
  paperId: id, documentId: id, knowledgeDocumentId: id, parseId: id,
  sourceHash: digest, parseHash: digest, parserFingerprint: digest
}).strict();
const locatorSchema = z.object({
  documentId: id, parseId: id, knowledgeDocumentId: id, blockId: id,
  sourceHash: digest, parseHash: digest, parserFingerprint: digest,
  rawLocator: id, objectId: id.optional(), parentBlockId: id.optional(),
  textSpan: z.strictObject({
    start: z.number().int().nonnegative(), end: z.number().int().positive()
  }).optional(),
  locations: z.array(z.record(z.string(), z.unknown())).max(1000)
}).strict();
const irObject = z.object({ id, blockId: id, sourceLocator: locatorSchema }).passthrough();
const irSchema = z.object({
  schemaVersion: z.literal(2), version: z.literal('roc-paper-ir/2.2'),
  identity: sourceIdentitySchema,
  metadata: z.object({
    title: z.string().nullable(), authors: z.array(z.string()),
    doi: z.string().nullable(), year: z.number().int().nullable()
  }).passthrough(),
  blocks: z.array(irObject.extend({ text: z.string().max(4 * 1024 * 1024) })).max(100000),
  tables: z.array(irObject.extend({
    cells: z.array(irObject.extend({
      text: z.string().max(16000), row: z.number().int().nonnegative(),
      column: z.number().int().nonnegative()
    })).max(100000)
  })).max(10000),
  figures: z.array(irObject).max(10000),
  equations: z.array(irObject).max(10000),
  algorithms: z.array(irObject.extend({ text: z.string().max(4 * 1024 * 1024) })).max(10000)
}).passthrough();
const wikiReference = z.discriminatedUnion('kind', [
  ...['fact', 'entity', 'relation'].map(kind => z.strictObject({
    kind: z.literal(kind), source: z.strictObject({ documentId: id, generationId: id }), id
  })),
  z.strictObject({
    kind: z.literal('object'), source: z.strictObject({ documentId: id, generationId: id }), id,
    objectType: z.enum(['Table', 'Figure', 'Equation', 'Algorithm'])
  }),
  z.strictObject({ kind: z.literal('unknown') })
]);
const sourceRef = sourceIdentitySchema.extend({
  paperIrHash: digest, generationId: id, objectId: id, objectType: id, locator: locatorSchema
}).strict();
const statementSchema = z.object({
  text: z.string().min(1).max(1600),
  kind: z.enum(['source_statement', 'paraphrase', 'comparison', 'inference']),
  references: z.array(wikiReference).min(1).max(30),
  sourceRefs: z.array(sourceRef).max(100),
  validation: z.enum(['source_validated', 'review_required']),
  semanticSupport: z.enum(['supported', 'unsupported', 'uncertain', 'not_checked']),
  scientificApproval: z.literal('unreviewed')
}).strict();
const sectionSchema = z.object({
  id, owner: z.enum(['system', 'assistant', 'human']), status: z.enum(['current', 'stale']),
  body: z.string().min(1).max(6000),
  scientificExplanation: z.object({
    version: z.literal(1), goal: z.string().min(1).max(800),
    unresolvedQuestions: z.array(z.string().max(500)).max(10),
    statements: z.array(statementSchema).min(1).max(8)
  }).strict().optional()
}).passthrough();
const revisionSchema = z.object({
  pageId: id, revision, sections: z.array(sectionSchema).max(100),
  reason: z.enum(['compile', 'human', 'assistant', 'rollback'])
}).passthrough();

// Reference facts are evaluator-owned. Runtime capture accepts none of these fields.
// Accepted variants belong only to a closed engineering fixture, never to quality grading.
export const generatedWikiReferenceSchema = z.strictObject({
  schemaVersion: z.literal(1), kind: z.enum(['engineering_fixture', 'human_reference']),
  producer: id,
  facts: z.array(z.strictObject({
    id, documentId: id, sourceHash: digest,
    subject: z.string().min(1).max(1600),
    value: z.string().min(1).max(1600).nullable(),
    unit: z.string().min(1).max(1600).nullable(),
    conditions: z.array(z.strictObject({
      id, text: z.string().min(1).max(1600)
    })).max(32),
    evidence: z.array(z.strictObject({
      objectId: id, text: z.string().max(16000)
    })).min(1).max(50),
    acceptedVariants: z.array(z.string().min(1).max(1600)).max(50)
  })).min(1).max(1000)
});
const verdict = z.enum(['accurate', 'inaccurate', 'uncertain', 'not_applicable']);
const humanJudgmentsSchema = z.strictObject({
  statements: z.array(z.strictObject({
    sectionId: id, statementIndex: z.number().int().min(0).max(7), textHash: digest,
    support: z.enum(['supported', 'unsupported', 'uncertain']),
    citation: z.enum(['supported', 'unsupported', 'uncertain']),
    numeric: verdict, unit: verdict, conditions: verdict
  })).max(24),
  facts: z.array(z.strictObject({
    factId: id, coveredBy: z.array(z.strictObject({
      sectionId: id, statementIndex: z.number().int().min(0).max(7)
    })).max(24),
    status: z.enum(['covered', 'omitted', 'uncertain'])
  })).max(1000)
});
const annotationSchema = z.strictObject({
  reviewer: id, reviewedAt: z.string().datetime(), contentHash: digest,
  judgmentHash: digest, judgments: humanJudgmentsSchema
});
export const generatedWikiHumanReviewSchema = z.strictObject({
  schemaVersion: z.literal(1), kind: z.literal('human_reviewed'),
  artifactHash: digest, referenceHash: digest,
  annotations: z.array(annotationSchema).min(2).max(10),
  arbitration: annotationSchema.nullable()
});

export const generatedWikiSha256 = value => createHash('sha256').update(value).digest('hex');
export const generatedWikiHash = value => generatedWikiSha256(JSON.stringify(value));
const requireEvidence = (ok, code) => {
  if (!ok) throw new Error(`generated_wiki_${code}`);
};
const unique = (values, code) => requireEvidence(new Set(values).size === values.length, code);
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, canonical(value[key])])) : value;
const key = value => JSON.stringify(canonical(value));
// Structured review bindings ignore object insertion order. Persisted source
// snapshots and production publication digests retain their exact JSON hashes.
export const generatedWikiCanonicalHash = value => generatedWikiSha256(key(value));
const readRaw = (raw, schema = null) => {
  requireEvidence(generatedWikiSha256(raw.json) === raw.sha256, 'raw_snapshot_hash_mismatch');
  let value;
  try { value = JSON.parse(raw.json); } catch { throw new Error('generated_wiki_raw_json_invalid'); }
  return schema ? schema.parse(value) : value;
};
const identityFields = ['documentId', 'parseId', 'knowledgeDocumentId', 'sourceHash', 'parseHash', 'parserFingerprint'];
const objectCollection = { Table: 'tables', Figure: 'figures', Equation: 'equations', Algorithm: 'algorithms' };
const candidateCollection = { entity: 'entities', fact: 'facts', relation: 'relations' };
const referenceKey = ref => ref.kind === 'unknown' ? 'unknown'
  : key([ref.kind, ref.source.documentId, ref.source.generationId, ref.id, ref.objectType ?? null]);
const occurrenceKey = value => key([value.sectionId, value.statementIndex]);

function resolveProposal(ir, proposal) {
  requireEvidence(proposal && typeof proposal === 'object', 'source_proposal_missing');
  const coordinates = { tableId: null, rowId: null, row: null, column: null, cellId: null };
  if (proposal.kind === 'text') {
    const block = ir.blocks.find(value => value.blockId === proposal.blockId);
    requireEvidence(block && Number.isSafeInteger(proposal.start) && Number.isSafeInteger(proposal.end)
      && proposal.start >= 0 && proposal.end > proposal.start && proposal.end <= block.text.length
      && block.text.slice(proposal.start, proposal.end) === proposal.quote, 'original_text_mismatch');
    const tables = ir.tables.filter(table => table.blockId === block.blockId
      || table.visual?.captions.some(caption => caption.evidence.blockId === block.originalId
        && caption.evidence.textSpan.start < proposal.end && caption.evidence.textSpan.end > proposal.start));
    requireEvidence(tables.length <= 1, 'original_text_table_ambiguous');
    return { locator: { ...block.sourceLocator, textSpan: { start: proposal.start, end: proposal.end } },
      quote: proposal.quote, objectType: 'block', coordinates: { ...coordinates, tableId: tables[0]?.id ?? null } };
  }
  if (proposal.kind === 'table_cell') {
    const table = ir.tables.find(value => value.id === proposal.tableId);
    const cell = table?.cells.find(value => value.id === proposal.cellId);
    requireEvidence(cell && cell.text === proposal.raw, 'original_table_cell_mismatch');
    return { locator: cell.sourceLocator, quote: cell.text, objectType: 'table_cell',
      coordinates: { tableId: table.id, rowId: `${table.id}/row/${cell.row}`,
        row: cell.row, column: cell.column, cellId: cell.id } };
  }
  if (proposal.kind === 'metadata') {
    const expected = proposal.field === 'author' ? ir.metadata.authors
      : [String(proposal.field === 'paperId' ? ir.identity.paperId : ir.metadata[proposal.field] ?? '')];
    requireEvidence(expected.includes(proposal.raw), 'original_metadata_mismatch');
    return { locator: null, quote: proposal.raw, objectType: null, coordinates };
  }
  const collection = objectCollection[proposal.objectType];
  const object = collection && ir[collection].find(value => value.id === proposal.objectId);
  const block = object && ir.blocks.find(value => value.blockId === object.blockId);
  requireEvidence(proposal.kind === 'object' && object && block, 'original_object_missing');
  return { locator: object.sourceLocator,
    quote: proposal.objectType === 'Equation' ? object.data?.rawLatex ?? block.text : block.text,
    objectType: proposal.objectType.toLowerCase(),
    coordinates: { ...coordinates, tableId: proposal.objectType === 'Table' ? object.id : null } };
}

function sourceProof(ir, input) {
  requireEvidence(input && key(input.identity) === key(ir.identity), 'evidence_identity_mismatch');
  const resolved = resolveProposal(ir, input.proposal);
  requireEvidence(key(input.locator) === key(resolved.locator) && input.quote === resolved.quote,
    'evidence_original_mismatch');
  requireEvidence(Object.entries(resolved.coordinates).every(([field, value]) => input[field] === value),
    'evidence_original_coordinates_mismatch');
  return resolved;
}

function sourceRegistry(source, projectId) {
  const ir = readRaw(source.paperIR, irSchema);
  requireEvidence(Buffer.byteLength(source.paperIR.json) === source.paperIR.bytes, 'ir_size_mismatch');
  requireEvidence(source.documentId === ir.identity.documentId
    && source.originalSha256 === ir.identity.sourceHash, 'original_source_hash_mismatch');
  const objects = [...ir.blocks, ...Object.values(objectCollection).flatMap(collection => ir[collection]),
    ...ir.tables.flatMap(table => table.cells)];
  unique(objects.map(object => object.id), 'duplicate_ir_object');
  requireEvidence(objects.every(object => object.sourceLocator.objectId === object.id
    && object.sourceLocator.blockId === object.blockId
    && identityFields.every(field => object.sourceLocator[field] === ir.identity[field])),
  'ir_locator_identity_mismatch');
  const index = readRaw(source.index.snapshot), extraction = readRaw(source.extraction.snapshot);
  const candidates = readRaw(source.extraction.candidates);
  requireEvidence(source.index.status === 'active' && source.extraction.status === 'published'
    && source.extraction.publication === 'active', 'current_publication_required');
  requireEvidence(source.extraction.projectId === projectId && extraction.projectId === projectId
    && source.extraction.documentId === source.documentId
    && source.extraction.sourceGenerationId === source.index.id
    && extraction.source?.generationId === source.index.id, 'publication_scope_mismatch');
  requireEvidence(index.projectId === null && index.source?.kind === 'library'
    && extraction.source.storageProjectId === null, 'library_source_required');
  for (const receipt of [index.paperIR, extraction.source.paperIR]) {
    requireEvidence(receipt && receipt.sha256 === source.paperIR.sha256
      && receipt.size === source.paperIR.bytes && key(receipt.identity) === key(ir.identity),
    'publication_ir_mismatch');
  }
  requireEvidence(extraction.source.chunksHash === source.index.chunksHash
    && extraction.source.relationsHash === source.index.relationsHash, 'index_receipt_mismatch');
  requireEvidence(!extraction.deepRequest && !candidates.deepReading, 'deep_publication_outside_contract');
  requireEvidence(source.extraction.inputHash === generatedWikiHash({
    projectId, paperIR: extraction.source.paperIR, config: extraction.config, aliasesHash: extraction.aliasesHash
  }), 'extraction_input_hash_mismatch');
  const bundle = Object.fromEntries(['entities', 'facts', 'relations'].map(kind =>
    [kind, source[kind].map(raw => readRaw(raw))]));
  requireEvidence(generatedWikiHash(bundle) === source.extraction.resultHash, 'publication_result_hash_mismatch');
  const entries = new Map();
  for (const [kind, values] of [['entity', bundle.entities], ['fact', bundle.facts], ['relation', bundle.relations]]) {
    unique(values.map(value => value.id), 'duplicate_publication_id');
    const proposals = candidates[candidateCollection[kind]];
    requireEvidence(Array.isArray(proposals) && proposals.length === values.length, 'candidate_inventory_mismatch');
    unique(proposals.map(proposal => proposal.id), 'duplicate_candidate_id');
    unique(values.map(value => value.candidateId), 'duplicate_published_candidate');
    for (const value of values) {
      requireEvidence(value.documentId === source.documentId && value.projectId === projectId
        && value.paperId === ir.identity.paperId && value.generationId === source.extraction.id,
      'scientific_row_scope_mismatch');
      requireEvidence(value.status === 'source_validated' && value.scientificApproval === 'unreviewed',
        'scientific_row_status_invalid');
      const candidate = proposals.find(proposal => proposal.id === value.candidateId);
      requireEvidence(candidate && key(candidate.evidence) === key(value.evidence.map(item => item.proposal)),
        'publication_candidate_evidence_mismatch');
      const evidence = [...value.evidence, ...(kind === 'fact' ? [
        ...value.conditionEvidence.flatMap(item => item.evidence), ...(value.value?.unitEvidence ?? [])
      ] : [])];
      const proofs = evidence.map(input => sourceProof(ir, input));
      if (kind === 'fact') {
        requireEvidence(candidate.value?.raw === value.value?.raw
          && (candidate.value === null) === (value.value === null), 'fact_value_proposal_mismatch');
        const entityId = candidateId => candidateId === null ? null
          : bundle.entities.find(entity => entity.candidateId === candidateId)?.id;
        requireEvidence(value.factType === candidate.factType && value.predicate === candidate.predicate
          && value.subjectEntityId === entityId(candidate.subjectEntityId)
          && value.objectEntityId === entityId(candidate.objectEntityId), 'fact_candidate_identity_mismatch');
        const expectedConditions = { ...candidate.conditions };
        for (const field of ['datasetId', 'metricId', 'baselineId']) {
          expectedConditions[field] = entityId(candidate.conditions[field]);
        }
        requireEvidence(key(value.conditions) === key(expectedConditions), 'fact_condition_proposal_mismatch');
        requireEvidence(key(value.conditionEvidence.map(item => ({ ...item,
          evidence: item.evidence.map(source => source.proposal) }))) === key(candidate.conditionEvidence),
        'fact_condition_evidence_mismatch');
        if (value.value !== null) {
          const table = ir.tables.find(table => table.id === candidate.table?.tableId);
          const cell = table?.cells.find(cell => cell.id === candidate.table.cellId);
          requireEvidence(cell && cell.text === value.value.raw && cell.row === candidate.table.row
            && value.table?.tableId === table.id && value.table.cellId === cell.id
            && value.table.row === cell.row && value.table.rowId === `${table.id}/row/${cell.row}`
            && value.evidence.some(source => source.proposal.kind === 'table_cell'
              && source.proposal.tableId === table.id && source.proposal.cellId === cell.id),
          'fact_original_result_cell_mismatch');
          const column = table.data?.columns.find(column => column.index === cell.column);
          requireEvidence(column, 'fact_original_column_missing');
          const printedUnit = cell.text.trim().endsWith('%') ? '%' : column.unit;
          const rawUnit = cell.text.trim().endsWith('%') ? '%' : candidate.value.unit ?? printedUnit;
          requireEvidence((candidate.value.unit === null || printedUnit === null || candidate.value.unit === printedUnit)
            && value.value.rawUnit === rawUnit && value.value.unit === (rawUnit === '%' ? 'ratio' : rawUnit)
            && (rawUnit === null || printedUnit === rawUnit || value.value.unitEvidence.some(source =>
              mentions(source.quote, rawUnit))), 'fact_original_unit_mismatch');
        }
      } else if (kind === 'entity') {
        requireEvidence(value.entityType === candidate.entityType && key(value.proposal) === key(candidate),
          'entity_candidate_identity_mismatch');
      } else {
        const entityId = candidateId => bundle.entities.find(entity => entity.candidateId === candidateId)?.id;
        const factId = candidateId => bundle.facts.find(fact => fact.candidateId === candidateId)?.id;
        requireEvidence(value.type === candidate.type && value.fromEntityId === entityId(candidate.fromEntityId)
          && value.toEntityId === entityId(candidate.toEntityId)
          && key(value.factIds) === key(candidate.factIds.map(factId)), 'relation_candidate_identity_mismatch');
      }
      const ref = { kind, source: { documentId: source.documentId, generationId: source.extraction.id }, id: value.id };
      entries.set(referenceKey(ref), { ref, value, proofs, ir, source });
    }
  }
  for (const [objectType, collection] of Object.entries(objectCollection)) {
    unique(ir[collection].map(value => value.id), 'duplicate_ir_object');
    for (const value of ir[collection]) {
      const ref = { kind: 'object', source: { documentId: source.documentId, generationId: source.extraction.id },
        id: value.id, objectType };
      entries.set(referenceKey(ref), { ref, value, proofs: [{ locator: value.sourceLocator,
        objectType: objectType.toLowerCase(), quote: '' }], ir, source });
    }
  }
  return { entries, ir, source };
}

function verifyOutput(evidence) {
  const observation = evidence.observation, before = readRaw(evidence.before, revisionSchema);
  const after = readRaw(evidence.after, revisionSchema);
  unique(observation.sectionIds, 'duplicate_selected_section');
  unique(before.sections.map(section => section.id), 'duplicate_before_section');
  unique(after.sections.map(section => section.id), 'duplicate_after_section');
  requireEvidence(before.pageId === observation.pageId && after.pageId === observation.pageId
    && before.revision === observation.beforeRevision && after.revision === observation.afterRevision
    && evidence.before.sha256 === observation.beforeSnapshotHash
    && evidence.after.sha256 === observation.afterSnapshotHash, 'revision_binding_mismatch');
  unique(observation.historicalRevisions.map(pin => pin.revision), 'duplicate_history_pin');
  unique(evidence.historicalRevisions.map(pin => pin.revision), 'duplicate_observed_history');
  requireEvidence(observation.historicalRevisions.length === observation.beforeRevision
    && observation.historicalRevisions.every((pin, index) => pin.revision === index + 1)
    && observation.historicalRevisions.at(-1)?.sha256 === evidence.before.sha256
    && evidence.historicalRevisions.length === observation.afterRevision
    && evidence.historicalRevisions.every((pin, index) => pin.revision === index + 1)
    && evidence.historicalRevisions.at(-1)?.sha256 === evidence.after.sha256
    && observation.historicalRevisions.every(pin => evidence.historicalRevisions.some(current =>
      pin.revision === current.revision && pin.sha256 === current.sha256)), 'immutable_history_changed');
  requireEvidence(before.sections.length === after.sections.length
    && before.sections.every(section => after.sections.some(current => current.id === section.id)),
  'section_inventory_changed');
  const protectedSections = before.sections.filter(section => !observation.sectionIds.includes(section.id));
  requireEvidence(protectedSections.every(section => isDeepStrictEqual(section,
    after.sections.find(current => current.id === section.id))), 'unselected_or_human_section_changed');
  requireEvidence(observation.sectionIds.every(sectionId => before.sections.some(section =>
    section.id === sectionId && section.owner === 'assistant' && section.status === 'stale')), 'assistant_selection_required');
  for (const call of observation.modelCalls) {
    requireEvidence(call.schemaHash === generatedWikiSha256(call.schemaJson)
      && call.requestHash === generatedWikiSha256(call.requestJson)
      && call.responseHash === (call.responseJson === null ? null : generatedWikiSha256(call.responseJson)),
    'model_call_hash_mismatch');
  }
  requireEvidence(observation.modelCalls.every((call, index) =>
    call.sequence === index + 1 && call.name === callNames[index]), 'model_phase_order_mismatch');
  if (observation.status === 'failed') {
    requireEvidence(observation.failureCode !== null && observation.afterRevision === observation.beforeRevision
      && evidence.after.sha256 === evidence.before.sha256, 'failed_generation_modified_revision');
    return { before, after, statements: [], completed: false };
  }
  requireEvidence(observation.failureCode === null && observation.afterRevision === observation.beforeRevision
    + observation.sectionIds.length && observation.modelCalls.length === 3
    && observation.modelCalls.every(call => call.responseJson !== null && call.errorCode === null)
    && observation.modelStampBefore === observation.modelStampAfter, 'generation_completion_mismatch');
  const [planCall, draftCall, reviewCall] = observation.modelCalls;
  const plan = JSON.parse(planCall.responseJson), draft = JSON.parse(draftCall.responseJson);
  const review = JSON.parse(reviewCall.responseJson);
  const userInput = call => {
    const messages = JSON.parse(call.requestJson);
    requireEvidence(Array.isArray(messages) && messages.length === 2
      && messages[0].role === 'system' && messages[1].role === 'user', 'model_messages_invalid');
    return JSON.parse(messages[1].content);
  };
  const planInput = userInput(planCall), draftInput = userInput(draftCall), reviewInput = userInput(reviewCall);
  const targetIds = values => values.map(value => value.id).sort();
  requireEvidence(key(targetIds(planInput.targets)) === key([...observation.sectionIds].sort())
    && key(targetIds(plan.sections)) === key([...observation.sectionIds].sort())
    && key(targetIds(draft.sections)) === key([...observation.sectionIds].sort())
    && key(draftInput.plan) === key(plan)
    && key(reviewInput.draft) === key(draft)
    && key(reviewInput.evidence) === key(draftInput), 'model_phase_input_mismatch');
  requireEvidence(Array.isArray(planInput.entries) && Array.isArray(draftInput.entries),
    'model_offered_inventory_missing');
  const offered = new Set(planInput.entries.map(entry => referenceKey(wikiReference.parse(entry.ref))));
  const draftOffered = new Set(draftInput.entries.map(entry => referenceKey(wikiReference.parse(entry.ref))));
  requireEvidence(offered.size === planInput.entries.length && draftOffered.size === draftInput.entries.length
    && [...draftOffered].every(ref => offered.has(ref))
    && plan.sections.every(section => section.statements.every(ref => ref.kind === 'unknown'
      || offered.has(referenceKey(ref)) && draftOffered.has(referenceKey(ref)))),
  'model_reference_not_offered');
  const statements = [];
  for (const sectionId of observation.sectionIds) {
    const section = after.sections.find(value => value.id === sectionId);
    requireEvidence(section && section.owner === 'assistant' && section.status === 'current'
      && section.scientificExplanation, 'generated_explanation_missing');
    const supplied = draft.sections.find(value => value.id === sectionId)?.statements;
    const allowed = new Set(plan.sections.find(value => value.id === sectionId).statements.map(referenceKey));
    requireEvidence(Array.isArray(supplied) && supplied.length === section.scientificExplanation.statements.length,
      'generated_statement_inventory_mismatch');
    section.scientificExplanation.statements.forEach((statement, statementIndex) => {
      const raw = supplied[statementIndex];
      requireEvidence(raw.text.trim() === statement.text && raw.kind === statement.kind
        && key(raw.references) === key(statement.references)
        && statement.references.every(ref => allowed.has(referenceKey(ref))), 'generated_text_not_model_output');
      const suggestions = review.reviews.filter(value => value.sectionId === sectionId && value.statementIndex === statementIndex);
      requireEvidence(suggestions.length === 1 && suggestions[0].support === statement.semanticSupport,
        'model_review_receipt_mismatch');
      statements.push({ sectionId, statementIndex, text: statement.text,
        textHash: generatedWikiSha256(statement.text), statement });
    });
  }
  requireEvidence(review.reviews.length === statements.length, 'model_review_inventory_mismatch');
  const events = observation.processingEventsJson.map(value => JSON.parse(value))
    .filter(value => value.stage === 'wiki_compile');
  const started = events.filter(value => value.state === 'started');
  const ready = events.filter(value => value.state === 'ready');
  requireEvidence(started.length === 1 && ready.length === 1 && ready[0].spanId === started[0].spanId
    && ready[0].context?.project_id === observation.projectId
    && ready[0].inputCount === observation.sectionIds.length
    && ready[0].outputCount === observation.sectionIds.length, 'wiki_processing_receipt_mismatch');
  return { before, after, statements, completed: true };
}

function citationObservation(item, registry) {
  const entries = item.statement.references.map(ref => registry.get(referenceKey(ref)));
  if (entries.some(entry => !entry)) return { valid: false, reason: 'unknown-or-stale-scientific-reference' };
  const expected = new Map();
  for (const entry of entries) {
    for (const proof of entry.proofs.filter(proof => proof.locator !== null)) {
      const locator = proof.locator;
      if (!locator.objectId || !identityFields.every(field => locator[field] === entry.ir.identity[field])) {
        return { valid: false, reason: 'source-locator-identity-mismatch' };
      }
      const ref = { ...entry.ir.identity, paperIrHash: entry.source.paperIR.sha256,
        generationId: entry.source.index.id, objectId: locator.objectId, objectType: proof.objectType, locator };
      expected.set(key(ref), ref);
    }
  }
  const actual = item.statement.sourceRefs;
  const valid = actual.length > 0 && actual.length === expected.size
    && new Set(actual.map(key)).size === actual.length && actual.every(ref => expected.has(key(ref)));
  return { valid, reason: valid ? null : 'source-ref-not-original-publication', expectedReferences: [...expected.values()] };
}

// Token boundaries avoid treating 90 as present in 190, or m as present in Method.
// These observations deliberately do not decide subject/predicate association or entailment.
const word = character => character !== undefined && /[\p{L}\p{N}_]/u.test(character);
function mentions(text, literal) {
  if (literal === null) return null;
  for (let at = text.indexOf(literal); at >= 0; at = text.indexOf(literal, at + 1)) {
    if ((!word(literal[0]) || !word(text[at - 1]))
      && (!word(literal.at(-1)) || !word(text[at + literal.length]))) return true;
  }
  return false;
}
const fraction = (numerator, denominator, reason = 'no-applicable-observations') => ({
  value: denominator ? numerator / denominator : null, numerator, denominator,
  nullReason: denominator ? null : reason
});
const emptyQuality = reason => Object.fromEntries([
  'factCoverage', 'factualSupportRate', 'numericAccuracy', 'unitAccuracy', 'conditionAccuracy', 'generatedCitationValidity',
  'incrementalQuality', 'invalidationCoverage', 'ingestionCompletionRate', 'recoveryCompletionRate'
].map(metric => [metric, { value: null, nullReason: reason }]));

function fixtureFacts(reference, sources, statements) {
  if (reference === null) return { facts: [], matches: new Map(), unmatched: statements.length, measured: false };
  unique(reference.facts.map(fact => fact.id), 'duplicate_reference_fact');
  const matches = new Map();
  const facts = reference.facts.map(fact => {
    unique(fact.conditions.map(condition => condition.id), 'duplicate_reference_condition');
    unique(fact.acceptedVariants, 'duplicate_fixture_variant');
    requireEvidence(reference.kind === 'engineering_fixture' || fact.acceptedVariants.length === 0,
      'human_reference_cannot_use_exact_variants');
    requireEvidence(reference.kind !== 'engineering_fixture' || fact.acceptedVariants.length > 0,
      'engineering_fixture_variants_missing');
    const source = sources.find(value => value.source.documentId === fact.documentId);
    requireEvidence(source && source.ir.identity.sourceHash === fact.sourceHash, 'reference_source_mismatch');
    const originalTexts = new Map(source.ir.blocks.map(block => [block.id, block.text]));
    for (const table of source.ir.tables) for (const cell of table.cells) originalTexts.set(cell.id, cell.text);
    requireEvidence(fact.evidence.every(anchor => originalTexts.get(anchor.objectId) === anchor.text),
      'reference_original_anchor_mismatch');
    const selected = statements.filter(item => item.citation.valid && item.statement.references.some(ref =>
      ref.kind !== 'unknown' && ref.source.documentId === fact.documentId));
    const accepted = selected.filter(item => fact.acceptedVariants.includes(item.text)
      && fact.evidence.every(anchor => item.statement.sourceRefs.some(ref => ref.documentId === fact.documentId
        && (ref.objectId === anchor.objectId
          && (!ref.locator.textSpan || ref.locator.textSpan.start === 0 && ref.locator.textSpan.end >= anchor.text.length)
          || source.ir.tables.some(table => table.id === ref.objectId
            && table.cells.some(cell => cell.id === anchor.objectId))))));
    for (const item of accepted) {
      const occurrence = occurrenceKey(item);
      const ids = matches.get(occurrence) ?? new Set();
      ids.add(fact.id); matches.set(occurrence, ids);
    }
    return { factId: fact.id, acceptedOccurrences: accepted.map(item => ({
      sectionId: item.sectionId, statementIndex: item.statementIndex, textHash: item.textHash
    })),
    literalSubjectMention: selected.some(item => mentions(item.text, fact.subject)),
    literalValueMention: fact.value === null ? null : selected.some(item => mentions(item.text, fact.value)),
    literalUnitMention: fact.unit === null ? null : selected.some(item => mentions(item.text, fact.unit)),
    literalConditions: fact.conditions.map(condition => ({
      id: condition.id, mentioned: selected.some(item => mentions(item.text, condition.text))
    })) };
  });
  return { facts, matches, unmatched: statements.filter(item => !matches.has(occurrenceKey(item))).length,
    measured: reference.kind === 'engineering_fixture' && reference.facts.every(fact => fact.acceptedVariants.length > 0) };
}

function humanCalculations(reviewInput, evidenceHash, reference, statements) {
  const metrics = emptyQuality('no-complete-independent-human-review');
  if (reviewInput === null) return { metrics, reviewStatus: 'unmeasured' };
  requireEvidence(reference?.kind === 'human_reference', 'human_reference_required');
  const review = generatedWikiHumanReviewSchema.parse(reviewInput), referenceHash = generatedWikiCanonicalHash(reference);
  requireEvidence(review.artifactHash === evidenceHash && review.referenceHash === referenceHash,
    'human_review_input_hash_mismatch');
  const reviewers = review.annotations.map(annotation => annotation.reviewer);
  unique(reviewers, 'duplicate_human_reviewer');
  requireEvidence(!reviewers.includes(reference.producer), 'human_reviewer_not_independent');
  const contentHash = generatedWikiCanonicalHash({ artifactHash: evidenceHash, referenceHash });
  for (const annotation of [...review.annotations, ...(review.arbitration ? [review.arbitration] : [])]) {
    requireEvidence(annotation.contentHash === contentHash
      && annotation.judgmentHash === generatedWikiCanonicalHash(annotation.judgments), 'human_judgment_hash_mismatch');
    unique(annotation.judgments.statements.map(occurrenceKey), 'duplicate_statement_judgment');
    unique(annotation.judgments.facts.map(value => value.factId), 'duplicate_fact_judgment');
    requireEvidence(annotation.judgments.statements.length === statements.length
      && statements.every(item => annotation.judgments.statements.some(judgment =>
        occurrenceKey(judgment) === occurrenceKey(item) && judgment.textHash === item.textHash)),
    'human_statement_review_incomplete');
    requireEvidence(annotation.judgments.facts.length === reference.facts.length
      && reference.facts.every(fact => annotation.judgments.facts.some(judgment => judgment.factId === fact.id)),
    'human_fact_review_incomplete');
    requireEvidence(annotation.judgments.statements.every(judgment => judgment.citation !== 'supported'
      || statements.some(item => occurrenceKey(item) === occurrenceKey(judgment) && item.citation.valid)),
    'human_citation_integrity_inconsistent');
    for (const fact of annotation.judgments.facts) {
      const expected = reference.facts.find(value => value.id === fact.factId);
      unique(fact.coveredBy.map(occurrenceKey), 'duplicate_fact_coverage');
      requireEvidence((fact.status === 'covered') === (fact.coveredBy.length > 0)
        && fact.coveredBy.every(covered => annotation.judgments.statements.some(judgment =>
          occurrenceKey(judgment) === occurrenceKey(covered) && judgment.support === 'supported'
          && judgment.citation === 'supported'
          && ![judgment.numeric, judgment.unit, judgment.conditions].some(value =>
            ['inaccurate', 'uncertain'].includes(value))
          && (expected.value === null || judgment.numeric === 'accurate')
          && (expected.unit === null || judgment.unit === 'accurate')
          && (expected.conditions.length === 0 || judgment.conditions === 'accurate'))),
      'human_fact_coverage_inconsistent');
    }
  }
  const agreements = new Set(review.annotations.map(annotation => key(annotation.judgments)));
  requireEvidence(agreements.size === 1 || review.arbitration !== null, 'human_arbitration_required');
  if (review.arbitration) requireEvidence(!reviewers.includes(review.arbitration.reviewer)
    && review.arbitration.reviewer !== reference.producer, 'human_arbiter_not_independent');
  const judgments = (review.arbitration ?? review.annotations[0]).judgments;
  const judgedFraction = (values, positive, uncertain) => values.some(value => value === uncertain)
    ? { value: null, nullReason: 'uncertain-human-judgment' } : fraction(values.filter(value => value === positive).length, values.length);
  metrics.factCoverage = judgedFraction(judgments.facts.map(value => value.status), 'covered', 'uncertain');
  metrics.factualSupportRate = judgedFraction(judgments.statements.map(value => value.support), 'supported', 'uncertain');
  metrics.generatedCitationValidity = judgedFraction(judgments.statements.map(value => value.citation), 'supported', 'uncertain');
  for (const [name, field] of [['numericAccuracy', 'numeric'], ['unitAccuracy', 'unit'], ['conditionAccuracy', 'conditions']]) {
    metrics[name] = judgedFraction(judgments.statements.map(value => value[field])
      .filter(value => value !== 'not_applicable'), 'accurate', 'uncertain');
  }
  return { metrics, reviewStatus: 'human-judgment-arithmetic-unqualified',
    reviewerIds: reviewers, arbitrationReviewer: review.arbitration?.reviewer ?? null };
}

/** Raw evidence must first be read independently by the host adapter. This
 * calculator cannot authenticate self-declared provenance or a forged host. */
export function scoreGeneratedScientificWiki({ evidence: evidenceInput, reference: referenceInput = null, humanReview = null }) {
  const evidence = generatedWikiEvidenceSchema.parse(evidenceInput);
  const reference = referenceInput === null ? null : generatedWikiReferenceSchema.parse(referenceInput);
  const output = verifyOutput(evidence);
  unique(evidence.sources.map(source => source.documentId), 'duplicate_source_document');
  const sources = evidence.sources.map(source => sourceRegistry(source, evidence.observation.projectId));
  const registry = new Map(sources.flatMap(source => [...source.entries]));
  const statements = output.statements.map(item => ({ ...item, citation: citationObservation(item, registry) }));
  const facts = fixtureFacts(reference, sources, statements), evidenceHash = generatedWikiCanonicalHash(evidence);
  const duplicateStatements = statements.length - new Set(statements.map(item => key([
    item.text, item.statement.references.map(referenceKey).sort()
  ]))).size;
  const validCitations = statements.filter(item => item.citation.valid).length;
  const literal = name => fraction(facts.facts.filter(fact => fact[name] === true).length,
    facts.facts.filter(fact => fact[name] !== null).length);
  const conditions = facts.facts.flatMap(fact => fact.literalConditions);
  const reviewed = humanCalculations(humanReview, evidenceHash, reference, statements);
  const matchedFacts = facts.facts.filter(fact => fact.acceptedOccurrences.length > 0).length;
  const structuralPass = output.completed && validCitations === statements.length && statements.length > 0;
  return {
    schemaVersion: 1, kind: 'scientific-generated-wiki-engineering-calculation',
    status: 'calculated-unqualified', contract: generatedWikiScoringContract,
    caseId: evidence.observation.caseId, evidenceHash,
    referenceHash: reference === null ? null : generatedWikiCanonicalHash(reference),
    generationStatus: evidence.observation.status, failureCode: evidence.observation.failureCode,
    engineeringPass: structuralPass && (!facts.measured || matchedFacts === facts.facts.length
      && facts.unmatched === 0 && duplicateStatements === 0),
    engineeringMetrics: {
      generationCompletionRate: fraction(Number(output.completed), 1),
      sourceReferenceIntegrityRate: fraction(validCitations, statements.length),
      controlledExactFactMatchRate: facts.measured ? fraction(matchedFacts, facts.facts.length)
        : fraction(0, 0, 'no-complete-closed-fixture-variants'),
      literalSubjectMentionRate: literal('literalSubjectMention'),
      literalValueMentionRate: literal('literalValueMention'),
      literalUnitMentionRate: literal('literalUnitMention'),
      literalConditionMentionRate: fraction(conditions.filter(condition => condition.mentioned).length, conditions.length),
      generatedStatements: statements.length, duplicateGeneratedStatements: duplicateStatements,
      unmatchedGeneratedStatements: facts.measured ? facts.unmatched : null,
      immutableRevisionsRetained: evidence.observation.historicalRevisions.length,
      protectedSectionsRetained: output.before.sections.filter(section =>
        !evidence.observation.sectionIds.includes(section.id)).length
    },
    metrics: reviewed.metrics,
    reviewStatus: reviewed.reviewStatus,
    facts: facts.facts,
    statements: statements.map(({ statement, ...item }) => ({
      ...item, kind: statement.kind, references: statement.references,
      sourceRefs: statement.sourceRefs,
      fixtureMatchedFactIds: [...(facts.matches.get(occurrenceKey(item)) ?? [])],
      productionSupportSuggestion: statement.semanticSupport
    })),
    providerUsage: null, cost: null,
    limitations: [
      'SourceRef integrity resolves captured IR objects and original source hashes; original-PDF semantic support is unmeasured without independent human judgments.',
      'Captured publication/index receipts do not independently validate the full Paper IR schema or recompute every index chunk/relation.',
      'Literal value, unit and condition mentions do not prove association, negation, scientific entailment or complete coverage.',
      'Closed fixture variants test checker boundaries; unmatched output is not automatically an unsupported scientific claim.',
      'Production body, source_validated and semanticSupport never supply truth.',
      'This capture does not measure actual PDF reparse/supersession, full ingestion or crash recovery.',
      'Provider usage/cost, corpus qualification and human provenance authentication are outside this calculator.'
    ],
    scientificBaselineReady: false
  };
}
