import type { z } from 'zod';
import { searchCredentialTestResultSchema, type SearchProviderConfig, type SearchProviderId } from '../../../../shared/search';
import { searchRequestSchema, type SearchRequest } from '../../../../shared/search-request';
import { RocDomainError } from '../../errors';
import { getProviderMetadata } from '../catalog/provider-catalog';
import type { SearchConfigService } from '../config/search-config-service';
import type { SearchCredentialService } from '../credentials/credential-service';
import type { KeyHealthStore, KeyLease } from '../credentials/key-health-store';
import type { ProviderKeyScheduler } from '../credentials/key-scheduler';
import { classifyProviderTransportError } from '../errors/error-classifier';
import { isSearchCancellation, SearchProviderError } from '../errors/provider-errors';
import { effectiveFreeBudget } from '../quota/free-plan-policy';
import type { QuotaManager, UsageReservation } from '../quota/quota-manager';
import type { ProviderExecutionContext, ProviderSearchResult, SearchProvider } from './provider-contract';

export type ProviderExecutionResult = ProviderSearchResult & {credentialId: string | null};
type CredentialTestResult = z.infer<typeof searchCredentialTestResultSchema>;
export type ProviderExecutorOptions = {
  config: Pick<SearchConfigService, 'get'>;
  credentials: Pick<SearchCredentialService, 'read' | 'readForTest'>;
  scheduler: ProviderKeyScheduler;
  health: KeyHealthStore;
  quota: QuotaManager;
  registry: ReadonlyMap<SearchProviderId, SearchProvider>;
  now?: () => number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

/** Owns dispatch and same-provider key recovery. Cross-provider fallback belongs to the router. */
export class ProviderExecutor {
  private readonly tails = new Map<SearchProviderId, Promise<void>>();
  private readonly lastDispatch = new Map<SearchProviderId, number>();
  private readonly now: () => number;
  private readonly wait: (milliseconds: number, signal: AbortSignal) => Promise<void>;

  constructor(private readonly options: ProviderExecutorOptions) {
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? waitForDispatch;
    if (options.scheduler.health !== options.health) {
      throw executionError('search_health_owner_mismatch', '搜索调度器与执行器必须共享健康状态。');
    }
  }

  execute(providerId: SearchProviderId, input: SearchRequest, context: ProviderExecutionContext = {}): Promise<ProviderExecutionResult> {
    const signal = context.signal ?? new AbortController().signal;
    return this.serial(providerId, signal, async () => {
      const request = this.request(input);
      const provider = this.provider(providerId);
      const excluded = new Set<string>();
      let previousFailure: SearchProviderError | null = null;
      while (true) {
        await this.pace(providerId, signal);
        const config = (await this.options.config.get()).providers[providerId];
        requireNotAborted(signal);
        if (!config.enabled) throw executionError('search_provider_disabled', '此搜索服务已停用。');
        const lease = this.select(provider, config, excluded);
        if (lease === null) throw previousFailure ?? this.unavailable(providerId, config);
        try {
          return await this.attempt(provider, config, request, lease, signal, context, false);
        } catch (error) {
          if (!(error instanceof SearchProviderError) || lease.credentialId === null ||
              (error.kind !== 'invalid_key' && error.kind !== 'key_rate_limited')) throw error;
          // Only a definite credential-scoped failure authorizes another key attempt.
          excluded.add(lease.credentialId);
          previousFailure = error;
        }
      }
    });
  }

  /** One explicit test only; never enumerates and tests all saved credentials. */
  async test(providerId: SearchProviderId, credentialId: string | null,
    context: ProviderExecutionContext = {}): Promise<CredentialTestResult> {
    const signal = context.signal ?? new AbortController().signal;
    const metadata = getProviderMetadata(providerId);
    let estimatedUsage = metadata.credentialTest.estimatedUsage;
    try {
      await this.serial(providerId, signal, async () => {
        const provider = this.provider(providerId);
        const request = this.request({query: 'Roc connection test', intent: 'general', depth: 'basic', maxResults: 1});
        estimatedUsage = this.estimate(provider, request);
        await this.pace(providerId, signal);
        const config = (await this.options.config.get()).providers[providerId];
        requireNotAborted(signal);
        let lease: KeyLease | null;
        if (credentialId === null) {
          lease = this.select(provider, {...config, enabled: true}, new Set());
        } else {
          if (!config.credentials.some(key => key.id === credentialId)) {
            throw executionError('search_credential_missing', '搜索凭据不存在。');
          }
          lease = this.options.health.acquireTest({providerId, quotaGroup: config.quotaGroup, credentialId});
        }
        if (lease === null) throw this.unavailable(providerId, config);
        await this.attempt(provider, config, request, lease, signal, context, true);
      });
      return {ok: true, code: 'ok', message: '连接测试成功。', estimatedUsage, unit: metadata.credentialTest.unit};
    } catch (error) {
      if (isSearchCancellation(error, signal)) throw cancellation();
      const safe = safeError(error);
      return {ok: false, code: safe instanceof SearchProviderError ? safe.kind : safe.code,
        message: safe.message, estimatedUsage, unit: metadata.credentialTest.unit};
    }
  }

  private async attempt(provider: SearchProvider, config: SearchProviderConfig, request: SearchRequest,
    lease: KeyLease, signal: AbortSignal, context: ProviderExecutionContext, testing: boolean): Promise<ProviderExecutionResult> {
    let plaintext: string | null = null;
    let reservation: UsageReservation | null = null;
    let dispatched = false;
    let completed = false;
    let calledProvider = false;
    try {
      const budget = effectiveFreeBudget(provider.id, config.budget);
      if (lease.credentialId !== null) {
        try {
          plaintext = await (testing ? this.options.credentials.readForTest(provider.id, lease.credentialId)
            : this.options.credentials.read(provider.id, lease.credentialId));
        } catch (error) {
          if (isSearchCancellation(error, signal)) throw cancellation();
          // A missing or damaged ciphertext affects this key only. Do not echo vault errors.
          throw new SearchProviderError('invalid_key');
        }
      }
      requireNotAborted(signal);
      reservation = await this.options.quota.reserve({providerId: provider.id, quotaGroup: config.quotaGroup,
        credentialId: lease.credentialId, requestType: testing ? 'credential_test' : 'search',
        estimatedUsage: this.estimate(provider, request), budget, runId: context.runId ?? null});
      requireNotAborted(signal);
      await this.options.quota.markDispatched(reservation.id);
      dispatched = true;
      requireNotAborted(signal);
      this.lastDispatch.set(provider.id, this.now());
      calledProvider = true;
      const result = await provider.search(request, lease.credentialId === null ? null :
        {id: lease.credentialId, plaintext: plaintext!}, signal);
      requireNotAborted(signal);
      if (result.providerId !== provider.id || (result.actualUsage !== undefined &&
          (!Number.isFinite(result.actualUsage) || result.actualUsage < 0))) {
        throw new SearchProviderError('provider_unavailable');
      }
      await this.options.quota.complete(reservation.id, {dispatched: true, success: true, actualUsage: result.actualUsage});
      completed = true;
      if (result.actualUsage !== undefined && result.actualUsage > reservation.estimatedUsage + 1e-9) {
        // A changed billing profile must not silently consume more than the reserved free estimate.
        throw new SearchProviderError('account_quota_exhausted');
      }
      this.options.health.recordSuccess(lease);
      return {...result, credentialId: lease.credentialId};
    } catch (error) {
      try {
        if (reservation !== null && !completed) {
          await this.options.quota.complete(reservation.id, {dispatched, success: false});
        }
      } catch (accountingError) {
        this.options.health.cancel(lease);
        throw safeError(accountingError);
      }
      if (isSearchCancellation(error, signal)) {
        this.options.health.cancel(lease);
        throw cancellation();
      }
      const safe = error instanceof SearchProviderError ? error : calledProvider && !(error instanceof RocDomainError)
        ? classifyProviderTransportError(error) : safeError(error);
      if (safe instanceof SearchProviderError) this.options.health.recordFailure(lease, safe);
      else this.options.health.cancel(lease);
      throw safe;
    } finally {
      plaintext = null;
    }
  }

  private select(provider: SearchProvider, config: SearchProviderConfig, excluded: ReadonlySet<string>): KeyLease | null {
    if (config.credentials.some(key => key.enabled)) {
      return this.options.scheduler.select(provider.id, config, {excludedCredentialIds: excluded})?.lease ?? null;
    }
    return provider.supportsAnonymous ? this.options.health.acquire({providerId: provider.id,
      quotaGroup: config.quotaGroup, credentialId: null}) : null;
  }

  private unavailable(providerId: SearchProviderId, config: SearchProviderConfig): Error {
    const state = this.options.health.providerSnapshot(providerId, config);
    if (state.health === 'quota_exhausted') return new SearchProviderError('account_quota_exhausted');
    if (state.health === 'cooldown') return executionError('search_provider_cooldown', '搜索服务正在冷却，请稍后重试。');
    return executionError(config.credentials.some(key => key.enabled) ? 'search_credentials_unavailable' : 'search_credential_missing',
      config.credentials.some(key => key.enabled) ? '此搜索服务暂时没有可用凭据。' : '请为此搜索服务添加可用凭据。');
  }

  private provider(providerId: SearchProviderId): SearchProvider {
    const provider = this.options.registry.get(providerId);
    if (provider === undefined || provider.id !== providerId) {
      throw executionError('search_provider_not_registered', '此搜索服务尚未接入。');
    }
    return provider;
  }

  private request(input: SearchRequest): SearchRequest {
    const parsed = searchRequestSchema.safeParse(input);
    if (!parsed.success) throw new SearchProviderError('invalid_request');
    return parsed.data;
  }

  private estimate(provider: SearchProvider, request: SearchRequest): number {
    const estimate = provider.estimateUsage(request);
    if (!Number.isFinite(estimate) || estimate < 0) throw new SearchProviderError('invalid_request');
    return estimate;
  }

  private async pace(providerId: SearchProviderId, signal: AbortSignal): Promise<void> {
    requireNotAborted(signal);
    const previous = this.lastDispatch.get(providerId);
    if (previous === undefined) return;
    let remaining = previous + getProviderMetadata(providerId).minimumIntervalMs - this.now();
    while (remaining > 0) {
      await this.wait(remaining, signal);
      requireNotAborted(signal);
      remaining = previous + getProviderMetadata(providerId).minimumIntervalMs - this.now();
    }
  }

  private serial<T>(providerId: SearchProviderId, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(cancellation());
    const previous = this.tails.get(providerId) ?? Promise.resolve();
    return new Promise<T>((resolve, reject) => {
      const aborted = () => reject(cancellation());
      signal.addEventListener('abort', aborted, {once: true});
      const task = previous.then(async () => {
        signal.removeEventListener('abort', aborted);
        requireNotAborted(signal);
        return operation();
      });
      const tail = task.then(() => undefined, () => undefined);
      this.tails.set(providerId, tail);
      task.then(resolve, reject);
      void tail.then(() => {
        signal.removeEventListener('abort', aborted);
        if (this.tails.get(providerId) === tail) this.tails.delete(providerId);
      });
    });
  }
}

function executionError(code: string, message: string): RocDomainError {
  return new RocDomainError({code, message, category: 'validation', retryable: false});
}
function safeError(error: unknown): SearchProviderError | RocDomainError {
  return error instanceof SearchProviderError || error instanceof RocDomainError ? error :
    executionError('search_execution_failed', '搜索请求无法完成。');
}
function cancellation(): DOMException { return new DOMException('搜索请求已取消。', 'AbortError'); }
function requireNotAborted(signal: AbortSignal): void { if (signal.aborted) throw cancellation(); }
function waitForDispatch(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    requireNotAborted(signal);
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve(); }, milliseconds);
    const aborted = () => { clearTimeout(timer); reject(cancellation()); };
    signal.addEventListener('abort', aborted, {once: true});
  });
}
