export type WebReadResponseMode = 'markdown' | 'html' | 'text';
export type WebReadSelector = string | string[];
export type WebReadRequest = {
  url: string;
  responseMode?: WebReadResponseMode;
  timeoutSeconds?: number;
  noCache?: boolean;
  cacheToleranceSeconds?: number;
  targetSelector?: WebReadSelector;
  removeSelector?: WebReadSelector;
};

export type WebReadExecutionRequest = WebReadRequest & {
  signal?: AbortSignal;
  runId?: string;
};

export type WebReadResult = {
  content: string;
  source: string;
  provider: string;
  fetchedAt: string;
  contentHash: string;
  contentType: string;
  untrusted: true;
  warnings: string[];
};

export type WebReadFailure = {
  ok: false;
  error: {
    code: 'web_read_invalid_request' | 'web_read_unsafe_target' | 'web_read_providers_unavailable' | 'web_read_configuration_unavailable';
    message: string;
    providers: Array<{provider: string; code: string; httpStatus?: number; upstreamCode?: string}>;
    retryable: false;
    suggestion: string;
  };
};
export type WebReadResponse = ({ok: true} & WebReadResult) | WebReadFailure;

