import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { searchConfigSchema, searchProviderIds, searchProviderIdSchema, type SearchConfig,
  type SearchProviderConfig, type SearchProviderId, type searchCredentialRuntimeSchema,
  type searchProviderRuntimeSchema } from '../../../../shared/search';
import type { RocDomainError } from '../../errors';
import { SearchProviderError, type ProviderErrorKind } from '../errors/provider-errors';
import { healthStorageError, KeyHealthPersistence, type PersistedHealthState } from './key-health-persistence';

export type KeyContext = {providerId: SearchProviderId; quotaGroup: string; credentialId: string | null};
export type KeyLease = Readonly<KeyContext & {id: string; keyGeneration: number; accountGeneration: number; accountProbe: boolean}>;
type CredentialRuntime = z.infer<typeof searchCredentialRuntimeSchema>;
type ProviderRuntime = z.infer<typeof searchProviderRuntimeSchema>;
type HealthState = {
  generation: number;
  failures: number;
  status: 'untested' | 'healthy' | 'invalid' | 'blocked' | 'cooldown' | 'quota_exhausted';
  cooldownUntil: number;
  lastUsedAt: string | null;
  lastFailureCode: ProviderErrorKind | null;
  probeOwner: string | null;
};

const initialState = (): HealthState => ({generation: 0, failures: 0, status: 'untested',
  cooldownUntil: 0, lastUsedAt: null, lastFailureCode: null, probeOwner: null});

/** Credential/account health is durable independently of configuration and local usage totals. */
export class KeyHealthStore {
  private readonly keys = new Map<string, HealthState>();
  private readonly accounts = new Map<string, HealthState>();
  private readonly leases = new Map<string, KeyLease>();
  private readonly owners = new Map<string, Pick<KeyContext, 'providerId' | 'quotaGroup'>>();
  private readonly persistence: KeyHealthPersistence | null;
  private initialized: boolean;
  private failure: RocDomainError | null = null;

  constructor(private readonly now: () => number = Date.now, configDir?: string) {
    this.persistence = configDir === undefined ? null : new KeyHealthPersistence(configDir);
    this.initialized = this.persistence === null;
  }

  initialize(config: SearchConfig): void {
    if (this.failure !== null) throw this.failure;
    if (this.persistence === null || this.initialized) return;
    try {
      const parsed = searchConfigSchema.safeParse(config);
      if (!parsed.success) throw healthStorageError('search_health_config_invalid');
      const entries = searchProviderIds.flatMap(providerId => parsed.data.providers[providerId].credentials
        .map(credential => [credential.id, {providerId, quotaGroup: parsed.data.providers[providerId].quotaGroup}] as const));
      const ownership = new Map(entries);
      if (ownership.size !== entries.length) throw healthStorageError('search_health_ownership_invalid');
      const stored = this.persistence.load();
      for (const providerId of searchProviderIds) {
        const account = stored?.accounts.find(entry => entry.providerId === providerId);
        const quotaGroup = parsed.data.providers[providerId].quotaGroup;
        if (quotaGroup !== `${providerId}:default` || (account && account.quotaGroup !== quotaGroup)) {
          throw healthStorageError('search_health_ownership_invalid');
        }
        this.accounts.set(`${providerId}:${quotaGroup}`, account ? fromPersisted(account.state) : initialState());
      }
      for (const key of stored?.credentials ?? []) {
        const owner = ownership.get(key.credentialId);
        if (owner === undefined) continue; // Deleted credentials cannot be scheduled; clear their historical state.
        if (owner.providerId !== key.providerId || owner.quotaGroup !== key.quotaGroup) {
          throw healthStorageError('search_health_ownership_invalid');
        }
        this.owners.set(key.credentialId, owner);
        this.keys.set(key.credentialId, fromPersisted(key.state));
      }
      for (const [id, owner] of ownership) {
        this.owners.set(id, owner);
        if (!this.keys.has(id)) this.keys.set(id, initialState());
      }
      this.initialized = true;
      this.persist();
    } catch (error) {
      this.failure = healthStorageError(isHealthError(error) ? error.code : 'search_health_corrupt');
      throw this.failure;
    }
  }

