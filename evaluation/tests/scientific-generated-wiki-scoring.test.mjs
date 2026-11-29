import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generatedWikiCanonicalHash, generatedWikiHash, generatedWikiSha256, scoreGeneratedScientificWiki
} from '../lib/scientific-generated-wiki-scoring.mjs';

const original = 'Method A reports F1 of 90% on Dataset C, test split, under 10 runs.';
const alternative = 'On the Dataset C test split and with 10 runs, Method A reports 90% F1.';
const raw = value => {
  const json = JSON.stringify(value);
  return { json, sha256: generatedWikiSha256(json) };
};
const setRaw = (target, value) => Object.assign(target, raw(value));
const parse = target => JSON.parse(target.json);

// Independent source/publication shapes for calculator boundary tests.
// These do not execute a parser, model, Wiki worker or original-PDF resolver.
function fixture({ texts = [original], support = 'uncertain', referenceDocument = 'document-1',
  referenceGeneration = 'extraction-1' } = {}) {
  const projectId = 'project-1', sourceHash = generatedWikiSha256(original);
  const identity = { paperId: 'paper-1', documentId: 'document-1', knowledgeDocumentId: 'document:parse-1',
    parseId: 'parse-1', sourceHash, parseHash: generatedWikiSha256('controlled-parse'),
    parserFingerprint: generatedWikiSha256('controlled-parser') };
  const locator = { documentId: identity.documentId, parseId: identity.parseId,
    knowledgeDocumentId: identity.knowledgeDocumentId, blockId: 'body', sourceHash,
    parseHash: identity.parseHash, parserFingerprint: identity.parserFingerprint,
    rawLocator: 'page 1 body', objectId: 'block:parse-1:body',
    locations: [{ page: 1, bbox: [0, 0, 100, 20], coordinateOrigin: 'TOPLEFT' }] };
  const proposal = { kind: 'text', blockId: 'body', start: 0, end: original.length, quote: original };
  const evidenceSource = { proposal, identity, locator: { ...locator, textSpan: { start: 0, end: original.length } },
    quote: original, tableId: null, rowId: null, row: null, column: null, cellId: null };
  const tableId = 'table:parse-1:result', tableBlockId = 'result-table';
  const tableLocator = objectId => ({ ...locator, blockId: tableBlockId, objectId });
  const header = { id: 'cell:parse-1:header', originalId: 'header', blockId: tableBlockId, row: 0, column: 0,
    sourceLocator: tableLocator('cell:parse-1:header'), text: 'F1 (%)' };
  const cell = { id: 'cell:parse-1:result', originalId: 'result', blockId: tableBlockId, row: 1, column: 0,
    sourceLocator: tableLocator('cell:parse-1:result'), text: '90' };
  const cellProposal = value => ({ kind: 'table_cell', tableId, cellId: value.id, raw: value.text });
  const cellSource = value => ({ proposal: cellProposal(value), identity, locator: value.sourceLocator,
    quote: value.text, tableId, rowId: `${tableId}/row/${value.row}`,
    row: value.row, column: value.column, cellId: value.id });
  const ir = { schemaVersion: 2, version: 'roc-paper-ir/2.2', identity,
    metadata: { title: 'Controlled original', authors: [], doi: null, year: 2026 },
    blocks: [{ id: locator.objectId, blockId: 'body', sourceLocator: locator, text: original },
      { id: 'block:parse-1:result-table', blockId: tableBlockId,
        sourceLocator: tableLocator('block:parse-1:result-table'), text: 'Method A F1 (%) 90' }],
    tables: [{ id: tableId, blockId: tableBlockId, sourceLocator: tableLocator(tableId), cells: [header, cell],
      data: { columns: [{ index: 0, unit: '%', headerCellIds: ['header'] }] } }],
    figures: [], equations: [], algorithms: [] };
  const paperIR = raw(ir);
  paperIR.bytes = Buffer.byteLength(paperIR.json);
  const irReceipt = { version: ir.version, path: 'original-ir.json', sha256: paperIR.sha256,
    size: paperIR.bytes, identity, metadata: ir.metadata, indexedBlocksHash: generatedWikiSha256(original) };
  const conditions = { datasetId: null, datasetVersion: 'unknown', split: 'test',
    metricId: null, baselineId: null, budget: '10 runs', other: { dataset: 'Dataset C' } };
  const candidate = { id: 'result-candidate', factType: 'contribution', subjectEntityId: null,
    predicate: 'Reports F1', objectEntityId: null, value: { raw: '90', unit: '%', unitEvidence: [cellProposal(header)] },
    conditions, conditionEvidence: [{ field: 'split', key: null, evidence: [proposal] }],
    table: { tableId, row: 1, cellId: cell.id }, evidence: [proposal, cellProposal(cell)], confidence: 0.8 };
  const fact = { id: 'fact-1', candidateId: candidate.id, projectId, paperId: identity.paperId,
    documentId: identity.documentId, generationId: 'extraction-1', factType: candidate.factType,
    subjectEntityId: null, predicate: candidate.predicate, objectEntityId: null,
    value: { raw: '90', normalized: '0.9', rawUnit: '%', unit: 'ratio', unitEvidence: [cellSource(header)] },
    conditions, conditionEvidence: [{ field: 'split', key: null, evidence: [evidenceSource] }],
    table: { ...candidate.table, rowId: `${tableId}/row/1` }, evidence: [evidenceSource, cellSource(cell)], confidence: 0.8,
    status: 'source_validated', scientificApproval: 'unreviewed', comparisonStatus: 'requires_review' };
  const bundle = { entities: [], facts: [fact], relations: [] };
  const chunksHash = generatedWikiSha256('chunks'), relationsHash = generatedWikiSha256('relations');
  const extractionSnapshot = { projectId, source: { generationId: 'index-1', storageProjectId: null,
    paperIR: irReceipt, embedding: null, chunksHash, relationsHash, ownerHash: generatedWikiSha256('owner') },
    config: { extractorVersion: 'controlled/1', promptVersion: 'controlled/1',
      model: { provider: 'controlled', modelId: 'controlled', model: 'controlled', revision: 'controlled/1' },
      inputTokens: 16000, batchTokens: 8000 },
    aliasesHash: generatedWikiSha256('aliases'), resolution: { aliases: [], targets: [] } };
  const source = { documentId: identity.documentId, originalSha256: sourceHash,
    originalBytes: Buffer.byteLength(original), paperIR,
    index: { id: 'index-1', status: 'active', snapshot: raw({ projectId: null,
      source: { kind: 'library' }, paperIR: irReceipt }), chunksHash, relationsHash },
    extraction: { id: 'extraction-1', projectId, documentId: identity.documentId, sourceGenerationId: 'index-1',
      status: 'published', publication: 'active', snapshot: raw(extractionSnapshot),
      candidates: raw({ entities: [], facts: [candidate], relations: [] }),
      inputHash: generatedWikiHash({ projectId, paperIR: irReceipt,
        config: extractionSnapshot.config, aliasesHash: extractionSnapshot.aliasesHash }),
      resultHash: generatedWikiHash(bundle) },
    entities: [], facts: [raw(fact)], relations: [] };
  const ref = { kind: 'fact', source: { documentId: referenceDocument, generationId: referenceGeneration }, id: fact.id };
  const sourceRef = { ...identity, paperIrHash: paperIR.sha256, generationId: 'index-1',
    objectId: locator.objectId, objectType: 'block', locator: evidenceSource.locator };
  const cellRef = value => ({ ...identity, paperIrHash: paperIR.sha256, generationId: 'index-1',
    objectId: value.id, objectType: 'table_cell', locator: value.sourceLocator });
  const drafts = texts.map(text => ({ text, kind: 'paraphrase', references: [ref] }));
  const statements = drafts.map(draft => ({ ...draft, sourceRefs: [sourceRef, cellRef(cell), cellRef(header)],
    validation: 'review_required', semanticSupport: support, scientificApproval: 'unreviewed' }));
  const human = { id: 'human', body: 'Keep the human note and all its ownership.', owner: 'human', status: 'current' };
  const before = raw({ pageId: 'wiki-1', revision: 1, reason: 'compile',
    sections: [{ id: 'results', owner: 'assistant', status: 'stale', body: 'An old interpretation.' }, human] });
  const after = raw({ pageId: 'wiki-1', revision: 2, reason: 'assistant',
    sections: [human, { id: 'results', owner: 'assistant', status: 'current',
      body: `Host-owned full fact appendix: ${original}`,
      scientificExplanation: { version: 1, goal: 'Explain the controlled result.',
        unresolvedQuestions: [], statements } }] });
  const plan = { sections: [{ id: 'results', goal: 'Explain the controlled result.', statements: [ref] }] };
  const draft = { sections: [{ id: 'results', statements: drafts }] };
  const draftInput = { plan, entries: [{ ref }] };
  const review = { reviews: texts.map((_, statementIndex) => ({ sectionId: 'results', statementIndex, support })) };
  const messages = content => [{ role: 'system', content: 'Frozen controlled production call.' },
    { role: 'user', content: JSON.stringify(content) }];
  const call = (sequence, name, request, response) => {
    const schemaJson = JSON.stringify({ type: 'object', title: name }), requestJson = JSON.stringify(messages(request));
    const responseJson = JSON.stringify(response);
    return { sequence, name, schemaJson, schemaHash: generatedWikiSha256(schemaJson),
      requestJson, requestHash: generatedWikiSha256(requestJson),
      responseJson, responseHash: generatedWikiSha256(responseJson), errorCode: null, elapsedMs: 1 };
  };
  const context = { project_id: projectId };
  const observation = { schemaVersion: 1, kind: 'controlled-production-generated-wiki',
    caseId: 'controlled-case-1', fixtureId: 'independent-calculator-shapes/1', projectId, pageId: 'wiki-1',
    sectionIds: ['results'], beforeRevision: 1, afterRevision: 2,
    beforeSnapshotHash: before.sha256, afterSnapshotHash: after.sha256,
    historicalRevisions: [{ revision: 1, sha256: before.sha256 }],
    status: 'published', failureCode: null, modelStampBefore: null, modelStampAfter: null,
    modelCalls: [
      call(1, 'wiki_scientific_synthesis', { targets: [{ id: 'results' }], entries: [{ ref }] }, plan),
      call(2, 'wiki_scientific_explanation', draftInput, draft),
      call(3, 'wiki_scientific_support', { draft, evidence: draftInput }, review)
    ],
    processingEventsJson: [
      JSON.stringify({ stage: 'wiki_compile', state: 'started', spanId: 'controlled-span', context, inputCount: 1 }),
      JSON.stringify({ stage: 'wiki_compile', state: 'ready', spanId: 'controlled-span', context, inputCount: 1, outputCount: 1 })
    ], elapsedMs: 3, providerUsage: null };
  const evidence = { schemaVersion: 1, observation, before, after,
    historicalRevisions: [{ revision: 1, sha256: before.sha256 }, { revision: 2, sha256: after.sha256 }],
    sources: [source] };
  const reference = { schemaVersion: 1, kind: 'engineering_fixture', producer: 'independent-fixture-author',
    facts: [{ id: 'gold-result', documentId: identity.documentId, sourceHash,
      subject: 'Method A', value: '90', unit: '%',
      conditions: [{ id: 'dataset', text: 'Dataset C' }, { id: 'split', text: 'test' }, { id: 'budget', text: '10 runs' }],
      evidence: [{ objectId: locator.objectId, text: original }], acceptedVariants: [original, alternative] }] };
  return { evidence, reference };
}

