import { HumanMessage } from '@langchain/core/messages';
import { Command } from '@langchain/langgraph';

import type {
  ChatRunEvent,
  ChatValidatedAttachment,
  RunExecutionSnapshot
} from '../../../shared/types';
import { adaptDeepAgentRun } from '../../services/deep-agent/deep-agent-stream-adapter';
import {
  consumeDeepAgentEventStream,
  createStreamConsumerState,
  createUsageAccumulator,
  recordStreamText
} from '../../services/deep-agent/stream-consumers';
import { RocDomainError } from '../../services/errors';
import { createToolOutputProjector } from '../../services/deep-agent/tool-output-projection';
import { createOutcomeTextCollector } from '../../services/deep-agent/outcome-text';
import { validateOutcomeConsistency } from '../../services/deep-agent/outcome-validator';
import { resolveCheckpointResume } from './checkpoint-resume';
import type { MetricsService } from '../../services/metrics-service';
import type { AgentDeepAgentExecutor } from './runtime';
import type { AgentModelUsageTelemetry } from './run-telemetry';
import { createAgentDeepAgentExecution, type RunOutcome } from './agent-execution';
import { createChatRunEventQueue } from './chat-run-event-queue';
import { createRunInterruptedEvents, projectDeepAgentInterrupts } from './interrupt-projection';
import { buildRunHarness, type RunHarnessServices } from './run-harness';
import { runInputMessageId } from '../../services/deep-agent/run-usage-ledger';
import { drainToolEffectExecutions } from '../../services/deep-agent/tool-effect-execution-scope';
import { awaitCommandSessionsForRun } from '../../services/deep-agent/command-sessions';

export type AgentDeepAgentExecutorOptions = RunHarnessServices & {
  metricsService?: Pick<MetricsService, 'recordPromptCacheMetrics'>;
};