  /** Synchronous mutations already commit; the dispatch boundary also verifies ownership of the file. */
  async flush(): Promise<void> {
    this.requireReady();
    try { this.persistence?.verify(); } catch {
      this.failure = healthStorageError('search_health_changed');
      throw this.failure;
    }
  }

  acquire(context: KeyContext): KeyLease | null {
    return this.acquireLease(context, false);
  }

  /** A manual test may recheck invalid credentials, but never bypass a rate or account limit. */
  acquireTest(context: KeyContext): KeyLease | null {
    return this.acquireLease(context, true);
  }

  /** A retry waits out existing limits; it cannot reset a circuit or authorize a quota probe. */
  retryDelay(context: KeyContext): number | null {
    this.requireReady();
    const states = [this.account(context), ...(context.credentialId === null ? [] : [this.key(context.credentialId)])];
    let delay = 0;
    for (const state of states) {
      if (state.status === 'invalid' || state.status === 'blocked' || state.status === 'quota_exhausted' ||
          state.probeOwner !== null || !Number.isFinite(state.cooldownUntil)) return null;
      if (state.status === 'cooldown') delay = Math.max(delay, state.cooldownUntil - this.now());
    }
    return delay;
  }

  /** User-confirmed upstream recovery grants exactly one probe, without resetting local usage. */
  acquireAccountProbe(context: KeyContext): KeyLease | null {
    this.requireReady();
    const account = this.account(context);
    if (account.status !== 'quota_exhausted') return this.acquireLease(context, true);
    if (account.probeOwner !== null || (Number.isFinite(account.cooldownUntil) && account.cooldownUntil > this.now())) return null;
    return this.acquireLease(context, true, true);
  }

  private acquireLease(context: KeyContext, testing: boolean, accountProbe = false): KeyLease | null {
    this.requireReady();
    this.bindOwner(context);
    const account = this.account(context);
    const key = context.credentialId === null ? null : this.key(context.credentialId);
    const explicitKeyProbe = testing && key !== null && (key.status === 'invalid' || key.status === 'blocked');
    if ((!accountProbe && !this.canAcquire(account)) || (key !== null && (explicitKeyProbe ? key.probeOwner !== null : !this.canAcquire(key)))) return null;
    const lease: KeyLease = Object.freeze({...context, id: randomUUID(),
      accountGeneration: account.generation, keyGeneration: key?.generation ?? 0, accountProbe});
    this.leases.set(lease.id, lease);
    if (account.status === 'cooldown' || accountProbe) account.probeOwner = lease.id;
    if (key?.status === 'cooldown' || explicitKeyProbe) key!.probeOwner = lease.id;
    const timestamp = new Date(this.now()).toISOString();
    account.lastUsedAt = timestamp;
    if (key !== null) key.lastUsedAt = timestamp;
    this.persist();
    return lease;
  }

  recordSuccess(lease: KeyLease): void {
    if (!this.consume(lease)) return;
    const account = this.account(lease);
    const key = lease.credentialId === null ? null : this.key(lease.credentialId);
    // A late successful request cannot undo a newer authentication or account failure.
    if (account.generation === lease.accountGeneration) this.markHealthy(account);
    if (key !== null && key.generation === lease.keyGeneration) this.markHealthy(key);
    this.releaseProbe(lease);
    this.persist();
  }

