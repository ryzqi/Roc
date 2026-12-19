import { isRecord } from '../../../shared/records';
import { getLogContext, withLogContext, type PluginLogger } from '../../services/log-record';
import { logAgentRunEvent } from './run-logging';
import { Buffer } from 'node:buffer';
import type { ChatResumeDecision } from '../../../shared/types';
import { chatRunModeSchema, chatStartRunRequestSchema, type ChatChangeRunInputRequest, type ChatCorrectRunRequest,
  type ChatRunInputsRequest } from '../../../shared/schemas/chat';

import type {
  ActiveChatRun,
  AgentCapabilityPreview,
  AgentRuntimeStatus,
  ChatCancelRunResult,
  ChatRunEventsReplayRequest,
  ChatRunEventsReplayResult,
  ChatRunEventsReplayPage,
  ChatRunEvent,
  ChatResumeRunRequest,
  ChatResumeRunResult,
  ChatStartRunRequest,
  ChatStartRunResult,
  ChatValidatedAttachment,
  EnabledCapabilities,
  SessionMessageEntry,
  SessionMessageSearchRequest,
  SessionMessageSearchResult,
  TaskEvent,
  TaskRun,
  WorkflowHint,
  Workspace,
  RunExecutionSnapshot,
  ResearchStage,
  TaskAcceptance,
  RunCapabilityManifestV1,
  McpToolContractV1
} from '../../../shared/types';
import {
  DEFAULT_MODEL_OUTPUT_TOKENS
} from '../../../shared/model-context';
import type { RocEventBus } from '../../kernel/types';
import type { ExecutionGrantBroker } from '../../services/deep-agent/execution-grant-broker';
import { hashToolInput } from '../../services/deep-agent/tool-effect-store';
import { buildRunSummary } from '../../services/deep-agent/context/run-summary';
import { resolveRuntimeWorkspaceIdentity } from '../../services/deep-agent/context/workspace-scope';
import { toRunFailure } from '../../services/deep-agent/error-mapping';
import { ToolEffectReconciliationRequiredError } from '../../services/deep-agent/tool-effect-errors';
import { unwrapMiddlewareError } from '../../services/forge-guardrails/middleware/middleware-error';
import { redact } from '../../services/deep-agent/redaction';
import { RocDomainError } from '../../services/errors';
import type { RunFailure } from '../../services/deep-agent/types';
import type { PilotRunCoordinator } from '../../services/deep-agent/pilot-run';
import type { PilotDecision } from '../../services/deep-agent/pilot-gate';
import type { ToolAdmissionObservation } from '../../services/deep-agent/tool-resource-coordinator';
import type { ModelInvocationObservation } from '../../services/deep-agent/run-usage-observer';
import { runDiagnosticsSchema, type RunDiagnostics, type RunDiagnosticsRequest } from '../../../shared/schemas/run-diagnostics';
import type { PilotOptInRequest, PilotStatus } from '../../../shared/schemas/harness-pilot';
import { derivePilotRequest, restrictManifestForPilot } from './pilot-profile';
import { RetryTelemetry } from '../../services/deep-agent/retry-telemetry';
import { classifyFailure } from '../../services/deep-agent/structured-failure';
import { prepareChatAttachments } from './chat-attachments';
import { AgentActiveRunLifecycle } from './active-run-lifecycle';
import type { AgentModelFactoryAdapter, AgentModelHandle } from './model-factory-adapter';
import type { AgentDeepAgentExecution, RunOutcome } from './agent-execution';
import { createRunInterruptedEvents, assertCurrentApprovalPayload, type PendingInterrupt } from './interrupt-projection';
import { agentRunEventLogMaxEventBytes, type AgentRunEventLog } from './run-event-log';
import { bindMcpToolContracts, compileRunCapabilityManifest } from './run-capability-manifest';
import {
  createChatStartRunRequestFromSnapshot,
  createRunModelConfig,
  readWorkflowHintFromSnapshot,
  toRunExecutionMode
} from './run-execution-snapshot';
import type { RunExecutionSnapshotSeed } from './run-execution-snapshot';
import type { AgentSessionRepository, ResumeDispatchAudit } from './session-repository';
import {
  AgentRunTelemetryAccumulator,
  assertAgentRunTelemetryIdentity,
  calculateAgentRunTelemetryDurationMs,
  type AgentModelUsageTelemetry,
  type AgentRunTelemetryV1
} from './run-telemetry';
import { toRecoveryDecision } from './recovery-policy';
import { maxRetryWaitMs as defaultMaxRetryWaitMs } from './recovery-policy';
import type {
  AgentLifecycleHookEmitter,
  DeepAgentExecutionResult
} from './runtime-types';
import {
  createBlockedAgentRuntimeStatus,
  createTaskEventFromAssistantBlock,
  resolveNewRunThreadKind
} from './runtime-helpers';
import { parseShellAllowedCommands } from '../../services/deep-agent/shell-policy-core';
import type { ResearchProof, TaskVerificationContext } from '../../services/deep-agent/task-contract-store';
import type { EffectReconciliationService, EffectReconciliationResult } from '../../services/deep-agent/effect-reconciliation-service';

export const agentChatRunEventType = 'agent.chat.run-event';

export type AgentCapabilityPreviewProvider = (input: {
  explicitSkillIds?: ChatStartRunRequest['explicitSkillIds'];
  mode: ChatStartRunRequest['mode'];
  requestedCapabilities: EnabledCapabilities;
  shellAllowedCommands?: readonly string[];
  trustedHostAvailable?: boolean;
  runtimeStatus: AgentRuntimeStatus;
  workflowHint: WorkflowHint;
  researchProjectId?: string | null;
}) => Promise<AgentCapabilityPreview>;

export type AgentMcpContractDiscoveryProvider = (input: {
  manifest: RunCapabilityManifestV1;
}) => Promise<readonly McpToolContractV1[]>;

// LangGraph routes these values to the interrupt owner. Research gates also
// consume revise decisions and the artifact/search-plan bindings they carry.
type AgentResumeValue = { decisions: ChatResumeDecision[] } | { answer: string };

type AgentResumePayload = Record<string, AgentResumeValue>;

export type AgentDeepAgentExecutor = {
  execute(input: {
    snapshot: RunExecutionSnapshot;
    resumePayload?: AgentResumePayload;
    resumeFromCheckpoint?: boolean;
    run: TaskRun;
    modelHandle: AgentModelHandle;
    abortSignal: AbortSignal;
    observeModelUsage: (usage: AgentModelUsageTelemetry) => void;
    observeToolAdmission?: (observation: ToolAdmissionObservation) => void;
    observeModelInvocation?: (observation: ModelInvocationObservation) => void;
    observeRuntimeEvent?: (event: ChatRunEvent) => void;
    validatedAttachments?: ChatValidatedAttachment[];
  }): AgentDeepAgentExecution | Promise<AgentDeepAgentExecution>;
};

type ExecuteRunInput = {
  executionStream?: AgentDeepAgentExecution;
  runId: string;
  providerId: string;
  modelId: string;
  mode: ChatStartRunRequest['mode'];
  input: string;
  request: ChatStartRunRequest;
  resumePayload?: AgentResumePayload;
  resumeFromCheckpoint?: boolean;
  run: TaskRun;
  modelHandle: AgentModelHandle;
  abortSignal: AbortSignal;
  threadId: string;
  validatedAttachments?: ChatValidatedAttachment[];
  workflowHint: ChatStartRunRequest['workflowHint'] | null;
  enabledCapabilities: EnabledCapabilities;
  snapshot: RunExecutionSnapshot;
};

export type AgentPluginRuntimeOptions = {
  repository: AgentSessionRepository;
  executionGrantBroker: ExecutionGrantBroker;
  eventBus: RocEventBus;
  modelFactory: AgentModelFactoryAdapter;
  deepAgentExecutor?: AgentDeepAgentExecutor;
  lifecycleHooks?: AgentLifecycleHookEmitter;
  capabilityPreviewProvider?: AgentCapabilityPreviewProvider;
  mcpContractDiscoveryProvider?: AgentMcpContractDiscoveryProvider;
  pluginId?: string;
  maxRetryWaitMs?: number;
  logger?: Pick<PluginLogger, 'event'>;
  runEventLog?: AgentRunEventLog;
  status?: AgentRuntimeStatus;
  statusProvider?: () => AgentRuntimeStatus;
  workspaceProvider?: () => Promise<Workspace | null>;
  researchProjectProvider?: (projectId: string) => Promise<{ workspacePath: string | null } | null>;
  researchStageProofProvider?: (projectId: string, stage: ResearchStage) => Promise<ResearchProof>;
  /** P6-04: absent means the pilot is not wired in this composition (tests, blocked runtimes). */
  pilot?: PilotRunCoordinator;
  effectReconciliationService?: Pick<EffectReconciliationService, 'reconcileRun'>;
};

async function bestEffort(
  operation: () => Promise<void> | void,
  onFailure: (error: unknown) => void
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    try {
      onFailure(error);
    } catch {
      // Failure reporting is terminal best-effort work; it must not recurse.
    }
  }
}

function readNotificationRunId(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.runId !== 'string') {
    return undefined;
  }
  return value.runId;
}

function summarizeNotificationError(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : String(error);
    return redact(message).slice(0, 300);
  } catch {
    return 'notification_error_summary_unavailable';
  }
}

export class AgentPluginRuntime {
  private readonly activeRunLifecycle: AgentActiveRunLifecycle;
  private readonly runTelemetry = new Map<string, AgentRunTelemetryAccumulator>();
  private readonly effectReconciliations = new Set<string>();
  private readonly resumePreparations = new Set<string>();
  private readonly pluginId: string;

  constructor(private readonly options: AgentPluginRuntimeOptions) {
    if (options.executionGrantBroker === undefined) throw new Error('execution_grant_broker_required');
    this.pluginId = options.pluginId === undefined ? '@roc/plugin-agent' : options.pluginId;
    this.activeRunLifecycle = new AgentActiveRunLifecycle((error, runId) => this.handlePendingRunRejected(error, runId));
  }

  getStatus(): AgentRuntimeStatus {
    if (this.options.statusProvider !== undefined) {
      return this.options.statusProvider();
    }
    if (this.options.status !== undefined) {
      return this.options.status;
    }
    return createBlockedAgentRuntimeStatus();
  }

  async getCapabilityPreview(input: {
    explicitSkillIds?: ChatStartRunRequest['explicitSkillIds'];
    mode: ChatStartRunRequest['mode'];
    requestedCapabilities: EnabledCapabilities;
    shellAllowedCommands?: readonly string[];
    trustedHostAvailable?: boolean;
    workflowHint?: WorkflowHint;
    researchProjectId?: string | null;
  }): Promise<AgentCapabilityPreview> {
    if (this.options.capabilityPreviewProvider === undefined) {
      throw new Error('agent_capability_preview_unavailable');
    }
    return await this.options.capabilityPreviewProvider({
      explicitSkillIds: input.explicitSkillIds,
      mode: input.mode,
      requestedCapabilities: input.requestedCapabilities,
      shellAllowedCommands: input.shellAllowedCommands,
      trustedHostAvailable: input.trustedHostAvailable,
      runtimeStatus: this.getStatus(),
      workflowHint: input.workflowHint === undefined ? null : input.workflowHint,
      researchProjectId: input.researchProjectId === undefined ? null : input.researchProjectId
    });
  }

