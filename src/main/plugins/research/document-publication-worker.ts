import {relative} from 'node:path';
import type {z} from 'zod';
import {collectDocumentContent} from './document-files';
import {readDocumentParseResult} from './document-result-receipt';
import {inspectResearchFile, researchRelativePath} from './research-files';
import {documentPublicationInputSchema, validateDocumentPublicationPaths, writeDocumentPublication} from './document-publication-transfer';

/** Independent no-model collector. Its writable directory must not include parser evidence. */
export async function collectDocumentPublication(input: z.infer<typeof documentPublicationInputSchema> & {signal?: AbortSignal}) {
  const {signal = new AbortController().signal, ...request} = input;
  const expected = documentPublicationInputSchema.parse(request);
  signal.throwIfAborted();
  const validated = await validateDocumentPublicationPaths(expected.outputDir, expected);
  const parsed = await readDocumentParseResult(validated.parsed, expected.parseReceipt, expected.expectedSourceHash, signal);
  const collected = await collectDocumentContent(validated.root, validated.parsed, parsed, signal);
  // The collector independently consumed raw recognizer evidence; pin its selected artifact again before transfer.
  const artifact = await inspectResearchFile(validated.parsed, expected.parseReceipt.artifact.path,
    expected.parseReceipt.artifact.bytes, signal);
  if (artifact.sha256 !== expected.parseReceipt.artifact.sha256 || artifact.bytes !== expected.parseReceipt.artifact.bytes ||
      collected.data.outputPath !== researchRelativePath(relative(validated.root, validated.parsed))) {
    throw new Error('research_document_publication_artifact_changed');
  }
  signal.throwIfAborted();
  return writeDocumentPublication(expected.outputDir, collected, expected, signal);
}
