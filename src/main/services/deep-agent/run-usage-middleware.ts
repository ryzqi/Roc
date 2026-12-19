import { randomUUID } from 'node:crypto';
import { isRecord } from '../../../shared/records';
import { AIMessage, HumanMessage, RemoveMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import { Command, REMOVE_ALL_MESSAGES, isCommand, isGraphInterrupt } from '@langchain/langgraph';
import { z } from 'zod';
import { unwrapMiddlewareError } from '../forge-guardrails/middleware/middleware-error';
import { readDeepAgentsExecutionIdentity } from './deep-agents-execution-identity-adapter';
import { type RunUsageLedger, runInputMessageId, type RunModelConfig } from './run-usage-ledger';
import type { RunUsageObserver } from './run-usage-observer';
import { hashToolInput, type AgentToolEffectStore } from './tool-effect-store';
import { childTaskEnvelopeSchema } from '../../../shared/schemas/task-acceptance';
import type { TaskContract } from '../../../shared/schemas/task-acceptance';
import { deriveContextCapacityProfile, normalizeToolSchema, type ContextTokenCounter } from './context/context-capacity';
import type { EffectiveToolPolicy } from './model-tool-exposure';
import {toolGroupMiddlewareStateSchema} from './tools/groups';
import { createToolRoleReceipt } from './tools/roles';
import { readToolRoleExecution, withToolRoleExecution, type ToolRoleExecution } from './tools/role-execution';

export function createRunUsageMiddleware(
  ledger: RunUsageLedger,
  runId: string,
  limits: RunModelConfig,
  usageObserver: RunUsageObserver,
  effects?: AgentToolEffectStore,
  taskContract?: TaskContract,
  tokenCounter?: ContextTokenCounter,
  toolProgressScope?: string,
  toolPolicy?: EffectiveToolPolicy,
  childToolPolicies?: ReadonlyMap<string, EffectiveToolPolicy>
) {
  return createMiddleware({
    name: 'RocRunUsageMiddleware',
    stateSchema: toolGroupMiddlewareStateSchema,
    wrapModelCall: async (request, handler) => {
      request.runtime.signal?.throwIfAborted();
      if (usageObserver === undefined) throw new Error('run_model_observer_missing');
      const tools = request.tools.map(tool => {
        if (typeof tool.name !== 'string' || typeof tool.description !== 'string') {
          throw new Error('context_tool_definition_invalid');
        }
        return { name: tool.name, description: tool.description, schema: normalizeToolSchema(tool.schema) };
      });
      const execution = readRoleExecution(runId, toolPolicy);
      const roleReceipt = toolPolicy?.rolePolicy && execution ? createToolRoleReceipt(toolPolicy.rolePolicy, {
        ...execution, actualToolNames: tools.map(tool => tool.name)
      }) : undefined;
      const count = tokenCounter === undefined ? null : await tokenCounter.countMessages(request.messages);
      const profile = tokenCounter === undefined ? null : await deriveContextCapacityProfile({
        contextWindowTokens: limits.contextWindowTokens,
        counter: tokenCounter,
        systemPrompt: typeof request.systemMessage.content === 'string' ? request.systemMessage.content :
          JSON.stringify(request.systemMessage.content),
        tools
      });
      return await usageObserver.invoke({
        messages: [request.systemMessage, ...request.messages],
        purpose: 'agent',
        visibleTools: tools.map(tool => {
          const {schemaHash: catalogSchemaHash, ...observation} = toolPolicy?.describeTool(tool.name) ?? {};
          // The catalog canonicalizes enum/required sets. Provider declarations keep
          // their order; do not overwrite this fingerprint with the catalog hash.
          return {name: tool.name, ...observation, schemaHash: hashToolInput(tool.schema ?? null),
            ...(catalogSchemaHash === undefined ? {} : {catalogSchemaHash})};
        }),
        toolDiscovery: toolPolicy?.describeDiscovery(roleReceipt, request.state),
        estimatedInputTokens: count === null || profile === null ? null : count.tokens + profile.systemToolOverheadTokens,
        // Provider framing and tool encoding are estimated even when text tokenization is exact.
        estimateApproximate: tokenCounter === undefined ? null : true,
        responseMessage: readModelCallMessage,
        invoke: async () => await handler(request)
      });
    },
    wrapToolCall: async (request, handler) => {
      const identity = readDeepAgentsExecutionIdentity(request.runtime?.configurable);
      request.runtime.signal?.throwIfAborted();
      const isChildTask = request.toolCall.name === 'task';
      if (isChildTask && identity?.executionPath !== 'main') throw new Error('run_child_task_depth_exhausted');
      if (effects !== undefined && identity !== null && request.toolCall.id !== undefined && effects.readState({
        ...identity, runId, toolCallId: request.toolCall.id
      }).status === 'succeeded') return await handler(request);
      // Every dispatch attempt has a reservation; durable effect replay above does not dispatch.
      if (isChildTask && (identity === null || request.toolCall.id === undefined)) throw new Error('run_child_task_identity_missing');
      const callId = isChildTask
        ? `child_${hashToolInput({ executionPath: identity!.executionPath, toolCallId: request.toolCall.id })}`
        : randomUUID();
      const inputHash = hashToolInput({ name: request.toolCall.name, args: request.toolCall.args });
      const execution = readRoleExecution(runId, toolPolicy);
      let envelope: unknown = { name: request.toolCall.name, inputHash,
        ...toolPolicy?.describeTool(request.toolCall.name),
        ...(execution ? {roleExecution: {...execution, policyVersion: toolPolicy?.rolePolicy?.policyVersion}} : {}) };
      let childExecution: ToolRoleExecution | undefined;
      if (isChildTask) {
        const args = request.toolCall.args;
        if (!isRecord(args)) throw new Error('run_child_task_arguments_invalid');
        const {description, subagent_type: subagentType} = args;
        if (typeof description !== 'string' || typeof subagentType !== 'string') throw new Error('run_child_task_arguments_invalid');
        const childPolicy = childToolPolicies?.get(subagentType);
        if (childToolPolicies !== undefined && childPolicy?.rolePolicy === undefined) throw new Error('run_child_task_role_not_registered');
        if (childPolicy?.rolePolicy) childExecution = {runId, subagentId: callId, role: childPolicy.rolePolicy.role};
        const artifactRefs = (taskContract?.criteria ?? []).flatMap((criterion) => criterion.check.kind === 'artifact_sha256'
          ? [{ path: criterion.check.path, sha256: criterion.check.sha256 }]
          : []);
        const childEnvelope = childTaskEnvelopeSchema.parse({
          schemaVersion: 1,
          childTaskId: callId,
          parentRunId: runId,
          subagentType,
          taskDescription: description,
          taskDescriptionHash: hashToolInput(description),
          // Compatibility summary derived from configured identities, never a grant.
          permissions: childPermissionSummary(childPolicy),
          artifactRefs,
          acceptanceCriteria: (taskContract?.criteria ?? []).map((criterion) => ({
            id: criterion.id,
            description: criterion.description
          }))
        });
        envelope = {...childEnvelope, ...(childExecution && childPolicy?.rolePolicy ? {
          roleExecution: childExecution,
          rolePolicy: {
            source: 'configured_role_policy', role: childPolicy.rolePolicy.role,
            policyVersion: childPolicy.rolePolicy.policyVersion,
            allowedCanonicalIds: childPolicy.rolePolicy.allowedCanonicalIds,
            allowedToolNames: [...childPolicy.allowedTools].sort()
          }
        } : {})};
      }
      ledger.reserve(runId, limits, { id: callId, kind: isChildTask ? 'child' : 'tool', tokens: 0, inputHash, envelope });
      let result: ToolMessage | Command;
      let childResult: ToolMessage | undefined;
      try {
        result = await (childExecution ? withToolRoleExecution(childExecution, () => handler(request)) : handler(request));
        if (isChildTask) childResult = readChildTaskResult(result, request.toolCall.id!);
        if (childExecution && isCommand(result)) {
          // Isolated children return their task result, not private middleware
          // channels. Otherwise parallel tasks overwrite parent LastValue state.
          // Keep the original ToolMessage (including its checkpoint artifact).
          if (!isRecord(result.update) || !Array.isArray(result.update.messages)) {
            throw new Error('run_child_task_result_invalid');
          }
          result = new Command({update: {messages: result.update.messages},
            graph: result.graph, goto: result.goto, resume: result.resume});
        }
      } catch (error) {
        if (isChildTask && isGraphInterrupt(unwrapMiddlewareError(error))) {
          ledger.suspendChild(runId, callId);
          throw error;
        }
        ledger.settle(runId, callId, 0, isChildTask ? 'unknown' : 'settled', undefined, isChildTask ? {
          outcomeStatus: 'failed',
          failureCode: safeChildFailureCode(error)
        } : {});
        throw error;
      }
      const childFailed = childResult?.status === 'error';
      ledger.settle(runId, callId, 0, 'settled', childResult ? hashToolInput(childResult.content) : undefined,
        isChildTask ? {
          outcomeStatus: childFailed ? 'failed' : 'completed',
          ...(childFailed ? { failureCode: 'child_task_reported_error' } : {})
        } : {});
      if (ToolMessage.isInstance(result)) {
        const progress = ledger.recordProgress(runId, request.toolCall.name, request.toolCall.args,
          { content: result.content, status: result.status }, execution?.subagentId ?? toolProgressScope);
        if (progress === 'repeated_result') {
          return new ToolMessage({...result.toDict().data, content: result.content, tool_call_id: result.tool_call_id,
            response_metadata: {...result.response_metadata, roc_repeated_result: true}});
        }
      }
      return result;
    }
  });
}

/** Modern task tools may return a Command; only their bound ToolMessage settles the child. */
function readChildTaskResult(result: unknown, toolCallId: string): ToolMessage {
  const messages = isCommand(result) && isRecord(result.update) && Array.isArray(result.update.messages)
    ? result.update.messages : [result];
  const matches = messages.filter(message => ToolMessage.isInstance(message) &&
    message.name === 'task' && message.tool_call_id === toolCallId);
  if (matches.length !== 1 || messages.length !== 1) throw new Error('run_child_task_result_invalid');
  return matches[0] as ToolMessage;
}

function readRoleExecution(runId: string, policy?: EffectiveToolPolicy): ToolRoleExecution | undefined {
  if (policy?.rolePolicy === undefined) return undefined;
  const execution = readToolRoleExecution();
  if (!execution || execution.runId !== runId || execution.role !== policy.rolePolicy.role) {
    throw new Error('run_child_role_identity_missing');
  }
  return execution;
}

function childPermissionSummary(policy?: EffectiveToolPolicy): Array<'workspace_read' | 'research_read' | 'web_search' | 'web_read'> {
  const permissions: Array<'workspace_read' | 'research_read' | 'web_search' | 'web_read'> = [];
  if (!policy) return permissions;
  if (['ls', 'read_file', 'glob', 'grep'].some(name => policy.allowedTools.has(name))) permissions.push('workspace_read');
  if ([...policy.allowedTools].some(name => {
    const contract = policy.contracts.get(name);
    return contract?.canonicalIdentity === `research:${name}` && contract.provenance.kind === 'builtin' &&
      (contract.effectClass === 'none' || contract.effectClass === 'network_read');
  })) permissions.push('research_read');
  for (const name of ['web_search', 'web_read'] as const) if (policy.allowedTools.has(name)) permissions.push(name);
  return permissions;
}

/** LangChain 1.5 returns messages plus structuredResponse for a parsed response. */
function readModelCallMessage(result: unknown): AIMessage | null {
  if (AIMessage.isInstance(result)) return result;
  if (!isRecord(result) || !Array.isArray(result.messages)) return null;
  const message: unknown = result.messages[0];
  return AIMessage.isInstance(message) ? message : null;
}

function safeChildFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9_:-]{1,100}$/i.test(message) ? message : 'child_task_failed';
}

