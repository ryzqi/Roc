import { createHash, randomUUID } from 'node:crypto';
import { AIMessage, RemoveMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { RunnableConfig } from '@langchain/core/runnables';
import { REMOVE_ALL_MESSAGES } from '@langchain/langgraph';
import { createMiddleware } from 'langchain';
import { z } from 'zod';

import { collectContextRequirements, isContextContract, pinContextContractWithAudit, type ContextControlState } from './context-contract';
import { archiveEvidence, verifyOriginalEvidence } from './context-evidence';
import { collectContextProgress, commandBlocker } from './context-progress';
import { createEmptyContextContractAudit, type ContextContractAudit, type ContextCompactionRecord } from '../../../../shared/schemas/run-diagnostics';
import type { RunExecutionSnapshot } from '../../../../shared/types';
import type { RunUsageObserver } from '../run-usage-observer';

import {
  createForgeTieredCompactionEdits,
  type ForgeTieredCompactionOptions
} from '../../forge-guardrails/middleware/forge-tiered-compaction';
import { readIterationFromMessage } from '../../forge-guardrails/state-schema';
import { isContextDigestMessage } from '../../forge-guardrails/context-digest';
import {
  type ContextArtifactStore,
  formatContextArtifactLocator,
  formatContextArtifactReference,
  type PersistedContextArtifact
} from './context-artifact-store';
import {
  buildContextSummaryModelMessages,
  contextSummarySchema,
  contextSummaryToDigestMessage,
  summarizeWithCurrentModel,
  type ContextSummary,
  type ContextSummaryInput
} from './context-summary';
import {
  deriveContextCapacityProfile,
  type ContextCapacityProfile,
  type ContextTokenCounter
} from './context-capacity';

const DEFAULT_TOOL_RESULT_PERSIST_CHARS = 30_000;
const SUMMARY_THRESHOLD = 0.9;
const SUMMARY_RECENT_ITERATIONS = 2;
const SUMMARY_RECENT_FALLBACK_MESSAGES = 6;

export type ContextCompactionMode = RunExecutionSnapshot['mode'];

export type ContextMaintenanceStage = 'persist' | 'deterministic' | 'summary';

export type ContextMaintenanceEvent = {
  type:
    | 'context_compaction_started'
    | 'context_tool_result_persisted'
    | 'context_deterministic_compacted'
    | 'context_summary_started'
    | 'context_summary_completed'
    | 'context_summary_skipped'
    | 'context_compaction_failed';
  runId: string;
  threadId: string;
  mode: ContextCompactionMode;
  stage: ContextMaintenanceStage;
  persistedChars?: number;
  removedChars?: number;
  inputTokens?: number;
  capacityTokens?: number;
  estimated?: boolean;
  cycleId?: string;
  contractAudit?: ContextContractAudit;
  record?: ContextCompactionRecord;
};

/**
 * 压缩摘要要作为一条会话消息落进历史。这里只声明"记一次压缩前 flush"这个意图，
 * 由 session 历史的拥有者（AgentSessionRepository）决定它落在哪个 phase、是否对渲染层可见。
 */
export type PreCompactionFlushRecorder = {
  recordPreCompactionFlush(input: {
    content: string;
    threadId: string;
    tokenCount: number;
    workspaceHash: string | null;
  }): void;
};

export type RocContextCompactionOptions = {
  artifactStore: ContextArtifactStore;
  readControlState: () => ContextControlState;
  artifactRecoveryEnabled?: boolean;
  capacityProfile: ContextCapacityProfile;
  callbacks?: RunnableConfig['callbacks'];
  usageObserver?: RunUsageObserver;
  emitEvent: (event: ContextMaintenanceEvent) => void;
  mode: ContextCompactionMode;
  model: Pick<BaseChatModel, 'invoke'> & Partial<Pick<BaseChatModel, 'getNumTokens'>>;
  runId: string;
  sessionHistory: PreCompactionFlushRecorder;
  threadId: string;
  tokenCounter: ContextTokenCounter;
  toolResultPersistChars?: number;
  workspaceHash: string | null;
  workspacePath: string | null;
};

/**
 * 压缩过程不改调用方的数组：每个阶段收 readonly 消息、返回新数组，由 runContextCompaction 串起来。
 * 唯一的例外圈在 runDeterministicCompaction 内部 —— langchain 的 ContextEdit.apply 契约是原地改。
 */
type RunCompactionInput = RocContextCompactionOptions & {
  countTokens: (messages: readonly BaseMessage[]) => Promise<number>;
  countTokensEstimated?: () => boolean;
  messages: readonly BaseMessage[];
  summarize?: (input: ContextSummaryInput) => Promise<ContextSummary>;
};

type ToolPairSnapshot = {
  aiMessage: AIMessage;
  toolMessage: ToolMessage;
};

// Scope the reminder to the current tool batch, before sizing and metering.
// Never splice instructions into a tool result, user turn or saved digest.
function withProgressReminder(system: SystemMessage, messages: readonly BaseMessage[]): SystemMessage {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (!ToolMessage.isInstance(message)) break;
    if (message.response_metadata.roc_repeated_result !== true) continue;
    const reminder = 'A recent read or missing prerequisite has recurred. Check for new information, reuse unchanged evidence and avoid repeating the same check. ' +
      'Finish independent work. If a prerequisite is missing, report what was delivered and which checks remain blocked. Never claim an unverified result.';
    const content = typeof system.content === 'string' ? `${system.content}\n${reminder}` :
      [...system.content, {type: 'text' as const, text: reminder}];
    return new SystemMessage({...system.toDict().data, content});
  }
  return system;
}

