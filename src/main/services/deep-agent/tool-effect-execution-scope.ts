import type {AgentToolEffectStore} from './tool-effect-store';
import {ToolEffectReconciliationRequiredError} from './tool-effect-errors';

// Root and child middleware share a scope; old closures stay closed after drain.
const scopes = new WeakMap<AgentToolEffectStore, Map<string, ToolEffectExecutionScope>>();

class ToolEffectExecutionScope {
  private closed = false;
  private readonly pending = new Set<Promise<unknown>>();

  async run<T>(execute: () => Promise<T>): Promise<T> {
    if (this.closed) throw new ToolEffectReconciliationRequiredError('execution_stopped');
    const pending = Promise.resolve().then(execute);
    this.pending.add(pending);
    try {
      return await pending;
    } finally {
      this.pending.delete(pending);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.pending);
  }
}

export function getToolEffectExecutionScope(store: AgentToolEffectStore, runId: string): ToolEffectExecutionScope {
  let runs = scopes.get(store);
  if (runs === undefined) { runs = new Map(); scopes.set(store, runs); }
  let scope = runs.get(runId);
  if (scope === undefined) { scope = new ToolEffectExecutionScope(); runs.set(runId, scope); }
  return scope;
}

/** Abort the executor first, then wait before fencing leases or releasing its resources. */
export async function drainToolEffectExecutions(store: AgentToolEffectStore, runId: string): Promise<void> {
  const runs = scopes.get(store);
  const scope = runs?.get(runId);
  if (scope === undefined) return;
  await scope.close();
  if (runs?.get(runId) === scope) runs.delete(runId);
}
