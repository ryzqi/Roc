import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';

const leaseFileName = '.database-maintenance.lock';

export type DatabaseMaintenanceLeaseOwner = {
  kind: 'app' | 'cli';
  pid: number;
};

export type DatabaseMaintenanceLease = {
  release(): void;
};

type DatabaseMaintenanceLeaseRecord = DatabaseMaintenanceLeaseOwner & {
  token: string;
  acquiredAt: string;
};

type DatabaseMaintenanceLeaseInput = {
  rootDir: string;
  owner: DatabaseMaintenanceLeaseOwner;
  isProcessAlive?: (pid: number) => boolean;
};

export function acquireDatabaseMaintenanceLease(input: DatabaseMaintenanceLeaseInput): DatabaseMaintenanceLease {
  mkdirSync(input.rootDir, { recursive: true });
  const lease = acquireWithAtMostOneStaleRetry(input, 0);
  try {
    requireNoInterruptedRestore(input.rootDir);
    return lease;
  } catch (error) {
    try { lease.release(); } catch (releaseError) {
      throw new AggregateError([error, releaseError], 'database_maintenance_preflight_failed');
    }
    throw error;
  }
}

// A restore swaps two directories. If the process stops between those operations,
// the absent live path must not be interpreted as a user's first launch.
function requireNoInterruptedRestore(rootDir: string): void {
  if (existsSync(join(rootDir, 'data'))) return;
  const names = readdirSync(rootDir, { withFileTypes: true });
  const dirs = new Set(names.filter(entry => entry.isDirectory()).map(entry => entry.name));
  for (const name of dirs) {
    const generation = /^data\.rollback-([A-Za-z0-9._-]+)$/u.exec(name)?.[1];
    if (generation && dirs.has(`.restore-${generation}.staging`)) {
      throw new Error(`database_restore_interrupted:${generation}`);
    }
  }
}

function acquireWithAtMostOneStaleRetry(
  input: DatabaseMaintenanceLeaseInput,
  staleRetryCount: number
): DatabaseMaintenanceLease {
  const path = join(input.rootDir, leaseFileName);
  const token = randomUUID();
  const record: DatabaseMaintenanceLeaseRecord = {
    ...input.owner,
    token,
    acquiredAt: new Date().toISOString()
  };
  let fileDescriptor: number;
  try {
    fileDescriptor = openSync(path, 'wx');
  } catch (error) {
    if (!isNodeErrorCode(error, 'EEXIST')) {
      throw error;
    }
    return handleExistingLease(input, staleRetryCount, path);
  }

  let writeFailed = false;
  let writeError: unknown;
  try {
    writeFileSync(fileDescriptor, `${JSON.stringify(record)}\n`, 'utf8');
    fsyncSync(fileDescriptor);
  } catch (error) {
    writeFailed = true;
    writeError = error;
  } finally {
    closeSync(fileDescriptor);
  }
  if (writeFailed) {
    rmSync(path, { force: true });
    throw writeError;
  }

  let released = false;
  return {
    release(): void {
      if (released) {
        return;
      }
      let current: DatabaseMaintenanceLeaseRecord;
      try {
        current = readLeaseRecord(path);
      } catch {
        throw new Error('database_maintenance_lease_replaced');
      }
      if (current.token !== token) {
        throw new Error('database_maintenance_lease_replaced');
      }
      rmSync(path);
      released = true;
    }
  };
}

function handleExistingLease(
  input: DatabaseMaintenanceLeaseInput,
  staleRetryCount: number,
  path: string
): DatabaseMaintenanceLease {
  const existing = readLeaseRecord(path);
  const processAlive = input.isProcessAlive === undefined ? isProcessAlive : input.isProcessAlive;
  let alive: boolean;
  try {
    alive = processAlive(existing.pid);
  } catch {
    throw new Error('database_maintenance_owner_unknown');
  }
  if (alive) {
    throw new Error('database_maintenance_locked');
  }
  if (staleRetryCount >= 1) {
    throw new Error('database_maintenance_locked');
  }

  // All reclaimers serialize the final token check and unlink. A contender
  // that saw the same dead PID must not delete a new live owner's lock file.
  const gate = `${path}.reclaim`;
  let descriptor: number;
  try { descriptor = openSync(gate, 'wx'); }
  catch (error) {
    if (isNodeErrorCode(error, 'EEXIST')) throw new Error('database_maintenance_locked');
    throw error;
  }
  let replacement: DatabaseMaintenanceLease | null = null;
  let reclaimError: unknown;
  try {
    closeSync(descriptor);
    if (readLeaseRecord(path).token !== existing.token) throw new Error('database_maintenance_locked');
    rmSync(path);
    replacement = acquireWithAtMostOneStaleRetry(input, staleRetryCount + 1);
  } catch (error) { reclaimError = error; }
  try { rmSync(gate); }
  catch (error) {
    const failures = [error];
    if (reclaimError !== undefined) failures.unshift(reclaimError);
    // Do not return or orphan a lease acquired by an unsuccessful reclamation.
    try { replacement?.release(); } catch (releaseError) { failures.push(releaseError); }
    throw new AggregateError(failures, 'database_maintenance_reclaim_cleanup_failed');
  }
  if (replacement === null) throw reclaimError;
  return replacement;
}

function readLeaseRecord(path: string): DatabaseMaintenanceLeaseRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    throw new Error('database_maintenance_owner_unknown');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('database_maintenance_owner_unknown');
  }
  const record = parsed as Record<string, unknown>;
  if (record.kind !== 'app' && record.kind !== 'cli') {
    throw new Error('database_maintenance_owner_unknown');
  }
  if (!Number.isInteger(record.pid) || typeof record.pid !== 'number' || record.pid <= 0) {
    throw new Error('database_maintenance_owner_unknown');
  }
  if (typeof record.token !== 'string' || record.token.length === 0 || typeof record.acquiredAt !== 'string') {
    throw new Error('database_maintenance_owner_unknown');
  }
  return {
    kind: record.kind,
    pid: record.pid,
    token: record.token,
    acquiredAt: record.acquiredAt
  };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isNodeErrorCode(error, 'ESRCH')) {
      return false;
    }
    throw new Error('database_maintenance_owner_unknown');
  }
}

function isNodeErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}