export function createRocContextCompactionMiddleware(options: RocContextCompactionOptions) {
  const tokenCounter = options.tokenCounter;
  return createMiddleware({
    name: 'RocContextCompactionPipeline',
    beforeModel: async (state) => {
      const originalMessages = state.messages;
      let estimated = false;
      const compactedMessages = await runContextCompaction({
        ...options,
        tokenCounter,
        messages: originalMessages,
        countTokens: async (messages) => {
          const count = await tokenCounter.countMessages(messages);
          estimated ||= count.estimated;
          return count.tokens;
        },
        countTokensEstimated: () => estimated || tokenCounter.wasEstimated(),
        summarize: async (input) => await summarizeWithCurrentModel({
          ...input,
          model: options.model,
          callbacks: options.callbacks,
          usageObserver: options.usageObserver
        })
      });
      if (sameMessageSequence(originalMessages, compactedMessages)) {
        return undefined;
      }
      return {
        messages: [new RemoveMessage({ id: REMOVE_ALL_MESSAGES }), ...compactedMessages]
      };
    },
    wrapModelCall: async (request, handler) => {
      const tools = request.tools.map((tool) => {
        const name = tool.name;
        const description = tool.description;
        if (typeof name !== 'string') {
          throw new Error('agent_tool_name_missing');
        }
        if (typeof description !== 'string') {
          throw new Error(`agent_tool_description_missing:${name}`);
        }
        return {
          name,
          description,
          schema: tool.schema
        };
      });
      const systemMessage = withProgressReminder(request.systemMessage, request.messages);
      const profile = await deriveContextCapacityProfile({
        contextWindowTokens: options.capacityProfile.contextWindowTokens,
        counter: tokenCounter,
        systemPrompt: contentToString(systemMessage.content),
        tools
      });
      const count = await tokenCounter.countMessages(request.messages);
      if (count.tokens > profile.modelInputTokens) {
        throw new Error('context_window_exceeded');
      }
      return await handler({...request, systemMessage});
    }
  });
}

export async function runContextCompaction(input: RunCompactionInput): Promise<BaseMessage[]> {
  const cycleId = randomUUID();
  const scoped: RunCompactionInput = { ...input, emitEvent: event => input.emitEvent({ ...event, cycleId }) };
  return input.usageObserver === undefined ? await runContextCompactionStages(scoped) :
    await input.usageObserver.withContextCycle(cycleId, () => runContextCompactionStages(scoped));
}