  private async bindMcpContracts(preview: AgentCapabilityPreview): Promise<AgentCapabilityPreview> {
    if (!preview.manifest.tools.some((tool) => tool.provenance.kind === 'mcp')) {
      return preview;
    }
    const discover = this.options.mcpContractDiscoveryProvider;
    if (discover === undefined) {
      throw new Error('mcp_contract_discovery_unavailable');
    }
    const contracts = await discover({ manifest: preview.manifest });
    return {
      ...preview,
      manifest: bindMcpToolContracts(preview.manifest, contracts)
    };
  }

  startRun(request: ChatStartRunRequest): Promise<ChatStartRunResult> {
    return this.activeRunLifecycle.admit((controller, handOff) => this.prepareStartRun(request, controller, handOff));
  }

  private async prepareStartRun(request: ChatStartRunRequest, abortController: AbortController, handOff: () => void): Promise<ChatStartRunResult> {
    const signal = abortController.signal;
    chatRunModeSchema.parse(request.mode);
    const inlineTextPolish = request.workflowHint === 'inline_text_polish';
    if (inlineTextPolish) request = chatStartRunRequestSchema.parse(request);
    if (typeof request.threadId === 'string') this.options.repository.assertThreadAcceptsRun(request.threadId);
    const input = request.input.trim();
    if (input.length === 0) {
      throw new Error('chat_input_empty');
    }
    const dispatchKey = resolveDispatchKey(request);
    if (dispatchKey !== null) {
      const existingRun = this.options.repository.findRunByDispatchKey(dispatchKey);
      if (existingRun !== null) {
        return toExistingRunStartResult(this.options.repository, existingRun, request);
      }
    }
    const modelHandle = await this.options.modelFactory.createDefaultModelHandle({
      maxOutputTokens: DEFAULT_MODEL_OUTPUT_TOKENS
    });
    signal.throwIfAborted();
    const shellAllowedCommands = parseShellAllowedCommands({
      commands: request.shellAllowedCommands,
      mode: request.mode,
      taskSource: request.taskSource === undefined ? null : request.taskSource
    });
    const capabilityPreview = await this.getRunCapabilityPreview({
      explicitSkillIds: request.explicitSkillIds,
      mode: request.mode,
      requestedCapabilities: request.enabledCapabilities,
      shellAllowedCommands,
      trustedHostAvailable: request.taskSource !== 'background_schedule' && request.workflowHint == null,
      workflowHint: request.workflowHint === undefined ? null : request.workflowHint,
      modelHandle,
      researchProjectId: request.researchProjectId === undefined ? null : request.researchProjectId
    });
    signal.throwIfAborted();
    // P6-04: the pilot gate reads the frozen manifest, not a caller-supplied claim. The task id is
    // the submission hash, so the same request always lands in the same deterministic bucket.
    const submissionHash = hashToolInput(request);
    const pilot = inlineTextPolish ? null : this.planPilotRun(submissionHash, capabilityPreview.manifest);
    const narrowedPreview = pilot === null
      ? capabilityPreview
      : narrowPreviewForPilot(capabilityPreview, pilot.manifest, pilot.removedTools);
    const effectivePreview = await this.bindMcpContracts(narrowedPreview);
    signal.throwIfAborted();
    const preparedAttachments = await prepareChatAttachments(request.attachments);
    signal.throwIfAborted();
    const workspace = inlineTextPolish ? null : await this.resolveRunWorkspace(request);
    // From this fence through the initial commit and activation there is no await.
    signal.throwIfAborted();
    const explicitSkillIds = normalizeExplicitSkillIds(request.explicitSkillIds, effectivePreview.manifest);
    let run: TaskRun;
    try {
      run = this.options.repository.createTaskRun({
        attachments: preparedAttachments.metadata.length === 0 ? undefined : preparedAttachments.metadata,
        capabilityPreview: effectivePreview,
        snapshot: createRunExecutionSnapshotSeed({
          // The narrowed preview is the only manifest source here, so the frozen snapshot and the
          // preview cannot disagree (the repository rejects exactly that mismatch).
          capabilityPreview: effectivePreview,
          dispatchKey,
          explicitSkillIds,
          modelHandle,
          request,
          shellAllowedCommands,
          workspace
        }),
        threadKind: resolveNewRunThreadKind(request),
        threadId: typeof request.threadId === 'string' ? request.threadId : undefined,
        researchProjectId: request.researchProjectId,
        userInput: input
      });
    } catch (error) {
      if (dispatchKey === null) {
        throw error;
      }
      const existingRun = this.options.repository.findRunByDispatchKey(dispatchKey);
      if (existingRun === null) {
        throw error;
      }
      return toExistingRunStartResult(this.options.repository, existingRun, request);
    }
    const dispatchedRun = this.options.repository.transitionRun({
      endedAt: null,
      runId: run.id,
      status: 'dispatch_pending'
    });
    const snapshot = this.options.repository.getRunExecutionSnapshot(run.id);
    this.options.repository.taskContracts.assertMatchesSnapshot(run.id, snapshot.taskContract);
    if (pilot !== null && pilot.decision.start) {
      // Pilot bookkeeping is best-effort: an enrollment write failure must not strand the run
      // in dispatch_pending without an event.
      try {
        this.options.pilot?.attach({ runId: run.id, taskId: submissionHash, decision: pilot.decision });
      } catch (error) {
        this.options.logger?.event({
          level: 'warn', eventName: 'agent.pilot.grant_record_failed', message: 'Pilot grant could not be recorded.',
          runId: run.id, threadId: run.threadId, metadata: { errorCode: toRunFailure(error).code }
        });
      }
    }
    const normalizedRequest = createChatStartRunRequestFromSnapshot(snapshot, dispatchedRun);
    this.activeRunLifecycle.activate({
      abortController,
      runId: run.id,
      request: normalizedRequest,
      threadId: dispatchedRun.threadId
    });
    // The active registry now owns the controller. Notifications can re-enter shutdown.
    handOff();
    const result: ChatStartRunResult = {
      runId: run.id,
      mode: request.mode,
      threadId: dispatchedRun.threadId,
      providerId: modelHandle.providerId,
      modelId: modelHandle.modelId,
      createdAt: run.startedAt
    };
    await this.publish('agent.run.started', {
      ...result,
      enabledCapabilities: snapshot.capabilityManifest.resolvedCapabilities,
      userInput: input,
      workflowHint: snapshot.workflowHint,
      capabilityPreview: effectivePreview
    });
    signal.throwIfAborted();
    const started: Extract<ChatRunEvent, { type: 'run_started' }> = {
      type: 'run_started',
      runId: result.runId,
      mode: snapshot.mode,
      threadId: result.threadId,
      providerId: result.providerId,
      modelId: result.modelId,
      createdAt: result.createdAt
    };
    logAgentRunEvent(this.options.logger, started);
    await this.publish(agentChatRunEventType, started);
    signal.throwIfAborted();
    this.activeRunLifecycle.schedule(run.id, () => {
      if (!this.activeRunLifecycle.isActive(run.id)) {
        return;
      }
      const executingRun = this.options.repository.beginRunExecution(run.id);
      if (executingRun === null) {
        return;
      }
      return this.executeRun({
        enabledCapabilities: snapshot.capabilityManifest.resolvedCapabilities,
        input,
        modelId: modelHandle.modelId,
        mode: request.mode,
        providerId: modelHandle.providerId,
        runId: run.id,
        request: normalizedRequest,
        abortSignal: abortController.signal,
        modelHandle,
        run: executingRun,
        snapshot,
        threadId: executingRun.threadId,
        validatedAttachments: preparedAttachments.attachments,
        workflowHint: readWorkflowHintFromSnapshot(snapshot.workflowHint)
      });
    });
    return result;
  }

  /**
   * P6-04: decide the pilot before the run row exists, using the manifest the harness would freeze.
   * A starting pilot narrows that manifest to its profile, and the narrowed manifest is what the
   * snapshot, the preview and the telemetry all see — one manifest, not a labelled copy.
   */
  private planPilotRun(
    taskId: string,
    manifest: RunCapabilityManifestV1
  ): PilotPlan | null {
    const pilot = this.options.pilot;
    if (pilot === undefined) {
      return null;
    }
    const settings = pilot.settings();
    if (!settings.enabled) {
      // Nothing to check beyond the refusal reason, and the manifest must stay byte-identical.
      return { decision: pilot.plan(derivePilotRequest(manifest, taskId)), manifest, removedTools: [] };
    }
    // A pilot profile *is* the surface it runs with, so the manifest is narrowed first and the
    // decision is taken on that narrowed surface. Deciding on the full manifest would refuse every
    // run that merely has an effectful tool bound, which is most of them.
    const restricted = restrictManifestForPilot(manifest, settings.profile);
    const decision = pilot.plan(derivePilotRequest(restricted.manifest, taskId));
    return decision.start
      ? { decision, manifest: restricted.manifest, removedTools: restricted.removedTools }
      : { decision, manifest, removedTools: [] };
  }

  /**
   * P6-04 surfaces. The pilot is opt-in, so reading it must work even when it is not wired; only
   * mutating calls fail, and they fail by name instead of pretending success.
   */
  getPilotStatus(): PilotStatus {
    return this.requirePilot().status();
  }

  enablePilot(request: PilotOptInRequest): PilotStatus {
    return this.requirePilot().enable(request);
  }

  rollbackPilot(): PilotStatus {
    return this.requirePilot().rollback();
  }

  private requirePilot(): PilotRunCoordinator {
    const pilot = this.options.pilot;
    if (pilot === undefined) {
      throw new Error('agent_pilot_unavailable');
    }
    return pilot;
  }

