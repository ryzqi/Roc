import {z} from 'zod';

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
/** Identity comes from a verified installation lease, never from model-generated text. */
export const ovisModelIdentitySchema = z.object({
  engine: z.literal('ovisocr3-mlx'), revision: z.string().regex(/^[a-f0-9]{40}$/u),
  quantization: z.string().regex(/^(?:[1-9]|1[0-6])bit$/u), groupSize: z.number().int().positive(),
  visionPrecision: z.enum(['bfloat16', 'float16', 'float32']), device: z.literal('metal'),
  installationReceiptSha256: hash, inferenceSha256: hash, promptSha256: hash
}).strict();
export type OvisModelIdentity = z.infer<typeof ovisModelIdentitySchema>;

export function ovisModelDirectory(model: Pick<OvisModelIdentity, 'quantization'>): string {
  return `model-${model.quantization}`;
}

export const ovisParserVersion = 'roc-ovis-parser/1' as const;
export const ovisRuntime = {python: '3.14.10', mlx: '0.32.5', 'mlx-vlm': '0.8.1'} as const;
export const ovisRuntimeSchema = z.object({
  python: z.literal(ovisRuntime.python), mlx: z.literal(ovisRuntime.mlx), 'mlx-vlm': z.literal(ovisRuntime['mlx-vlm'])
}).strict();
