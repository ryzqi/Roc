import {constants, type Stats} from 'node:fs';
import {createHash} from 'node:crypto';
import {lstat, open, readFile, readdir, readlink, realpath} from 'node:fs/promises';
import {isAbsolute, join, relative, sep} from 'node:path';
import {z} from 'zod';
import {ovisModelDirectory, ovisModelIdentitySchema} from '../../../shared/schemas/research-ovis';
import {ovisModelDistributionSchema, ovisModelMetadata, ovisModelSpecSchema, ovisStructuredPromptPath} from './ovis-model-spec';
import type {OvisWorkerInstallation} from './ovis-worker';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const mode = z.number().int().min(0).max(0o7777);
const entrySchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('file'), mode, size: z.number().int().nonnegative(), sha256: digest}).strict(),
  z.object({type: z.literal('directory'), mode}).strict(),
  z.object({type: z.literal('symlink'), mode, target: z.string().min(1)}).strict()
]);
const receiptSchema = z.object({schemaVersion: z.literal(2), status: z.literal('installed'),
  python: z.object({basePrefix: z.string(), executable: z.string(), executableSha256: digest,
    sharedLibrary: z.string(), sharedLibrarySha256: digest, pythonVersion: z.literal('3.14.10'),
    implementation: z.literal('cpython'), machine: z.literal('arm64'), freeThreaded: z.literal(false)}),
  dependencies: z.record(z.string(), z.string()),
  model: ovisModelDistributionSchema,
  files: z.record(z.string(), entrySchema)
});
const hashBufferSize = 1024 * 1024;
const sameFile = (before: Stats, after: Stats): boolean =>
  before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
  before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && before.mode === after.mode &&
  before.nlink === after.nlink;

async function verifyFile(path: string, sha256: string, signal: AbortSignal, buffer: Buffer,
  observed?: Stats, capture?: Buffer): Promise<number> {
  signal.throwIfAborted();
  const before = observed ?? await lstat(path);
  if (!before.isFile() || before.nlink !== 1) {
    throw new Error('research_ovis_installation_file_invalid');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(before, await file.stat())) throw new Error('research_ovis_installation_changed');
    const hash = createHash('sha256');
    let offset = 0;
    while (offset < before.size) {
      signal.throwIfAborted();
      const {bytesRead} = await file.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (bytesRead === 0) throw new Error('research_ovis_installation_changed');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (capture) chunk.copy(capture, offset);
      offset += bytesRead;
    }
    if (hash.digest('hex') !== sha256 || !sameFile(before, await lstat(path))) throw new Error('research_ovis_installation_changed');
    signal.throwIfAborted();
    return before.size;
  } finally {await file.close();}
}

export type OvisInstallationInspection = {installation: OvisWorkerInstallation; entries: number; bytes: number;
  /** Integrity is separate from the full-cohort quality/release gate. */
  qualityQualified: false};

async function readReceipt(input: OvisWorkerInstallation, signal: AbortSignal, buffer: Buffer) {
  const identity = ovisModelIdentitySchema.parse(input.identity);
  signal.throwIfAborted();
  if (!isAbsolute(input.root) || !isAbsolute(input.pythonBase) || !isAbsolute(input.inferenceScript)) {
    throw new Error('research_ovis_absolute_path_required');
  }
  const rootInfo = await lstat(input.root), root = await realpath(input.root), pythonBase = await realpath(input.pythonBase);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('research_ovis_installation_directory_invalid');
  const receiptPath = join(root, 'receipt.json');
  const receiptInfo = await lstat(receiptPath), receiptSize = receiptInfo.size;
  if (receiptSize > 16 * 1024 ** 2) throw new Error('research_ovis_installation_receipt_limit');
  const bytes = Buffer.allocUnsafe(receiptSize);
  await verifyFile(receiptPath, identity.installationReceiptSha256, signal, buffer, receiptInfo, bytes);
  const receipt = receiptSchema.parse(JSON.parse(bytes.toString('utf8')));
  const names = Object.keys(receipt.files), roots = new Set(names.map(name => name.split('/')[0]));
  if (names.length === 0 || names.length > 100_000 || [ovisModelDirectory(identity), 'runtime', 'spec', 'tools'].some(name => !roots.has(name)) ||
      roots.size !== 4 || names.some(name => name.split('/').some(part => !part || part === '.' || part === '..') ||
        isAbsolute(name) || name.includes('\\') || /[\u0000-\u001f]/u.test(name))) {
    throw new Error('research_ovis_installation_inventory_invalid');
  }
  const metadata = ovisModelMetadata(receipt.model);
  const prompt = receipt.files[`${ovisModelDirectory(identity)}/${ovisStructuredPromptPath}`];
  if (metadata.revision !== identity.revision || metadata.quantization !== identity.quantization ||
      metadata.groupSize !== identity.groupSize || metadata.visionPrecision !== identity.visionPrecision ||
      prompt?.type !== 'file' || prompt.sha256 !== identity.promptSha256) {
    throw new Error('research_ovis_installation_model_invalid');
  }
  if (await realpath(receipt.python.basePrefix) !== pythonBase || receipt.dependencies.mlx !== '0.32.5' ||
      receipt.dependencies['mlx-vlm'] !== '0.8.1') throw new Error('research_ovis_installation_runtime_invalid');
  return {identity, root, pythonBase, receiptPath, receiptInfo, receipt, names};
}

