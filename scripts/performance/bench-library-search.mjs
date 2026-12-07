import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {build} from 'esbuild';
import {createResearchFixture, loadResearchTestApi} from '../../tests/unit/fixtures/research-test-kit.mjs';
import {makeReport, saveReport, sha256, summarizeRows} from './report-lib.mjs';

// node scripts/performance/bench-library-search.mjs <new-report.json> [baseline-ref]
const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const [outputPath, baselineRef = 'HEAD'] = process.argv.slice(2);
assert.ok(outputPath?.endsWith('.json') && process.argv.length <= 4,
  'usage: bench-library-search.mjs <new-report.json> [baseline-ref]');
assert.ok(!existsSync(outputPath) && !existsSync(outputPath.replace(/\.json$/u, '.md')),
  'library_benchmark_report_already_exists');
const baseline = execFileSync('git', ['rev-parse', '--verify', `${baselineRef}^{commit}`], {encoding: 'utf8'}).trim();
const files = ['src/main/plugins/research/library-repository.ts', 'src/main/plugins/research/search-normalization.ts'];
const before = Object.fromEntries(files.map(file => [resolve(file),
  execFileSync('git', ['show', `${baseline}:${file}`], {encoding: 'utf8'})]));
const variants = ['before', 'after'], samples = 5;
const fixture = {samples, pageSize: 200, datasets: [
  {kind: 'numeric-variants', size: 100}, {kind: 'numeric-variants', size: 2100},
  {kind: 'numeric-variants', size: 10000},
  {kind: 'distinct-titles', size: 1200}, {kind: 'distinct-titles', size: 2100}
], queries: ['', 'multiagent', '注意力机制', 'zhuyili', 'zyl', 'unmatched']};
const report = makeReport('library-search-paired', fixture,
  [...files, 'scripts/performance/bench-library-search.mjs', 'scripts/performance/report-lib.mjs']);
report.baseline = {gitSha: baseline, sourceHashes: Object.fromEntries(files.map(file => [file, sha256(before[resolve(file)])]))};
report.measurement = {
  latency: 'performance.now() around the synchronous production listPage call, including count, filtering, validation and project associations',
  samples: '5 paired rounds per scenario; execution order alternates; one untimed paired warmup per scenario',
  cold: 'First read of each filter is recorded separately; shared phonetic projections may already be warm from other filters',
  continuation: 'Second keyset page for zhuyili uses the actual first-page cursor and the production 200-row limit',
  parity: 'Every warmup and timed pair compares full items, associations, totals, hasMore and nextCursor',
  statements: 'Calls to Database.prepare during the measured repository call',
  speedup: 'before P50 / after P50', percentile: 'nearest rank'
};
report.limitations = [
  'Synthetic isolated in-memory SQLite snapshots of the production schema; excludes disk I/O, worker/IPC, renderer and external services.',
  'Only the two named production modules come from the baseline commit; other code and dependencies use the current working tree and lockfile.',
  'Numeric-variant titles share Chinese text and vary decimal IDs/title suffixes. The distinct-title control also varies Chinese text; neither represents all real libraries.',
  'Both variants read byte-identical database snapshots. Projection caches persist across queries and datasets within each module instance.',
  'Empty and pinyin continuation scenarios measure the next 200-row page, not loading every page or rendering it.',
  'Five rounds describe this machine and fixture. Component gains do not establish an application-wide speedup.'
];
report.status = 'incomplete';
report.firstReads = [];

function seed(f, api, {kind, size}) {
  const metadata = {id: 'seed', source: 'local', externalId: 'seed', doi: null,
    title: '注意力機制 Multi‑Agent', authors: ['Fixture'], abstract: null, publishedYear: 2026,
    citationCount: null, url: null, openAccessUrl: null,
    importedAt: '2026-11-03T00:00:00.000Z', updatedAt: '2026-11-03T00:00:00.000Z'};
  const [item] = f.repository.library.import([{metadata, bibliography: api.bibliographyFromRecord(metadata, new Set())}],
    f.project.id, {flush: false, notify: false}).items;
  const row = f.db.prepare('SELECT * FROM research_library WHERE id=?').get(item.id);
  const insert = f.db.prepare('INSERT INTO research_library VALUES (?,?,?,?,?,?,?,?,?)');
  const link = f.db.prepare('INSERT INTO research_library_projects VALUES (?,?)');
  const numerals = '零一二三四五六七八九';
  f.db.transaction(() => {
    for (let index = 1; index < size; index++) {
      const id = `paper_${String(index).padStart(6, '0')}`;
      const suffix = kind === 'distinct-titles' ? [...String(index)].map(digit => numerals[Number(digit)]).join('') : index;
      const value = {...metadata, id, externalId: id, title: `${metadata.title} ${suffix}`};
      const bibliography = {...item.bibliography, title: value.title, citationKey: `fixture${index}`};
      insert.run(id, `fixture:${index}`, JSON.stringify(value), JSON.stringify(bibliography), row.sources_json,
        1, 0, row.created_at, row.updated_at);
      link.run(id, f.project.id);
    }
  })();
}

