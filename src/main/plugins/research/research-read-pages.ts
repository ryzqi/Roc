import {z} from 'zod';
import {researchArtifactListRequestSchema, researchArtifactSchema} from '../../../shared/schemas/research';
import {researchEvidenceListRequestSchema, researchEvidenceSchema} from '../../../shared/schemas/research-evidence';

const count = z.number().int().nonnegative();
const offset = count;
const limit = z.number().int().min(1).max(60);
export const evidencePageRequestSchema = researchEvidenceListRequestSchema.extend({
  offset, limit, previewChars: z.union([z.literal(800), z.literal(2000)])
});
export const evidencePageSchema = z.strictObject({
  total: count,
  items: z.array(researchEvidenceSchema.extend({excerpt: z.string().max(2000), excerptChars: count}))
});
export const artifactPageRequestSchema = researchArtifactListRequestSchema.extend({offset, limit});
export const artifactPageSchema = z.strictObject({total: count, items: z.array(researchArtifactSchema)});
export const artifactCountSchema = count;

export function evidencePreview<T extends {excerpt: string}>(entry: T, maxChars: 800 | 2000) {
  // Use the same UTF-16 offsets as inspect_evidence_source, without emitting a lone high surrogate.
  let end = Math.min(entry.excerpt.length, maxChars);
  if (end < entry.excerpt.length && /[\uD800-\uDBFF]/u.test(entry.excerpt.charAt(end - 1)) &&
    /[\uDC00-\uDFFF]/u.test(entry.excerpt.charAt(end))) end--;
  return {...entry, excerpt: entry.excerpt.slice(0, end), excerptChars: entry.excerpt.length};
}
