import { AIMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { contextEditingMiddleware, type ContextEdit } from 'langchain';
import {
  isContextDigestMessage,
  refreshContextDigestMessage
} from '../context-digest';
import { isForgeTransientMessage, readForgeMessageTag } from '../message-tags';
import { readIterationFromMessage } from '../state-schema';

const PROTECTED_HEADER_COUNT = 1;
const DEFAULT_CONTEXT_TOKENS = 7168;
const DEFAULT_KEEP_RECENT = 2;
const DEFAULT_PHASE_THRESHOLDS: readonly [number, number, number] = [0.6, 0.75, 0.9];
const LARGE_RESULT_CHARS = 2_048;
const MEDIUM_RESULT_CHARS = 1_024;

export type ForgeTieredCompactionOptions = {
  capacityTokens?: number;
  keepRecent?: number;
  phaseThresholds?: readonly [number, number, number];
  archiveToolResult?: (message: ToolMessage, threshold: number) => ToolMessage;
};

export type RequiredForgeTieredCompactionOptions = {
  capacityTokens: number;
  keepRecent: number;
  phaseThresholds: readonly [number, number, number];
};

export function createForgeTieredCompactionMiddleware(opts: ForgeTieredCompactionOptions = {}) {
  return contextEditingMiddleware({
    edits: createForgeTieredCompactionEdits(opts),
    tokenCountMethod: 'approx'
  });
}

export function createForgeTieredCompactionEdits(opts: ForgeTieredCompactionOptions): ContextEdit[] {
  const resolved = resolveOptions(opts);
  return [
    new ThresholdedEdit(resolved.capacityTokens, resolved.phaseThresholds[0], resolved.keepRecent, [
      new ForgeDropNudgesEdit(resolved.keepRecent),
      new ForgeCompactToolResultsEdit(resolved.keepRecent, LARGE_RESULT_CHARS, opts.archiveToolResult)
    ]),
    new ThresholdedEdit(resolved.capacityTokens, resolved.phaseThresholds[1], resolved.keepRecent, [
      opts.archiveToolResult
        ? new ForgeCompactToolResultsEdit(resolved.keepRecent, MEDIUM_RESULT_CHARS, opts.archiveToolResult)
        : new ForgeDropOrphanResultsEdit(resolved.keepRecent)
    ]),
    new ThresholdedEdit(resolved.capacityTokens, resolved.phaseThresholds[2], resolved.keepRecent, [
      new ForgeDropReasoningTextEdit(resolved.keepRecent)
    ])
  ];
}

function resolveOptions(opts: ForgeTieredCompactionOptions): RequiredForgeTieredCompactionOptions {
  return {
    capacityTokens: opts.capacityTokens === undefined ? DEFAULT_CONTEXT_TOKENS : opts.capacityTokens,
    keepRecent: opts.keepRecent === undefined ? DEFAULT_KEEP_RECENT : opts.keepRecent,
    phaseThresholds: opts.phaseThresholds === undefined ? DEFAULT_PHASE_THRESHOLDS : opts.phaseThresholds
  };
}

function findEligibleEnd(messages: BaseMessage[], keepRecent: number): number {
  let maxIteration = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const iterationIndex = readIterationFromMessage(messages[index]!);
    if (iterationIndex !== null && iterationIndex > maxIteration) {
      maxIteration = iterationIndex;
    }
  }
  if (maxIteration < 0) {
    return PROTECTED_HEADER_COUNT;
  }

  const keepThreshold = maxIteration - keepRecent;
  if (keepThreshold < 0) {
    return PROTECTED_HEADER_COUNT;
  }

  for (let index = PROTECTED_HEADER_COUNT; index < messages.length; index += 1) {
    const iterationIndex = readIterationFromMessage(messages[index]!);
    if (iterationIndex !== null && iterationIndex > keepThreshold) {
      return index;
    }
  }
  return messages.length;
}

class ThresholdedEdit implements ContextEdit {
  constructor(
    private readonly capacityTokens: number,
    private readonly threshold: number,
    private readonly keepRecent: number,
    private readonly edits: readonly ContextEdit[]
  ) {}

  async apply(params: { messages: BaseMessage[]; countTokens: (messages: BaseMessage[]) => Promise<number> }): Promise<void> {
    const tokens = await params.countTokens(params.messages);
    if (tokens < this.capacityTokens * this.threshold) {
      return;
    }
    refreshContextDigestMessage(params.messages, this.keepRecent);
    for (const edit of this.edits) {
      await edit.apply(params);
    }
  }
}

class ForgeDropNudgesEdit implements ContextEdit {
  constructor(private readonly keepRecent: number) {}

  async apply(params: { messages: BaseMessage[] }): Promise<void> {
    const cutoff = findEligibleEnd(params.messages, this.keepRecent);
    for (let index = cutoff - 1; index >= PROTECTED_HEADER_COUNT; index -= 1) {
      const message = params.messages[index]!;
      if (isForgeTransientMessage(message) && !ToolMessage.isInstance(message) &&
          !(AIMessage.isInstance(message) && message.tool_calls?.length)) {
        params.messages.splice(index, 1);
      }
    }
  }
}

// Keep one result per call, in its original position. Without a durable
// replacement, leave the result intact for the summary stage.
class ForgeCompactToolResultsEdit implements ContextEdit {
  constructor(
    private readonly keepRecent: number,
    private readonly threshold: number,
    private readonly archive: ForgeTieredCompactionOptions['archiveToolResult']
  ) {}

  async apply(params: { messages: BaseMessage[] }): Promise<void> {
    if (!this.archive) return;
    const cutoff = findEligibleEnd(params.messages, this.keepRecent);
    for (let index = PROTECTED_HEADER_COUNT; index < cutoff; index++) {
      const message = params.messages[index]!;
      if (ToolMessage.isInstance(message) && readForgeMessageTag(message) !== 'forge:tool_resolution') {
        params.messages[index] = this.archive(message, this.threshold);
      }
    }
  }
}

// The standalone middleware has no evidence store. It may remove orphaned
// results but must keep every paired response and resolution message.
class ForgeDropOrphanResultsEdit implements ContextEdit {
  constructor(private readonly keepRecent: number) {}

  async apply({messages}: { messages: BaseMessage[] }): Promise<void> {
    const calls = new Set(messages.filter(AIMessage.isInstance).flatMap(message =>
      message.tool_calls?.map(call => call.id) ?? []));
    for (let index = findEligibleEnd(messages, this.keepRecent) - 1; index >= PROTECTED_HEADER_COUNT; index--) {
      const message = messages[index]!;
      if (ToolMessage.isInstance(message) && !calls.has(message.tool_call_id) &&
          readForgeMessageTag(message) !== 'forge:tool_resolution') messages.splice(index, 1);
    }
  }
}

class ForgeDropReasoningTextEdit implements ContextEdit {
  constructor(private readonly keepRecent: number) {}

  async apply(params: { messages: BaseMessage[] }): Promise<void> {
    const cutoff = findEligibleEnd(params.messages, this.keepRecent);
    for (let index = cutoff - 1; index >= PROTECTED_HEADER_COUNT; index -= 1) {
      const message = params.messages[index]!;
      if (isContextDigestMessage(message)) {
        continue;
      }
      if (readForgeMessageTag(message) === 'forge:reasoning' &&
        AIMessage.isInstance(message) && !message.tool_calls?.length) {
        params.messages.splice(index, 1);
      }
    }
  }
}