function mutateAfter(input, mutate) {
  const after = parse(input.evidence.after);
  mutate(after);
  setRaw(input.evidence.after, after);
  input.evidence.observation.afterSnapshotHash = input.evidence.after.sha256;
  input.evidence.historicalRevisions[1].sha256 = input.evidence.after.sha256;
}

function mutateCallInput(input, callIndex, mutate) {
  const call = input.evidence.observation.modelCalls[callIndex], messages = JSON.parse(call.requestJson);
  const content = JSON.parse(messages[1].content);
  mutate(content);
  messages[1].content = JSON.stringify(content);
  call.requestJson = JSON.stringify(messages);
  call.requestHash = generatedWikiSha256(call.requestJson);
}

function humanReview(input, { support = 'supported', citation = 'supported', disagreement = false } = {}) {
  input.reference.kind = 'human_reference';
  input.reference.facts.forEach(fact => { fact.acceptedVariants = []; });
  const statements = parse(input.evidence.after).sections.find(section => section.id === 'results').scientificExplanation.statements;
  const judgments = {
    statements: statements.map((statement, statementIndex) => ({ sectionId: 'results', statementIndex,
      textHash: generatedWikiSha256(statement.text), support, citation,
      numeric: 'accurate', unit: 'accurate', conditions: 'accurate' })),
    facts: [{ factId: 'gold-result', status: support === 'supported' && citation === 'supported' ? 'covered' : 'omitted',
      coveredBy: support === 'supported' && citation === 'supported' ? [{ sectionId: 'results', statementIndex: 0 }] : [] }]
  };
  const artifactHash = generatedWikiCanonicalHash(input.evidence), referenceHash = generatedWikiCanonicalHash(input.reference);
  const contentHash = generatedWikiCanonicalHash({ artifactHash, referenceHash });
  const annotation = (reviewer, values = judgments) => ({ reviewer, reviewedAt: '2026-11-30T00:00:00Z',
    contentHash, judgmentHash: generatedWikiCanonicalHash(values), judgments: structuredClone(values) });
  const other = structuredClone(judgments);
  if (disagreement) { other.statements[0].support = 'uncertain'; other.facts[0] = { factId: 'gold-result', status: 'uncertain', coveredBy: [] }; }
  return { schemaVersion: 1, kind: 'human_reviewed', artifactHash, referenceHash,
    annotations: [annotation('reviewer-1'), annotation('reviewer-2', other)], arbitration: null };
}

