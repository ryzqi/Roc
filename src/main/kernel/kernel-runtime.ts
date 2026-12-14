import { checkRocDatabases } from '../infrastructure/database-health';
import {
  acquireDatabaseMaintenanceLease,
  type DatabaseMaintenanceLease
} from '../infrastructure/database-maintenance-lease';
import { DatabaseMaintenanceService } from '../infrastructure/database-maintenance';
import { ConfigStore } from '../infrastructure/config-store';
import { runDatabaseFastProbe } from '../infrastructure/database-fast-probe';
import { migrateDatabasesOnStartup } from '../infrastructure/database-migrations';
import { DatabasePool } from '../infrastructure/database-pool';
import { runDatabaseRetention, type RocDatabaseRetentionPolicy } from '../infrastructure/database-retention';
import type { LogService } from '../services/log-service';
import { SecretManager } from '../infrastructure/secret-manager';
import type { SafeStorageBackend } from '../infrastructure/safe-storage-backend';
import type { PerformanceObserverService } from '../services/performance-observer-service';
import { ShutdownDeadline, ShutdownTask } from '../services/shutdown-deadline';
import { CapabilityRegistry } from './capability-registry';
import { EventBus } from './event-bus';
import { PluginLoader } from './plugin-loader';
import type { EventSubscription, RocEventEnvelope, RocPlugin, RocPluginHealth } from './types';

export type KernelRuntimeOptions = {
  rootDir: string;
  createPlugins(databasePool: DatabasePool): readonly RocPlugin[];
  safeStorage: SafeStorageBackend;
  performanceObserverService?: PerformanceObserverService;
  logService: Pick<LogService, 'createPluginLogger'>;
  shutdownTimeoutMs?: number;
  /**
   * The two retention windows that are user settings (`settings.memory`). They override the fixed
   * defaults at run time instead of replacing the policy wholesale, so the run/checkpoint limits
   * keep living in one place.
   */
  memoryRetentionPolicy?: () => Pick<
    RocDatabaseRetentionPolicy,
    'autoMemoryAuditRetentionDays' | 'sessionMessageRetentionDays'
  >;
};

export type KernelRuntimeStatus = {
  started: boolean;
  plugins: Record<string, RocPluginHealth>;
};

type KernelInfrastructure = {
  capabilities: CapabilityRegistry;
  databasePool: DatabasePool;
  eventBus: EventBus;
  loader: PluginLoader;
  maintenanceService: DatabaseMaintenanceService;
};

type KernelResourceOwnership = {
  databasePool: DatabasePool | null;
  maintenanceLease: DatabaseMaintenanceLease;
  maintenanceStop: ShutdownTask;
  databaseClose: ShutdownTask;
  leaseRelease: ShutdownTask;
};

const productionRetentionPolicy: RocDatabaseRetentionPolicy = {
  terminalRunRetentionDays: 90,
  maxCheckpointsPerThread: 100,
  autoMemoryAuditRetentionDays: 180,
  sessionMessageRetentionDays: 90
};

export class KernelRuntime {
  private infrastructure: KernelInfrastructure | null = null;
  private ownership: KernelResourceOwnership | null = null;
  private startup: Promise<void> | null = null;
  private shutdownAttempt: Promise<void> | null = null;
  private stopping = false;
  private started = false;

  constructor(private readonly options: KernelRuntimeOptions) {}

  start(): Promise<void> {
    if (this.started || this.startup !== null) return Promise.reject(new Error('kernel_runtime_already_started'));
    if (this.ownership !== null || this.shutdownAttempt !== null) {
      return Promise.reject(new Error('kernel_runtime_cleanup_pending'));
    }
    this.stopping = false;
    this.startup = this.startResources().finally(() => { this.startup = null; });
    return this.startup;
  }

