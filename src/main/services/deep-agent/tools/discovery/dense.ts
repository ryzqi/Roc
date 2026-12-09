import type { ToolDescriptor } from '../catalog';
import { abortable, checkAbort, toolSearchText } from './text';
import type { DenseEmbeddingAdapter, DenseStatus } from './types';

class InvalidDenseResponse extends Error {}

// Optional semantic ranking must not hold the first chat response behind embedding retries.
const DENSE_SEARCH_TIMEOUT_MS = 1_000;

export function createDenseRetriever(adapter: DenseEmbeddingAdapter | undefined, maxCacheEntries: number) {
  const cache = new Map<string, readonly number[]>();
  const get = (key: string): readonly number[] | undefined => {
    const value = cache.get(key);
    if (value) { cache.delete(key); cache.set(key, value); }
    return value;
  };
  const put = (key: string, value: readonly number[]): void => {
    if (maxCacheEntries === 0) return;
    cache.delete(key); cache.set(key, value);
    while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value!);
  };
  return {
    clearCache: (): void => cache.clear(),
    async score(catalogVersion: string, tools: readonly ToolDescriptor[], query: string, signal?: AbortSignal):
      Promise<{ status: DenseStatus; scores: ReadonlyMap<string, number> }> {
      checkAbort(signal);
      const unavailable = (reason: Extract<DenseStatus, { status: 'unavailable' }>['reason']) =>
        ({ status: { status: 'unavailable', reason } as const, scores: new Map<string, number>() });
      if (!adapter) return unavailable('not_configured');
      const { version, dimensions } = adapter;
      if (typeof version !== 'string' || version.trim() !== version || version.length === 0 ||
        !Number.isSafeInteger(dimensions) || dimensions < 1 || dimensions > 65_536 || typeof adapter.embed !== 'function') {
        return unavailable('invalid_adapter');
      }
      const deadline = new AbortController();
      const embeddingSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
      // One budget covers every document batch and the query, including adapters that ignore cancellation.
      const timer = setTimeout(() => deadline.abort(), DENSE_SEARCH_TIMEOUT_MS);
      const key = (purpose: string, identity: string): string => JSON.stringify([catalogVersion, version, dimensions, purpose, identity]);
      const embed = async (texts: readonly string[], purpose: 'query' | 'document'): Promise<readonly (readonly number[])[]> => {
        checkAbort(embeddingSignal);
        const batch = await abortable(adapter.embed({ texts, purpose, signal: embeddingSignal }), embeddingSignal);
        checkAbort(embeddingSignal);
        if (adapter.version !== version || adapter.dimensions !== dimensions || !batch || batch.version !== version ||
          !Array.isArray(batch.vectors) || batch.vectors.length !== texts.length) throw new InvalidDenseResponse();
        return batch.vectors.map(vector => unitVector(vector, dimensions));
      };
      try {
        const vectors = new Map<string, readonly number[]>();
        const missing: ToolDescriptor[] = [];
        for (const tool of tools) {
          const vector = get(key('document', `${tool.id}:${tool.descriptorVersion}`));
          if (vector) vectors.set(tool.id, vector); else missing.push(tool);
        }
        for (let offset = 0; offset < missing.length; offset += 32) {
          const chunk = missing.slice(offset, offset + 32);
          const embedded = await embed(chunk.map(toolSearchText), 'document');
          for (let i = 0; i < chunk.length; i++) {
            vectors.set(chunk[i].id, embedded[i]);
            put(key('document', `${chunk[i].id}:${chunk[i].descriptorVersion}`), embedded[i]);
          }
        }
        const queryKey = key('query', query);
        let queryVector = get(queryKey);
        if (!queryVector) { [queryVector] = await embed([query], 'query'); put(queryKey, queryVector); }
        checkAbort(signal);
        const scores = new Map<string, number>();
        for (const tool of tools) {
          const vector = vectors.get(tool.id)!;
          const cosine = vector.reduce((sum, value, index) => sum + value * queryVector![index], 0);
          scores.set(tool.id, Math.min(1, Math.max(-1, cosine)));
        }
        return { status: { status: 'available', version }, scores };
      } catch (error) {
        checkAbort(signal);
        if (deadline.signal.aborted) return unavailable('timeout');
        if (error instanceof Error && error.name === 'AbortError') throw error;
        return unavailable(error instanceof InvalidDenseResponse ? 'invalid_response' : 'provider_error');
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

function unitVector(value: unknown, dimensions: number): readonly number[] {
  if (!Array.isArray(value) || value.length !== dimensions ||
    !Array.from(value).every(item => typeof item === 'number' && Number.isFinite(item))) throw new InvalidDenseResponse();
  const maximum = value.reduce((max, item) => Math.max(max, Math.abs(item)), 0);
  if (maximum === 0) throw new InvalidDenseResponse();
  // Scaling first avoids overflow/underflow for finite but extreme provider values.
  const scaled = value.map(item => item / maximum);
  const norm = Math.sqrt(scaled.reduce((sum, item) => sum + item * item, 0));
  return Object.freeze(scaled.map(item => item / norm));
}
