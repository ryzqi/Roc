import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { capabilityFixtureResult } from '../adapters/capability/fixture.mjs';
import {
  createScientificVerificationBindings, normalizeScientificModelRequest,
  scientificApplicationContract, scientificContextView, scientificEvidenceView,
  scientificReportCheckSchema, scientificResearchKind, verifyScientificReport, verifyScientificStatements
} from '../lib/scientific-tool-verifier.mjs';
import { handwrittenContext, handwrittenScientificState, handwrittenSearch, plainHash } from './scientific-research-fixture.mjs';

function reportFixture(t, { paperCount = 1, excerpt } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'roc-scientific-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = handwrittenScientificState(root, { paperCount }), { round } = handwrittenSearch(fixture.state);
  const context = handwrittenContext(round), view = scientificContextView(context), bindings = createScientificVerificationBindings();
  const searchId = `scientific-search:${plainHash(round)}`, sources = new Map();
  const sourceStatements = view.evidence.map((evidence, index) => {
    const source = evidence.hits[0].sources[0];
    sources.set(source.sourceId, { evidenceId: evidence.id, text: source.text, sourceLocator: source.locator });
    return { id: `quote-${index + 1}`, kind: 'quote', sourceId: source.sourceId,
      ...(excerpt === undefined ? { selection: 'source' } : { text: excerpt }) };
  });
  bindings.searches.set(searchId, round); bindings.contexts.set(context.id, { searchId, context, sources });
  const args = { searchId, contextId: context.id, statements: sourceStatements };
  const nativeRequest = normalizeScientificModelRequest('research.knowledge.scientificEvidence', args, fixture.projectId, bindings);
  const native = verifyScientificStatements(nativeRequest), projected = scientificEvidenceView(native, args, nativeRequest);
  const request = { schemaVersion: 1, operation: 'scientific-report', inputFiles: [], outputFile: 'report.md',
    title: 'Engineering scientific source report', documentIds: fixture.snapshot.sources.map(source => source.documentId) };
  const publicResult = capabilityFixtureResult(request, {}, [projected]);
  const check = { id: 'report', kind: 'scientific-report', path: request.outputFile, title: request.title,
    documentIds: request.documentIds, minQuotes: paperCount, contract: scientificApplicationContract.hash };
  const research = { kind: scientificResearchKind, documentIds: request.documentIds, contractHash: scientificApplicationContract.hash,
    validatedQuotes: projected.resolvedQuotes.map(quote => ({ ...quote, providedBy: 'validator', contextId: context.id,
      snapshotId: round.snapshot.id, modelVisible: true })),
    observations: [
      { name: 'research.knowledge.scientificContext', status: 'completed', toolCallId: 'context', result: context,
        fullModelDelivery: true, deliveredAt: 4 },
      { name: 'research.knowledge.scientificEvidence', status: 'completed', toolCallId: 'validator', result: native,
        fullModelDelivery: true, deliveredAt: 5 }
    ] };
  const calls = [
    { id: 'read', name: 'read_file', status: 'success', requestIndex: 0 },
    { id: 'search', name: 'research_search_scientific_knowledge', status: 'success', requestIndex: 1 },
    { id: 'context', name: 'read_evidence_context', args: { view: 'scientific' }, status: 'success', requestIndex: 2 },
    { id: 'validator', name: 'research_validate_scientific_evidence', status: 'success', requestIndex: 3 },
    { id: 'write', name: 'write_file', status: 'success', requestIndex: 4, effect: { status: 'succeeded' },
      args: { file_path: '/workspace/report.md', content: publicResult.files['report.md'] } }
  ];
  return { check, output: publicResult.output, artifactBytes: Buffer.from(publicResult.files['report.md']),
    research, calls, request, projected };
}
function checked(fixture, changes = {}) {
  return verifyScientificReport({ check: fixture.check, output: fixture.output, artifactBytes: fixture.artifactBytes,
    research: fixture.research, calls: fixture.calls, ...changes });
}