  private async startResources(): Promise<void> {
    const maintenanceLease = acquireDatabaseMaintenanceLease({
      rootDir: this.options.rootDir,
      owner: { kind: 'app', pid: process.pid }
    });
    this.ownership = {
      maintenanceLease, databasePool: null,
      maintenanceStop: new ShutdownTask({ retryAfterFailure: true }),
      databaseClose: new ShutdownTask({ retryAfterFailure: true }),
      leaseRelease: new ShutdownTask({ retryAfterFailure: true })
    };
    const logger = this.options.logService;
    try {
      await migrateDatabasesOnStartup(this.options.rootDir);
      const databasePool = new DatabasePool(this.options.rootDir, this.options.performanceObserverService);
      this.ownership.databasePool = databasePool;
      const fastProbe = runDatabaseFastProbe({
        pool: databasePool,
        now: () => new Date().toISOString()
      });
      if (fastProbe.status === 'unhealthy') {
        throw new Error('database_fast_probe_unhealthy', { cause: fastProbe });
      }

      const coreDb = databasePool.getCoreConnection();
      const configStore = new ConfigStore(coreDb);
      const secretManager = new SecretManager(
        coreDb,
        this.options.safeStorage,
        logger.createPluginLogger('@roc/plugin-kernel')
      );
      const maintenanceService = new DatabaseMaintenanceService({
        pool: databasePool,
        jobs: {
          runFullHealthCheck: () =>
            checkRocDatabases({
              pool: databasePool,
              now: () => new Date().toISOString()
            }),
          runRetention: () =>
            runDatabaseRetention({
              agentDb: databasePool.getConnection('@roc/plugin-agent'),
              memoryDb: databasePool.getConnection('@roc/plugin-memory'),
              policy: this.resolveRetentionPolicy(),
              now: new Date()
            })
        },
        logger: logger.createPluginLogger('@roc/plugin-kernel'),
        now: () => new Date().toISOString()
      });
      const eventBus = new EventBus(logger.createPluginLogger('@roc/plugin-kernel'));
      const capabilities = new CapabilityRegistry();
      const loader = new PluginLoader({
        eventBus,
        capabilities,
        shutdownTimeoutMs: this.options.shutdownTimeoutMs,
        createContext: (plugin, scopedCapabilities) => ({
          pluginId: plugin.manifest.id,
          eventBus,
          capabilities: scopedCapabilities,
          database: databasePool.createPluginDatabaseFacade(plugin.manifest.id),
          config: configStore.createPluginConfigFacade(plugin.manifest.id),
          secrets: secretManager.createPluginSecretFacade(plugin.manifest.id),
          logger: logger.createPluginLogger(plugin.manifest.id)
        })
      });

      this.infrastructure = {
        capabilities,
        databasePool,
        eventBus,
        loader,
        maintenanceService
      };
      await loader.load(this.options.createPlugins(databasePool));
      if (this.stopping) throw new Error('kernel_runtime_startup_cancelled');
      this.started = true;
    } catch (error) {
      const failures: unknown[] = [error];
      // Roll back while plugin database references are still valid. Every
      // independent owner gets an attempt; storage waits for proven completion.
      try { await this.releaseResources(new ShutdownDeadline(this.options.shutdownTimeoutMs), true); }
      catch (cleanupError) { failures.push(cleanupError); }
      this.started = false;
      if (failures.length > 1) throw new AggregateError(failures, 'kernel_startup_rollback_failed', {cause: error});
      throw error;
    }
  }

  shutdown(): Promise<void> {
    this.started = false;
    this.stopping = true;
    if (this.shutdownAttempt !== null) return this.shutdownAttempt;
    const deadline = new ShutdownDeadline(this.options.shutdownTimeoutMs);
    this.shutdownAttempt = this.stopResources(deadline).finally(() => { this.shutdownAttempt = null; });
    return this.shutdownAttempt;
  }

  /** A rejected shutdown can still own a lease, connections or startup work. */
  hasOutstandingResources(): boolean { return this.startup !== null || this.ownership !== null; }

