import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {macSmokeShutdownEvidence} from '../../scripts/lib/mac-smoke-shutdown-evidence.mjs';

test('timed out smoke retains durable shutdown evidence even with a truncated tail', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'roc-mac-smoke-log-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const path = join(dir, 'app.jsonl');
  const eventName = 'research.query_worker.exit';
  const entries = [
    {eventName, pluginId: 'other'},
    {eventName, pluginId: '@roc/plugin-research'},
    {eventName:'app.shutdown.failed', error:{code:'shutdown_deadline_exceeded'}, metadata:{phase:'runtime'}}
  ];
  await writeFile(path, entries.map(row => JSON.stringify(row)).join('\n') + '\n{"eventName":"app.shutdown.completed');
  const observed = macSmokeShutdownEvidence({exitCode:null, signalCode:'SIGKILL'}, path);
  assert.deepEqual(observed, {exitCode:null, signal:'SIGKILL', completed:false,
    failures:[{error:{code:'shutdown_deadline_exceeded'}, phase:'runtime', causes:undefined}],
    workerExits:1, unreadableRecords:1, logError:null});
  await writeFile(path, JSON.stringify({eventName:'app.shutdown.completed'}) + '\n');
  assert.equal(macSmokeShutdownEvidence({exitCode:0, signalCode:null}, path).completed, true);
  const missing = macSmokeShutdownEvidence({exitCode:null,signalCode:null}, join(dir,'missing'));
  assert.equal(missing.completed, false);
  assert.equal(missing.logError,'ENOENT');
});
