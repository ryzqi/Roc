import {fetchPublicBytes, publicHttpUrl} from '../../services/network/public-http-reader';
import {ReadTargetError} from '../../services/search/errors/read-errors';

export type ReadingFetch = (url: string, options?: {signal?: AbortSignal; form?: URLSearchParams}) => Promise<string>;

/** Keep the academic reader's public contract while sharing the network security boundary. */
export function publicReadingUrl(raw: string): URL {
  try {return publicHttpUrl(raw);}
  catch {throw new Error('阅读来源需使用无凭据的 HTTPS 地址。');}
}

export const fetchReadingText: ReadingFetch = async (raw, options = {}) => {
  try {return Buffer.from((await fetchPublicBytes(raw, options)).bytes).toString('utf8');}
  catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (!(error instanceof ReadTargetError)) throw error;
    const messages: Record<string, string> = {
      unsafe_target: '阅读来源需使用无凭据的 HTTPS 地址。',
      unsafe_address: '该地址不是公开互联网端点。',
      redirect_missing_target: '来源重定向缺少目标地址。',
      form_redirect_refused: '翻译请求发生重定向，已停止发送原文。',
      redirect_limit: '来源重定向次数过多。',
      content_too_large: '来源响应超过 8 MB 限制。',
      unsupported_encoding: '来源响应编码不受支持。'
    };
    if (error.code === 'target_timeout') throw new DOMException('来源请求超时，请检查网络或代理后重试。', 'TimeoutError');
    if (error.code === 'target_http_error') throw new Error(`来源返回 HTTP ${error.httpStatus}`);
    throw new Error(messages[error.code] ?? '来源请求失败，请检查网络或代理后重试。');
  }
};