test('known-good and independently declared alternative forms pass engineering boundaries without quality claims', () => {
  for (const text of [original, alternative]) {
    const result = scoreGeneratedScientificWiki(fixture({ texts: [text] }));
    assert.equal(result.engineeringPass, true);
    assert.equal(result.engineeringMetrics.controlledExactFactMatchRate.value, 1);
    assert.equal(result.engineeringMetrics.sourceReferenceIntegrityRate.value, 1);
    assert.equal(result.statements[0].text, text);
    assert.equal(result.metrics.factCoverage.value, null);
    assert.equal(result.metrics.generatedCitationValidity.value, null);
    assert.equal(result.reviewStatus, 'unmeasured');
    assert.equal(result.scientificBaselineReady, false);
  }
});

test('host factual appendices and self-supplied support suggestions never score as generated facts', () => {
  for (const support of ['supported', 'uncertain', 'unsupported']) {
    const input = fixture({ texts: ['This is an unreviewed interpretation.'], support });
    const result = scoreGeneratedScientificWiki(input);
    assert.equal(result.engineeringPass, false);
    assert.equal(result.engineeringMetrics.controlledExactFactMatchRate.value, 0);
    assert.equal(result.engineeringMetrics.literalValueMentionRate.value, 0);
    assert.equal(result.engineeringMetrics.literalUnitMentionRate.value, 0);
    assert.equal(result.engineeringMetrics.literalConditionMentionRate.value, 0);
    assert.equal(result.metrics.factualSupportRate.value, null);
    assert.equal(result.statements[0].productionSupportSuggestion, support);
  }
});

