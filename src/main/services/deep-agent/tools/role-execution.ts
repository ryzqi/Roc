import { AsyncLocalStorage } from 'node:async_hooks';
import type { ToolRole } from './roles';

export type ToolRoleExecution = Readonly<{runId: string; subagentId: string; role: ToolRole}>;

/** Host task invocation identity, never derived from model arguments or tool output. */
const executions = new AsyncLocalStorage<ToolRoleExecution>();

export function withToolRoleExecution<T>(identity: ToolRoleExecution, operation: () => T): T {
  if (!identity.runId.trim() || !identity.subagentId.trim()) throw new Error('run_child_role_identity_invalid');
  // Each task attempt gets a fresh key even after checkpoint recovery. Model history
  // restores discovery hints; runtime facts require fresh observations.
  return executions.run(Object.freeze({...identity}), operation);
}

export function readToolRoleExecution(): ToolRoleExecution | undefined {
  return executions.getStore();
}
