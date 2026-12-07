import { createHash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { searchCredentialTestResultSchema, type SearchProviderConfig, type SearchProviderId } from '../../../../shared/search';
import { searchRequestSchema, type SearchRequest } from '../../../../shared/search-request';
import { RocDomainError } from '../../errors';
import { executeWithProviderRequestRetry } from '../../provider-request-retry';
import { getProviderMetadata } from '../catalog/provider-catalog';
import type { SearchConfigService } from '../config/search-config-service';
import type { SearchCredentialService } from '../credentials/credential-service';
import type { KeyHealthStore, KeyLease } from '../credentials/key-health-store';
import type { ProviderKeyScheduler } from '../credentials/key-scheduler';
import { classifyProviderTransportError } from '../errors/error-classifier';
import { isSearchCancellation, SearchProviderError } from '../errors/provider-errors';
import { searchEventSchema, type SearchEvent } from '../observability/search-events';
import { effectiveFreeBudget } from '../quota/free-plan-policy';
import type { QuotaManager, UsageReservation } from '../quota/quota-manager';
import type { ProviderCredential, ProviderExecutionContext, ProviderSearchResult, SearchProvider } from './provider-contract';
import type { WebReadRequest } from '../../web-read-contract';
import { webReadRequestSchema } from '../../web-read-request-schema';
import type { ProviderReadResult, ReadProvider } from './read-contract';
import { ReadTargetError } from '../errors/read-errors';

export type ProviderExecutionResult = ProviderSearchResult & {credentialId: string | null};
export type OperationValue<T> = {value: T; actualUsage?: number; resultCount?: number};
type Operation<T> = {
  providerId: SearchProviderId; supportsAnonymous: boolean;
  requestType: 'search' | 'read' | 'academic' | 'paper_acquisition';
  estimateUsage: () => number;
  invoke: (credential: ProviderCredential | null, signal: AbortSignal) => Promise<OperationValue<T>>;
};
export type DomainOperation<T> = Operation<T> & {requestType: 'academic' | 'paper_acquisition'};
type CredentialTestResult = z.infer<typeof searchCredentialTestResultSchema>;
type EventContext = Pick<SearchEvent, 'requestId' | 'queryHash' | 'runId'>;
export type ProviderExecutorOptions = {
  config: Pick<SearchConfigService, 'get'>;
  credentials: Pick<SearchCredentialService, 'read' | 'readForTest'>;
  scheduler: ProviderKeyScheduler;
  health: KeyHealthStore;
  quota: QuotaManager;
  registry: ReadonlyMap<SearchProviderId, SearchProvider>;
  readRegistry?: ReadonlyMap<SearchProviderId, ReadProvider>;
  onEvent?: (event: SearchEvent) => void | Promise<void>;
  now?: () => number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
};

/** Owns budgeted attempts, transient retries and key recovery. Cross-provider fallback belongs to the router. */
export class ProviderExecutor {
  private readonly tails = new Map<SearchProviderId, Promise<void>>();
  private readonly lastDispatch = new Map<SearchProviderId, number>();
  private readonly domainTests = new Map<SearchProviderId, () => DomainOperation<unknown>>();
  private readonly now: () => number;
  private readonly wait: (milliseconds: number, signal: AbortSignal) => Promise<void>;

  constructor(private readonly options: ProviderExecutorOptions) {
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? waitForDispatch;
    if (options.scheduler.health !== options.health) {
      throw executionError('search_health_owner_mismatch', '搜索调度器与执行器必须共享健康状态。');
    }
  }

  async execute(providerId: SearchProviderId, input: SearchRequest, context: ProviderExecutionContext = {}): Promise<ProviderExecutionResult> {
    const request = this.request(input);
    const result = await this.executeGeneric(this.searchOperation(this.provider(providerId), request),
      {...context, queryHash: context.queryHash ?? createHash('sha256').update(request.query).digest('hex')});
    return {...result.value, credentialId: result.credentialId};
  }

  async executeRead(providerId: SearchProviderId, input: WebReadRequest,
    context: ProviderExecutionContext = {}): Promise<ProviderReadResult & {credentialId: string | null}> {
    const result = await this.executeGeneric(this.readOperation(providerId, input),
      {...context, queryHash: context.queryHash ?? createHash('sha256').update(input.url).digest('hex')});
    return {...result.value, credentialId: result.credentialId};
  }

  /** Main-only domain seam; credentials are injected only into the actual HTTP attempt. */
  executeOperation<T>(operation: DomainOperation<T>, context: ProviderExecutionContext = {}) {
    return this.executeGeneric(operation, context);
  }

  /** Domain adapters own their minimal probe; tests still use the shared quota and health path. */
  registerDomainTest(providerId: SearchProviderId, operation: () => DomainOperation<unknown>): void {
    this.domainTests.set(providerId, operation);
  }

  private executeGeneric<T>(operation: Operation<T>, context: ProviderExecutionContext): Promise<OperationValue<T> & {credentialId: string | null}> {
    const signal = context.signal ?? new AbortController().signal;
    return this.serial(operation.providerId, signal, () => this.executeAttempts(operation, context, signal));
  }

  private async executeAttempts<T>(operation: Operation<T>, context: ProviderExecutionContext, signal: AbortSignal,
    test?: {credentialId: string | null; recovering: boolean}): Promise<OperationValue<T> & {credentialId: string | null}> {
    try {
      // Establish the shared scope so nested transports run once. Only the loop below may
      // retry: every dispatch must acquire a fresh lease, credential and budget reservation.
      return await executeWithProviderRequestRetry(() => this.executeAccountedAttempts(operation, context, signal, test),
        {signal, shouldRetry: () => false});
    } catch (error) {
      if (isSearchCancellation(error, signal)) throw cancellation();
      throw error;
    }
  }

  private async executeAccountedAttempts<T>(operation: Operation<T>, context: ProviderExecutionContext, signal: AbortSignal,
    test?: {credentialId: string | null; recovering: boolean}): Promise<OperationValue<T> & {credentialId: string | null}> {
    this.estimate(operation); // Unsupported options fail before credential or budget state is changed.
    const events = this.eventContext(test ? 'credential_test' : operation.requestType, context);
    const excluded = new Set<string>();
    let previousFailure: SearchProviderError | ReadTargetError | null = null;
    let pinned: {credentialId: string | null; preferAlternative: boolean} | null = null;
    let attempts = 0;
    while (true) {
      await this.pace(operation.providerId, signal);
      const config = (await this.options.config.get()).providers[operation.providerId];
      requireNotAborted(signal);
      await this.options.health.flush();
      if (!test && !config.enabled) throw executionError('search_provider_disabled', '此搜索服务已停用。');
      const lease: KeyLease | null = pinned !== null ?
        (pinned.preferAlternative ? this.select(operation, config, excluded) : null) ??
          this.reacquire(operation, config, pinned.credentialId, test !== undefined) :
        test ? this.selectTest(operation, config, test) : this.select(operation, config, excluded);
      if (lease === null) throw previousFailure ?? this.unavailable(operation.providerId, config);
      try {
        // Each attempt owns a fresh credential read, reservation, dispatch, completion and event.
        return await this.attempt(operation, config, lease, signal, context, events, test !== undefined, () => {attempts++;});
      } catch (error) {
        if (isSearchCancellation(error, signal)) throw cancellation();
        if (!(error instanceof SearchProviderError || error instanceof ReadTargetError) || attempts >= 4) throw error;
        previousFailure = error;
        if (!test && error instanceof SearchProviderError && lease.credentialId !== null && error.kind === 'invalid_key') {
          excluded.add(lease.credentialId);
          pinned = null;
          continue; // Existing key recovery never repeats a known invalid credential.
        }
        if (!error.retryable || lease.accountProbe) throw error;
        const cooldown = this.options.health.retryDelay(lease);
        if (cooldown === null) throw error;
        const backoff = Math.min(8000, 1000 * 2 ** (attempts - 1) * (1 + (this.options.random ?? Math.random)()));
        const deadline = this.now() + Math.max(backoff, cooldown, error.retryAfterMs ?? 0);
        if (!Number.isFinite(deadline)) throw error;
        // Chunk long Retry-After values so Node's timer overflow cannot shorten the provider's limit.
        while (deadline > this.now()) {
          await this.wait(Math.min(2_147_483_647, deadline - this.now()), signal);
          requireNotAborted(signal);
        }
        const preferAlternative = !test && error instanceof SearchProviderError && error.kind === 'key_rate_limited';
        if (preferAlternative && lease.credentialId !== null) excluded.add(lease.credentialId);
        pinned = {credentialId: lease.credentialId, preferAlternative};
      }
    }
  }

  private reacquire(operation: Pick<Operation<unknown>, 'providerId' | 'supportsAnonymous'>,
    config: SearchProviderConfig, credentialId: string | null, testing: boolean): KeyLease | null {
    if (credentialId !== null && !config.credentials.some(key => key.id === credentialId && (testing || key.enabled))) return null;
    if (credentialId === null && (!operation.supportsAnonymous || config.credentials.some(key => key.enabled))) return null;
    const owner = {providerId: operation.providerId, quotaGroup: config.quotaGroup, credentialId};
    return testing ? this.options.health.acquireTest(owner) : this.options.health.acquire(owner);
  }

  private selectTest(operation: Pick<Operation<unknown>, 'providerId' | 'supportsAnonymous'>, config: SearchProviderConfig,
    test: {credentialId: string | null; recovering: boolean}): KeyLease | null {
    const {providerId} = operation;
    if (test.recovering) {
      const enabled = config.credentials.filter(key => key.enabled);
      const chosen = test.credentialId ?? (config.rotation === 'priority'
        ? [...enabled].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))[0]?.id
        : enabled[0]?.id) ?? null;
      if (chosen !== null && !config.credentials.some(key => key.id === chosen)) {
        throw executionError('search_credential_missing', '搜索凭据不存在。');
      }
      return chosen !== null || operation.supportsAnonymous ? this.options.health.acquireAccountProbe({providerId,
        quotaGroup: config.quotaGroup, credentialId: chosen}) : null;
    }
    if (test.credentialId === null) return this.select(operation, {...config, enabled: true}, new Set());
    if (!config.credentials.some(key => key.id === test.credentialId)) {
      throw executionError('search_credential_missing', '搜索凭据不存在。');
    }
    return this.options.health.acquireTest({providerId, quotaGroup: config.quotaGroup, credentialId: test.credentialId});
  }

  private searchOperation(provider: SearchProvider, request: SearchRequest): Operation<ProviderSearchResult> {
    return {providerId: provider.id, supportsAnonymous: provider.supportsAnonymous, requestType: 'search',
      estimateUsage: () => provider.estimateUsage(request), invoke: async (credential, signal) => {
        const value = await provider.search(request, credential, signal);
        if (value.providerId !== provider.id) throw new SearchProviderError('provider_unavailable');
        return {value, actualUsage: value.actualUsage, resultCount: value.items.length};
      }};
  }

  private readOperation(providerId: SearchProviderId, input: WebReadRequest): Operation<ProviderReadResult> {
    const provider = this.options.readRegistry?.get(providerId);
    if (!provider || provider.id !== providerId) throw executionError('search_provider_not_registered', '此读取服务尚未接入。');
    const parsed = webReadRequestSchema.safeParse(input);
    if (!parsed.success) throw new ReadTargetError('unsupported_request');
    const request = parsed.data;
    return {providerId, supportsAnonymous: provider.supportsAnonymous, requestType: 'read',
      estimateUsage: () => provider.estimateUsage(request), invoke: async (credential, signal) => {
        const value = await provider.read(request, credential, signal);
        if (value.provider !== providerId) throw new SearchProviderError('provider_unavailable');
        return {value, actualUsage: value.actualUsage, resultCount: value.content.trim() ? 1 : 0};
      }};
  }

  /** One explicit test only; never enumerates and tests all saved credentials. */
  async test(providerId: SearchProviderId, credentialId: string | null,
    context: ProviderExecutionContext = {}): Promise<CredentialTestResult> {
    return this.testOnce(providerId, credentialId, context, false);
  }

  /** Called only after explicit confirmation of upstream recovery; does not erase local usage. */
  async recoverAccount(providerId: SearchProviderId, credentialId: string | null,
    context: ProviderExecutionContext = {}): Promise<CredentialTestResult> {
    return this.testOnce(providerId, credentialId, context, true);
  }

  private async testOnce(providerId: SearchProviderId, credentialId: string | null,
    context: ProviderExecutionContext, recovering: boolean): Promise<CredentialTestResult> {
    const signal = context.signal ?? new AbortController().signal;
    const metadata = getProviderMetadata(providerId);
    let estimatedUsage = metadata.credentialTest.estimatedUsage;
    try {
      await this.serial(providerId, signal, async () => {
        const operation: Operation<unknown> = this.domainTests.get(providerId)?.() ?? (this.options.registry.has(providerId)
          ? this.searchOperation(this.provider(providerId), this.request({query: 'Roc connection test', intent: 'general', depth: 'basic', maxResults: 1}))
          : this.readOperation(providerId, {url: 'https://example.com/', responseMode: 'markdown'}));
        if (operation.providerId !== providerId) throw new SearchProviderError('invalid_request');
        estimatedUsage = this.estimate(operation);
        await this.executeAttempts(operation, context, signal, {credentialId, recovering});
      });
      return {ok: true, code: 'ok', message: '连接测试成功。', estimatedUsage, unit: metadata.credentialTest.unit};
    } catch (error) {
      if (isSearchCancellation(error, signal)) throw cancellation();
      const safe = safeError(error);
      return {ok: false, code: safe instanceof SearchProviderError ? safe.kind : safe.code,
        message: safe.message, estimatedUsage, unit: metadata.credentialTest.unit};
    }
  }

  private async attempt<T>(operation: Operation<T>, config: SearchProviderConfig,
    lease: KeyLease, signal: AbortSignal, context: ProviderExecutionContext, events: EventContext,
    testing: boolean, onDispatch: () => void): Promise<OperationValue<T> & {credentialId: string | null}> {
    let plaintext: string | null = null;
    let reservation: UsageReservation | null = null;
    let dispatched = false;
    let completed = false;
    let calledProvider = false;
    let dispatchTime = 0;
    let actualUsage: number | undefined;
    let attemptEvent: Partial<SearchEvent> = {success: false, code: 'search_execution_failed'};
    try {
      await this.options.health.flush();
      this.emit(events, {type: 'search.credential.selected', providerId: operation.providerId, credentialId: lease.credentialId});
      const budget = effectiveFreeBudget(operation.providerId, config.budget);
      if (lease.credentialId !== null) {
        try {
          plaintext = await (testing ? this.options.credentials.readForTest(operation.providerId, lease.credentialId)
            : this.options.credentials.read(operation.providerId, lease.credentialId));
        } catch (error) {
          if (isSearchCancellation(error, signal)) throw cancellation();
          // A missing or damaged ciphertext affects this key only. Do not echo vault errors.
          throw new SearchProviderError('invalid_key');
        }
      }
      requireNotAborted(signal);
      await this.options.health.flush();
      reservation = await this.options.quota.reserve({providerId: operation.providerId, quotaGroup: config.quotaGroup,
        credentialId: lease.credentialId, requestType: testing ? 'credential_test' : operation.requestType,
        estimatedUsage: this.estimate(operation), budget, runId: context.runId ?? null});
      requireNotAborted(signal);
      await this.options.health.flush();
      await this.options.quota.markDispatched(reservation.id);
      dispatched = true;
      requireNotAborted(signal);
      dispatchTime = this.now();
      this.lastDispatch.set(operation.providerId, dispatchTime);
      calledProvider = true;
      onDispatch();
      const result = await operation.invoke(lease.credentialId === null ? null :
        {id: lease.credentialId, plaintext: plaintext!}, signal);
      requireNotAborted(signal);
      if (result.actualUsage !== undefined && (!Number.isFinite(result.actualUsage) || result.actualUsage < 0)) {
        throw new SearchProviderError('provider_unavailable');
      }
      actualUsage = result.actualUsage;
      await this.options.quota.complete(reservation.id, {dispatched: true, success: true, actualUsage: result.actualUsage});
      completed = true;
      if (result.actualUsage !== undefined && result.actualUsage > reservation.estimatedUsage + 1e-9) {
        // A changed billing profile must not silently consume more than the reserved free estimate.
        throw new SearchProviderError('account_quota_exhausted');
      }
      this.options.health.recordSuccess(lease);
      await this.options.health.flush();
      attemptEvent = {success: true, resultCount: result.resultCount ?? 0};
      return {...result, credentialId: lease.credentialId};
    } catch (error) {
      const cancelled = isSearchCancellation(error, signal);
      const safe = error instanceof SearchProviderError || error instanceof ReadTargetError ? error : calledProvider && !(error instanceof RocDomainError)
        ? classifyProviderTransportError(error) : safeError(error);
      const parsedCode = searchEventSchema.shape.code.safeParse(safe instanceof SearchProviderError ? safe.kind : safe.code);
      attemptEvent = {success: false, code: cancelled ? 'cancelled' : parsedCode.success ? parsedCode.data : 'search_execution_failed',
        ...(safe instanceof SearchProviderError && safe.httpStatus !== null ? {httpStatus: safe.httpStatus} : {})};
      try {
        if (reservation !== null && !completed) {
          await this.options.quota.complete(reservation.id, {dispatched, success: false});
        }
      } catch (accountingError) {
        this.options.health.cancel(lease);
        await this.options.health.flush();
        throw safeError(accountingError);
      }
      if (cancelled) {
        this.options.health.cancel(lease);
        await this.options.health.flush();
        throw cancellation();
      }
      if (safe instanceof SearchProviderError) this.options.health.recordFailure(lease, safe);
      else this.options.health.cancel(lease);
      await this.options.health.flush();
      if (safe instanceof SearchProviderError && safe.kind === 'invalid_key') {
        this.emit(events, {type: 'search.credential.invalid', providerId: operation.providerId, credentialId: lease.credentialId,
          code: safe.kind});
      }
      if ((safe instanceof SearchProviderError && safe.kind === 'account_quota_exhausted') ||
          (safe instanceof RocDomainError && safe.code === 'search_local_budget_exhausted')) {
        this.emit(events, {type: 'search.quota.exhausted', providerId: operation.providerId, credentialId: lease.credentialId,
          code: safe instanceof SearchProviderError ? safe.kind : 'search_local_budget_exhausted'});
      }
      throw safe;
    } finally {
      plaintext = null;
      if (calledProvider) this.emit(events, {type: attemptEvent.success ? 'search.provider.succeeded' : 'search.provider.failed',
        providerId: operation.providerId, credentialId: lease.credentialId, dispatched: true,
        latencyMs: Math.max(0, this.now() - dispatchTime), usage: actualUsage ?? reservation?.estimatedUsage ?? 0,
        usageUnit: config.budget.unit, ...attemptEvent});
    }
  }

  private eventContext(identity: string, context: ProviderExecutionContext): EventContext {
    const requestId = searchEventSchema.shape.requestId.safeParse(context.requestId);
    const queryHash = searchEventSchema.shape.queryHash.safeParse(context.queryHash);
    const runId = searchEventSchema.shape.runId.safeParse(context.runId);
    return {requestId: requestId.success ? requestId.data : randomUUID(),
      queryHash: queryHash.success ? queryHash.data : createHash('sha256').update(identity).digest('hex'),
      ...(runId.success && runId.data !== undefined ? {runId: runId.data} : {})};
  }

  private emit(context: EventContext, detail: Omit<SearchEvent, 'requestId' | 'queryHash'>): void {
    try {
      const parsed = searchEventSchema.safeParse({...context, ...detail, occurredAt: new Date(this.now()).toISOString()});
      if (parsed.success) {
        const pending = this.options.onEvent?.(parsed.data);
        if (pending) void Promise.resolve(pending).catch(() => undefined);
      }
    } catch { /* Telemetry failures cannot change dispatch, accounting or provider recovery. */ }
  }

  private select(operation: Pick<Operation<unknown>, 'providerId' | 'supportsAnonymous'>, config: SearchProviderConfig, excluded: ReadonlySet<string>): KeyLease | null {
    if (config.credentials.some(key => key.enabled)) {
      return this.options.scheduler.select(operation.providerId, config, {excludedCredentialIds: excluded})?.lease ?? null;
    }
    return operation.supportsAnonymous ? this.options.health.acquire({providerId: operation.providerId,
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

  private estimate(operation: Pick<Operation<unknown>, 'estimateUsage'>): number {
    const estimate = operation.estimateUsage();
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
function safeError(error: unknown): SearchProviderError | RocDomainError | ReadTargetError {
  return error instanceof SearchProviderError || error instanceof RocDomainError || error instanceof ReadTargetError ? error :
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
