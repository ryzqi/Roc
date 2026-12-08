import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {copyFile, lstat, mkdir, open, readdir, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {z} from 'zod';
import {researchDocumentLimits} from '../../../shared/schemas/research-production';
import {documentResultReceiptSchema, type DocumentResultReceipt} from './document-result-receipt';
import {createResearchDirectory, inspectResearchFile, readResearchFile, researchContentHash, researchPath, researchRelativePath} from './research-files';

const metadataName = '.parse-cache.json';
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const maxEntries = 2 * (researchDocumentLimits.maxAssets + 1000);
const maxTotalBytes = researchDocumentLimits.maxTotalAssetBytes + 3 * researchDocumentLimits.maxArtifactBytes;
const maxMetadataBytes = 4 * 1024 * 1024;
const entrySchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('directory'), path: z.string().max(1000)}).strict(),
  z.object({type: z.literal('file'), path: z.string().max(1000), sha256: digest,
    bytes: z.number().int().nonnegative().max(researchDocumentLimits.maxArtifactBytes)}).strict()
]);
const recordSchema = z.object({version: z.literal(1), key: digest, receipt: documentResultReceiptSchema,
  entries: z.array(entrySchema).min(1).max(maxEntries)}).strict();
const sealedRecordSchema = z.object({record: recordSchema, sha256: digest}).strict();
export type ParseCacheRecord = z.infer<typeof recordSchema>;
export type ParseCacheDirectory = {path: string; identity: DocumentResultReceipt['outputIdentity']};
export const parseCacheCopyMode = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE;

export async function parseCacheDirectory(path: string): Promise<ParseCacheDirectory> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) {
    throw new Error('research_parse_cache_directory_changed');
  }
  return {path, identity: {dev: info.dev, ino: info.ino}};
}

export async function checkParseCacheDirectory(directory: ParseCacheDirectory): Promise<void> {
  const {identity} = await parseCacheDirectory(directory.path);
  if (identity.dev !== directory.identity.dev || identity.ino !== directory.identity.ino) {
    throw new Error('research_parse_cache_directory_changed');
  }
}

export async function removeParseCacheDirectory(directory: ParseCacheDirectory): Promise<void> {
  await checkParseCacheDirectory(directory);
  await rm(directory.path, {recursive: true});
}

/** No links, special files, unbounded trees, or files omitted from the integrity record. */
async function inventory(directory: ParseCacheDirectory, signal: AbortSignal): Promise<ParseCacheRecord['entries']> {
  const entries: ParseCacheRecord['entries'] = [];
  let total = 0;
  const visit = async (path: string): Promise<void> => {
    for (const name of (await readdir(join(directory.path, path))).sort()) {
      signal.throwIfAborted();
      if (path === '' && name === metadataName) continue;
      const relative = researchRelativePath(path ? `${path}/${name}` : name);
      if (relative.length > 1000 || entries.length >= maxEntries) throw new Error('research_parse_cache_artifact_limit');
      const target = await researchPath(directory.path, relative), info = await lstat(target);
      if (info.isDirectory()) {
        entries.push({type: 'directory', path: relative});
        await visit(relative);
      } else {
        if (!info.isFile() || info.nlink !== 1) throw new Error('research_parse_cache_file_invalid');
        const inspected = await inspectResearchFile(directory.path, relative, researchDocumentLimits.maxArtifactBytes, signal);
        total += inspected.bytes;
        if (total > maxTotalBytes) throw new Error('research_parse_cache_artifact_limit');
        entries.push({type: 'file', path: relative, ...inspected});
      }
    }
  };
  await checkParseCacheDirectory(directory);
  await visit('');
  await checkParseCacheDirectory(directory);
  return entries;
}

function validateReceipt(directory: ParseCacheDirectory, value: DocumentResultReceipt,
  sourceHash: string, entries: ParseCacheRecord['entries']): void {
  const receipt = documentResultReceiptSchema.parse(value);
  if (receipt.sourceHash !== sourceHash || receipt.outputIdentity.dev !== directory.identity.dev ||
      receipt.outputIdentity.ino !== directory.identity.ino) throw new Error('research_parse_cache_binding_invalid');
  const files = new Map(entries.flatMap(entry => entry.type === 'file' ? [[entry.path, entry] as const] : []));
  const artifact = files.get(receipt.artifact.path);
  if (artifact?.sha256 !== receipt.artifact.sha256 || artifact.bytes !== receipt.artifact.bytes) {
    throw new Error('research_parse_cache_artifact_changed');
  }
  for (const path of ['artifacts/middle.json', 'artifacts/document.md',
    ...(receipt.engine === 'ovisocr3-mlx' ? ['manifest.json'] : [])]) {
    if (!files.has(path)) throw new Error('research_parse_cache_artifact_missing');
  }
}

