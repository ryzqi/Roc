import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, open, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, posix, relative, resolve } from 'node:path';
import { FilesystemBackend, type EditResult, type WriteResult } from 'deepagents';
import { getCapabilityOperationContext, type WorkspaceWriteFileIdentity, type WorkspaceWriteRecoveryProof } from '../../kernel/capability-operation-context';
import type { WorkspacePathStructureChangeNotifier } from '../workspace-path-structure-event';
import { ToolEffectNotAppliedError } from './tool-effect-errors';

type FileSnapshot = Readonly<{
  version: string | null;
  mode: number | undefined;
  identity: WorkspaceWriteFileIdentity | null;
}>;

const pathLockTails = new Map<string, Promise<void>>();

export type FileTextEdit = Readonly<{oldString: string; newString: string; replaceAll?: boolean}>;
type FileEditTransactionRejection = Readonly<EditResult & {error: string; state: 'rejected'; effectOutcome: 'not_applied'}>;
export type FileEditTransactionResult = FileEditTransactionRejection | (EditResult & {
  previousVersion?: string;
  version?: string;
  changes?: readonly {index: number; occurrences: number}[];
  state?: never;
  effectOutcome?: never;
});

/** Only explicit transaction validation branches before publish may use this result. */
function rejectEditTransaction(error: string): FileEditTransactionRejection {
  return {error, state: 'rejected', effectOutcome: 'not_applied'};
}

/** A definite validation rejection before edit staging; preserve direct-backend error results. */
function rejectEditBeforePublication(error: string): EditResult {
  if (getCapabilityOperationContext() !== undefined) throw new ToolEffectNotAppliedError(error);
  return {error};
}

/** Keep upstream path/MIME handling for staging; publish complete bytes with a same-directory rename. */
export class AtomicFilesystemBackend extends FilesystemBackend {
  constructor(
    options: ConstructorParameters<typeof FilesystemBackend>[0],
    private readonly onWorkspacePathStructureChanged?: WorkspacePathStructureChangeNotifier
  ) {
    super(options);
  }

  override async write(path: string, content: string): Promise<WriteResult> {
    let target: string;
    try {
      target = this.hostPath(path);
    } catch (error) {
      return { error: formatWriteError(error) };
    }
    return withAtomicFilesystemPathLock(target, async () => {
      let expected: FileSnapshot;
      let initialParent: string;
      try {
        // These checks only read filesystem state. Keep their rejection separate
        // from staging/publication failures, which may already have effects.
        expected = await this.readTargetSnapshot(target);
        initialParent = await this.resolveParent(target);
      } catch (error) {
        const message = formatWriteError(error);
        if (getCapabilityOperationContext() !== undefined) {
          throw new ToolEffectNotAppliedError(message, {cause: error});
        }
        return {error: message};
      }
      try {
        return await this.publish(path, target, content, expected, initialParent);
      } catch (error) {
        return { error: formatWriteError(error) };
      }
    });
  }

  override async edit(path: string, oldString: string, newString: string, replaceAll = false): Promise<EditResult> {
    if (oldString.length === 0) return { error: 'edit_old_string_empty' };
    let target: string;
    try {
      target = this.hostPath(path);
    } catch (error) {
      return { error: formatWriteError(error) };
    }
    return withAtomicFilesystemPathLock(target, async () => {
      try {
        const expected = await this.readTargetSnapshot(target);
        const raw = await super.readRaw(path);
        if (raw.error !== undefined || raw.data === undefined || typeof raw.data.content !== 'string') {
          return { error: raw.error ?? 'edit_requires_text' };
        }
        const observed = await this.readTargetSnapshot(target);
        if (observed.version !== expected.version || hashContent(raw.data.content) !== expected.version) {
          return { error: 'atomic_write_version_conflict' };
        }
        const parts = raw.data.content.split(oldString);
        const occurrences = parts.length - 1;
        if (occurrences === 0) return rejectEditBeforePublication('edit_old_string_not_found');
        if (occurrences > 1 && !replaceAll) return rejectEditBeforePublication('edit_old_string_ambiguous');
        const content = replaceAll ? parts.join(newString) : raw.data.content.replace(oldString, () => newString);
        const result = await this.publish(path, target, content, expected, await this.resolveParent(target));
        if (result.error !== undefined) return result;
        return { path, filesUpdate: null, occurrences: replaceAll ? occurrences : 1 };
      } catch (error) {
        if (error instanceof ToolEffectNotAppliedError) throw error;
        return { error: formatWriteError(error) };
      }
    });
  }

