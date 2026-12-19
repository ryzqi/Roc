import { createHash } from 'node:crypto';
import { AIMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { isStandardJsonSchema } from '@langchain/core/utils/standard_schema';
import { isInteropZodSchema } from '@langchain/core/utils/types';
import type { TiktokenBPE, TiktokenModel } from 'js-tiktoken/lite';
import type { ProviderType } from '../../../../shared/types';

type TiktokenLiteModule = typeof import('js-tiktoken/lite');
type Tokenizer = InstanceType<TiktokenLiteModule['Tiktoken']>;
type TokenizerEncodingName = ReturnType<TiktokenLiteModule['getEncodingNameForModel']>;
type RanksLoader = () => Promise<{ default: TiktokenBPE }>;

export type ContextCapacityProfile = {
  contextWindowTokens: number;
  modelInputTokens: number;
  reservedOutputTokens: number;
  systemToolOverheadTokens: number;
  summaryInputTokens: number;
  safetyMarginTokens: number;
};

export type ContextTokenCount = {
  estimated: boolean;
  tokens: number;
};

export type ContextTokenCounter = {
  countMessages: (messages: readonly BaseMessage[]) => Promise<ContextTokenCount>;
  countText: (text: string) => Promise<ContextTokenCount>;
  wasEstimated: () => boolean;
};

export type ContextToolDefinition = {
  name: string;
  description: string;
  schema?: unknown;
};

const DEFAULT_RESERVED_OUTPUT_FRACTION = 0.125;
const DEFAULT_SAFETY_MARGIN_FRACTION = 0.05;
const MIN_RESERVED_OUTPUT_TOKENS = 256;
const MIN_SAFETY_MARGIN_TOKENS = 128;
const BASE_SYSTEM_TOOL_OVERHEAD_TOKENS = 128;
const MAX_SUMMARY_INPUT_TOKENS = 16_384;
const MAX_CACHED_TEXTS = 1024;
const MAX_CACHED_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ENTRY_BYTES = 128 * 1024;

const profileCache = new WeakMap<ContextTokenCounter, Map<string, ContextCapacityProfile>>();
const rankLoaders: Record<TokenizerEncodingName, RanksLoader> = {
  cl100k_base: () => import('js-tiktoken/ranks/cl100k_base'),
  gpt2: () => import('js-tiktoken/ranks/gpt2'),
  o200k_base: () => import('js-tiktoken/ranks/o200k_base'),
  p50k_base: () => import('js-tiktoken/ranks/p50k_base'),
  p50k_edit: () => import('js-tiktoken/ranks/p50k_edit'),
  r50k_base: () => import('js-tiktoken/ranks/r50k_base')
};
const tokenizers = new Map<TokenizerEncodingName, Promise<Tokenizer>>();

async function loadTokenizer(modelId: string): Promise<Tokenizer | null> {
  const module = await import('js-tiktoken/lite');
  let name: TokenizerEncodingName;
  try { name = module.getEncodingNameForModel(modelId as TiktokenModel); } catch { return null; }
  let tokenizer = tokenizers.get(name);
  if (tokenizer === undefined) {
    tokenizer = rankLoaders[name]().then(({ default: ranks }) => new module.Tiktoken(ranks));
    tokenizers.set(name, tokenizer);
  }
  try {
    return await tokenizer;
  } catch (error) {
    if (tokenizers.get(name) === tokenizer) tokenizers.delete(name);
    throw error;
  }
}

export function createContextTokenCounter(input: { modelId: string; providerType: ProviderType; baseUrl: string | null }): ContextTokenCounter {
  const officialOpenAI = input.providerType === 'openai_compatible' &&
    (input.baseUrl === null || new URL(input.baseUrl).origin === 'https://api.openai.com');
  let estimated = false;
  const cache = new Map<string, { count: ContextTokenCount; bytes: number }>();
  let cachedTextBytes = 0;
  let encoding: Promise<Tokenizer | null> | null = null;
  const countText = async (text: string): Promise<ContextTokenCount> => {
    const cached = cache.get(text);
    if (cached !== undefined) return cached.count;
    let count: ContextTokenCount;
    if (officialOpenAI) {
      encoding ??= loadTokenizer(input.modelId);
      const loading = encoding;
      let tokenizer: Tokenizer | null;
      try {
        tokenizer = await loading;
      } catch (error) {
        if (encoding === loading) encoding = null;
        throw error;
      }
      // Other callers waiting for the same tokenizer resume sequentially. The
      // first may have filled the cache while this call was suspended.
      const prepared = cache.get(text);
      if (prepared !== undefined) return prepared.count;
      count = tokenizer === null ? { estimated: true, tokens: conservativeTextEstimate(text) }
        : { estimated: false, tokens: tokenizer.encode(text, [], []).length };
    } else {
      count = { estimated: true, tokens: conservativeTextEstimate(text) };
    }
    estimated ||= count.estimated;
    // Bound cached text independently of conversation length. Exact bytes invalidate changed schemas.
    // A byte budget retains longer histories without raising the former 64 × 128 KiB text ceiling.
    // Concurrent calls can have cached this text while the tokenizer was loading.
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes <= MAX_CACHE_ENTRY_BYTES && !cache.has(text)) {
      while (cache.size >= MAX_CACHED_TEXTS || cachedTextBytes + bytes > MAX_CACHED_TEXT_BYTES) {
        const oldest = cache.entries().next().value!;
        cachedTextBytes -= oldest[1].bytes;
        cache.delete(oldest[0]);
      }
      cache.set(text, { count, bytes });
      cachedTextBytes += bytes;
    }
    return count;
  };

  return {
    countMessages: async (messages) => {
      let tokens = messages.length * 8;
      const pending: Promise<ContextTokenCount>[] = [];
      try {
        for (const message of messages) {
          const content = JSON.stringify({
            additional_kwargs: message.additional_kwargs,
            content: message.content,
            id: message.id,
            invalid_tool_calls: AIMessage.isInstance(message) ? message.invalid_tool_calls : undefined,
            tool_call_id: ToolMessage.isInstance(message) ? message.tool_call_id : undefined,
            tool_calls: AIMessage.isInstance(message) ? message.tool_calls : undefined,
            tool_name: ToolMessage.isInstance(message) ? message.name : undefined,
            tool_status: ToolMessage.isInstance(message) ? message.status : undefined,
            type: message.type
          });
          const cached = cache.get(content);
          // Cached counts are synchronous; only cache misses need asynchronous counting.
          if (cached === undefined) pending.push(countText(content));
          else tokens += cached.count.tokens;
        }
      } catch (error) {
        // Observe projection failures together with any already-started tokenizer promises.
        pending.push(Promise.reject(error));
      }
      for (const count of await Promise.all(pending)) tokens += count.tokens;
      estimated = true;
      return {
        estimated: true, // Message framing and JSON projection remain estimates even with an exact text tokenizer.
        tokens
      };
    },
    countText,
    wasEstimated: () => estimated
  };
}

