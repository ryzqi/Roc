import { ShutdownDeadline, ShutdownTask } from '../services/shutdown-deadline';
import type {
  CapabilityDescriptor,
  CapabilityHandler,
  RocCapabilityRegistry,
  RocEventBus,
  RocPlugin,
  RocPluginContext,
  RocPluginHealth
} from './types';

type PluginLoaderStatus = {
  plugins: Record<string, RocPluginHealth>;
};

type PluginLoaderOptions = {
  eventBus: RocEventBus;
  capabilities: RocCapabilityRegistry;
  createContext(plugin: RocPlugin, capabilities: RocCapabilityRegistry): RocPluginContext;
  shutdownTimeoutMs?: number;
};

type PluginOwnership = {
  plugin: RocPlugin;
  acceptingWork: boolean;
  stop: ShutdownTask;
  subscriptions: Set<() => void>;
};

export class PluginLoader {
  private readonly status: PluginLoaderStatus = { plugins: {} };
  private readonly ownedPlugins: PluginOwnership[] = [];
  private readonly initializedPluginIds = new Set<string>();
  private readonly capabilityOwners = new Map<string, string>();

  constructor(private readonly options: PluginLoaderOptions) {
    void this.options.eventBus;
  }

  async load(plugins: readonly RocPlugin[]): Promise<void> {
    const sortedPlugins = sortPlugins(plugins);
    this.declareManifestCapabilities(sortedPlugins);

    for (const plugin of sortedPlugins) {
      if (!this.dependenciesInitialized(plugin)) {
        const reason = `plugin_dependency_not_ready:${plugin.manifest.id}`;
        await this.recordFailure(plugin, new Error(reason));
        continue;
      }
      const ownership: PluginOwnership = {
        plugin, acceptingWork: true, stop: new ShutdownTask(), subscriptions: new Set()
      };
      // Even a partially initialized plugin may already own workers or timers.
      this.ownedPlugins.push(ownership);
      try {
        const capabilities = new ScopedCapabilityRegistry({
          plugin,
          root: this.options.capabilities,
          capabilityOwners: this.capabilityOwners,
          initializedPluginIds: this.initializedPluginIds,
          assertActive: () => this.assertActive(ownership)
        });
        const baseContext = this.options.createContext(plugin, capabilities);
        const subscriptions = ownership.subscriptions;
        const eventBus: RocEventBus = {
          publish: event => baseContext.eventBus.publish(event),
          subscribe: (type, handler) => {
            this.assertActive(ownership);
            const unsubscribe = baseContext.eventBus.subscribe(type, handler);
            const release = () => { unsubscribe(); subscriptions.delete(release); };
            subscriptions.add(release);
            return release;
          }
        };
        await plugin.initialize({ ...baseContext, eventBus });
        this.initializedPluginIds.add(plugin.manifest.id);
        this.status.plugins[plugin.manifest.id] = await plugin.healthCheck();
      } catch (error) {
        this.initializedPluginIds.delete(plugin.manifest.id);
        const failures: unknown[] = [error];
        try {
          await this.stopPlugin(ownership, new ShutdownDeadline(this.options.shutdownTimeoutMs));
        } catch (cleanupError) { failures.push(cleanupError); }
        await this.recordFailure(plugin, failures.length === 1 ? error :
          new AggregateError(failures, 'plugin_initialization_cleanup_failed', {cause: error}));
      }
    }
  }

  async shutdown(deadline = new ShutdownDeadline(this.options.shutdownTimeoutMs)): Promise<void> {
    const failures: unknown[] = [];
    for (const ownership of [...this.ownedPlugins].reverse()) {
      try { await this.stopPlugin(ownership, deadline); } catch (error) { failures.push(error); }
    }
    this.initializedPluginIds.clear();
    if (failures.length > 0) throw new AggregateError(failures, 'plugin_shutdown_failed');
  }

  hasOutstandingShutdown(): boolean { return this.ownedPlugins.length > 0; }

  private async stopPlugin(ownership: PluginOwnership, deadline: ShutdownDeadline): Promise<void> {
    const { plugin } = ownership;
    ownership.acceptingWork = false;
    this.initializedPluginIds.delete(plugin.manifest.id);
    const failures: unknown[] = [];
    try {
      await deadline.wait(ownership.stop.run(() => plugin.shutdown()), plugin.manifest.id);
    } catch (error) { failures.push(error); }
    for (const unsubscribe of [...ownership.subscriptions]) {
      try { unsubscribe(); } catch (error) { failures.push(error); }
    }
    try { this.options.capabilities.unregister(plugin.manifest.id); } catch (error) { failures.push(error); }
    if (ownership.stop.isComplete()) {
      const index = this.ownedPlugins.indexOf(ownership);
      if (index !== -1) this.ownedPlugins.splice(index, 1);
    }
    if (failures.length > 0) {
      throw Object.assign(new AggregateError(failures, 'plugin_dispose_failed'), {
        code: 'plugin_dispose_failed', resource: plugin.manifest.id
      });
    }
  }

  private assertActive(ownership: PluginOwnership): void {
    if (!ownership.acceptingWork) throw new Error('plugin_context_closed');
  }

  getStatus(): PluginLoaderStatus {
    return {
      plugins: { ...this.status.plugins }
    };
  }