  /** Validate every replacement against one snapshot and publish once. No partial edit can escape. */
  async editTransaction(path: string, edits: readonly FileTextEdit[], expectedVersion?: string): Promise<FileEditTransactionResult> {
    if (edits.length === 0 || edits.some(edit => edit.oldString.length === 0)) return rejectEditTransaction('edit_old_string_empty');
    let target: string;
    try {target = this.hostPath(path);} catch (error) {return {error: formatWriteError(error)};}
    return withAtomicFilesystemPathLock(target, async () => {
      try {
        const expected = await this.readTargetSnapshot(target);
        if (expectedVersion !== undefined && expected.version !== expectedVersion) return rejectEditTransaction('atomic_write_version_conflict');
        const raw = await super.readRaw(path);
        if (raw.error !== undefined || typeof raw.data?.content !== 'string') return {error: raw.error ?? 'edit_requires_text'};
        const observed = await this.readTargetSnapshot(target);
        if (observed.version !== expected.version || hashContent(raw.data.content) !== expected.version) {
          return rejectEditTransaction('atomic_write_version_conflict');
        }
        let content = raw.data.content;
        const changes: {index: number; occurrences: number}[] = [];
        for (const [index, edit] of edits.entries()) {
          const parts = content.split(edit.oldString);
          const occurrences = parts.length - 1;
          if (occurrences === 0) return rejectEditTransaction(`edit_old_string_not_found:${index}`);
          if (occurrences > 1 && !edit.replaceAll) return rejectEditTransaction(`edit_old_string_ambiguous:${index}`);
          content = edit.replaceAll ? parts.join(edit.newString) : content.replace(edit.oldString, () => edit.newString);
          changes.push({index, occurrences: edit.replaceAll ? occurrences : 1});
        }
        const published = await this.publish(path, target, content, expected, await this.resolveParent(target));
        if (published.error !== undefined) return published;
        return {path, filesUpdate: null, occurrences: changes.reduce((sum, edit) => sum + edit.occurrences, 0),
          previousVersion: expected.version!, version: hashContent(content), changes};
      } catch (error) {return {error: formatWriteError(error)};}
    });
  }

