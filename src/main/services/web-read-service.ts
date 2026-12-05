import type { ProviderExecutionContext } from './search/providers/provider-contract';
import type { WebReadExecutionRequest, WebReadResponse } from './web-read-contract';
export type { WebReadExecutionRequest, WebReadRequest, WebReadResponse, WebReadResult } from './web-read-contract';

/** Compatibility facade: all dispatch, credentials and fallback belong to Search Platform. */
export class WebReadService {
  constructor(private readonly platform?: {read(input: unknown, context?: ProviderExecutionContext): Promise<WebReadResponse>}) {}
  read({signal, runId, ...request}: WebReadExecutionRequest): Promise<WebReadResponse> {
    signal?.throwIfAborted();
    if (this.platform) return this.platform.read(request, {signal, runId});
    return Promise.resolve({ok: false, error: {code: 'web_read_configuration_unavailable',
      message: '网页读取服务未初始化。', providers: [], retryable: false, suggestion: '请重新启动应用。'}});
  }
}