test('dynamic report accepts full original quotes and a different valid exact excerpt', t => {
  for (const options of [{}, { excerpt: '37' }]) {
    const fixture = reportFixture(t, options), result = checked(fixture);
    assert.equal(result.passed, true); assert.equal(result.citationsValid, true); assert.equal(result.artifactValid, true);
    assert.equal(result.observed.scientificQuality, 'unreviewed'); assert.equal(result.observed.qualityBaselineEligible, false);
    assert(result.citations.every(citation => citation.mapped && citation.valid && !citation.stale));
    assert.equal(fixture.output.engineeringOnly, true); assert.equal(fixture.output.quality, 'unreviewed');
    assert.equal(fixture.output.answer, fixture.output.citations.map(citation => citation.quote).join(' '));
  }
});

test('dynamic report contract rejects extra fields, phases, unsafe paths and unsupported quality labels', t => {
  const fixture = reportFixture(t);
  for (const change of [
    { extra: true }, { inputFor: 'phase' }, { path: '../report.md' }, { path: 'C:report.md' },
    { title: ' title ' }, { title: 'line\nbreak' }, { documentIds: ['document-1', 'document-1'] },
    { minQuotes: 0 }, { contract: 'a'.repeat(64) }
  ]) assert.throws(() => scientificReportCheckSchema.parse({ ...fixture.check, ...change }));
  for (const change of [{ quality: 'reviewed' }, { engineeringOnly: false }, { extra: true }, { answer: 'fabricated' }]) {
    assert.equal(checked(fixture, { output: { ...fixture.output, ...change } }).passed, false);
  }
});

test('model-authored quote text, stale locator, offsets and invented source are independently rejected', t => {
  const fixture = reportFixture(t);
  for (const mutation of [
    citation => { citation.quote = 'Fabricated result.'; },
    citation => { citation.start++; },
    citation => { citation.evidenceId = 'different-evidence'; },
    citation => { citation.sourceLocator.parseHash = 'a'.repeat(64); },
    citation => { citation.sourceId = 'invented-source'; },
    citation => { citation.additional = 'field'; }
  ]) {
    const output = structuredClone(fixture.output); mutation(output.citations[0]);
    const result = checked(fixture, { output });
    assert.equal(result.passed, false); assert.equal(result.citationsValid, false);
  }
  const stale = structuredClone(fixture.output); stale.citations[0].sourceLocator.sourceHash = 'a'.repeat(64);
  assert.equal(checked(fixture, { output: stale }).citations[0].stale, true);
  const foreign = structuredClone(fixture.output); foreign.citations[0].sourceId = 'invented-source';
  assert.equal(checked(fixture, { output: foreign }).citations[0].mapped, false);
});

test('supported tool statuses alone cannot replace actual successful context, validator and durable write calls', t => {
  const fixture = reportFixture(t);
  for (const id of ['context', 'validator', 'write']) {
    assert.equal(checked(fixture, { calls: fixture.calls.filter(call => call.id !== id) }).passed, false);
    const calls = structuredClone(fixture.calls); calls.find(call => call.id === id).status = 'error';
    assert.equal(checked(fixture, { calls }).passed, false);
  }
  const calls = structuredClone(fixture.calls); calls.at(-1).effect.status = 'failed_final';
  assert.equal(checked(fixture, { calls }).passed, false);
  const wrongPath = structuredClone(fixture.calls); wrongPath.at(-1).args.file_path = '/workspace/other.md';
  assert.equal(checked(fixture, { calls: wrongPath }).passed, false);
});

