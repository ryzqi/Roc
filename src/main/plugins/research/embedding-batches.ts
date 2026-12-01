import {chunkTokenCount} from './knowledge-chunks';
import {normalizeEmbeddingBlob, vectorToBlob} from './embedding-vectors';

export type EmbeddingBatchPolicy = {
  maxItems: number; maxBatchTokens: number; maxInputTokens: number; providerContextTokens: number;
};
/** cl100k is the reproducible local budget. Providers with another tokenizer can reject a smaller limit. */
export const embeddingBatchDefaults: EmbeddingBatchPolicy = {
  maxItems: 32, maxBatchTokens: 16384, maxInputTokens: 8192, providerContextTokens: 8192
};
// Keep request grouping below the gateway's cold-batch time limit. This transport ceiling
// does not alter fragments or weighted pooling, so existing policy-bound vectors remain valid.
export const embeddingRequestMaxItems = 4;
export const embeddingBatchVersion = 'roc-embedding-cl100k-exact-spans-weighted-v1';
export function embeddingCacheVersion(identity: {configId: string; revision: number; model: string; dimensions: number},
  inputVersion: string, policy: EmbeddingBatchPolicy = embeddingBatchDefaults): string {
  return JSON.stringify({inputVersion, ...identity, algorithm: embeddingBatchVersion, policy});
}
type Fragment = {input: number; text: string; tokens: number};
type Send = (texts: string[], signal: AbortSignal) => Promise<number[][]>;
type BatchResponse = {values: number[][]} | {error: unknown};
export type CompletedEmbedding = {index: number; vector: Buffer};
function boundary(text: string, end: number): number {
  return end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1] ?? '') ? end - 1 : end;
}
function fragments(text: string, input: number, limit: number): Fragment[] {
  const count=chunkTokenCount(text);
  if (count<=limit) return [{input,text,tokens:Math.max(1,count)}];
  const result: Fragment[]=[];
  for (let start=0;start<text.length;) {
    let end=boundary(text,Math.min(text.length,start+limit*4));
    while (end>start && chunkTokenCount(text.slice(start,end))>limit) {
      end=boundary(text,start+Math.floor((end-start)*.75));
    }
    if (end<=start) throw new Error('embedding_input_unsplittable');
    const part=text.slice(start,end);
    result.push({input,text:part,tokens:Math.max(1,chunkTokenCount(part))}); start=end;
  }
  return result;
}
function halve(fragment: Fragment): Fragment[] {
  const end=boundary(fragment.text,Math.ceil(fragment.text.length/2));
  if (end<=0 || end>=fragment.text.length) throw new Error('embedding_input_unsplittable');
  return [fragment.text.slice(0,end),fragment.text.slice(end)].map(text=>({
    input:fragment.input,text,tokens:Math.max(1,chunkTokenCount(text))
  }));
}

