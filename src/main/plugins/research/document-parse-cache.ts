import {randomUUID} from 'node:crypto';
import {copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename} from 'node:fs/promises';
import {dirname, extname, isAbsolute, join, relative} from 'node:path';
import {ZodError} from 'zod';
import type {DocumentResultReceipt} from './document-result-receipt';
import {maximumOvisSourceBytes} from './ovis-stage-contract';
import {hasUnprovenResearchProcessExit} from './process-exit-state';
import {waitForSharedParse} from './ovis-shared-parse';
import {acquireOvisOperationReservation} from './ovis-operation-reservation';
import {createResearchDirectory, inspectResearchFile, researchContentHash, researchPath, researchRelativePath} from './research-files';
import {captureParseCacheRecord, checkParseCacheDirectory, deliverCachedParse, parseCacheCopyMode, parseCacheDirectory,
  readParseCacheRecord, removeParseCacheDirectory, sealParseCacheRecord, syncParseCacheDirectory,
  type ParseCacheDirectory, type ParseCacheRecord} from './document-parse-cache-files';

type Paths = {projectRoot: string; sourcePath: string; jobDir: string; outputDir: string; expectedSourceHash: string};
type Request = Omit<Paths, 'expectedSourceHash'> & {expectedSourceHash?: string; identity: string; signal: AbortSignal};
type Result = {directory: ParseCacheDirectory; record: ParseCacheRecord};
type Producer = (paths: Paths, signal: AbortSignal) => Promise<DocumentResultReceipt>;
type Run = {controller: AbortController; result: Promise<Result>; detached: Promise<void>; readers: number};
type User = {sourceHash: string; controller: AbortController; done: Promise<void>; failure?: unknown};
type Lifecycle = {owners: Map<string, Set<string>>; deletedAt: Map<string, number>; users: Set<User>};
export type DocumentParseCacheDeletion = {purge(sourceHashes: readonly string[]): Promise<void>; release(): void};

// The app's single-instance/database lease owns the profile. Both services and every toolchain instance
// live in Main; sandboxed parser workers never own a cache. Share coordination across those instances.
const active = new Map<string, Run>();
const lifecycles = new Map<string, Lifecycle>();
let deletionEpoch = 0;
function lifecycle(root: string): Lifecycle {
  let state = lifecycles.get(root);
  if (!state) {state = {owners: new Map(), deletedAt: new Map(), users: new Set()}; lifecycles.set(root, state);}
  return state;
}
const deleted = (): Error => new Error('research_parse_cache_deleted');
const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
function invalidEntry(error: unknown): boolean {
  return isMissing(error) || error instanceof SyntaxError || error instanceof ZodError ||
    error instanceof Error && /^(research_(parse_cache_(artifact|binding|file)|document_result_|ovis_|file_|path_symlink|relative_path_invalid))/u.test(error.message);
}

/** The checkpoint commits at parser completion, before either caller starts enrichment or embedding. */
export class DocumentParseCache {
  constructor(private readonly modelsRoot: string) {}

  private async root(): Promise<ParseCacheDirectory> {
    if (!isAbsolute(this.modelsRoot)) throw new Error('research_parse_cache_root_invalid');
    try {
      if ((await lstat(this.modelsRoot)).isSymbolicLink()) throw new Error('research_parse_cache_root_invalid');
    } catch (error) {if (!isMissing(error)) throw error;}
    await mkdir(this.modelsRoot, {recursive: true, mode: 0o700});
    const root = await realpath(this.modelsRoot);
    return parseCacheDirectory(await createResearchDirectory(root, 'parse-cache/v1'));
  }

  /** Covers identity/model lookup, force parses and delivery, including requests still hashing at deletion. */
  async withSource<T>(input: Omit<Request, 'identity'>,
    action: (deletionSignal: AbortSignal, sourceHash: string) => Promise<T>): Promise<T> {
    const enteredAt = deletionEpoch;
    input.signal.throwIfAborted();
    const root = await this.root(), state = lifecycle(root.path);
    const projectRoot = await realpath(input.projectRoot);
    const source = researchRelativePath(relative(input.projectRoot, input.sourcePath));
    const sourceHash = (await inspectResearchFile(projectRoot, source, maximumOvisSourceBytes, input.signal)).sha256;
    if (input.expectedSourceHash !== undefined && sourceHash !== input.expectedSourceHash) throw new Error('research_document_source_changed');
    if ((state.deletedAt.get(sourceHash) ?? 0) > enteredAt || [...state.owners.values()].some(hashes => hashes.has(sourceHash))) throw deleted();
    let finish!: () => void;
    const user: User = {sourceHash, controller: new AbortController(), done: new Promise(resolve => {finish = resolve;})};
    state.users.add(user);
    try {return await action(user.controller.signal, sourceHash);}
    catch (error) {if (hasUnprovenResearchProcessExit(error)) user.failure = error; throw error;}
    finally {if (user.failure === undefined) state.users.delete(user); finish();}
  }

