import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ProviderSecretStatus } from '../../shared/types';
import type { SafeStorageBackend, SafeStorageDecryptResult } from '../infrastructure/safe-storage-backend';
import { logWarn, RocDomainError } from './errors';
import type { RocPaths } from './paths';

const providerIdPattern = /^[A-Za-z0-9_-]+$/;
const searchCredentialIdPattern = /^search_[a-z][a-z0-9_-]{0,63}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type SecretKind = 'provider' | 'search';

export class SecretService {
  private readonly revisions = new Map<string, number>();

  constructor(
    private readonly paths: RocPaths,
    private readonly backend: SafeStorageBackend
  ) {}

  async setProviderSecret(providerId: string, plaintext: string): Promise<void> {
    const id = this.requireProviderId(providerId);
    await this.setSecret(this.secretPath(id), plaintext, 'provider');
  }

  async getProviderSecret(providerId: string): Promise<string> {
    const id = this.requireProviderId(providerId);
    return await this.getSecret(id, this.secretPath(id), 'provider');
  }

  async setCredential(credentialId: string, plaintext: string): Promise<void> {
    const id = this.requireSearchCredentialId(credentialId);
    await this.setSecret(this.searchSecretPath(id), plaintext, 'search');
  }

  async getCredential(credentialId: string): Promise<string> {
    const id = this.requireSearchCredentialId(credentialId);
    return await this.getSecret(id, this.searchSecretPath(id), 'search');
  }

  clearCredential(credentialId: string): void {
    const id = this.requireSearchCredentialId(credentialId);
    this.clearSecret(this.searchSecretPath(id));
  }

  hasCredential(credentialId: string): boolean {
    return searchCredentialIdPattern.test(credentialId) && existsSync(this.searchSecretPath(credentialId));
  }

