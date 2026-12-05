import { z } from 'zod';
import type { WebReadResponse, WebReadResult } from './web-read-contract';

export const webReadResultSchema = z.object({
  content: z.string().min(1).max(2 * 1024 * 1024), source: z.string().url().max(8192),
  provider: z.string().min(1).max(64), fetchedAt: z.string().datetime(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/), contentType: z.string().min(1).max(200),
  untrusted: z.literal(true), warnings: z.array(z.string().max(500)).max(32)
}).strict() satisfies z.ZodType<WebReadResult>;

export const webReadResponseSchema = z.discriminatedUnion('ok', [
  webReadResultSchema.extend({ok: z.literal(true)}),
  z.object({ok: z.literal(false), error: z.object({
    code: z.enum(['web_read_invalid_request', 'web_read_unsafe_target', 'web_read_providers_unavailable', 'web_read_configuration_unavailable']),
    message: z.string().max(500), providers: z.array(z.object({provider: z.string().max(64), code: z.string().max(100),
      httpStatus: z.number().int().min(100).max(599).optional(), upstreamCode: z.string().regex(/^\d{3,8}$/).optional()}).strict()).max(32),
    retryable: z.literal(false), suggestion: z.string().max(500)
  }).strict()}).strict()
]) satisfies z.ZodType<WebReadResponse>;
