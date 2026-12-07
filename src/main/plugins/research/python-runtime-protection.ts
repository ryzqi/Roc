import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const rule = 'everyone deny write,append';

// ls -q replaces control characters in names. Only the mode and ACL records
// matter; neither filename formatting nor the order of operands is used.
function protectedEntries(output: string, count: number): boolean {
  const entries: boolean[] = [];
  for (const line of output.split('\n')) {
    if (/^[d-][rwxstST-]{9}[+@ ]/u.test(line)) entries.push(false);
    const acl = /^\s+0: group:everyone deny (\S+)$/u.exec(line);
    if (!acl || entries.length === 0) continue;
    const rights = new Set(acl[1]!.split(','));
    if (!rights.has('only_inherit') && ((rights.has('write') && rights.has('append'))
      || (rights.has('add_file') && rights.has('add_subdirectory')))) entries[entries.length - 1] = true;
  }
  return entries.length === count && entries.every(Boolean);
}

/** Add cache-write protection only to already inventoried regular files and directories.
 * ACLs preserve the receipted POSIX modes. Deletion stays available for owned
 * attempt cleanup. This is accidental-write prevention, not a tamper boundary.
 */
export async function protectPythonRuntime(prefix: string, paths: readonly string[], signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  let changed = false;
  try {
    if (process.platform !== 'darwin' || !isAbsolute(prefix) || await realpath(prefix) !== prefix) {
      throw new Error('invalid_runtime_protection_root');
    }
    for (let offset = 0; offset < paths.length; offset += 64) {
      signal.throwIfAborted();
      const batch = paths.slice(offset, offset + 64);
      const identities = await Promise.all(batch.map(async path => {
        const name = relative(prefix, path), info = await lstat(path);
        if (isAbsolute(name) || name === '..' || name.startsWith(`..${sep}`) || await realpath(path) !== path
          || (!info.isFile() && !info.isDirectory()) || info.uid !== process.getuid!()
          || (info.isFile() && info.nlink !== 1)) throw new Error('invalid_runtime_protection_entry');
        return info;
      }));
      const options = { encoding: 'utf8' as const, timeout: 10_000, maxBuffer: 1024 * 1024,
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } };
      const protectedBatch = async (): Promise<boolean> => protectedEntries(
        (await exec('/bin/ls', ['-ldeq', ...batch], options)).stdout, batch.length);
      // Reapplying an identical ACL changes ctime and can race native-code scans.
      if (await protectedBatch()) continue;
      signal.throwIfAborted();
      // Do not recurse or follow symlinks: chmod -R -P still modifies link targets
      // for ACL operations on macOS. Await completion before cancellation/cleanup.
      await exec('/bin/chmod', ['-h', '+a', rule, ...batch], options);
      changed = true;
      for (const [index, path] of batch.entries()) {
        const before = identities[index]!, after = await lstat(path);
        if (before.dev !== after.dev || before.ino !== after.ino || before.mode !== after.mode
          || before.size !== after.size || before.mtimeMs !== after.mtimeMs || await realpath(path) !== path) {
          throw new Error('runtime_changed_during_protection');
        }
      }
      if (!await protectedBatch()) throw new Error('runtime_protection_not_applied');
    }
    signal.throwIfAborted();
    return changed;
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('research_python_runtime_protection_failed', { cause });
  }
}
