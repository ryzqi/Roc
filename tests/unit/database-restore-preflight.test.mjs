import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireDatabaseMaintenanceLease } from '../../src/main/infrastructure/database-maintenance-lease.ts';

for (const kind of ['app', 'cli']) {
  test(`${kind} refuses to initialize empty databases after an interrupted restore swap`, async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'roc-restore-preflight-'));
    try {
      await mkdir(join(rootDir, '.restore-example.staging', 'data'), {recursive:true});
      await mkdir(join(rootDir, 'data.rollback-example'));
      await writeFile(join(rootDir, 'data.rollback-example', 'original'), 'old data');
      const input = { rootDir, owner:{kind, pid:process.pid} };
      assert.throws(() => acquireDatabaseMaintenanceLease(input), /database_restore_interrupted:example/u);
      assert.equal(await readFile(join(rootDir, 'data.rollback-example', 'original'), 'utf8'), 'old data');
      assert.deepEqual((await readdir(rootDir)).sort(), ['.restore-example.staging', 'data.rollback-example']);
      await mkdir(join(rootDir, 'data')); // An explicitly recovered generation permits access.
      acquireDatabaseMaintenanceLease(input).release();
    } finally { await rm(rootDir, {recursive:true, force:true}); }
  });
}

test('fresh profile and harmless stage directories do not block normal startup', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'roc-restore-preflight-'));
  try {
    const input = { rootDir, owner:{kind:'app', pid:process.pid} };
    acquireDatabaseMaintenanceLease(input).release();
    await mkdir(join(rootDir, '.restore-before-cutover.staging'));
    acquireDatabaseMaintenanceLease(input).release();
    await mkdir(join(rootDir, 'data.rollback-other'));
    acquireDatabaseMaintenanceLease(input).release();
  } finally { await rm(rootDir, {recursive:true, force:true}); }
});