  private declareManifestCapabilities(plugins: readonly RocPlugin[]): void {
    for (const plugin of plugins) {
      for (const descriptor of plugin.manifest.capabilities) {
        this.options.capabilities.declare(plugin.manifest.id, descriptor);
        this.capabilityOwners.set(descriptor.name, plugin.manifest.id);
      }
    }
  }

  private dependenciesInitialized(plugin: RocPlugin): boolean {
    return plugin.manifest.dependencies.every((dependency) => this.initializedPluginIds.has(dependency));
  }

  private async recordFailure(plugin: RocPlugin, error: unknown): Promise<void> {
    const reason = error instanceof Error ? error.message : String(error);
    if (plugin.manifest.required) {
      this.status.plugins[plugin.manifest.id] = { status: 'unhealthy', reason };
      throw new Error(`required_plugin_failed:${plugin.manifest.id}: ${reason}`, {cause: error});
    }
    this.status.plugins[plugin.manifest.id] = { status: 'degraded', reason };
  }
}

type ScopedCapabilityRegistryOptions = {
  plugin: RocPlugin;
  root: RocCapabilityRegistry;
  capabilityOwners: ReadonlyMap<string, string>;
  initializedPluginIds: ReadonlySet<string>;
  assertActive(): void;
};

class ScopedCapabilityRegistry implements RocCapabilityRegistry {
  constructor(private readonly options: ScopedCapabilityRegistryOptions) {}

  declare(pluginId: string, descriptor: CapabilityDescriptor): void {
    this.options.assertActive();
    if (pluginId !== this.options.plugin.manifest.id) {
      throw new Error('capability_plugin_mismatch');
    }
    const declared = this.options.plugin.manifest.capabilities.find(item => item.name === descriptor.name);
    if (declared === undefined || declared.version !== descriptor.version || declared.inputSchema !== descriptor.inputSchema || declared.outputSchema !== descriptor.outputSchema) throw new Error('capability_not_in_manifest');
    this.options.root.declare(pluginId, descriptor);
  }

  register<TInput, TOutput>(
    pluginId: string,
    descriptor: CapabilityDescriptor<TInput, TOutput>,
    handler: CapabilityHandler<TInput, TOutput>
  ): void {
    this.options.assertActive();
    if (pluginId !== this.options.plugin.manifest.id) {
      throw new Error('capability_plugin_mismatch');
    }
    this.options.root.register(pluginId, descriptor, handler);
  }

  unregister(pluginId: string): void {
    if (pluginId !== this.options.plugin.manifest.id) throw new Error('capability_plugin_mismatch');
    this.options.root.unregister(pluginId);
  }

  async invoke<TInput, TOutput>(name: string, input: TInput, signal?: AbortSignal): Promise<TOutput> {
    const ownerPluginId = this.options.capabilityOwners.get(name);
    if (ownerPluginId !== undefined && ownerPluginId !== this.options.plugin.manifest.id) {
      const capabilityDependencies = this.options.plugin.manifest.capabilityDependencies;
      const allowedDependencies =
        capabilityDependencies === undefined
          ? this.options.plugin.manifest.dependencies
          : [...this.options.plugin.manifest.dependencies, ...capabilityDependencies];
      if (!allowedDependencies.includes(ownerPluginId)) {
        throw new Error('capability_dependency_not_declared');
      }
      if (!this.options.initializedPluginIds.has(ownerPluginId)) {
        throw new Error('capability_dependency_not_ready');
      }
    }
    return await this.options.root.invoke<TInput, TOutput>(name, input, signal);
  }

  list(): readonly CapabilityDescriptor[] {
    return this.options.root.list();
  }
}

function sortPlugins(plugins: readonly RocPlugin[]): RocPlugin[] {
  const pluginsById = new Map<string, RocPlugin>();
  for (const plugin of plugins) {
    if (pluginsById.has(plugin.manifest.id)) {
      throw new Error(`plugin_duplicate:${plugin.manifest.id}`);
    }
    pluginsById.set(plugin.manifest.id, plugin);
  }

  const sortedRoots = [...plugins].sort(compareManifestOrder);
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: RocPlugin[] = [];

  function visit(plugin: RocPlugin): void {
    if (visited.has(plugin.manifest.id)) {
      return;
    }
    if (visiting.has(plugin.manifest.id)) {
      throw new Error(`plugin_dependency_cycle:${plugin.manifest.id}`);
    }
    visiting.add(plugin.manifest.id);
    for (const dependencyId of plugin.manifest.dependencies) {
      const dependency = pluginsById.get(dependencyId);
      if (dependency === undefined) {
        throw new Error(`plugin_dependency_missing:${plugin.manifest.id}:${dependencyId}`);
      }
      visit(dependency);
    }
    visiting.delete(plugin.manifest.id);
    visited.add(plugin.manifest.id);
    sorted.push(plugin);
  }

  for (const plugin of sortedRoots) {
    visit(plugin);
  }

  return sorted;
}

function compareManifestOrder(left: RocPlugin, right: RocPlugin): number {
  const manifestOrder = left.manifest.order - right.manifest.order;
  if (manifestOrder !== 0) {
    return manifestOrder;
  }
  return left.manifest.id.localeCompare(right.manifest.id);
}
