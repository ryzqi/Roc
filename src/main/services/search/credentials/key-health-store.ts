import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { SearchProviderConfig, SearchProviderId, searchCredentialRuntimeSchema,
  searchProviderRuntimeSchema } from '../../../../shared/search';
import { SearchProviderError, type ProviderErrorKind } from '../errors/provider-errors';

export type KeyContext = {providerId: SearchProviderId; quotaGroup: string; credentialId: string | null};
export type KeyLease = Readonly<KeyContext & {id: string; keyGeneration: number; accountGeneration: number}>;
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

/** In-memory health never changes credential configuration or the durable account budget. */
export class KeyHealthStore {
  private readonly keys = new Map<string, HealthState>();
  private readonly accounts = new Map<string, HealthState>();
  private readonly leases = new Map<string, KeyLease>();

  constructor(private readonly now: () => number = Date.now) {}

  acquire(context: KeyContext): KeyLease | null {
    return this.acquireLease(context, false);
  }

  /** A manual test may recheck invalid credentials, but never bypass a rate or account limit. */
  acquireTest(context: KeyContext): KeyLease | null {
    return this.acquireLease(context, true);
  }

  private acquireLease(context: KeyContext, testing: boolean): KeyLease | null {
    const account = this.account(context);
    const key = context.credentialId === null ? null : this.key(context.credentialId);
    const explicitKeyProbe = testing && key !== null && (key.status === 'invalid' || key.status === 'blocked');
    if (!this.canAcquire(account) || (key !== null && (explicitKeyProbe ? key.probeOwner !== null : !this.canAcquire(key)))) return null;
    const lease: KeyLease = Object.freeze({...context, id: randomUUID(),
      accountGeneration: account.generation, keyGeneration: key?.generation ?? 0});
    this.leases.set(lease.id, lease);
    if (account.status === 'cooldown') account.probeOwner = lease.id;
    if (key?.status === 'cooldown' || explicitKeyProbe) key!.probeOwner = lease.id;
    const timestamp = new Date(this.now()).toISOString();
    account.lastUsedAt = timestamp;
    if (key !== null) key.lastUsedAt = timestamp;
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
  }

  recordFailure(lease: KeyLease, error: SearchProviderError): void {
    if (!this.consume(lease)) return;
    const account = this.account(lease);
    const key = lease.credentialId === null ? null : this.key(lease.credentialId);
    if (error.kind === 'invalid_key' || error.kind === 'provider_forbidden') {
      this.markFailure(key ?? account, error.kind, error.kind === 'invalid_key' ? 'invalid' : 'blocked');
    } else if (error.kind === 'key_rate_limited' && key !== null) {
      this.cooldown(key, error);
    } else if (error.kind === 'account_rate_limited' || error.kind === 'key_rate_limited') {
      this.cooldown(account, error);
    } else if (error.kind === 'account_quota_exhausted') {
      this.markFailure(account, error.kind, 'quota_exhausted');
      // Only an explicit upstream reset may make exhausted quota probeable again.
      account.cooldownUntil = error.retryAfterMs === null ? Number.POSITIVE_INFINITY : this.now() + error.retryAfterMs;
    } else if (error.kind === 'network_timeout' || error.kind === 'provider_unavailable') {
      account.generation++;
      account.failures++;
      account.lastFailureCode = error.kind;
      if (account.failures >= 3 || error.retryAfterMs !== null) {
        account.status = 'cooldown';
        account.cooldownUntil = Math.max(account.cooldownUntil, this.now() + Math.max(60_000, error.retryAfterMs ?? 0));
      }
    }
    this.releaseProbe(lease);
  }

  /** Abort/cancellation releases a probe without modifying authentication, cooldown or failure counts. */
  cancel(lease: KeyLease): void {
    if (!this.consume(lease)) return;
    this.releaseProbe(lease);
  }

  resetCredential(credentialId: string): void {
    const state = this.key(credentialId);
    this.keys.set(credentialId, {...initialState(), generation: state.generation + 1});
  }

  credentialSnapshot(context: KeyContext, enabled = true): CredentialRuntime {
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
  }

  private cooldown(state: HealthState, error: SearchProviderError): void {
    this.markFailure(state, error.kind, 'cooldown');
    const backoff = Math.min(60_000, 1000 * 2 ** Math.min(state.failures - 1, 6));
    state.cooldownUntil = Math.max(state.cooldownUntil, this.now() + (error.retryAfterMs ?? backoff));
  }

  private key(id: string): HealthState {
    let state = this.keys.get(id);
    if (state === undefined) { state = initialState(); this.keys.set(id, state); }
    return state;
  }

  private account(context: Pick<KeyContext, 'providerId' | 'quotaGroup'>): HealthState {
    const id = `${context.providerId}:${context.quotaGroup}`;
    let state = this.accounts.get(id);
    if (state === undefined) { state = initialState(); this.accounts.set(id, state); }
    return state;
  }
}
