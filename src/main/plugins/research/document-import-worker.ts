import {extname, isAbsolute, relative} from 'node:path';
import {researchDocumentLimits} from '../../../shared/schemas/research-production';
import {documentImportMetadataResultSchema, type DocumentImportMetadataResult} from './document-import-contract';
import {inspectPdfImportMetadata} from './document-import-metadata';
import {inspectResearchFile, readResearchFile, researchContentHash, researchRelativePath, researchWorkspace} from './research-files';

type MetadataWorkerInput = {
  projectRoot: string; sourcePath: string; outputDir: string; expectedSourceHash: string; signal?: AbortSignal;
};

/** Sandboxed worker entry: decode only hash-verified bytes and recheck the staged source before returning. */
export async function inspectDocumentMetadata(input: MetadataWorkerInput): Promise<DocumentImportMetadataResult> {
  const signal = input.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  if (!isAbsolute(input.sourcePath)) throw new Error('research_absolute_path_required');
  if (extname(input.sourcePath).toLowerCase() !== '.pdf') throw new Error('research_source_format_unsupported');
  const root = await researchWorkspace(input.projectRoot);
  const source = researchRelativePath(relative(root, input.sourcePath));
  const bytes = await readResearchFile(root, source, researchDocumentLimits.maxTotalAssetBytes);
  signal.throwIfAborted();
  const sourceHash = researchContentHash(bytes);
  if (sourceHash !== input.expectedSourceHash) throw new Error('research_document_source_changed');
  const metadata = await inspectPdfImportMetadata(bytes, signal);
  const after = await inspectResearchFile(root, source, researchDocumentLimits.maxTotalAssetBytes, signal);
  if (after.sha256 !== sourceHash || after.bytes !== bytes.length) throw new Error('research_document_source_changed');
  signal.throwIfAborted();
  return documentImportMetadataResultSchema.parse({sourceHash, metadata});
}
