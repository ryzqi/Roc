import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';

let api;
before(async () => {api = await loadResearchTestApi();});
after(() => api?.dispose());

function entries(count, prefix = 'Paged paper') {
  return Array.from({length: count}, (_, index) => {
    const metadata = {id: `${prefix}-${index}`, source: 'local', externalId: `${prefix}-${index}`, doi: null,
      title: `${prefix} ${index}`, authors: ['Fixture Author'], abstract: null, publishedYear: 2026,
      citationCount: null, url: null, openAccessUrl: null,
      importedAt: '2026-11-03T00:00:00.000Z', updatedAt: '2026-11-03T00:00:00.000Z'};
    return {metadata, bibliography: {...api.bibliographyFromRecord(metadata, new Set()), citationKey: `fixture${index}`}};
  });
}
const request = projectId => ({projectId, query: '', includeArchived: false, limit: 200, cursor: null});

test('list hydration uses a bounded number of SQL statements and preserves every project association', async () => {
  const f = createResearchFixture(api);
  try {
    const imported = f.repository.library.import(entries(40), f.project.id, {flush: false, notify: false}).items;
    const other = f.repository.createProject({title: 'Other association', description: '', workspacePath: '/tmp/roc-other-association'});
    f.db.prepare('INSERT INTO research_library_projects(item_id,project_id) VALUES (?,?)').run(imported[0].id, other.id);
    const expected = imported.map(item => f.repository.library.get(item.id)).sort((a, b) => a.id.localeCompare(b.id));
    const prepare = f.db.prepare;
    let statements = 0;
    f.db.prepare = function (...args) {statements++; return prepare.apply(this, args);};
    try {
      const page = f.repository.library.listPage(request(f.project.id));
      assert.deepEqual(page.items, expected);
      assert.equal(page.total, expected.length);
      assert.ok(statements <= 4, `one page prepared ${statements} statements for ${expected.length} items`);
      statements = 0;
      assert.deepEqual(f.repository.library.list(request(f.project.id)), expected);
      assert.ok(statements <= 3, `legacy list prepared ${statements} statements for ${expected.length} items`);
    } finally {f.db.prepare = prepare;}
    f.db.prepare('DELETE FROM research_library_projects WHERE item_id=? AND project_id=?').run(imported[0].id, other.id);
    assert.deepEqual(f.repository.library.listPage(request(f.project.id)).items.find(item => item.id === imported[0].id).projectIds,
      [f.project.id], 'association changes must be visible on the next read');
    f.db.prepare('UPDATE research_library SET metadata_json=? WHERE id=?').run('{invalid', imported[0].id);
    assert.throws(() => f.repository.library.listPage(request(f.project.id)), /research_library_storage_invalid/);
  } finally {await f.close();}
});

test('library keyset pages traverse more than 200 rows with tied timestamps and preserve the legacy contract', async () => {
  const f = createResearchFixture(api);
  try {
    const imported = f.repository.library.import(entries(437), f.project.id, {flush: false, notify: false}).items;
    const first = f.repository.library.listPage(request(f.project.id));
    assert.equal(first.items.length, 200);
    assert.equal(first.total, 437);
    assert.equal(first.hasMore, true);
    assert.deepEqual(first.nextCursor, {updatedAt: first.items.at(-1).updatedAt, id: first.items.at(-1).id});
    const second = f.repository.library.listPage({...request(f.project.id), cursor: first.nextCursor});
    const third = f.repository.library.listPage({...request(f.project.id), cursor: second.nextCursor});
    assert.equal(second.items.length, 200);
    assert.equal(third.items.length, 37);
    assert.equal(third.total, 437);
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, null);
    const ids = [...first.items, ...second.items, ...third.items].map(item => item.id);
    assert.deepEqual(ids, imported.map(item => item.id).sort());
    assert.deepEqual(f.repository.library.list(request(f.project.id)), first.items);
    assert.deepEqual(f.repository.library.listPage({...request(f.project.id), cursor: {updatedAt: '1900', id: 'end'}}),
      {items: [], total: 437, hasMore: false, nextCursor: null});
  } finally {await f.close();}
});