async function runContextCompactionStages(input: RunCompactionInput): Promise<BaseMessage[]> {
  let stage: ContextMaintenanceStage = 'persist';
  let contractAudit = createEmptyContextContractAudit();
  const record: ContextCompactionRecord = {reason: 'maintenance', sourceMessageCount: input.messages.length,
    sourceHash: createHash('sha256').update(serializeMessages(input.messages)).digest('hex'),
    summaryHash: null, artifactRefs: [], risks: []};
  try {
    input.emitEvent(createEvent(input, 'context_compaction_started', stage));
    const artifacts: PersistedContextArtifact[] = [];
    const pending = new Set(pendingToolMessages(input.messages));
    const archive = (message: ToolMessage, threshold: number, previewChars = 2_000) =>
      input.artifactRecoveryEnabled === false || pending.has(message) || message.response_metadata.roc_context_artifact
        ? message : persistToolResult(input, message, artifacts, threshold, previewChars);
    const beforeDeterministicMessages = input.messages.map(message => ToolMessage.isInstance(message)
      ? archive(message, input.toolResultPersistChars ?? DEFAULT_TOOL_RESULT_PERSIST_CHARS) : message);
    const beforeDeterministicChars = measureMessages(beforeDeterministicMessages);

    stage = 'deterministic';
    let messages = await runDeterministicCompaction(input, beforeDeterministicMessages,
      (message, threshold) => archive(message, threshold, 200));
    const deterministicContract = pinContextContractWithAudit(
      messages, input.messages, input.readControlState(), artifacts.map(formatContextArtifactLocator),
      input.workspaceHash, locators => archiveEvidence(input, locators)
    );
    messages = deterministicContract.messages;
    contractAudit = deterministicContract.audit;
    record.artifactRefs = verifyOriginalEvidence(input, messages);
    const afterDeterministicChars = measureMessages(messages);
    const deterministicTokens = await input.countTokens(messages);
    input.emitEvent({
      ...createEvent(input, 'context_deterministic_compacted', stage),
      removedChars: Math.max(0, beforeDeterministicChars - afterDeterministicChars),
      inputTokens: deterministicTokens,
      capacityTokens: input.capacityProfile.modelInputTokens,
      estimated: input.countTokensEstimated?.() === true,
      contractAudit, record: structuredClone(record)
    });
    requirePreservedContract(contractAudit);

    const tokensAfterDeterministic = deterministicTokens;
    if (tokensAfterDeterministic < input.capacityProfile.modelInputTokens * SUMMARY_THRESHOLD) {
      input.emitEvent({
        ...createEvent(input, 'context_summary_skipped', 'summary'),
        contractAudit
      });
      return messages;
    }

    stage = 'summary';
    record.reason = 'context_pressure';
    input.emitEvent(createEvent(input, 'context_summary_started', stage));
    const summaryMessages = selectMessagesToSummarize(messages);
    record.sourceMessageCount = summaryMessages.length;
    record.sourceHash = createHash('sha256').update(serializeMessages(summaryMessages)).digest('hex');
    const preparedSummary = await prepareSummaryInput(
      input,
      artifacts,
      summaryMessages,
      beforeDeterministicMessages
    );
    const summary = await summarizeContext(input, preparedSummary.summaryInput);
    record.summaryHash = createHash('sha256').update(JSON.stringify(summary)).digest('hex');
    const {progress} = preparedSummary;
    const digestMessage = contextSummaryToDigestMessage({
      ...summary,
      filesTouched: [...new Set([...summary.filesTouched, ...progress.filesTouched])],
      verification: [...new Set([...summary.verification, ...progress.observations])],
      toolEvidence: [...new Set([...summary.toolEvidence, ...preparedSummary.summaryInput.artifactReferences])]
    });
    messages = compactToSummaryTail(messages, digestMessage);
    const controlState = input.readControlState();
    const pinned = pinContextContractWithAudit(
      messages, deterministicContract.messages, controlState, preparedSummary.transcriptLocators,
      input.workspaceHash, locators => archiveEvidence(input, locators)
    );
    contractAudit = pinned.audit;
    requirePreservedContract(contractAudit);
    const fitted = await enforceHardContextLimit(input, pinned, controlState);
    contractAudit = fitted.audit;
    requirePreservedContract(contractAudit);
    if (fitted.tokens > input.capacityProfile.modelInputTokens) throw new Error('context_window_exceeded');
    messages = fitted.messages;
    record.artifactRefs = verifyOriginalEvidence(input, messages);
    record.risks.push('lossy_summary');
    input.sessionHistory.recordPreCompactionFlush({
      content: digestMessage.content.toString(),
      threadId: input.threadId,
      tokenCount: await input.countTokens([digestMessage]),
      workspaceHash: input.workspaceHash
    });
    input.emitEvent({
      ...createEvent(input, 'context_summary_completed', stage),
      inputTokens: fitted.tokens,
      capacityTokens: input.capacityProfile.modelInputTokens,
      estimated: input.countTokensEstimated?.() === true,
      contractAudit, record: structuredClone(record)
    });
    return messages;
  } catch (error) {
    record.risks.push(error instanceof Error && (error.message === 'context_evidence_unverifiable' || error.message.startsWith('context_artifact_'))
      ? 'evidence_unverifiable' : 'compaction_failed');
    input.emitEvent({
      ...createEvent(input, 'context_compaction_failed', stage),
      contractAudit, record: structuredClone(record)
    });
    throw error;
  }
}

