import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { WebReadRequest } from '../../web-read-contract';
import { webReadRequestSchema } from '../../web-read-request-schema';
import { validatePublicTarget } from '../../network/public-http-reader';
import { ReadTargetError } from '../errors/read-errors';
import { SearchProviderError } from '../errors/provider-errors';
import type { ProviderCredential } from './provider-contract';
import type { ProviderReadResult, ReadProvider } from './read-contract';
import { postProviderJson } from './provider-http';

const fields = new Set(['url', 'responseMode', 'timeoutSeconds', 'noCache', 'cacheToleranceSeconds', 'targetSelector', 'removeSelector']);
const schema = z.object({success: z.literal(true), data: z.object({markdown: z.string().min(1),
  metadata: z.object({creditsUsed: z.number().nonnegative().optional(), statusCode: z.number().int().optional(), sourceURL: z.string().optional()}).passthrough().optional()}),
  creditsUsed: z.number().nonnegative().optional()});

function validate(input: WebReadRequest): WebReadRequest {
  const parsed = webReadRequestSchema.safeParse(input);
  if (!parsed.success || (parsed.data.responseMode !== undefined && !['markdown', 'content'].includes(parsed.data.responseMode)) ||
      Object.entries(input).some(([key, value]) => value !== undefined && !fields.has(key))) {
    throw new ReadTargetError('unsupported_request');
  }
  return parsed.data;
}

export class FirecrawlReadProvider implements ReadProvider {
  readonly id = 'firecrawl' as const;
  readonly supportsAnonymous = true;
  constructor(private readonly options: {fetchImpl?: typeof fetch; validateTarget?: typeof validatePublicTarget} = {}) {}
  estimateUsage(request: WebReadRequest): number { validate(request); return 1; }

  async read(input: WebReadRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderReadResult> {
    signal.throwIfAborted();
    const request = validate(input);
    await (this.options.validateTarget ?? validatePublicTarget)(request.url, signal);
    if (credential && (!credential.plaintext.trim() || /[\r\n]/.test(credential.plaintext))) throw new SearchProviderError('invalid_key');
    const selector = (value: string | string[]) => Array.isArray(value) ? value : [value];
    const result = schema.safeParse(await postProviderJson({providerId: this.id, url: 'https://api.firecrawl.dev/v2/scrape',
      body: {url: request.url, formats: ['markdown'], onlyMainContent: true, parsers: [], proxy: 'basic',
        skipTlsVerification: false, blockAds: true, timeout: (request.timeoutSeconds ?? 20) * 1000,
        maxAge: request.noCache ? 0 : (request.cacheToleranceSeconds ?? 86400) * 1000,
        ...(request.targetSelector ? {includeTags: selector(request.targetSelector)} : {}),
        ...(request.removeSelector ? {excludeTags: selector(request.removeSelector)} : {})},
      headers: credential ? {Authorization: `Bearer ${credential.plaintext}`} : undefined,
      signal, timeoutMs: (request.timeoutSeconds ?? 20) * 1000, fetchImpl: this.options.fetchImpl}));
    if (!result.success) throw new SearchProviderError('provider_unavailable');
    const status = result.data.data.metadata?.statusCode;
    if (status !== undefined && status >= 400) throw new ReadTargetError('target_http_error', {httpStatus: status});
    const source = result.data.data.metadata?.sourceURL ?? request.url;
    await (this.options.validateTarget ?? validatePublicTarget)(source, signal);
    const content = result.data.data.markdown;
    if (!content.trim()) throw new ReadTargetError('content_empty');
    const actualUsage = result.data.data.metadata?.creditsUsed ?? result.data.creditsUsed;
    return {content, source, provider: this.id, fetchedAt: new Date().toISOString(),
      contentHash: createHash('sha256').update(content).digest('hex'), contentType: 'text/markdown', untrusted: true,
      warnings: [], ...(actualUsage === undefined ? {} : {actualUsage})};
  }
}