  async cancelRun(input: { runId: string }): Promise<ChatCancelRunResult> {
    if (this.resumePreparations.has(input.runId)) throw new Error('chat_resume_in_progress');
    const live = this.activeRunLifecycle.isActive(input.runId);
    if (this.activeRunLifecycle.isStopping(input.runId)) return { runId: input.runId, cancelled: false };
    const run = this.options.repository.findRun(input.runId);
    if (run === null || (!live && run.status !== 'waiting_user')) return { runId: input.runId, cancelled: false };
    const snapshot = this.options.repository.getRunExecutionSnapshot(input.runId);
    const telemetry = this.getOrCreateRunTelemetry(run, snapshot);
    if (!live) {
      // Startup restores the durable approval, not an executor. Claim it before
      // the first await so repeated stops share the same terminal transition.
      this.activeRunLifecycle.activate({ runId: run.id, threadId: run.threadId,
        request: createChatStartRunRequestFromSnapshot(snapshot, run), abortController: new AbortController() });
    }
    const cancellation = await this.activeRunLifecycle.cancel(input.runId);
    if (cancellation === null) {
      return {
        runId: input.runId,
        cancelled: false
      };
    }
    const endedAt = new Date().toISOString();
    const durationMs = calculateAgentRunTelemetryDurationMs(run.startedAt, endedAt);
    telemetry.markTerminal({
      status: 'cancelled',
      durationMs,
      errorCode: null,
      retryable: null,
      cancelSource: 'user_cancelled'
    });
    let terminal: ReturnType<AgentSessionRepository['cancelRunAtomically']>;
    try {
      terminal = this.options.repository.cancelRunAtomically({
        endedAt,
        runId: input.runId,
        telemetry: telemetry.snapshot()
      });
    } catch (error) {
      this.finishRunLifecycle(input.runId);
      throw error;
    }
    this.finishRunLifecycle(input.runId);
    const cancelled: Extract<ChatRunEvent, { type: 'run_cancelled' }> = {
      type: 'run_cancelled', runId: terminal.run.id, threadId: terminal.run.threadId, reason: 'user_cancelled'
    };
    await this.afterTerminal(input.runId, 'terminal_log', () => logAgentRunEvent(this.options.logger, cancelled));
    // A cancellation is not a pilot failure: the breaker only opens on exhaustion or real failures.
    await this.afterTerminal(input.runId, 'pilot_outcome', () => {
      this.options.pilot?.recordOutcome({ runId: input.runId, status: 'cancelled', errorCode: null });
    });
    await this.saveTerminalHandoff(input.runId, 'cancelled', 'Run cancelled before all acceptance checks completed.');
    void this.publish('agent.run.cancelled', {
      runId: terminal.run.id,
      threadId: terminal.run.threadId,
      reason: 'user_cancelled'
    });
    void this.publishChatRunEventBestEffort(cancelled, false);
    void this.emitSessionEndBestEffort({
      runId: input.runId,
      threadId: cancellation.metadata.threadId,
      request: cancellation.metadata.request,
      signal: cancellation.abortController.signal,
      status: 'cancelled',
      error: null
    });
    return {
      runId: input.runId,
      cancelled: true
    };
  }

  async resumeRun(request: ChatResumeRunRequest): Promise<ChatResumeRunResult> {
    if (this.effectReconciliations.has(request.runId)) throw new Error('agent_effect_reconciliation_in_progress');
    if (this.resumePreparations.has(request.runId)) throw new Error('chat_resume_in_progress');
    if (this.activeRunLifecycle.hasPendingRun(request.runId) || this.activeRunLifecycle.isStopping(request.runId)) {
      throw new Error('agent_run_execution_settling');
    }
    this.resumePreparations.add(request.runId);
    try {
      return await this.activeRunLifecycle.admit((controller, handOff) => withLogContext({
        runId: request.runId, threadId: request.threadId,
        traceId: getLogContext()?.traceId ?? request.runId
      }, async () => {
        try {
          return await this.prepareRunResume(request, controller, handOff);
        } catch (error) {
          this.options.logger?.event({
            level: 'warn', eventName: 'agent.recovery.dispatch_failed', message: 'Agent resume dispatch failed.',
            metadata: { kind: request.kind, errorCode: toRunFailure(error).code }
          });
          throw error;
        }
      }));
    } finally {
      this.resumePreparations.delete(request.runId);
    }
  }

  private async prepareRunResume(request: ChatResumeRunRequest, abortController: AbortController, handOff: () => void): Promise<ChatResumeRunResult> {
    this.options.repository.assertRunMayExecute(request.runId);
    if (request.kind === 'checkpoint') return await this.resumeCheckpointRun(request, abortController, handOff);
    const signal = abortController.signal;
    const pendingInterrupts = this.resolvePendingInterrupts(request.runId);
    if (pendingInterrupts.length === 0) {
      throw new Error('chat_resume_no_pending_interrupt');
    }
    const pendingInterrupt = pendingInterrupts.find((interrupt) => interrupt.interruptId === request.interruptId);
    if (pendingInterrupt === undefined) {
      throw new Error('chat_resume_interrupt_mismatch');
    }
    assertCurrentApprovalPayload(pendingInterrupt.payload);
    if (request.kind !== pendingInterrupt.payload.kind) {
      throw new Error('chat_resume_interrupt_kind_mismatch');
    }
    const run = this.options.repository.getRun(request.runId);
    if (run.threadId !== request.threadId) {
      throw new Error('chat_resume_thread_mismatch');
    }
    if (run.status !== 'waiting_user') {
      throw new Error('chat_resume_run_not_waiting_user');
    }
    if (run.modelId === null) {
      throw new Error('chat_resume_run_missing');
    }
    const ownerVerification = this.options.repository.verifyMixedThreadCheckpointOwner(run);
    if (ownerVerification !== null) {
      await ownerVerification;
      signal.throwIfAborted();
    }
    const snapshot = this.options.repository.getRunExecutionSnapshot(run.id);
    this.options.repository.taskContracts.assertMatchesSnapshot(run.id, snapshot.taskContract);
    this.options.repository.taskContracts.assertHandoffCanResume(run.id, request.threadId, request.interruptId);
    await this.validateResumeProject(snapshot);
    signal.throwIfAborted();
    const modelHandle = await this.options.modelFactory.createModelHandleByProviderAndModel({
      providerId: snapshot.model.providerId,
      modelId: snapshot.model.modelId,
      maxOutputTokens: snapshot.modelConfig.maxOutputTokens
    });
    signal.throwIfAborted();
    if (modelHandle.providerId !== snapshot.model.providerId || modelHandle.modelId !== snapshot.model.modelId) {
      throw new Error('run_execution_snapshot_model_mismatch');
    }
    if (this.options.deepAgentExecutor === undefined) {
      throw new Error('agent_deep_agent_executor_missing');
    }
    const deepAgentExecutor = this.options.deepAgentExecutor;
    const telemetry = this.getOrCreateRunTelemetry(run, snapshot);
    const resumeValue: AgentResumeValue =
      request.kind === 'approval' ? { decisions: request.decisions } : { answer: request.answer };
    const resumePayload: AgentResumePayload = {
      ...this.options.repository.getRecordedResumePayload(run.id),
      [request.interruptId]: resumeValue
    };
    const resumeAudit: ResumeDispatchAudit =
      request.kind === 'approval'
        ? {
            type: 'approval_decision',
            payload: {
              interruptId: request.interruptId,
              decisions: request.decisions
            }
          }
        : {
            type: 'human_question_answered',
            payload: {
              interruptId: request.interruptId,
              answer: request.answer
            },
            sessionMessage: {
              content: request.answer,
              workspaceHash: null
            }
          };
    let resumed: { event: TaskEvent; run: TaskRun; stream: AgentDeepAgentExecution };
    try {
      resumed = await this.options.repository.dispatchResume({
        audit: resumeAudit,
        signal,
        interruptId: request.interruptId,
        openStream: async (dispatchedRun) =>
          requireAgentExecution(
            await deepAgentExecutor.execute({
              abortSignal: abortController.signal,
              modelHandle,
              observeModelUsage: usage => telemetry.observeModelUsage(usage),
              observeToolAdmission: observation => telemetry.observeToolAdmission({ ...observation,
                endOffsetMs: Math.max(0, Date.now() - Date.parse(run.startedAt)) }),
              observeModelInvocation: observation => this.observeModelInvocation(telemetry, observation, run),
              observeRuntimeEvent: event => telemetry.observeEvent(event,
                Math.max(0, Date.now() - Date.parse(run.startedAt))),
              resumePayload,
              run: dispatchedRun,
              snapshot
            })
          ),
        runId: run.id
      });
      signal.throwIfAborted();
      this.options.repository.taskContracts.clearHandoff(run.id);
    } catch (error) {
      abortController.abort();
      throw error;
    }
    const executionStream = resumed.stream;
    const resumedRun = resumed.run;
    const resumedRequest = createChatStartRunRequestFromSnapshot(snapshot, resumedRun);
    this.activeRunLifecycle.activate({
      abortController,
      runId: run.id,
      request: resumedRequest,
      threadId: resumedRun.threadId
    });
    handOff();
    const resumedAt = new Date().toISOString();
    const result: ChatResumeRunResult = {
      runId: run.id,
      threadId: run.threadId,
      resumedAt
    };
    const remainingInterrupts = pendingInterrupts.filter(
      (interrupt) => interrupt.interruptId !== request.interruptId
    );
    this.activeRunLifecycle.replacePendingInterrupts(run.id, remainingInterrupts);
    await this.publish('agent.run.resumed', result);
    signal.throwIfAborted();
    await this.publishChatRunEvent({
      type: 'run_resumed',
      runId: run.id,
      threadId: run.threadId,
      interruptId: pendingInterrupt.interruptId
    });
    signal.throwIfAborted();
    await this.publishTaskEvent(resumed.event);
    signal.throwIfAborted();
    const pendingRun = this.executeRun({
      abortSignal: abortController.signal,
      enabledCapabilities: snapshot.capabilityManifest.resolvedCapabilities,
      input: resumedRun.userInput,
      mode: resumedRequest.mode,
      modelHandle,
      modelId: modelHandle.modelId,
      providerId: modelHandle.providerId,
      request: resumedRequest,
      executionStream,
      resumePayload,
      run: resumedRun,
      runId: run.id,
      snapshot,
      threadId: resumedRun.threadId,
      workflowHint: readWorkflowHintFromSnapshot(snapshot.workflowHint)
    });
    this.activeRunLifecycle.trackPendingRun(run.id, pendingRun);
    return result;
  }