function requirePreservedContract(audit: ContextContractAudit): void {
  const lost = audit.missingConstraintCount + audit.missingAcceptanceConditionCount +
    audit.missingPendingEffectCount + audit.missingPendingApprovalCount + audit.missingPendingCorrectionCount +
    audit.missingEvidenceLocatorCount + audit.invalidContractCount + audit.invalidEvidenceLocatorCount;
  if (lost > 0) throw new Error('context_contract_required_data_lost');
}

function persistToolResult(
  input: RunCompactionInput,
  message: ToolMessage,
  artifacts: PersistedContextArtifact[],
  threshold: number,
  previewChars: number
): ToolMessage {
  const messageArtifacts: PersistedContextArtifact[] = [];
  const persistText = (text: string): string => {
    if (text.length <= threshold) return text;
    const artifact = input.artifactStore.persistArtifact({
      content: text,
      kind: 'tool_result',
      runId: input.runId,
      threadId: input.threadId,
      toolCallId: message.tool_call_id,
      toolName: message.name,
      workspaceHash: input.workspaceHash
    });
    artifacts.push(artifact);
    messageArtifacts.push(artifact);
    input.emitEvent({
      ...createEvent(input, 'context_tool_result_persisted', 'persist'),
      persistedChars: artifact.originalChars
    });
    return formatContextArtifactReference({...artifact, preview: artifact.preview.slice(0, previewChars)});
  };
  // Newer filesystem tools return text blocks, including for ordinary text reads.
  // Persist their evidence without converting adjacent image/audio/file blocks to JSON.
  const content = typeof message.content === 'string' ? persistText(message.content) : message.content.map(block =>
    block.type === 'text' && typeof block.text === 'string' ? {...block, text: persistText(block.text)} : block);
  if (messageArtifacts.length === 0) return message;
  const artifact = messageArtifacts[0]!;
  // A future summary may see only the reference, long after this tool returned.
  const blocker = commandBlocker(message.name, message.content);
  return new ToolMessage({
    id: message.id,
    tool_call_id: message.tool_call_id,
    name: message.name,
    content,
    status: message.status,
    artifact: message.artifact,
    additional_kwargs: message.additional_kwargs,
    response_metadata: {
      ...message.response_metadata,
      roc_context_artifact: {
        artifactId: artifact.artifactId,
        sha256: artifact.sha256,
        ...(blocker ? {blocker: blocker.detail} : {})
      }
    },
    metadata: message.metadata
  });
}