  /** The durable library deletion manifest owns this reservation until all cleanup commits. */
  async beginDeletion(owner: string, sourceHashes: readonly string[]): Promise<DocumentParseCacheDeletion> {
    const root = await this.root(), state = lifecycle(root.path);
    const reserve = async (hashes: readonly string[]): Promise<void> => {
      if (hashes.some(hash => !/^[a-f0-9]{64}$/u.test(hash))) throw new Error('research_parse_cache_hash_invalid');
      const owned = state.owners.get(owner) ?? new Set<string>();
      state.owners.set(owner, owned);
      for (const hash of hashes) {
        if (!owned.has(hash)) {owned.add(hash); state.deletedAt.set(hash, ++deletionEpoch);}
      }
      const users = [...state.users].filter(user => owned.has(user.sourceHash));
      for (const user of users) user.controller.abort(deleted());
      await Promise.all(users.map(user => user.done));
      for (const user of users) if (user.failure !== undefined) throw user.failure;
    };
    await reserve(sourceHashes);
    return {
      purge: async hashes => {
        await reserve(hashes);
        await checkParseCacheDirectory(root);
        const owned = state.owners.get(owner)!;
        for (const name of await readdir(root.path)) {
          // Source identity is in the name before any PDF bytes are copied. Even partial/corrupt
          // receipts and interrupted snapshots are removable without reading their content.
          const match = /^\.?([a-f0-9]{64})-[a-f0-9]{64}(?:-[a-zA-Z0-9.-]+)?$/u.exec(name);
          if (!match || !owned.has(match[1]!)) continue;
          await checkParseCacheDirectory(root);
          const directory = await parseCacheDirectory(join(root.path, name));
          if (name.startsWith('.')) {
            // An independently supervised parser can outlive Main. This guard rejects orphan
            // use in the same OS boot and recovers only after a different boot proves exit.
            const reservation = await acquireOvisOperationReservation(directory.path);
            reservation.release();
          }
          await removeParseCacheDirectory(directory);
        }
        await syncParseCacheDirectory(root);
      },
      release: () => {
        // A request may still be hashing and therefore absent from users. Reject every request
        // begun before cleanup finished; only a fresh, intentional import can reopen this hash.
        for (const hash of state.owners.get(owner) ?? []) state.deletedAt.set(hash, ++deletionEpoch);
        state.owners.delete(owner);
      }
    };
  }

  async parse(input: Request, produce: Producer, deletionSignal: AbortSignal): Promise<DocumentResultReceipt> {
    const {signal} = input;
    signal.throwIfAborted();
    const projectRoot = await realpath(input.projectRoot);
    const source = researchRelativePath(relative(input.projectRoot, input.sourcePath));
    const sourceHash = (await inspectResearchFile(projectRoot, source, maximumOvisSourceBytes, signal)).sha256;
    if (input.expectedSourceHash !== undefined && sourceHash !== input.expectedSourceHash) throw new Error('research_document_source_changed');
    const jobRelative = relative(input.projectRoot, input.jobDir);
    const job = await parseCacheDirectory(jobRelative ? await researchPath(projectRoot, jobRelative) : projectRoot);
    const destination = researchRelativePath(relative(input.jobDir, input.outputDir));
    const output = join(job.path, destination), parentRelative = relative(job.path, dirname(output));
    const parent = parentRelative ? await parseCacheDirectory(await researchPath(job.path, parentRelative)) : job;
    const root = await this.root(), extension = extname(source).toLowerCase();
    const key = researchContentHash(JSON.stringify([1, sourceHash, extension, input.identity]));
    const activeKey = join(root.path, `${sourceHash}-${key}`);
    const verify = async (): Promise<void> => {
      if ((await inspectResearchFile(projectRoot, source, maximumOvisSourceBytes, signal)).sha256 !== sourceHash) {
        throw new Error('research_document_source_changed');
      }
    };
    let run = active.get(activeKey);
    while (run?.controller.signal.aborted) {
      // Never join a dying worker or start its replacement before shutdown is proven.
      await waitForSharedParse(run.result.catch(error => {if (hasUnprovenResearchProcessExit(error)) throw error;}), signal);
      if (active.get(activeKey) === run) active.delete(activeKey);
      run = active.get(activeKey);
    }
    deletionSignal.throwIfAborted();
    if (!run) {
      const controller = new AbortController();
      let detach!: () => void;
      const detached = new Promise<void>(resolve => {detach = resolve;});
      run = {controller, detached, readers: 0, result: this.loadOrProduce(root, key, sourceHash,
        projectRoot, source, extension, produce, controller.signal, detach).finally(detach)};
      active.set(activeKey, run);
    }
    run.readers++;
    try {
      const result = await waitForSharedParse(waitForSharedParse(run.result, deletionSignal), signal);
      return await deliverCachedParse(result.directory, result.record, parent, output, verify, signal, deletionSignal);
    } finally {
      if (--run.readers === 0) {
        run.controller.abort();
        await run.result.catch(error => {if (hasUnprovenResearchProcessExit(error)) throw error;});
        if (active.get(activeKey) === run) active.delete(activeKey);
      } else {
        // A departing initiator may delete its source/job only after the private snapshot exists.
        await run.detached;
      }
    }
  }