  private async resumeCheckpointRun(
    request: Extract<ChatResumeRunRequest, { kind: 'checkpoint' }>,
    abortController: AbortController,
    handOff: () => void
  ): Promise<ChatResumeRunResult> {
    const signal = abortController.signal;
    const run = this.options.repository.getRun(request.runId);
    if (run.threadId !== request.threadId) throw new Error('chat_resume_thread_mismatch');
    if (run.status !== 'interrupted') throw new Error('chat_resume_run_not_interrupted');
    if (run.modelId === null) throw new Error('chat_resume_run_missing');
    if (!this.options.repository.hasCheckpoint(run.id)) throw new Error('task_handoff_checkpoint_missing');
    await this.options.repository.assertCheckpointResumeThreadHead(run);
    signal.throwIfAborted();
    const snapshot = this.options.repository.getRunExecutionSnapshot(run.id);
    this.options.repository.taskContracts.assertMatchesSnapshot(run.id, snapshot.taskContract);
    await this.validateResumeProject(snapshot);
    signal.throwIfAborted();
    const previousReport = this.options.repository.taskContracts.readReport(run.id);
    const refreshedReport = await this.options.repository.taskContracts.refreshReport(run.id, this.createTaskVerificationContext({
      response: null,
      workspacePath: snapshot.workspace?.path ?? null,
      researchProjectId: snapshot.researchProjectId ?? null
    }));
    signal.throwIfAborted();
    if (refreshedReport !== null && hashToolInput(refreshedReport) !== hashToolInput(previousReport)) {
      await this.publishTaskAcceptance(refreshedReport);
    }
    signal.throwIfAborted();
    const modelHandle = await this.options.modelFactory.createModelHandleByProviderAndModel({
      providerId: snapshot.model.providerId,
      modelId: snapshot.model.modelId,
      maxOutputTokens: snapshot.modelConfig.maxOutputTokens
    });
    signal.throwIfAborted();
    if (modelHandle.providerId !== snapshot.model.providerId || modelHandle.modelId !== snapshot.model.modelId) {
      throw new Error('run_execution_snapshot_model_mismatch');
    }
    if (this.options.deepAgentExecutor === undefined) throw new Error('agent_deep_agent_executor_missing');
    const deepAgentExecutor = this.options.deepAgentExecutor;
    this.options.repository.taskContracts.assertCheckpointHandoffCanResume(run.id, request.threadId);
    const continuation = this.options.repository.taskContracts.createCheckpointContinuationContext(run.id);
    const telemetry = this.getOrCreateRunTelemetry(run, snapshot);
    telemetry.resumeAfterInterruption();
    let resumed: { run: TaskRun; stream: AgentDeepAgentExecution };
    try {
      this.options.logger?.event({
        level: 'info', eventName: 'agent.checkpoint.resume', message: 'Agent resuming from checkpoint.',
        metadata: { cause: 'user_request' }
      });
      resumed = await this.options.repository.dispatchCheckpointResume({
        signal,
        continuation,
        openStream: async (dispatchedRun) => requireAgentExecution(await deepAgentExecutor.execute({
          abortSignal: abortController.signal,
          modelHandle,
          observeModelUsage: usage => telemetry.observeModelUsage(usage),
          observeToolAdmission: observation => telemetry.observeToolAdmission({ ...observation,
            endOffsetMs: Math.max(0, Date.now() - Date.parse(run.startedAt)) }),
          observeModelInvocation: observation => this.observeModelInvocation(telemetry, observation, run),
          observeRuntimeEvent: event => telemetry.observeEvent(event,
            Math.max(0, Date.now() - Date.parse(run.startedAt))),
          resumeFromCheckpoint: true,
          run: dispatchedRun,
          snapshot
        })),
        runId: run.id,
        telemetry: telemetry.snapshot()
      });
    } catch (error) {
      abortController.abort();
      this.runTelemetry.delete(run.id);
      throw error;
    }
    signal.throwIfAborted();
    this.options.repository.taskContracts.clearHandoff(run.id);
    const hiddenResumeAction = this.options.repository.taskContracts.disableCheckpointResume(run.id);
    const resumedRun = resumed.run;
    const resumedRequest = createChatStartRunRequestFromSnapshot(snapshot, resumedRun);
    this.activeRunLifecycle.activate({ abortController, runId: run.id, request: resumedRequest, threadId: resumedRun.threadId });
    handOff();
    if (hiddenResumeAction !== null && !hiddenResumeAction.checkpointResumeAvailable) {
      await this.publishTaskAcceptance(hiddenResumeAction);
      signal.throwIfAborted();
    }
    const continuedAt = new Date().toISOString();
    const result: ChatResumeRunResult = { runId: run.id, threadId: run.threadId, resumedAt: continuedAt };
    await this.publish('agent.run.resumed', result);
    signal.throwIfAborted();
    await this.publishChatRunEvent({ type: 'run_continued', runId: run.id, threadId: run.threadId, continuedAt });
    signal.throwIfAborted();
    const pendingRun = this.executeRun({
      abortSignal: abortController.signal,
      enabledCapabilities: snapshot.capabilityManifest.resolvedCapabilities,
      input: resumedRun.userInput,
      mode: resumedRequest.mode,
      modelHandle,
      modelId: modelHandle.modelId,
      providerId: modelHandle.providerId,
      request: resumedRequest,
      executionStream: resumed.stream,
      resumeFromCheckpoint: true,
      run: resumedRun,
      runId: run.id,
      snapshot,
      threadId: resumedRun.threadId,
      workflowHint: readWorkflowHintFromSnapshot(snapshot.workflowHint)
    });
    this.activeRunLifecycle.trackPendingRun(run.id, pendingRun);
    return result;
  }

  listSessionMessages(input: { threadId: string; limit?: number }): SessionMessageEntry[] {
    return this.options.repository.listSessionMessages(input);
  }

  enqueueRunInput(input: ChatCorrectRunRequest): { sequence: number } {
    const result = this.options.repository.enqueueRunInput(input);
    if (input.threadId) void this.publish('agent.run.inputs.changed', {runId: input.runId, threadId: input.threadId});
    return result;
  }

  changeRunInput(input: ChatChangeRunInputRequest) {
    const result = this.options.repository.changeRunInput(input);
    if (result.applied) void this.publish('agent.run.inputs.changed', {runId: result.runId, threadId: result.threadId});
    return result;
  }

  readRunInputs(input: ChatRunInputsRequest) {
    return this.options.repository.readRunInputs(input);
  }

  searchSessionMessages(input: SessionMessageSearchRequest): SessionMessageSearchResult {
    return this.options.repository.searchSessionMessages(input);
  }

  async listRunEvents(request: ChatRunEventsReplayRequest): Promise<ChatRunEventsReplayResult> {
    const runEventLog = this.options.runEventLog;
    if (runEventLog === undefined) throw new Error('agent_run_event_log_unavailable');
    await this.refreshTaskAcceptanceForRun(request.runId);
    return {
      runId: request.runId,
      events: runEventLog.listRunEvents(request)
    };
  }

  async replayRunEvents(request: ChatRunEventsReplayRequest): Promise<ChatRunEventsReplayPage> {
    const runEventLog = this.options.runEventLog;
    if (runEventLog === undefined) throw new Error('agent_run_event_log_unavailable');
    await this.refreshTaskAcceptanceForRun(request.runId);
    return runEventLog.replayRunEvents(request);
  }

  private async refreshTaskAcceptanceForRun(runId: string): Promise<void> {
    this.options.repository.assertRunMayExecute(runId);
    const previous = this.options.repository.taskContracts.readReport(runId);
    if (previous === null) return;
    const snapshot = this.options.repository.getRunExecutionSnapshot(runId);
    this.options.repository.taskContracts.assertMatchesSnapshot(runId, snapshot.taskContract);
    const refreshed = await this.options.repository.taskContracts.refreshReport(runId, this.createTaskVerificationContext({
      response: this.options.repository.listSessionMessages({ threadId: snapshot.threadId, limit: 200 })
        .filter((message) => message.role === 'assistant')
        .at(-1)?.content ?? null,
      workspacePath: snapshot.workspace?.path ?? null,
      researchProjectId: snapshot.researchProjectId ?? null
    }));
    if (refreshed !== null && hashToolInput(refreshed) !== hashToolInput(previous)) {
      await this.publishTaskAcceptance(refreshed);
    }
  }

  async reconcileRunEffects(input: {runId: string; threadId: string}): Promise<EffectReconciliationResult & {
    runId: string; threadId: string; canResume: boolean;
  }> {
    if (this.effectReconciliations.has(input.runId)) throw new Error('agent_effect_reconciliation_in_progress');
    if (this.resumePreparations.has(input.runId)) throw new Error('chat_resume_in_progress');
    const assertEligible = (): TaskRun => {
      this.options.repository.assertRunMayExecute(input.runId);
      const run = this.options.repository.getRun(input.runId);
      if (run.threadId !== input.threadId) throw new Error('agent_effect_reconciliation_thread_mismatch');
      if (!['interrupted', 'completed', 'failed', 'cancelled'].includes(run.status) || this.activeRunLifecycle.isActive(run.id)) {
        throw new Error('agent_effect_reconciliation_run_not_interrupted');
      }
      const handoff = this.options.repository.taskContracts.readHandoff(run.id);
      if (run.status === 'interrupted' && handoff?.reason !== 'restart' && handoff?.reason !== 'effect_reconciliation') {
        throw new Error('agent_effect_reconciliation_handoff_required');
      }
      return run;
    };
    const run = assertEligible();
    const service = this.options.effectReconciliationService;
    if (service === undefined) throw new Error('agent_effect_reconciliation_unavailable');
    const snapshot = this.options.repository.getRunExecutionSnapshot(run.id);
    if (snapshot.threadId !== input.threadId || snapshot.runId !== run.id) throw new Error('agent_effect_reconciliation_snapshot_mismatch');
    this.options.repository.taskContracts.assertMatchesSnapshot(run.id, snapshot.taskContract);
    this.effectReconciliations.add(run.id);
    try {
      await this.validateResumeProject(snapshot);
      assertEligible();
      const result = await service.reconcileRun({runId: run.id, threadId: run.threadId, workspaceIdentity: snapshot.workspaceIdentity});
      assertEligible();
      await bestEffort(async () => { await this.options.repository.taskContracts.refreshReport(run.id, this.createTaskVerificationContext({
        response: null, workspacePath: snapshot.workspace?.path ?? null, researchProjectId: snapshot.researchProjectId ?? null
      })); }, error => this.reportNotificationFailure('agent_effect_acceptance_refresh_failed', error, {
        runId: run.id, notificationType: 'task_acceptance'
      }));
      const report = this.options.repository.taskContracts.refreshHandoffAfterEffects(run.id, run.threadId,
        this.options.repository.hasCheckpoint(run.id));
      await this.publishTaskAcceptance(report);
      return {...input, ...result, canResume: run.status === 'interrupted' && result.unresolved.length === 0 && report.checkpointResumeAvailable};
    } finally {
      this.effectReconciliations.delete(run.id);
    }
  }

  getRunDiagnostics(input: RunDiagnosticsRequest): RunDiagnostics | null {
    const run = this.options.repository.getRun(input.runId);
    if (run.threadId !== input.threadId) throw new Error('agent_run_diagnostics_thread_mismatch');
    const telemetry = this.runTelemetry.get(run.id)?.snapshot() ?? this.options.repository.getRunTelemetry(run.id);
    if (telemetry === null) return null;
    assertAgentRunTelemetryIdentity(telemetry, run, this.options.repository.getRunExecutionSnapshot(run.id));
    const model = telemetry.model;
    return runDiagnosticsSchema.parse({
      runId: run.id, threadId: run.threadId,
      providerId: telemetry.correlation.providerId, modelId: telemetry.correlation.modelId,
      totalDurationMs: run.endedAt === null ? Math.max(0, Date.now() - Date.parse(run.startedAt)) : telemetry.runtime.totalDurationMs,
      model, tool: telemetry.tool, subagent: telemetry.subagent, context: telemetry.context,
      toolAdmission: telemetry.toolAdmission, trace: telemetry.trace, terminalStatus: telemetry.terminal.status
    });
  }

  getActiveRun(input: { threadId: string }): ActiveChatRun | null {
    const live = this.activeRunLifecycle.findActiveRun(input.threadId);
    if (live !== null) return live;
    // Startup reconciliation preserves checkpoint-backed approvals without a live executor.
    const waiting = this.options.repository.findWaitingUserRun(input.threadId);
    if (waiting === null) return null;
    if (this.options.repository.interruptProjection.readPending({
      runId: waiting.id, threadId: waiting.threadId
    }).interrupts.length === 0) return null;
    return { runId: waiting.id, threadId: waiting.threadId, status: 'waiting_user' };
  }

  async shutdown(): Promise<void> {
    await this.activeRunLifecycle.shutdown();
    this.runTelemetry.clear();
  }

