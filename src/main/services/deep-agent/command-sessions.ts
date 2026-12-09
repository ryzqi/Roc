import { realpathSync, statSync } from 'node:fs';
import type { RunCapabilityManifestV1 } from '../../../shared/types';
import { createCapabilityOperationContext, getCapabilityOperationContext, runWithCapabilityOperationContext } from '../../kernel/capability-operation-context';
import { ROC_COMMAND_SESSION_TOOL_VERSION, ROC_COMMAND_TOOL_CONTRACTS, type RocCommandProfile } from './command-tool-contract';
import { type CommandSessionOwner, type CommandSessionResult, type CommandSessionStore, type CommandSessionView } from './command-session-store';
import { registerPendingToolExecution } from './prepared-tool-effect';
import { hashToolInput, type AgentToolEffectStore } from './tool-effect-store';
import { ToolEffectReconciliationRequiredError } from './tool-effect-errors';

type ActiveCommand = { runId: string; controller: AbortController; pending: Promise<CommandSessionView>; failure?: unknown };
const activeCommands = new WeakMap<CommandSessionStore, Map<string, ActiveCommand>>();

/** Completion waits for accepted executions; an unknown effect cannot publish a completed run. */
export async function awaitCommandSessionsForRun(sessions: CommandSessionStore, runId: string): Promise<void> {
  await Promise.all([...activeCommands.get(sessions)?.values() ?? []].filter(command => command.runId === runId).map(command => command.pending));
  try { sessions.assertRunSettled(runId); }
  catch (error) { throw new ToolEffectReconciliationRequiredError(undefined, {cause: error}); }
}

/** One durable execution operation per accepted command, separate from its launch receipt. */
export class CommandSessions {
  private readonly active: Map<string, ActiveCommand>;
  constructor(private readonly options: {
    owner: Omit<CommandSessionOwner, 'executionPath'>;
    executionPath: () => string;
    manifest: RunCapabilityManifestV1;
    sessions: CommandSessionStore;
    effects: AgentToolEffectStore;
    signal: AbortSignal;
  }) {
    let active = activeCommands.get(options.sessions);
    if (active === undefined) { active = new Map(); activeCommands.set(options.sessions, active); }
    this.active = active;
  }