  private async publish(path: string, target: string, content: string, expected: FileSnapshot, initialParent: string): Promise<WriteResult> {
    const temporary = posix.join(posix.dirname(path), `.roc-${randomUUID()}-${posix.basename(path)}`);
    const staged = await super.write(temporary, content);
    if (staged.error !== undefined) return staged;
    const stagedPath = this.hostPath(temporary);
    let result: WriteResult;
    try {
      if (expected.mode !== undefined) await chmod(stagedPath, expected.mode);
      const descriptor = await open(stagedPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        await descriptor.sync();
      } finally {
        await descriptor.close();
      }

      const currentParent = await this.resolveParent(target);
      if (currentParent !== initialParent) throw new Error('atomic_write_parent_changed');
      const current = await this.readTargetSnapshot(target);
      if (current.version !== expected.version) throw new Error('atomic_write_version_conflict');

      const operationContext = getCapabilityOperationContext();
      const resultHash = hashContent(content);
      const recovery = operationContext?.toolName === 'write_file' && operationContext.canonicalToolIdentity === 'builtin:write_file'
        ? await this.createRecoveryProof(initialParent, temporary, stagedPath, expected) : undefined;
      operationContext?.recordReceipt({
        schemaVersion: 1,
        kind: 'workspace_write',
        phase: 'prepared',
        path,
        expectedVersion: expected.version,
        resultHash,
        ...(recovery === undefined ? {} : { recovery })
      });
      await rename(stagedPath, target);
      operationContext?.markSideEffectPublished();
      operationContext?.recordReceipt({
        schemaVersion: 1,
        kind: 'workspace_write',
        phase: 'published',
        path,
        expectedVersion: expected.version,
        resultHash,
        ...(recovery === undefined ? {} : { recovery })
      });

      try {
        this.onWorkspacePathStructureChanged?.(this.cwd, 'agent.atomic-write-published');
      } catch {
        // A diagnostic notification cannot turn an already-published filesystem write into a failure.
      }

      const directory = await open(initialParent, constants.O_RDONLY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      operationContext?.recordReceipt({
        schemaVersion: 1,
        kind: 'workspace_write',
        phase: 'durable',
        path,
        expectedVersion: expected.version,
        resultHash,
        ...(recovery === undefined ? {} : { recovery })
      });
      result = { path, filesUpdate: null };
    } catch (error) {
      result = { error: `atomic_write_failed:${error instanceof Error ? error.message : String(error)}` };
    }

    try {
      await unlink(stagedPath);
    } catch (error) {
      if (!isSystemErrorWithCode(error, 'ENOENT')) {
        return { error: `atomic_write_cleanup_failed:${error instanceof Error ? error.message : String(error)}` };
      }
    }
    return result;
  }

  protected async readTargetSnapshot(target: string): Promise<FileSnapshot> {
    let descriptor;
    try {
      descriptor = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (isSystemErrorWithCode(error, 'ENOENT')) return { version: null, mode: undefined, identity: null };
      if (isSystemErrorWithCode(error, 'ELOOP')) throw new Error('atomic_write_target_not_regular');
      throw error;
    }
    try {
      const stat = await descriptor.stat();
      if (!stat.isFile()) throw new Error('atomic_write_target_not_regular');
      const content = await descriptor.readFile();
      return {
        version: hashContent(content),
        mode: stat.mode & 0o777,
        identity: fileIdentity(stat)
      };
    } finally {
      await descriptor.close();
    }
  }

  private async createRecoveryProof(parentPath: string, stagingPath: string, stagedPath: string, expected: FileSnapshot): Promise<WorkspaceWriteRecoveryProof> {
    const workspacePath = await realpath(this.cwd);
    const [workspace, parent, staged] = await Promise.all([stat(workspacePath), stat(parentPath), stat(stagedPath)]);
    if (!workspace.isDirectory() || !parent.isDirectory() || !staged.isFile()) throw new Error('atomic_write_recovery_identity_invalid');
    return {
      schemaVersion: 1,
      workspace: { path: workspacePath, dev: String(workspace.dev), ino: String(workspace.ino) },
      parent: { path: parentPath, dev: String(parent.dev), ino: String(parent.ino) },
      stagingPath,
      staging: fileIdentity(staged),
      previous: expected.identity
    };
  }

  private async resolveParent(target: string): Promise<string> {
    const parent = await realpath(dirname(target));
    const root = await realpath(this.cwd);
    const child = relative(root, parent);
    if (child === '..' || child.startsWith('../') || isAbsolute(child)) throw new Error('atomic_write_outside_root');
    return parent;
  }

  private hostPath(path: string): string {
    if (!this.virtualMode || path.split('/').includes('..')) throw new Error('atomic_write_requires_virtual_path');
    return resolve(this.cwd, `.${path.startsWith('/') ? path : '/' + path}`);
  }
}

export async function withAtomicFilesystemPathLock<TResult>(path: string, operation: () => Promise<TResult>): Promise<TResult> {
  // Preserve backend error results for missing parents; successful writes use the canonical lock key.
  const parent = await realpath(dirname(path)).catch(() => dirname(path));
  const key = resolve(parent, basename(path));
  const previous = pathLockTails.get(key) ?? Promise.resolve();
  let releaseLock: () => void = () => undefined;
  const current = new Promise<void>((resolveLock) => {
    releaseLock = resolveLock;
  });
  const tail = previous.then(() => current);
  pathLockTails.set(key, tail);
  await previous;
  try {
    return await operation();
  } finally {
    releaseLock();
    if (pathLockTails.get(key) === tail) pathLockTails.delete(key);
  }
}

function fileIdentity(value: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }): WorkspaceWriteFileIdentity {
  return { dev: String(value.dev), ino: String(value.ino), size: value.size, mtimeMs: value.mtimeMs, ctimeMs: value.ctimeMs };
}

function hashContent(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function isSystemErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === code;
}

function formatWriteError(error: unknown): string {
  return `atomic_write_failed:${error instanceof Error ? error.message : String(error)}`;
}
