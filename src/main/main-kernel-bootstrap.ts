import { join } from 'node:path';

import type {
  AgentRuntimeStatus,
  AppStatus,
  SettingsSaveRequest,
  ShellConfirmationRequest,
  ShellConfirmationResult,
  SystemAppearanceSnapshot
} from '../shared/types';
import { setLogService, toLogError } from './services/errors';
import type { SafeStorageBackend } from './infrastructure/safe-storage-backend';
import type { DatabasePool } from './infrastructure/database-pool';
import { KernelRuntime } from './kernel/kernel-runtime';
import type { EventSubscription, RocEventEnvelope, RocPlugin } from './kernel/types';
import { createAppPlugin } from './plugins/app';
import { LangChainAgentModelFactoryAdapter } from './plugins/agent/model-factory-adapter';
import { createAgentPlugin } from './plugins/agent';
import { AgentTaskHistoryContract } from './plugins/agent/agent-task-history-contract';
import { AgentMemoryStatsContract } from './plugins/agent/agent-memory-stats-contract';
import { createDiagnosticsPlugin } from './plugins/diagnostics';
import type { RuntimeMetricsProvider } from './plugins/diagnostics/runtime-metrics';
import { createMcpPlugin } from './plugins/mcp';
import { createMemoryPlugin } from './plugins/memory';
import { createRuntimeToolsPlugin } from './plugins/runtime-tools';
import { createResearchPlugin } from './plugins/research';
import {ResearchProjectWorkspaceContract} from './plugins/research/research-project-workspace-contract';
import { createResearchRoleExecutor } from './plugins/research/role-executor';
import { createSkillsPlugin } from './plugins/skills';
import { createTaskPlugin } from './plugins/task';
import { createWorkspacePlugin } from './plugins/workspace';
import { RocSqliteStore } from './services/memory/sqlite-store';
import { ConfigService } from './services/config-service';
import { HookCommandRunner, HookConfigService, HookRuntime, HookTrustService } from './services/hooks';
import { LangChainModelFactory } from './services/langchain-model-factory';
import { LogService } from './services/log-service';
import { MetricsService } from './services/metrics-service';
import { PerformanceObserverService } from './services/performance-observer-service';
import { RocPaths } from './services/paths';
import { ProviderRuntimeService } from './services/provider-runtime-service';
import { SecretService } from './services/secret-service';
import { SearchPlatform } from './services/search';
import { SelfConfigService } from './services/self-config';
import { ShutdownDeadline } from './services/shutdown-deadline';
import { openExecutionGrantBroker } from './services/deep-agent/execution-grant-broker';
import { WorkspaceService } from './services/workspace-service';
import { ResearchTaskRepository } from './plugins/research/research-task-repository';
import { RunUsageLedger } from './services/deep-agent/run-usage-ledger';

export type MainKernelBootstrapOptions = {
  dataRoot?: string;
  researchToolchainRoot?: string;
  researchModelsRoot?: string;
  ovisSpecificationRoot?: string;
  builtinSkillsRoot?: string;
  safeStorage: SafeStorageBackend;
  confirmShellRequest?: (request: ShellConfirmationRequest) => Promise<ShellConfirmationResult>;
  plugins?: readonly RocPlugin[];
  /** Budget per shutdown pass, independently for search preparation and kernel teardown. */
  shutdownTimeoutMs?: number;
  performanceObserverService?: PerformanceObserverService;
  runtimeMetricsProvider?: RuntimeMetricsProvider;
  version?: string;
  isPackaged?: boolean;
  getAppearance?: () => SystemAppearanceSnapshot;
};

export type MainKernelBootstrap = {
  readonly paths: RocPaths;
  readonly runtime: KernelRuntime;
  readonly configService: ConfigService;
  readonly hookConfigService: HookConfigService;
  readonly hookTrustService: HookTrustService;
  readonly selfConfigService: SelfConfigService;
  readonly logService: LogService;
  readonly secretService: SecretService;
  readonly searchPlatform: SearchPlatform;
  readonly providerRuntimeService: ProviderRuntimeService;
  readonly performanceObserverService: PerformanceObserverService;
  start(): Promise<void>;
  startDatabaseMaintenance(): void;
  shutdown(): Promise<void>;
  syncSettingsSnapshot(request: SettingsSaveRequest): void;
  invokeCapability<TInput, TOutput>(name: string, input: TInput): Promise<TOutput>;
  subscribeEvent<TPayload>(
    type: string,
    handler: (event: RocEventEnvelope<TPayload>) => void | Promise<void>
  ): EventSubscription;
};

