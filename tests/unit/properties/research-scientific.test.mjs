import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import {createHash} from 'node:crypto';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import {fc, property, asyncProperty} from '../../property-support.mjs';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi, scientificSearchFixture} from '../fixtures/scientific-search-fixture.mjs';
import {scientificWikiFixture} from '../fixtures/scientific-wiki-fixture.mjs';

let api, services, explanation, preflight, wiki, trusted, references, pdfBytes;
before(async () => {
  [api, services, explanation, preflight] = await Promise.all([loadScientificSearchApi(),
    ...['scientific-extraction-service', 'wiki-scientific-explanation', 'submission-preflight'].map(name => importTypeScriptModule(
      `src/main/plugins/research/${name}.ts`, {platform: 'node', external: ['@napi-rs/canvas', 'pdfjs-dist/legacy/build/pdf.mjs', 'pdf-lib', 'yauzl', 'fast-xml-parser'], tempDir: '.runtime/tmp'}))]);
  wiki = await scientificWikiFixture(api, services); const job = await wiki.publishKnowledge(); trusted = await wiki.readKnowledge();
  references = [{kind: 'fact', source: {documentId: wiki.document.id, generationId: job.id}, id: trusted.knowledge.facts[0].id}];
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([500, 600]).drawText('Data availability: retained.', {font, size: 12, x: 20, y: 550}); pdfBytes = await pdf.save();
});
after(async () => {await wiki?.finish(); await api?.dispose();});
const hash = value => createHash('sha256').update(value).digest('hex');
const word = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'), {minLength: 1, maxLength: 30}).map(xs => xs.join(''));

property(['8ee2b3d'], 'Chinese-prefixed numeric explanations bind every generated quantity to its own recorded unit',
  [fc.integer({min: 1, max: 100000}), fc.constantFrom('秒', 'FLOPs', 'flops', 'kg/m^2', '°C', 'kWh'),
    fc.constantFrom('测得', '结果为', '耗时', '质量为')], (value, unit, prefix) => {
    const basis = structuredClone({knowledge: [trusted]}), fact = basis.knowledge[0].knowledge.facts[0];
    fact.value.raw = String(value); fact.value.rawUnit = unit;
    fact.evidence[0].quote = `Measured ${value} ${unit}.`; fact.evidence[1].quote = `Another setting ${value + 1}.`;
    const validate = text => explanation.validateWikiExplanation({text, kind: 'paraphrase', references}, basis, 'supported');
    const valid = validate(`${prefix}${value} ${unit}。`);
    assert.equal(valid.validation, 'review_required'); assert.equal(valid.scientificApproval, 'unreviewed');
    assert.throws(() => validate(`${prefix}${value + 1} ${unit}。`), /wiki_explanation_numeric_invalid/u);
    assert.throws(() => validate(`${prefix}${value} ${unit === '秒' ? 'kg' : '秒'}。`), /wiki_explanation_numeric_invalid/u);
  });

asyncProperty(['7502620'], 'generated object-channel eligibility excludes every disabled table, figure and equation chunk',
  [fc.array(fc.boolean(), {minLength: 1, maxLength: 30}), fc.constantFrom('table', 'figure', 'equation')], async (eligibility, channel) => {
    const f = await scientificSearchFixture(api, {embedded: false});
    try {
      const papers = await f.router.snapshots.capture(f.project.id, [f.generation], new AbortController().signal);
      const plan = {query: '', objects: {tableNumbers: [], figureNumbers: [], equationNumbers: []}, filters: {metrics: [], datasets: []}};
      const original = f.router.object(papers, plan, channel, 100).candidates;
      assert.ok(original.length > 0);
      const allowed = new Set();
      for (const [index, chunk] of papers[0].chunks.entries()) {
        chunk.retrieval = eligibility[index % eligibility.length]; if (chunk.retrieval) allowed.add(chunk.id);
      }
      const result = f.router.object(papers, plan, channel, 100).candidates;
      assert.deepEqual(result.map(c => c.chunkId).sort(), original.filter(c => allowed.has(c.chunkId)).map(c => c.chunkId).sort());
      assert.ok(result.every(c => allowed.has(c.chunkId)));
    } finally {await f.close();}
  }, {numRuns: 20});

function profile(paths) {
  const snapshot = {schemaVersion: 1, id: 'profile-version', profileId: 'profile', version: 1,
    request: {projectId: 'project', requestId: 'policy', profileId: null, parent: null,
      profile: {journal: 'Fixture', articleType: 'Article', submissionStage: 'initial', version: '1', revisionDate: '2026-11-22',
        dateAuthority: 'human_transcription', retrievedAt: '2026-11-22T00:00:00.000Z', rules: [{id: 'refs', label: 'References',
          sourceUrl: 'https://example.org/guide', excerpt: 'Synthetic fixture.', authority: 'required', kind: 'reference_count', maximum: 100}]},
      requirements: {maximumPages: 2, anonymous: false, requiredDeclarations: ['Data availability'], minimumEditableTables: 0, supplementPaths: paths}},
    requestHash: 'a'.repeat(64), actor: {kind: 'user', id: 'window:73'}, recordedAt: '2026-11-22T00:00:00.000Z'};
  return {snapshot, snapshotHash: hash(JSON.stringify(snapshot))};
}
asyncProperty(['b54eaec'], 'copied supplemental files retain generated logical identities bound to actual bytes without publishing private paths',
  [word, fc.uint8Array({minLength: 1, maxLength: 1000})], async (name, raw) => {
    const logical = `${name}.csv`, copied = `extras/${logical}`, bytes = Buffer.from(raw);
    const input = {profile: profile([logical, copied]), pdf: pdfBytes,
      journalChecks: [{ruleId: 'refs', status: 'pass', subjectIds: [], detail: 'Exact saved source count'}]};
    const correct = await preflight.inspectSubmissionPreflight({...input, files: [{path: copied, logicalPath: logical, bytes}]});
    assert.equal(correct.checks.find(c => c.kind === 'supplements').status, 'pass');
    assert.equal(correct.files[0].sha256, hash(bytes)); assert.equal(correct.files[0].logicalPathHash, hash(logical));
    assert.equal(JSON.stringify(correct).includes(logical), false);
    const unbound = await preflight.inspectSubmissionPreflight({...input, files: [{path: copied, bytes}]});
    assert.equal(unbound.checks.find(c => c.kind === 'supplements').status, 'fail'); assert.notEqual(unbound.reportHash, correct.reportHash);
    await assert.rejects(preflight.inspectSubmissionPreflight({...input, files: [{path: `extras/other-${logical}`, logicalPath: logical, bytes}]}), /file_mapping_invalid/u);
  }, {numRuns: 24});
