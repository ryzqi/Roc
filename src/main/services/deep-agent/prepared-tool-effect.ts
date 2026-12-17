import { AsyncLocalStorage } from 'node:async_hooks';
import { createMiddleware } from 'langchain';
import type { RunCapabilityManifestV1, RunExecutionSnapshot } from '../../../shared/types';
import { assertCapabilityManifestToolContract, normalizeToolCallArgs } from './tool-protocol';
import type { EffectiveToolPolicy } from './model-tool-exposure';
import {toolGroupMiddlewareStateSchema} from './tools/groups';
import { normalizeFilesystemToolCall } from './filesystem-path-policy';
import { hashToolInput, type AgentToolEffectStore } from './tool-effect-store';
import { getToolEffectExecutionScope } from './tool-effect-execution-scope';
import { ROC_COMMAND_SESSION_TOOL_VERSION } from './command-tool-contract';
import { readDeepAgentsExecutionIdentity } from './deep-agents-execution-identity-adapter';
import {
  resolveToolAdmissionResources,
  ToolResourceCoordinator,
  type ToolAdmissionObserver
} from './tool-resource-coordinator';

export type PreparedToolEffect = Readonly<{ name: string; id: string | undefined; inputHash: string; signal: AbortSignal | undefined; tool: unknown; executionPath: string | undefined }>;
const prepared = new AsyncLocalStorage<PreparedToolEffect>();
export function requirePreparedToolExecutionPath(): string {
  const path = prepared.getStore()?.executionPath;
  if (path === undefined) throw new Error('command_session_execution_identity_missing');
  return path;
}
type PendingReadLease = {
  open: boolean;
  tracked: boolean;
  signal: AbortSignal | undefined;
  pending: Set<Promise<void>>;
};
const pendingReadLease = new AsyncLocalStorage<PendingReadLease>();
const resourceCoordinator = new ToolResourceCoordinator();

/**
 * Start an authorized read under the current admission lease. The returned promise
 * must represent the actual read, not a timeout/abort race; race the caller's wait
 * separately. Registration closes when the admission handler settles.
 */
export function registerPendingRead<T>(start: () => Promise<T>): Promise<T> {
  return registerPendingToolExecution(start);
}

/** Retain the admitted resources until the actual execution settles, including command sessions. */
export function registerPendingToolExecution<T>(start: () => Promise<T>): Promise<T> {
  const lease = pendingReadLease.getStore();
  if (lease === undefined) return Promise.reject(new Error('tool_admission_lease_missing'));
  if (!lease.open) return Promise.reject(new Error('tool_admission_lease_closed'));
  if (!lease.tracked) return Promise.reject(new Error('tool_admission_execution_scope_missing'));
  const pending = Promise.resolve().then(() => {
    // An async descendant may reach dispatch after cancellation or handler return.
    if (!lease.open) throw new Error('tool_admission_lease_closed');
    lease.signal?.throwIfAborted();
    return start();
  });
  const settled: Promise<void> = pending.then(
    () => { lease.pending.delete(settled); },
    () => { lease.pending.delete(settled); }
  );
  lease.pending.add(settled);
  return pending;
}

export function createPreparedToolEffectMiddleware() {
  return createMiddleware({ name: 'RocPreparedToolEffectMiddleware', wrapToolCall: (request, handler) => {
    const effect = Object.freeze({ name: request.toolCall.name, id: request.toolCall.id, tool: request.tool,
      executionPath: readDeepAgentsExecutionIdentity(request.runtime.configurable)?.executionPath,
      inputHash: hashToolInput(normalizeToolCallArgs(request.toolCall.name, request.toolCall.args)), signal: request.runtime.signal });
    return prepared.run(effect, () => handler(request));
  } });
}

