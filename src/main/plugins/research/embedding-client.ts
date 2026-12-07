import { OpenAIEmbeddings } from '@langchain/openai';
import type { ResearchEmbeddingConfig } from '../../../shared/types';
import {
  classifyProviderRequestFailure,
  executeWithProviderRequestRetry,
  isRetryableProviderHttpStatus
} from '../../services/provider-request-retry';
import { vectorToBlob } from './embedding-vectors';

export type EmbeddingFetch = (input: string, init: RequestInit) => Promise<Response>;

type EmbeddingRequest = {
  baseUrl: string;
  model: string;
  apiKey: string;
  texts: readonly string[];
  signal?: AbortSignal;
};

export class OpenAICompatibleEmbeddingClient {
  constructor(private readonly fetchImpl: EmbeddingFetch = (input, init) => fetch(input, init),
    private readonly requestTimeoutMs = 90_000) {}

  /**
   * 探一次真实向量，读回它的长度（P10：维度自动探测）。
   *
   * 嵌入维度不是元数据，它只能从一次真实响应里量出来：`text-embedding-3-small` 可以是
   * 1536 或（截断后的）更小值，自建 bge / m3e 更是随部署而变。用户手填维度而猜错，失败会
   * 发生在「索引跑到一半」——所以这里用一条短文本换一个准确数字。
   *
   * 不复用 `embed()`：那条路径会把长度与 `config.dimensions` 比对，而这里的目的正是
   * 在还不知道维度时去量它。
   */
  async probeDimensions(input: {
    baseUrl: string;
    model: string;
    apiKey: string;
    signal?: AbortSignal;
  }): Promise<number> {
    const rows = await this.requestVectors({ ...input, texts: ['dimension probe'] });
    const first = rows[0];
    if (first === undefined || first.length === 0) {
      throw new Error('embedding_provider_dimensions_unknown');
    }
    return first.length;
  }

  async embed(input: {
    config: ResearchEmbeddingConfig;
    apiKey: string;
    texts: readonly string[];
    signal?: AbortSignal;
  }): Promise<number[][]> {
    if (input.texts.length === 0) {
      return [];
    }
    const rows = await this.requestVectors({
      baseUrl: input.config.baseUrl,
      model: input.config.model,
      apiKey: input.apiKey,
      texts: input.texts,
      signal: input.signal
    });
    if (rows.length !== input.texts.length) {
      throw new Error('embedding_provider_count_mismatch');
    }
    for (const vector of rows) {
      if (vector.length !== input.config.dimensions || vector.some((value) => !Number.isFinite(value))) {
        throw new Error('embedding_provider_dimensions_mismatch');
      }
      vectorToBlob(vector);
    }
    return rows;
  }

  private async requestVectors(input: EmbeddingRequest): Promise<number[][]> {
    try {
      return await executeWithProviderRequestRetry(() => this.requestVectorsOnce(input), {
        signal: input.signal,
        shouldRetry: isRetryableEmbeddingFailure,
        randomize: true,
        maxTimeoutMs: 8_000
      });
    } catch (error) {
      // Keep the embedding caller's original cancellation reason.
      input.signal?.throwIfAborted();
      throw error;
    }
  }

  private async requestVectorsOnce(input: EmbeddingRequest): Promise<number[][]> {
    const baseUrl = input.baseUrl.replace(/\/+$/u, '');
    const endpoint = baseUrl.endsWith('/embeddings') ? baseUrl : `${baseUrl}/embeddings`;
    const deadline = AbortSignal.timeout(this.requestTimeoutMs);
    const signal = input.signal === undefined ? deadline : AbortSignal.any([input.signal, deadline]);
    signal.throwIfAborted();
    let transportFailure: { error: unknown } | undefined;
    let httpFailure: Error | undefined;
    const embeddings = new ValidatedOpenAIEmbeddings({
      model: input.model,
      apiKey: input.apiKey,
      maxRetries: 0,
      timeout: this.requestTimeoutMs,
      configuration: {
        baseURL: baseUrl,
        logLevel: 'off',
        fetch: async (_url, init) => {
          try {
            // Keep the configured endpoint and avoid forwarding SDK environment metadata to custom providers.
            const headers = new Headers(init?.headers);
            const response = await this.fetchImpl(endpoint, {
              ...init,
              headers: {
                authorization: headers.get('authorization') ?? '',
                'content-type': 'application/json'
              },
              signal
            });
            if (!response.ok) {
              const cause = {status: response.status, headers: response.headers};
              // Optional error details must not turn a known HTTP failure into a body timeout.
              httpFailure = new Error(`embedding_provider_http_${response.status}`, {cause});
              httpFailure = new Error(await readProviderError(response, signal), {cause});
              throw httpFailure;
            }
            // Compatible providers can return JSON with a plain-text content type.
            return new Response(boundResponseBody(response, signal, 32 * 1024 * 1024), {
              headers: {'content-type': 'application/json'}
            });
          } catch (error) {
            transportFailure = { error };
            throw error;
          }
        }
      }
    });
    try {
      const vectors = await embeddings.embedBatch(input.texts);
      signal.throwIfAborted();
      return vectors;
    } catch (error) {
      input.signal?.throwIfAborted();
      if (httpFailure !== undefined) throw httpFailure;
      if (deadline.aborted) throw new Error('embedding_provider_timeout');
      if (transportFailure !== undefined) throw transportFailure.error;
      if (error instanceof SyntaxError) throw new Error('embedding_provider_response_invalid');
      throw error;
    }
  }
}

