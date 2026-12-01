import {z} from 'zod';
import {isAbsolute} from 'node:path';
import {ovisModelIdentitySchema} from '../../../shared/schemas/research-ovis';
import {researchProcessResourceUsageSchema} from '../../../shared/schemas/research-process-resources';
import {ovisPreparedSourceSchema} from './ovis-stage-contract';

const path = z.string().min(1).max(4096).refine(isAbsolute);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
export const ovisStageInputSchema = z.object({
  sourceKind: z.enum(['pdf', 'image']), pages: z.array(z.number().int().positive()).min(1).max(500).nullable(),
  installation: z.object({root: path, pythonBase: path, inferenceScript: path, identity: ovisModelIdentitySchema}).strict(),
  expectedSourceHash: hash.optional()
}).strict();
export const ovisFinishInputSchema = ovisStageInputSchema.extend({
  prepared: ovisPreparedSourceSchema,
  artifacts: z.object({output: path, pagesManifestSha256: hash, process: z.object({
    exitCode: z.literal(0), stdout: z.string().max(1024 ** 2), stderr: z.string().max(1024 ** 2),
    resourceUsage: researchProcessResourceUsageSchema,
    admission: z.object({waitMs: z.number().int().nonnegative(), holdMs: z.number().int().nonnegative()}).strict()
  }).strict()}).strict()
}).strict();

