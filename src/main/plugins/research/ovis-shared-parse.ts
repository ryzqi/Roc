import {constants} from 'node:fs';
import {copyFile, cp, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {dirname, extname, join, relative} from 'node:path';
import {ovisModelIdentitySchema, type OvisModelIdentity} from '../../../shared/schemas/research-ovis';
import {documentResultReceiptSchema, type DocumentResultReceipt} from './document-result-receipt';
import {maximumOvisSourceBytes} from './ovis-stage-contract';
import {hasUnprovenResearchProcessExit} from './process-exit-state';
import type {ResearchProcessingTrace} from './processing-trace';
import {inspectResearchFile, researchPath, researchRelativePath} from './research-files';

type Paths = {projectRoot: string; sourcePath: string; jobDir: string; outputDir: string};
type Request = Paths & {expectedSourceHash: string; pages: readonly number[] | null; model: OvisModelIdentity;
  signal: AbortSignal; trace?: ResearchProcessingTrace};
type Identity = DocumentResultReceipt['outputIdentity'];
type OwnedDirectory = {path: string; identity: Identity};
type Run = {directory: OwnedDirectory; controller: AbortController; result: Promise<DocumentResultReceipt>; readers: number};
const cloneMode = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE;

/** Each subscriber can leave while the remaining subscribers still own the work. */
export function waitForSharedParse<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('research_document_parse_cancelled'));
    signal.addEventListener('abort', abort, {once: true});
    promise.then(value => {signal.removeEventListener('abort', abort); resolve(value);},
      error => {signal.removeEventListener('abort', abort); reject(error);});
  });
}

async function verifySource(root: string, path: string, expected: string, signal: AbortSignal): Promise<void> {
  if ((await inspectResearchFile(root, path, maximumOvisSourceBytes, signal)).sha256 !== expected) {
    throw new Error('research_document_source_changed');
  }
}

async function directoryIdentity(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) {
    throw new Error('research_ovis_output_changed');
  }
  return {dev: info.dev, ino: info.ino};
}

async function checkDirectory(path: string, identity: Identity) {
  const current = await directoryIdentity(path);
  if (current.dev !== identity.dev || current.ino !== identity.ino) throw new Error('research_ovis_output_changed');
}

async function authorizedDirectory(root: string, path: string): Promise<OwnedDirectory> {
  const result = path === '' ? root : await researchPath(root, path);
  return {path: result, identity: await directoryIdentity(result)};
}

async function removeOwned(directory: OwnedDirectory): Promise<void> {
  await checkDirectory(directory.path, directory.identity);
  await rm(directory.path, {recursive: true});
}

/** The producer has exited, the sandboxed finalizer validated its assets, and only this process owns the tree.
 * Each recipient gets its own files, completion marker and inode-bound IPC receipt. */
async function deliver(from: string, parent: OwnedDirectory, to: string, value: DocumentResultReceipt, expected: string,
  recheckSource: () => Promise<void>, signal: AbortSignal): Promise<DocumentResultReceipt> {
  signal.throwIfAborted();
  const receipt = documentResultReceiptSchema.parse(value);
  if (receipt.sourceHash !== expected || receipt.engine !== 'ovisocr3-mlx') throw new Error('research_document_result_binding_invalid');
  await checkDirectory(from, receipt.outputIdentity);
  await checkDirectory(parent.path, parent.identity);
  await mkdir(to, {mode: 0o700});
  const identity = await directoryIdentity(to);
  try {
    const manifest = join(from, 'manifest.json');
    const validateEntry = async (path: string): Promise<boolean> => {
      signal.throwIfAborted();
      const info = await lstat(path);
      if (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)) throw new Error('research_ovis_file_invalid');
      return true;
    };
    for (const name of await readdir(from)) {
      if (name === 'manifest.json') continue;
      await cp(join(from, name), join(to, name), {recursive: true, force: false, errorOnExist: true,
        mode: cloneMode, filter: validateEntry});
    }
    const artifact = await inspectResearchFile(to, receipt.artifact.path, receipt.artifact.bytes, signal);
    if (artifact.bytes !== receipt.artifact.bytes || artifact.sha256 !== receipt.artifact.sha256) {
      throw new Error('research_document_result_artifact_changed');
    }
    const marker = await lstat(manifest);
    if (!marker.isFile() || marker.nlink !== 1) throw new Error('research_ovis_file_invalid');
    const pending = join(to, '.manifest-' + randomUUID());
    await copyFile(manifest, pending, cloneMode);
    await recheckSource();
    await checkDirectory(from, receipt.outputIdentity);
    await checkDirectory(parent.path, parent.identity);
    await checkDirectory(to, identity);
    signal.throwIfAborted();
    await rename(pending, join(to, 'manifest.json'));
    signal.throwIfAborted();
    return {...receipt, outputIdentity: identity};
  } catch (error) {
    await checkDirectory(parent.path, parent.identity);
    await removeOwned({path: to, identity});
    throw error;
  }
}