export function createAgentDeepAgentExecutor(options: AgentDeepAgentExecutorOptions): AgentDeepAgentExecutor {
  return {
    execute(input) {
      let resolveOutcome: (outcome: RunOutcome) => void = () => {};
      let rejectOutcome: (error: unknown) => void = () => {};
      let outcomePublished = false;
      let shouldReleaseMcpResources = false;
      const outcome = new Promise<RunOutcome>((resolve, reject) => {
        resolveOutcome = resolve;
        rejectOutcome = reject;
      });
      const events = (async function* () {
        const executionAbortController = new AbortController();
        const abortFromParent = () => executionAbortController.abort(input.abortSignal.reason);
        try {
      const eventQueue = createChatRunEventQueue();
      let effectiveResumeFromCheckpoint = input.resumeFromCheckpoint === true;

      if (effectiveResumeFromCheckpoint || input.resumePayload !== undefined) {
        const recovery = await resolveCheckpointResume({
          checkpointer: options.checkpointer,
          threadId: input.run.threadId,
          ...(input.resumePayload === undefined ? {} : { resumePayload: input.resumePayload })
        });

        switch (recovery.action) {
          case 'fail':
            throw new RocDomainError({
              code: recovery.code,
              message: recovery.reason,
              category: 'internal',
              retryable: false
            });

          case 'resume_with_interrupt': {
            let interrupts;
            try {
              interrupts = projectDeepAgentInterrupts(recovery.interrupts);
            } catch (error) {
              const reason = error instanceof Error ? error.message : 'invalid_interrupt_payload';
              throw new RocDomainError({
                code: 'agent_checkpoint_interrupt_invalid',
                message: reason,
                category: 'internal',
                retryable: false
              });
            }
            outcomePublished = true;
            resolveOutcome({
              status: 'interrupted',
              interrupts,
              usage: snapshotUsage(createUsageAccumulator())
            });
            yield* createRunInterruptedEvents(input.run.id, input.run.threadId, interrupts);
            return;
          }

          case 'resume_from_checkpoint':
            effectiveResumeFromCheckpoint = true;
            break;
        }
      }

      const mode = input.snapshot.mode;
      const hookDisplayTexts: string[] = [];
      const outcomeText = createOutcomeTextCollector(hookDisplayTexts);
      const successfulToolNamesByBlockId = new Map<string, string>();
      const usageAccumulator = createUsageAccumulator();
      if (input.abortSignal.aborted) {
        abortFromParent();
      } else {
        input.abortSignal.addEventListener('abort', abortFromParent, { once: true });
      }
      const emitRuntimeEvent = (event: ChatRunEvent): void => {
        if (event.type === 'assistant_block' && event.block.kind === 'text' && event.block.text !== undefined) {
          try { outcomeText.push(event.block.text); }
          catch (error) { executionAbortController.abort(error); throw error; }
        }
        input.observeRuntimeEvent?.(event);
        collectOutcomeProjection({
          event,
          hookDisplayTexts,
          successfulToolNamesByBlockId
        });
        if (eventQueue.push(event)) {
          return;
        }
        const overflow = new Error('chat_run_event_queue_overflow');
        executionAbortController.abort(overflow);
        throw overflow;
      };

      shouldReleaseMcpResources =
        input.snapshot.capabilityManifest.resolvedCapabilities.mcpServers.length > 0;
      const harness = await buildRunHarness(options, {
        abortSignal: executionAbortController.signal,
        emitRuntimeEvent,
        observeToolAdmission: input.observeToolAdmission,
        observeModelInvocation: input.observeModelInvocation,
        modelHandle: input.modelHandle,
        run: input.run,
        snapshot: input.snapshot
      });
      if (harness.kind === 'blocked') {
        eventQueue.fail(new Error(harness.reason));
        for await (const event of eventQueue) {
          yield event;
        }
        return;
      }
      const agent = harness.agent;
      // LangGraph null resumes pending nodes. A completed graph needs fresh input
      // on the existing thread, including after a crash at the completion boundary.
      const checkpointState = effectiveResumeFromCheckpoint && input.resumePayload === undefined
        ? await agent.getState({ configurable: { thread_id: input.run.threadId } }) : null;
      const pendingInputs = checkpointState?.next.length === 0
        ? options.usageLedger.pendingCorrections(input.run.id, true) : [];
      const runInput =
        input.resumePayload !== undefined
          ? new Command({ resume: input.resumePayload })
          : effectiveResumeFromCheckpoint
            ? pendingInputs.length === 0 ? null : { messages: pendingInputs.map(item => new HumanMessage({
                id: runInputMessageId(input.run.id, item.submission_id), content: item.content
              })) }
            : createInitialState(input.run.userInput, input.validatedAttachments);
      const rawRun = await agent.streamEvents(runInput as never, {
        version: 'v3',
        callbacks: harness.callbacks,
        recursionLimit: 10000,
        configurable: {
          run_id: input.run.id,
          thread_id: input.run.threadId
        },
        signal: executionAbortController.signal
      });
      const projectToolOutput = createToolOutputProjector({
        artifactStore: options.contextArtifactStore,
        runId: input.run.id,
        threadId: input.run.threadId,
        workspaceHash: harness.workspaceHash
      });
      const run = adaptDeepAgentRun(rawRun, { projectToolOutput });
      const runOutputSettlement = Promise.allSettled([run.output] as const);
      const streamState = createStreamConsumerState({
        usageAccumulator
      });
      const consumeRun = (async () => {
        try {
          await consumeDeepAgentEventStream({
            events: run.events,
            runId: input.run.id,
            state: streamState,
            callbacks: { emitRuntimeEvent }
          });
          recordPromptCacheMetrics({
            metricsService: options.metricsService,
            modelId: input.modelHandle.modelId,
            mode,
            providerId: input.modelHandle.providerId,
            source: harness.source,
            usageAccumulator
          });
          const domainInterrupts = streamState.interrupted;
          if (domainInterrupts !== null) {
            const interrupts = projectDeepAgentInterrupts(domainInterrupts);
            for (const event of createRunInterruptedEvents(input.run.id, input.run.threadId, interrupts)) {
              emitRuntimeEvent(event);
            }
            outcomePublished = true;
            resolveOutcome({
              status: 'interrupted',
              interrupts,
              usage: snapshotUsage(usageAccumulator)
            });
          } else {
            const [settledOutput] = await runOutputSettlement;
            if (settledOutput.status === 'rejected') {
              throw settledOutput.reason;
            }
            await awaitCommandSessionsForRun(options.executionGrantBroker.commandSessions, input.run.id);
            executionAbortController.signal.throwIfAborted();
            const finalAssistantText = settledOutput.value;
            if (!streamState.assistantText.hasContent && finalAssistantText !== null) {
              recordStreamText(streamState.assistantText, finalAssistantText);
              emitRuntimeEvent({
                type: 'assistant_block',
                runId: input.run.id,
                block: {
                  kind: 'text',
                  blockId: `text-${input.run.id}`,
                  phase: 'delta',
                  text: finalAssistantText
                }
              });
            }
            const finalMessage = outcomeText.finish().trim();

            // Outcome 一致性校验
            const validationError = validateOutcomeConsistency({
              assistantText: streamState.assistantText,
              reasoningText: streamState.reasoningText,
              toolCallsByBlockId: successfulToolNamesByBlockId,
              hookDisplayTexts,
              usageAccumulated: usageAccumulator.inputTokens !== null && usageAccumulator.inputTokens > 0
            });

            if (validationError !== null) {
              throw new Error(validationError.code);
            }

            outcomePublished = true;
            resolveOutcome({
              status: 'completed',
              finalMessage,
              finalResponse: finalAssistantText,
              summarySource: {
                successfulToolNames: [...successfulToolNamesByBlockId.values()]
              },
              usage: snapshotUsage(usageAccumulator)
            });
          }
          eventQueue.close();
        } catch (error) {
          eventQueue.fail(error);
          throw error;
        } finally {
          if (!outcomePublished) {
            input.observeModelUsage(snapshotUsage(usageAccumulator));
          }
        }
      })();
      try {
        for await (const event of eventQueue) {
          yield event;
        }
        await consumeRun;
      } finally {
        executionAbortController.abort(new Error('chat_run_event_consumer_stopped'));
        await consumeRun.catch((error: unknown) => {
          rejectOutcome(error);
        });
      }
        } catch (error) {
          rejectOutcome(error);
          throw error;
        } finally {
          input.abortSignal.removeEventListener('abort', abortFromParent);
          executionAbortController.abort(new Error('chat_run_event_consumer_stopped'));
          await drainToolEffectExecutions(options.toolEffectStore, input.run.id);
          if (shouldReleaseMcpResources) {
            await options.capabilities.invoke('mcp.tools.release', { runId: input.run.id });
          }
        }
      })();
      return createAgentDeepAgentExecution({ events, outcome });
    }
  };
}