// langchain 的 ContextEdit.apply 原地改数组，可变性只圈在这里：收 readonly，内部拷贝，返回新数组。
async function runDeterministicCompaction(
  input: RunCompactionInput,
  messages: readonly BaseMessage[],
  archiveToolResult: ForgeTieredCompactionOptions['archiveToolResult']
): Promise<BaseMessage[]> {
  const options: ForgeTieredCompactionOptions = {
    capacityTokens: input.capacityProfile.modelInputTokens, archiveToolResult
  };
  const working = [...messages];
  const edits = createForgeTieredCompactionEdits(options);
  for (const edit of edits) {
    await edit.apply({
      messages: working,
      countTokens: input.countTokens
    });
  }
  // A pending call may precede many turns (for example while waiting for approval).
  // Tiered history edits cannot discard it before the summary protection runs.
  for (const message of pendingToolMessages(messages)) {
    if (working.includes(message)) continue;
    const next = messages.slice(messages.indexOf(message) + 1).find(candidate => working.includes(candidate));
    working.splice(next === undefined ? working.length : working.indexOf(next), 0, message);
  }
  return working;
}

function snapshotToolPairs(messages: readonly BaseMessage[]): ToolPairSnapshot[] {
  const toolResults = new Map<string, ToolMessage>();
  for (const message of messages) {
    if (ToolMessage.isInstance(message)) {
      toolResults.set(message.tool_call_id, message);
    }
  }

  const pairs: ToolPairSnapshot[] = [];
  for (const message of messages) {
    if (!AIMessage.isInstance(message) || message.tool_calls === undefined) {
      continue;
    }
    for (const toolCall of message.tool_calls) {
      if (toolCall.id === undefined) {
        continue;
      }
      const toolResult = toolResults.get(toolCall.id);
      if (toolResult === undefined) {
        continue;
      }
      pairs.push({
        aiMessage: message,
        toolMessage: toolResult
      });
    }
  }
  return pairs;
}

async function summarizeContext(
  input: RunCompactionInput,
  summaryInput: ContextSummaryInput
): Promise<ContextSummary> {
  const summarize =
    input.summarize === undefined
      ? async (summaryInput: ContextSummaryInput) => await summarizeWithCurrentModel({
          ...summaryInput,
          model: input.model,
          usageObserver: input.usageObserver
        })
      : input.summarize;
  return await summarize(summaryInput);
}

async function prepareSummaryInput(
  input: RunCompactionInput,
  artifacts: readonly PersistedContextArtifact[],
  messagesToSummarize: readonly BaseMessage[],
  allMessages: readonly BaseMessage[]
) {
  const transcriptLocators = messagesToSummarize.length ? [persistTranscript(input, messagesToSummarize)] : [];
  // The contract already owns all evidence. Bound duplicate references in the
  // model request, with the transcript always pointing to the complete span.
  const artifactReferences = [...artifacts.slice(-7).map(formatContextArtifactLocator), ...transcriptLocators];
  const progress = collectContextProgress(input.messages);
  const base = {
    artifactReferences, progress, goal: inferGoal(allMessages), workspacePath: input.workspacePath,
    userConstraints: collectContextRequirements(allMessages, input.readControlState())
  };
  const previous = messagesToSummarize.filter(isContextDigestMessage);
  const history = messagesToSummarize.filter(message => !isContextDigestMessage(message));
  const user = allMessages.findLast(message => message.type === 'human' && !isContextContract(message));
  if (!history.length && !previous.length) {
    if (!user) throw new Error('context_summary_too_large');
    history.push(user);
  }
  const fit = async (candidate: ContextSummaryInput) => {
    const measured = await countSummaryInput(input, candidate);
    return measured.tokens <= input.capacityProfile.summaryInputTokens ? addSummaryEstimate(candidate, measured) : null;
  };
  const full = await fit({...base, messages: [...previous, ...history]});
  if (full) return {transcriptLocators, progress, summaryInput: full};

  const summaryInput = await fitRecentHistory(base, previous, history, fit);
  if (summaryInput) return {transcriptLocators, progress, summaryInput};

  // A single parallel exchange may exceed the entire budget. Preserve its
  // attribution as data next to the actual user turn, never an orphaned result.
  const last = history.at(-1);
  if (last && user && transcriptLocators.length) {
    const label = ToolMessage.isInstance(last)
      ? [last.name, last.tool_call_id, last.status].filter(Boolean).join(' ') : last.type;
    const minimal = {...base, messages: [...previous, user], itemChars: 128,
      lastExchange: `${label}: ${last.text.slice(0, 256)} [excerpt, see transcript]`};
    const fallback = await fit(minimal) ?? await fit({...minimal, compactDigest: true, artifactReferences: transcriptLocators});
    if (fallback) return {transcriptLocators, progress, summaryInput: fallback};
  }
  throw new Error('context_summary_too_large');
}