for (const [name, text, missingLiteral] of [
  ['number', original.replace('90%', '190%'), 'literalValueMentionRate'],
  ['unit', original.replace('90%', '90 seconds'), 'literalUnitMentionRate'],
  ['condition', original.replace('Dataset C, test split, under 10 runs', 'Dataset D, training split, under 20 runs'), 'literalConditionMentionRate'],
  ['subject swap', original.replace('Method A', 'Method B'), 'literalSubjectMentionRate'],
  ['negation', original.replace('reports', 'does not report'), null],
  ['unsupported added conclusion', `${original} This proves universal optimality.`, null]
]) {
  test(`${name} does not match a complete controlled fact; literal mentions remain explicitly insufficient`, () => {
    const result = scoreGeneratedScientificWiki(fixture({ texts: [text], support: 'supported' }));
    assert.equal(result.engineeringPass, false);
    assert.equal(result.engineeringMetrics.controlledExactFactMatchRate.value, 0);
    assert.equal(result.engineeringMetrics.unmatchedGeneratedStatements, 1);
    if (missingLiteral) assert.equal(result.engineeringMetrics[missingLiteral].value, 0);
    assert.equal(result.metrics.factCoverage.value, null);
  });
}

test('every extra statement stays in the output inventory and duplicate statements cannot increase coverage', () => {
  const extra = scoreGeneratedScientificWiki(fixture({ texts: [original, 'The method is best in every setting.'] }));
  assert.equal(extra.engineeringPass, false);
  assert.equal(extra.engineeringMetrics.generatedStatements, 2);
  assert.equal(extra.engineeringMetrics.unmatchedGeneratedStatements, 1);
  const duplicate = scoreGeneratedScientificWiki(fixture({ texts: [original, original] }));
  assert.equal(duplicate.engineeringPass, false);
  assert.equal(duplicate.engineeringMetrics.controlledExactFactMatchRate.denominator, 1);
  assert.equal(duplicate.engineeringMetrics.controlledExactFactMatchRate.numerator, 1);
  assert.equal(duplicate.engineeringMetrics.duplicateGeneratedStatements, 1);
});

