/** Measure application retention on matched, synthetic SQLite databases. No user data is read. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { build } from 'esbuild';

const [base, runsIn = '10000', samplesIn = '5'] = process.argv.slice(2);
const runs = Number(runsIn), samples = Number(samplesIn);
if (!/^[0-9a-f]{40}$/u.test(base ?? '') ||
    !Number.isInteger(runs) || runs < 1 || runs > 100_000 ||
    !Number.isInteger(samples) || samples < 3 || samples > 25) {
  throw new Error('Usage: node scripts/performance/bench-database-retention.mjs <base commit SHA> [runs:1..100000] [samples:3..25]');
}
const modulePath = 'src/main/infrastructure/database-retention.ts';
const workRoot = resolve('.runtime/tmp');
await mkdir(workRoot, { recursive: true });
const work = await mkdtemp(join(workRoot, 'bench-db-retention-'));
const now = new Date('2026-12-01T00:00:00.000Z');
const oldDate = '2026-01-01T00:00:00.000Z';
const policy = { terminalRunRetentionDays: 90, maxCheckpointsPerThread: 100,
  autoMemoryAuditRetentionDays: 30, sessionMessageRetentionDays: 45 };

async function bundle(name, contents, origin) {
  const output = join(work, name + '.mjs');
  await build({ stdin: { contents, resolveDir: dirname(resolve(origin)), loader: 'ts' },
    bundle: true, format:'esm', platform:'node', packages:'external', outfile:output, logLevel:'silent' });
  return import(pathToFileURL(output).href);
}
try {
  const schema = 'src/main/infrastructure/database-schemas.ts';
  const baselineSource = execFileSync('git', ['show', `${base}:${modulePath}`], { encoding:'utf8' });
  const candidateSource = await readFile(modulePath, 'utf8');
  const schemaSource = await readFile(schema, 'utf8');
  const sha256 = text => createHash('sha256').update(text).digest('hex');
  const [before, after, schemas] = await Promise.all([
    bundle('base', baselineSource, modulePath),
    bundle('candidate', candidateSource, modulePath),
    bundle('schemas', schemaSource, schema)
  ]);
  function measure(module) {
    const agent = new Database(':memory:'), memory = new Database(':memory:');
    try {
      schemas.applyAgentDatabaseSchema(agent, () => oldDate);
      schemas.applyMemoryDatabaseSchema(memory, () => oldDate);
      agent.exec(`INSERT INTO agent_threads (id,kind,title,goal,status,created_at,updated_at)
        VALUES ('archived','chat','','','idle','${oldDate}','${oldDate}');
        INSERT INTO agent_threads (id,kind,title,goal,status,created_at,updated_at)
        VALUES ('live','chat','','','idle','${oldDate}','${oldDate}');`);
      const run = agent.prepare(`INSERT INTO agent_runs
        (id,thread_id,run_number,user_input,status,started_at,ended_at,enabled_capabilities_json,state_version)
        VALUES (?,?,?,'',?,? ,?,'{}',1)`);
      const event = agent.prepare("INSERT INTO agent_run_events(run_id,sequence,event_json,created_at) VALUES (?,0,'{}',?)");
      const cursor = agent.prepare('INSERT INTO agent_run_event_cursors(run_id,next_sequence) VALUES (?,1)');
      agent.transaction(() => {
        for (let i = 1; i <= runs; i++) {
          const id = `r-${i}`;
          run.run(id, 'archived', i, 'completed', oldDate, oldDate);
          event.run(id, oldDate); cursor.run(id);
        }
        run.run('live', 'live', 1, 'running', oldDate, null);
        event.run('live', oldDate); cursor.run('live');
      })();
      const start = performance.now();
      const outcome = module.runDatabaseRetention({ agentDb:agent, memoryDb:memory, now, policy });
      const elapsedMs = performance.now() - start;
      assert.equal(outcome.deleted.agentRunEvents, runs);
      assert.deepEqual(agent.prepare('SELECT run_id FROM agent_run_events').pluck().all(), ['live']);
      assert.deepEqual(agent.prepare('SELECT run_id FROM agent_run_event_cursors').pluck().all(), ['live']);
      return {elapsedMs, outcome};
    } finally { agent.close(); memory.close(); }
  }
  const median = values => {
    const sorted = [...values].sort((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  };
  assert.deepEqual(measure(before).outcome, measure(after).outcome); // Warm both code paths; exclude sample.
  const pairs = [];
  for (let i = 0; i < samples; i++) {
    const [x, y] = i % 2 ? [measure(after), measure(before)].reverse() : [measure(before), measure(after)];
    assert.deepEqual(x.outcome, y.outcome);
    pairs.push({ baselineMs:x.elapsedMs, candidateMs:y.elapsedMs });
  }
  console.log(JSON.stringify({ base, os:process.platform, arch:process.arch, node:process.version, runs, samples,
    baselineSourceSha256: sha256(baselineSource), candidateSourceSha256: sha256(candidateSource),
    schemaSha256: sha256(schemaSource), lockfileSha256: sha256(await readFile('pnpm-lock.yaml')),
    workload:'SQLite in-memory, old archival event and cursor per run plus one live run; setup and assertions excluded',
    baselineMedianMs: median(pairs.map(row => row.baselineMs)),
    candidateMedianMs: median(pairs.map(row => row.candidateMs)),
    medianPairedSpeedup: median(pairs.map(row => row.baselineMs / row.candidateMs)), pairs }, null, 2));
} finally { await rm(work, {recursive:true, force:true}); }
