import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  searchCredentialAddRequestSchema, searchCredentialEnableRequestSchema, searchCredentialRenameRequestSchema,
  searchCredentialRequestSchema, searchCredentialPriorityRequestSchema, type SearchCredentialConfig, type SearchProviderId, type SearchSettingsSnapshot
} from '../../../../shared/search';
import { RocDomainError, logWarn } from '../../errors';
import { getProviderMetadata, providerCatalog } from '../catalog/provider-catalog';
import type { SearchConfigService } from '../config/search-config-service';
import { toPublicSearchConfig } from '../config/search-config-schema';
import type { CredentialVault } from './credential-vault';

/** Credential metadata and ciphertext share one mutation owner; plaintext never leaves main. */
export class SearchCredentialService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly config: SearchConfigService, private readonly vault: CredentialVault) {}

  async initialize(): Promise<void> {
    await this.serialize(async () => {
      await this.config.initialize();
      const config = await this.config.get();
      await this.vault.cleanupOrphans(Object.values(config.providers).flatMap(provider =>
        provider.credentials.map(credential => credential.secretRef)));
    });
  }

  async snapshot(): Promise<SearchSettingsSnapshot> {
    return {config: toPublicSearchConfig(await this.config.get()), catalog: structuredClone([...providerCatalog])};
  }

  async add(input: z.infer<typeof searchCredentialAddRequestSchema>) {
    const request = requireRequest(searchCredentialAddRequestSchema, input);
    return this.serialize(async () => {
      const metadata = getProviderMetadata(request.providerId);
      if (metadata.maxActiveKeys === 0) throw credentialError('search_credential_not_supported', '此服务不使用 API Key。');
      const id = randomUUID();
      const secretRef = `search_${request.providerId}_${id}`;
      let credential: SearchCredentialConfig | undefined;
      try {
        await this.config.update(async config => {
          const provider = config.providers[request.providerId];
          if (provider.credentials.length >= 32) throw credentialError('search_credential_limit', '此服务已达到凭据数量上限。');
          credential = {id, secretRef, label: request.label,
            enabled: provider.credentials.filter(key => key.enabled).length < metadata.maxActiveKeys,
            priority: provider.credentials.length, masked: maskCredential(request.plaintext), createdAt: new Date().toISOString()};
          await this.vault.set(secretRef, request.plaintext);
          provider.credentials.push(credential);
          return config;
        });
      } catch (error) {
        await this.vault.clear(secretRef).catch(() => logWarn('Search credential rollback failed.', {
          service: 'search', metadata: {providerId: request.providerId, credentialId: id, code: 'search_credential_cleanup_failed'}
        }));
        throw error;
      }
      return {saved: true as const, credential: publicCredential(credential!)};
    });
  }

  async remove(input: z.infer<typeof searchCredentialRequestSchema>) {
    const request = requireRequest(searchCredentialRequestSchema, input);
    return this.serialize(async () => {
      let secretRef = '';
      await this.config.update(config => {
        const provider = config.providers[request.providerId];
        const credential = requireCredential(provider.credentials, request.credentialId);
        secretRef = credential.secretRef;
        provider.credentials = provider.credentials.filter(key => key.id !== credential.id);
        return config;
      });
      // Remove the durable reference first. A crash leaves only a recoverable orphan.
      await this.vault.clear(secretRef);
      return {removed: true as const};
    });
  }

  async enable(input: z.infer<typeof searchCredentialEnableRequestSchema>) {
    const request = requireRequest(searchCredentialEnableRequestSchema, input);
    return this.modify(request.providerId, request.credentialId, credentials => {
      const target = requireCredential(credentials, request.credentialId);
      if (request.enabled && credentials.filter(key => key.enabled && key.id !== target.id).length >=
        getProviderMetadata(request.providerId).maxActiveKeys) {
        throw credentialError('search_active_key_limit', '此服务只允许一个有效 Key，请先停用旧 Key。');
      }
      target.enabled = request.enabled;
    });
  }

  async rename(input: z.infer<typeof searchCredentialRenameRequestSchema>) {
    const request = requireRequest(searchCredentialRenameRequestSchema, input);
    return this.modify(request.providerId, request.credentialId, credentials => {
      requireCredential(credentials, request.credentialId).label = request.label;
    });
  }

  async prioritize(input: z.infer<typeof searchCredentialPriorityRequestSchema>) {
    const request = requireRequest(searchCredentialPriorityRequestSchema, input);
    return this.modify(request.providerId, request.credentialId, credentials => {
      requireCredential(credentials, request.credentialId).priority = request.priority;
    });
  }

  /** Runtime-only: caller receives plaintext transiently, never through IPC. */
  async read(providerId: SearchProviderId, credentialId: string): Promise<string> {
    const config = await this.config.get();
    const credential = requireCredential(config.providers[providerId].credentials, credentialId);
    if (!credential.enabled) throw credentialError('search_credential_disabled', '搜索凭据已停用。');
    return this.vault.get(credential.secretRef);
  }

  /** Explicit user-requested connection test may inspect a disabled replacement, without enabling it. */
  async readForTest(providerId: SearchProviderId, credentialId: string): Promise<string> {
    const config = await this.config.get();
    const credential = requireCredential(config.providers[providerId].credentials, credentialId);
    return this.vault.get(credential.secretRef);
  }

  private async modify(providerId: SearchProviderId, credentialId: string, apply: (credentials: SearchCredentialConfig[]) => void) {
    return this.serialize(async () => {
      const updated = await this.config.update(config => { apply(config.providers[providerId].credentials); return config; });
      return {saved: true as const, credential: publicCredential(requireCredential(updated.providers[providerId].credentials, credentialId))};
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function requireRequest<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw credentialError('search_credential_request_invalid', '搜索凭据参数无效。');
  return parsed.data;
}
function requireCredential(credentials: SearchCredentialConfig[], id: string): SearchCredentialConfig {
  const credential = credentials.find(key => key.id === id);
  if (!credential) throw credentialError('search_credential_missing', '搜索凭据不存在。');
  return credential;
}
function publicCredential({secretRef: _secretRef, ...credential}: SearchCredentialConfig) { return credential; }
function maskCredential(value: string): string { return value.length >= 8 ? `••••${value.slice(-4)}` : '••••'; }
function credentialError(code: string, message: string): RocDomainError {
  return new RocDomainError({code, message, category: 'validation', retryable: false});
}
