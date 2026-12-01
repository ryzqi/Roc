import {lstat, realpath} from 'node:fs/promises';
import {z} from 'zod';
import {researchDocumentLimits, researchParsedDocumentSchema} from '../../../shared/schemas/research-production';
import {inspectResearchFile, readResearchFile, researchContentHash} from './research-files';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
/** Transient IPC receipt; existing stored artifact versions and bytes are unchanged. */
export const documentResultReceiptSchema = z.object({
  protocolVersion: z.literal(1), sourceHash: digest, parserFingerprint: digest,
  engine: z.enum(['paddleocr.js', 'ovisocr3-mlx']),
  outputIdentity: z.object({dev: z.number().int().nonnegative(), ino: z.number().int().positive()}).strict(),
  artifact: z.object({path: z.literal('artifacts/structured.json'), sha256: digest,
    bytes: z.number().int().positive().max(researchDocumentLimits.maxArtifactBytes)}).strict()
}).strict();
export type DocumentResultReceipt = z.infer<typeof documentResultReceiptSchema>;

async function outputIdentity(output: string) {
  const info = await lstat(output);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('research_document_result_directory_invalid');
  return {dev: info.dev, ino: info.ino};
}

export async function createDocumentResultReceipt(output: string, result: z.infer<typeof researchParsedDocumentSchema>,
  signal: AbortSignal): Promise<DocumentResultReceipt> {
  signal.throwIfAborted();
  if (result.artifacts.structuredContent !== 'artifacts/structured.json') throw new Error('research_document_result_path_invalid');
  const identity = await outputIdentity(output);
  const artifact = await inspectResearchFile(output, 'artifacts/structured.json', researchDocumentLimits.maxArtifactBytes, signal);
  return documentResultReceiptSchema.parse({protocolVersion: 1, sourceHash: result.sourceHash,
    parserFingerprint: result.parserFingerprint, engine: result.engine, outputIdentity: identity,
    artifact: {path: 'artifacts/structured.json', ...artifact}});
}

/** Verify the independently read bytes before decoding; never accept paths chosen by stdout. */
export async function readDocumentParseResult(output: string, value: DocumentResultReceipt,
  expectedSourceHash?: string, signal = new AbortController().signal): Promise<z.infer<typeof researchParsedDocumentSchema>> {
  signal.throwIfAborted();
  const receipt = documentResultReceiptSchema.parse(value), identity = await outputIdentity(output);
  if (identity.dev !== receipt.outputIdentity.dev || identity.ino !== receipt.outputIdentity.ino ||
      (expectedSourceHash !== undefined && receipt.sourceHash !== expectedSourceHash)) {
    throw new Error('research_document_result_binding_invalid');
  }
  const root = await realpath(output);
  const bytes = await readResearchFile(root, receipt.artifact.path, receipt.artifact.bytes);
  signal.throwIfAborted();
  if (bytes.length !== receipt.artifact.bytes || researchContentHash(bytes) !== receipt.artifact.sha256) {
    throw new Error('research_document_result_artifact_changed');
  }
  const current = await outputIdentity(output);
  if (current.dev !== identity.dev || current.ino !== identity.ino || await realpath(output) !== root) {
    throw new Error('research_document_result_binding_invalid');
  }
  const decoded: unknown = JSON.parse(bytes.toString('utf8'));
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('research_document_result_invalid');
  // Compact's historical artifact omits sourceHash; Ovis includes it. Only the two page-evidence fields are excluded.
  const {coordinateFrameContractVersion: _contract, pages: _pages, ...fields} = decoded as Record<string, unknown>;
  const result = researchParsedDocumentSchema.parse({sourceHash: receipt.sourceHash, ...fields});
  if (result.sourceHash !== receipt.sourceHash || result.parserFingerprint !== receipt.parserFingerprint ||
      result.engine !== receipt.engine || result.artifacts.structuredContent !== receipt.artifact.path) {
    throw new Error('research_document_result_binding_invalid');
  }
  signal.throwIfAborted();
  return result;
}
