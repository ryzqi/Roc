import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { build } from 'esbuild';

// Exercise the private helper used by both public backup/restore paths without
// adding a production export. The rollback drill covers the public SQLite flow.
const entry = resolve('src/main/infrastructure/database-backup.ts');
fs.mkdirSync('.runtime/tmp', { recursive: true });
const bundleDir = await mkdtemp(resolve('.runtime/tmp/database-backup-io-'));
let api;
try {
  const output = join(bundleDir, 'backup.mjs');
  await build({
    stdin: {
      contents: `${await readFile(entry, 'utf8')}\nexport { sha256File, managedDatabaseDefinitions };\n`,
      resolveDir: dirname(entry), loader: 'ts'
    },
    bundle: true, format: 'esm', platform: 'node', target: 'node22',
    external: ['better-sqlite3'], outfile: output, logLevel: 'silent'
  });
  api = await import(pathToFileURL(output).href);
} finally {
  await rm(bundleDir, { recursive: true, force: true });
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const MiB = 1024 * 1024;

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'roc-backup-hash-test-'));
  const path = join(root, 'database.db');
  const handle = await open(path, 'wx');
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  try { await run({ path, prototype }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test('backup hashing preserves complete digests with one bounded buffer and no whole-file reads', async () => {
  await fixture(async ({ path, prototype }) => {
    const bytes = Buffer.alloc(8 * MiB + 17);
    for (let index = 0; index < bytes.length; index++) bytes[index] = (index * 31 + index % 251) % 256;
    const expected = hash(bytes);
    await writeFile(path, bytes);
    const originalSyncRead = fs.readFileSync, originalRead = prototype.read;
    const buffers = new Set(), handles = new Set();
    let wholeFileBytes = 0, bytesRead = 0;
    fs.readFileSync = function (source, ...args) {
      const result = originalSyncRead.call(this, source, ...args);
      if (source === path) wholeFileBytes += result.byteLength;
      return result;
    };
    syncBuiltinESMExports();
    prototype.read = async function (buffer, ...args) {
      buffers.add(buffer); handles.add(this);
      const result = await originalRead.call(this, buffer, ...args);
      bytesRead += result.bytesRead;
      return result;
    };
    try {
      assert.equal(await api.sha256File(path), expected);
      assert.equal(wholeFileBytes, 0, 'database hashing must not allocate the entire file');
      assert.equal(bytesRead, bytes.length);
      assert.equal(buffers.size, 1, 'reuse one buffer across chunks');
      assert.ok([...buffers].every(buffer => buffer.byteLength <= MiB));
      assert.ok([...handles].every(handle => handle.fd === -1));
    } finally {
      prototype.read = originalRead;
      fs.readFileSync = originalSyncRead;
      syncBuiltinESMExports();
    }
  });
});

test('backup hashing handles empty files, partial final chunks and short reads', async () => {
  await fixture(async ({ path, prototype }) => {
    await writeFile(path, '');
    assert.equal(await api.sha256File(path), hash(''));
    const bytes = Buffer.alloc(2 * MiB + 23, 0x63);
    await writeFile(path, bytes);
    const originalRead = prototype.read;
    let reads = 0;
    prototype.read = async function (buffer, offset, length, position) {
      reads++;
      return await originalRead.call(this, buffer, offset, Math.min(length, 65537), position);
    };
    try {
      assert.equal(await api.sha256File(path), hash(bytes));
      assert.ok(reads > 3, 'short reads must continue through EOF');
    } finally { prototype.read = originalRead; }
  });
});

test('backup hashing propagates read/open failures and closes its handle', async () => {
  await fixture(async ({ path, prototype }) => {
    await writeFile(path, 'backup');
    const originalRead = prototype.read;
    const failure = new Error('injected_backup_hash_read_failure');
    let handle;
    prototype.read = async function () { handle = this; throw failure; };
    try {
      await assert.rejects(async () => await api.sha256File(path), error => error === failure);
      assert.equal(handle.fd, -1);
    } finally { prototype.read = originalRead; }
    await assert.rejects(async () => await api.sha256File(`${path}.absent`), { code: 'ENOENT' });
  });
});

for (const failingIndex of [0, api.managedDatabaseDefinitions.length - 1]) {
  test(`public restore rejects a corrupt database at index ${failingIndex} before staging or changing current data`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'roc-restore-hash-test-'));
    try {
      const rootDir = join(root, 'profile'), backupDir = join(root, 'backup');
      const now = () => '2026-12-07T00:00:00.000Z';
      await mkdir(join(rootDir, 'data'), { recursive: true });
      await mkdir(backupDir);
      const marker = join(rootDir, 'data', 'original');
      await writeFile(marker, 'original-data');
      const databases = [];
      for (const definition of api.managedDatabaseDefinitions) {
        const path = join(backupDir, definition.backupFileName);
        const db = new Database(path);
        let schemaVersion;
        try {
          definition.applySchema(db, now);
          schemaVersion = db.prepare('SELECT current_version FROM schema_metadata WHERE db_name = ?')
            .pluck().get(definition.dbName);
        } finally { db.close(); }
        const bytes = await readFile(path);
        databases.push({ dbName: definition.dbName, fileName: definition.backupFileName,
          sha256: hash(bytes), schemaVersion, sizeBytes: bytes.length });
      }
      // Earlier entries remain valid SQLite databases. A failure at the final
      // entry must still happen before any staging or current-data mutation.
      const corruptPath = join(backupDir, databases[failingIndex].fileName);
      const corruptBytes = await readFile(corruptPath);
      corruptBytes[corruptBytes.length - 1] ^= 1;
      await writeFile(corruptPath, corruptBytes);
      await writeFile(join(backupDir, 'manifest.json'), JSON.stringify({ id: 'backup', status: 'complete',
        createdAt: now(), backupDir, databases }));
      await assert.rejects(api.restoreRocDatabaseBackup({ rootDir, backupDir, generationId: 'hash-failure', now }),
        /database_backup_hash_mismatch/u);
      assert.equal(await readFile(marker, 'utf8'), 'original-data');
      assert.deepEqual(await readdir(rootDir), ['data']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}