  private async completeRun(input: {
    runId: string;
    assistantMessage: string;
    finalResponse?: string | null;
    summary: string;
    durationMs: number;
    endedAt: string;
    providerId: string;
    modelId: string;
    abortSignal: AbortSignal;
    telemetry: AgentRunTelemetryAccumulator;
    workspacePath: ChatStartRunRequest['workspacePath'];
  }): Promise<{ run: TaskRun; message: SessionMessageEntry; event: TaskEvent }> {
    const workspaceIdentity = resolveRuntimeWorkspaceIdentity(input.workspacePath === undefined ? null : input.workspacePath);
    const currentRun = this.options.repository.getRun(input.runId);
    const snapshot = this.options.repository.getRunExecutionSnapshot(input.runId);
    this.options.repository.taskContracts.assertMatchesSnapshot(input.runId, snapshot.taskContract);
    const taskAcceptance = await this.options.repository.taskContracts.evaluate(input.runId, this.createTaskVerificationContext({
      response: snapshot.taskContract.responseContract === undefined ? input.assistantMessage : input.finalResponse ?? null,
      workspacePath: snapshot.workspace?.path ?? (input.workspacePath === undefined ? null : input.workspacePath),
      researchProjectId: snapshot.researchProjectId ?? null
    }));
    // Verification can yield to a user stop or host shutdown. Do not close
    // telemetry spans or commit a completion after that side has claimed the run.
    input.abortSignal.throwIfAborted();
    const completedRunEvent: Extract<ChatRunEvent, { type: 'run_completed' }> = {
      type: 'run_completed', runId: currentRun.id, threadId: currentRun.threadId,
      providerId: input.providerId, modelId: input.modelId, createdAt: currentRun.startedAt,
      durationMs: input.durationMs, summary: input.summary, assistantMessage: input.assistantMessage
    };
    // Optional structured output must not make a previously admissible terminal
    // event exceed its byte limit. Reserve 8 KiB for the execution envelope.
    const validatedResponse = snapshot.taskContract.responseContract !== undefined &&
      typeof input.finalResponse === 'string' && taskAcceptance?.criteria.some(criterion =>
        criterion.verifier === 'response_json_schema' && criterion.verdict === 'passed') &&
      Buffer.byteLength(JSON.stringify({ ...completedRunEvent, validatedResponse: input.finalResponse }), 'utf8') <=
        agentRunEventLogMaxEventBytes - 8 * 1024
      ? { validatedResponse: input.finalResponse } : {};
    const terminal = this.options.repository.completeRunAtomically({
      assistantMessage: input.assistantMessage,
      ...validatedResponse,
      durationMs: input.durationMs,
      endedAt: input.endedAt,
      modelId: input.modelId,
      providerId: input.providerId,
      runId: input.runId,
      runStartedAt: currentRun.startedAt,
      summary: input.summary,
      telemetry: input.telemetry.terminalSnapshot({ status: 'completed', durationMs: input.durationMs,
        errorCode: null, retryable: null, cancelSource: null }),
      taskAcceptance,
      workspaceHash: workspaceIdentity === null ? null : workspaceIdentity.hash
    });
    this.finishRunLifecycle(input.runId);
    await this.afterTerminal(input.runId, 'terminal_log', () => logAgentRunEvent(this.options.logger, completedRunEvent));
    const run = terminal.run;
    await this.afterTerminal(input.runId, 'pilot_outcome', () => {
      this.options.pilot?.recordOutcome({ runId: input.runId, status: 'completed', errorCode: null });
    });
    if (terminal.acceptanceEvent !== null && terminal.acceptanceRunEvent?.type === 'task_acceptance') {
      const {acceptanceEvent, acceptanceRunEvent} = terminal;
      await this.afterTerminal(input.runId, 'task_acceptance', () =>
        this.publishTaskAcceptance(acceptanceRunEvent.report, acceptanceEvent, acceptanceRunEvent));
    }
    const completedPayload: {
      runId: string;
      threadId: string;
      providerId: string;
      modelId: string;
      durationMs: number;
      summary: string;
      assistantMessage: string;
      validatedResponse?: string;
      finishReason: 'stop';
      workflowHint?: 'inline_text_polish';
      workspacePath?: string | null;
    } = {
      runId: run.id,
      threadId: run.threadId,
      providerId: input.providerId,
      modelId: input.modelId,
      durationMs: input.durationMs,
      summary: input.summary,
      assistantMessage: input.assistantMessage,
      ...validatedResponse,
      finishReason: 'stop',
      ...(snapshot.workflowHint === 'inline_text_polish' ? {workflowHint: snapshot.workflowHint} : {})
    };
    if (input.workspacePath !== undefined) {
      completedPayload.workspacePath = input.workspacePath;
    }
    await this.publish('agent.run.completed', completedPayload);
    await this.publishChatRunEventBestEffort({
      ...completedRunEvent,
      ...validatedResponse
    }, false);
    return terminal;
  }

  private createTaskVerificationContext(input: {
    response: string | null;
    workspacePath: string | null;
    researchProjectId: string | null;
  }): TaskVerificationContext {
    const context: TaskVerificationContext = { workspacePath: input.workspacePath, response: input.response };
    if (input.researchProjectId !== null && this.options.researchStageProofProvider !== undefined) {
      context.researchProof = async (stage) => await this.options.researchStageProofProvider!(input.researchProjectId!, stage);
    }
    return context;
  }

  private async emitSessionEndBestEffort(input: Parameters<AgentLifecycleHookEmitter['emitSessionEnd']>[0]): Promise<void> {
    const lifecycleHooks = this.options.lifecycleHooks;
    if (lifecycleHooks === undefined || input.request.workflowHint === 'inline_text_polish') {
      return;
    }
    await bestEffort(
      () => lifecycleHooks.emitSessionEnd(input),
      error => this.reportNotificationFailure('agent_session_end_notification_failed', error, {
        runId: readNotificationRunId(input),
        notificationType: 'session_end'
      })
    );
  }

  private async publish<TPayload>(type: string, payload: TPayload): Promise<void> {
    await bestEffort(
      () => this.options.eventBus.publish({
        type,
        source: this.pluginId,
        payload,
        createdAt: new Date().toISOString()
      }),
      error => this.reportNotificationFailure('agent_event_bus_notification_failed', error, {
        runId: readNotificationRunId(payload),
        notificationType: type
      })
    );
  }

  private async publishChatRunEvent(payload: ChatRunEvent): Promise<void> {
    const telemetry = this.runTelemetry.get(payload.runId);
    if (telemetry !== undefined) {
      const run = this.options.repository.getRun(payload.runId);
      telemetry.observeEvent(payload, Math.max(0, Date.now() - Date.parse(run.startedAt)));
    }
    await this.persistChatRunEvent(payload);
    logAgentRunEvent(this.options.logger, payload, getLogContext()?.threadId);
    await this.publish(agentChatRunEventType, payload);
  }

  private async publishChatRunEventBestEffort(payload: ChatRunEvent, persist: boolean): Promise<void> {
    if (persist) {
      await this.persistChatRunEvent(payload);
    }
    await this.publish(agentChatRunEventType, payload);
  }

  private async persistChatRunEvent(payload: ChatRunEvent): Promise<void> {
    const runEventLog = this.options.runEventLog;
    if (runEventLog === undefined) throw new Error('agent_run_event_log_unavailable');
    try {
      runEventLog.recordRunEvent(payload);
      const telemetry = this.runTelemetry.get(payload.runId);
      const isTextDelta = payload.type === 'assistant_block' && payload.block.phase === 'delta' ||
        payload.type === 'subagent_event' && payload.event.kind === 'assistant_block' && payload.event.block.phase === 'delta';
      if (telemetry !== undefined && !isTextDelta) {
        this.options.repository.saveLiveRunTelemetry(telemetry.snapshot(), new Date().toISOString());
      }
    } catch (error) {
      this.reportNotificationFailure('agent_run_event_replay_persist_failed', error, {
        runId: payload.runId,
        notificationType: payload.type
      });
      throw error;
    }
  }

  private reportNotificationFailure(
    code: string,
    error: unknown,
    context: { notificationType: string; runId?: string }
  ): void {
    const details = {
      code,
      notificationType: context.notificationType,
      ...(context.runId === undefined ? {} : { runId: context.runId }),
      error: summarizeNotificationError(error)
    };
    try {
      this.options.logger?.event({
        level: 'warn', eventName: 'agent.notification.failed', message: 'Agent notification failed.',
        runId: context.runId, metadata: details
      });
    } catch {
      // Logging is terminal best-effort work; it must not recurse into notification reporting.
    }
    try {
      this.options.repository.recordNotificationFailure(code);
    } catch (metricError) {
      try {
        this.options.logger?.event({
          level: 'warn', eventName: 'agent.notification.metric_failed', message: 'Agent notification metric persistence failed.',
          runId: context.runId, metadata: { code, error: summarizeNotificationError(metricError) }
        });
      } catch {
        // Metric and log failures must not escape the notification boundary.
      }
    }
  }

  private async recordRunTaskEvent(input: {
    runId: string;
    threadId: string;
    type: TaskEvent['type'];
    payload: unknown;
  }): Promise<void> {
    this.options.repository.recordEvent(input);
    await this.publish('agent.run.task-event', input);
  }

  private async publishTaskEvent(event: TaskEvent): Promise<void> {
    await this.publish('agent.run.task-event', {
      runId: event.runId,
      threadId: event.threadId,
      type: event.type,
      payload: event.payload
    });
  }

  private async publishTaskAcceptance(report: TaskAcceptance, taskEvent?: TaskEvent,
    chatEvent?: Extract<ChatRunEvent, { type: 'task_acceptance' }>): Promise<void> {
    const savedTaskEvent = taskEvent ?? this.options.repository.recordTaskAcceptance(report.runId, report);
    await this.publishTaskEvent(savedTaskEvent);
    await this.publishChatRunEventBestEffort(chatEvent ?? { type: 'task_acceptance', runId: report.runId, report }, false);
  }

  private observeModelInvocation(telemetry: AgentRunTelemetryAccumulator, observation: ModelInvocationObservation, run: TaskRun): void {
    telemetry.observeModelInvocation(observation, Math.max(0, Date.now() - Date.parse(run.startedAt)));
    const { status, purpose, durationMs, estimatedInputTokens, actualInputTokens, actualOutputTokens, contextCycleId } = observation;
    this.options.logger?.event({
      level: status === 'completed' ? 'info' : 'warn', eventName: `agent.model.${status}`,
      message: 'Agent model invocation finished.', runId: run.id, threadId: run.threadId, durationMs,
      metadata: { purpose, estimatedInputTokens, actualInputTokens, actualOutputTokens, contextCycleId }
    });
  }

  private executeRun(input: ExecuteRunInput): Promise<void> {
    return withLogContext({ runId: input.runId, threadId: input.threadId,
      traceId: getLogContext()?.traceId ?? input.runId }, () => this.executeRunInContext(input));
  }