/**
 * Seed the history compactor from local tool definitions and the most expensive
 * startup prompt. MCP definitions need explicit selection; charging their entire
 * catalog here can prevent an otherwise small initial request from ever running.
 * The model-call middleware still checks the actual tool frame, including any
 * selected MCP tools, against the same context window before provider dispatch.
 */
export async function deriveBootstrapContextCapacityProfile(input: {
  contextWindowTokens: number;
  counter: ContextTokenCounter;
  systemPrompts: readonly [string, ...string[]];
  tools: readonly ContextToolDefinition[];
  deferredToolNames: ReadonlySet<string>;
}): Promise<ContextCapacityProfile> {
  const startupTools = input.tools.filter(tool => !input.deferredToolNames.has(tool.name));
  const profiles = await Promise.all(input.systemPrompts.map(systemPrompt => deriveContextCapacityProfile({
    contextWindowTokens: input.contextWindowTokens,
    counter: input.counter,
    systemPrompt,
    tools: startupTools
  })));
  return profiles.reduce((tightest, profile) => profile.modelInputTokens < tightest.modelInputTokens ? profile : tightest);
}

export async function deriveContextCapacityProfile(input: {
  contextWindowTokens: number;
  counter: ContextTokenCounter;
  systemPrompt: string;
  tools: readonly ContextToolDefinition[];
}): Promise<ContextCapacityProfile> {
  requirePositiveInteger(input.contextWindowTokens, 'context_window_tokens_invalid');
  const overheadText = [
    input.systemPrompt,
    ...input.tools.map((tool) => {
      const schema = normalizeToolSchema(tool.schema);
      if (tool.schema !== undefined && schema === undefined) {
        throw new Error('context_tool_schema_unserializable');
      }
      const serialized = JSON.stringify({
        description: tool.description,
        name: tool.name,
        schema
      });
      if (serialized === undefined) {
        throw new Error('context_tool_definition_unserializable');
      }
      return serialized;
    })
  ].join('\n');
  const key = createHash('sha256').update(`${input.contextWindowTokens}:${overheadText}`).digest('hex');
  let cachedProfiles = profileCache.get(input.counter);
  const cached = cachedProfiles?.get(key);
  if (cached !== undefined) return cached;
  const overheadCount = await input.counter.countText(overheadText);
  const systemToolOverheadTokens = Math.max(
    BASE_SYSTEM_TOOL_OVERHEAD_TOKENS,
    overheadCount.tokens + BASE_SYSTEM_TOOL_OVERHEAD_TOKENS
  );
  const reservedOutputTokens = Math.max(
    MIN_RESERVED_OUTPUT_TOKENS,
    Math.ceil(input.contextWindowTokens * DEFAULT_RESERVED_OUTPUT_FRACTION)
  );
  const safetyMarginTokens = Math.max(
    MIN_SAFETY_MARGIN_TOKENS,
    Math.ceil(input.contextWindowTokens * DEFAULT_SAFETY_MARGIN_FRACTION)
  );
  const modelInputTokens =
    input.contextWindowTokens - reservedOutputTokens - systemToolOverheadTokens - safetyMarginTokens;
  if (modelInputTokens <= 0) {
    throw new Error('context_capacity_profile_invalid');
  }
  const profile = {
    contextWindowTokens: input.contextWindowTokens,
    modelInputTokens,
    reservedOutputTokens,
    systemToolOverheadTokens,
    summaryInputTokens: Math.max(1, Math.min(MAX_SUMMARY_INPUT_TOKENS, Math.floor(modelInputTokens / 2))),
    safetyMarginTokens
  };
  if (cachedProfiles === undefined) { cachedProfiles = new Map(); profileCache.set(input.counter, cachedProfiles); }
  if (cachedProfiles.size >= 8) cachedProfiles.delete(cachedProfiles.keys().next().value!);
  cachedProfiles.set(key, profile);
  return profile;
}

