import { z } from 'zod';

import type { WebReadExecutionRequest, WebReadRequest } from './web-read-contract';

const responseModeValues = ['markdown', 'html', 'text'] as const;
const selectorTextSchema = z.string().trim().min(1).max(4096).refine(value => !/[\r\n]/.test(value));
const selectorSchema = z.union([selectorTextSchema, z.array(selectorTextSchema).min(1).max(32)]);

export const webReadRequestSchema = z.object({
  url: z.string().url().max(8192),
  responseMode: z.enum(responseModeValues).optional(),
  timeoutSeconds: z.number().int().min(1).max(180).optional(),
  noCache: z.boolean().optional(),
  cacheToleranceSeconds: z.number().int().min(0).max(86400).optional(),
  targetSelector: selectorSchema.optional(),
  removeSelector: selectorSchema.optional()
}).strict() satisfies z.ZodType<WebReadRequest>;

export const webReadExecutionRequestSchema = webReadRequestSchema.extend({
  signal: z.instanceof(AbortSignal).optional(),
  runId: z.string().min(1).max(128).optional()
}) satisfies z.ZodType<WebReadExecutionRequest>;

export const webReadToolSchema = webReadRequestSchema.extend({
  responseMode: z.enum(responseModeValues).default('markdown'),
  timeoutSeconds: z.number().int().min(1).max(180).default(20),
  noCache: z.boolean().default(false)
}) satisfies z.ZodType<WebReadRequest>;