test('wrong paper, retired extraction identity and an index/extraction generation mixup fail reference integrity', () => {
  for (const options of [{ referenceDocument: 'other-paper' }, { referenceGeneration: 'retired-extraction' }]) {
    const result = scoreGeneratedScientificWiki(fixture(options));
    assert.equal(result.engineeringPass, false);
    assert.equal(result.engineeringMetrics.sourceReferenceIntegrityRate.value, 0);
  }
  const input = fixture();
  mutateAfter(input, page => { page.sections[1].scientificExplanation.statements[0].sourceRefs[0].generationId = 'extraction-1'; });
  const result = scoreGeneratedScientificWiki(input);
  assert.equal(result.engineeringMetrics.sourceReferenceIntegrityRate.value, 0);
  assert.equal(result.engineeringPass, false);
});

test('original source bytes, IR bytes, publication rows and reference anchors are independently hash/identity bound', () => {
  const missing = fixture();
  delete missing.evidence.sources[0].originalSha256;
  assert.throws(() => scoreGeneratedScientificWiki(missing));
  const originalChanged = fixture();
  originalChanged.evidence.sources[0].originalSha256 = generatedWikiSha256('different source');
  assert.throws(() => scoreGeneratedScientificWiki(originalChanged), /original_source_hash_mismatch/);
  const irChanged = fixture();
  irChanged.evidence.sources[0].paperIR.json += ' ';
  assert.throws(() => scoreGeneratedScientificWiki(irChanged), /raw_snapshot_hash_mismatch/);
  const publicationChanged = fixture();
  publicationChanged.evidence.sources[0].facts[0].json += ' ';
  assert.throws(() => scoreGeneratedScientificWiki(publicationChanged), /raw_snapshot_hash_mismatch/);
  const anchorChanged = fixture();
  anchorChanged.reference.facts[0].evidence[0].text = 'A forged gold quotation.';
  assert.throws(() => scoreGeneratedScientificWiki(anchorChanged), /reference_original_anchor_mismatch/);
});

test('rehashing a forged publication quote does not make it original source evidence', () => {
  const input = fixture(), source = input.evidence.sources[0], fact = parse(source.facts[0]);
  fact.evidence[0].proposal.quote = 'Forged quotation with the same locator.';
  const candidates = parse(source.extraction.candidates);
  candidates.facts[0].evidence[0].quote = fact.evidence[0].proposal.quote;
  setRaw(source.extraction.candidates, candidates);
  setRaw(source.facts[0], fact);
  source.extraction.resultHash = generatedWikiHash({ entities: [], facts: [fact], relations: [] });
  assert.throws(() => scoreGeneratedScientificWiki(input), /original_text_mismatch/);
});