// Approximate ordinary prose at three ASCII characters per token. Charge
// more for punctuation, identifiers, CJK and supplementary code points.
// Short strings retain the byte ceiling. No provider is treated as exact.
function conservativeTextEstimate(text: string): number {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= 24) return Math.max(1, bytes);
  let tokens = 0;
  for (const part of text.matchAll(/[a-zA-Z]+|\s+|[0-9]+|\P{ASCII}+|./gu)) {
    const value = part[0];
    const code = value.charCodeAt(0);
    if (code > 127) tokens += Buffer.byteLength(value, 'utf8') / 2;
    else if (code >= 48 && code <= 57) tokens += Math.ceil(value.length / 2);
    else if (code <= 32) tokens += value.length / 3;
    else if (value.length > 1) tokens += Math.ceil(value.length / (value.length > 24 ? 2 : 3));
    else tokens++;
  }
  return Math.min(bytes, Math.ceil(tokens));
}

export function normalizeToolSchema<T>(schema: T): T | ReturnType<typeof toJsonSchema> {
  // Framework tools such as write_todos can supply Zod 3 schemas.
  return isInteropZodSchema(schema) || isStandardJsonSchema(schema) ? toJsonSchema(schema) : schema;
}

function requirePositiveInteger(value: number, code: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(code);
  }
}
