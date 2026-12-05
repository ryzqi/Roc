import type { validatePublicTarget } from '../network/public-http-reader';
import type { WebReadResponse } from '../web-read-contract';
import type { ReadProvider } from './providers/read-contract';
import { ReadRouter } from './routing/read-router';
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
import type { SearchProvider } from './providers/provider-contract';
import type { ProviderExecutionContext } from './providers/provider-contract';
import { ProviderExecutor } from './providers/provider-executor';
import { createSearchProviderRegistry, createReadProviderRegistry } from './providers/provider-registry';
import type { SearchRequest } from '../../../shared/search-request';
import type { SearchResponse } from '../../../shared/search-result';
import { SearchRouter } from './routing/search-router';
import { SearchTelemetry } from './observability/search-telemetry';
import type { SearchEvent } from './observability/search-events';
import {AcademicProviderTransport, academicProviderIds} from './providers/academic/academic-provider-transport';

type TestResult = z.infer<typeof searchCredentialTestResultSchema>;
export type ProviderTester = (credentialId: string | null, signal: AbortSignal) => Promise<TestResult>;
export type AcademicSearch = (request: SearchRequest, context: ProviderExecutionContext) => Promise<SearchResponse>;

/** Main-process owner of search configuration, credentials and shared reliability state. */
export class SearchPlatform {
  readonly config: SearchConfigService;
  readonly credentials: SearchCredentialService;
  readonly health: KeyHealthStore;
  readonly scheduler: ProviderKeyScheduler;
  readonly quota: QuotaManager;
  readonly providers: ReadonlyMap<SearchProviderId, SearchProvider>;
  readonly executor: ProviderExecutor;
  readonly telemetry: SearchTelemetry;
  readonly academicProviders: AcademicProviderTransport;
  readonly readProviders: ReadonlyMap<SearchProviderId, ReadProvider>;
  private readonly readRouter: ReadRouter;
  private readonly router: SearchRouter;
  private academicSearch?: AcademicSearch;
  private readonly testers = new Map<SearchProviderId, ProviderTester>();

  constructor(paths: Pick<RocPaths, 'configDir'>, secrets: SecretService,
    options: {fetchImpl?: typeof fetch; providers?: ReadonlyMap<SearchProviderId, SearchProvider>;
      readProviders?: ReadonlyMap<SearchProviderId, ReadProvider>; validateTarget?: typeof validatePublicTarget;
      onEvent?: (event: SearchEvent) => void | Promise<void>} = {}) {
    this.config = new SearchConfigService(paths);
    this.credentials = new SearchCredentialService(this.config, new SearchCredentialVault(secrets));
    this.quota = new QuotaManager(paths.configDir);
    this.health = new KeyHealthStore(Date.now, paths.configDir);
    this.scheduler = new ProviderKeyScheduler(this.health);
    this.telemetry = new SearchTelemetry({onEvent: options.onEvent});
    this.providers = options.providers ?? createSearchProviderRegistry(options);
    this.readProviders = options.readProviders ?? createReadProviderRegistry(options);
    this.executor = new ProviderExecutor({config: this.config, credentials: this.credentials,
      scheduler: this.scheduler, health: this.health, quota: this.quota, registry: this.providers, readRegistry: this.readProviders,
      onEvent: event => this.telemetry.record(event)});
    this.academicProviders = new AcademicProviderTransport(this.executor, this.config, options.fetchImpl);
    this.readRouter = new ReadRouter({config: this.config, executor: this.executor, telemetry: this.telemetry,
      registeredProviderIds: [...this.readProviders.keys()], validateTarget: options.validateTarget});
    this.router = new SearchRouter({config: this.config, executor: this.executor, telemetry: this.telemetry,
      registeredProviderIds: [...this.providers.keys()],
      academicSearch: (request, context) => {
        if (!this.academicSearch) throw new Error('search_academic_unavailable');
        return this.academicSearch(request, context);
      }});
  }

  async initialize(): Promise<void> {
    await this.credentials.initialize();
    await this.quota.initialize();
    await this.health.initialize(await this.config.get());
  }

  async shutdown(): Promise<void> { await this.health.flush(); }

  registerAcademicSearch(search: AcademicSearch): void { this.academicSearch = search; }

  search(input: unknown, context: ProviderExecutionContext = {}): Promise<SearchResponse> {
    return this.router.search(input, context);
  }

  read(input: unknown, context: ProviderExecutionContext = {}): Promise<WebReadResponse> {
    return this.readRouter.read(input, context);
  }

  metrics() { return this.telemetry.snapshot(); }

  recover(providerId: SearchProviderId, credentialId: string | null): Promise<TestResult> {
    return this.executor.recoverAccount(providerId, credentialId, {signal: AbortSignal.timeout(20_000)});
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
    const signal = AbortSignal.timeout(20_000);
    if (tester) return tester(credentialId, signal);
    if (this.providers.has(providerId) || this.readProviders.has(providerId) ||
        (academicProviderIds as readonly string[]).includes(providerId)) return this.executor.test(providerId, credentialId, {signal});
    return {ok: false, code: 'search_test_unavailable', message: '此服务暂不支持连接测试。',
      estimatedUsage: 0, unit: getProviderMetadata(providerId).credentialTest.unit};
  }
}