  private async executeRunInContext(input: ExecuteRunInput): Promise<void> {
    if (!this.activeRunLifecycle.isActive(input.runId)) {
      return;
    }
    const runStartedAtMs = parseTimestamp(input.run.startedAt, 'agent_run_telemetry_started_at_invalid');
    const retryWaitBudgetMs = this.options.maxRetryWaitMs ?? defaultMaxRetryWaitMs;
    if (!Number.isSafeInteger(retryWaitBudgetMs) || retryWaitBudgetMs < 0) {
      throw new Error('agent_retry_wait_budget_invalid');
    }
    const telemetry = this.getOrCreateRunTelemetry(input.run, input.snapshot);
    const retryTelemetry = new RetryTelemetry(input.runId);
    let attempt = 0;
    let firstFailureAtMs: number | null = null;
    let executionStream = input.executionStream;
    // Keep human decisions across retries, including failures before the graph
    // consumes them. Replaying the resume map continues the saved checkpoint.
    let resumePayload = input.resumePayload;
    let resumeFromCheckpoint = input.resumeFromCheckpoint === true || resumePayload !== undefined;
    while (this.activeRunLifecycle.isActive(input.runId)) {
      try {
        if (this.options.deepAgentExecutor === undefined) {
          throw new Error('agent_deep_agent_executor_missing');
        }
        const currentExecutionStream = executionStream;
        executionStream = undefined;
        if (currentExecutionStream === undefined && resumeFromCheckpoint) {
          this.options.logger?.event({
            level: 'info', eventName: 'agent.checkpoint.resume', message: 'Agent resuming from checkpoint.',
            metadata: { attempt }
          });
        }
        const execution = await this.executeDeepAgentRun({
          abortSignal: input.abortSignal,
          executionStream: currentExecutionStream,
          modelHandle: input.modelHandle,
          resumePayload,
          resumeFromCheckpoint,
          run: input.run,
          runStartedAtMs,
          snapshot: input.snapshot,
          telemetry,
          validatedAttachments: input.validatedAttachments
        });
        if (execution === null) {
          return;
        }
        if (this.options.repository.requiresEffectReconciliation(input.runId)) {
          telemetry.observeModelUsage(execution.usage);
          await this.interruptRunForEffects(input, telemetry);
          return;
        }
        if (attempt > 0) {
          telemetry.recordRecovery();
          const recoveredAt = new Date().toISOString();
          await this.publish('agent.run.recovery.succeeded', {
            runId: input.runId,
            threadId: input.threadId,
            providerId: input.providerId,
            modelId: input.modelId,
            attempt,
            recoveredAt
          });
          await this.publishChatRunEvent({
            type: 'run_recovered',
            runId: input.runId,
            threadId: input.threadId,
            attempt,
            recoveredAt
          });
        }
        if (execution.status === 'interrupted') {
          telemetry.observeModelUsage(execution.usage);
          const interruptedAt = new Date().toISOString();
          telemetry.updateDuration(calculateAgentRunTelemetryDurationMs(input.run.startedAt, interruptedAt));
          await this.handleRunInterrupted({
            interrupts: execution.interrupts,
            runId: input.run.id,
            telemetry: telemetry.snapshot(),
            threadId: input.run.threadId
          });
          for (const event of execution.events) {
            await this.publishChatRunEvent(event);
          }
          return;
        }
        if (!this.activeRunLifecycle.isActive(input.runId)) {
          return;
        }
        telemetry.observeModelUsage(execution.usage);
        if (this.options.repository.usageLedger.hasPendingInputs(input.runId)) {
          // Fresh input on the completed checkpoint runs all native beforeModel
          // hooks again, including compaction. jumpTo=model would skip them.
          resumePayload = undefined;
          resumeFromCheckpoint = true;
          continue;
        }
        const endedAt = new Date().toISOString();
        const terminalDurationMs = calculateAgentRunTelemetryDurationMs(input.run.startedAt, endedAt);
        const retrySummary = retryTelemetry.summarize();
        if (retrySummary.totalRetries > 0) {
          this.options.logger?.event({
            level: 'info', eventName: 'agent.recovery.summary', message: 'Agent retry summary.',
            metadata: retrySummary
          });
        }

        await this.completeRun({
          runId: input.runId,
          abortSignal: input.abortSignal,
          assistantMessage: execution.finalMessage,
          finalResponse: execution.finalResponse,
          summary: buildCompletionSummary({
            assistantMessage: execution.finalMessage,
            successfulToolNames: execution.summarySource.successfulToolNames,
            workflowHint: input.request.workflowHint === undefined ? null : input.request.workflowHint
          }),
          durationMs: terminalDurationMs,
          endedAt,
          providerId: input.providerId,
          telemetry,
          modelId: input.modelId,
          workspacePath: input.request.workspacePath
        });
        await this.emitSessionEndBestEffort({
          runId: input.runId,
          threadId: input.threadId,
          request: input.request,
          signal: input.abortSignal,
          status: 'completed',
          error: null
        });
        return;
      } catch (error) {
        if (!this.activeRunLifecycle.isActive(input.runId)) {
          return;
        }
        if (unwrapMiddlewareError(error) instanceof ToolEffectReconciliationRequiredError ||
            this.options.repository.requiresEffectReconciliation(input.runId)) {
          await this.interruptRunForEffects(input, telemetry);
          return;
        }
        if (error instanceof Error && error.message === 'agent_run_pending_input') {
          // The graph ended while a durable input was being accepted. Start its next
          // turn on the same checkpoint; the prior human interrupt is already settled.
          resumePayload = undefined;
          resumeFromCheckpoint = true;
          continue;
        }
        const failure = toRunFailure(error);
        attempt += 1;
        const nowMs = Date.now();
        if (firstFailureAtMs === null) {
          firstFailureAtMs = nowMs;
        }
        const decision = toRecoveryDecision({
          failure,
          attempt,
          firstFailureAtMs,
          nowMs,
          retryWaitedMs: retryTelemetry.getTotalDelayMs(),
          retryWaitBudgetMs
        });
        if (decision.action === 'recover') {
          // A transient model error can occur after successful tools. Never re-submit the initial
          // input in that case; another tool-call ID would be a distinct durable operation.
          if (!resumeFromCheckpoint) {
            try {
              resumeFromCheckpoint = await this.options.repository.hasOwnedRetryCheckpoint(input.runId, input.threadId);
              if (!resumeFromCheckpoint && this.options.repository.hasDispatchedEffects(input.runId)) {
                throw new Error('agent_checkpoint_retry_effects_unbound');
              }
            } catch {
              if (!this.activeRunLifecycle.isActive(input.runId)) return;
              await this.failRun({input, telemetry, failure: toRunFailure(new RocDomainError({
                code: 'agent_checkpoint_retry_unverified', category: 'internal', retryable: false,
                message: '无法验证当前运行的恢复点，已停止自动重试以避免重复执行。',
                userAction: '请先检查已执行操作和回执，再决定如何继续。'
              }))});
              return;
            }
          }
          if (!this.activeRunLifecycle.isActive(input.runId)) return;
          retryTelemetry.record({attempt, delayMs: decision.delayMs, failure: classifyFailure(failure),
            operation: 'agent_run', useCheckpointResume: resumeFromCheckpoint});
          const nextRetryAt = new Date(nowMs + decision.delayMs).toISOString();
          this.options.repository.transitionRun({
            endedAt: null,
            runId: input.runId,
            status: 'recovering'
          });
          await this.publish('agent.run.recovery.started', {
            runId: input.runId,
            threadId: input.threadId,
            providerId: input.providerId,
            modelId: input.modelId,
            errorCode: failure.code,
            attempt
          });
          await this.publishChatRunEvent({
            type: 'run_recovering',
            runId: input.runId,
            threadId: input.threadId,
            code: failure.code,
            message: failure.message,
            attempt,
            nextRetryAt,
            ...(resumeFromCheckpoint ? { resetOutput: true } : {})
          });
          try {
            await waitForRecoveryDelay(decision.delayMs, input.abortSignal);
          } catch (delayError) {
            if (!this.activeRunLifecycle.isActive(input.runId)) {
              return;
            }
            throw delayError;
          }
          this.options.repository.transitionRun({
            endedAt: null,
            runId: input.runId,
            status: 'running'
          });
          continue;
        }
        if (decision.action === 'reconcile') {
          await this.interruptRunForEffects(input, telemetry);
          return;
        }
        await this.failRun({ input, failure: decision.finalFailure, telemetry });
        return;
      }
    }
  }

  private revokeExecutionGrantsBestEffort(runId: string): void {
    try {
      this.options.executionGrantBroker.revokeRun(runId);
    } catch (error) {
      this.reportNotificationFailure('agent_execution_grant_revoke_failed', error, {
        runId,
        notificationType: 'execution_grant_revocation'
      });
    }
  }

  private finishRunLifecycle(runId: string): void {
    try {
      this.activeRunLifecycle.finish(runId);
    } finally {
      this.runTelemetry.delete(runId);
      this.revokeExecutionGrantsBestEffort(runId);
    }
  }

  private async afterTerminal(runId: string, stage: string, operation: () => void | Promise<void>): Promise<void> {
    await bestEffort(operation, error => this.reportNotificationFailure('agent_terminal_followup_failed', error, {
      runId, notificationType: stage
    }));
  }

  private async saveTerminalHandoff(runId: string, reason: 'failed' | 'cancelled', blockedBy: string): Promise<void> {
    await this.afterTerminal(runId, 'task_verification', async () => {
      const snapshot = this.options.repository.getRunExecutionSnapshot(runId);
      await this.options.repository.taskContracts.verify(runId, this.createTaskVerificationContext({
        response: null, workspacePath: snapshot.workspace?.path ?? null,
        researchProjectId: snapshot.researchProjectId ?? null
      }), [blockedBy]);
    });
    await this.afterTerminal(runId, 'task_handoff', () => {
      this.options.repository.taskContracts.saveHandoff(runId, {
        reason, checkpointPresent: this.options.repository.hasCheckpoint(runId)
      });
    });
    await this.afterTerminal(runId, 'task_acceptance', async () => {
      const report = this.options.repository.taskContracts.readReport(runId);
      if (report !== null) await this.publishTaskAcceptance(report);
    });
  }

