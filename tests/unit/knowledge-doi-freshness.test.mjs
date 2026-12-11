import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import Database from 'better-sqlite3';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const options = {platform: 'node', tempDir: resolve('.runtime')};
const [{ResearchKnowledgeRepository}, {applyResearchDatabaseSchema}] = await Promise.all([
  importTypeScriptModule('src/main/plugins/research/knowledge-repository.ts', options),
  importTypeScriptModule('src/main/infrastructure/database-schemas.ts', {...options, external: ['better-sqlite3']})
]);
const now = () => '2026-12-11T00:00:00.000Z';
const repository = db => new ResearchKnowledgeRepository(db, () => {}, now);
const route = (repo, query, projectId = 'a') => repo.searchKnowledge({request: {
  query, projectId, limit: 10, embeddingConfigId: null
}, vector: null}).ranking.route.documentId;

function createCorpus(db) {
  db.pragma('foreign_keys=ON');
  applyResearchDatabaseSchema(db, now);
  const project = db.prepare(`INSERT INTO research_projects
    (id,title,description,status,current_stage,created_at,updated_at) VALUES (?,?,'','active','reading',?,?)`);
  for (const id of ['a', 'b']) project.run(id, id, now(), now());
  return repository(db);
}

function insert(repo, id, projectId, title, identifier) {
  const content = `${title} body`;
  repo.upsertFromSource({id, projectId, sourceType: 'note', sourceId: id, title, content,
    chunks: [{content, locator: 'p1'}], embeddingPolicy: 'none'}, {identifier});
}

function replaceDoi(db, id, identifier) {
  db.prepare('UPDATE research_knowledge_documents SET metadata_json=? WHERE id=?').run(JSON.stringify({identifier}), id);
}

test('DOI memo keeps raw substring, Unicode, wildcard, title ambiguity and project semantics', () => {
  const db = new Database(':memory:');
  try {
    const repo = createCorpus(db);
    const doi = '10.43210/KATÉ9999_%♻';
    insert(repo, 'local', 'a', 'Local source title', 'https://doi.org/10.1111/nested/10.43210/KATÉ9999_%♻trailing');
    insert(repo, 'foreign', 'b', 'Other project title', doi);
    insert(repo, 'near', 'a', 'Near match title', '10.43210/KATÉ9999_X♻');
    insert(repo, 'global', null, 'Shared source title', '10.43210/global�');
    assert.equal(route(repo, doi), 'local', 'raw substring inside a nested DOI must still resolve');
    assert.equal(route(repo, doi), 'local', 'warm result matches the live lexical result');
    assert.equal(route(repo, doi, 'b'), 'foreign');
    assert.equal(route(repo, doi, null), null, 'two visible DOI sources are ambiguous');
    assert.equal(route(repo, doi, null), null, 'ambiguity is memoized only within this scope');
    assert.equal(route(repo, doi, 'other'), null);
    assert.equal(route(repo, `Local source title ${doi}`), 'local');
    assert.equal(route(repo, `Near match title ${doi}`), null, 'a warm DOI cannot hide distinct title evidence');
    assert.equal(route(repo, '10.43210/KATÉ9999X%♻'), null, 'underscore is not a SQL wildcard');
    assert.equal(route(repo, '10.43210/KATÉ9999_X♻'), 'near');
    assert.equal(route(repo, '10.43210/global�'), 'global');
    assert.equal(route(repo, '10.43210/global\uD800'), null, 'a bound replacement character must not create a hit');
    assert.equal(route(repo, 'Shared source title'), 'global');
  } finally {db.close();}
});