/** One instance per plugin/data profile. A key is usable only after checking this caller's own original. */
export class SharedOvisParses {
  private readonly active = new Map<string, Run>();

  async parse(input: Request, produce: (paths: Paths, signal: AbortSignal) => Promise<DocumentResultReceipt>): Promise<DocumentResultReceipt> {
    const {signal, expectedSourceHash} = input;
    signal.throwIfAborted();
    const root = await realpath(input.projectRoot), source = researchRelativePath(relative(input.projectRoot, input.sourcePath));
    const job = await authorizedDirectory(root, relative(input.projectRoot, input.jobDir));
    const destination = researchRelativePath(relative(input.jobDir, input.outputDir));
    const parentPath = relative(input.jobDir, dirname(input.outputDir));
    const parent = parentPath ? await authorizedDirectory(job.path, parentPath) : job;
    const output = join(job.path, destination);
    if (dirname(output) !== parent.path) throw new Error('research_ovis_output_changed');
    await verifySource(root, source, expectedSourceHash, signal);
    const extension = extname(source).toLowerCase();
    const key = JSON.stringify([expectedSourceHash, extension, input.pages, ovisModelIdentitySchema.parse(input.model)]);
    let unusedDirectory: OwnedDirectory | undefined;
    try {
      let run = this.active.get(key);
      let joined = run !== undefined;
      if (!run) {
        // Detach from the initiating caller's source and job before it can return or be removed.
        const path = await mkdtemp(join(await realpath(tmpdir()), 'roc-ovis-parse-'));
        unusedDirectory = {path, identity: await directoryIdentity(path)};
        const jobDir = join(path, 'job');
        const paths = {projectRoot: path, sourcePath: join(path, 'source' + extension),
          jobDir, outputDir: join(jobDir, 'output')};
        await mkdir(jobDir, {mode: 0o700});
        await copyFile(await researchPath(root, source), paths.sourcePath, cloneMode);
        signal.throwIfAborted();
        // Another caller may have finished its snapshot during ours.
        run = this.active.get(key);
        joined = run !== undefined;
        if (!run) {
          const controller = new AbortController();
          run = {directory: unusedDirectory, controller, readers: 0,
            result: produce(paths, controller.signal)};
          unusedDirectory = undefined;
          this.active.set(key, run);
        }
      }
      run.readers++;
      try {
        if (unusedDirectory) {
          // A concurrent producer published first. Release our unused source copy before waiting for inference.
          await removeOwned(unusedDirectory);
          unusedDirectory = undefined;
        }
        const wait = () => waitForSharedParse(run.result, signal);
        const receipt = joined && input.trace ? await input.trace.run('ovis_shared_wait', wait) : await wait();
        return await deliver(join(run.directory.path, 'job', 'output'), parent, output, receipt, expectedSourceHash,
          () => verifySource(root, source, expectedSourceHash, signal), signal);
      } finally {
        if (--run.readers === 0) {
          if (this.active.get(key) === run) this.active.delete(key);
          run.controller.abort();
          // The last subscriber also owns shutdown. Preserve everything on an unproven exit.
          await run.result.catch(error => {if (hasUnprovenResearchProcessExit(error)) throw error;});
          await removeOwned(run.directory);
        }
      }
    } finally {
      if (unusedDirectory) await removeOwned(unusedDirectory);
    }
  }
}