// Shorten bulky payloads before sacrificing any history. Keep the digest
// outside the sliding window and cut only between complete call groups.
async function fitRecentHistory(
  base: Omit<ContextSummaryInput, 'messages'>,
  previous: readonly BaseMessage[],
  history: readonly BaseMessage[],
  fit: (input: ContextSummaryInput) => Promise<ContextSummaryInput | null>
): Promise<ContextSummaryInput | null> {
  const starts: number[] = [];
  for (let i = 0; i < history.length;) {
    starts.push(i);
    i += messageGroupAt(history, i).length;
  }
  let low = 0, high = Math.max(0, starts.length - 1);
  let best: ContextSummaryInput | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const messages = [...previous, ...history.slice(starts[middle] ?? 0)];
    const candidate = await fit({...base, messages, itemChars: 512});
    if (candidate) {
      best = candidate;
      high = middle - 1;
    } else low = middle + 1;
  }
  if (best) return best;
  const minimal = {...base, artifactReferences: base.artifactReferences.slice(-1), itemChars: 128,
    messages: [...previous, ...history.slice(starts.at(-1) ?? 0)]};
  const fullDigest = await fit(minimal);
  if (fullDigest || !previous.length) return fullDigest;
  return fit({...minimal, compactDigest: true});
}

function persistTranscript(input: RunCompactionInput, messages: readonly BaseMessage[]): string {
  if (input.artifactRecoveryEnabled === false) throw new Error('context_summary_recovery_unavailable');
  return formatContextArtifactLocator(input.artifactStore.persistArtifact({
    content: serializeMessages(messages), kind: 'transcript',
    runId: input.runId, threadId: input.threadId, workspaceHash: input.workspaceHash
  }));
}

async function countSummaryInput(
  input: RunCompactionInput,
  summaryInput: ContextSummaryInput
): Promise<{ tokens: number; estimated: boolean }> {
  const messageTokens = await input.countTokens(buildContextSummaryModelMessages(summaryInput));
  const messagesEstimated = input.countTokensEstimated?.() === true;
  const schemaText = JSON.stringify(z.toJSONSchema(contextSummarySchema));
  if (schemaText === undefined) {
    throw new Error('context_summary_schema_unserializable');
  }
  const schemaCount = await input.tokenCounter.countText(schemaText);
  return {
    tokens: messageTokens + schemaCount.tokens,
    estimated: messagesEstimated || schemaCount.estimated
  };
}

function addSummaryEstimate(
  input: ContextSummaryInput,
  measurement: { tokens: number; estimated: boolean }
): ContextSummaryInput {
  return {
    ...input,
    estimatedInputTokens: measurement.tokens,
    // Structured-output/tool encoding and provider framing are not exact text tokenization.
    estimateApproximate: true
  };
}

function selectMessagesToSummarize(messages: readonly BaseMessage[]): BaseMessage[] {
  const protectedMessages = new Set([
    // Match the prefix and recent tail actually kept by compactToSummaryTail.
    // Middle user turns become attributed archive data rather than disappearing
    // into an undifferentiated list of constraints.
    ...selectProtectedPrefix(messages),
    ...selectRecentSummaryTail(messages)
  ]);
  // A prior digest is source data for the next summary, not disposable scaffolding.
  // Include it even when it happens to fall inside the recent tail; that tail drops
  // old digests when the replacement is installed.
  return messages.filter((message) => isContextDigestMessage(message) || !protectedMessages.has(message));
}