test('writable transactions see their own updates without caching rolled-back DOI membership', () => {
  const db = new Database(':memory:');
  try {
    const repo = createCorpus(db);
    const before = '10.43210/old-1234', staged = '10.43210/staged-5678';
    insert(repo, 'original', 'a', 'Scoped source title', before);
    assert.equal(route(repo, before), 'original');
    assert.equal(route(repo, staged), null);
    assert.throws(db.transaction(() => {
      replaceDoi(db, 'original', staged);
      assert.equal(route(repo, before), null);
      assert.equal(route(repo, staged), 'original');
      db.prepare("UPDATE research_knowledge_documents SET project_id='b' WHERE id='original'").run();
      assert.equal(route(repo, staged, 'a'), null);
      assert.equal(route(repo, staged, 'b'), 'original');
      throw new Error('rollback_fixture');
    }), /rollback_fixture/u);
    assert.equal(route(repo, before), 'original');
    assert.equal(route(repo, staged), null);
    assert.equal(route(repo, staged, 'b'), null);
    db.transaction(() => replaceDoi(db, 'original', staged))();
    assert.equal(route(repo, before), null);
    assert.equal(route(repo, staged), 'original');
    db.prepare("DELETE FROM research_knowledge_documents WHERE id='original'").run();
    assert.equal(route(repo, staged), null);
  } finally {db.close();}
});

test('readonly WAL lookups use the same pinned snapshot and invalidate after external commits only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'roc-doi-freshness-'));
  const db = new Database(join(dir, 'knowledge.sqlite'));
  let reader;
  try {
    db.pragma('journal_mode=WAL');
    const writerRepo = createCorpus(db), old = '10.12345/old-1234', next = '10.12345/new-6789';
    insert(writerRepo, 'item', 'a', 'Only source title', old);
    reader = new Database(db.name, {readonly: true, fileMustExist: true});
    const repo = repository(reader);
    assert.equal(route(repo, old), 'item');
    assert.equal(route(repo, next), null);
    reader.transaction(() => {
      assert.equal(route(repo, old), 'item');
      db.transaction(() => replaceDoi(db, 'item', next))();
      assert.equal(route(repo, old), 'item', 'a concurrent commit must not mix snapshots');
      assert.equal(route(repo, next), null);
    })();
    assert.equal(route(repo, old), null);
    assert.equal(route(repo, next), 'item');
    db.prepare("UPDATE research_knowledge_documents SET project_id='b' WHERE id='item'").run();
    assert.equal(route(repo, next, 'a'), null);
    assert.equal(route(repo, next, 'b'), 'item');
    db.prepare("DELETE FROM research_knowledge_documents WHERE id='item'").run();
    assert.equal(route(repo, next, 'b'), null);
    assert.deepEqual(reader.prepare("SELECT name FROM temp.sqlite_schema WHERE name LIKE 'roc_knowledge_doi%'").all(), []);
  } finally {reader?.close(); db.close(); rmSync(dir, {recursive: true, force: true});}
});

test('unrelated writes do not rebuild any DOI index and warm exact matches skip raw metadata scans', () => {
  let liveScans = 0, indexStatements = 0;
  const db = new Database(':memory:', {verbose: sql => {
    if (sql.includes('AS doi_metadata')) liveScans++;
    if (/\b(?:CREATE|DELETE FROM|INSERT OR IGNORE INTO)\s+[^;]*roc_knowledge_doi/u.test(sql)) indexStatements++;
  }});
  try {
    const repo = createCorpus(db), doi = '10.12345/probe-1234', absent = '10.12345/missing-9876';
    insert(repo, 'probe', 'a', 'Measured source title', doi);
    assert.equal(route(repo, doi), 'probe');
    assert.equal(route(repo, doi), 'probe');
    assert.equal(route(repo, absent), null);
    assert.equal(route(repo, absent), null);
    assert.equal(liveScans, 2, 'positive and negative warm entries need no metadata read');
    db.prepare("UPDATE research_projects SET description='Unrelated event' WHERE id='a'").run();
    assert.equal(route(repo, doi), 'probe');
    assert.equal(route(repo, doi), 'probe');
    assert.equal(liveScans, 3, 'a stale epoch needs one scoped live scan, not an index build');
    for (let index = 0; index < 64; index++) assert.equal(route(repo, `10.12345/absent-${index}`), null);
    const before = liveScans;
    assert.equal(route(repo, '10.12345/absent-63'), null);
    assert.equal(liveScans, before, 'most recently used result is retained');
    assert.equal(route(repo, doi), 'probe');
    assert.equal(liveScans, before + 1, 'the oldest exact match is evicted from the bounded memo');
    assert.equal(indexStatements, 0);
  } finally {db.close();}
});