  recordFailure(lease: KeyLease, error: SearchProviderError): void {
    if (!this.consume(lease)) return;
    const account = this.account(lease);
    const key = lease.credentialId === null ? null : this.key(lease.credentialId);
    const preserveQuota = account.status === 'quota_exhausted' && error.kind !== 'account_quota_exhausted';
    if (error.kind === 'invalid_key' || error.kind === 'provider_forbidden') {
      if (key !== null || !preserveQuota) {
        this.markFailure(key ?? account, error.kind, error.kind === 'invalid_key' ? 'invalid' : 'blocked');
      }
    } else if (error.kind === 'key_rate_limited' && key !== null) {
      this.cooldown(key, error);
    } else if (preserveQuota) {
      // An unsuccessful manual probe never authorizes ordinary requests to resume.
      account.generation++;
      account.failures++;
      if (error.retryAfterMs !== null) account.cooldownUntil = Math.max(account.cooldownUntil, this.deadline(error.retryAfterMs));
    } else if (error.kind === 'account_rate_limited' || error.kind === 'key_rate_limited') {
      this.cooldown(account, error);
    } else if (error.kind === 'account_quota_exhausted') {
      this.markFailure(account, error.kind, 'quota_exhausted');
      // Only an explicit upstream reset may make exhausted quota probeable again.
      account.cooldownUntil = error.retryAfterMs === null ? Number.POSITIVE_INFINITY : this.deadline(error.retryAfterMs);
    } else if (error.kind === 'network_timeout' || error.kind === 'provider_unavailable') {
      account.generation++;
      account.failures++;
      account.lastFailureCode = error.kind;
      if (account.failures >= 3 || error.retryAfterMs !== null) {
        account.status = 'cooldown';
        account.cooldownUntil = Math.max(account.cooldownUntil, this.deadline(Math.max(60_000, error.retryAfterMs ?? 0)));
      }
    }
    this.releaseProbe(lease);
    this.persist();
  }

  /** Abort/cancellation releases a probe without modifying authentication, cooldown or failure counts. */
  cancel(lease: KeyLease): void {
    if (!this.consume(lease)) return;
    this.releaseProbe(lease);
    this.persist();
  }

  resetCredential(credentialId: string): void {
    this.requireReady();
    const state = this.key(credentialId);
    this.keys.set(credentialId, {...initialState(), generation: state.generation + 1});
    this.persist();
  }

  credentialSnapshot(context: KeyContext, enabled = true): CredentialRuntime {
    this.requireReady();
    this.bindOwner(context);
    if (context.credentialId === null) throw new Error('Credential snapshot requires a credential ID.');
    const key = this.key(context.credentialId);
    const account = this.account(context);
    const keyUnavailable = key.status === 'invalid' || key.status === 'blocked' || key.status === 'cooldown';
    const accountUnavailable = account.status === 'quota_exhausted' || account.status === 'cooldown' ||
      account.status === 'invalid' || account.status === 'blocked';
    const effective = keyUnavailable ? key : accountUnavailable ? account : key;
    return {credentialId: context.credentialId, status: enabled ? effective.status : 'disabled',
      lastUsedAt: key.lastUsedAt, lastFailureCode: key.lastFailureCode ?? account.lastFailureCode,
      cooldownUntil: Number.isFinite(effective.cooldownUntil) && effective.cooldownUntil > 0
        ? new Date(effective.cooldownUntil).toISOString() : null};
  }

  providerSnapshot(providerId: SearchProviderId, config: SearchProviderConfig): ProviderRuntime {
    this.requireReady();
    const state = this.account({providerId, quotaGroup: config.quotaGroup});
    return {providerId, health: !config.enabled ? 'disabled' : state.status === 'quota_exhausted'
      ? 'quota_exhausted' : state.status === 'cooldown' ? 'cooldown' :
        state.failures > 0 || state.status === 'invalid' || state.status === 'blocked' ? 'degraded' : 'healthy',
    credentials: config.credentials.map(credential => this.credentialSnapshot({providerId,
      quotaGroup: config.quotaGroup, credentialId: credential.id}, config.enabled && credential.enabled))};
  }

  private canAcquire(state: HealthState): boolean {
    if (state.status === 'invalid' || state.status === 'blocked') return false;
    if (state.status === 'quota_exhausted') {
      if (state.cooldownUntil > this.now()) return false;
      state.status = 'cooldown';
    }
    return state.status !== 'cooldown' || (state.cooldownUntil <= this.now() && state.probeOwner === null);
  }

  private consume(lease: KeyLease): boolean {
    this.requireReady();
    if (this.leases.get(lease.id) !== lease) return false;
    this.leases.delete(lease.id);
    return true;
  }

  private releaseProbe(lease: KeyLease): void {
    const account = this.account(lease);
    const key = lease.credentialId === null ? null : this.key(lease.credentialId);
    if (account.probeOwner === lease.id) account.probeOwner = null;
    if (key?.probeOwner === lease.id) key.probeOwner = null;
  }

