import {createHash} from 'node:crypto';
import {fetchPublicBytes, publicHttpUrl} from '../../network/public-http-reader';
import type {WebReadRequest} from '../../web-read-contract';
import {webReadRequestSchema} from '../../web-read-request-schema';
import {ReadTargetError} from '../errors/read-errors';
import {classifyProviderTransportError} from '../errors/error-classifier';
import type {ProviderCredential} from './provider-contract';
import type {ReadProvider, ProviderReadResult} from './read-contract';
import {boundedDirectText, htmlToDirectContent, type DirectContent} from './direct-content';

const supportedFields = new Set(['url', 'responseMode', 'timeoutSeconds', 'noCache', 'cacheToleranceSeconds']);

function validateRequest(request: WebReadRequest): WebReadRequest {
  const parsed = webReadRequestSchema.safeParse(request);
  if (!parsed.success) throw new ReadTargetError('invalid_request', {terminal: true});
  publicHttpUrl(parsed.data.url);
  // Even false/empty advanced options are explicit requests; only a capable adapter may accept them.
  if (Object.entries(request).some(([key, value]) => value !== undefined && !supportedFields.has(key)) ||
    !['markdown', 'text', 'html'].includes(parsed.data.responseMode ?? 'markdown'))
    throw new ReadTargetError('unsupported_request');
  return parsed.data;
}

function decodeText(bytes: Uint8Array, contentType: string | null): string {
  const encoding = /charset\s*=\s*["']?([^\s;"']+)/iu.exec(contentType ?? '')?.[1] ?? 'utf-8';
  try {return new TextDecoder(encoding, {fatal: true}).decode(bytes);}
  catch {throw new ReadTargetError('unsupported_encoding', {terminal: true});}
}

export class DirectReadProvider implements ReadProvider {
  readonly id = 'direct';
  readonly supportsAnonymous = true;
  private readonly fetchImpl: typeof fetchPublicBytes;

  constructor(options: {fetchImpl?: typeof fetchPublicBytes} = {}) {this.fetchImpl = options.fetchImpl ?? fetchPublicBytes;}

  estimateUsage(request: WebReadRequest): number {validateRequest(request); return 1;}

  async read(request: WebReadRequest, _credential: ProviderCredential | null, callerSignal: AbortSignal): Promise<ProviderReadResult> {
    callerSignal.throwIfAborted();
    const valid = validateRequest(request), mode = valid.responseMode ?? 'markdown';
    const timeoutMs = (valid.timeoutSeconds ?? 20) * 1000;
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]);
    try {
      const response = await this.fetchImpl(valid.url, {signal, timeoutMs, maxBytes: 8_000_000});
      signal.throwIfAborted();
      if (response.bytes.byteLength > 8_000_000) throw new ReadTargetError('content_too_large', {terminal: true});
      const source = publicHttpUrl(response.finalUrl).href;
      const mime = response.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
      const pdf = mime === 'application/pdf' || Buffer.from(response.bytes.subarray(0, 5)).toString() === '%PDF-';
      let result: DirectContent, contentType: string;
      if (pdf) {
        if (mode === 'html') throw new ReadTargetError('unsupported_request');
        const {pdfToDirectContent} = await import('./direct-pdf');
        signal.throwIfAborted();
        result = await pdfToDirectContent(response.bytes, mode === 'text', signal);
        contentType = mode === 'text' ? 'text/plain' : 'text/markdown';
      } else {
        if (mime && !mime.startsWith('text/') && !['application/xhtml+xml', 'application/json', 'application/xml',
          'application/atom+xml', 'application/rss+xml'].includes(mime)) throw new ReadTargetError('unsupported_content');
        const text = decodeText(response.bytes, response.contentType);
        const html = ['text/html', 'application/xhtml+xml'].includes(mime) ||
          (!mime && /^\s*(?:<!doctype html|<html\b|<head\b|<body\b|<main\b|<article\b)/iu.test(text));
        if (mode === 'html' && !html) throw new ReadTargetError('unsupported_request');
        result = html && mode !== 'html' ? htmlToDirectContent(text, source, mode === 'text', signal) : boundedDirectText(text);
        contentType = mode === 'html' ? 'text/html' : mode === 'text' ? 'text/plain' : html ? 'text/markdown' : mime || 'text/plain';
      }
      signal.throwIfAborted();
      if (!result.content.trim()) throw new ReadTargetError('content_empty');
      return {...result, source, provider: this.id, fetchedAt: new Date().toISOString(), contentType,
        contentHash: createHash('sha256').update(result.content, 'utf8').digest('hex'), untrusted: true};
    } catch (error) {
      if (callerSignal.aborted) throw callerSignal.reason;
      if (signal.aborted) throw new ReadTargetError('target_timeout');
      if (error instanceof ReadTargetError) throw error;
      throw new ReadTargetError('target_unavailable', {retryable: classifyProviderTransportError(error).retryable});
    }
  }
}
