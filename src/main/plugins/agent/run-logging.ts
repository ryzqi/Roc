import { createHash } from 'node:crypto';
import type { ChatRunEvent } from '../../../shared/types';
import { getLogContext, type LogEvent, type PluginLogger } from '../../services/log-record';

export function logAgentRunEvent(logger: Pick<PluginLogger, 'event'> | undefined, event: ChatRunEvent, threadId?: string): void {
  if (logger === undefined) return;
  const scope = getLogContext();
  const correlation = { traceId: scope?.traceId ?? event.runId, runId: event.runId,
    threadId: 'threadId' in event ? event.threadId ?? threadId : threadId ?? scope?.threadId };
  const emit = (eventName: string, level: LogEvent['level'], metadata?: LogEvent['metadata'], durationMs?: number) => {
    logger.event({ ...correlation, eventName, level, message: eventName, metadata, durationMs });
  };

  switch (event.type) {
    case 'run_started':
      emit('agent.run.started', 'info', { modelId: event.modelId, providerId: event.providerId, mode: event.mode });
      break;
    case 'run_interrupted':
      emit('agent.run.interrupted', 'info', { interruptId: event.interruptId, kind: event.payload.kind });
      break;
    case 'run_resumed':
      emit('agent.run.resumed', 'info', { interruptId: event.interruptId });
      break;
    case 'run_continued':
      emit('agent.run.continued', 'info');
      break;
    case 'run_recovering':
      emit('agent.recovery.started', 'warn', {
        attempt: event.attempt, errorCode: event.code, nextRetryAt: event.nextRetryAt, fromCheckpoint: event.resetOutput === true
      });
      break;
    case 'run_recovered':
      emit('agent.recovery.completed', 'info', { attempt: event.attempt });
      break;
    case 'run_completed':
      emit('agent.run.completed', 'info', { modelId: event.modelId, providerId: event.providerId }, event.durationMs);
      break;
    case 'run_cancelled':
      emit('agent.run.cancelled', 'info', { reason: event.reason });
      break;
    case 'run_failed':
      emit('agent.run.failed', 'error', { errorCode: event.code, retryable: event.retryable });
      break;
    case 'assistant_block':
      if (event.block.kind === 'tool_call') logTool(event.block);
      break;
    case 'subagent_event': {
      const { subagentId, parentSubagentId, depth, execution } = event.identity;
      const identity = { subagentId, parentSubagentId, depth, execution };
      const payload = event.event;
      if (payload.kind === 'tool_call' || payload.kind === 'assistant_block') {
        if (payload.block.kind === 'tool_call') logTool(payload.block, identity);
      } else {
        emit(`agent.subagent.${payload.kind}`, payload.kind === 'failed' ? 'warn' : 'info', {
          ...identity, ...(payload.kind === 'async_status' ? { status: payload.status } : {})
        });
      }
      break;
    }
    case 'context_maintenance':
      emit(`agent.context.${event.event.slice('context_'.length)}`, event.event === 'context_compaction_failed' ? 'warn' : 'debug', {
        stage: event.stage, cycleId: event.cycleId, inputTokens: event.inputTokens, capacityTokens: event.capacityTokens,
        estimated: event.estimated, removedChars: event.removedChars, persistedChars: event.persistedChars
      });
      break;
  }

  function logTool(block: { phase: string; name: string; callId: string }, identity?: Record<string, unknown>): void {
    if (block.phase === 'start' || block.phase === 'end' || block.phase === 'error') {
      emit(`agent.tool.${block.phase}`, block.phase === 'error' ? 'warn' : 'info',
        { ...identity, callHash: createHash('sha256').update(block.callId).digest('hex').slice(0, 16),
          toolName: /^[A-Za-z0-9_.:-]{1,128}$/u.test(block.name) ? block.name : undefined });
    }
  }
}