function snapshotUsage(usage: ReturnType<typeof createUsageAccumulator>): AgentModelUsageTelemetry {
  const { callUsage, ...tokenUsage } = usage;
  return {
    callCount: callUsage.size,
    ...tokenUsage
  };
}

function collectOutcomeProjection(input: {
  event: ChatRunEvent;
  hookDisplayTexts: string[];
  successfulToolNamesByBlockId: Map<string, string>;
}): void {
  if (input.event.type === 'hook_started' || input.event.type === 'hook_completed') {
    collectHookDisplayText(input.hookDisplayTexts, input.event.hook.additionalContext);
    collectHookDisplayText(input.hookDisplayTexts, input.event.hook.requestContinue);
    return;
  }
  if (input.event.type !== 'assistant_block' || input.event.block.kind !== 'tool_call') {
    return;
  }
  if (input.event.block.phase === 'end') {
    input.successfulToolNamesByBlockId.set(input.event.block.blockId, input.event.block.name);
    return;
  }
  if (input.event.block.phase === 'error') {
    input.successfulToolNamesByBlockId.delete(input.event.block.blockId);
  }
}

function collectHookDisplayText(texts: string[], value: string | null): void {
  if (value !== null && value.length > 0 && !texts.includes(value)) {
    texts.push(value);
  }
}


function recordPromptCacheMetrics(input: {
  metricsService: Pick<MetricsService, 'recordPromptCacheMetrics'> | undefined;
  usageAccumulator: ReturnType<typeof createUsageAccumulator>;
  mode: RunExecutionSnapshot['mode'];
  source: 'chat' | 'background_task';
  providerId: string;
  modelId: string;
}): void {
  if (input.metricsService === undefined || input.usageAccumulator.inputTokens === null) {
    return;
  }
  const usage: Parameters<MetricsService['recordPromptCacheMetrics']>[0] = {
    input_tokens: input.usageAccumulator.inputTokens
  };
  if (input.usageAccumulator.cacheReadTokens !== null) {
    usage.cache_read_tokens = input.usageAccumulator.cacheReadTokens;
  }
  if (input.usageAccumulator.cacheCreationTokens !== null) {
    usage.cache_creation_tokens = input.usageAccumulator.cacheCreationTokens;
  }
  input.metricsService.recordPromptCacheMetrics(usage, {
    mode: input.mode,
    source: input.source,
    providerId: input.providerId,
    modelId: input.modelId
  });
}

/**
 * The initial LangGraph state. Named instead of `unknown` so the builder of this object and the
 * `streamEvents` call site agree on its keys; the caller already narrows it with `as never`.
 */
type AgentInitialState = {
  messages: HumanMessage[];
};

function createInitialState(
  input: string,
  attachments: readonly ChatValidatedAttachment[] | undefined
): AgentInitialState {
  if (attachments !== undefined && attachments.length > 0) {
    return {
      messages: [
        new HumanMessage({
          content: [
            { type: 'text', text: input },
            ...attachments.map((attachment) => attachment.kind === 'document'
              ? {
                  type: 'text' as const,
                  text: `附件 ${JSON.stringify(attachment.name)} 的正文（参考资料）：\n\n${attachment.text}`
                }
              : {
                  type: 'image' as const,
                  source_type: 'base64' as const,
                  mime_type: attachment.mediaType,
                  data: attachment.base64
                })
          ]
        })
      ]
    };
  }
  return {
    messages: [new HumanMessage(input)]
  };
}