test('missing generation, model-output mismatch, no-op revisions and forged support receipts are invalid evidence', () => {
  const missingCall = fixture();
  missingCall.evidence.observation.modelCalls.pop();
  assert.throws(() => scoreGeneratedScientificWiki(missingCall), /generation_completion_mismatch/);
  const differentText = fixture();
  mutateAfter(differentText, page => { page.sections[1].scientificExplanation.statements[0].text = alternative; });
  assert.throws(() => scoreGeneratedScientificWiki(differentText), /generated_text_not_model_output/);
  const noOp = fixture();
  noOp.evidence.after = structuredClone(noOp.evidence.before);
  noOp.evidence.observation.afterRevision = 1;
  noOp.evidence.observation.afterSnapshotHash = noOp.evidence.before.sha256;
  noOp.evidence.historicalRevisions.pop();
  assert.throws(() => scoreGeneratedScientificWiki(noOp), /generation_completion_mismatch/);
  const support = fixture();
  mutateAfter(support, page => { page.sections[1].scientificExplanation.statements[0].semanticSupport = 'supported'; });
  assert.throws(() => scoreGeneratedScientificWiki(support), /model_review_receipt_mismatch/);
});

test('human/unselected prose and every prior immutable revision remain protected', () => {
  const human = fixture();
  mutateAfter(human, page => { page.sections[0].body = 'Collateral change.'; });
  assert.throws(() => scoreGeneratedScientificWiki(human), /unselected_or_human_section_changed/);
  const history = fixture();
  history.evidence.historicalRevisions[0].sha256 = generatedWikiSha256('rewritten old revision');
  assert.throws(() => scoreGeneratedScientificWiki(history), /immutable_history_changed/);
  const missing = fixture();
  missing.evidence.historicalRevisions.shift();
  assert.throws(() => scoreGeneratedScientificWiki(missing), /immutable_history_changed/);
  const collateral = fixture();
  mutateAfter(collateral, page => { page.sections.push({ id: 'unrequested', owner: 'assistant', status: 'current', body: 'Extra work.' }); });
  assert.throws(() => scoreGeneratedScientificWiki(collateral), /section_inventory_changed/);
});

test('failed generations retain a completion denominator and do not acquire a success-shaped semantic score', () => {
  const input = fixture();
  input.evidence.observation.status = 'failed';
  input.evidence.observation.failureCode = 'wiki_context_budget';
  input.evidence.observation.modelCalls = [];
  input.evidence.observation.afterRevision = 1;
  input.evidence.observation.afterSnapshotHash = input.evidence.before.sha256;
  input.evidence.after = structuredClone(input.evidence.before);
  input.evidence.historicalRevisions.pop();
  const result = scoreGeneratedScientificWiki(input);
  assert.equal(result.engineeringPass, false);
  assert.equal(result.engineeringMetrics.generationCompletionRate.denominator, 1);
  assert.equal(result.engineeringMetrics.generationCompletionRate.value, 0);
  assert.equal(result.engineeringMetrics.controlledExactFactMatchRate.value, 0);
  assert.equal(result.metrics.factCoverage.value, null);
  assert.equal(result.failureCode, 'wiki_context_budget');
});

test('complete independent human judgments accept alternate meanings without exact fixture forms', () => {
  const input = fixture({ texts: ['Under the stated test conditions, the F1 result for Method A is ninety percent.'] });
  const review = humanReview(input);
  const result = scoreGeneratedScientificWiki({ ...input, humanReview: review });
  assert.equal(result.engineeringMetrics.literalValueMentionRate.value, 0);
  assert.equal(result.metrics.factCoverage.value, 1);
  assert.equal(result.metrics.numericAccuracy.value, 1);
  assert.equal(result.metrics.generatedCitationValidity.value, 1);
  assert.equal(result.reviewStatus, 'human-judgment-arithmetic-unqualified');
  assert.equal(result.scientificBaselineReady, false);
});

test('human judgments cover every extra output statement and can reject self-supported prose', () => {
  const input = fixture({ texts: [original, 'The method is universally optimal.'], support: 'supported' });
  const review = humanReview(input);
  for (const annotation of review.annotations) {
    annotation.judgments.statements[1].support = 'unsupported';
    annotation.judgments.statements[1].citation = 'unsupported';
    annotation.judgments.statements[1].numeric = 'not_applicable';
    annotation.judgments.statements[1].unit = 'not_applicable';
    annotation.judgments.statements[1].conditions = 'not_applicable';
    annotation.judgmentHash = generatedWikiCanonicalHash(annotation.judgments);
  }
  const result = scoreGeneratedScientificWiki({ ...input, humanReview: review });
  assert.equal(result.metrics.factCoverage.value, 1);
  assert.equal(result.metrics.factualSupportRate.value, 0.5);
  assert.equal(result.metrics.generatedCitationValidity.value, 0.5);
});