/** Keep leaf failures visible through nested plugin/kernel AggregateErrors, without logging arbitrary objects. */
type ShutdownCause = {message: string; code?: string; resource?: string; blockers?: string[]};

function summarizeShutdownCauses(root: unknown): ShutdownCause[] {
  const pending: unknown[] = [root];
  const visited = new Set<Error>();
  const causes: ShutdownCause[] = [];
  for (let index = 0; index < pending.length && index < 16; index++) {
    const value = pending[index];
    if (!(value instanceof Error) || visited.has(value)) continue;
    visited.add(value);
    const code = 'code' in value && typeof value.code === 'string' ? value.code.slice(0, 128) : undefined;
    const resource = 'resource' in value && typeof value.resource === 'string' ? value.resource.slice(0, 160) : undefined;
    const blockers = 'blockers' in value && Array.isArray(value.blockers)
      ? value.blockers.filter((id): id is string => typeof id === 'string').slice(0, 8).map(id => id.slice(0, 160))
      : undefined;
    causes.push({message: value.message.slice(0, 512), code, resource, blockers});
    if (value instanceof AggregateError) pending.push(...value.errors.slice(0, 8));
    if (value.cause instanceof Error) pending.push(value.cause);
  }
  return causes;
}

export function createMainKernelBootstrap(options: MainKernelBootstrapOptions): MainKernelBootstrap {
  const paths = new RocPaths(options.dataRoot);
  const pluginDataDir = join(paths.root, 'plugin-data');
  const performanceObserverService = options.performanceObserverService ?? new PerformanceObserverService();
  paths.ensureTree();
  const configService = new ConfigService(paths);
  configService.initialize();
  const hookTrustService = new HookTrustService(paths);
  const hookConfigService = new HookConfigService(paths, hookTrustService);
  const hookCommandRunner = new HookCommandRunner();
  const hookRuntime = new HookRuntime({
    configService: hookConfigService,
    trustService: hookTrustService,
    commandRunner: hookCommandRunner
  });
  const selfConfigService = new SelfConfigService({
    paths,
    hookConfigService,
    hookTrustService,
    commandRunner: hookCommandRunner,
    configService
  });
  const logService = new LogService(paths);
  logService.initialize();
  setLogService(logService);
  const secretService = new SecretService(paths, options.safeStorage);
  const searchPlatform = new SearchPlatform(paths, secretService, {onEvent: event => logService.append({
    level: event.type === 'search.provider.failed' ? 'warn' : 'info',
    message: event.type, eventName: event.type, service: 'search', runId: event.runId,
    metadata: event
  })});
  const metricsService = new MetricsService();
  const modelFactory = new LangChainModelFactory(configService, secretService, logService);
  const providerRuntimeService = new ProviderRuntimeService(configService, modelFactory, metricsService);
  const runtime = new KernelRuntime({
    rootDir: pluginDataDir,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    logService,
    performanceObserverService,
    memoryRetentionPolicy: () => {
      configService.reloadSettingsDocument();
      const memory = configService.getSettings().memory;
      return {
        autoMemoryAuditRetentionDays: memory.autoMemory.auditRetentionDays,
        sessionMessageRetentionDays: memory.sessionRetentionDays
      };
    },
    createPlugins: (databasePool) =>
      options.plugins ??
      createDefaultMainKernelPlugins({
        configService,
        confirmShellRequest: options.confirmShellRequest,
        databasePool,
        hookRuntime,
        logService,
        metricsService,
        modelFactory,
        paths,
        performanceObserverService,
        runtimeMetricsProvider: options.runtimeMetricsProvider,
        selfConfigService,
        searchPlatform,
        version: requireMainKernelVersion(options.version),
        isPackaged: options.isPackaged,
        getAppearance: options.getAppearance,
        researchToolchainRoot: options.researchToolchainRoot,
        researchModelsRoot: options.researchModelsRoot,
        ovisSpecificationRoot: options.ovisSpecificationRoot,
        builtinSkillsRoot: options.builtinSkillsRoot
      }),
    safeStorage: options.safeStorage
  });

  let preparing: Promise<void> | null = null;
  let starting: Promise<void> | null = null;
  let stopping: Promise<void> | null = null;
  const startup = new AbortController();
  let searchStop: Promise<void> | null = null;
  const stopSearch = () => searchStop ??= Promise.resolve().then(() => searchPlatform.shutdown());
  const closeLog = () => {
    setLogService(null);
    return logService.close();
  };

  return {
    paths,
    runtime,
    configService,
    hookConfigService,
    hookTrustService,
    selfConfigService,
    logService,
    secretService,
    searchPlatform,
    providerRuntimeService,
    performanceObserverService,
    start() {
      if (startup.signal.aborted) return Promise.reject(startup.signal.reason);
      starting ??= (async () => {
        try {
          // Record the preparation promise before the first asynchronous continuation.
          preparing = Promise.resolve().then(() => searchPlatform.initialize(startup.signal));
          await preparing;
          startup.signal.throwIfAborted();
          await runtime.start();
          startup.signal.throwIfAborted();
        } catch (error) {
          // A concurrent quit owns cleanup. Otherwise write the genuine startup
          // failure before Electron can perform its immediate unsuccessful exit.
          if (startup.signal.aborted) throw error;
          logService.error('Application startup failed.', toLogError(error), { service: 'main' });
          const failures: unknown[] = [error];
          // If rollback exceeded its budget, the Electron host will still run
          // the normal shutdown path. Keep shared services usable until then.
          if (runtime.hasOutstandingResources()) {
            try { await logService.flush(); } catch (cleanupError) { failures.push(cleanupError); }
          } else {
            try { await stopSearch(); } catch (cleanupError) { failures.push(cleanupError); }
            try { await closeLog(); } catch (cleanupError) { failures.push(cleanupError); }
          }
          if (failures.length > 1) throw new AggregateError(failures, 'main_kernel_startup_failed', {cause: error});
          throw error;
        }
      })();
      return starting;
    },
    startDatabaseMaintenance() {
      runtime.startDatabaseMaintenance();
    },
    shutdown() {
      if (stopping !== null) return stopping;
      let waitingForSearch = false;
      const hasLiveOwners = () => waitingForSearch || runtime.hasOutstandingResources();
      stopping = Promise.resolve().then(async () => {
        const failures: Array<{phase: string; error: unknown}> = [];
        const attempt = async (phase: string, action: () => Promise<void>) => {
          try { await action(); } catch (error) { failures.push({phase, error}); }
        };
        // A deadline bounds this join, not the underlying I/O. Only a settled
        // preparation (including a genuine rejection) releases its ownership.
        const preparation = preparing;
        if (preparation !== null) await attempt('prepare_search', async () => {
          waitingForSearch = true;
          const result = await new ShutdownDeadline(options.shutdownTimeoutMs).wait(
            preparation.then(() => null, (error: unknown) => ({error})), 'search_preparation');
          waitingForSearch = false;
          if (result !== null && result.error !== startup.signal.reason) throw result.error;
        });
        try {
          if (!waitingForSearch) await runtime.shutdown();
        } catch (error) {
          if (!runtime.hasOutstandingResources()) {
            failures.push({phase: 'runtime', error});
          } else {
            logService.warn('Kernel is still draining; retrying cleanup once.', {
              service: 'main', eventName: 'app.shutdown.retry', metadata: {causes: summarizeShutdownCauses(error)}
            });
            // A fresh deadline joins existing work; no plugin hook is replayed.
            try { await runtime.shutdown(); }
            catch (retryError) { failures.push({phase: 'runtime', error}, {phase: 'runtime_retry', error: retryError}); }
          }
        }
        if (!hasLiveOwners()) await attempt('search_health', stopSearch);
        if (failures.length === 0) {
          logService.info('Application shutdown complete.', {service: 'main', eventName: 'app.shutdown.completed'});
        } else {
          for (const {phase, error} of failures) {
            logService.error('Application shutdown phase failed.', toLogError(error), {
              service: 'main', eventName: 'app.shutdown.failed', metadata: {phase, causes: summarizeShutdownCauses(error)}
            });
          }
        }
        if (hasLiveOwners()) {
          // A live owner may still log or update search health. Flush diagnostics
          // now, but don't dispose the services under it or claim a clean exit.
          await attempt('log_flush', () => logService.flush());
        } else {
          await attempt('log', closeLog);
        }
        if (failures.length > 0) throw new AggregateError(failures.map(failure => failure.error), 'main_kernel_shutdown_failed');
      }).finally(() => {
        if (hasLiveOwners()) stopping = null;
      });
      // Publish the shared shutdown promise before any synchronous abort listeners run.
      startup.abort(new Error('main_kernel_startup_cancelled'));
      return stopping;
    },
    syncSettingsSnapshot(request) {
      void request;
      configService.reloadSettingsDocument();
    },
    async invokeCapability<TInput, TOutput>(name: string, input: TInput): Promise<TOutput> {
      return await runtime.invokeCapability<TInput, TOutput>(name, input);
    },
    subscribeEvent<TPayload>(
      type: string,
      handler: (event: RocEventEnvelope<TPayload>) => void | Promise<void>
    ): EventSubscription {
      return runtime.subscribeEvent(type, handler);
    }
  };
}