  private async loadOrProduce(root: ParseCacheDirectory, key: string, sourceHash: string,
    projectRoot: string, source: string, extension: string, produce: Producer, signal: AbortSignal,
    detach: () => void): Promise<Result> {
    await checkParseCacheDirectory(root);
    const name = `${sourceHash}-${key}`, target = join(root.path, name);
    let existing: ParseCacheDirectory | undefined;
    try {existing = await parseCacheDirectory(target);} catch (error) {if (!isMissing(error)) throw error;}
    if (existing) {
      try {
        const record = await readParseCacheRecord(existing, key, sourceHash, signal);
        detach();
        return {directory: existing, record};
      } catch (error) {
        signal.throwIfAborted();
        if (!invalidEntry(error)) throw error;
        // Quarantine only the checked, cache-owned inode, never a symlink or caller output.
        await checkParseCacheDirectory(root);
        await checkParseCacheDirectory(existing);
        const invalid = join(root.path, `.${name}-${randomUUID()}.invalid`);
        await rename(target, invalid);
        await removeParseCacheDirectory({...existing, path: invalid});
      }
    }
    signal.throwIfAborted();
    const staging = await parseCacheDirectory(await mkdtemp(join(root.path, `.${name}-`)));
    let reservation: Awaited<ReturnType<typeof acquireOvisOperationReservation>> | undefined;
    let retain = false;
    try {
      reservation = await acquireOvisOperationReservation(staging.path);
      await syncParseCacheDirectory(staging);
      await syncParseCacheDirectory(root);
      const jobDir = await createResearchDirectory(staging.path, 'job');
      const paths = {projectRoot: staging.path, sourcePath: join(staging.path, 'source' + extension),
        jobDir, outputDir: join(jobDir, 'output'), expectedSourceHash: sourceHash};
      await copyFile(await researchPath(projectRoot, source), paths.sourcePath, parseCacheCopyMode);
      if ((await inspectResearchFile(staging.path, 'source' + extension, maximumOvisSourceBytes, signal)).sha256 !== sourceHash) {
        throw new Error('research_document_source_changed');
      }
      detach();
      const receipt = await produce(paths, signal);
      signal.throwIfAborted();
      if ((await inspectResearchFile(staging.path, 'source' + extension, maximumOvisSourceBytes, signal)).sha256 !== sourceHash) {
        throw new Error('research_document_source_changed');
      }
      const directory = await parseCacheDirectory(paths.outputDir);
      const record = await captureParseCacheRecord(directory, receipt, key, sourceHash, signal);
      await sealParseCacheRecord(directory, record, signal);
      await checkParseCacheDirectory(root);
      await checkParseCacheDirectory(directory);
      signal.throwIfAborted();
      // Atomic directory publication is the sole commit point. Interrupted staging trees are never read.
      await rename(directory.path, target);
      await syncParseCacheDirectory(root);
      return {directory: {...directory, path: target}, record};
    } catch (error) {
      retain = hasUnprovenResearchProcessExit(error);
      throw error;
    } finally {
      // Preserve private files while a worker may still be alive, matching the existing parser boundary.
      if (!retain) {
        reservation?.release();
        await removeParseCacheDirectory(staging);
      }
    }
  }
}