test('human review cannot omit output, move to another text, reuse the producer or hide disagreement', () => {
  for (const mutation of ['missing-statement', 'wrong-text', 'producer', 'disagreement']) {
    const input = fixture(), review = humanReview(input, { disagreement: mutation === 'disagreement' });
    if (mutation === 'missing-statement') {
      review.annotations[0].judgments.statements = [];
      review.annotations[0].judgmentHash = generatedWikiCanonicalHash(review.annotations[0].judgments);
    } else if (mutation === 'wrong-text') {
      review.annotations[0].judgments.statements[0].textHash = generatedWikiSha256('unrelated output');
      review.annotations[0].judgmentHash = generatedWikiCanonicalHash(review.annotations[0].judgments);
    } else if (mutation === 'producer') review.annotations[0].reviewer = input.reference.producer;
    assert.throws(() => scoreGeneratedScientificWiki({ ...input, humanReview: review }),
      /human_(statement_review_incomplete|reviewer_not_independent|arbitration_required)/);
  }
});

test('a third independent arbiter resolves disagreements; uncertain labels stay null', () => {
  const input = fixture(), review = humanReview(input, { disagreement: true });
  review.arbitration = { ...structuredClone(review.annotations[1]), reviewer: 'independent-arbiter' };
  const result = scoreGeneratedScientificWiki({ ...input, humanReview: review });
  assert.equal(result.metrics.factCoverage.value, null);
  assert.equal(result.metrics.factCoverage.nullReason, 'uncertain-human-judgment');
  assert.equal(result.metrics.factualSupportRate.value, null);
});

test('structured human bindings survive JSON property order without accepting edited judgments', () => {
  const input = fixture(), review = humanReview(input);
  for (const annotation of review.annotations) {
    annotation.judgments.facts[0] = { coveredBy: annotation.judgments.facts[0].coveredBy,
      status: 'covered', factId: 'gold-result' };
  }
  assert.equal(scoreGeneratedScientificWiki({ ...input, humanReview: review }).metrics.factCoverage.value, 1);
  review.annotations[0].judgments.statements[0].unit = 'inaccurate';
  assert.throws(() => scoreGeneratedScientificWiki({ ...input, humanReview: review }), /human_judgment_hash_mismatch/);
});

test('covered human facts cannot mark a required number, unit or condition not applicable', () => {
  for (const dimension of ['numeric', 'unit', 'conditions']) {
    const input = fixture(), review = humanReview(input);
    for (const annotation of review.annotations) {
      annotation.judgments.statements[0][dimension] = 'not_applicable';
      annotation.judgmentHash = generatedWikiCanonicalHash(annotation.judgments);
    }
    assert.throws(() => scoreGeneratedScientificWiki({ ...input, humanReview: review }), /human_fact_coverage_inconsistent/);
  }
});

test('human judgments cannot overrule an independently invalid original source reference', () => {
  const input = fixture({ referenceGeneration: 'retired-extraction' }), review = humanReview(input);
  assert.throws(() => scoreGeneratedScientificWiki({ ...input, humanReview: review }), /human_citation_integrity_inconsistent/);
});

test('the generated plan must select references actually offered during both model phases', () => {
  const notOffered = fixture();
  mutateCallInput(notOffered, 0, content => { content.entries = []; });
  assert.throws(() => scoreGeneratedScientificWiki(notOffered), /model_reference_not_offered/);
  const missingDraftEvidence = fixture();
  mutateCallInput(missingDraftEvidence, 1, content => { content.entries = []; });
  mutateCallInput(missingDraftEvidence, 2, content => { content.evidence.entries = []; });
  assert.throws(() => scoreGeneratedScientificWiki(missingDraftEvidence), /model_reference_not_offered/);
  const changedReviewEvidence = fixture();
  mutateCallInput(changedReviewEvidence, 2, content => { content.evidence.entries = []; });
  assert.throws(() => scoreGeneratedScientificWiki(changedReviewEvidence), /model_phase_input_mismatch/);
});

