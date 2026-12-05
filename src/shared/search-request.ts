import { z } from 'zod';

const domain = z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/);
export const searchRequestSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  intent: z.enum(['general', 'news', 'academic', 'semantic', 'documentation']).default('general'),
  depth: z.enum(['basic', 'advanced']).default('basic'),
  maxResults: z.number().int().min(1).max(10).default(5),
  timeRange: z.enum(['day', 'week', 'month', 'year']).optional(),
  includeDomains: z.array(domain).max(20).optional(),
  excludeDomains: z.array(domain).max(20).optional(),
  language: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/).optional()
}).strict();
export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type SearchRequestInput = z.input<typeof searchRequestSchema>;