test('pagination counts and filters the complete library by project, archive, literal query and citation key', async () => {
  const f = createResearchFixture(api);
  try {
    const imported = f.repository.library.import(entries(205), f.project.id, {flush: false, notify: false}).items;
    f.repository.library.import(entries(3, 'Other project'), null, {flush: false, notify: false});
    const special = entries(1, 'Literal 100%_\\')[0];
    special.bibliography.citationKey = 'uniqueCitationMatch';
    const [item] = f.repository.library.import([special], f.project.id, {flush: false, notify: false}).items;
    f.repository.library.archive(imported[0].id, imported[0].revision, true);
    assert.equal(f.repository.library.listPage(request(f.project.id)).total, 205);
    assert.equal(f.repository.library.listPage({...request(f.project.id), includeArchived: true}).total, 206);
    assert.equal(f.repository.library.listPage(request(null)).total, 208);
    for (const query of ['100%_\\', 'uniqueCitationMatch']) {
      const page = f.repository.library.listPage({...request(f.project.id), query, limit: 1});
      assert.deepEqual(page.items.map(row => row.id), [item.id]);
      assert.equal(page.total, 1); assert.equal(page.hasMore, false); assert.equal(page.nextCursor, null);
    }
    assert.equal(f.repository.library.listPage({...request(f.project.id), query: 'Other project'}).total, 0);
    assert.throws(() => f.repository.library.listPage(request('missing-project')), /research_project_not_found/);
  } finally {await f.close();}
});

test('keyset continuation does not shift when an earlier row is archived or a new row is inserted', async () => {
  const f = createResearchFixture(api);
  try {
    f.repository.library.import(entries(230), f.project.id, {flush: false, notify: false});
    const first = f.repository.library.listPage(request(f.project.id));
    const expectedTail = f.repository.library.listPage({...request(f.project.id), cursor: first.nextCursor}).items;
    const previous = first.items.at(-1);
    f.repository.library.archive(previous.id, previous.revision, true);
    const [inserted] = f.repository.library.import(entries(1, 'New arrival'), f.project.id, {flush: false, notify: false}).items;
    f.db.prepare('UPDATE research_library SET updated_at = ? WHERE id = ?').run('2026-11-23T00:00:00.000Z', inserted.id);
    const next = f.repository.library.listPage({...request(f.project.id), cursor: first.nextCursor});
    assert.deepEqual(next.items, expectedTail);
    assert.equal(next.total, 230);
    assert.equal(next.hasMore, false);
    assert.equal(f.repository.library.listPage(request(f.project.id)).items[0].id, inserted.id);
  } finally {await f.close();}
});

test('tolerant metadata and citation searches share complete pagination totals while preserving originals and scope', async () => {
  const f = createResearchFixture(api);
  try {
    const imported = f.repository.library.import(entries(213, 'Multi‑Agent 注意力機制'), f.project.id, {flush: false, notify: false}).items;
    f.repository.library.import(entries(2, 'Multi‑Agent 注意力機制 unrelated'), null, {flush: false, notify: false});
    const original = f.db.prepare('SELECT id,metadata_json,bibliography_json FROM research_library ORDER BY id').all();
    for (const query of ['MULTI-AGENT', 'multi agent', 'multiagent', '注意力机制', 'zhuyili', 'zhu yi li', 'zyl']) {
      const first = f.repository.library.listPage({...request(f.project.id), query});
      const second = f.repository.library.listPage({...request(f.project.id), query, cursor: first.nextCursor});
      assert.equal(first.total, 213, query);
      assert.equal(second.total, 213, query);
      assert.deepEqual([...first.items, ...second.items].map(item => item.id), imported.map(item => item.id).sort(), query);
      assert.deepEqual(f.repository.library.list({...request(f.project.id), query}), first.items, query);
    }
    const item = imported[0];
    f.repository.library.setCitationKey(item.id, item.revision, 'ChongQing-Study');
    assert.equal(f.repository.library.listPage({...request(f.project.id), query: 'chongqingstudy'}).total, 1);
    f.repository.library.archive(imported[1].id, imported[1].revision, true);
    assert.equal(f.repository.library.listPage({...request(f.project.id), query: '注意力机制'}).total, 212);
    assert.equal(f.repository.library.listPage({...request(f.project.id), query: 'zhuyili', includeArchived: true}).total, 213);
    const unchanged = f.db.prepare('SELECT id,metadata_json FROM research_library ORDER BY id').all();
    assert.deepEqual(unchanged, original.map(({id, metadata_json}) => ({id, metadata_json})));
  } finally {await f.close();}
});