export function createFinalToolGuardMiddleware(toolPolicy: EffectiveToolPolicy) {
  return createMiddleware({ name: 'RocFinalToolGuardMiddleware', stateSchema: toolGroupMiddlewareStateSchema, wrapToolCall: async (request, handler) => {
    const effect = prepared.getStore();
    if (effect === undefined) throw new Error('prepared_tool_effect_missing');
    effect.signal?.throwIfAborted();
    if (request.runtime.signal !== effect.signal || request.tool !== effect.tool || request.toolCall.id !== effect.id || request.toolCall.name !== effect.name) throw new Error('prepared_tool_effect_identity_changed');
    const policy = assertCapabilityManifestToolContract(toolPolicy, request);
    if (!toolPolicy.isToolInCurrentGroup(request.toolCall.name, request.state)) throw new Error(`tool_group_not_selected:${request.toolCall.name}`);
    if (policy.effectClass !== 'none' && policy.effectClass !== 'network_read' && hashToolInput(request.toolCall.args) !== effect.inputHash) throw new Error('prepared_tool_effect_input_changed');
    const path = normalizeFilesystemToolCall(request);
    if (!path.ok) throw new Error(path.error);
    return handler(request);
  } });
}

/** Shared across main/child builders and runs; leases cover the handler and registered reads. */
export function createToolAdmissionMiddleware(options: {
  runId: string;
  maxConcurrent: number;
  manifest: RunCapabilityManifestV1;
  workspaceHash: string | null;
  workspacePath: string | null;
  workspaceIdentity: RunExecutionSnapshot['workspaceIdentity'];
  researchProjectId: string | null | undefined;
  toolEffectStore?: AgentToolEffectStore;
  observeAdmission?: ToolAdmissionObserver;
}) {
  // Capture once: old middleware must stay closed even after drain removes the scope.
  const executionScope = options.toolEffectStore === undefined
    ? undefined
    : getToolEffectExecutionScope(options.toolEffectStore, options.runId);
  return createMiddleware({ name: 'RocToolAdmissionMiddleware', wrapToolCall: async (request, handler) => {
    // A child coordinates leaf calls; holding a leaf slot here would deadlock at limit one.
    if (request.toolCall.name === 'task') return handler(request);
    const controlPolicy = options.manifest.tools.find(tool => tool.modelVisibleName === request.toolCall.name);
    if (controlPolicy?.toolVersion === ROC_COMMAND_SESSION_TOOL_VERSION &&
        controlPolicy.canonicalIdentity === `builtin:${request.toolCall.name}` &&
        ['read_command', 'cancel_command'].includes(request.toolCall.name)) {
      // A session holds its original execution lease; its controls must remain reachable.
      // The final guard and session owner validation still apply to these exact builtins.
      return executionScope === undefined ? handler(request) : executionScope.run(async () => handler(request));
    }
    const signal = prepared.getStore()?.signal;
    return new Promise<Awaited<ReturnType<typeof handler>>>((resolve, reject) => {
      const lease: PendingReadLease = { open: false, tracked: executionScope !== undefined, signal, pending: new Set() };
      const execute = async () => {
        let releaseResources: (() => void) | undefined;
        try {
          const policy = options.manifest.tools.find(tool => tool.modelVisibleName === request.toolCall.name);
          if (policy === undefined) throw new Error('tool_admission_manifest_missing');
          const resourceRequest = await resolveToolAdmissionResources({
            policy,
            runId: options.runId,
            workspaceHash: options.workspaceHash,
            workspacePath: options.workspacePath,
            workspaceIdentity: options.workspaceIdentity,
            researchProjectId: options.researchProjectId,
            args: request.toolCall.args
          });
          releaseResources = await resourceCoordinator.acquire(
            resourceRequest.claims,
            signal,
            observation => options.observeAdmission?.({ ...observation, toolCallId: request.toolCall.id }),
            { key: options.runId, limit: options.maxConcurrent }
          );
          await resourceRequest.verifyWorkspaceIdentity();
          signal?.throwIfAborted();
          lease.open = true;
          const result = await pendingReadLease.run(lease, () => handler(request));
          // A partial result may return promptly while the tracked lifecycle drains.
          if (lease.pending.size > 0) resolve(result);
          return result;
        } catch (error) {
          if (lease.pending.size > 0) reject(error);
          throw error;
        } finally {
          lease.open = false;
          if (lease.pending.size > 0) await Promise.all(lease.pending);
          releaseResources?.();
        }
      };
      // Register before admission/dispatch, so run drain also covers late handlers
      // and reads first registered after drain began. Ordinary calls release first.
      const lifecycle = executionScope === undefined ? execute() : executionScope.run(execute);
      void lifecycle.then(resolve, reject);
    });
  } });
}