// Corrections enter main state before compaction; child agents never own the user inbox.
export function createRunCorrectionMiddleware(ledger: RunUsageLedger, runId: string) {
  return createMiddleware({
    name: 'RocRunCorrectionMiddleware',
    stateSchema: z.object({ rocRunInputProjection: runInputProjectionSchema.optional() }),
    wrapModelCall: async (request, handler) => {
      // A saved model node and jumpTo=model skip beforeModel. Consumption records
      // provider delivery, so a failed attempt can leave a consumed inbox item
      // without a checkpoint projection. Recover that item from the inbox.
      const { pending, projection } = projectRunInputs(ledger, runId, request.messages, request.state.rocRunInputProjection);
      if (pending.length === 0) return await handler(request);
      const response = await handler({ ...request, messages: [...request.messages, ...pending] });
      // LangChain writes its tracked AIMessage before collected Commands. Replace
      // that sequence to keep the input before its response for all afterModel hooks.
      return new Command({ update: {
        messages: [new RemoveMessage({ id: REMOVE_ALL_MESSAGES }), ...request.messages, ...pending, response],
        rocRunInputProjection: projection
      } });
    },
    beforeModel: state => {
      const { pending, projection, changed } = projectRunInputs(ledger, runId, state.messages, state.rocRunInputProjection);
      if (pending.length === 0 && !changed) return;
      return { messages: pending, rocRunInputProjection: projection };
    }
  });
}

