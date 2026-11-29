import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';
import { loadScientificSearchApi } from '../../tests/unit/fixtures/scientific-search-fixture.mjs';
import { scientificWikiFixture, wikiModelFactory } from '../../tests/unit/fixtures/scientific-wiki-fixture.mjs';
import {
  readGeneratedScientificWikiEvidence, scoreGeneratedScientificWikiDatabase
} from '../adapters/scientific-generated-wiki.mjs';
import { generatedWikiSha256 } from '../lib/scientific-generated-wiki-scoring.mjs';

let api, services, capture;
before(async () => {
  [api, services, capture] = await Promise.all([
    loadScientificSearchApi(),
    importTypeScriptModule('src/main/plugins/research/scientific-extraction-service.ts',
      { platform: 'node', external: ['@napi-rs/canvas'], tempDir: '.runtime/tmp' }),
    importTypeScriptModule('evaluation/runtime/generated-scientific-wiki.ts',
      { platform: 'node', external: ['@napi-rs/canvas'], tempDir: '.runtime/tmp' })
  ]);
});
after(() => api?.dispose());

const known = 'Original baseline reports F1 of 90 (unit: %). Experimental conditions remain unknown.';
const alternative = 'Experimental conditions remain unknown; Original baseline reports F1 of 90 (unit: %).';
const fixtureId = 'controlled-production-wiki-parser-objects/1';

// The PDF is real and parseResearchDocument runs, but the reused fixture replaces
// parser blocks/table objects and manually publishes extraction candidates.
// Controlled model responses exercise the real Wiki service; no model quality,
// PDF table fidelity or extraction inference is established by this fixture.
function controlledFactory(text) {
  return wikiModelFactory(async call => {
    const input = JSON.parse(call.messages[1].content);
    if (call.options.name === 'wiki_scientific_synthesis') {
      const entry = input.entries.find(value => value.kind === 'fact' && value.value.factType === 'experimental_result');
      assert.ok(entry, 'The visible production basis must offer a result fact.');
      return { sections: input.targets.map(target => ({
        id: target.id, goal: 'Explain the recorded result and preserve unknown conditions.',
        unresolvedQuestions: ['Which experimental conditions remain unreported?'], statements: [entry.ref]
      })) };
    }
    if (call.options.name === 'wiki_scientific_explanation') return {
      sections: input.plan.sections.map(section => ({
        id: section.id, statements: [{ text, kind: 'paraphrase', references: section.statements }]
      }))
    };
    assert.equal(call.options.name, 'wiki_scientific_support');
    return { reviews: input.draft.sections.flatMap(section => section.statements.map((_, statementIndex) => ({
      sectionId: section.id, statementIndex, support: 'uncertain'
    }))) };
  }, { stamp: () => 'controlled-generated-wiki-model/1' });
}

function independentReference(f) {
  const table = f.ir.tables[0];
  const anchor = text => {
    const cell = table.cells.find(value => value.text === text);
    assert.ok(cell, `Controlled source object ${text} is missing.`);
    return { objectId: cell.id, text };
  };
  return { schemaVersion: 1, kind: 'engineering_fixture', producer: 'independent-generated-wiki-fixture-author',
    facts: [{ id: 'baseline-f1', documentId: f.document.id, sourceHash: generatedWikiSha256(f.bytes),
      subject: 'Original baseline', value: '90', unit: '%',
      conditions: [{ id: 'unknown-conditions', text: 'unknown' }],
      evidence: [anchor('Original baseline'), anchor('F1 (%)'), anchor('90')],
      acceptedVariants: [known, alternative] }] };
}

async function produce(text, caseId) {
  const f = await scientificWikiFixture(api, services);
  try {
    const page = await f.stalePage();
    const observation = await capture.captureGeneratedScientificWiki({
      db: f.db, repository: f.repository, factory: controlledFactory(text),
      fixtureId, caseId, projectId: f.project.id, pageId: page.page.id, sectionIds: ['results']
    });
    const databasePath = join(f.root, 'generated-wiki-evaluation.sqlite');
    await f.db.backup(databasePath);
    const input = { databasePath, libraryRoot: f.root, observation, reference: independentReference(f) };
    return { f, page, input, observation };
  } catch (error) { await f.finish(); throw error; }
}

