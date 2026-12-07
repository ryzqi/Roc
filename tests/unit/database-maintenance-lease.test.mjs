import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {acquireDatabaseMaintenanceLease} = await importTypeScriptModule(
  'src/main/infrastructure/database-maintenance-lease.ts', {platform:'node'});
const app = {kind:'app',pid:process.pid};
const cli = {kind:'cli',pid:process.pid};
const dead = {kind:'app',pid:1234567,token:'previous-owner',acquiredAt:'2026-11-05T00:00:00.000Z'};

test('a stale-lock contender cannot unlink a replacement acquired after its liveness check began', async () => {
  const rootDir = await mkdtemp(join(tmpdir(),'roc-lease-interleave-'));
  const path = join(rootDir,'.database-maintenance.lock');
  let newer, loser;
  try {
    await writeFile(path, JSON.stringify(dead));
    assert.throws(() => {
      loser = acquireDatabaseMaintenanceLease({rootDir, owner:app, isProcessAlive() {
        // Deterministically interleave the two acquisition attempts between the
        // old owner's liveness check and unlink, using the actual lock files.
        newer = acquireDatabaseMaintenanceLease({rootDir, owner:cli, isProcessAlive:() => false});
        return false;
      }});
    }, /database_maintenance_locked/u);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).kind, 'cli');
    assert.throws(() => acquireDatabaseMaintenanceLease({rootDir,owner:app}), /database_maintenance_locked/u);
    newer.release();
    await assert.rejects(readFile(path,'utf8'), {code:'ENOENT'});
  } finally {
    try { loser?.release(); } catch { /* Never remove evidence of a different owner. */ }
    try { newer?.release(); } catch { /* Temporary fixture only. */ }
    await rm(rootDir,{recursive:true,force:true});
  }
});

test('an abandoned reclamation marker fails closed rather than permitting a second stale remover', async () => {
  const rootDir = await mkdtemp(join(tmpdir(),'roc-lease-reclaim-'));
  const path = join(rootDir,'.database-maintenance.lock');
  let unexpected;
  try {
    await writeFile(path, JSON.stringify(dead));
    await writeFile(`${path}.reclaim`, '');
    assert.throws(() => {
      unexpected = acquireDatabaseMaintenanceLease({rootDir,owner:app,isProcessAlive:()=>false});
    }, /database_maintenance_locked/u);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).token,'previous-owner');
  } finally { unexpected?.release(); await rm(rootDir,{recursive:true,force:true}); }
});
