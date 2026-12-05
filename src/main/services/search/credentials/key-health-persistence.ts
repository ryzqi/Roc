import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { searchProviderIds, searchProviderIdSchema } from '../../../../shared/search';
import { RocDomainError } from '../../errors';
import { providerErrorKinds } from '../errors/provider-errors';

const stateSchema = z.object({
  generation: z.number().int().nonnegative(), failures: z.number().int().nonnegative(),
  status: z.enum(['untested', 'healthy', 'invalid', 'blocked', 'cooldown', 'quota_exhausted']),
  cooldownUntil: z.iso.datetime().nullable(), lastUsedAt: z.iso.datetime().nullable(),
  lastFailureCode: z.enum(providerErrorKinds).nullable()
}).strict().superRefine((state, context) => {
  const transient = state.lastFailureCode === 'network_timeout' || state.lastFailureCode === 'provider_unavailable';
  if ((state.status === 'invalid' && state.lastFailureCode !== 'invalid_key') ||
      (state.status === 'blocked' && state.lastFailureCode !== 'provider_forbidden') ||
      (state.status === 'quota_exhausted' && state.lastFailureCode !== 'account_quota_exhausted') ||
      (state.status === 'cooldown' && !transient && state.lastFailureCode !== 'key_rate_limited' &&
        state.lastFailureCode !== 'account_rate_limited' && state.lastFailureCode !== 'account_quota_exhausted') ||
      (state.status !== 'cooldown' && state.status !== 'quota_exhausted' && state.cooldownUntil !== null) ||
      ((state.status === 'healthy' || state.status === 'untested') &&
        !(state.failures === 0 && state.lastFailureCode === null) && !transient) ||
      (state.failures === 0 && state.lastFailureCode !== null) ||
      (state.failures > 0 && state.lastFailureCode === null) || state.failures > state.generation) {
    context.addIssue({code: 'custom', message: 'Inconsistent health state.'});
  }
});
const ownershipSchema = z.object({providerId: searchProviderIdSchema,
  quotaGroup: z.string().regex(/^[a-z_]+:default$/), state: stateSchema}).strict();
export const persistedKeyHealthSchema = z.object({schemaVersion: z.literal(1),
  accounts: z.array(ownershipSchema).length(searchProviderIds.length),
  credentials: z.array(ownershipSchema.extend({credentialId: z.uuid()}).strict()).max(384)
}).strict().superRefine((value, context) => {
  if (new Set(value.accounts.map(account => account.providerId)).size !== searchProviderIds.length ||
      new Set(value.credentials.map(key => key.credentialId)).size !== value.credentials.length) {
    context.addIssue({code: 'custom', message: 'Duplicate health ownership.'});
  }
  for (const entry of [...value.accounts, ...value.credentials]) {
    if (entry.quotaGroup !== `${entry.providerId}:default`) {
      context.addIssue({code: 'custom', message: 'Invalid health ownership.'});
    }
  }
  for (const key of value.credentials) {
    if (key.state.status === 'quota_exhausted') {
      context.addIssue({code: 'custom', message: 'Quota exhaustion must belong to the account.'});
    }
  }
});
export type PersistedKeyHealth = z.infer<typeof persistedKeyHealthSchema>;
export type PersistedHealthState = z.infer<typeof stateSchema>;

/** One owner; compare the last loaded bytes before replacement so damage is never overwritten. */
export class KeyHealthPersistence {
  private readonly path: string;
  private expectedBytes: string | null = null;

  constructor(private readonly configDir: string) { this.path = join(configDir, 'search-health.json'); }

  load(): PersistedKeyHealth | null {
    if (!existsSync(this.path)) return null;
    try {
      const bytes = readFileSync(this.path, 'utf8');
      const parsed = persistedKeyHealthSchema.safeParse(JSON.parse(bytes));
      if (parsed.success) { this.expectedBytes = bytes; return parsed.data; }
    } catch { /* Never echo document contents or parser errors. */ }
    throw healthStorageError('search_health_corrupt');
  }

  verify(): void {
    try {
      if (this.expectedBytes === null ? !existsSync(this.path) : readFileSync(this.path, 'utf8') === this.expectedBytes) return;
    } catch { /* Fail closed if the loaded document disappears or becomes unreadable. */ }
    throw healthStorageError('search_health_changed');
  }

  write(value: PersistedKeyHealth): void {
    const parsed = persistedKeyHealthSchema.safeParse(value);
    if (!parsed.success) throw healthStorageError('search_health_invalid');
    this.verify();
    const bytes = `${JSON.stringify(parsed.data)}\n`;
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      mkdirSync(this.configDir, {recursive: true});
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, bytes, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, this.path);
      this.expectedBytes = bytes;
    } catch {
      throw healthStorageError('search_health_write_failed');
    } finally {
      try { if (descriptor !== undefined) closeSync(descriptor); } catch { /* Preserve the sanitized storage failure. */ }
      try { rmSync(temporary, {force: true}); } catch { /* Temporary names contain no user-controlled data. */ }
    }
  }
}

export function healthStorageError(code: string): RocDomainError {
  return new RocDomainError({code, message: '搜索健康状态无法安全读取或保存，已暂停搜索调用。',
    category: 'validation', retryable: false});
}