test('production Wiki generation persists controlled valid alternatives and the host independently rereads source evidence', async () => {
  for (const [index, text] of [known, alternative].entries()) {
    const result = await produce(text, `generated-wiki-valid-${index}`);
    const { f, observation, input } = result;
    try {
      assert.equal(observation.status, 'published');
      assert.equal(observation.afterRevision, observation.beforeRevision + 1);
      assert.deepEqual(observation.modelCalls.map(call => call.name),
        ['wiki_scientific_synthesis', 'wiki_scientific_explanation', 'wiki_scientific_support']);
      const { evidence, scoring } = scoreGeneratedScientificWikiDatabase(input);
      assert.equal(scoring.engineeringPass, true);
      assert.equal(scoring.engineeringMetrics.generationCompletionRate.value, 1);
      assert.equal(scoring.engineeringMetrics.sourceReferenceIntegrityRate.value, 1);
      assert.equal(scoring.engineeringMetrics.controlledExactFactMatchRate.value, 1);
      assert.equal(scoring.statements[0].text, text);
      assert.equal(scoring.statements[0].productionSupportSuggestion, 'uncertain');
      assert.equal(scoring.metrics.factCoverage.value, null);
      assert.equal(scoring.metrics.numericAccuracy.value, null);
      assert.equal(scoring.scientificBaselineReady, false);
      const after = JSON.parse(evidence.after.json), beforePage = JSON.parse(evidence.before.json);
      assert.deepEqual(after.sections.find(section => section.id === 'human'),
        beforePage.sections.find(section => section.id === 'human'));
      assert.equal(scoring.engineeringMetrics.immutableRevisionsRetained, observation.beforeRevision);
      assert.equal(evidence.sources[0].originalSha256, generatedWikiSha256(f.bytes));
      assert.ok(scoring.statements[0].sourceRefs.every(ref => ref.generationId === f.generation.id));
    } finally { await f.finish(); }
  }
});

test('persisted host factual appendices cannot give a generic or wrong-unit generated statement fixture coverage', async () => {
  for (const [index, text] of [
    'This interpretation needs independent review.',
    'Original baseline reports F1 of 90 (unit: seconds). Experimental conditions remain unknown.'
  ].entries()) {
    const { f, input, observation } = await produce(text, `generated-wiki-body-shortcut-${index}`);
    try {
      assert.equal(observation.status, 'published');
      const { evidence, scoring } = scoreGeneratedScientificWikiDatabase(input);
      const section = JSON.parse(evidence.after.json).sections.find(value => value.id === 'results');
      assert.match(section.body, /原始数值：90/u);
      assert.match(section.body, /原始单位：%/u);
      assert.equal(scoring.engineeringPass, false);
      assert.equal(scoring.engineeringMetrics.controlledExactFactMatchRate.value, 0);
      assert.equal(scoring.engineeringMetrics.literalUnitMentionRate.value, 0);
      assert.equal(scoring.statements[0].text, text);
      assert.equal(scoring.metrics.factualSupportRate.value, null);
    } finally { await f.finish(); }
  }
});

test('a production-rejected numeric draft preserves old revisions and retains the failed generation denominator', async () => {
  const { f, input, observation } = await produce(
    'Original baseline reports F1 of 190 (unit: %). Experimental conditions remain unknown.',
    'generated-wiki-invalid-number');
  try {
    assert.equal(observation.status, 'failed');
    assert.equal(observation.failureCode, 'wiki_explanation_numeric_invalid');
    assert.equal(observation.afterRevision, observation.beforeRevision);
    assert.equal(observation.afterSnapshotHash, observation.beforeSnapshotHash);
    const { scoring } = scoreGeneratedScientificWikiDatabase(input);
    assert.equal(scoring.engineeringPass, false);
    assert.equal(scoring.engineeringMetrics.generationCompletionRate.denominator, 1);
    assert.equal(scoring.engineeringMetrics.generationCompletionRate.value, 0);
    assert.equal(scoring.engineeringMetrics.controlledExactFactMatchRate.value, 0);
    assert.equal(scoring.metrics.factCoverage.value, null);
    assert.deepEqual(scoring.statements, []);
  } finally { await f.finish(); }
});