  /** Call only after the complete persisted search configuration has passed validation. */
  cleanupSearchCredentialOrphans(activeIds: readonly string[]): void {
    const active = new Set(activeIds.map(id => this.requireSearchCredentialId(id)));
    const directory = join(this.paths.secretsDir, 'search');
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
      const id = entry.name.slice(0, -4);
      if (searchCredentialIdPattern.test(id) && !active.has(id)) this.clearCredential(id);
    }
  }

  private async setSecret(target: string, plaintext: string, kind: SecretKind): Promise<void> {
    if (plaintext.length === 0) {
      throw new RocDomainError({
        code: `${kind}_secret_empty`,
        message: kind === 'provider' ? 'Provider 凭据不能为空。' : '搜索凭据不能为空。',
        category: 'validation',
        retryable: false,
        userAction: '请输入有效的 API Key 后再保存。'
      });
    }
    const revision = this.nextRevision(target);
    await this.requireEncryptionAvailable('保存');
    const temporary = `${target}.${randomUUID()}.writing`;
    const superseded = new RocDomainError({
      code: `${kind}_secret_write_superseded`, message: '凭据在保存期间已被修改或删除。',
      category: 'validation', retryable: false
    });
    try {
      const encrypted = await this.backend.encryptString(plaintext);
      // Clearing or replacing a secret while encryption is in flight owns the new state.
      if (this.revisions.get(target) !== revision) {
        throw superseded;
      }
      if (kind === 'search') mkdirSync(join(this.paths.secretsDir, 'search'), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, target);
    } catch (error) {
      rmSync(temporary, { force: true });
      if (error === superseded) throw error;
      // Backend exception text may contain the input. Never attach it as a cause or log it.
      throw new RocDomainError({
        code: `${kind}_secret_write_failed`, message: '凭据加密保存失败，原有凭据未被修改。',
        category: 'degraded', retryable: false,
        userAction: '请检查本机加密存储和数据目录后重试。'
      });
    }
  }

  private async getSecret(id: string, target: string, kind: SecretKind): Promise<string> {
    if (!existsSync(target)) {
      throw new RocDomainError({
        code: `${kind}_credential_unavailable`,
        message: kind === 'provider' ? 'Provider 凭据未存储。' : '搜索凭据未存储。',
        category: 'validation',
        retryable: false,
        userAction: '请在设置页为该 Provider 录入 API Key 后再发起调用。'
      });
    }
    await this.requireEncryptionAvailable('读取');
    let encrypted: Buffer;
    let decrypted: SafeStorageDecryptResult;
    try {
      encrypted = readFileSync(target);
      decrypted = await this.backend.decryptString(encrypted);
    } catch {
      throw new RocDomainError({
        code: `${kind}_credential_unavailable`,
        message: kind === 'provider' ? 'Provider 凭据无法解密，请重新录入。' : '搜索凭据无法解密，请重新录入。',
        category: 'validation',
        retryable: false,
        userAction: '请在设置页清除并重新录入该 Provider 的 API Key。'
      });
    }
    if (decrypted.shouldReEncrypt) {
      await this.rewriteWithRotatedKey(id, target, encrypted, decrypted.plaintext, kind);
    }
    return decrypted.plaintext;
  }

  /**
   * 系统密钥轮转后 `decryptStringAsync` 会要求重写密文。
   *
   * ## 为什么不是直接覆盖
   *
   * `await` 会把控制权交回事件循环：这段时间里用户可能存了一份新密钥，也可能把这条凭据
   * 删了。无条件 `writeFileSync` 会把新密钥改回旧的，或者让已删除的凭据复活。所以要在
   * 重新加密完成后确认磁盘上的密文仍是本次读到的那一份，再用「同目录临时文件 + rename」原子替换；
   * 并发读者看不到半截密文。
   *
   * 写回失败不影响本次读取（明文已到手、旧密文仍可解密），但不能无声吞掉。
   */
  private async rewriteWithRotatedKey(
    providerId: string,
    target: string,
    previous: Buffer,
    plaintext: string,
    kind: SecretKind
  ): Promise<void> {
    const temporary = `${target}.${randomUUID()}.rotating`;
    try {
      const encrypted = await this.backend.encryptString(plaintext);
      let current: Buffer;
      try {
        current = readFileSync(target);
      } catch {
        // 用户可能在解密或重新加密期间删除凭据。
        return;
      }
      if (!current.equals(previous)) return;
      // 检查与替换之间不得再 await，否则会覆盖并发保存/清除的结果。
      writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, target);
    } catch {
      rmSync(temporary, { force: true });
      logWarn('Safe-storage re-encryption rewrite failed.', {
        service: 'secret',
        metadata: { providerId, code: `${kind}_secret_re_encrypt_failed` }
      });
    }
  }

  clearProviderSecret(providerId: string): void {
    const id = this.requireProviderId(providerId);
    this.clearSecret(this.secretPath(id));
  }

  hasProviderSecret(providerId: string): boolean {
    if (!providerIdPattern.test(providerId)) {
      return false;
    }
    return existsSync(this.secretPath(providerId));
  }

  listSecretStatuses(providerIds: readonly string[]): ProviderSecretStatus[] {
    return providerIds.map((providerId) => ({
      providerId,
      stored: this.hasProviderSecret(providerId)
    }));
  }

  private secretPath(providerId: string): string {
    return join(this.paths.secretsDir, `${providerId}.bin`);
  }

  private searchSecretPath(credentialId: string): string {
    return join(this.paths.secretsDir, 'search', `${credentialId}.bin`);
  }

  private clearSecret(target: string): void {
    this.nextRevision(target);
    rmSync(target, { force: true });
  }

  private nextRevision(target: string): number {
    const revision = (this.revisions.get(target) ?? 0) + 1;
    this.revisions.set(target, revision);
    return revision;
  }

  private async requireEncryptionAvailable(action: '保存' | '读取'): Promise<void> {
    let available = false;
    try { available = await this.backend.isEncryptionAvailable(); } catch { /* Discard backend exception text. */ }
    if (!available) {
      throw new RocDomainError({
        code: 'secret_storage_unavailable',
        message: `本机加密存储不可用，无法${action}凭据。`,
        category: 'degraded', retryable: false,
        userAction: '请确认 Roc 在 Electron 主进程中运行并启用了系统密钥环。'
      });
    }
  }

  private requireSearchCredentialId(credentialId: string): string {
    if (!searchCredentialIdPattern.test(credentialId)) {
      throw new RocDomainError({
        code: 'search_credential_id_invalid', message: '搜索凭据标识无效。',
        category: 'validation', retryable: false
      });
    }
    return credentialId;
  }

  private requireProviderId(providerId: string): string {
    const trimmed = providerId.trim();
    if (trimmed.length === 0) {
      throw new RocDomainError({
        code: 'provider_id_empty',
        message: 'Provider ID 不能为空。',
        category: 'validation',
        retryable: false,
        userAction: '请提供有效的 Provider ID。'
      });
    }
    if (!providerIdPattern.test(trimmed)) {
      throw new RocDomainError({
        code: 'provider_id_invalid',
        message: 'Provider ID 含有不允许的字符。',
        category: 'validation',
        retryable: false,
        userAction: '请使用字母、数字、下划线或短横线组合的 Provider ID。'
      });
    }
    return trimmed;
  }
}
