import type {TokenUsage} from '../../../shared/types';

/** LangChain normalizes input_tokens to an inclusive total, including cached input. */
export function readPromptCacheCounts(input: number | null, read: unknown, write: unknown) {
  const limit = validCount(input) ? input : -1;
  const readTokens = validCount(read) && read <= limit ? read : null;
  const writeTokens = validCount(write) && write <= limit ? write : null;
  if (readTokens !== null && writeTokens !== null && readTokens > limit - writeTokens) return {read: null, write: null};
  return {read: readTokens, write: writeTokens};
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Aggregate only rows whose denominator and cache reads were explicitly reported. */
export function summarizePromptCacheUsage(calls: Iterable<TokenUsage>) {
  let observedCalls = 0, unreportedCalls = 0, input = 0, read = 0, write = 0, writeObservedCalls = 0;
  for (const call of calls) {
    const cache = readPromptCacheCounts(call.inputTokens, call.cacheReadTokens, call.cacheCreationTokens);
    if (cache.read === null || call.inputTokens === null) {
      unreportedCalls++;
      continue;
    }
    observedCalls++;
    input += call.inputTokens;
    read += cache.read;
    if (cache.write !== null) { write += cache.write; writeObservedCalls++; }
  }
  return {
    input_tokens: input, observed_calls: observedCalls, unreported_calls: unreportedCalls,
    ...(observedCalls > 0 ? {cache_read_tokens: read} : {}),
    ...(observedCalls > 0 && writeObservedCalls === observedCalls ? {cache_creation_tokens: write} : {})
  };
}