const runInputProjectionSchema = z.object({ runId: z.string(), submissionIds: z.array(z.string()) });

/** Checkpoint evidence of projection, not a second queue; the inbox owns content and scheduling. */
function projectRunInputs(
  ledger: RunUsageLedger,
  runId: string,
  messages: readonly BaseMessage[],
  previous: z.infer<typeof runInputProjectionSchema> | undefined
) {
  const previousIds = previous?.runId === runId ? previous.submissionIds : [];
  const projected = new Set(previousIds);
  const present = new Set(messages.map(message => message.id));
  const pending: HumanMessage[] = [];
  for (const item of ledger.claimRunInputs(runId)) {
    if (item.status === 'withdrawn') continue;
    const id = runInputMessageId(runId, item.submissionId);
    const legacyMessage = messages.find(message => message.id === `roc-correction:${item.submissionId}`);
    const legacyPresent = legacyMessage !== undefined && legacyMessage.content === item.content &&
      ledger.ownsLegacyInputMessage(runId, item.submissionId);
    if (present.has(id) || legacyPresent) {
      projected.add(item.submissionId);
      continue;
    }
    if (item.kind === 'follow_up' && item.status === 'queued') continue;
    // Compaction may legitimately remove a delivered human message. Only recover
    // consumed inputs absent from both the messages and their durable projection.
    if (item.status === 'consumed' && projected.has(item.submissionId)) continue;
    pending.push(new HumanMessage({ id, content: item.content }));
    projected.add(item.submissionId);
  }
  return {
    pending,
    projection: { runId, submissionIds: [...projected] },
    changed: projected.size > 0 && (previous?.runId !== runId || projected.size !== previousIds.length)
  };
}