function isRetryableEmbeddingFailure(error: unknown): boolean {
  if (error instanceof Error) {
    const status = /^embedding_provider_http_(\d{3})$/u.exec(error.message);
    if (status !== null) return isRetryableProviderHttpStatus(Number(status[1]));
  }
  const failure = classifyProviderRequestFailure(error);
  return failure.kind === 'network' || failure.kind === 'timeout';
}

class ValidatedOpenAIEmbeddings extends OpenAIEmbeddings {
  async embedBatch(texts: readonly string[]): Promise<number[][]> {
    // The public embedDocuments method assumes ordered rows and discards their indices.
    // Validate the full response before publishing any vectors into the index.
    return parseEmbeddingResponse(await this.embeddingWithRetry({
      model: this.model,
      input: [...texts],
      encoding_format: 'float'
    }));
  }
}

async function readProviderError(response: Response, signal: AbortSignal): Promise<string> {
  if (response.status === 400) {
    try {
      const payload: unknown = await new Response(boundResponseBody(response, signal, 64 * 1024)).json();
      if (typeof payload === 'object' && payload !== null && 'error' in payload &&
          typeof payload.error === 'object' && payload.error !== null) {
        const error = payload.error as Record<string, unknown>;
        const limited = [error.code, error.type, error.message].some(value => typeof value === 'string' &&
          /context_length_exceeded|max_tokens_per_request|input_too_long|maximum context length|maximum.*tokens|token limit|maximum.*sequence length/iu.test(value));
        if (limited) return 'embedding_provider_input_limit';
      }
    } catch {
      signal.throwIfAborted();
    }
  } else {
    await response.body?.cancel().catch(() => undefined);
  }
  return response.status === 413 ? 'embedding_provider_input_limit' : `embedding_provider_http_${response.status}`;
}

function parseEmbeddingResponse(payload: unknown): number[][] {
  if (typeof payload !== 'object' || payload === null || !('data' in payload) || !Array.isArray(payload.data)) {
    throw new Error('embedding_provider_response_invalid');
  }
  const rows = payload.data as unknown[];
  return rows
    .map((row) => {
      if (typeof row !== 'object' || row === null || !('embedding' in row) || !Array.isArray(row.embedding)) {
        throw new Error('embedding_provider_item_invalid');
      }
      if (!('index' in row) || typeof row.index !== 'number' || !Number.isInteger(row.index) || row.index < 0 || row.index >= rows.length) {
        throw new Error('embedding_provider_index_invalid');
      }
      const values: unknown[] = row.embedding;
      if (!values.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) throw new Error('embedding_provider_vector_invalid');
      return { index: row.index, embedding: values };
    })
    .sort((left, right) => left.index - right.index)
    .map((row, index) => {
      if (row.index !== index) throw new Error('embedding_provider_index_invalid');
      return row.embedding;
    });
}

function boundResponseBody(response: Response, signal: AbortSignal, maximumBytes: number): ReadableStream<Uint8Array> {
  if (response.body === null) throw new Error('embedding_provider_response_invalid');
  let bytes = 0;
  return response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maximumBytes) throw new Error('embedding_provider_response_too_large');
      controller.enqueue(chunk);
    }
  }), {signal});
}