function createDefaultMainKernelPlugins(input: {
  researchToolchainRoot?: string;
  researchModelsRoot?: string;
  ovisSpecificationRoot?: string;
  builtinSkillsRoot?: string;
  databasePool: DatabasePool;
  paths: RocPaths;
  configService: ConfigService;
  confirmShellRequest?: (request: ShellConfirmationRequest) => Promise<ShellConfirmationResult>;
  hookRuntime: HookRuntime;
  logService: LogService;
  metricsService: MetricsService;
  modelFactory: LangChainModelFactory;
  performanceObserverService: PerformanceObserverService;
  runtimeMetricsProvider?: RuntimeMetricsProvider;
  selfConfigService: SelfConfigService;
  searchPlatform: SearchPlatform;
  version: string;
  isPackaged?: boolean;
  getAppearance?: () => SystemAppearanceSnapshot;
}): readonly RocPlugin[] {
  input.paths.ensureTree();
  const configService = input.configService;
  const agentDatabase = input.databasePool.getConnection('@roc/plugin-agent');
  const executionGrantBroker = openExecutionGrantBroker(agentDatabase);
  const researchTasks = new ResearchTaskRepository(agentDatabase);
  const researchUsageLedger = new RunUsageLedger(agentDatabase);
  // One binding, two readers. `workspace.select` writes this instance (the workspace plugin owns
  // the capability) and the memory plugin reads it, so the two project memory slots
  // (`/memory/workspaces/current/{AGENTS,MEMORY}.md`) resolve against the directory the shell
  // actually bound instead of a permanent `null` (B26).
  const workspaceService = new WorkspaceService();
  const agentModelFactory = new LangChainAgentModelFactoryAdapter(input.modelFactory, {
    beforeCreate: () => configService.reloadSettingsDocument()
  });

  return [
    createAppPlugin({
      statusProvider: () => {
        configService.reloadSettingsDocument();
        return createAppStatus({
          configService,
          getAppearance: input.getAppearance,
          isPackaged: input.isPackaged === true,
          paths: input.paths,
          version: input.version
        });
      }
    }),
    createAgentPlugin({
      researchTasks,
      executionGrantBroker,
      capabilityPreview: {
        deleteFileApprovalModeProvider: () => {
          configService.reloadSettingsDocument();
          return configService.getPermissions().mode;
        },
        mcpApprovalModeProvider: () => {
          configService.reloadSettingsDocument();
          return configService.getMcpConfig().approvalMode;
        }
      },
      deepAgentExecutor: {
        getMemorySettings: () => {
          configService.reloadSettingsDocument();
          return configService.getSettings().memory;
        },
        hookRuntime: input.hookRuntime,
        metricsService: input.metricsService,
        memoryStore: new RocSqliteStore(input.databasePool.getConnection('@roc/plugin-memory')),
        paths: input.paths,
        selfConfigService: input.selfConfigService
      },
      modelFactory: agentModelFactory,
      statusProvider: () => {
        configService.reloadSettingsDocument();
        return createAgentRuntimeStatus(configService);
      }
    }),
    createMemoryPlugin({
      // `memory.status` reports session rows and full-text-index health, both of which live in the
      // agent database — the memory plugin only owns the memory database.
      agentFacts: new AgentMemoryStatsContract(agentDatabase),
      getWorkspace: () => {
        const workspace = workspaceService.getCurrentWorkspace();
        return workspace === null ? null : { path: workspace.path, label: workspace.displayName };
      },
      getMemorySettings: () => {
        configService.reloadSettingsDocument();
        return configService.getSettings().memory;
      }
    }),
    createTaskPlugin({
      agentTaskHistory: new AgentTaskHistoryContract(agentDatabase)
    }),
    createWorkspacePlugin({ rootDir: input.paths.root, workspaceService,
      projectWorkspace: new ResearchProjectWorkspaceContract(input.databasePool.getConnection('@roc/plugin-research')) }),
    createResearchPlugin({
      academicProviders: input.searchPlatform.academicProviders,
      modelFactory: input.modelFactory,
      diagnosticsRoot: input.paths.diagnosticsDir,
      resourceRoot: join(input.paths.root, 'research-resources'),
      tasks: researchTasks,
      usageLedger: researchUsageLedger,
      executionGrantBroker,
      roleExecutor: createResearchRoleExecutor(agentModelFactory, researchUsageLedger), toolchainRoot: input.researchToolchainRoot,
      modelsRoot: input.researchModelsRoot,
      ovisSpecificationRoot: input.ovisSpecificationRoot,
      pythonRoot: join(input.paths.root, 'research-python'),
      libraryRoot: join(input.paths.root, 'research-library'), indexRoot: join(input.paths.root, 'research-index'), experimentRoot: join(input.paths.root, 'research-experiments'),
      exportRoot: join(input.paths.root, 'research-exports'), proseRoot: join(input.paths.root, 'research-prose') }),
    createMcpPlugin({ configService }),
    createSkillsPlugin({ rootDir: input.paths.root, bundledRoot: input.builtinSkillsRoot }),
    createRuntimeToolsPlugin({
      searchPlatform: input.searchPlatform,
      confirmShellRequest: input.confirmShellRequest,
      executionGrantBroker,
      rootDir: input.paths.root,
      // Same instance the shell binds: `shell.execute` without an explicit `cwd` must resolve the
      // bound directory instead of throwing `workspace_not_selected`.
      workspaceService
    }),
    createDiagnosticsPlugin({
      logHealth: () => input.logService.getHealth(),
      performanceObserverService: input.performanceObserverService,
      rootDir: input.paths.root,
      runtimeMetricsProvider: input.runtimeMetricsProvider
    })
  ];
}

