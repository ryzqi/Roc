import type { TokenUsage } from '../../../shared/types';

export type ProviderUsageAccumulator = TokenUsage & {
  callUsage: Map<string, TokenUsage>;
};

export function createUsageAccumulator(): ProviderUsageAccumulator {
  return {
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    cacheReadTokens: null,
    cacheCreationTokens: null,
    callUsage: new Map()
  };
}

export function updateUsageAccumulator(
  target: ProviderUsageAccumulator,
  usageKey: string,
  usage: TokenUsage
): void {
  if (usageKey.length === 0) {
    throw new Error('provider_usage_key_missing');
  }
  if (!hasUsage(usage)) {
    return;
  }
  const previous = target.callUsage.get(usageKey);
  target.callUsage.set(usageKey, mergeUsage(previous, usage));
  // Stream updates are snapshots for one call, not additive deltas. Replace
  // only the known fields of that call without rescanning earlier usage.
  for (const field of usageFields) {
    const next = usage[field];
    if (next !== null) target[field] = (target[field] ?? 0) - (previous?.[field] ?? 0) + next;
  }
}

function hasUsage(usage: TokenUsage): boolean {
  return Object.values(usage).some((value) => value !== null);
}

function mergeUsage(previous: TokenUsage | undefined, next: TokenUsage): TokenUsage {
  return {
    inputTokens: retainPreviousUsage(previous, next.inputTokens, 'inputTokens'),
    outputTokens: retainPreviousUsage(previous, next.outputTokens, 'outputTokens'),
    totalTokens: retainPreviousUsage(previous, next.totalTokens, 'totalTokens'),
    cacheReadTokens: retainPreviousUsage(previous, next.cacheReadTokens, 'cacheReadTokens'),
    cacheCreationTokens: retainPreviousUsage(previous, next.cacheCreationTokens, 'cacheCreationTokens')
  };
}

function retainPreviousUsage(
  previous: TokenUsage | undefined,
  next: number | null,
  field: keyof TokenUsage
): number | null {
  if (next !== null) {
    return next;
  }
  return previous === undefined ? null : previous[field];
}

const usageFields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheCreationTokens'] as const satisfies readonly (keyof TokenUsage)[];