test('1200-record read-time phonetic search has bounded local cost with exact totals and keyset continuation', async t => {
  const f = createResearchFixture(api);
  try {
    const records = [...entries(1180, '无关元数据'), ...entries(20, '注意力機制 Multi‑Agent')];
    const imported = f.repository.library.import(records, f.project.id, {flush:false,notify:false}).items;
    const changes = () => f.db.prepare('SELECT total_changes()').pluck().get();
    const before = changes();
    const started = performance.now();
    const first = f.repository.library.listPage({...request(f.project.id),query:'zhuyili',limit:7});
    const cold = performance.now() - started;
    const secondStarted = performance.now();
    const second = f.repository.library.listPage({...request(f.project.id),query:'zhuyili',limit:7,cursor:first.nextCursor});
    const warmSecond = performance.now() - secondStarted;
    const thirdStarted = performance.now();
    const third = f.repository.library.listPage({...request(f.project.id),query:'zhuyili',limit:7,cursor:second.nextCursor});
    const warmThird = performance.now() - thirdStarted;
    const elapsed = performance.now() - started;
    assert.equal(first.total, 20); assert.equal(second.total, 20); assert.equal(third.total, 20);
    assert.deepEqual([...first.items, ...second.items, ...third.items].map(item => item.id), imported.slice(1180).map(item => item.id).sort());
    assert.equal(changes(), before);
    assert.ok(elapsed < 10_000, `1200-record tolerant query took ${elapsed.toFixed(1)}ms`);
    t.diagnostic(`1200 original library records; page/count cold=${cold.toFixed(1)}ms, warm=${warmSecond.toFixed(1)}/${warmThird.toFixed(1)}ms, total=${elapsed.toFixed(1)}ms`);
  } finally {await f.close();}
});

test('warm queries and keyset pages do not rerun tolerant matching; committed and rolled-back writes stay correct', async () => {
  const f = createResearchFixture(api);
  try {
    const imported = f.repository.library.import(entries(15, '注意力機制'), f.project.id, {flush: false, notify: false}).items;
    const query = {...request(f.project.id), query: 'zhuyili', limit: 5};
    const library = f.repository.library;
    const first = library.listPage(query);
    assert.equal(first.total, 15);
    const prepare = f.db.prepare;
    let matchingScans = 0;
    f.db.prepare = function (sql) {
      if (sql.includes('roc_search_match')) matchingScans++;
      return prepare.call(this, sql);
    };
    try {
      const next = library.listPage({...query, cursor: first.nextCursor});
      assert.deepEqual(library.listPage(query), first);
      assert.equal(next.total, 15);
      assert.equal(matchingScans, 0);
      const archived = first.items.at(-1);
      library.archive(archived.id, archived.revision, true);
      const continued = library.listPage({...query, cursor: first.nextCursor});
      assert.deepEqual(continued.items, next.items, 'an archived cursor row remains a valid position');
      assert.equal(continued.total, 14);
      const rollback = new Error('fixture rollback');
      assert.throws(f.db.transaction(() => {
        f.db.prepare('DELETE FROM research_library_projects WHERE project_id=?').run(f.project.id);
        assert.equal(library.listPage(query).total, 0);
        throw rollback;
      }), error => error === rollback);
      assert.equal(library.listPage(query).total, 14, 'uncommitted results must never become the shared snapshot');
      f.db.prepare('UPDATE research_library SET archived=1 WHERE id=?').run(imported.find(p => p.id !== archived.id).id);
      assert.equal(library.listPage(query).total, 13);
      assert.equal(library.listPage({...query, includeArchived: true}).total, 15);
    } finally { f.db.prepare = prepare; }
  } finally { await f.close(); }
});