function requireMainKernelVersion(version: string | undefined): string {
  if (version === undefined || version.trim().length === 0) {
    throw new Error('main_kernel_version_missing');
  }
  return version;
}

function createAppStatus(input: {
  configService: ConfigService;
  getAppearance?: () => SystemAppearanceSnapshot;
  isPackaged: boolean;
  paths: RocPaths;
  version: string;
}): AppStatus {
  const workspaceLabel = '未选择工作区';
  const workspaceReady = 'blocked';
  return {
    appName: 'Roc',
    version: input.version,
    mode: detectMode(input.isPackaged),
    startedAt: new Date().toISOString(),
    appearance: input.getAppearance === undefined ? defaultAppearance() : input.getAppearance(),
    workspace: {
      selectedPath: null,
      label: workspaceLabel
    },
    paths: input.paths.snapshot(),
    services: {
      app: 'ready',
      config: 'ready',
      database: 'ready',
      memory: 'ready',
      tasks: 'ready',
      lifecycle: 'ready',
      diagnostics: 'ready',
      mcp: 'ready',
      skills: 'ready',
      agent: input.configService.hasDefaultModel() ? 'ready' : 'blocked',
      workspace: workspaceReady,
      files: workspaceReady,
      git: workspaceReady,
      terminal: workspaceReady,
      rtk: 'ready'
    },
    defaultModelConfigured: input.configService.hasDefaultModel(),
    rendererBoundary: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: {
        enabled: false,
        evaluated: true,
        reason: 'Electron sandbox blocks the current bundled ESM preload; smoke timed out before renderer root appeared.',
        compensatingControls: ['contextIsolation', 'nodeIntegration=false', 'typed preload API', 'external URL scheme allowlist']
      }
    }
  };
}

