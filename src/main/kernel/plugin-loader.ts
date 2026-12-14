import { ShutdownDeadline } from '../services/shutdown-deadline';
import type {
  CapabilityDescriptor,
  CapabilityHandler,
  RocCapabilityRegistry,
  RocEventBus,
  RocEventEnvelope,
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
  work: PluginWorkScope;
  disposal: Promise<readonly unknown[]> | null;
  disposed: boolean;
  subscriptions: Set<() => void>;
};

/** Deadlines bound the caller's wait, not the lifetime of already accepted work. */
class PluginWorkScope {
  private accepting = true;
  private active = 0;
  private drained: ReturnType<typeof Promise.withResolvers<void>> | null = null;

  assertAccepting(): void {
    if (!this.accepting) throw new Error('plugin_context_closed');
  }

  async run<T>(handler: () => T | Promise<T>): Promise<T> {
    this.assertAccepting();
    this.active++;
    try {
      return await handler();
    } finally {
      if (--this.active === 0) this.drained?.resolve();
    }
  }

  seal(): void { this.accepting = false; }

  drain(): Promise<void> {
    if (this.active === 0) return Promise.resolve();
    this.drained ??= Promise.withResolvers<void>();
    return this.drained.promise;
  }
}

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
        plugin, work: new PluginWorkScope(), disposal: null, disposed: false, subscriptions: new Set()
      };
      // Even a partially initialized plugin may already own workers or timers.
      this.ownedPlugins.push(ownership);
      try {
        const capabilities = new ScopedCapabilityRegistry({
          plugin,
          root: this.options.capabilities,
          capabilityOwners: this.capabilityOwners,
          initializedPluginIds: this.initializedPluginIds,
          work: ownership.work
        });
        const baseContext = this.options.createContext(plugin, capabilities);
        const subscriptions = ownership.subscriptions;
        const eventBus: RocEventBus = {
          publish: event => baseContext.eventBus.publish(event),
          subscribe: <TPayload>(type: string, handler: (event: RocEventEnvelope<TPayload>) => void | Promise<void>) => {
            ownership.work.assertAccepting();
            const unsubscribe = baseContext.eventBus.subscribe<TPayload>(type, event => ownership.work.run(() => handler(event)));
            const release = () => { if (subscriptions.delete(release)) unsubscribe(); };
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
    // The reverse order is necessary but insufficient: if a dependent exceeds
    // the deadline, its hard dependencies must remain available for its drain.
    // Optional/cyclic capability-call edges are not startup/lifetime dependencies.
    for (const ownership of [...this.ownedPlugins].reverse()) {
      const resource = ownership.plugin.manifest.id;
      const blockers = this.ownedPlugins.filter(other =>
        !other.disposed && other.plugin.manifest.dependencies.includes(resource));
      if (blockers.length > 0) {
        failures.push(Object.assign(new Error(`plugin_shutdown_dependency_pending:${resource}`), {
          code: 'plugin_shutdown_dependency_pending', resource,
          blockers: blockers.map(other => other.plugin.manifest.id)
        }));
        continue;
      }
      try { await this.stopPlugin(ownership, deadline); } catch (error) { failures.push(error); }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'plugin_shutdown_failed');
  }

  hasOutstandingShutdown(): boolean { return this.ownedPlugins.length > 0; }

  private async stopPlugin(ownership: PluginOwnership, deadline: ShutdownDeadline): Promise<void> {
    const {plugin} = ownership;
    const resource = plugin.manifest.id;
    if (ownership.disposal === null) {
      ownership.work.seal();
      this.initializedPluginIds.delete(resource);
      // Install the promise before running any hooks, so retries and reentrant
      // observers can only join the same cleanup. Do not replay a plugin hook.
      ownership.disposal = Promise.resolve().then(async () => {
        const failures: unknown[] = [];
        for (const unsubscribe of [...ownership.subscriptions]) {
          try { unsubscribe(); } catch (error) { failures.push(error); }
        }
        try { this.options.capabilities.unregister(resource); } catch (error) { failures.push(error); }
        // The hook is responsible for signalling cancellation; a handler might
        // not be able to drain until the hook aborts its Worker, PTY or request.
        try { await plugin.shutdown(); } catch (error) { failures.push(error); }
        await ownership.work.drain();
        return failures;
      }).finally(() => { ownership.disposed = true; });
    }
    const failures: unknown[] = [];
    try {
      failures.push(...await deadline.wait(ownership.disposal, resource));
    } catch (error) {
      failures.push(error);
    } finally {
      if (ownership.disposed) {
        const index = this.ownedPlugins.indexOf(ownership);
        if (index !== -1) this.ownedPlugins.splice(index, 1);
      }
    }
    if (failures.length > 0) {
      throw Object.assign(new AggregateError(failures, 'plugin_dispose_failed'), {
        code: 'plugin_dispose_failed', resource
      });
    }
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
  work: PluginWorkScope;
};

class ScopedCapabilityRegistry implements RocCapabilityRegistry {
  constructor(private readonly options: ScopedCapabilityRegistryOptions) {}

  declare(pluginId: string, descriptor: CapabilityDescriptor): void {
    this.options.work.assertAccepting();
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
    this.options.work.assertAccepting();
    if (pluginId !== this.options.plugin.manifest.id) {
      throw new Error('capability_plugin_mismatch');
    }
    this.options.root.register(pluginId, descriptor, (input, context) => this.options.work.run(() => handler(input, context)));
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