test('a WAL commit between version validation and hydration is visible only on the next page read', async () => {
  const f = createResearchFixture(api);
  const root = mkdtempSync(join(tmpdir(), 'roc-library-snapshot-'));
  const path = join(root, 'research.sqlite');
  let reader, writer;
  try {
    f.repository.library.import(entries(5, '注意力機制'), f.project.id, {flush: false, notify: false});
    await f.db.backup(path);
    reader = new Database(path);
    assert.equal(reader.pragma('journal_mode = WAL', {simple: true}), 'wal');
    writer = new Database(path);
    const library = new f.repository.library.constructor(reader, f.repository, () => '2026-11-03T00:00:00.000Z');
    const query = {...request(null), query: 'zhuyili', limit: 3};
    const before = library.listPage(query);
    const prepare = reader.prepare;
    let committed = false;
    reader.prepare = function (sql) {
      if (sql.includes('FROM json_each(?) p') && !committed) {
        writer.prepare('UPDATE research_library SET archived=1 WHERE id=?').run(before.items[0].id);
        committed = true;
      }
      return prepare.call(this, sql);
    };
    try { assert.deepEqual(library.listPage(query), before); }
    finally { reader.prepare = prepare; }
    assert.equal(committed, true);
    const after = library.listPage(query);
    assert.equal(after.total, 4);
    assert.deepEqual(after.items.slice(0, 2), before.items.slice(1));
  } finally {
    writer?.close();
    reader?.close();
    rmSync(root, {recursive: true, force: true});
    await f.close();
  }
});

test('overflow and non-ASCII ordering fall back without dropping matches or the cursor', async () => {
  const f = createResearchFixture(api);
  try {
    const [paper] = f.repository.library.import(entries(1, 'Overflow fixture'), null, {flush: false, notify: false}).items;
    f.db.prepare(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
      INSERT INTO research_library
      SELECT printf('overflow_%06d', n.i), printf('overflow-identity:%06d', n.i), metadata_json, bibliography_json,
        sources_json, revision, archived, created_at, updated_at FROM n, research_library WHERE id=?`).run(paper.id);
    const library = f.repository.library;
    const query = {...request(null), query: 'Overflow fixture', limit: 2};
    const first = library.listPage(query);
    assert.equal(first.total, 10_001);
    assert.deepEqual(first.items.map(item => item.id), ['overflow_000001', 'overflow_000002']);
    const next = library.listPage({...query, cursor: first.nextCursor});
    assert.equal(next.total, 10_001);
    assert.deepEqual(next.items.map(item => item.id), ['overflow_000003', 'overflow_000004']);
    f.db.prepare("DELETE FROM research_library WHERE id LIKE 'overflow_%' AND id NOT IN ('overflow_000001', 'overflow_000002')").run();
    f.db.prepare("UPDATE research_library SET id='文献' WHERE id='overflow_000002'").run();
    const changed = library.listPage({...query, cursor: {updatedAt: next.items[0].updatedAt, id: 'overflow_000001'}});
    assert.equal(changed.total, 3);
    assert.deepEqual(changed.items.map(item => item.id), [paper.id, '文献']);
    assert.deepEqual(library.listPage({...query, cursor: {updatedAt: changed.items[0].updatedAt, id: '文献'}}).items, []);
  } finally { await f.close(); }
});
