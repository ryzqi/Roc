import { AIMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { isRecord } from '../../../shared/records';
import { contextDigestMessageId } from '../../../shared/schemas/context-summary';

import {
  markIterationOnMessage,
  readIterationFromMessage
} from './state-schema';
import {
  readForgeMessageTag,
  tagForgeMessage
} from './message-tags';

export type RocContextDigest = {
  facts: string[];
  decisions: string[];
  filesTouched: string[];
  verifications: string[];
  openQuestions: string[];
  nextActions: string[];
};

type DigestHintCounts = Record<keyof RocContextDigest, number>;
type DigestLayers = { model: RocContextDigest; hints: RocContextDigest };

const MAX_ITEMS_PER_FIELD = 8;
const digestFields = Object.keys(createEmptyContextDigest()) as Array<keyof RocContextDigest>;

export function createEmptyContextDigest(): RocContextDigest {
  return {
    facts: [],
    decisions: [],
    filesTouched: [],
    verifications: [],
    openQuestions: [],
    nextActions: []
  };
}

export function createContextDigestMessage(digest: RocContextDigest, hintCounts?: DigestHintCounts): AIMessage {
  const message = new AIMessage({
    id: contextDigestMessageId,
    content: serializeDigest(digest),
    additional_kwargs: {
      roc_context_digest: digest,
      ...(hintCounts === undefined ? {} : { roc_context_digest_hint_counts: hintCounts })
    }
  });
  return tagForgeMessage(message, 'forge:context_digest');
}

export function isContextDigestMessage(message: BaseMessage): message is AIMessage {
  return AIMessage.isInstance(message) && readForgeMessageTag(message) === 'forge:context_digest';
}

export function refreshContextDigestMessage(messages: BaseMessage[], keepRecent: number): void {
  const eligibleEnd = findEligibleEnd(messages, keepRecent);
  if (eligibleEnd <= 0) {
    return;
  }
  const digest = createEmptyContextDigest();
  for (let index = 0; index < eligibleEnd; index += 1) {
    const message = messages[index];
    if (message === undefined || isContextDigestMessage(message)) {
      continue;
    }
    mergeDigest(digest, digestFromMessage(message));
  }
  if (isEmptyDigest(digest)) {
    return;
  }
  // Keep model observations byte-for-byte; only the supplemental hints may
  // rotate. Persist the trailing hint counts alongside the old digest shape so
  // subsequent refreshes (including after restart) can distinguish the layers.
  const retained: DigestLayers[] = [];
  let existingIndex = -1;
  for (const [index, message] of messages.entries()) {
    if (!isContextDigestMessage(message)) continue;
    const layers = readDigestLayers(message);
    if (layers === null) return;
    retained.push(layers);
    if (existingIndex === -1) existingIndex = index;
  }
  const hintCounts = {} as DigestHintCounts;
  for (const key of digestFields) {
    const model = retained.flatMap(previous => previous.model[key]);
    const modelItems = new Set(model);
    const candidates = [...retained.flatMap(previous => previous.hints[key]), ...digest[key]];
    const hints = [...new Set(candidates.reverse())].filter(item => !modelItems.has(item))
      .slice(0, MAX_ITEMS_PER_FIELD).reverse();
    digest[key] = [...model, ...hints];
    hintCounts[key] = hints.length;
  }
  const digestMessage = markIterationOnMessage(createContextDigestMessage(digest, hintCounts), 0);
  if (existingIndex === -1) {
    const first = messages[0];
    const insertIndex = first !== undefined && first.type === 'system' ? 1 : 0;
    messages.splice(insertIndex, 0, digestMessage);
    return;
  }
  messages[existingIndex] = digestMessage;
  for (let index = messages.length - 1; index > existingIndex; index -= 1) {
    if (isContextDigestMessage(messages[index]!)) messages.splice(index, 1);
  }
}

function readDigestLayers(message: AIMessage): DigestLayers | null {
  const value = message.additional_kwargs.roc_context_digest;
  if (!isRecord(value)) return null;
  const counts = message.additional_kwargs.roc_context_digest_hint_counts;
  const model = createEmptyContextDigest();
  const hints = createEmptyContextDigest();
  for (const key of digestFields) {
    const items = value[key];
    if (!Array.isArray(items) || !items.every((item): item is string => typeof item === 'string')) return null;
    const count = isRecord(counts) ? counts[key] : undefined;
    // Older checkpoints did not distinguish deterministic and model data.
    // Never guess that an existing string is expendable in that case.
    const hintCount = typeof count === 'number' && Number.isInteger(count) &&
      count >= 0 && count <= Math.min(items.length, MAX_ITEMS_PER_FIELD) ? count : 0;
    model[key] = items.slice(0, items.length - hintCount);
    hints[key] = items.slice(items.length - hintCount);
  }
  return { model, hints };
}

function digestFromMessage(message: BaseMessage): RocContextDigest {
  const digest = createEmptyContextDigest();
  if (AIMessage.isInstance(message) && typeof message.content === 'string') {
    collectAssistantText(digest, message.content);
  }
  if (ToolMessage.isInstance(message)) {
    collectToolMessage(digest, message);
  }
  return digest;
}

function collectAssistantText(digest: RocContextDigest, content: string): void {
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    collectPrefixedLine(digest.decisions, line, 'Decision:');
    collectPrefixedLine(digest.nextActions, line, 'Next:');
    collectPrefixedLine(digest.openQuestions, line, 'Question:');
    collectPrefixedLine(digest.facts, line, 'Fact:');
  }
}

