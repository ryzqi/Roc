export type WebReadResponseMode =
  | 'content'
  | 'markdown'
  | 'html'
  | 'text'
  | 'frontmatter'
  | 'readerlm-v2';
export type WebReadSelector = string | string[];
type WebReadEngine = 'auto' | 'browser' | 'curl' | 'cf-browser-rendering';
type WebReadRespondTiming =
  | 'html'
  | 'visible-content'
  | 'mutation-idle'
  | 'resource-idle'
  | 'media-idle'
  | 'network-idle';
type WebReadRetainLinks = 'none' | 'all' | 'text' | 'gpt-oss';
type WebReadRetainImages = 'none' | 'all' | 'alt' | 'all_p' | 'alt_p';
type WebReadRetainMedia = 'none' | 'text' | 'link' | 'image' | 'html';
type WebReadPreset = 'reader' | 'index' | 'research' | 'agent' | 'spider';
type WebReadBase = 'initial' | 'final';
type WebReadMarkdownChunking =
  | 'true'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'structured'
  | 's1'
  | 's2'
  | 's3'
  | 's4'
  | 's5';
type WebReadMarkdownOptions = {
  headingStyle?: 'setext' | 'atx';
  hr?: string;
  bulletListMarker?: '-' | '+' | '*';
  emDelimiter?: '_' | '*';
  strongDelimiter?: '**' | '__';
  linkStyle?: 'inlined' | 'referenced' | 'discarded';
  linkReferenceStyle?: 'full' | 'collapsed' | 'shortcut' | 'discarded';
};
export type WebReadRequest = {
  url: string;
  responseMode?: WebReadResponseMode;
  timeoutSeconds?: number;
  noCache?: boolean;
  cacheToleranceSeconds?: number;
  waitForSelector?: WebReadSelector;
  targetSelector?: WebReadSelector;
  removeSelector?: WebReadSelector;
  keepImgDataUrl?: boolean;
  robotsTxt?: string;
  doNotTrack?: boolean;
  withGeneratedAlt?: boolean;
  withImagesSummary?: boolean;
  withLinksSummary?: boolean | 'all' | 'gpt-oss';
  retainLinks?: WebReadRetainLinks;
  retainImages?: WebReadRetainImages;
  retainMedia?: WebReadRetainMedia;
  preset?: WebReadPreset;
  withIframe?: boolean | 'quoted';
  withShadowDom?: boolean;
  engine?: WebReadEngine;
  locale?: string;
  referer?: string;
  maxTokens?: number;
  assertStatusCode?: number;
  respondTiming?: WebReadRespondTiming;
  base?: WebReadBase;
  removeOverlay?: boolean;
  detachInvisibles?: boolean;
  markdownChunking?: WebReadMarkdownChunking;
  markdown?: WebReadMarkdownOptions;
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