test('context and validation must be fully delivered to the model before the actual report write', t => {
  const fixture = reportFixture(t);
  const invisible = structuredClone(fixture.research); invisible.validatedQuotes[0].modelVisible = false;
  assert.equal(checked(fixture, { research: invisible }).passed, false);
  for (const index of [0, 1]) {
    const research = structuredClone(fixture.research); research.observations[index].fullModelDelivery = false;
    assert.equal(checked(fixture, { research }).passed, false);
  }
  const early = structuredClone(fixture.calls); early.at(-1).requestIndex = 2;
  assert.equal(checked(fixture, { calls: early }).passed, false);
  const lateContext = structuredClone(fixture.research); lateContext.observations[0].deliveredAt = 5;
  assert.equal(checked(fixture, { research: lateContext }).passed, false);
  const lateValidation = structuredClone(fixture.research); lateValidation.observations[1].deliveredAt = 6;
  assert.equal(checked(fixture, { research: lateValidation }).passed, false);
  const missingTime = structuredClone(fixture.research); missingTime.observations[0].deliveredAt = null;
  assert.equal(checked(fixture, { research: missingTime }).passed, false);
  const reordered = [...fixture.calls.slice(0, 2), fixture.calls[3], fixture.calls[2], fixture.calls[4]];
  assert.equal(checked(fixture, { calls: reordered }).passed, false);
  const writeBefore = [...fixture.calls.slice(0, 3), fixture.calls[4], fixture.calls[3]];
  assert.equal(checked(fixture, { calls: writeBefore }).passed, false);
});

test('artifact and write bytes must match exactly while valid citations keep their own metric result', t => {
  const fixture = reportFixture(t), changed = Buffer.concat([fixture.artifactBytes, Buffer.from('\nforeign content')]);
  const result = checked(fixture, { artifactBytes: changed });
  assert.equal(result.passed, false); assert.equal(result.artifactValid, false); assert.equal(result.citationsValid, true);
  assert.equal(checked(fixture, { artifactBytes: null }).passed, false);
  const calls = structuredClone(fixture.calls); calls.at(-1).args.content += '\nforeign content';
  assert.equal(checked(fixture, { calls }).passed, false);
});

test('duplicate, unsorted and incompletely scoped citations fail even with matching report bytes', t => {
  const fixture = reportFixture(t, { paperCount: 2 });
  assert.equal(checked(fixture).passed, true);
  const duplicate = structuredClone(fixture.output); duplicate.citations.push(structuredClone(duplicate.citations[0]));
  duplicate.answer = duplicate.citations.map(citation => citation.quote).join(' ');
  assert.equal(checked(fixture, { output: duplicate }).citationsValid, false);
  const reversed = structuredClone(fixture.output); reversed.citations.reverse();
  reversed.answer = reversed.citations.map(citation => citation.quote).join(' ');
  assert.equal(checked(fixture, { output: reversed }).citationsValid, false);
  const partial = structuredClone(fixture.output); partial.citations.pop(); partial.answer = partial.citations[0].quote;
  assert.equal(checked(fixture, { output: partial, check: { ...fixture.check, minQuotes: 1 } }).citationsValid, false);
  assert.throws(() => checked(fixture, { check: { ...fixture.check, documentIds: ['document-1'] } }),
    /scientific_report_document_scope_changed/u);
});

test('controlled fixture consumes public supported resolved quotes and refuses unvalidated scientific claims', t => {
  const fixture = reportFixture(t);
  for (const mutation of [
    value => { value.canAnswerAsFacts = false; },
    value => { value.answerStatus = 'insufficient_evidence'; },
    value => { value.statements[0].kind = 'claim'; },
    value => { value.statements[0].supportStatus = 'inference'; },
    value => { value.statements[0].text = 'fabricated'; },
    value => { value.resolvedQuotes[0].sourceLocator.documentId = 'foreign'; }
  ]) {
    const projection = structuredClone(fixture.projected); mutation(projection);
    assert.throws(() => capabilityFixtureResult(fixture.request, {}, [projection]), /capability_fixture_scientific/u);
  }
  assert.throws(() => capabilityFixtureResult(fixture.request, {}, []), /capability_fixture_scientific/u);
  assert.throws(() => verifyScientificReport({ ...fixture, research: { ...fixture.research, kind: 'legacy-text-v1' } }),
    /scientific_report_verified_evidence_required/u);
});

test('a text-branch call cannot establish scientific context delivery for a report', t => {
  const fixture = reportFixture(t), calls = structuredClone(fixture.calls);
  calls.find(call => call.id === 'context').args.view = 'text';
  assert.equal(checked(fixture, { calls }).citationsValid, false);
});