/** Stored objects remain whole; every provider fragment is an exact, contiguous slice of its input. */
export async function embedTokenBatches(texts: readonly string[], dimensions: number, send: Send,
  parentSignal: AbortSignal, requireCurrent: () => void, policy: EmbeddingBatchPolicy = embeddingBatchDefaults,
  onComplete?: (completed: CompletedEmbedding[]) => void, concurrency: 1 | 2 = 1): Promise<Buffer[]> {
  if (!Object.values(policy).every(value=>Number.isSafeInteger(value) && value>0) ||
    !Number.isSafeInteger(dimensions) || dimensions<1) throw new Error('embedding_batch_policy_invalid');
  const limit=Math.min(policy.maxInputTokens,policy.providerContextTokens,policy.maxBatchTokens);
  const controller = new AbortController(), signal = AbortSignal.any([parentSignal, controller.signal]);
  signal.throwIfAborted(); requireCurrent();
  // Most scientific chunks fit one request. Allocate a pooling accumulator only
  // for an input that is actually split, then release it at its checkpoint.
  const sums=new Map<number, number[]>();
  const single=new Map<number,Buffer>();
  const remaining=new Array<number>(texts.length).fill(0), completed=new Map<number,Buffer>();
  function* parts(): Generator<Fragment> {
    for (let input=0; input<texts.length; input++) {
      signal.throwIfAborted();
      const prepared=fragments(texts[input]!,input,limit);
      remaining[input]=prepared.length;
      yield* prepared;
    }
  }
  const request = async (batch: Fragment[]): Promise<BatchResponse> => {
    try {
      signal.throwIfAborted(); requireCurrent();
      return {values: await send(batch.map(part => part.text), signal)};
    } catch (error) {return {error};}
  };
  const submit=async (batch: Fragment[], depth=0, pending = request(batch)): Promise<void> => {
    const response = await pending;
    signal.throwIfAborted();requireCurrent();
    if ('error' in response) {
      const {error} = response;
      if (!(error instanceof Error) || error.message!=='embedding_provider_input_limit' || depth>=16) throw error;
      if (batch.length>1) {
        const middle=Math.ceil(batch.length/2);
        await submit(batch.slice(0,middle),depth+1);await submit(batch.slice(middle),depth+1);
      } else {
        const split=halve(batch[0]!);
        remaining[batch[0]!.input]!++;
        await submit([split[0]!],depth+1);await submit([split[1]!],depth+1);
      }
      return;
    }
    const {values} = response;
    if (values.length!==batch.length) throw new Error('embedding_provider_count_mismatch');
    const accepted=batch.map((_,index)=>normalizeEmbeddingBlob(vectorToBlob(values[index]!),dimensions));
    batch.forEach((part,index)=>{
      const blob=accepted[index]!;
      let sum=sums.get(part.input);
      if (sum===undefined && remaining[part.input]!>1) {
        sum=new Array<number>(dimensions).fill(0);sums.set(part.input,sum);
      }
      if (sum===undefined) single.set(part.input,blob);
      else for (let offset=0;offset<dimensions;offset++) sum[offset]!+=blob.readFloatLE(offset*4)*part.tokens;
      remaining[part.input]!--;
    });
    const ready: CompletedEmbedding[]=[];
    for(const part of batch) {
      if(remaining[part.input]!==0 || completed.has(part.input))continue;
      const sum=sums.get(part.input);
      const vector=sum===undefined ? single.get(part.input)! : normalizeEmbeddingBlob(vectorToBlob(sum),dimensions);
      completed.set(part.input,vector);ready.push({index:part.input,vector});
      sums.delete(part.input);single.delete(part.input);
    }
    if(ready.length)onComplete?.(ready);
  };
  function* batches(): Generator<Fragment[]> {
    let batch: Fragment[] = [], tokens = 0;
    for (const part of parts()) {
      if (batch.length && (batch.length >= Math.min(policy.maxItems, embeddingRequestMaxItems) ||
          tokens + part.tokens > policy.maxBatchTokens)) {
        yield batch;
        batch = []; tokens = 0;
      }
      batch.push(part); tokens += part.tokens;
    }
    if (batch.length) yield batch;
  }
  const queue = batches();
  let pending: Promise<BatchResponse> | undefined, active: Promise<BatchResponse> | undefined;
  try {
    let current = queue.next();
    while (!current.done) {
      const batch = current.value;
      active = pending ?? request(batch);
      current = queue.next();
      // Oversized inputs may be split again by the provider. Keep those requests serial.
      pending = concurrency === 2 && !current.done && [batch, current.value].every(group =>
        group.every(part => part.text === texts[part.input])) ? request(current.value) : undefined;
      await submit(batch, 0, active);
    }
    signal.throwIfAborted();requireCurrent();
    return Array.from({length:texts.length},(_,input)=>completed.get(input)!);
  } catch (error) {
    controller.abort(error);
    await Promise.all([active,pending]);
    throw error;
  } finally {
    queue.return(undefined);
  }
}