async function enforceHardContextLimit(
  input: RunCompactionInput,
  pinned: ReturnType<typeof pinContextContractWithAudit>,
  controlState: ContextControlState
): Promise<ReturnType<typeof pinContextContractWithAudit> & { tokens: number }> {
  const { messages } = pinned;
  const capacity = input.capacityProfile.modelInputTokens;
  const initialTokens = await input.countTokens(messages);
  if (initialTokens <= capacity) return { ...pinned, tokens: initialTokens };

  const protectedSet = new Set([...selectProtectedHead(messages), ...messages.filter(isContextDigestMessage)]);
  const removable = new Set<BaseMessage>();
  const groups: BaseMessage[][] = [];
  for (const [index, message] of messages.entries()) {
    if (protectedSet.has(message) || removable.has(message)) continue;
    const group = messageGroupAt(messages, index);
    if (group.some(member => protectedSet.has(member))) continue;
    groups.push(group);
    for (const member of group) removable.add(member);
  }
  if (groups.length === 0 || await input.countTokens(messages.filter(message => !removable.has(message))) > capacity) {
    return { ...pinned, tokens: initialTokens };
  }

  // This tail was not fed to the summarizer. Store one snapshot of the potential
  // drops only under actual pressure, then charge the verified route to the same
  // budget. The scope/locator must be rechecked before flushing or checkpointing.
  const recoveryLocator = persistTranscript(input, messages.filter(message => removable.has(message)));
  const withRecovery = pinContextContractWithAudit(messages, pinned.messages, controlState, [recoveryLocator],
    input.workspaceHash, locators => archiveEvidence(input, locators));
  let compacted = withRecovery.messages;
  for (const group of groups) {
    const removed = new Set(group);
    compacted = compacted.filter(message => !removed.has(message));
    if (await input.countTokens(compacted) <= capacity) break;
  }
  // Removed groups cannot contain human messages, contracts, or pending operations.
  return { ...withRecovery, messages: compacted, tokens: await input.countTokens(compacted) };
}

function messageGroupAt(messages: readonly BaseMessage[], index: number): BaseMessage[] {
  const message = messages[index];
  if (message === undefined) return [];
  let parentIndex = index;
  if (ToolMessage.isInstance(message)) {
    while (parentIndex > 0 && ToolMessage.isInstance(messages[parentIndex]!)) parentIndex -= 1;
    const parent = messages[parentIndex]!;
    if (!AIMessage.isInstance(parent) || !parent.tool_calls?.some(call => call.id === message.tool_call_id)) {
      return [message];
    }
  }
  const parent = messages[parentIndex]!;
  const group = [parent];
  if (!AIMessage.isInstance(parent) || !parent.tool_calls?.length) return group;
  const ids = new Set(parent.tool_calls.map(call => call.id));
  for (let cursor = parentIndex + 1; cursor < messages.length; cursor += 1) {
    const result = messages[cursor]!;
    if (!ToolMessage.isInstance(result)) break;
    if (ids.has(result.tool_call_id)) group.push(result);
  }
  return group;
}

function sameMessageSequence(left: readonly BaseMessage[], right: readonly BaseMessage[]): boolean {
  return left.length === right.length && left.every((message, index) => message === right[index]);
}

function compactToSummaryTail(messages: readonly BaseMessage[], digestMessage: AIMessage): BaseMessage[] {
  const head = selectProtectedPrefix(messages);
  const tail = selectRecentSummaryTail(messages);
  return [
    ...head,
    digestMessage,
    ...tail.filter((message) => !head.includes(message) && !isContextDigestMessage(message))
  ];
}

function selectProtectedHead(messages: readonly BaseMessage[]): BaseMessage[] {
  const protectedMessages = selectProtectedPrefix(messages);
  for (const human of messages.filter(message => message.type === 'human')) {
    if (!protectedMessages.includes(human)) protectedMessages.push(human);
  }
  return protectedMessages;
}

function selectProtectedPrefix(messages: readonly BaseMessage[]): BaseMessage[] {
  const protectedMessages: BaseMessage[] = [];
  const first = messages[0];
  if (first !== undefined && first.type === 'system') {
    protectedMessages.push(first);
  }
  const firstHuman = messages.find((message) => message.type === 'human');
  if (firstHuman !== undefined && !protectedMessages.includes(firstHuman)) {
    protectedMessages.push(firstHuman);
  }
  for (const contract of messages.filter(isContextContract)) {
    if (!protectedMessages.includes(contract)) protectedMessages.push(contract);
  }
  for (const message of pendingToolMessages(messages)) {
    if (!protectedMessages.includes(message)) protectedMessages.push(message);
  }
  return protectedMessages;
}