  private async handlePendingRunRejected(error: unknown, runId: string): Promise<void> {
    this.reportNotificationFailure('agent_pending_run_rejected', error, {runId, notificationType: 'detached_run_execution'});
    // Cancellation and shutdown already own the stop and its durable transition.
    if (!this.activeRunLifecycle.isActive(runId)) return;
    this.activeRunLifecycle.abort(runId, error);
    try {
      const run = this.options.repository.getRun(runId);
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)) return;
      const snapshot = this.options.repository.getRunExecutionSnapshot(runId);
      const telemetry = this.getOrCreateRunTelemetry(run, snapshot);
      const failure = toRunFailure(error);
      const endedAt = new Date().toISOString();
      const uncertain = this.options.repository.requiresEffectReconciliation(runId) ||
        unwrapMiddlewareError(error) instanceof ToolEffectReconciliationRequiredError;
      telemetry.markTerminal({status: uncertain ? 'interrupted' : 'failed',
        durationMs: calculateAgentRunTelemetryDurationMs(run.startedAt, endedAt),
        errorCode: failure.code, retryable: false, cancelSource: null});
      const terminal = {runId, endedAt, code: failure.code, error: failure.message, retryable: false,
        providerId: snapshot.model.providerId, modelId: snapshot.model.modelId, telemetry: telemetry.snapshot()};
      if (uncertain) this.options.repository.interruptRunForEffectsAtomically(terminal);
      else this.options.repository.failRunAtomically(terminal);
      this.finishRunLifecycle(runId);
      if (!uncertain) await this.saveTerminalHandoff(runId, 'failed', `Run failed: ${failure.code}`);
      await this.publish('agent.run.failed', {runId, threadId: run.threadId,
        providerId: terminal.providerId, modelId: terminal.modelId,
        code: failure.code, error: failure.message, retryable: false});
      await this.publishChatRunEventBestEffort({type: 'run_failed', runId, threadId: run.threadId,
        code: failure.code, message: failure.message, retryable: false}, false);
    } catch (recoveryError) {
      // If storage is unavailable the nonterminal row remains startup recovery
      // evidence. Never continue executing or invent a successful durable stop.
      this.reportNotificationFailure('agent_pending_run_recovery_failed', recoveryError, {
        runId, notificationType: 'detached_run_recovery'
      });
    } finally {
      this.finishRunLifecycle(runId);
    }
  }

  private async interruptRunForEffects(input: ExecuteRunInput, telemetry: AgentRunTelemetryAccumulator): Promise<void> {
    const endedAt = new Date().toISOString();
    const code = 'agent_tool_effect_reconciliation_required';
    const message = '工具可能已产生副作用，运行已中断。请先核验执行结果，再继续未完成的步骤。';
    telemetry.markTerminal({status: 'interrupted',
      durationMs: calculateAgentRunTelemetryDurationMs(input.run.startedAt, endedAt),
      errorCode: code, retryable: false, cancelSource: null});
    const acceptance = this.options.repository.interruptRunForEffectsAtomically({
      runId: input.runId, providerId: input.providerId, modelId: input.modelId,
      code, error: message, retryable: false, endedAt, telemetry: telemetry.snapshot()
    });
    this.finishRunLifecycle(input.runId);
    await this.afterTerminal(input.runId, 'task_acceptance', () => this.publishTaskAcceptance(acceptance.report, acceptance.event));
    await this.emitSessionEndBestEffort({runId: input.runId, threadId: input.threadId,
      request: input.request, signal: input.abortSignal, status: 'failed', error: message});
    await this.publish('agent.run.failed', {runId: input.runId, threadId: input.threadId,
      providerId: input.providerId, modelId: input.modelId, error: message, code, retryable: false});
    await this.publishChatRunEventBestEffort({type: 'run_failed', runId: input.runId,
      threadId: input.threadId, code, message, retryable: false}, false);
  }

  private async failRun(input: {
    input: ExecuteRunInput;
    failure: RunFailure;
    telemetry: AgentRunTelemetryAccumulator;
  }): Promise<void> {
    const endedAt = new Date().toISOString();
    input.telemetry.markTerminal({
      status: 'failed',
      durationMs: calculateAgentRunTelemetryDurationMs(input.input.run.startedAt, endedAt),
      errorCode: input.failure.code,
      retryable: input.failure.retryable,
      cancelSource: null
    });
    this.options.repository.failRunAtomically({
      code: input.failure.code,
      diagnostic: input.failure.diagnostic,
      endedAt,
      error: input.failure.message,
      modelId: input.input.modelId,
      providerId: input.input.providerId,
      retryable: input.failure.retryable,
      runId: input.input.runId,
      suggestion: input.failure.suggestion,
      telemetry: input.telemetry.snapshot()
    });
    this.finishRunLifecycle(input.input.runId);
    const failed: Extract<ChatRunEvent, { type: 'run_failed' }> = {
      type: 'run_failed',
      runId: input.input.runId,
      threadId: input.input.threadId,
      code: input.failure.code,
      diagnostic: input.failure.diagnostic,
      message: input.failure.message,
      retryable: input.failure.retryable,
      suggestion: input.failure.suggestion
    };
    await this.afterTerminal(input.input.runId, 'terminal_log', () => logAgentRunEvent(this.options.logger, failed));
    await this.afterTerminal(input.input.runId, 'pilot_outcome', () => {
      this.options.pilot?.recordOutcome({ runId: input.input.runId, status: 'failed', errorCode: input.failure.code });
    });
    await this.saveTerminalHandoff(input.input.runId, 'failed', `Run failed: ${input.failure.code}`);
    await this.emitSessionEndBestEffort({
      runId: input.input.runId,
      threadId: input.input.threadId,
      request: input.input.request,
      signal: input.input.abortSignal,
      status: 'failed',
      error: input.failure.message
    });
    await this.publish('agent.run.failed', {
      runId: input.input.runId,
      threadId: input.input.threadId,
      providerId: input.input.providerId,
      modelId: input.input.modelId,
      error: input.failure.message,
      code: input.failure.code,
      retryable: input.failure.retryable
    });
    await this.publishChatRunEventBestEffort(failed, false);
  }

  private async executeDeepAgentRun(input: {
    snapshot: RunExecutionSnapshot;
    resumePayload?: AgentResumePayload;
    resumeFromCheckpoint: boolean;
    executionStream?: AgentDeepAgentExecution;
    run: TaskRun;
    runStartedAtMs: number;
    modelHandle: AgentModelHandle;
    abortSignal: AbortSignal;
    validatedAttachments?: ChatValidatedAttachment[];
    telemetry: AgentRunTelemetryAccumulator;
  }): Promise<DeepAgentExecutionResult | null> {
    const execution =
      input.executionStream === undefined
        ? requireAgentExecution(
            await this.options.deepAgentExecutor!.execute({
              abortSignal: input.abortSignal,
              observeModelUsage: usage => input.telemetry.observeModelUsage(usage),
              observeToolAdmission: observation => input.telemetry.observeToolAdmission({ ...observation,
                endOffsetMs: Math.max(0, Date.now() - input.runStartedAtMs) }),
              observeModelInvocation: observation => this.observeModelInvocation(input.telemetry, observation, input.run),
              observeRuntimeEvent: event => input.telemetry.observeEvent(event,
                Math.max(0, Date.now() - input.runStartedAtMs)),
              modelHandle: input.modelHandle,
              run: input.run,
              snapshot: input.snapshot,
              ...(input.resumePayload === undefined ? {} : { resumePayload: input.resumePayload }),
              ...(input.resumeFromCheckpoint ? { resumeFromCheckpoint: true } : {}),
              ...(input.validatedAttachments === undefined
                ? {}
                : { validatedAttachments: input.validatedAttachments })
            })
          )
        : input.executionStream;
    try {
      for await (const event of execution.events) {
        if (!this.activeRunLifecycle.isActive(input.run.id)) {
          void execution.outcome.catch(() => undefined);
          return null;
        }
        input.telemetry.observeEvent(event, Date.now() - input.runStartedAtMs);
        if (event.type === 'run_interrupted') {
          continue;
        }
        await this.publishChatRunEvent(event);
        if (event.type === 'hook_started' || event.type === 'hook_completed') {
          await this.recordRunTaskEvent({
            runId: input.run.id,
            threadId: input.run.threadId,
            type: event.type,
            payload: event.hook
          });
          continue;
        }
        if (event.type === 'assistant_block') {
          const taskEvent = createTaskEventFromAssistantBlock(event.block);
          await this.recordRunTaskEvent({
            runId: input.run.id,
            threadId: input.run.threadId,
            type: taskEvent.type,
            payload: taskEvent.payload
          });
          continue;
        }
        if (event.type === 'subagent_event') {
          await this.recordRunTaskEvent({
            runId: input.run.id,
            threadId: input.run.threadId,
            type: 'subagent_event',
            payload: {
              sequence: event.sequence,
              identity: event.identity,
              event: event.event
            }
          });
        }
      }
    } catch (error) {
      await observeSettledOutcomeUsage(execution.outcome, input.telemetry);
      throw error;
    }
    const outcome = await execution.outcome;
    if (outcome.status === 'interrupted') {
      return {
        ...outcome,
        events: createRunInterruptedEvents(input.run.id, input.run.threadId, outcome.interrupts)
      };
    }
    return outcome;
  }

  private getOrCreateRunTelemetry(
    run: TaskRun,
    snapshot: RunExecutionSnapshot
  ): AgentRunTelemetryAccumulator {
    const current = this.runTelemetry.get(run.id);
    if (current !== undefined) {
      return current;
    }
    const existing = this.options.repository.getRunTelemetry(run.id);
    if (existing === null) {
      throw new Error('agent_run_telemetry_missing');
    }
    const created = new AgentRunTelemetryAccumulator({ existing, run, snapshot });
    this.runTelemetry.set(run.id, created);
    return created;
  }

  private async resolveRunWorkspace(request: ChatStartRunRequest): Promise<Workspace | null> {
    const currentWorkspace = this.options.workspaceProvider === undefined ? null : await this.options.workspaceProvider();
    if (typeof request.researchProjectId === 'string' && request.researchProjectId.length > 0) {
      // 研究助手的目录只认项目记录，忽略渲染进程附带的 workspacePath。
      const projectPath = await this.resolveResearchProjectWorkspacePath(request.researchProjectId);
      return this.workspaceFromPath(projectPath, currentWorkspace);
    }
    if (request.workspacePath === undefined || request.workspacePath === null) {
      return currentWorkspace;
    }
    if (request.taskSource !== 'workbench' && request.taskSource !== 'background_schedule') {
      throw new Error('agent_workspace_path_source_invalid');
    }
    const workspacePath = request.workspacePath.trim();
    if (workspacePath.length === 0) {
      throw new Error('agent_workspace_path_empty');
    }
    return this.workspaceFromPath(workspacePath, currentWorkspace);
  }

  private async validateResumeProject(snapshot: RunExecutionSnapshot): Promise<void> {
    if (snapshot.researchProjectId === null) return;
    const path = await this.resolveResearchProjectWorkspacePath(snapshot.researchProjectId);
    if (path !== snapshot.workspace?.path) throw new Error('research_project_workspace_changed');
  }

  private async resolveResearchProjectWorkspacePath(projectId: string): Promise<string> {
    if (this.options.researchProjectProvider === undefined) {
      throw new RocDomainError({
        code: 'research_project_unavailable',
        message: '研究项目服务还没准备好，无法开始对话。',
        category: 'degraded',
        retryable: true,
        userAction: '稍后再发送。'
      });
    }
    const project = await this.options.researchProjectProvider(projectId);
    const workspacePath = project?.workspacePath?.trim() ?? '';
    if (project === null || workspacePath.length === 0) {
      throw new RocDomainError({
        code: project === null ? 'research_project_not_found' : 'research_project_workspace_required',
        message: project === null ? '当前研究项目不存在，无法开始对话。' : '当前研究项目没有工作目录，无法开始对话。',
        category: project === null ? 'not_found' : 'validation',
        retryable: false,
        userAction: project === null ? '重新打开研究项目后再试。' : '先为研究项目选择工作目录。'
      });
    }
    return workspacePath;
  }

  private workspaceFromPath(workspacePath: string, currentWorkspace: Workspace | null): Workspace {
    if (currentWorkspace !== null && currentWorkspace.path === workspacePath) {
      return currentWorkspace;
    }
    return {
      id: 'request-workspace',
      path: workspacePath,
      displayName: workspacePath,
      lastOpenedAt: new Date().toISOString(),
      trustState: 'trusted'
    };
  }

  private async getRunCapabilityPreview(input: {
    explicitSkillIds?: ChatStartRunRequest['explicitSkillIds'];
    mode: ChatStartRunRequest['mode'];
    requestedCapabilities: EnabledCapabilities;
    shellAllowedCommands?: readonly string[];
    trustedHostAvailable?: boolean;
    workflowHint: WorkflowHint;
    modelHandle: AgentModelHandle;
    researchProjectId?: string | null;
  }): Promise<AgentCapabilityPreview> {
    // Inline editing is isolated by the source-free local manifest compiler;
    // do not even enumerate project connectors or discover skill bindings.
    if (input.workflowHint !== 'inline_text_polish' && this.options.capabilityPreviewProvider !== undefined) {
      return await this.getCapabilityPreview({
        explicitSkillIds: input.explicitSkillIds,
        mode: input.mode,
        requestedCapabilities: input.requestedCapabilities,
        shellAllowedCommands: input.shellAllowedCommands,
        trustedHostAvailable: input.trustedHostAvailable,
        workflowHint: input.workflowHint,
        researchProjectId: input.researchProjectId === undefined ? null : input.researchProjectId
      });
    }
    if (input.requestedCapabilities.mcpServers.length > 0 || input.requestedCapabilities.skills.length > 0) {
      throw new Error('agent_capability_preview_unavailable');
    }
    if (input.explicitSkillIds !== undefined && input.explicitSkillIds.length > 0) {
      throw new Error('agent_capability_preview_unavailable');
    }
    const compiled = compileRunCapabilityManifest({
      deleteFileApprovalMode: 'fully_automatic',
      mcpApprovalMode: 'fully_automatic',
      mcpServers: [],
      mode: input.mode,
      requestedCapabilities: input.requestedCapabilities,
      // 该回退路径只装配内置工具，不宣称 roc_self_config。
      selfConfigAvailable: false,
      shellAllowedCommands: input.shellAllowedCommands,
      trustedHostAvailable: input.trustedHostAvailable,
      skills: [],
      workflowHint: input.workflowHint,
      researchProjectId: input.researchProjectId === undefined ? null : input.researchProjectId
    });
    return {
      runnable: false,
      modelId: input.modelHandle.modelId,
      builtInTools: [],
      toolCards: compiled.toolCards,
      skillCards: compiled.skillCards,
      subagents: compiled.subagents,
      interruptOn: compiled.interruptOn,
      manifest: compiled.manifest,
      reason: input.workflowHint === 'inline_text_polish' ? '内联润色不使用工具。' : '当前运行未配置能力预览提供者；仅装配内置工具。'
    };
  }

  private resolvePendingInterrupts(runId: string): PendingInterrupt[] {
    const pendingInterrupts = this.activeRunLifecycle.readPendingInterrupts(runId);
    if (pendingInterrupts !== undefined) {
      return pendingInterrupts;
    }
    const run = this.options.repository.getRun(runId);
    const persistedInterrupts = this.options.repository.interruptProjection.readPending({
      runId,
      threadId: run.threadId
    }).interrupts;
    if (persistedInterrupts.length > 0) {
      this.activeRunLifecycle.replacePendingInterrupts(runId, persistedInterrupts);
    }
    return persistedInterrupts;
  }

  private async handleRunInterrupted(input: {
    interrupts: readonly PendingInterrupt[];
    runId: string;
    telemetry: AgentRunTelemetryV1;
    threadId: string;
  }): Promise<void> {
    const interrupted = this.options.repository.markRunInterrupted({
      interrupts: input.interrupts,
      revokePendingExecutionGrants: () => this.options.executionGrantBroker.revokePendingRunGrants(input.runId),
      runId: input.runId,
      telemetry: input.telemetry,
      threadId: input.threadId
    });
    this.activeRunLifecycle.replacePendingInterrupts(input.runId, input.interrupts);
    for (const event of interrupted.events) {
      await this.publishTaskEvent(event);
    }
    const snapshot = this.options.repository.getRunExecutionSnapshot(input.runId);
    const blockedBy = input.interrupts.map((interrupt) => interrupt.payload.kind === 'approval'
      ? `Approval pending: ${interrupt.interruptId}`
      : `Answer pending: ${interrupt.interruptId}`);
    const report = await this.options.repository.taskContracts.verify(input.runId, this.createTaskVerificationContext({
      response: null,
      workspacePath: snapshot.workspace?.path ?? null,
      researchProjectId: snapshot.researchProjectId ?? null
    }), blockedBy);
    this.options.repository.taskContracts.saveHandoff(input.runId, {
      reason: 'approval_pending',
      checkpointPresent: this.options.repository.hasCheckpoint(input.runId)
    });
    await this.publishTaskAcceptance(report);
  }
}

