import type { z } from 'zod';
import { searchProviderIds, type SearchProviderId, type SearchSettingsSaveRequest,
  type searchCredentialTestResultSchema } from '../../../shared/search';
import type { RocPaths } from '../paths';
import type { SecretService } from '../secret-service';
import { getProviderMetadata } from './catalog/provider-catalog';
import { SearchConfigService } from './config/search-config-service';
import { SearchCredentialService } from './credentials/credential-service';
import { SearchCredentialVault } from './credentials/credential-vault';
import { KeyHealthStore } from './credentials/key-health-store';
import { ProviderKeyScheduler } from './credentials/key-scheduler';
import { QuotaManager } from './quota/quota-manager';

type TestResult = z.infer<typeof searchCredentialTestResultSchema>;
export type ProviderTester = (credentialId: string | null, signal: AbortSignal) => Promise<TestResult>;

/** Main-process owner of search configuration, credentials and shared reliability state. */
export class SearchPlatform {
  readonly config: SearchConfigService;
  readonly credentials: SearchCredentialService;
  readonly health = new KeyHealthStore();
  readonly scheduler = new ProviderKeyScheduler(this.health);
  readonly quota: QuotaManager;
  private readonly testers = new Map<SearchProviderId, ProviderTester>();

  constructor(paths: Pick<RocPaths, 'configDir'>, secrets: SecretService) {
    this.config = new SearchConfigService(paths);
    this.credentials = new SearchCredentialService(this.config, new SearchCredentialVault(secrets));
    this.quota = new QuotaManager(paths.configDir);
  }

  async initialize(): Promise<void> {
    await this.credentials.initialize();
    await this.quota.initialize();
  }

  async saveSettings(input: SearchSettingsSaveRequest) {
    await this.config.saveSettings(input);
    return this.credentials.snapshot();
  }

  async status() {
    const config = await this.config.get();
    return {providers: searchProviderIds.map(id => this.health.providerSnapshot(id, config.providers[id]))};
  }

  async usage() {
    const config = await this.config.get();
    return {providers: searchProviderIds.map(id => {
      const provider = config.providers[id];
      return this.quota.snapshot(id, provider.quotaGroup, provider.budget);
    })};
  }

  registerTester(providerId: SearchProviderId, tester: ProviderTester): void {
    this.testers.set(providerId, tester);
  }

  async test(providerId: SearchProviderId, credentialId: string | null): Promise<TestResult> {
    const tester = this.testers.get(providerId);
    if (!tester) return {ok: false, code: 'search_test_unavailable', message: '此服务暂不支持连接测试。',
      estimatedUsage: 0, unit: getProviderMetadata(providerId).credentialTest.unit};
    return tester(credentialId, AbortSignal.timeout(20_000));
  }
}