export type OvisInstallationStatus = {identity: OvisWorkerInstallation['identity']; entries: number; bytes: number};

/** Metadata only: readiness to load is established by inspectOvisInstallation, never this result. */
export async function readOvisInstallationStatus(input: OvisWorkerInstallation, signal: AbortSignal): Promise<OvisInstallationStatus> {
  const {identity, root, receipt, names} = await readReceipt(input, signal, Buffer.allocUnsafe(hashBufferSize));
  for (const name of [ovisModelDirectory(identity), 'runtime', 'spec', 'tools']) {
    signal.throwIfAborted();
    const info = await lstat(join(root, name));
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('research_ovis_installation_directory_invalid');
  }
  let bytes = 0;
  for (const entry of Object.values(receipt.files)) {
    if (entry.type !== 'file') continue;
    if (entry.size > 2 * 1024 ** 3 || bytes + entry.size > 6 * 1024 ** 3) {
      throw new Error('research_ovis_installation_size_limit');
    }
    bytes += entry.size;
  }
  return {identity, entries: names.length, bytes};
}

/** The expected receipt hash must come from a trusted preparation transaction, never from the inspected directory itself. */
export async function inspectOvisInstallation(input: OvisWorkerInstallation, signal: AbortSignal): Promise<OvisInstallationInspection> {
  const buffer = Buffer.allocUnsafe(hashBufferSize);
  const {identity, root, pythonBase, receiptPath, receiptInfo, receipt, names} = await readReceipt(input, signal, buffer);
  const python = await realpath(receipt.python.executable);
  const inBase = (path: string): boolean => {const name = relative(pythonBase, path);
    return name !== '' && !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);};
  if (!inBase(python) || !inBase(await realpath(receipt.python.sharedLibrary))) throw new Error('research_ovis_installation_runtime_invalid');
  await verifyFile(python, receipt.python.executableSha256, signal, buffer);
  await verifyFile(receipt.python.sharedLibrary, receipt.python.sharedLibrarySha256, signal, buffer);
  await verifyFile(input.inferenceScript, identity.inferenceSha256, signal, buffer);
  let installedBytes = 0;
  const seen = new Set<string>();
  const visit = async (directory: string): Promise<void> => {
    signal.throwIfAborted();
    for (const name of (await readdir(directory)).sort()) {
      if (directory === root && name === 'receipt.json') continue;
      const path = join(directory, name), key = relative(root, path).split(sep).join('/'), expected = receipt.files[key];
      const info = await lstat(path);
      // Finder writes view metadata after installation; receipt-pinned entries still verify normally.
      if (!expected && name === '.DS_Store' && info.isFile()) continue;
      if (!expected || seen.size >= 100_000) throw new Error('research_ovis_installation_inventory_changed');
      seen.add(key);
      if ((info.mode & 0o7777) !== expected.mode) throw new Error('research_ovis_installation_mode_changed');
      if (expected.type === 'symlink') {
        if (!info.isSymbolicLink() || await readlink(path) !== expected.target) throw new Error('research_ovis_installation_link_changed');
        const target = await realpath(path), name = relative(root, target);
        if (target !== python && (name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name))) {
          throw new Error('research_ovis_installation_link_escape');
        }
      } else if (expected.type === 'directory') {
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('research_ovis_installation_directory_invalid');
        await visit(path);
      } else {
        if (expected.size > 2 * 1024 ** 3 || installedBytes + expected.size > 6 * 1024 ** 3) {
          throw new Error('research_ovis_installation_size_limit');
        }
        if (info.size !== expected.size) throw new Error('research_ovis_installation_file_invalid');
        installedBytes += await verifyFile(path, expected.sha256, signal, buffer, info);
      }
    }
  };
  await visit(root);
  if (seen.size !== names.length) throw new Error('research_ovis_installation_inventory_changed');
  await verifyFile(receiptPath, identity.installationReceiptSha256, signal, buffer, receiptInfo);
  const manifest = ovisModelSpecSchema.safeParse(JSON.parse((await readFile(join(root, 'spec/prequantized.lock.json'))).toString('utf8')));
  if (!manifest.success || JSON.stringify(ovisModelDistributionSchema.parse(manifest.data.model)) !== JSON.stringify(receipt.model) ||
      manifest.data.model.files.some(file => {
        const entry = receipt.files[`${ovisModelDirectory(identity)}/${file.path}`];
        return entry?.type !== 'file' || entry.size !== file.size || entry.sha256 !== file.sha256;
      })) throw new Error('research_ovis_installation_model_invalid');
  const inferenceScript = await realpath(input.inferenceScript);
  signal.throwIfAborted();
  return {installation: {root, pythonBase, inferenceScript, identity},
    entries: seen.size, bytes: installedBytes, qualityQualified: false};
}

/** Tracks active acquisitions without loading MLX. Mutations must check leases before touching installed bytes. */
export class OvisModelStore {
  private leases = 0;
  constructor(private readonly installation: OvisWorkerInstallation) {}

  get busy(): boolean {return this.leases !== 0;}

  async acquire(signal: AbortSignal): Promise<OvisInstallationInspection & {release: () => void}> {
    this.leases++;
    let released = false;
    const release = (): void => {if (!released) {released = true; this.leases--;}};
    try {return {...await inspectOvisInstallation(this.installation, signal), release};}
    catch (error) {release(); throw error;}
  }
}