function requireAgentExecution(value: unknown): AgentDeepAgentExecution {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    throw new Error('agent_deep_agent_execution_invalid');
  }
  // value 来自未经类型化的执行器返回值，这里按名字探它的两个成员，不假设结构形状。
  const candidate = value as { events?: unknown; outcome?: unknown };
  const events = candidate.events;
  const outcome = candidate.outcome;
  if ((typeof events !== 'object' && typeof events !== 'function') || events === null
    || typeof (events as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== 'function') {
    throw new Error('agent_deep_agent_execution_invalid');
  }
  if (!(outcome instanceof Promise)) {
    throw new Error('agent_deep_agent_execution_invalid');
  }
  return value as AgentDeepAgentExecution;
}

type PilotPlan = {
  decision: PilotDecision;
  manifest: RunCapabilityManifestV1;
  removedTools: readonly string[];
};

/**
 * Keeps the descriptive preview in step with the frozen manifest. Only the starting-pilot path
 * removes tools; every other path passes the original preview through untouched, so the persisted
 * `context_manifest` event never advertises a tool the run cannot call.
 */
function narrowPreviewForPilot(
  preview: AgentCapabilityPreview,
  manifest: RunCapabilityManifestV1,
  removedTools: readonly string[]
): AgentCapabilityPreview {
  if (removedTools.length === 0) {
    return { ...preview, manifest };
  }
  const removed = new Set(removedTools);
  return {
    ...preview,
    manifest,
    toolCards: preview.toolCards.filter((card) => !removed.has(card.name)),
    subagents: preview.subagents.map((subagent) => ({
      ...subagent,
      tools: subagent.tools.filter((name) => !removed.has(name))
    }))
  };
}

function createRunExecutionSnapshotSeed(input: {
  capabilityPreview: AgentCapabilityPreview;
  dispatchKey: string | null;
  explicitSkillIds: string[];
  modelHandle: AgentModelHandle;
  request: ChatStartRunRequest;
  shellAllowedCommands?: readonly string[];
  workspace: Workspace | null;
}): RunExecutionSnapshotSeed {
  const mode = toRunExecutionMode(input.request.mode);
  return {
    schemaVersion: 11,
    submissionHash: hashToolInput(input.request),
    taskContract: createTaskContract(input.request),
    runOrigin: resolveRunOrigin(input.request),
    model: {
      providerId: input.modelHandle.providerId,
      modelId: input.modelHandle.modelId
    },
    mode,
    workspace: input.workspace === null ? null : resolveRuntimeWorkspaceIdentity(input.workspace.path),
    capabilityManifest: input.capabilityPreview.manifest,
    shellAllowedCommands: input.shellAllowedCommands === undefined ? undefined : [...input.shellAllowedCommands],
    modelConfig: createRunModelConfig({
      contextWindowTokens: input.modelHandle.langChainHandle?.runtime.contextWindowTokens ?? null,
      maxOutputTokens: input.modelHandle.langChainHandle?.runtime.maxOutputTokens ?? DEFAULT_MODEL_OUTPUT_TOKENS
    }),
    workflowHint: input.request.workflowHint === undefined ? null : input.request.workflowHint,
    explicitSkillIds: input.explicitSkillIds,
    dispatchKey: input.dispatchKey,
    researchProjectId: input.request.researchProjectId === undefined ? null : input.request.researchProjectId
  };
}

function createTaskContract(request: ChatStartRunRequest): RunExecutionSnapshot['taskContract'] {
  const isReply = request.mode === 'chat' && request.acceptanceCriteria === undefined;
  return {
    contractVersion: 1,
    objective: request.input.trim(),
    constraints: [],
    ...(request.responseContract === undefined ? {} : { responseContract: request.responseContract }),
    kind: isReply ? 'reply' : 'task',
    criteria: request.acceptanceCriteria ?? [{
      id: 'A-01',
      description: isReply ? 'Produce a visible response.' : 'No verifiable task acceptance criteria were supplied.',
      check: isReply ? { kind: 'response' } : { kind: 'unverified' }
    }]
  };
}

function resolveDispatchKey(request: ChatStartRunRequest): string | null {
  if (request.dispatchKey === undefined) {
    return null;
  }
  const dispatchKey = request.dispatchKey.trim();
  if (dispatchKey.length === 0) {
    throw new Error('agent_dispatch_key_empty');
  }
  return dispatchKey;
}

function toExistingRunStartResult(repository: AgentSessionRepository, run: TaskRun, request: ChatStartRunRequest): ChatStartRunResult {
  const snapshot = repository.getRunExecutionSnapshot(run.id);
  if (snapshot.submissionHash !== hashToolInput(request)) throw new Error('agent_submission_input_drift');
  return {
    runId: run.id,
    mode: createChatStartRunRequestFromSnapshot(snapshot, run).mode,
    threadId: run.threadId,
    providerId: snapshot.model.providerId,
    modelId: snapshot.model.modelId,
    createdAt: run.startedAt
  };
}

function resolveRunOrigin(request: ChatStartRunRequest): RunExecutionSnapshot['runOrigin'] {
  if (request.taskSource === 'background_schedule') {
    return 'background_schedule';
  }
  if (request.workflowHint === 'propose_background_task' || request.workflowHint === 'background_task_change') {
    if (request.taskSource !== 'workbench') {
      throw new Error('agent_workflow_hint_source_invalid');
    }
    return 'workbench_creation';
  }
  if (request.mode === 'task') {
    return 'manual_task_run';
  }
  return 'chat';
}

function normalizeExplicitSkillIds(
  explicitSkillIds: ChatStartRunRequest['explicitSkillIds'],
  capabilityManifest: RunExecutionSnapshot['capabilityManifest']
): string[] {
  if (explicitSkillIds === undefined) {
    return [];
  }
  const manifestSkills = new Set(capabilityManifest.skills.map((skill) => skill.canonicalIdentity));
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const skillId of explicitSkillIds) {
    const value = skillId.trim();
    if (value.length === 0) {
      throw new Error('run_explicit_skill_id_empty');
    }
    if (!manifestSkills.has(`skill:${value}`)) {
      throw new Error(`run_explicit_skill_not_authorized:${value}`);
    }
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    normalized.push(value);
  }
  return normalized;
}

function buildCompletionSummary(input: {
  assistantMessage: string;
  successfulToolNames: readonly string[];
  workflowHint: WorkflowHint;
}): string {
  const summary = buildRunSummary(input);
  if (summary === null) {
    return '';
  }
  return summary;
}

async function observeSettledOutcomeUsage(
  outcome: Promise<RunOutcome>,
  telemetry: AgentRunTelemetryAccumulator
): Promise<void> {
  await outcome.then(
    settledOutcome => telemetry.observeModelUsage(settledOutcome.usage),
    () => undefined // Failed executions report partial usage through observeModelUsage.
  );
}

function waitForRecoveryDelay(delayMs: number, abortSignal: AbortSignal): Promise<void> {
  if (abortSignal.aborted) {
    throw new Error('chat_run_cancelled');
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    abortSignal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('chat_run_cancelled'));
      },
      { once: true }
    );
  });
}

function parseTimestamp(timestamp: string, code: string): number {
  const value = Date.parse(timestamp);
  if (!Number.isFinite(value)) {
    throw new Error(code);
  }
  return value;
}