test('the readonly host rejects missing calls, changed persisted model text, history, relational rows and original file bytes', async () => {
  const { f, input, observation } = await produce(known, 'generated-wiki-corruption-boundaries');
  try {
    const tamperedCall = structuredClone(observation);
    tamperedCall.modelCalls[1].responseJson += ' ';
    assert.throws(() => scoreGeneratedScientificWikiDatabase({ ...input, observation: tamperedCall }), /model_call_hash_mismatch/);
    const missingCall = structuredClone(observation);
    missingCall.modelCalls.pop();
    assert.throws(() => scoreGeneratedScientificWikiDatabase({ ...input, observation: missingCall }), /generation_completion_mismatch/);

    const writer = new Database(input.databasePath, { fileMustExist: true });
    try {
      const old = writer.prepare('SELECT snapshot_json FROM research_wiki_revisions WHERE page_id=? AND revision=1')
        .pluck().get(observation.pageId);
      const alteredOld = JSON.parse(old);
      alteredOld.reason = 'human';
      writer.prepare('UPDATE research_wiki_revisions SET snapshot_json=? WHERE page_id=? AND revision=1')
        .run(JSON.stringify(alteredOld), observation.pageId);
      assert.throws(() => scoreGeneratedScientificWikiDatabase(input), /immutable_history_changed/);
      writer.prepare('UPDATE research_wiki_revisions SET snapshot_json=? WHERE page_id=? AND revision=1')
        .run(old, observation.pageId);

      const stored = writer.prepare('SELECT snapshot_json FROM research_wiki_revisions WHERE page_id=? AND revision=?')
        .pluck().get(observation.pageId, observation.afterRevision);
      const changed = JSON.parse(stored);
      changed.sections.find(section => section.id === 'results').scientificExplanation.statements[0].text = alternative;
      const changedJson = JSON.stringify(changed);
      writer.prepare('UPDATE research_wiki_revisions SET snapshot_json=? WHERE page_id=? AND revision=?')
        .run(changedJson, observation.pageId, observation.afterRevision);
      assert.throws(() => scoreGeneratedScientificWikiDatabase(input), /revision_binding_mismatch/);
      const forgedObservation = { ...structuredClone(observation), afterSnapshotHash: generatedWikiSha256(changedJson) };
      assert.throws(() => scoreGeneratedScientificWikiDatabase({ ...input, observation: forgedObservation }),
        /generated_text_not_model_output/);
      writer.prepare('UPDATE research_wiki_revisions SET snapshot_json=? WHERE page_id=? AND revision=?')
        .run(stored, observation.pageId, observation.afterRevision);

      const activeRow = writer.prepare(`SELECT f.* FROM research_paper_facts f
        JOIN research_paper_extraction_jobs j ON j.id=f.generation_id
        WHERE j.publication='active' LIMIT 1`).get();
      writer.prepare("UPDATE research_paper_facts SET fact_type='limitation' WHERE generation_id=? AND id=?")
        .run(activeRow.generation_id, activeRow.id);
      assert.throws(() => readGeneratedScientificWikiEvidence(input), /scientific_row_relational_identity_mismatch/);
      writer.prepare('UPDATE research_paper_facts SET fact_type=? WHERE generation_id=? AND id=?')
        .run(activeRow.fact_type, activeRow.generation_id, activeRow.id);

      const evidenceRow = writer.prepare(`SELECT e.* FROM research_paper_fact_evidence e
        JOIN research_paper_extraction_jobs j ON j.id=e.generation_id
        WHERE j.publication='active' LIMIT 1`).get();
      writer.prepare('UPDATE research_paper_fact_evidence SET snapshot_hash=? WHERE generation_id=? AND fact_id=? AND ordinal=?')
        .run('f'.repeat(64), evidenceRow.generation_id, evidenceRow.fact_id, evidenceRow.ordinal);
      assert.throws(() => readGeneratedScientificWikiEvidence(input), /fact_evidence_relational_mismatch/);
      writer.prepare('UPDATE research_paper_fact_evidence SET snapshot_hash=? WHERE generation_id=? AND fact_id=? AND ordinal=?')
        .run(evidenceRow.snapshot_hash, evidenceRow.generation_id, evidenceRow.fact_id, evidenceRow.ordinal);
    } finally { writer.close(); }

    const changedSource = Buffer.from(f.bytes);
    changedSource[20] ^= 1;
    await writeFile(f.source, changedSource);
    assert.throws(() => scoreGeneratedScientificWikiDatabase(input), /original_source_hash_mismatch/);
    await writeFile(f.source, f.bytes);

    const irPath = join(f.root, f.data.paperIR.path), irBytes = await readFile(irPath);
    await writeFile(irPath, Buffer.concat([irBytes, Buffer.from(' ')]));
    assert.throws(() => scoreGeneratedScientificWikiDatabase(input), /publication_ir_mismatch/);
    await writeFile(irPath, irBytes);
    assert.equal(scoreGeneratedScientificWikiDatabase(input).scoring.engineeringPass, true);
  } finally { await f.finish(); }
});
