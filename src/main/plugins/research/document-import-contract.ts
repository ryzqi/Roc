import {z} from 'zod';
import {normalizeResearchArxiv, normalizeResearchDoi} from './literature-identity';

const doi = z.string().min(1).max(16_384).refine(value => {
  try {return normalizeResearchDoi(value) === value;}
  catch {return false;}
});
const arxivId = z.string().min(1).max(100).refine(value => {
  try {
    const normalized = normalizeResearchArxiv(value);
    return `${normalized.id}${normalized.version === null ? '' : `v${normalized.version}`}` === value;
  } catch {return false;}
});

/** The decoder returns bounded bibliographic fields, never raw PDF metadata or page text. */
export const documentImportMetadataSchema = z.object({
  title: z.string().min(1).max(1000).nullable(),
  authors: z.array(z.string().min(1).max(500)).max(100),
  doi: doi.nullable(),
  arxivId: arxivId.nullable(),
  publishedYear: z.number().int().min(1000).max(2999).nullable()
}).strict();

export const documentImportMetadataResultSchema = z.object({
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u),
  metadata: documentImportMetadataSchema
}).strict();

export type DocumentImportMetadata = z.infer<typeof documentImportMetadataSchema>;
export type DocumentImportMetadataResult = z.infer<typeof documentImportMetadataResultSchema>;