/**
 * `mode` is the only public signal that a run is automated (`AppStatus.mode`). The smoke
 * harness and the eight gates assert it, so it must stay in the contract; the values are the
 * registered test seams' vocabulary, not a product setting (`docs/README.md` § 测试 seam).
 */
function detectMode(isPackaged: boolean): AppStatus['mode'] {
  if (process.env.VITEST === 'true') {
    return 'test';
  }
  if (process.env.ROC_SMOKE === '1') {
    return 'smoke';
  }
  if (isPackaged) {
    return 'packaged';
  }
  return 'development';
}

function defaultAppearance(): SystemAppearanceSnapshot {
  return {
    accentColor: '#0078d4',
    inForcedColorsMode: false,
    prefersReducedTransparency: false,
    resolvedTheme: 'dark',
    shouldUseHighContrastColors: false,
    shouldUseInvertedColorScheme: false,
    themeSource: 'system'
  };
}

function createAgentRuntimeStatus(configService: ConfigService): AgentRuntimeStatus {
  const defaultModelState = configService.getDefaultModelState();
  const defaultModelConfigured = defaultModelState.status === 'ready';
  return {
    deepAgentsPackage: 'available',
    deepAgentsApi: {
      createDeepAgent: true
    },
    defaultModelConfigured,
    defaultModelState,
    memoryAccess: 'store_backend',
    execution: defaultModelConfigured ? 'ready' : 'blocked_until_provider_configured'
  };
}
