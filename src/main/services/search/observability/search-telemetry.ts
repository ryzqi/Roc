import type { SearchProviderId } from '../../../../shared/search';
import { searchEventSchema, type SearchEvent } from './search-events';

type ProviderMetrics = {
  providerId: SearchProviderId; requestCount: number; successCount: number; failureCount: number;
  averageLatencyMs: number; p95LatencyMs: number; fallbackCount: number; cacheHitCount: number;
  estimatedUsage: number; usageUnit: string | null; emptyResultCount: number;
  lastSuccessAt: string | null; lastFailureAt: string | null; errorCounts: Record<string, number>;
};

/** Bounded aggregate metrics; no search text, result bodies or decrypted credentials enter this boundary. */
export class SearchTelemetry {
  private readonly providers = new Map<SearchProviderId, ProviderMetrics>();
  private readonly latencies = new Map<SearchProviderId, number[]>();
  private readonly latencyTotals = new Map<SearchProviderId, {sum: number; count: number}>();
  private readonly credentials = new Map<string, number>();
  private requestCount = 0;
  private successCount = 0;
  private failureCount = 0;
  private cacheHitCount = 0;
  private rejectedEventCount = 0;

  constructor(private readonly options: {onEvent?: (event: SearchEvent) => void | Promise<void>; now?: () => number} = {}) {}

  record(input: SearchEvent): void {
    const parsed = searchEventSchema.safeParse(input);
    if (!parsed.success) { this.rejectedEventCount += 1; return; }
    const event = {...parsed.data, occurredAt: parsed.data.occurredAt ?? new Date((this.options.now ?? Date.now)()).toISOString()};
    if (event.type === 'search.request.started') this.requestCount += 1;
    if (event.type === 'search.cache.hit') this.cacheHitCount += 1;
    if (event.type === 'search.request.completed') {
      if (event.success) this.successCount += 1;
      else this.failureCount += 1;
    }
    if (event.type === 'search.credential.selected' && event.credentialId) {
      if (this.credentials.size >= 1024 && !this.credentials.has(event.credentialId)) {
        this.credentials.delete(this.credentials.keys().next().value!);
      }
      this.credentials.set(event.credentialId, (this.credentials.get(event.credentialId) ?? 0) + 1);
    }
    if (event.providerId) this.recordProvider(event.providerId, event);
    try {
      const pending = this.options.onEvent?.(structuredClone(event));
      if (pending) void Promise.resolve(pending).catch(() => undefined);
    } catch { /* Logging failures cannot trigger another potentially billed request. */ }
  }

  snapshot() {
    return {requestCount: this.requestCount, successCount: this.successCount, failureCount: this.failureCount,
      cacheHitCount: this.cacheHitCount, rejectedEventCount: this.rejectedEventCount,
      providers: structuredClone([...this.providers.values()]),
      credentials: [...this.credentials].map(([credentialId, selectionCount]) => ({credentialId, selectionCount}))};
  }

  private recordProvider(providerId: SearchProviderId, event: SearchEvent & {occurredAt: string}): void {
    const metrics = this.providers.get(providerId) ?? {providerId, requestCount: 0, successCount: 0, failureCount: 0,
      averageLatencyMs: 0, p95LatencyMs: 0, fallbackCount: 0, cacheHitCount: 0, estimatedUsage: 0,
      usageUnit: null, emptyResultCount: 0, lastSuccessAt: null, lastFailureAt: null, errorCounts: {}};
    this.providers.set(providerId, metrics);
    if (event.type === 'search.provider.fallback') metrics.fallbackCount += 1;
    if (event.type === 'search.cache.hit') metrics.cacheHitCount += 1;
    if (!['search.provider.succeeded', 'search.provider.failed'].includes(event.type) || event.dispatched === false) return;
    metrics.requestCount += 1;
    if (event.type === 'search.provider.succeeded') {
      metrics.successCount += 1; metrics.lastSuccessAt = event.occurredAt;
      if (event.resultCount === 0) metrics.emptyResultCount += 1;
    } else {
      metrics.failureCount += 1; metrics.lastFailureAt = event.occurredAt;
      if (event.code) metrics.errorCounts[event.code] = (metrics.errorCounts[event.code] ?? 0) + 1;
    }
    if (event.usage !== undefined) metrics.estimatedUsage += event.usage;
    if (event.usageUnit) metrics.usageUnit = event.usageUnit;
    if (event.latencyMs !== undefined) {
      const totals = this.latencyTotals.get(providerId) ?? {sum: 0, count: 0};
      totals.sum += event.latencyMs; totals.count += 1; this.latencyTotals.set(providerId, totals);
      metrics.averageLatencyMs = totals.sum / totals.count;
      const samples = this.latencies.get(providerId) ?? [];
      samples.push(event.latencyMs); if (samples.length > 256) samples.shift(); this.latencies.set(providerId, samples);
      const ordered = [...samples].sort((a, b) => a - b);
      metrics.p95LatencyMs = ordered[Math.ceil(ordered.length * 0.95) - 1]!;
    }
  }
}