function pendingToolMessages(messages: readonly BaseMessage[]): BaseMessage[] {
  const protectedMessages: BaseMessage[] = [];
  const completedIds = new Set(messages.filter(ToolMessage.isInstance).map(message => message.tool_call_id));
  for (const message of messages) {
    if (!AIMessage.isInstance(message) || !message.tool_calls?.some(call => call.id === undefined || !completedIds.has(call.id))) continue;
    if (!protectedMessages.includes(message)) protectedMessages.push(message);
    const ids = new Set(message.tool_calls.map(call => call.id));
    for (const result of messages.filter(ToolMessage.isInstance)) {
      if (ids.has(result.tool_call_id) && !protectedMessages.includes(result)) protectedMessages.push(result);
    }
  }
  return protectedMessages;
}

function selectRecentSummaryTail(messages: readonly BaseMessage[]): BaseMessage[] {
  const included = new Set<BaseMessage>();
  const maxIteration = findMaxIteration(messages);
  if (maxIteration >= 0) {
    const keepAfter = maxIteration - SUMMARY_RECENT_ITERATIONS;
    for (const message of messages) {
      const iteration = readIterationFromMessage(message);
      if (iteration !== null && iteration > keepAfter) {
        included.add(message);
      }
    }
  } else {
    const start = Math.max(0, messages.length - SUMMARY_RECENT_FALLBACK_MESSAGES);
    for (let index = start; index < messages.length; index += 1) {
      included.add(messages[index]!);
    }
  }

  const latestHuman = [...messages].reverse().find((message) => message.type === 'human');
  if (latestHuman !== undefined) {
    included.add(latestHuman);
  }

  const pairs = snapshotToolPairs(messages);
  // First select every parent referenced by a retained result, then close the
  // entire parallel call group. A single pass can miss an earlier sibling when
  // the cutoff lands on a later result of the same assistant message.
  for (const pair of pairs) {
    if (included.has(pair.toolMessage)) included.add(pair.aiMessage);
  }
  for (const pair of pairs) {
    if (included.has(pair.aiMessage)) included.add(pair.toolMessage);
  }

  return messages.filter((message) => included.has(message));
}

function findMaxIteration(messages: readonly BaseMessage[]): number {
  let maxIteration = -1;
  for (const message of messages) {
    const iteration = readIterationFromMessage(message);
    if (iteration !== null && iteration > maxIteration) {
      maxIteration = iteration;
    }
  }
  return maxIteration;
}

function inferGoal(messages: readonly BaseMessage[]): string {
  const firstHuman = messages.find((message) => message.type === 'human' && !isContextContract(message));
  if (firstHuman === undefined) {
    return 'Maintain Roc DeepAgents runtime context.';
  }
  return contentToString(firstHuman.content).slice(0, 500);
}

function measureMessages(messages: readonly BaseMessage[]): number {
  return messages.reduce((total, message) => total + contentToString(message.content).length, 0);
}

function serializeMessages(messages: readonly BaseMessage[]): string {
  return JSON.stringify(
    messages.map((message) => ({
      content: contentToString(message.content),
      id: message.id,
      invalid_tool_calls: AIMessage.isInstance(message) ? message.invalid_tool_calls : undefined,
      tool_call_id: ToolMessage.isInstance(message) ? message.tool_call_id : undefined,
      tool_calls: AIMessage.isInstance(message) ? message.tool_calls : undefined,
      tool_name: ToolMessage.isInstance(message) ? message.name : undefined,
      tool_status: ToolMessage.isInstance(message) ? message.status : undefined,
      type: message.type
    }))
  );
}

function createEvent(
  input: Pick<RocContextCompactionOptions, 'mode' | 'runId' | 'threadId'>,
  type: ContextMaintenanceEvent['type'],
  stage: ContextMaintenanceStage
): ContextMaintenanceEvent {
  return {
    type,
    runId: input.runId,
    threadId: input.threadId,
    mode: input.mode,
    stage
  };
}

function contentToString(content: BaseMessage['content']): string {
  if (typeof content === 'string') {
    return content;
  }
  return JSON.stringify(content);
}