function collectPrefixedLine(target: string[], line: string, prefix: string): void {
  if (!line.startsWith(prefix)) {
    return;
  }
  addUnique(target, line.slice(prefix.length).trim());
}

function collectToolMessage(digest: RocContextDigest, message: ToolMessage): void {
  if (!isVerificationTool(message.name)) {
    return;
  }
  const content = String(message.content);
  if (!containsVerificationSignal(content)) {
    return;
  }
  addUnique(digest.verifications, `${message.name}: ${content.slice(0, 200)}`);
  const fileMatches = content.match(/\/workspace\/[^\s'"<>|]+/gu);
  if (fileMatches === null) {
    return;
  }
  for (const match of fileMatches) {
    addUnique(digest.filesTouched, match);
  }
}

function isVerificationTool(name: string | undefined): name is string {
  return name === 'run_shell_command' || name === 'shell.execute';
}

function containsVerificationSignal(content: string): boolean {
  return /\b(PASS|FAIL|passed|failed|pnpm test|pnpm typecheck|git diff --check)\b/u.test(content);
}

function mergeDigest(target: RocContextDigest, source: RocContextDigest): void {
  mergeItems(target.facts, source.facts);
  mergeItems(target.decisions, source.decisions);
  mergeItems(target.filesTouched, source.filesTouched);
  mergeItems(target.verifications, source.verifications);
  mergeItems(target.openQuestions, source.openQuestions);
  mergeItems(target.nextActions, source.nextActions);
}

function mergeItems(target: string[], source: readonly string[]): void {
  for (const item of source) {
    addUnique(target, item);
  }
}

function addUnique(target: string[], value: string): void {
  const normalized = value.replace(/\s+/gu, ' ').trim();
  if (normalized.length === 0) return;
  const existingIndex = target.indexOf(normalized);
  if (existingIndex >= 0) target.splice(existingIndex, 1);
  else if (target.length >= MAX_ITEMS_PER_FIELD) target.shift();
  target.push(normalized);
}

function isEmptyDigest(digest: RocContextDigest): boolean {
  return (
    digest.facts.length === 0 &&
    digest.decisions.length === 0 &&
    digest.filesTouched.length === 0 &&
    digest.verifications.length === 0 &&
    digest.openQuestions.length === 0 &&
    digest.nextActions.length === 0
  );
}

function serializeDigest(digest: RocContextDigest): string {
  return [
    '<roc_context_digest>',
    serializeSection('facts', digest.facts),
    serializeSection('decisions', digest.decisions),
    serializeSection('filesTouched', digest.filesTouched),
    serializeSection('verifications', digest.verifications),
    serializeSection('openQuestions', digest.openQuestions),
    serializeSection('nextActions', digest.nextActions),
    '</roc_context_digest>'
  ].join('\n');
}

function serializeSection(name: keyof RocContextDigest, values: readonly string[]): string {
  if (values.length === 0) {
    return `<${name} />`;
  }
  return [`<${name}>`, ...values.map((value) => `- ${value}`), `</${name}>`].join('\n');
}

function findEligibleEnd(messages: BaseMessage[], keepRecent: number): number {
  let maxIteration = -1;
  for (const message of messages) {
    const iterationIndex = readIterationFromMessage(message);
    if (iterationIndex !== null && iterationIndex > maxIteration) {
      maxIteration = iterationIndex;
    }
  }
  if (maxIteration < 0) {
    return 0;
  }
  const keepThreshold = maxIteration - keepRecent;
  if (keepThreshold < 0) {
    return 0;
  }
  for (let index = 0; index < messages.length; index += 1) {
    const iterationIndex = readIterationFromMessage(messages[index]!);
    if (iterationIndex !== null && iterationIndex > keepThreshold) {
      return index;
    }
  }
  return messages.length;
}