  private async stopResources(deadline: ShutdownDeadline): Promise<void> {
    if (this.startup !== null) {
      // Startup still owns migration/initialization work. Do not close beneath it.
      try { await deadline.wait(this.startup, 'kernel_startup'); }
      catch (error) { if (this.startup !== null) throw error; }
    }
    await this.releaseResources(deadline);
  }

  private async releaseResources(deadline: ShutdownDeadline, pluginsFirst = false): Promise<void> {
    const ownership = this.ownership;
    if (ownership === null) return;
    const infrastructure = this.infrastructure;
    const failures: unknown[] = [];
    const stopMaintenance = () => deadline.wait(
      ownership.maintenanceStop.run(() => infrastructure?.maintenanceService.stopAndWait()), 'database_maintenance');
    const stopPlugins = () => infrastructure?.loader.shutdown(deadline);
    const attempt = async (stop: () => Promise<void> | undefined) => {
      try { await stop(); } catch (error) { failures.push(error); }
    };
    if (pluginsFirst) {
      // Startup rollback may have partially constructed the maintenance owner.
      await attempt(stopPlugins);
      await attempt(stopMaintenance);
    } else {
      // Signal both owners without letting a stalled maintenance job consume
      // the whole budget before plugin cancellation has even started.
      await Promise.all([attempt(stopMaintenance), attempt(stopPlugins)]);
    }
    if (ownership.maintenanceStop.isComplete() && !infrastructure?.loader.hasOutstandingShutdown()) {
      try {
        await deadline.wait(ownership.databaseClose.run(() => ownership.databasePool?.closeAll()), 'database_pool');
      } catch (error) { failures.push(error); }
      if (ownership.databaseClose.isComplete()) {
        try {
          await deadline.wait(ownership.leaseRelease.run(() => ownership.maintenanceLease.release()), 'database_lease');
        } catch (error) { failures.push(error); }
        if (ownership.leaseRelease.isComplete()) {
          this.infrastructure = null;
          this.ownership = null;
        }
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'kernel_shutdown_failed');
  }

  /** Settings-backed overrides for the fixed retention defaults (see `productionRetentionPolicy`). */
  private resolveRetentionPolicy(): RocDatabaseRetentionPolicy {
    const overrides = this.options.memoryRetentionPolicy?.();
    return overrides === undefined ? productionRetentionPolicy : { ...productionRetentionPolicy, ...overrides };
  }

  startDatabaseMaintenance(): void {
    if (this.infrastructure === null || !this.started) {
      throw new Error('kernel_runtime_not_started');
    }
    this.infrastructure.maintenanceService.start();
  }

  reclaimTransientMemory(): { reclaimedConnections: number; skippedTransactions: number } {
    if (this.infrastructure === null || !this.started) throw new Error('kernel_runtime_not_started');
    return this.infrastructure.databasePool.reclaimTransientMemory();
  }

  getStatus(): KernelRuntimeStatus {
    if (this.infrastructure === null || !this.started) {
      return {
        started: this.started,
        plugins: {}
      };
    }
    return {
      started: this.started,
      plugins: this.infrastructure.loader.getStatus().plugins
    };
  }

  async invokeCapability<TInput, TOutput>(name: string, input: TInput): Promise<TOutput> {
    if (this.infrastructure === null || !this.started) {
      throw new Error('kernel_runtime_not_started');
    }
    return await this.infrastructure.capabilities.invoke<TInput, TOutput>(name, input);
  }

  async publishEvent<TPayload>(event: RocEventEnvelope<TPayload>): Promise<void> {
    if (this.infrastructure === null || !this.started) {
      throw new Error('kernel_runtime_not_started');
    }
    await this.infrastructure.eventBus.publish(event);
  }

  subscribeEvent<TPayload>(
    type: string,
    handler: (event: RocEventEnvelope<TPayload>) => void | Promise<void>
  ): EventSubscription {
    if (this.infrastructure === null || !this.started) {
      throw new Error('kernel_runtime_not_started');
    }
    return this.infrastructure.eventBus.subscribe(type, handler);
  }
}
