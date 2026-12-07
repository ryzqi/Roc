import {z} from 'zod';
import {ovisModelIdentitySchema, type OvisModelIdentity} from '../../../shared/schemas/research-ovis';
import sourceLock from '../../../../resources/ovis-ocr/prequantized.lock.json';

export const ovisStructuredPromptPath = 'prompts/document_structured.txt';
const identity = ovisModelIdentitySchema.shape;
export const ovisModelDistributionSchema = z.object({
  repository: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/u),
  revision: identity.revision,
  quantization: z.object({bits: z.number().int().min(1).max(16), group_size: identity.groupSize, mode: z.literal('affine')}),
  visionDtype: identity.visionPrecision
});
const modelPath = z.string().regex(/^[A-Za-z0-9_.+-]+(?:\/[A-Za-z0-9_.+-]+)*$/u)
  .refine(path => path.split('/').every(part => part !== '.' && part !== '..'));
export const ovisModelSpecSchema = z.object({schemaVersion: z.literal(1), model: ovisModelDistributionSchema.extend({
  files: z.array(z.object({path: modelPath, size: z.number().int().nonnegative().max(2 * 1024 ** 3),
    sha256: identity.promptSha256})).min(1).max(128)
    .refine(files => new Set(files.map(file => file.path.toLowerCase())).size === files.length &&
      files.some(file => file.path === ovisStructuredPromptPath))
})});

/** Model-specific values live in the source lock; installed generations carry their own copy. */
export const ovisSourceModel = ovisModelSpecSchema.parse(sourceLock).model;

export function ovisModelMetadata(model: z.infer<typeof ovisModelDistributionSchema>):
  Pick<OvisModelIdentity, 'revision' | 'quantization' | 'groupSize' | 'visionPrecision'> {
  return {revision: model.revision, quantization: `${model.quantization.bits}bit`,
    groupSize: model.quantization.group_size, visionPrecision: model.visionDtype};
}