export async function captureParseCacheRecord(directory: ParseCacheDirectory, receipt: DocumentResultReceipt,
  key: string, sourceHash: string, signal: AbortSignal): Promise<ParseCacheRecord> {
  const entries = await inventory(directory, signal);
  // The producer's isolated publication collector has already validated all scientific evidence and references.
  // Main pins its complete output tree without decoding large structured documents or raw model responses.
  validateReceipt(directory, receipt, sourceHash, entries);
  return recordSchema.parse({version: 1, key, receipt, entries});
}

export async function readParseCacheRecord(directory: ParseCacheDirectory, key: string,
  sourceHash: string, signal: AbortSignal): Promise<ParseCacheRecord> {
  const marker = await researchPath(directory.path, metadataName), info = await lstat(marker);
  if (!info.isFile() || info.nlink !== 1) throw new Error('research_parse_cache_file_invalid');
  const {record, sha256} = sealedRecordSchema.parse(JSON.parse(
    (await readResearchFile(directory.path, metadataName, maxMetadataBytes)).toString('utf8')));
  // Include the receipt in the checksum: its fingerprint/engine must not silently drift on a receipt-only hit.
  if (researchContentHash(JSON.stringify(record)) !== sha256) throw new Error('research_parse_cache_binding_invalid');
  if (record.key !== key) throw new Error('research_parse_cache_binding_invalid');
  if (JSON.stringify(await inventory(directory, signal)) !== JSON.stringify(record.entries)) {
    throw new Error('research_parse_cache_artifact_changed');
  }
  validateReceipt(directory, record.receipt, sourceHash, record.entries);
  return record;
}

async function syncPath(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {await handle.sync();} finally {await handle.close();}
}

/** Only this process's private completed output may acquire a cache marker. */
export async function sealParseCacheRecord(directory: ParseCacheDirectory, record: ParseCacheRecord,
  signal: AbortSignal): Promise<void> {
  const encoded = JSON.stringify({record, sha256: researchContentHash(JSON.stringify(record))}) + '\n';
  if (Buffer.byteLength(encoded) > maxMetadataBytes) throw new Error('research_parse_cache_artifact_limit');
  for (const entry of record.entries) {
    signal.throwIfAborted();
    await syncPath(await researchPath(directory.path, entry.path));
  }
  await checkParseCacheDirectory(directory);
  signal.throwIfAborted();
  await writeFile(join(directory.path, metadataName), encoded, {flag: 'wx', mode: 0o600, signal});
  await syncPath(join(directory.path, metadataName));
  await syncPath(directory.path);
}

export async function syncParseCacheDirectory(directory: ParseCacheDirectory): Promise<void> {
  await checkParseCacheDirectory(directory);
  await syncPath(directory.path);
}

/** Each caller gets independent files and a receipt bound to its own output inode. Never overwrite its output. */
export async function deliverCachedParse(directory: ParseCacheDirectory, record: ParseCacheRecord,
  parent: ParseCacheDirectory, output: string, recheckSource: () => Promise<void>, signal: AbortSignal,
  deletionSignal: AbortSignal): Promise<DocumentResultReceipt> {
  signal.throwIfAborted();
  deletionSignal.throwIfAborted();
  await checkParseCacheDirectory(directory);
  await checkParseCacheDirectory(parent);
  if (dirname(output) !== parent.path) throw new Error('research_parse_cache_directory_changed');
  await mkdir(output, {mode: 0o700});
  const owned = await parseCacheDirectory(output);
  try {
    // Ovis's completion marker remains last, including when the copy is interrupted.
    const pendingManifest = '.manifest-' + randomUUID();
    let hasManifest = false;
    for (const entry of record.entries) {
      signal.throwIfAborted();
      deletionSignal.throwIfAborted();
      if (entry.type === 'directory') {await createResearchDirectory(output, entry.path); continue;}
      const source = await researchPath(directory.path, entry.path), info = await lstat(source);
      if (!info.isFile() || info.nlink !== 1) throw new Error('research_parse_cache_file_invalid');
      const destination = entry.path === 'manifest.json' ? pendingManifest : entry.path;
      if (entry.path === 'manifest.json') hasManifest = true;
      const target = join(output, researchRelativePath(destination));
      await copyFile(source, target, parseCacheCopyMode);
      const copied = await inspectResearchFile(output, destination, entry.bytes, signal);
      if (copied.bytes !== entry.bytes || copied.sha256 !== entry.sha256) throw new Error('research_parse_cache_artifact_changed');
    }
    await recheckSource();
    await checkParseCacheDirectory(directory);
    await checkParseCacheDirectory(parent);
    await checkParseCacheDirectory(owned);
    signal.throwIfAborted();
    deletionSignal.throwIfAborted();
    if (hasManifest) await rename(join(output, pendingManifest), join(output, 'manifest.json'));
    signal.throwIfAborted();
    deletionSignal.throwIfAborted();
    return {...record.receipt, outputIdentity: owned.identity};
  } catch (error) {
    await checkParseCacheDirectory(parent);
    await removeParseCacheDirectory(owned);
    throw error;
  }
}
