import type { SecretService } from '../../secret-service';

/** Main-process-only encrypted storage. Metadata and plaintext never share a persisted document. */
export interface CredentialVault {
  set(credentialId: string, plaintext: string): Promise<void>;
  get(credentialId: string): Promise<string>;
  clear(credentialId: string): Promise<void>;
  has(credentialId: string): boolean;
  cleanupOrphans(activeIds: readonly string[]): Promise<void>;
}

export class SearchCredentialVault implements CredentialVault {
  constructor(private readonly secrets: SecretService) {}

  async set(credentialId: string, plaintext: string): Promise<void> {
    await this.secrets.setCredential(credentialId, plaintext);
  }

  async get(credentialId: string): Promise<string> {
    return await this.secrets.getCredential(credentialId);
  }

  async clear(credentialId: string): Promise<void> {
    this.secrets.clearCredential(credentialId);
  }

  has(credentialId: string): boolean {
    return this.secrets.hasCredential(credentialId);
  }

  async cleanupOrphans(activeIds: readonly string[]): Promise<void> {
    this.secrets.cleanupSearchCredentialOrphans(activeIds);
  }
}