test('an unrelated current citation from the same paper cannot give closed fixture fact coverage', () => {
  const input = fixture(), source = input.evidence.sources[0], ir = parse(source.paperIR), table = ir.tables[0];
  const ref = { kind: 'object', source: { documentId: source.documentId, generationId: source.extraction.id },
    id: table.id, objectType: 'Table' };
  mutateAfter(input, page => {
    const statement = page.sections[1].scientificExplanation.statements[0];
    statement.references = [ref];
    statement.sourceRefs = [{ ...ir.identity, paperIrHash: source.paperIR.sha256, generationId: source.index.id,
      objectId: table.id, objectType: 'table', locator: table.sourceLocator }];
  });
  const [planCall, draftCall] = input.evidence.observation.modelCalls;
  const plan = JSON.parse(planCall.responseJson), draft = JSON.parse(draftCall.responseJson);
  plan.sections[0].statements = [ref];
  draft.sections[0].statements[0].references = [ref];
  for (const [call, response] of [[planCall, plan], [draftCall, draft]]) {
    call.responseJson = JSON.stringify(response);
    call.responseHash = generatedWikiSha256(call.responseJson);
  }
  const draftInput = { plan, entries: [{ ref }] };
  mutateCallInput(input, 0, content => { content.entries = [{ ref }]; });
  mutateCallInput(input, 1, content => { Object.assign(content, draftInput); });
  mutateCallInput(input, 2, content => { Object.assign(content, { draft, evidence: draftInput }); });
  const result = scoreGeneratedScientificWiki(input);
  assert.equal(result.engineeringMetrics.sourceReferenceIntegrityRate.value, 1);
  assert.equal(result.engineeringMetrics.controlledExactFactMatchRate.value, 0);
  assert.equal(result.engineeringPass, false);
});

test('an incomplete closed fixture cannot silently become a structural pass', () => {
  const input = fixture();
  input.reference.facts[0].acceptedVariants = [];
  assert.throws(() => scoreGeneratedScientificWiki(input), /engineering_fixture_variants_missing/);
});

test('rehashed publication values, units, conditions and locators remain bound to original proposals', () => {
  for (const mutation of [
    fact => { fact.value.raw = '190'; },
    fact => { fact.value.rawUnit = 'seconds'; },
    fact => { fact.conditions.split = 'training'; },
    fact => { fact.conditionEvidence = []; },
    fact => { fact.subjectEntityId = 'some-other-method'; },
    fact => { fact.table.row = 2; }
  ]) {
    const input = fixture(), source = input.evidence.sources[0], fact = parse(source.facts[0]);
    mutation(fact); setRaw(source.facts[0], fact);
    source.extraction.resultHash = generatedWikiHash({ entities: [], facts: [fact], relations: [] });
    assert.throws(() => scoreGeneratedScientificWiki(input),
      /fact_(value_proposal_mismatch|original_unit_mismatch|condition_proposal_mismatch|condition_evidence_mismatch|candidate_identity_mismatch|original_result_cell_mismatch)/);
  }
  const input = fixture(), ir = parse(input.evidence.sources[0].paperIR);
  ir.tables[0].cells[0].sourceLocator.parseId = 'another-parse';
  setRaw(input.evidence.sources[0].paperIR, ir);
  input.evidence.sources[0].paperIR.bytes = Buffer.byteLength(input.evidence.sources[0].paperIR.json);
  assert.throws(() => scoreGeneratedScientificWiki(input), /ir_locator_identity_mismatch/);
  const changedCoordinates = fixture(), source = changedCoordinates.evidence.sources[0], fact = parse(source.facts[0]);
  fact.evidence[1].row = 2;
  setRaw(source.facts[0], fact);
  source.extraction.resultHash = generatedWikiHash({ entities: [], facts: [fact], relations: [] });
  assert.throws(() => scoreGeneratedScientificWiki(changedCoordinates), /evidence_original_coordinates_mismatch/);
});