  private markHealthy(state: HealthState): void {
    state.failures = 0;
    state.status = 'healthy';
    state.cooldownUntil = 0;
    state.lastFailureCode = null;
  }

  private markFailure(state: HealthState, kind: ProviderErrorKind, status: HealthState['status']): void {
    state.generation++;
    state.failures++;
    state.lastFailureCode = kind;
    state.status = status;
    if (status !== 'cooldown' && status !== 'quota_exhausted') state.cooldownUntil = 0;
  }

  private cooldown(state: HealthState, error: SearchProviderError): void {
    this.markFailure(state, error.kind, 'cooldown');
    const backoff = Math.min(60_000, 1000 * 2 ** Math.min(state.failures - 1, 6));
    state.cooldownUntil = Math.max(state.cooldownUntil, this.deadline(error.retryAfterMs ?? backoff));
  }

  private key(id: string): HealthState {
    let state = this.keys.get(id);
    if (state === undefined) { state = initialState(); this.keys.set(id, state); }
    return state;
  }

  private account(context: Pick<KeyContext, 'providerId' | 'quotaGroup'>): HealthState {
    if (!searchProviderIdSchema.safeParse(context.providerId).success || context.quotaGroup !== `${context.providerId}:default`) {
      throw healthStorageError('search_health_ownership_invalid');
    }
    const id = `${context.providerId}:${context.quotaGroup}`;
    let state = this.accounts.get(id);
    if (state === undefined) { state = initialState(); this.accounts.set(id, state); }
    return state;
  }

  private bindOwner(context: KeyContext): void {
    this.account(context);
    if (context.credentialId === null) return;
    if (!z.uuid().safeParse(context.credentialId).success) throw healthStorageError('search_health_ownership_invalid');
    const owner = this.owners.get(context.credentialId);
    if (owner && (owner.providerId !== context.providerId || owner.quotaGroup !== context.quotaGroup)) {
      throw healthStorageError('search_health_ownership_invalid');
    }
    this.owners.set(context.credentialId, {providerId: context.providerId, quotaGroup: context.quotaGroup});
  }

  private requireReady(): void {
    if (this.failure !== null) throw this.failure;
    if (!this.initialized) throw healthStorageError('search_health_not_initialized');
  }

  private persist(): void {
    this.requireReady();
    if (this.persistence === null) return;
    try {
      this.persistence.write({schemaVersion: 1,
        accounts: searchProviderIds.map(providerId => ({providerId, quotaGroup: `${providerId}:default`,
          state: toPersisted(this.account({providerId, quotaGroup: `${providerId}:default`}))})),
        credentials: [...this.owners].map(([credentialId, owner]) => ({...owner, credentialId,
          state: toPersisted(this.key(credentialId))}))});
    } catch (error) {
      this.failure = healthStorageError(isHealthError(error) ? error.code : 'search_health_write_failed');
      throw this.failure;
    }
  }

  private deadline(milliseconds: number): number {
    const deadline = this.now() + milliseconds;
    // An unrepresentable Retry-After remains indefinitely blocked rather than being shortened.
    return Number.isFinite(deadline) && deadline <= 253_402_300_799_999 ? deadline : Number.POSITIVE_INFINITY;
  }
}

function toPersisted(state: HealthState): PersistedHealthState {
  return {generation: state.generation, failures: state.failures, status: state.status,
    cooldownUntil: Number.isFinite(state.cooldownUntil) && state.cooldownUntil > 0 ? new Date(state.cooldownUntil).toISOString() : null,
    lastUsedAt: state.lastUsedAt, lastFailureCode: state.lastFailureCode};
}
function fromPersisted(state: PersistedHealthState): HealthState {
  return {...state, probeOwner: null, cooldownUntil: state.cooldownUntil !== null ? Date.parse(state.cooldownUntil) :
    state.status === 'quota_exhausted' || state.status === 'cooldown' ? Number.POSITIVE_INFINITY : 0};
}
function isHealthError(error: unknown): error is RocDomainError {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('search_health_');
}
