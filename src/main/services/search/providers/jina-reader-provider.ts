import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { WebReadRequest } from '../../web-read-contract';
import { webReadRequestSchema } from '../../web-read-request-schema';
import { validatePublicTarget } from '../../network/public-http-reader';
import { classifyProviderHttpError } from '../errors/error-classifier';
import { ReadTargetError } from '../errors/read-errors';
import { SearchProviderError } from '../errors/provider-errors';
import type { ProviderCredential } from './provider-contract';
import type { ProviderReadResult, ReadProvider } from './read-contract';
import { postProviderJson } from './provider-http';

const TOKEN_BUDGET = 10_000;
const responseSchema = z.object({code: z.number().optional(), data: z.object({
  url: z.string().optional(), content: z.string().optional(), html: z.string().optional(), text: z.string().optional(),
  usage: z.object({tokens: z.number().nonnegative().optional(), total_tokens: z.number().nonnegative().optional(),
    totalTokens: z.number().nonnegative().optional()}).optional()
})});
const headersByField: Partial<Record<keyof WebReadRequest, string>> = {
  noCache: 'X-No-Cache', cacheToleranceSeconds: 'X-Cache-Tolerance',
  targetSelector: 'X-Target-Selector', removeSelector: 'X-Remove-Selector'
};

function validate(input: WebReadRequest): WebReadRequest {
  const parsed = webReadRequestSchema.safeParse(input);
  if (!parsed.success) throw new ReadTargetError('unsupported_request');
  return parsed.data;
}

export class JinaReadProvider implements ReadProvider {
  readonly id = 'jina' as const;
  readonly supportsAnonymous = true;
  constructor(private readonly options: {fetchImpl?: typeof fetch; validateTarget?: typeof validatePublicTarget} = {}) {}
  estimateUsage(request: WebReadRequest): number { validate(request); return TOKEN_BUDGET; }

  async read(input: WebReadRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderReadResult> {
    signal.throwIfAborted();
    const request = validate(input);
    await (this.options.validateTarget ?? validatePublicTarget)(request.url, signal);
    if (credential && (!credential.plaintext.trim() || /[\r\n]/.test(credential.plaintext))) throw new SearchProviderError('invalid_key');
    const headers: Record<string, string> = {'X-Respond-With': request.responseMode ?? 'markdown',
      'X-Timeout': String(request.timeoutSeconds ?? 20), 'X-Token-Budget': String(TOKEN_BUDGET),
      'X-Max-Tokens': String(TOKEN_BUDGET)};
    for (const [field, name] of Object.entries(headersByField)) {
      const value = request[field as keyof WebReadRequest];
      if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    if (credential) headers.Authorization = `Bearer ${credential.plaintext}`;
    const raw = await postProviderJson({providerId: this.id, url: 'https://r.jina.ai/',
      body: {url: request.url}, headers, signal, timeoutMs: (request.timeoutSeconds ?? 20) * 1000,
      fetchImpl: this.options.fetchImpl, classifyError: ({status, headers: responseHeaders, body}) => {
        const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {};
        const codes = [record.code, record.status].filter(value => /^\d{3,8}$/.test(String(value)));
        const code = codes.find(value => Number(value) >= 10000) ?? codes[0];
        return classifyProviderHttpError({providerId: this.id, status, retryAfter: responseHeaders.get('retry-after'),
          upstreamCode: code === undefined ? null : String(code)});
      }});
    const envelope = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    if (typeof envelope.code === 'number' && envelope.code >= 400) {
      const status = envelope.code <= 599 ? envelope.code : Number(String(envelope.code).slice(0, 3));
      if (status >= 400 && status <= 599) throw classifyProviderHttpError({providerId: this.id, status,
        upstreamCode: String(envelope.code)});
      throw new SearchProviderError('provider_unavailable');
    }
    const response = responseSchema.safeParse(raw);
    if (!response.success) throw new SearchProviderError('provider_unavailable');
    const data = response.data.data;
    const content = request.responseMode === 'html' ? data.html ?? data.content :
      request.responseMode === 'text' ? data.text ?? data.content : data.content;
    if (!content?.trim()) throw new ReadTargetError('content_empty');
    const source = data.url ?? request.url;
    await (this.options.validateTarget ?? validatePublicTarget)(source, signal);
    const actualUsage = data.usage?.tokens ?? data.usage?.total_tokens ?? data.usage?.totalTokens;
    return {content, source, provider: this.id, fetchedAt: new Date().toISOString(),
      contentHash: createHash('sha256').update(content).digest('hex'),
      contentType: request.responseMode === 'html' ? 'text/html' : request.responseMode === 'text' ? 'text/plain' : 'text/markdown',
      untrusted: true, warnings: [], ...(actualUsage === undefined ? {} : {actualUsage})};
  }
}