mkdirSync('.runtime/performance', {recursive: true});
const temporary = mkdtempSync(resolve('.runtime/performance/library-search-'));
const api = await loadResearchTestApi();
try {
  const modules = {};
  for (const variant of variants) {
    const outfile = join(temporary, `${variant}.mjs`);
    await build({entryPoints: [files[0]], outfile, bundle: true, format: 'esm', platform: 'node',
      target: 'node22', packages: 'external', logLevel: 'silent',
      plugins: variant === 'after' ? [] : [{name: 'baseline-production-modules', setup(builder) {
        builder.onLoad({filter: /(?:library-repository|search-normalization)\.ts$/}, args => {
          const contents = before[args.path];
          assert.ok(contents !== undefined, `baseline_module_missing:${args.path}`);
          return {contents, loader: 'ts', resolveDir: dirname(args.path)};
        });
      }}]});
    modules[variant] = await import(pathToFileURL(outfile).href);
  }
  for (const dataset of fixture.datasets) {
    const f = createResearchFixture(api);
    let clone;
    try {
      seed(f, api, dataset);
      const db = new Database(f.db.serialize()), agentDb = new Database(f.agentDb.serialize());
      const now = () => '2026-11-03T00:00:00.000Z';
      const repository = new api.ResearchRepository(db, new api.ResearchTaskRepository(agentDb, now), now);
      clone = {db, agentDb, repository};
      const instances = {before: new modules.before.ResearchLibraryRepository(f.db, f.repository, now),
        after: new modules.after.ResearchLibraryRepository(db, repository, now)};
      const prepares = {before: 0, after: 0};
      for (const [variant, database] of [['before', f.db], ['after', db]]) {
        const prepare = database.prepare;
        database.prepare = function (...args) {prepares[variant]++; return prepare.apply(this, args);};
      }
      report.host.sqlite = db.prepare('SELECT sqlite_version()').pluck().get();
      const request = {projectId: f.project.id, query: '', includeArchived: false, limit: fixture.pageSize, cursor: null};
      const first = instances.before.listPage(request);
      const scenarios = [
        ...fixture.queries.map(query => ({id: query || 'empty', request: {...request, query}})),
        ...(first.nextCursor === null ? [] : [{id: 'empty-continuation', request: {...request, cursor: first.nextCursor}}])
      ];
      for (const scenario of scenarios) {
        const id = `${dataset.kind}-${dataset.size}-${scenario.id}`;
        const runPair = (order, pageRequest) => {
          const results = {}, row = {};
          for (const variant of order) {
            const count = prepares[variant], started = performance.now();
            results[variant] = instances[variant].listPage(pageRequest);
            row[`${variant}Ms`] = performance.now() - started;
            row[`${variant}Statements`] = prepares[variant] - count;
          }
          assert.deepEqual(results.after, results.before, `${id}: full page parity`);
          assert.equal(results.after.total, pageRequest.query === 'unmatched' ? 0 : dataset.size, `${id}: total`);
          return {row, cursor: results.after.nextCursor, output: {total: results.after.total, items: results.after.items.length,
            hasMore: results.after.hasMore, pageSha256: sha256(JSON.stringify(results.after))}};
        };
        const record = (scenarioId, pageRequest, warmup) => {
          const rows = [];
          for (let round = 0; round < samples; round++) {
            rows.push(runPair(round % 2 === 0 ? variants : [...variants].reverse(), pageRequest).row);
          }
          const summary = summarizeRows(rows), speedupP50 = summary.beforeMs.p50 / summary.afterMs.p50;
          report.scenarios.push({id: scenarioId, samples: rows, output: warmup.output, summary, speedupP50});
          saveReport(outputPath, report);
          console.log(`${scenarioId}: ${summary.beforeMs.p50.toFixed(2)} / ${summary.afterMs.p50.toFixed(2)} ms; ${speedupP50.toFixed(2)}x`);
        };
        const warmup = runPair(variants, scenario.request);
        if (scenario.request.cursor === null && scenario.request.query !== '') {
          report.firstReads.push({id, ...warmup.row, ...warmup.output});
        }
        record(id, scenario.request, warmup);
        if (scenario.id === 'zhuyili' && warmup.cursor !== null) {
          const next = {...scenario.request, cursor: warmup.cursor};
          record(`${id}-continuation`, next, runPair(variants, next));
        }
      }
    } finally {
      if (clone) {
        await Promise.all([clone.repository.knowledgeJobs.shutdown(), clone.repository.paperCards.shutdown(), clone.repository.wiki.shutdown()]);
        clone.db.close(); clone.agentDb.close();
      }
      await f.close();
    }
  }
  report.status = 'passed';
  console.log(saveReport(outputPath, report));
} catch (error) {
  report.status = 'failed'; report.failure = {error: String(error)}; saveReport(outputPath, report); throw error;
} finally {
  api.dispose(); rmSync(temporary, {recursive: true, force: true});
}