  async start(input: {
    command: string; cwd?: string; toolCallId: string; profile: RocCommandProfile; wait: 'started' | 'completion';
    prepare: () => Promise<(signal: AbortSignal) => Promise<CommandSessionResult>>;
  }): Promise<CommandSessionView> {
    const owner = this.owner();
    this.assertWorkspace();
    this.assertProfile(input.profile);
    this.options.signal.throwIfAborted();
    const args = {command: input.command, cwd: input.cwd ?? owner.workspacePath, profile: input.profile};
    const inputHash = hashToolInput(args);
    const prior = this.options.sessions.findCall(owner, input.toolCallId, inputHash, input.profile);
    if (prior !== undefined) return this.read({sessionId: prior.sessionId, wait: input.wait === 'completion'});
    // Native approval and grant validation complete before a session is accepted.
    const execute = await input.prepare();
    this.options.signal.throwIfAborted();
    this.assertWorkspace();
    const toolName = ROC_COMMAND_TOOL_CONTRACTS[input.profile].name;
    const effect = this.options.effects.beginOperation({
      runId: owner.runId, threadId: owner.threadId,
      executionPath: `${owner.executionPath}/command-session`, checkpointId: input.toolCallId, toolCallId: input.toolCallId,
      toolName, canonicalToolIdentity: `builtin:${toolName}:command_execution`, toolVersion: ROC_COMMAND_SESSION_TOOL_VERSION,
      args, effectClass: input.profile === 'trusted_host' ? 'host_execution' : 'isolated_execution',
      reconcileStrategy: 'manual_confirmation'
    });
    if (effect.kind === 'replay') throw new ToolEffectReconciliationRequiredError('command_session_record_missing');
    const lease = effect.lease;
    let session: CommandSessionView;
    try {
      session = this.options.sessions.create(owner, {toolCallId: input.toolCallId,
        operationId: lease.operationId, inputHash, toolName, profile: input.profile});
    } catch (error) {
      if (!this.options.effects.abandonReservation(lease, error)) throw new ToolEffectReconciliationRequiredError(undefined, {cause: error});
      throw error;
    }
    const controller = new AbortController();
    const abort = () => controller.abort(this.options.signal.reason);
    this.options.signal.addEventListener('abort', abort, {once: true});
    if (this.options.signal.aborted) abort();
    const context = createCapabilityOperationContext({...lease,
      recordReceipt: receipt => this.options.effects.recordReceipt(lease, receipt)});
    let accept!: () => void;
    let rejectAcceptance!: (reason: unknown) => void;
    const acceptance = new Promise<void>((resolve, reject) => { accept = resolve; rejectAcceptance = reject; });
    let started = false;
    const execution = registerPendingToolExecution(async () => {
      controller.signal.throwIfAborted();
      this.options.effects.markStarted(lease);
      started = true;
      const result = runWithCapabilityOperationContext(context, () => execute(controller.signal));
      accept();
      return await result;
    });
    const pending = execution.then(result => this.options.sessions.complete(owner, session.sessionId, result,
      () => this.options.effects.finishSuccess(lease, result)), error => {
      if (!started) {
        // No process was dispatched; retain a visible session tombstone without retrying it.
        const terminal = this.options.sessions.notStarted(owner, session.sessionId, lease.operationId,
          () => this.options.effects.abandonReservation(lease, error));
        accept();
        return terminal;
      }
      rejectAcceptance(error);
      return this.options.sessions.unknown(owner, session.sessionId,
        controller.signal.aborted ? 'command_session_cancelled_effect_unknown' : 'command_session_execution_unknown',
        () => this.options.effects.finishUnknown(lease, error));
    }).catch(error => {
      const failure = new ToolEffectReconciliationRequiredError(undefined, {cause: error});
      // A failed acknowledgement must never be exposed as successful completion.
      try { this.options.sessions.unknown(owner, session.sessionId, 'command_session_finalization_unknown',
        () => this.options.effects.finishUnknown(lease, error)); } catch { /* Existing lease remains fenced for recovery. */ }
      const active = this.active.get(session.sessionId);
      if (active !== undefined) active.failure = failure;
      rejectAcceptance(failure);
      throw failure;
    }).finally(() => {
      this.options.signal.removeEventListener('abort', abort);
      this.active.delete(session.sessionId);
    });
    this.active.set(session.sessionId, {runId: owner.runId, controller, pending});
    // The pending execution is already retained by the admission lifecycle. Handle
    // rejection here too, since a caller may choose to return after acceptance.
    void pending.catch(() => undefined);
    await acceptance;
    // A known unstarted command is a terminal result, not an unknown launch effect.
    if (!started) return pending;
    const launch = getCapabilityOperationContext();
    if (launch !== undefined) {
      launch.recordReceipt({schemaVersion: 1, kind: 'capability', phase: 'provider_confirmed',
        capabilityName: 'command.session.accept', capabilityVersion: ROC_COMMAND_SESSION_TOOL_VERSION,
        idempotencyKey: launch.idempotencyKey, providerReceiptId: session.sessionId, evidenceHash: inputHash});
      launch.markSideEffectPublished();
    }
    return input.wait === 'completion' ? pending : this.options.sessions.read(owner, session.sessionId);
  }

  async read(input: {sessionId: string; wait: boolean}): Promise<CommandSessionView> {
    const session = this.inspect(input.sessionId);
    const active = this.active.get(input.sessionId);
    if (active?.failure !== undefined) throw active.failure;
    if (session.state === 'running' && active === undefined) {
      return this.options.sessions.unknown(this.owner(), input.sessionId, 'command_session_interrupted');
    }
    return input.wait && active !== undefined ? active.pending : session;
  }

  async cancel(input: {sessionId: string}): Promise<CommandSessionView> {
    this.inspect(input.sessionId);
    const session = this.options.sessions.requestCancellation(this.owner(), input.sessionId);
    this.active.get(input.sessionId)?.controller.abort(new Error('command_session_cancel_requested'));
    return session;
  }

  private owner(): CommandSessionOwner {
    return {...this.options.owner, executionPath: this.options.executionPath()};
  }

  private inspect(id: string): CommandSessionView {
    this.assertWorkspace();
    const session = this.options.sessions.read(this.owner(), id);
    this.assertProfile(session.profile);
    return session;
  }

  private assertProfile(profile: RocCommandProfile): void {
    const name = ROC_COMMAND_TOOL_CONTRACTS[profile].name;
    if (!this.options.manifest.tools.some(tool => tool.modelVisibleName === name && tool.canonicalIdentity === `builtin:${name}` &&
      tool.toolVersion === ROC_COMMAND_SESSION_TOOL_VERSION)) throw new Error('command_session_profile_not_authorized');
  }

  private assertWorkspace(): void {
    const owner = this.options.owner;
    if (owner.manifestHash !== this.options.manifest.manifestHash) throw new Error('command_session_manifest_changed');
    const path = realpathSync(owner.workspacePath), stat = statSync(path);
    if (path !== owner.workspacePath || String(stat.dev) !== owner.workspaceDev || String(stat.ino) !== owner.workspaceIno) {
      throw new Error('command_session_workspace_changed');
    }
  }
}
