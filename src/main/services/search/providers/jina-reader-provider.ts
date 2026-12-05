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
  noCache: 'X-No-Cache', cacheToleranceSeconds: 'X-Cache-Tolerance', waitForSelector: 'X-Wait-For-Selector',
  targetSelector: 'X-Target-Selector', removeSelector: 'X-Remove-Selector', keepImgDataUrl: 'X-Keep-Img-Data-Url',
  robotsTxt: 'X-Robots-Txt', withGeneratedAlt: 'X-With-Generated-Alt', withImagesSummary: 'X-With-Images-Summary',
  withLinksSummary: 'X-With-Links-Summary', retainLinks: 'X-Retain-Links', retainImages: 'X-Retain-Images',
  retainMedia: 'X-Retain-Media', withIframe: 'X-With-Iframe', withShadowDom: 'X-With-Shadow-Dom',
  engine: 'X-Engine', locale: 'X-Locale', referer: 'X-Referer', assertStatusCode: 'X-Assert-Status-Code',
  respondTiming: 'X-Respond-Timing', base: 'X-Base', removeOverlay: 'X-Remove-Overlay',
  detachInvisibles: 'X-Detach-Invisibles', markdownChunking: 'X-Markdown-Chunking'
};
const markdownHeaders: Record<keyof NonNullable<WebReadRequest['markdown']>, string> = {
  headingStyle: 'X-Md-Heading-Style', hr: 'X-Md-Hr', bulletListMarker: 'X-Md-Bullet-List-Marker',
  emDelimiter: 'X-Md-Em-Delimiter', strongDelimiter: 'X-Md-Strong-Delimiter', linkStyle: 'X-Md-Link-Style',
  linkReferenceStyle: 'X-Md-Link-Reference-Style'
};

function validate(input: WebReadRequest): WebReadRequest {
  const parsed = webReadRequestSchema.safeParse(input);
  if (!parsed.success) throw new ReadTargetError('unsupported_request');
  const request = parsed.data;
  if (request.responseMode === 'readerlm-v2' || request.withGeneratedAlt || request.retainLinks === 'gpt-oss' ||
      request.withLinksSummary === 'gpt-oss' || request.engine === 'cf-browser-rendering' || request.preset !== undefined ||
      (request.maxTokens !== undefined && request.maxTokens > TOKEN_BUDGET)) {
    throw new ReadTargetError('unsupported_free_request');
  }
  return request;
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
      'X-Max-Tokens': String(request.maxTokens ?? TOKEN_BUDGET)};
    for (const [field, name] of Object.entries(headersByField)) {
      const value = request[field as keyof WebReadRequest];
      if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : String(value);
    }
    for (const [field, value] of Object.entries(request.markdown ?? {})) {
      if (value !== undefined) headers[markdownHeaders[field as keyof typeof markdownHeaders]] = value;
    }
    if (request.doNotTrack !== undefined) headers.DNT = request.doNotTrack ? '1' : '0';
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
